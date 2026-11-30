import { getAuthenticatedWallet, isSameOriginRequest } from "../../../../lib/security";
import { checkRateLimit, rateLimitResponse } from "../../../../lib/rate-limit";
import {
  getAuctionEscrowState,
  getBidEscrowState,
  getEscrowAvailability,
  verifyRefundClaim,
} from "../../../../lib/solana-escrow-server";
import { createSupabaseServerClient } from "../../../../lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const limit = checkRateLimit(request, { key: "wallet-refunds-read", limit: 30, windowMs: 30 * 60 * 1000 });
  if (!limit.allowed) return rateLimitResponse(limit.resetAt);
  const wallet = getAuthenticatedWallet(request);
  if (!wallet) return Response.json({ success: false, message: "Reconnect Phantom." }, { status: 401 });
  const availability = getEscrowAvailability();
  if (!availability.enabled) return Response.json({ success: false, message: availability.reason }, { status: 503 });
  const supabase = createSupabaseServerClient();
  const { data: rows, error } = await supabase
    .from("wallet_bid_escrows")
    .select("id,auction_id,bid_id,amount_usdc,escrow_pda,status,settlement_signature,created_at")
    .eq("wallet", wallet)
    .in("status", ["deposited", "settle_pending", "refund_pending", "refunded"])
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) return Response.json({ success: false, message: "Refund records are unavailable." }, { status: 503 });
  const auctionIds = [...new Set((rows ?? []).map((row: any) => row.auction_id))];
  const { data: auctions } = auctionIds.length
    ? await supabase.from("auctions").select("id,sequence,starts_at").in("id", auctionIds)
    : { data: [] as any[] };
  const auctionById = new Map((auctions ?? []).map((auction: any) => [auction.id, auction]));
  const refunds = await Promise.all((rows ?? []).map(async (row: any) => {
    const auction = auctionById.get(row.auction_id) as any;
    if (!auction) return { ...row, refundable: false, reason: "Auction record is unavailable." };
    const [bidState, auctionState] = await Promise.all([
      getBidEscrowState(row.escrow_pda),
      getAuctionEscrowState(Number(auction.sequence)),
    ]);
    if (row.status === "refunded" || bidState?.status === 2) {
      return { ...row, sequence: Number(auction.sequence), programId: availability.programId, refundable: false, terminal: true };
    }
    const isWinner = auctionState?.winnerKind === 1 && auctionState.winningBid.toBase58() === row.escrow_pda;
    const emergencyReady = Date.now() >= Number(auction.starts_at) + 2 * 60 * 60 * 1000;
    const refundable = Boolean(bidState?.status === 0 && !isWinner && (auctionState?.finalized || emergencyReady));
    return {
      ...row,
      sequence: Number(auction.sequence),
      programId: availability.programId,
      refundable,
      terminal: false,
      reason: isWinner ? "This is the winning wallet bid." : refundable ? "" : "Refund becomes available after settlement or the safety timeout.",
    };
  }));
  return Response.json({ success: true, refunds }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return Response.json({ success: false, message: "Invalid request origin." }, { status: 403 });
  const limit = checkRateLimit(request, { key: "wallet-refunds-write", limit: 12, windowMs: 30 * 60 * 1000 });
  if (!limit.allowed) return rateLimitResponse(limit.resetAt);
  const wallet = getAuthenticatedWallet(request);
  if (!wallet) return Response.json({ success: false, message: "Reconnect Phantom." }, { status: 401 });
  const body = await request.json().catch(() => ({}));
  const escrowPda = String(body.escrowPda ?? "");
  const signature = String(body.signature ?? "");
  if (!escrowPda || !signature) return Response.json({ success: false, message: "Complete refund evidence is required." }, { status: 400 });
  const supabase = createSupabaseServerClient();
  const { data: row, error } = await supabase
    .from("wallet_bid_escrows")
    .select("id,bid_id,wallet,escrow_pda")
    .eq("escrow_pda", escrowPda)
    .eq("wallet", wallet)
    .single<any>();
  if (error || !row) return Response.json({ success: false, message: "Refund record was not found." }, { status: 404 });
  try {
    await verifyRefundClaim({ escrowPda, wallet, signature });
    const updatedAt = new Date().toISOString();
    await Promise.all([
      supabase.from("wallet_bid_escrows").update({ status: "refunded", settlement_signature: signature, failure_reason: "", updated_at: updatedAt }).eq("id", row.id),
      supabase.from("bids").update({ settlement_status: "refunded", settlement_reference: signature }).eq("id", row.bid_id),
    ]);
    return Response.json({ success: true, signature });
  } catch (claimError) {
    return Response.json({ success: false, message: claimError instanceof Error ? claimError.message : "Refund could not be verified." }, { status: 400 });
  }
}
