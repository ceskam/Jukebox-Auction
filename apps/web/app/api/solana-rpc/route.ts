import { PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { checkRateLimit, rateLimitResponse } from "../../../lib/rate-limit";
import { getAuthenticatedWallet, isSameOriginRequest } from "../../../lib/security";

export const runtime = "nodejs";

const MAX_BODY_BYTES = 64 * 1024;
const MAX_BATCH_SIZE = 10;
const READ_METHODS = new Set([
  "getAccountInfo",
  "getBlockHeight",
  "getLatestBlockhash",
  "getSignatureStatuses",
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

function validateReadRequest(request: RpcRequest) {
  if (request.method === "getAccountInfo") {
    return Array.isArray(request.params) && validPublicKey(request.params[0]);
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

  try {
    const transaction = Transaction.from(Buffer.from(request.params[0], "base64"));
    if (transaction.feePayer?.toBase58() !== wallet) return false;
    const walletSignature = transaction.signatures.find(({ publicKey }) => publicKey.toBase58() === wallet)?.signature;
    if (!walletSignature) return false;

    const allowedPrograms = new Set([
      SystemProgram.programId.toBase58(),
      TOKEN_PROGRAM_ID.toBase58(),
      ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(),
      process.env.SOLANA_ESCROW_PROGRAM_ID ?? "",
    ]);
    return transaction.instructions.every((instruction) => allowedPrograms.has(instruction.programId.toBase58()));
  } catch {
    return false;
  }
}

function validateRpcRequest(value: unknown, wallet: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const request = value as RpcRequest;
  if (request.jsonrpc !== "2.0" || !(typeof request.id === "string" || typeof request.id === "number")) return false;
  if (typeof request.method !== "string") return false;
  if (READ_METHODS.has(request.method)) return validateReadRequest(request);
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
