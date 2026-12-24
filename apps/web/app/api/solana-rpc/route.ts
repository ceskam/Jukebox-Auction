import {
  ComputeBudgetProgram,
  Message,
  PublicKey,
  SystemProgram,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { checkRateLimit, rateLimitResponse } from "../../../lib/rate-limit";
import { getAuthenticatedWallet, isSameOriginRequest } from "../../../lib/security";

export const runtime = "nodejs";

const MAX_BODY_BYTES = 64 * 1024;
const MAX_BATCH_SIZE = 10;
const READ_METHODS = new Set([
  "getAccountInfo",
  "getBalance",
  "getBlockHeight",
  "getFeeForMessage",
  "getLatestBlockhash",
  "getMinimumBalanceForRentExemption",
  "getSignatureStatuses",
  "getTokenAccountBalance",
  "simulateTransaction",
]);

type RpcRequest = {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
};

function privateRpcUrl() {
  const value = process.env.SOLANA_PRIVATE_RPC_URL ?? process.env.SOLANA_RPC_URL ?? "";
  if (!value) throw new Error("Private Solana RPC is not configured.");
  const parsed = new URL(value);
  if (parsed.protocol !== "https:") throw new Error("Private Solana RPC must use HTTPS.");
  return parsed.toString();
}

function validPublicKey(value: unknown) {
  if (typeof value !== "string") return false;
  try {
    new PublicKey(value);
    return true;
  } catch {
    return false;
  }
}

function allowedProgramIds() {
  return new Set([
    SystemProgram.programId.toBase58(),
    ComputeBudgetProgram.programId.toBase58(),
    TOKEN_PROGRAM_ID.toBase58(),
    ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(),
    process.env.SOLANA_ESCROW_PROGRAM_ID ?? "",
  ]);
}

function validTransactionPrograms(transaction: Transaction) {
  const allowed = allowedProgramIds();
  return (
    transaction.instructions.length > 0 &&
    transaction.instructions.length <= 8 &&
    transaction.instructions.every((instruction) => allowed.has(instruction.programId.toBase58()))
  );
}

function validSignedSubmissionPrograms(transaction: Transaction) {
  if (transaction.instructions.length === 0 || transaction.instructions.length > 12) return false;
  const programIds = transaction.instructions.map((instruction) => instruction.programId.toBase58());
  const escrowProgramId = process.env.SOLANA_ESCROW_PROGRAM_ID ?? "";

  // Phantom can append wallet-managed fee and safety instructions after the
  // unsigned transaction has passed our strict simulation allowlist. A signed
  // escrow submission must still contain the configured AdBidCoin program.
  if (escrowProgramId && programIds.includes(escrowProgramId)) return true;

  // Retain support for the legacy direct-USDC path without permitting an
  // arbitrary signed transaction through the private RPC relay.
  const allowed = allowedProgramIds();
  return programIds.every((programId) => allowed.has(programId));
}

function validVersionedSignedSubmission(encoded: Buffer, wallet: string) {
  try {
    const transaction = VersionedTransaction.deserialize(encoded);
    const message = transaction.message;

    // Address lookup tables would prevent the relay from validating every
    // program id without an additional RPC fetch. Bid deposits do not need
    // them, so reject those transactions rather than weakening validation.
    if (message.addressTableLookups.length > 0) return false;
    if (message.staticAccountKeys[0]?.toBase58() !== wallet) return false;
    if (message.compiledInstructions.length === 0 || message.compiledInstructions.length > 12) return false;

    const walletSignature = transaction.signatures[0];
    if (!walletSignature || walletSignature.every((byte) => byte === 0)) return false;

    const programIds = message.compiledInstructions.map((instruction) =>
      message.staticAccountKeys[instruction.programIdIndex]?.toBase58()
    );
    if (programIds.some((programId) => !programId)) return false;

    const escrowProgramId = process.env.SOLANA_ESCROW_PROGRAM_ID ?? "";
    if (escrowProgramId && programIds.includes(escrowProgramId)) return true;

    const allowed = allowedProgramIds();
    return programIds.every((programId) => Boolean(programId && allowed.has(programId)));
  } catch {
    return false;
  }
}

function validCompiledMessage(message: Message, wallet: string) {
  if (message.accountKeys[0]?.toBase58() !== wallet || message.instructions.length > 8) return false;
  const allowed = allowedProgramIds();
  return message.instructions.every((instruction) => {
    const programId = message.accountKeys[instruction.programIdIndex];
    return Boolean(programId && allowed.has(programId.toBase58()));
  });
}

function configuredUsdcMint() {
  const value = process.env.SOLANA_USDC_MINT_ADDRESS ?? process.env.NEXT_PUBLIC_USDC_MINT_ADDRESS ?? "";
  return validPublicKey(value) ? new PublicKey(value) : undefined;
}

function validateReadRequest(request: RpcRequest, wallet: string) {
  if (request.method === "getAccountInfo") {
    return Array.isArray(request.params) && validPublicKey(request.params[0]);
  }
  if (request.method === "getBalance") {
    return Array.isArray(request.params) && request.params[0] === wallet;
  }
  if (request.method === "getTokenAccountBalance") {
    const mint = configuredUsdcMint();
    if (!mint || !Array.isArray(request.params)) return false;
    const expectedAccount = getAssociatedTokenAddressSync(mint, new PublicKey(wallet)).toBase58();
    return request.params[0] === expectedAccount;
  }
  if (request.method === "getMinimumBalanceForRentExemption") {
    const size = Array.isArray(request.params) ? request.params[0] : undefined;
    return Number.isInteger(size) && Number(size) >= 0 && Number(size) <= 1024;
  }
  if (request.method === "getFeeForMessage") {
    const encoded = Array.isArray(request.params) ? request.params[0] : undefined;
    if (typeof encoded !== "string" || encoded.length > 2_000) return false;
    try {
      return validCompiledMessage(Message.from(Buffer.from(encoded, "base64")), wallet);
    } catch {
      return false;
    }
  }
  if (request.method === "simulateTransaction") {
    const encoded = Array.isArray(request.params) ? request.params[0] : undefined;
    const config = Array.isArray(request.params) ? request.params[1] : undefined;
    if (typeof encoded !== "string" || encoded.length > 4_000) return false;
    if (config && (typeof config !== "object" || Array.isArray(config))) return false;
    const options = (config ?? {}) as Record<string, unknown>;
    if (options.sigVerify !== false || (options.encoding && options.encoding !== "base64")) return false;
    try {
      const transaction = Transaction.from(Buffer.from(encoded, "base64"));
      return transaction.feePayer?.toBase58() === wallet && validTransactionPrograms(transaction);
    } catch {
      return false;
    }
  }
  if (request.method === "getSignatureStatuses") {
    const signatures = Array.isArray(request.params) ? request.params[0] : undefined;
    return (
      Array.isArray(signatures) &&
      signatures.length > 0 &&
      signatures.length <= 5 &&
      signatures.every((signature) => typeof signature === "string" && signature.length >= 64 && signature.length <= 96)
    );
  }
  return request.method === "getLatestBlockhash" || request.method === "getBlockHeight";
}

function validateSignedTransaction(request: RpcRequest, wallet: string) {
  if (request.method !== "sendTransaction" || !Array.isArray(request.params) || typeof request.params[0] !== "string") {
    return false;
  }

  const encoded = Buffer.from(request.params[0], "base64");
  try {
    const transaction = Transaction.from(encoded);
    if (transaction.feePayer?.toBase58() !== wallet) return false;
    const walletSignature = transaction.signatures.find(({ publicKey }) => publicKey.toBase58() === wallet)?.signature;
    if (!walletSignature) return false;

    return validSignedSubmissionPrograms(transaction);
  } catch {
    return validVersionedSignedSubmission(encoded, wallet);
  }
}

function validateRpcRequest(value: unknown, wallet: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const request = value as RpcRequest;
  if (request.jsonrpc !== "2.0" || !(typeof request.id === "string" || typeof request.id === "number")) return false;
  if (typeof request.method !== "string") return false;
  if (READ_METHODS.has(request.method)) return validateReadRequest(request, wallet);
  return validateSignedTransaction(request, wallet);
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return Response.json({ error: "Invalid request origin." }, { status: 403 });
  }

  const wallet = getAuthenticatedWallet(request);
  if (!wallet) {
    return Response.json({ error: "Reconnect Phantom to use Solana wallet bidding." }, { status: 401 });
  }

  const limit = checkRateLimit(request, { key: `solana-rpc:${wallet}`, limit: 120, windowMs: 60_000 });
  if (!limit.allowed) return rateLimitResponse(limit.resetAt);

  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (declaredLength > MAX_BODY_BYTES) {
    return Response.json({ error: "Solana RPC request is too large." }, { status: 413 });
  }

  let rawBody = "";
  let payload: unknown;
  try {
    rawBody = await request.text();
    if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) throw new Error("Request is too large.");
    payload = JSON.parse(rawBody);
  } catch {
    return Response.json({ error: "Invalid Solana RPC request." }, { status: 400 });
  }

  const calls = Array.isArray(payload) ? payload : [payload];
  if (calls.length === 0 || calls.length > MAX_BATCH_SIZE || !calls.every((call) => validateRpcRequest(call, wallet))) {
    console.warn("[solana-rpc] rejected request", {
      wallet,
      methods: calls.map((call) =>
        call && typeof call === "object" && !Array.isArray(call) ? String((call as RpcRequest).method ?? "unknown") : "invalid"
      ),
    });
    return Response.json({ error: "Solana RPC method or parameters are not allowed." }, { status: 400 });
  }

  try {
    const upstream = await fetch(privateRpcUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: rawBody,
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    const responseBody = await upstream.text();
    return new Response(responseBody, {
      status: upstream.status,
      headers: {
        "Content-Type": upstream.headers.get("content-type") ?? "application/json",
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return Response.json({ error: "The private Solana RPC did not respond in time." }, { status: 502 });
  }
}
