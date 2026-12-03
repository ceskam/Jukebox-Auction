import { OPENING_BID_USDC } from "./bid-rules";
import { verifyEscrowDeposit } from "./solana-escrow-server";
import { createSupabaseServerClient } from "./supabase/server";

const LEGACY_BLOCK_LENGTH_MS = 15 * 60 * 1000;
const BLOCK_LENGTH_MS = 30 * 60 * 1000;
const START_TIME = Date.UTC(2026, 0, 1, 0, 0, 0);
const THIRTY_MINUTE_SCHEDULE_START = Date.UTC(2026, 8, 21, 7, 0, 0);
const FIRST_THIRTY_MINUTE_SEQUENCE =
  Math.floor(
    (THIRTY_MINUTE_SCHEDULE_START - START_TIME) / LEGACY_BLOCK_LENGTH_MS
  ) + 1;

export interface Auction {
  id: string;
  sequence: number;
  highestBid: number;
  highestEffectiveBid: number;
  leadingBidMultiplier: number;
  leadingQuietBalance: number;
  winner: string | null;
  isHouseBid: boolean;
  houseBidAmount: number;
  housePaymentSignature: string | null;
  houseActivatesAt: number;
  startsAt: number;
  endsAt: number;
  status: "live" | "scheduled" | "ended";
}

export interface Bid {
  id: number;
  auctionId: string;
  wallet: string;
  amountUsdc: number;
  effectiveBidUsdc: number;
  bidMultiplier: number;
  quietBalance: number;
  paymentStatus: string;
  paymentSignature: string | null;
  verificationProvider: string;
  bidSource: "user" | "house";
  createdAt: string;
}

function emptyAuction(sequence: number): Auction {
  const startsAt = getAuctionStartTime(sequence);
  return {
    id: getAuctionIdFromSequence(sequence),
    sequence,
    highestBid: 0,
    highestEffectiveBid: 0,
    leadingBidMultiplier: 1,
    leadingQuietBalance: 0,
    winner: null,
    isHouseBid: false,
    houseBidAmount: 0,
    housePaymentSignature: null,
    houseActivatesAt: Number.POSITIVE_INFINITY,
    startsAt,
    endsAt: getAuctionEndTime(sequence),
    status: getAuctionStatus(sequence),
  };
}

function getAuctionNumber(offset = 0) {
  const now = Date.now();
  const currentSequence =
    now < THIRTY_MINUTE_SCHEDULE_START
      ? Math.floor((now - START_TIME) / LEGACY_BLOCK_LENGTH_MS) + 1
      : FIRST_THIRTY_MINUTE_SEQUENCE +
        Math.floor((now - THIRTY_MINUTE_SCHEDULE_START) / BLOCK_LENGTH_MS);

  return currentSequence + offset;
}

function getAuctionIdFromSequence(sequence: number) {
  return `attention-${sequence}`;
}

function parseAuctionSequence(auctionId: string) {
  const match = /^attention-(\d+)$/.exec(auctionId);
  const sequence = Number(match?.[1]);

  if (!Number.isSafeInteger(sequence) || sequence <= 0) {
    throw new Error("Invalid auction ID.");
  }

  return sequence;
}

function getAuctionStartTime(sequence: number) {
  if (sequence < FIRST_THIRTY_MINUTE_SEQUENCE) {
    return START_TIME + (sequence - 1) * LEGACY_BLOCK_LENGTH_MS;
  }

  return (
    THIRTY_MINUTE_SCHEDULE_START +
    (sequence - FIRST_THIRTY_MINUTE_SEQUENCE) * BLOCK_LENGTH_MS
  );
}

function getAuctionEndTime(sequence: number) {
  return getAuctionStartTime(sequence + 1);
}

function getAuctionStatus(sequence: number): Auction["status"] {
  const currentSequence = getAuctionNumber();

  if (sequence < currentSequence) return "ended";
  if (sequence > currentSequence) return "scheduled";
  return "live";
}

type HighestBidRow = {
  wallet: string;
  amount_usdc: number | string | null;
  effective_bid_usdc: number | string | null;
  bid_multiplier: number | string | null;
  quiet_balance: number | string | null;
  payment_signature: string | null;
  bid_source: "user" | "house" | null;
};

type BidRow = {
  id: number;
  auction_id: string;
  wallet: string;
  amount_usdc: number | string | null;
  effective_bid_usdc: number | string | null;
  bid_multiplier: number | string | null;
  quiet_balance: number | string | null;
  payment_status: string;
  payment_signature: string | null;
  verification_provider: string;
  bid_source: "user" | "house" | null;
  created_at: string;
};

async function getExistingPayment(paymentSignature: string) {
  const supabase = createSupabaseServerClient();
  const { data, error } = await supabase
    .from("bids")
    .select("id, auction_id, wallet, amount_usdc")
    .eq("payment_signature", paymentSignature)
    .limit(1)
    .maybeSingle<{
      id: number;
      auction_id: string;
      wallet: string;
      amount_usdc: number | string;
    }>();

  if (error) {
    throw new Error(`Could not check payment signature: ${error.message}`);
  }

  return data ?? undefined;
}

