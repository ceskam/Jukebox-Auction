const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const test = require("node:test");

const anchor = require("@coral-xyz/anchor");
const {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createMint,
  getAccount,
  getAssociatedTokenAddressSync,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} = require("@solana/spl-token");
const {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} = require("@solana/web3.js");

const generatedIdl = require("../../../target/idl/adbidcoin_escrow.json");
const idl = {
  ...generatedIdl,
  address: process.env.ESCROW_PROGRAM_ID || generatedIdl.address,
};

const CONFIG_SEED = Buffer.from("config");
const AUCTION_SEED = Buffer.from("auction");
const BID_SEED = Buffer.from("bid");
const USDC_DECIMALS = 6;

function u64Seed(value) {
  return new anchor.BN(value).toArrayLike(Buffer, "le", 8);
}

async function airdrop(connection, recipient, sol = 3) {
  const signature = await connection.requestAirdrop(
    recipient,
    sol * LAMPORTS_PER_SOL,
  );
  await connection.confirmTransaction(signature, "confirmed");
}

async function waitForChainTime(connection, unixTimestamp) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const slot = await connection.getSlot("confirmed");
    const chainTime = await connection.getBlockTime(slot);
    if (chainTime !== null && chainTime >= unixTimestamp) return;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`Local validator did not reach ${unixTimestamp}`);
}

