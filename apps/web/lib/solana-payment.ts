import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";

const USDC_DECIMALS = 6;
const LAMPORTS_PER_USDC = 10 ** USDC_DECIMALS;
const PUBLIC_SOLANA_CONFIG = {
  NEXT_PUBLIC_USDC_MINT_ADDRESS: process.env.NEXT_PUBLIC_USDC_MINT_ADDRESS,
  NEXT_PUBLIC_TREASURY_WALLET_ADDRESS: process.env.NEXT_PUBLIC_TREASURY_WALLET_ADDRESS,
};

type PhantomProvider = {
  isPhantom?: boolean;
  publicKey?: PublicKey;
  connect: (options?: { onlyIfTrusted?: boolean }) => Promise<{ publicKey: PublicKey }>;
  signTransaction?: (transaction: Transaction) => Promise<Transaction>;
};

function getRequiredPublicEnv(name: keyof typeof PUBLIC_SOLANA_CONFIG) {
  const value = PUBLIC_SOLANA_CONFIG[name];

  if (!value) {
    throw new Error(`Missing ${name}. Configure Solana USDC payments before bidding.`);
  }

  return value;
}

function getProvider(): PhantomProvider {
  const provider = (window as any).phantom?.solana;

  if (!provider?.isPhantom) {
    throw new Error("Phantom wallet not found. Install Phantom to bid with USDC.");
  }

  return provider;
}

function getBrowserSolanaRpcUrl() {
  return new URL("/api/solana-rpc", window.location.origin).toString();
}

function toUsdcBaseUnits(amountUsdc: number) {
  const baseUnits = Math.round(amountUsdc * LAMPORTS_PER_USDC);

  if (!Number.isFinite(amountUsdc) || !Number.isSafeInteger(baseUnits)) {
    throw new Error("This bid amount is too large to send safely.");
  }

  return BigInt(baseUnits);
}

function u64(value: bigint) {
  const result = new Uint8Array(8);
  new DataView(result.buffer).setBigUint64(0, value, true);
  return result;
}

async function anchorDiscriminator(name: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`global:${name}`));
  return new Uint8Array(digest).slice(0, 8);
}