async function ensureAuction(sequence: number) {
  const id = getAuctionIdFromSequence(sequence);
  const now = new Date().toISOString();
  const supabase = createSupabaseServerClient();

  const { error } = await supabase.from("auctions").upsert(
    {
      id,
      sequence,
      starts_at: getAuctionStartTime(sequence),
      ends_at: getAuctionEndTime(sequence),
      status: getAuctionStatus(sequence),
      created_at: now,
    },
    {
      onConflict: "id",
    }
  );

  if (error) {
    throw new Error(`Could not ensure auction ${id}: ${error.message}`);
  }

  return id;
}

async function getHighestBidBySource(
  auctionId: string,
  bidSource: "user" | "house",
  requireSettled = false
) {
  const supabase = createSupabaseServerClient();
  let query = supabase
    .from("bids")
    .select(
      "wallet, amount_usdc, effective_bid_usdc, bid_multiplier, quiet_balance, payment_signature, bid_source"
    )
    .eq("auction_id", auctionId)
    .eq("payment_status", "verified")
    .eq("bid_source", bidSource);
  if (
    requireSettled &&
    bidSource === "user" &&
    process.env.WINNER_ONLY_AUCTIONS_ENABLED === "true"
  ) query = query.eq("settlement_status", "captured");
  const { data, error } = await query
    .order("effective_bid_usdc", { ascending: false })
    .order("amount_usdc", { ascending: false })
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle<HighestBidRow>();

  if (error) {
    throw new Error(`Could not load highest bid for ${auctionId}: ${error.message}`);
  }

  return data ?? undefined;
}

async function loadAuctionBySequence(
  sequence: number,
  createIfMissing: boolean
): Promise<Auction> {
  const auctionId = createIfMissing
    ? await ensureAuction(sequence)
    : getAuctionIdFromSequence(sequence);
  const highestUserBid = await getHighestBidBySource(
    auctionId,
    "user",
    sequence <= getAuctionNumber()
  );
  const highestBidAmount = Number(highestUserBid?.amount_usdc ?? 0);
  const highestEffectiveBid = Number(
    highestUserBid?.effective_bid_usdc ?? 0
  );
  return {
    ...emptyAuction(sequence),
    highestBid: highestBidAmount,
    highestEffectiveBid,
    leadingBidMultiplier: Number(highestUserBid?.bid_multiplier ?? 1),
    leadingQuietBalance: Number(highestUserBid?.quiet_balance ?? 0),
    winner: highestUserBid?.wallet ?? null,
  };
}

export function getAuctionBySequence(sequence: number): Promise<Auction> {
  return loadAuctionBySequence(sequence, true);
}

export function getAuctionBySequenceReadOnly(sequence: number): Promise<Auction> {
  return loadAuctionBySequence(sequence, false);
}

export function getAuctionById(auctionId: string): Promise<Auction> {
  const sequence = parseAuctionSequence(auctionId);
  const currentSequence = getAuctionNumber();

  if (sequence < currentSequence || sequence > currentSequence + 1) {
    throw new Error("Auction is outside the active bidding window.");
  }

  return getAuctionBySequence(sequence);
}

export function getCurrentAuction(): Promise<Auction> {
  return getAuctionBySequence(getAuctionNumber());
}

export function getNextAuction(): Promise<Auction> {
  return getAuctionBySequence(getAuctionNumber(1));
}

export function getCurrentAuctionReadOnly(): Promise<Auction> {
  return getAuctionBySequenceReadOnly(getAuctionNumber());
}

export function getNextAuctionReadOnly(): Promise<Auction> {
  return getAuctionBySequenceReadOnly(getAuctionNumber(1));
}

export function getCurrentAuctionFallback(): Auction {
  return emptyAuction(getAuctionNumber());
}

export function getNextAuctionFallback(): Auction {
  return emptyAuction(getAuctionNumber(1));
}

export async function ensureActiveAuctionSchedule() {
  const currentSequence = getAuctionNumber();
  await Promise.all([
    ensureAuction(currentSequence),
    ensureAuction(currentSequence + 1),
  ]);
}