test("wallet winner pays treasury, loser refunds, and card winner refunds wallet escrow", async () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const connection = provider.connection;
  const program = new anchor.Program(idl, provider);
  const authority = provider.wallet.publicKey;

  const [config] = PublicKey.findProgramAddressSync(
    [CONFIG_SEED],
    program.programId,
  );
  const mint = await createMint(
    connection,
    provider.wallet.payer,
    authority,
    null,
    USDC_DECIMALS,
  );
  const treasury = await getOrCreateAssociatedTokenAccount(
    connection,
    provider.wallet.payer,
    mint,
    authority,
  );

  await program.methods
    .initializeConfig()
    .accounts({
      authority,
      config,
      usdcMint: mint,
      treasuryTokenAccount: treasury.address,
      systemProgram: SystemProgram.programId,
    })
    .rpc();

  const bidders = [Keypair.generate(), Keypair.generate()];
  for (const bidder of bidders) {
    await airdrop(connection, bidder.publicKey);
  }
  const bidderTokenAccounts = await Promise.all(
    bidders.map(async (bidder) => {
      const account = await getOrCreateAssociatedTokenAccount(
        connection,
        provider.wallet.payer,
        mint,
        bidder.publicKey,
      );
      await mintTo(
        connection,
        provider.wallet.payer,
        mint,
        account.address,
        authority,
        20_000_000,
      );
      return account.address;
    }),
  );

  async function initializeAuction(sequence, secondsOpen = 8) {
    const [auction] = PublicKey.findProgramAddressSync(
      [AUCTION_SEED, u64Seed(sequence)],
      program.programId,
    );
    const slot = await connection.getSlot("confirmed");
    const chainTime = await connection.getBlockTime(slot);
    assert.notEqual(chainTime, null);
    const closesAt = chainTime + secondsOpen;
    await program.methods
      .initializeAuction(new anchor.BN(sequence), new anchor.BN(closesAt))
      .accounts({
        authority,
        config,
        auction,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    return { auction, closesAt };
  }

  async function depositBid({ auction, bidderIndex, amount, nonce }) {
    const bidder = bidders[bidderIndex];
    const [bid] = PublicKey.findProgramAddressSync(
      [
        BID_SEED,
        auction.toBuffer(),
        bidder.publicKey.toBuffer(),
        u64Seed(nonce),
      ],
      program.programId,
    );
    const vault = getAssociatedTokenAddressSync(mint, bid, true);
    await program.methods
      .depositBid(new anchor.BN(amount), new anchor.BN(nonce))
      .accounts({
        bidder: bidder.publicKey,
        config,
        auction,
        bid,
        bidderTokenAccount: bidderTokenAccounts[bidderIndex],
        vault,
        usdcMint: mint,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([bidder])
      .rpc();
    return { bid, bidder, vault, amount };
  }

  async function settle({ auction, depositedBid, destination }) {
    return program.methods
      .settleBid()
      .accounts({
        authority,
        config,
        auction,
        bid: depositedBid.bid,
        bidder: depositedBid.bidder.publicKey,
        vault: depositedBid.vault,
        destination,
        usdcMint: mint,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();
  }

  async function claimRefund({ auction, depositedBid, destination, caller = provider.wallet.payer }) {
    const instruction = new TransactionInstruction({
      programId: program.programId,
      keys: [
        { pubkey: caller.publicKey, isSigner: true, isWritable: false },
        { pubkey: config, isSigner: false, isWritable: false },
        { pubkey: auction, isSigner: false, isWritable: true },
        { pubkey: depositedBid.bid, isSigner: false, isWritable: true },
        { pubkey: depositedBid.bidder.publicKey, isSigner: false, isWritable: true },
        { pubkey: depositedBid.vault, isSigner: false, isWritable: true },
        { pubkey: destination, isSigner: false, isWritable: true },
        { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      ],
      data: createHash("sha256").update("global:claim_refund").digest().subarray(0, 8),
    });
    const transaction = new Transaction().add(instruction);
    return provider.sendAndConfirm(
      transaction,
      caller === provider.wallet.payer ? [] : [caller],
    );
  }

  const walletAuction = await initializeAuction(1);
  const lowBid = await depositBid({
    auction: walletAuction.auction,
    bidderIndex: 0,
    amount: 5_000_000,
    nonce: 1,
  });
  const highBid = await depositBid({
    auction: walletAuction.auction,
    bidderIndex: 1,
    amount: 9_000_000,
    nonce: 1,
  });
  await waitForChainTime(connection, walletAuction.closesAt);

  await assert.rejects(
    program.methods
      .finalizeAuction(1)
      .accounts({
        authority,
        config,
        auction: walletAuction.auction,
        winningBid: lowBid.bid,
      })
      .rpc(),
    /InvalidWinningBid|winning bid account is invalid/i,
  );

  await program.methods
    .finalizeAuction(1)
    .accounts({
      authority,
      config,
      auction: walletAuction.auction,
      winningBid: highBid.bid,
    })
    .rpc();

  await assert.rejects(
    settle({
      auction: walletAuction.auction,
      depositedBid: lowBid,
      destination: treasury.address,
    }),
    /InvalidDestination|settlement destination is invalid/i,
  );

  // Any signer can trigger a losing refund after finalization, but the USDC
  // destination and reclaimed account rent remain pinned to the bidder.
  await claimRefund({
    auction: walletAuction.auction,
    depositedBid: lowBid,
    destination: bidderTokenAccounts[0],
  });
  await assert.rejects(
    claimRefund({
      auction: walletAuction.auction,
      depositedBid: highBid,
      destination: bidderTokenAccounts[1],
    }),
    /WinningBidCannotBeRefunded|winning wallet bid cannot be refunded/i,
  );
  await settle({
    auction: walletAuction.auction,
    depositedBid: highBid,
    destination: treasury.address,
  });
  await assert.rejects(
    settle({
      auction: walletAuction.auction,
      depositedBid: highBid,
      destination: treasury.address,
    }),
    /BidAlreadySettled|already been settled|AccountNotInitialized|not initialized/i,
  );

  const loserBalance = await getAccount(connection, bidderTokenAccounts[0]);
  const winnerBalance = await getAccount(connection, bidderTokenAccounts[1]);
  const treasuryAfterWalletWin = await getAccount(connection, treasury.address);
  assert.equal(loserBalance.amount, 20_000_000n);
  assert.equal(winnerBalance.amount, 11_000_000n);
  assert.equal(treasuryAfterWalletWin.amount, 9_000_000n);

  const cardAuction = await initializeAuction(2);
  const cardAuctionBid = await depositBid({
    auction: cardAuction.auction,
    bidderIndex: 0,
    amount: 6_000_000,
    nonce: 2,
  });
  await waitForChainTime(connection, cardAuction.closesAt);
  await assert.rejects(
    claimRefund({
      auction: cardAuction.auction,
      depositedBid: cardAuctionBid,
      destination: bidderTokenAccounts[0],
    }),
    /RefundDelayNotElapsed|emergency refund delay has not elapsed/i,
  );
  await program.methods
    .finalizeAuction(2)
    .accounts({
      authority,
      config,
      auction: cardAuction.auction,
      winningBid: SystemProgram.programId,
    })
    .rpc();
  await claimRefund({
    auction: cardAuction.auction,
    depositedBid: cardAuctionBid,
    destination: bidderTokenAccounts[0],
  });

  const refundedBalance = await getAccount(connection, bidderTokenAccounts[0]);
  const treasuryAfterCardWin = await getAccount(connection, treasury.address);
  assert.equal(refundedBalance.amount, 20_000_000n);
  assert.equal(treasuryAfterCardWin.amount, 9_000_000n);
});