async function waitForSignature(connection: Connection, signature: string) {
  const timeoutAt = Date.now() + 75_000;
  while (Date.now() < timeoutAt) {
    const { value } = await connection.getSignatureStatuses([signature], { searchTransactionHistory: true });
    const status = value[0];
    if (status?.err) throw new Error(`Solana rejected the transaction: ${JSON.stringify(status.err)}`);
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error("Solana transaction confirmation timeout. Check the saved transaction receipt before trying again.");
}

function formatSol(lamports: number) {
  return (lamports / LAMPORTS_PER_SOL).toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
}

async function simulateUnsignedTransaction(transaction: Transaction) {
  const encoded = transaction
    .serialize({ requireAllSignatures: false, verifySignatures: false })
    .toString("base64");
  const response = await fetch(getBrowserSolanaRpcUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "preflight",
      method: "simulateTransaction",
      params: [
        encoded,
        {
          encoding: "base64",
          sigVerify: false,
          commitment: "confirmed",
          replaceRecentBlockhash: false,
        },
      ],
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.error) {
    throw new Error(payload.error?.message ?? "The Solana preflight service is unavailable.");
  }
  const result = payload.result?.value;
  if (result?.err) {
    const programMessage = Array.isArray(result.logs)
      ? result.logs.filter((line: unknown) => typeof line === "string").slice(-2).join(" ")
      : "";
    throw new Error(
      `Solana preflight failed before Phantom opened: ${programMessage || JSON.stringify(result.err)}`
    );
  }
}

async function sendPhantomTransaction(
  transaction: Transaction,
  bidderWallet: PublicKey,
  connection: Connection,
  additionalLamports = 0
) {
  const provider = getProvider();
  const latestBlockhash = await connection.getLatestBlockhash("confirmed");
  transaction.feePayer = bidderWallet;
  transaction.recentBlockhash = latestBlockhash.blockhash;

  const [balance, estimatedFee] = await Promise.all([
    connection.getBalance(bidderWallet, "confirmed"),
    transaction.getEstimatedFee(connection),
  ]);
  const requiredLamports = Math.max(0, estimatedFee ?? 5_000) + Math.max(0, additionalLamports);
  if (balance < requiredLamports) {
    throw new Error(
      `Not enough SOL. This action needs about ${formatSol(requiredLamports)} SOL for network fees and account rent; your wallet has ${formatSol(balance)} SOL.`
    );
  }

  await simulateUnsignedTransaction(transaction);
  if (!provider.signTransaction) throw new Error("Phantom does not support transaction signing in this browser.");
  const signed = await provider.signTransaction(transaction);
  const signature = await connection.sendRawTransaction(signed.serialize(), {
    skipPreflight: false,
    preflightCommitment: "confirmed",
    maxRetries: 3,
  });
  await waitForSignature(connection, signature);
  return signature;
}

export async function depositUsdcBidEscrow({ amountUsdc, wallet, auctionId }: { amountUsdc: number; wallet: string; auctionId: string }) {
  const preparedResponse = await fetch("/api/bid/prepare", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ auctionId }),
  });
  const prepared = await preparedResponse.json();
  if (!preparedResponse.ok || !prepared.success) throw new Error(prepared.message ?? "Wallet escrow is not ready.");

  const rpcUrl = getBrowserSolanaRpcUrl();
  const mint = new PublicKey(getRequiredPublicEnv("NEXT_PUBLIC_USDC_MINT_ADDRESS"));
  const bidder = new PublicKey(wallet);
  const programId = new PublicKey(String(prepared.programId));
  const auctionPda = new PublicKey(String(prepared.auctionPda));
  const [configPda] = PublicKey.findProgramAddressSync([new TextEncoder().encode("config")], programId);
  const connection = new Connection(rpcUrl, "confirmed");
  const nonceBytes = crypto.getRandomValues(new Uint8Array(8));
  const nonce = new DataView(nonceBytes.buffer).getBigUint64(0, true);
  const [escrowPda] = PublicKey.findProgramAddressSync(
    [new TextEncoder().encode("bid"), auctionPda.toBuffer(), bidder.toBuffer(), u64(nonce)],
    programId
  );
  const source = getAssociatedTokenAddressSync(mint, bidder);
  const vault = getAssociatedTokenAddressSync(mint, escrowPda, true);
  if (!(await connection.getAccountInfo(source))) throw new Error("This wallet does not have a USDC token account for the configured network.");
  const requestedBaseUnits = toUsdcBaseUnits(amountUsdc);
  const tokenBalance = await connection.getTokenAccountBalance(source, "confirmed");
  const availableBaseUnits = BigInt(tokenBalance.value.amount);
  if (availableBaseUnits < requestedBaseUnits) {
    throw new Error(
      `Not enough USDC. This bid needs ${amountUsdc.toFixed(2)} USDC; your wallet has ${tokenBalance.value.uiAmountString ?? "0"} USDC.`
    );
  }
  const data = new Uint8Array(24);
  data.set(await anchorDiscriminator("deposit_bid"), 0);
  data.set(u64(requestedBaseUnits), 8);
  data.set(u64(nonce), 16);
  const instruction = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: bidder, isSigner: true, isWritable: true },
      { pubkey: configPda, isSigner: false, isWritable: false },
      { pubkey: auctionPda, isSigner: false, isWritable: true },
      { pubkey: escrowPda, isSigner: false, isWritable: true },
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
  const [escrowRent, vaultRent] = await Promise.all([
    connection.getMinimumBalanceForRentExemption(90, "confirmed"),
    connection.getMinimumBalanceForRentExemption(165, "confirmed"),
  ]);
  const signature = await sendPhantomTransaction(
    new Transaction().add(instruction),
    bidder,
    connection,
    escrowRent + vaultRent
  );
  return {
    paymentSignature: signature,
    escrowPda: escrowPda.toBase58(),
    escrowNonce: nonce.toString(),
    auctionPda: auctionPda.toBase58(),
    sequence: Number(prepared.sequence),
  };
}

