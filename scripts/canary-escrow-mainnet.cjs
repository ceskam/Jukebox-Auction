#!/usr/bin/env node

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const anchor = require("../apps/web/node_modules/@coral-xyz/anchor");
const {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAccount,
  getAssociatedTokenAddressSync,
  getOrCreateAssociatedTokenAccount,
  transferChecked,
} = require("../apps/web/node_modules/@solana/spl-token");
const {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} = require("../apps/web/node_modules/@solana/web3.js");

const MAINNET_GENESIS_HASH = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const PROGRAM_ID = new PublicKey("zz6dE77gtt9mGu5XsUhF6k1MbWK4JHL2h56u6CaSAd1");
const USDC_MINT = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const TREASURY_WALLET = new PublicKey("5sKKvYcznF2DcJ97vNwHs4oJAh4tJXcyGfwR4sBzmV7B");
const EXPECTED_AUTHORITY = new PublicKey("6o9De7zZx2nwA8mHouEhBbb4QGbNhPEFbk9nDwwwchX");
const LOW_BID = 10_000n; // 0.01 USDC
const HIGH_BID = 20_000n; // 0.02 USDC
const REQUIRED_FUNDING = LOW_BID + HIGH_BID;
const BIDDER_SOL = 0.006 * LAMPORTS_PER_SOL;
const CONFIG_SEED = Buffer.from("config");
const AUCTION_SEED = Buffer.from("auction");
const BID_SEED = Buffer.from("bid");

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing ${name}.`);
  return value;
}

function loadKeypair(file) {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8"))));
}

function loadOrCreateKeypair(file) {
  if (fs.existsSync(file)) return loadKeypair(file);
  const keypair = Keypair.generate();
  fs.writeFileSync(file, JSON.stringify(Array.from(keypair.secretKey)), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return keypair;
}

function u64Seed(value) {
  return new anchor.BN(value).toArrayLike(Buffer, "le", 8);
}

async function chainTime(connection) {
  const slot = await connection.getSlot("confirmed");
  const timestamp = await connection.getBlockTime(slot);
  assert.notEqual(timestamp, null, "Mainnet block time is unavailable.");
  return timestamp;
}

async function waitForChainTime(connection, unixTimestamp) {
  const deadline = Date.now() + 150_000;
  while (Date.now() < deadline) {
    if ((await chainTime(connection)) >= unixTimestamp) return;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw new Error(`Mainnet did not reach ${unixTimestamp} before the canary timeout.`);
}

function saveState(file, state) {
  fs.writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

async function main() {
  const command = process.argv[2];
  assert.ok(["--prepare", "--execute"].includes(command), "Pass --prepare or --execute.");
  assert.equal(process.env.MAINNET_CANARY_CONFIRMED, "low-value-mainnet-canary", "Set MAINNET_CANARY_CONFIRMED=low-value-mainnet-canary.");

  const repoRoot = path.resolve(__dirname, "..");
  const rpcUrl = required("MAINNET_RPC_URL");
  const authorityPath = process.env.MAINNET_SETTLEMENT_AUTHORITY ||
    path.join(repoRoot, "target/deploy/mainnet-settlement-authority.json");
  const canaryDir = path.join(repoRoot, "target/mainnet-canary");
  fs.mkdirSync(canaryDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(canaryDir, 0o700);
  const stateFile = path.join(canaryDir, "state.json");
  const lowBidder = loadOrCreateKeypair(path.join(canaryDir, "low-bidder.json"));
  const highBidder = loadOrCreateKeypair(path.join(canaryDir, "high-bidder.json"));
  const authority = loadKeypair(authorityPath);
  assert.equal(authority.publicKey.toBase58(), EXPECTED_AUTHORITY.toBase58(), "Wrong mainnet settlement authority.");

  const connection = new Connection(rpcUrl, "confirmed");
  assert.equal(await connection.getGenesisHash(), MAINNET_GENESIS_HASH, "RPC is not Solana mainnet.");
  const deployed = await connection.getAccountInfo(PROGRAM_ID, "confirmed");
  assert.ok(deployed?.executable, "The expected escrow program is not executable on mainnet.");

  const wallet = new anchor.Wallet(authority);
  const provider = new anchor.AnchorProvider(connection, wallet, {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  });
  const generatedIdl = require(path.join(repoRoot, "target/idl/adbidcoin_escrow.json"));
  const program = new anchor.Program({ ...generatedIdl, address: PROGRAM_ID.toBase58() }, provider);
  const [config] = PublicKey.findProgramAddressSync([CONFIG_SEED], PROGRAM_ID);
  const configured = await program.account.config.fetch(config);
  const treasuryTokenAccount = getAssociatedTokenAddressSync(USDC_MINT, TREASURY_WALLET);
  assert.equal(configured.authority.toBase58(), authority.publicKey.toBase58(), "Config authority mismatch.");
  assert.equal(configured.usdcMint.toBase58(), USDC_MINT.toBase58(), "Config mint mismatch.");
  assert.equal(configured.treasuryTokenAccount.toBase58(), treasuryTokenAccount.toBase58(), "Config treasury mismatch.");
  await getAccount(connection, treasuryTokenAccount, "confirmed");

  const fundingTokenAccount = await getOrCreateAssociatedTokenAccount(
    connection,
    authority,
    USDC_MINT,
    authority.publicKey,
    false,
    "confirmed",
  );
  const lowTokenAccount = await getOrCreateAssociatedTokenAccount(
    connection,
    authority,
    USDC_MINT,
    lowBidder.publicKey,
    false,
    "confirmed",
  );
  const highTokenAccount = await getOrCreateAssociatedTokenAccount(
    connection,
    authority,
    USDC_MINT,
    highBidder.publicKey,
    false,
    "confirmed",
  );

  const topUp = new Transaction();
  for (const bidder of [lowBidder, highBidder]) {
    const balance = await connection.getBalance(bidder.publicKey, "confirmed");
    if (balance < BIDDER_SOL) {
      topUp.add(SystemProgram.transfer({
        fromPubkey: authority.publicKey,
        toPubkey: bidder.publicKey,
        lamports: Math.ceil(BIDDER_SOL - balance),
      }));
    }
  }
  let bidderFundingSignature = "";
  if (topUp.instructions.length) {
    bidderFundingSignature = await sendAndConfirmTransaction(connection, topUp, [authority], { commitment: "confirmed" });
  }

  const fundingBalance = (await getAccount(connection, fundingTokenAccount.address, "confirmed")).amount;
  const sequence = fs.existsSync(stateFile)
    ? JSON.parse(fs.readFileSync(stateFile, "utf8")).sequence
    : Date.now();
  const state = {
    version: 1,
    network: "mainnet-beta",
    sequence,
    programId: PROGRAM_ID.toBase58(),
    config: config.toBase58(),
    authority: authority.publicKey.toBase58(),
    mint: USDC_MINT.toBase58(),
    treasuryWallet: TREASURY_WALLET.toBase58(),
    treasuryTokenAccount: treasuryTokenAccount.toBase58(),
    fundingWallet: authority.publicKey.toBase58(),
    fundingTokenAccount: fundingTokenAccount.address.toBase58(),
    lowBidder: lowBidder.publicKey.toBase58(),
    lowTokenAccount: lowTokenAccount.address.toBase58(),
    highBidder: highBidder.publicKey.toBase58(),
    highTokenAccount: highTokenAccount.address.toBase58(),
    lowBidBaseUnits: LOW_BID.toString(),
    highBidBaseUnits: HIGH_BID.toString(),
    bidderFundingSignature,
    preparedAt: new Date().toISOString(),
  };
  saveState(stateFile, state);

  if (command === "--prepare") {
    console.log(JSON.stringify({
      status: fundingBalance >= REQUIRED_FUNDING ? "ready-to-execute" : "awaiting-usdc",
      fundingWallet: authority.publicKey.toBase58(),
      fundingTokenAccount: fundingTokenAccount.address.toBase58(),
      requiredUsdc: Number(REQUIRED_FUNDING) / 1_000_000,
      currentUsdc: Number(fundingBalance) / 1_000_000,
      lowBidder: lowBidder.publicKey.toBase58(),
      highBidder: highBidder.publicKey.toBase58(),
      bidderFundingSignature,
    }, null, 2));
    return;
  }

  assert.ok(fundingBalance >= REQUIRED_FUNDING, `Send at least ${Number(REQUIRED_FUNDING) / 1_000_000} mainnet USDC to ${authority.publicKey.toBase58()} before --execute.`);
  for (const account of [lowTokenAccount.address, highTokenAccount.address]) {
    assert.equal((await getAccount(connection, account, "confirmed")).amount, 0n, "Canary bidder token account is not empty.");
  }

  const treasuryBefore = (await getAccount(connection, treasuryTokenAccount, "confirmed")).amount;
  const distributeLow = await transferChecked(
    connection, authority, fundingTokenAccount.address, USDC_MINT,
    lowTokenAccount.address, authority, LOW_BID, 6, [], { commitment: "confirmed" },
  );
  const distributeHigh = await transferChecked(
    connection, authority, fundingTokenAccount.address, USDC_MINT,
    highTokenAccount.address, authority, HIGH_BID, 6, [], { commitment: "confirmed" },
  );

  const [auction] = PublicKey.findProgramAddressSync([AUCTION_SEED, u64Seed(sequence)], PROGRAM_ID);
  const closesAt = (await chainTime(connection)) + 45;
  const initializeSignature = await program.methods
    .initializeAuction(new anchor.BN(sequence), new anchor.BN(closesAt))
    .accounts({ authority: authority.publicKey, config, auction, systemProgram: SystemProgram.programId })
    .rpc();

  async function deposit(bidder, tokenAccount, amount, nonce) {
    const [bid] = PublicKey.findProgramAddressSync(
      [BID_SEED, auction.toBuffer(), bidder.publicKey.toBuffer(), u64Seed(nonce)],
      PROGRAM_ID,
    );
    const vault = getAssociatedTokenAddressSync(USDC_MINT, bid, true);
    const signature = await program.methods
      .depositBid(new anchor.BN(amount.toString()), new anchor.BN(nonce))
      .accounts({
        bidder: bidder.publicKey,
        config,
        auction,
        bid,
        bidderTokenAccount: tokenAccount,
        vault,
        usdcMint: USDC_MINT,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([bidder])
      .rpc();
    return { bid, bidder, vault, amount, nonce, signature };
  }

  const low = await deposit(lowBidder, lowTokenAccount.address, LOW_BID, 1);
  const high = await deposit(highBidder, highTokenAccount.address, HIGH_BID, 1);
  await waitForChainTime(connection, closesAt);
  const finalizeSignature = await program.methods
    .finalizeAuction(1)
    .accounts({ authority: authority.publicKey, config, auction, winningBid: high.bid })
    .rpc();

  const refundInstruction = new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: authority.publicKey, isSigner: true, isWritable: false },
      { pubkey: config, isSigner: false, isWritable: false },
      { pubkey: auction, isSigner: false, isWritable: true },
      { pubkey: low.bid, isSigner: false, isWritable: true },
      { pubkey: lowBidder.publicKey, isSigner: false, isWritable: true },
      { pubkey: low.vault, isSigner: false, isWritable: true },
      { pubkey: lowTokenAccount.address, isSigner: false, isWritable: true },
      { pubkey: USDC_MINT, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: createHash("sha256").update("global:claim_refund").digest().subarray(0, 8),
  });
  const refundSignature = await sendAndConfirmTransaction(
    connection,
    new Transaction().add(refundInstruction),
    [authority],
    { commitment: "confirmed" },
  );
  const settleSignature = await program.methods
    .settleBid()
    .accounts({
      authority: authority.publicKey,
      config,
      auction,
      bid: high.bid,
      bidder: highBidder.publicKey,
      vault: high.vault,
      destination: treasuryTokenAccount,
      usdcMint: USDC_MINT,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc();

  const lowAfter = (await getAccount(connection, lowTokenAccount.address, "confirmed")).amount;
  const highAfter = (await getAccount(connection, highTokenAccount.address, "confirmed")).amount;
  const treasuryAfter = (await getAccount(connection, treasuryTokenAccount, "confirmed")).amount;
  const auctionState = await program.account.auctionEscrow.fetch(auction);
  const lowState = await program.account.bidEscrow.fetch(low.bid);
  const highState = await program.account.bidEscrow.fetch(high.bid);
  assert.equal(lowAfter, LOW_BID, "The losing bidder did not receive the full refund.");
  assert.equal(highAfter, 0n, "The winning bidder retained unexpected USDC.");
  assert.equal(treasuryAfter - treasuryBefore, HIGH_BID, "The treasury did not receive exactly the winning bid.");
  assert.equal(auctionState.finalized, true);
  assert.equal(auctionState.winnerKind, 1);
  assert.equal(auctionState.winningBid.toBase58(), high.bid.toBase58());
  assert.equal(lowState.status, 2);
  assert.equal(highState.status, 1);

  const sweepSignature = await transferChecked(
    connection, authority, lowTokenAccount.address, USDC_MINT,
    treasuryTokenAccount, lowBidder, LOW_BID, 6, [], { commitment: "confirmed" },
  );
  const evidence = {
    ...state,
    status: "passed",
    closesAt,
    auction: auction.toBase58(),
    lowBid: low.bid.toBase58(),
    highBid: high.bid.toBase58(),
    signatures: {
      distributeLow,
      distributeHigh,
      initializeAuction: initializeSignature,
      depositLow: low.signature,
      depositHigh: high.signature,
      finalize: finalizeSignature,
      refundLoser: refundSignature,
      settleWinner: settleSignature,
      sweepRefundToTreasury: sweepSignature,
    },
    verified: {
      loserRefundBaseUnits: lowAfter.toString(),
      winnerRemainingBaseUnits: highAfter.toString(),
      treasuryIncreaseBaseUnits: (treasuryAfter - treasuryBefore).toString(),
      winnerKind: auctionState.winnerKind,
      lowBidStatus: lowState.status,
      highBidStatus: highState.status,
    },
    completedAt: new Date().toISOString(),
  };
  saveState(stateFile, evidence);
  console.log(JSON.stringify(evidence, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exit(1);
});
