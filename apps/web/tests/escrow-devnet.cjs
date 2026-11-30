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
  sendAndConfirmTransaction,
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

async function chainTime(connection) {
  const slot = await connection.getSlot("confirmed");
  const timestamp = await connection.getBlockTime(slot);
  assert.notEqual(timestamp, null);
  return timestamp;
}

async function waitForChainTime(connection, unixTimestamp) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if ((await chainTime(connection)) >= unixTimestamp) return;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(`Devnet did not reach ${unixTimestamp} before the timeout.`);
}

test("devnet settles the winner and refunds every losing wallet escrow", { timeout: 180_000 }, async () => {
  const provider = anchor.AnchorProvider.env();
  assert.match(provider.connection.rpcEndpoint, /devnet/i, "This test must only run on devnet.");
  anchor.setProvider(provider);
  const connection = provider.connection;
  const program = new anchor.Program(idl, provider);
  const authority = provider.wallet.publicKey;
  const authorityBalance = await connection.getBalance(authority, "confirmed");
  assert.ok(authorityBalance >= 150_000_000, "Devnet authority needs at least 0.15 SOL after deployment.");

  const [config] = PublicKey.findProgramAddressSync([CONFIG_SEED], program.programId);
  let mint;
  let treasury;
  const existingConfig = await connection.getAccountInfo(config, "confirmed");
  if (existingConfig) {
    const configured = await program.account.config.fetch(config);
    assert.equal(configured.authority.toBase58(), authority.toBase58());
    mint = configured.usdcMint;
    treasury = { address: configured.treasuryTokenAccount };
  } else {
    mint = await createMint(connection, provider.wallet.payer, authority, null, USDC_DECIMALS);
    treasury = await getOrCreateAssociatedTokenAccount(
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
  }

  const bidders = [Keypair.generate(), Keypair.generate()];
  const fundBidders = new Transaction();
  for (const bidder of bidders) {
    fundBidders.add(SystemProgram.transfer({
      fromPubkey: authority,
      toPubkey: bidder.publicKey,
      lamports: Math.round(0.05 * LAMPORTS_PER_SOL),
    }));
  }
  await provider.sendAndConfirm(fundBidders);

  const bidderTokenAccounts = [];
  for (const bidder of bidders) {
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
    bidderTokenAccounts.push(account.address);
  }

  async function initializeAuction(sequence, secondsOpen = 12) {
    const [auction] = PublicKey.findProgramAddressSync(
      [AUCTION_SEED, u64Seed(sequence)],
      program.programId,
    );
    const closesAt = (await chainTime(connection)) + secondsOpen;
    await program.methods
      .initializeAuction(new anchor.BN(sequence), new anchor.BN(closesAt))
      .accounts({ authority, config, auction, systemProgram: SystemProgram.programId })
      .rpc();
    return { auction, closesAt };
  }

  async function depositBid({ auction, bidderIndex, amount, nonce }) {
    const bidder = bidders[bidderIndex];
    const [bid] = PublicKey.findProgramAddressSync(
      [BID_SEED, auction.toBuffer(), bidder.publicKey.toBuffer(), u64Seed(nonce)],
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
    if (caller === provider.wallet.payer) return provider.sendAndConfirm(transaction);
    return sendAndConfirmTransaction(connection, transaction, [caller], { commitment: "confirmed" });
  }

  const sequenceBase = Date.now();
  const walletAuction = await initializeAuction(sequenceBase);
  const lowBid = await depositBid({ auction: walletAuction.auction, bidderIndex: 0, amount: 5_000_000, nonce: 1 });
  const highBid = await depositBid({ auction: walletAuction.auction, bidderIndex: 1, amount: 9_000_000, nonce: 1 });
  await waitForChainTime(connection, walletAuction.closesAt);
  await program.methods
    .finalizeAuction(1)
    .accounts({ authority, config, auction: walletAuction.auction, winningBid: highBid.bid })
    .rpc();
  await claimRefund({ auction: walletAuction.auction, depositedBid: lowBid, destination: bidderTokenAccounts[0] });
  await settle({ auction: walletAuction.auction, depositedBid: highBid, destination: treasury.address });

  const loserBalance = await getAccount(connection, bidderTokenAccounts[0]);
  const winnerBalance = await getAccount(connection, bidderTokenAccounts[1]);
  const treasuryAfterWalletWin = await getAccount(connection, treasury.address);
  assert.equal(loserBalance.amount, 20_000_000n);
  assert.equal(winnerBalance.amount, 11_000_000n);
  assert.ok(treasuryAfterWalletWin.amount >= 9_000_000n);

  const cardAuction = await initializeAuction(sequenceBase + 1);
  const cardAuctionBid = await depositBid({ auction: cardAuction.auction, bidderIndex: 0, amount: 6_000_000, nonce: 2 });
  await waitForChainTime(connection, cardAuction.closesAt);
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
  assert.equal(refundedBalance.amount, 20_000_000n);
});