export async function getBidHistory(auctionId: string, limit = 8): Promise<Bid[]> {
  const supabase = createSupabaseServerClient();
  const { data, error } = await supabase
    .from("bids")
    .select(
      "id, auction_id, wallet, amount_usdc, effective_bid_usdc, bid_multiplier, quiet_balance, payment_status, payment_signature, verification_provider, bid_source, created_at"
    )
    .eq("auction_id", auctionId)
    .eq("payment_status", "verified")
    .eq("bid_source", "user")
    .order("created_at", { ascending: false })
    .limit(limit)
    .returns<BidRow[]>();

  if (error) {
    throw new Error(`Could not load bid history for ${auctionId}: ${error.message}`);
  }

  return (data ?? []).map((bid) => ({
    id: bid.id,
    auctionId: bid.auction_id,
    wallet: bid.wallet,
    amountUsdc: Number(bid.amount_usdc ?? 0),
    effectiveBidUsdc: Number(bid.effective_bid_usdc ?? bid.amount_usdc ?? 0),
    bidMultiplier: Number(bid.bid_multiplier ?? 1),
    quietBalance: Number(bid.quiet_balance ?? 0),
    paymentStatus: bid.payment_status,
    paymentSignature: bid.payment_signature,
    verificationProvider: bid.verification_provider,
    bidSource: bid.bid_source ?? "user",
    createdAt: bid.created_at,
  }));
}

export async function placeBid(
  amountUsdc: number,
  wallet: string,
  requestedAuctionId: string,
  paymentSignature?: string | null,
  escrowPda = "",
  escrowNonce = "",
  auctionPda = "",
  escrowSequence = 0
) {
  const nextAuction = await getNextAuction();
  const roundedAmount = Math.round(amountUsdc * 100) / 100;

  if (!Number.isFinite(roundedAmount) || roundedAmount < OPENING_BID_USDC) {
    return {
      success: false,
      message: `The opening bid is ${OPENING_BID_USDC.toFixed(2)} USDC.`,
      auction: nextAuction,
    };
  }

  if (!paymentSignature) {
    return {
      success: false,
      message: "A confirmed Solana USDC transaction signature is required.",
      auction: nextAuction,
    };
  }

  const existingPayment = await getExistingPayment(paymentSignature);

  if (existingPayment) {
    const existingAmount = Number(existingPayment.amount_usdc);
    const existingAuction = await getAuctionBySequence(
      parseAuctionSequence(existingPayment.auction_id)
    );

    if (
      existingPayment.wallet !== wallet ||
      existingAmount !== roundedAmount ||
      existingPayment.auction_id !== requestedAuctionId
    ) {
      return {
        success: false,
        message: "This payment receipt is already attached to a different bid.",
        auction: existingAuction,
      };
    }

    return {
      success: true,
      message: "This payment was already verified and recorded.",
      auction: existingAuction,
      bidHistory: await getBidHistory(existingAuction.id),
    };
  }

  const paymentStore = createSupabaseServerClient();
  const { data: sponsorPayment } = await paymentStore
    .from("sponsor_orders")
    .select("id")
    .eq("payment_signature", paymentSignature)
    .maybeSingle();
  if (sponsorPayment) {
    return {
      success: false,
      message: "This payment receipt is already attached to a sponsor package.",
      auction: nextAuction,
    };
  }

  if (!escrowPda || !escrowNonce || !auctionPda || !Number.isSafeInteger(escrowSequence)) {
    return { success: false, message: "Complete Solana escrow evidence is required.", auction: nextAuction };
  }
  try {
    const targetAuction = await getAuctionBySequence(escrowSequence);
    if (targetAuction.id !== requestedAuctionId || escrowSequence > nextAuction.sequence) {
      return { success: false, message: "This escrow does not belong to an active auction.", auction: nextAuction };
    }
    await verifyEscrowDeposit({
      sequence: escrowSequence,
      auctionPda,
      escrowPda,
      wallet,
      amountUsdc: roundedAmount,
      nonce: escrowNonce,
      signature: paymentSignature,
    });
    const supabase = createSupabaseServerClient();
    const { data: bidId, error } = await supabase.rpc("record_wallet_escrow_bid", {
      requested_auction_id: requestedAuctionId,
      requested_wallet: wallet,
      requested_amount: roundedAmount,
      requested_escrow_pda: escrowPda,
      requested_deposit_signature: paymentSignature,
    });
    if (error) throw new Error(error.message);
    const updatedAuction = await getAuctionBySequence(escrowSequence);
    return {
      success: true,
      bidId: Number(bidId),
      message: updatedAuction.winner === wallet
        ? `Your ${roundedAmount.toFixed(2)} USDC escrow bid is leading.`
        : "Your USDC escrow was recorded. A higher bid will cause it to be refunded after settlement.",
      auction: updatedAuction,
      bidHistory: await getBidHistory(updatedAuction.id),
      campaignConversion: { event: "verified_user_bid" as const, value_usd: roundedAmount },
    };
  } catch (error) {
    return {
      success: false,
      message: error instanceof Error ? error.message : "Could not verify the Solana escrow deposit.",
      auction: nextAuction,
    };
  }
}

export const auctionTiming = {
  blockLengthMs: BLOCK_LENGTH_MS,
  legacyBlockLengthMs: LEGACY_BLOCK_LENGTH_MS,
  thirtyMinuteScheduleStart: THIRTY_MINUTE_SCHEDULE_START,
  firstThirtyMinuteSequence: FIRST_THIRTY_MINUTE_SEQUENCE,
  startTime: START_TIME,
};
