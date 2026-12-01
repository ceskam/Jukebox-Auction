#!/usr/bin/env node

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const anchor = require("../apps/web/node_modules/@coral-xyz/anchor");
const { getAccount, getAssociatedTokenAddressSync } = require("../apps/web/node_modules/@solana/spl-token");
const { Connection, Keypair, PublicKey, SystemProgram } = require("../apps/web/node_modules/@solana/web3.js");

const MAINNET_GENESIS_HASH = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const CONFIG_SEED = Buffer.from("config");

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing ${name}.`);
  return value;
}

async function main() {
  assert.equal(process.argv[2], "--execute", "Pass --execute to initialize or verify the mainnet config.");

  const repoRoot = path.resolve(__dirname, "..");
  const rpcUrl = required("MAINNET_RPC_URL");
  const authorityPath = process.env.MAINNET_SETTLEMENT_AUTHORITY ||
    path.join(repoRoot, "target/deploy/mainnet-settlement-authority.json");
  const programId = new PublicKey(required("ESCROW_PROGRAM_ID"));
  const mint = new PublicKey(required("USDC_MINT_ADDRESS"));
  const treasuryWallet = new PublicKey(required("TREASURY_WALLET_ADDRESS"));
  const authority = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(fs.readFileSync(authorityPath, "utf8"))),
  );

  const connection = new Connection(rpcUrl, "confirmed");
  assert.equal(await connection.getGenesisHash(), MAINNET_GENESIS_HASH, "RPC is not Solana mainnet.");

  const treasuryTokenAccount = getAssociatedTokenAddressSync(mint, treasuryWallet);
  const treasuryAccount = await getAccount(connection, treasuryTokenAccount, "confirmed");
  assert.equal(treasuryAccount.mint.toBase58(), mint.toBase58());
  assert.equal(treasuryAccount.owner.toBase58(), treasuryWallet.toBase58());

  const wallet = new anchor.Wallet(authority);
  const provider = new anchor.AnchorProvider(connection, wallet, {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  });
  const generatedIdl = require(path.join(repoRoot, "target/idl/adbidcoin_escrow.json"));
  const program = new anchor.Program({ ...generatedIdl, address: programId.toBase58() }, provider);
  const [config] = PublicKey.findProgramAddressSync([CONFIG_SEED], programId);

  const existing = await connection.getAccountInfo(config, "confirmed");
  if (existing) {
    const configured = await program.account.config.fetch(config);
    assert.equal(configured.authority.toBase58(), authority.publicKey.toBase58());
    assert.equal(configured.usdcMint.toBase58(), mint.toBase58());
    assert.equal(configured.treasuryTokenAccount.toBase58(), treasuryTokenAccount.toBase58());
    console.log(JSON.stringify({
      status: "already-initialized-and-verified",
      config: config.toBase58(),
      authority: authority.publicKey.toBase58(),
      mint: mint.toBase58(),
      treasuryWallet: treasuryWallet.toBase58(),
      treasuryTokenAccount: treasuryTokenAccount.toBase58(),
    }));
    return;
  }

  const signature = await program.methods
    .initializeConfig()
    .accounts({
      authority: authority.publicKey,
      config,
      usdcMint: mint,
      treasuryTokenAccount,
      systemProgram: SystemProgram.programId,
    })
    .rpc();

  const configured = await program.account.config.fetch(config);
  assert.equal(configured.authority.toBase58(), authority.publicKey.toBase58());
  assert.equal(configured.usdcMint.toBase58(), mint.toBase58());
  assert.equal(configured.treasuryTokenAccount.toBase58(), treasuryTokenAccount.toBase58());

  console.log(JSON.stringify({
    status: "initialized-and-verified",
    signature,
    config: config.toBase58(),
    authority: authority.publicKey.toBase58(),
    mint: mint.toBase58(),
    treasuryWallet: treasuryWallet.toBase58(),
    treasuryTokenAccount: treasuryTokenAccount.toBase58(),
  }));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