export async function claimUsdcBidRefund({
  wallet,
  programId: programAddress,
  sequence,
  escrowPda: escrowAddress,
}: {
  wallet: string;
  programId: string;
  sequence: number;
  escrowPda: string;
}) {
  const rpcUrl = getBrowserSolanaRpcUrl();
  const mint = new PublicKey(getRequiredPublicEnv("NEXT_PUBLIC_USDC_MINT_ADDRESS"));
  const bidder = new PublicKey(wallet);
  const programId = new PublicKey(programAddress);
  const escrowPda = new PublicKey(escrowAddress);
  const auctionPda = PublicKey.findProgramAddressSync(
    [new TextEncoder().encode("auction"), u64(BigInt(sequence))],
    programId
  )[0];
  const configPda = PublicKey.findProgramAddressSync(
    [new TextEncoder().encode("config")],
    programId
  )[0];
  const vault = getAssociatedTokenAddressSync(mint, escrowPda, true);
  const destination = getAssociatedTokenAddressSync(mint, bidder);
  const connection = new Connection(rpcUrl, "confirmed");
  if (!(await connection.getAccountInfo(destination, "confirmed"))) {
    throw new Error("The connected wallet no longer has its USDC token account. Recreate it before claiming the refund.");
  }
  const instruction = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: bidder, isSigner: true, isWritable: false },
      { pubkey: configPda, isSigner: false, isWritable: false },
      { pubkey: auctionPda, isSigner: false, isWritable: true },
      { pubkey: escrowPda, isSigner: false, isWritable: true },
      { pubkey: bidder, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(await anchorDiscriminator("claim_refund")),
  });
  return sendPhantomTransaction(new Transaction().add(instruction), bidder, connection);
}

export async function sendUsdcPayment({
  amountUsdc,
  wallet,
}: {
  amountUsdc: number;
  wallet: string;
}) {
  const rpcUrl = getBrowserSolanaRpcUrl();
  const usdcMint = new PublicKey(getRequiredPublicEnv("NEXT_PUBLIC_USDC_MINT_ADDRESS"));
  const treasuryWallet = new PublicKey(getRequiredPublicEnv("NEXT_PUBLIC_TREASURY_WALLET_ADDRESS"));
  const bidderWallet = new PublicKey(wallet);
  const connection = new Connection(rpcUrl, "confirmed");

  const sourceTokenAccount = getAssociatedTokenAddressSync(usdcMint, bidderWallet);
  const treasuryTokenAccount = getAssociatedTokenAddressSync(usdcMint, treasuryWallet);
  const sourceAccount = await connection.getAccountInfo(sourceTokenAccount);

  if (!sourceAccount) {
    throw new Error("This wallet does not have a USDC token account for the configured network.");
  }

  const requestedBaseUnits = toUsdcBaseUnits(amountUsdc);
  const tokenBalance = await connection.getTokenAccountBalance(sourceTokenAccount, "confirmed");
  if (BigInt(tokenBalance.value.amount) < requestedBaseUnits) {
    throw new Error(
      `Not enough USDC. This payment needs ${amountUsdc.toFixed(2)} USDC; your wallet has ${tokenBalance.value.uiAmountString ?? "0"} USDC.`
    );
  }

  const transaction = new Transaction();
  const treasuryAccount = await connection.getAccountInfo(treasuryTokenAccount);

  if (!treasuryAccount) {
    transaction.add(
      createAssociatedTokenAccountInstruction(
        bidderWallet,
        treasuryTokenAccount,
        treasuryWallet,
        usdcMint
      )
    );
  }

  transaction.add(
    createTransferCheckedInstruction(
      sourceTokenAccount,
      usdcMint,
      treasuryTokenAccount,
      bidderWallet,
      requestedBaseUnits,
      USDC_DECIMALS
    )
  );

  const tokenAccountRent = treasuryAccount
    ? 0
    : await connection.getMinimumBalanceForRentExemption(165, "confirmed");
  return sendPhantomTransaction(transaction, bidderWallet, connection, tokenAccountRent);
}

export const sendUsdcBidPayment = sendUsdcPayment;
