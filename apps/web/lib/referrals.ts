import { createHmac, randomBytes } from "node:crypto";
import { PublicKey } from "@solana/web3.js";

import { sendRewardUsdc } from "./art-drops";
import { getReferralAttribution, getAuthenticatedWallet } from "./security";
import { createSupabaseServerClient } from "./supabase/server";
import { getAuthenticatedUser } from "./user-auth";

export type ReferralLeaderboardEntry = {
  rank: number;
  code: string;
  displayName: string;
  qualifiedViewers: number;
  activeSeconds: number;
  score: number;
  prizeUsdc: number;
};

export type UserReferralCode = {
  code: string;
  displayName: string;
  payoutWallet: string;
  createdAt: string;
};

export type ReferralSourceSummaryEntry = {
  referralCode: string;
  source: string;
  sourceDomain: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  shareChannel: string;
  visits: number;
  qualifiedVisits: number;
  activeSeconds: number;
};

export type ReferralAttributionInput = {
  referrer?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  shareChannel?: string;
};

type ReferralOwner = {
  identity: string;
  payoutWallet: string;
};

type ReferralVisitRow = {
  referral_code: string;
  visitor_hash: string;
  active_seconds: number;
  qualified: boolean;
};

type ReferralCodeRow = {
  code: string;
  display_name: string;
  payout_wallet: string;
  created_at: string;
};

const PRIZES = [10, 3, 2] as const;

function utcDay(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function normalizeDisplayName(value: string) {
  return value.replace(/[^a-zA-Z0-9 _.-]/g, "").replace(/\s+/g, " ").trim().slice(0, 30);
}

function normalizeAttributionValue(value: string | undefined, maxLength: number) {
  return String(value ?? "")
    .replace(/[\r\n\t]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function normalizeSourceDomain(request: Request, referrer: string | undefined) {
  const normalized = normalizeAttributionValue(referrer, 500);
  if (!normalized) return "";
  try {
    const source = new URL(normalized);
    if (source.protocol !== "https:" && source.protocol !== "http:") return "";
    const requestHost = new URL(request.url).hostname.toLowerCase().replace(/^www\./, "");
    const sourceHost = source.hostname.toLowerCase().replace(/^www\./, "");
    return sourceHost === requestHost ? "internal" : sourceHost.slice(0, 253);
  } catch {
    return "";
  }
}

function visitorHash(request: Request) {
  const secret = process.env.WALLET_AUTH_SECRET ?? process.env.ADMIN_TOKEN ?? "";
  if (secret.length < 32) throw new Error("A strong server signing secret is required.");
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  const userAgent = (request.headers.get("user-agent") ?? "").slice(0, 300);
  return createHmac("sha256", secret)
    .update(`${utcDay()}|${forwarded}|${userAgent}`)
    .digest("hex");
}

export async function getReferralOwner(request: Request): Promise<ReferralOwner | undefined> {
  const wallet = getAuthenticatedWallet(request);
  const user = await getAuthenticatedUser(request);
  if (user) {
    return { identity: `credit:${user.id}`, payoutWallet: wallet ?? "" };
  }

  if (wallet) {
    return { identity: `wallet:${wallet}`, payoutWallet: wallet };
  }

  return undefined;
}

function mapUserCode(row: ReferralCodeRow): UserReferralCode {
  return {
    code: row.code,
    displayName: row.display_name || row.code,
    payoutWallet: row.payout_wallet,
    createdAt: row.created_at,
  };
}

export async function getUserReferralCode(ownerIdentity: string) {
  const { data, error } = await createSupabaseServerClient()
    .from("referral_codes")
    .select("code,display_name,payout_wallet,created_at")
    .eq("owner_identity", ownerIdentity)
    .maybeSingle<ReferralCodeRow>();
  if (error) throw new Error(`Could not load your referral code: ${error.message}`);
  return data ? mapUserCode(data) : undefined;
}

export async function ensureUserReferralCode(
  owner: ReferralOwner,
  requestedDisplayName = ""
) {
  const existing = await getUserReferralCode(owner.identity);
  const supabase = createSupabaseServerClient();
  if (existing) {
    if (owner.payoutWallet && existing.payoutWallet !== owner.payoutWallet) {
      const { data, error } = await supabase
        .from("referral_codes")
        .update({ payout_wallet: owner.payoutWallet, promoter_wallet: owner.payoutWallet })
        .eq("owner_identity", owner.identity)
        .select("code,display_name,payout_wallet,created_at")
        .single<ReferralCodeRow>();
      if (error) throw new Error(`Could not attach your payout wallet: ${error.message}`);
      return mapUserCode(data);
    }
    return existing;
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = `ADB-${randomBytes(4).toString("hex").toUpperCase()}`;
    const displayName = normalizeDisplayName(requestedDisplayName) || `Member ${code.slice(-4)}`;
    const { data, error } = await supabase
      .from("referral_codes")
      .insert({
        code,
        label: displayName,
        display_name: displayName,
        owner_identity: owner.identity,
        promoter_wallet: owner.payoutWallet,
        payout_wallet: owner.payoutWallet,
        reward_usdc: 0,
        status: "active",
      })
      .select("code,display_name,payout_wallet,created_at")
      .single<ReferralCodeRow>();
    if (!error && data) return mapUserCode(data);
    if (error?.code === "23505") {
      const raced = await getUserReferralCode(owner.identity);
      if (raced) return raced;
      continue;
    }
    throw new Error(`Could not create your referral code: ${error?.message ?? "Unknown error"}`);
  }
  throw new Error("Could not allocate a unique referral code. Please try again.");
}

export async function recordReferralVisit(
  request: Request,
  requestedCode: string,
  landingPath: string,
  attribution: ReferralAttributionInput = {}
) {
  const code = requestedCode.toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 40);
  const supabase = createSupabaseServerClient();
  const { data: activeCode, error } = await supabase
    .from("referral_codes")
    .select("code,owner_identity")
    .eq("code", code)
    .eq("status", "active")
    .maybeSingle<{ code: string; owner_identity: string }>();
  if (error || !activeCode) throw new Error("Referral code is not active.");

  const owner = await getReferralOwner(request);
  if (owner?.identity === activeCode.owner_identity) {
    throw new Error("Your own referral link cannot count toward the challenge.");
  }

  const hash = visitorHash(request);
  const day = utcDay();
  const { data: existing, error: existingError } = await supabase
    .from("referral_visits")
    .select("referral_code")
    .eq("visitor_hash", hash)
    .eq("visit_day", day)
    .eq("challenge_attribution", true)
    .maybeSingle<{ referral_code: string }>();
  if (existingError) throw new Error(`Could not check referral attribution: ${existingError.message}`);
  if (existing) return existing.referral_code;

  const now = new Date().toISOString();
  const { error: insertError } = await supabase.from("referral_visits").insert({
    referral_code: code,
    visitor_hash: hash,
    landing_path: landingPath.replace(/[\r\n]/g, "").slice(0, 500) || "/",
    visit_day: day,
    last_seen: now,
    active_seconds: 0,
    qualified: false,
    challenge_attribution: true,
    source_domain: normalizeSourceDomain(request, attribution.referrer),
    utm_source: normalizeAttributionValue(attribution.utmSource, 100),
    utm_medium: normalizeAttributionValue(attribution.utmMedium, 100),
    utm_campaign: normalizeAttributionValue(attribution.utmCampaign, 150),
    share_channel: normalizeAttributionValue(attribution.shareChannel, 50),
  });
  if (insertError?.code === "23505") {
    const { data: raced } = await supabase
      .from("referral_visits")
      .select("referral_code")
      .eq("visitor_hash", hash)
      .eq("visit_day", day)
      .eq("challenge_attribution", true)
      .maybeSingle<{ referral_code: string }>();
    if (raced) return raced.referral_code;
  }
  if (insertError) throw new Error(`Could not record referral: ${insertError.message}`);
  return code;
}

export async function getReferralSourceSummary(
  contestDay = utcDay()
): Promise<ReferralSourceSummaryEntry[]> {
  const { data, error } = await createSupabaseServerClient().rpc(
    "get_referral_source_summary",
    { requested_day: contestDay }
  );
  if (error) throw new Error(`Could not load referral sources: ${error.message}`);
  return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
    referralCode: String(row.referral_code ?? ""),
    source: String(row.source ?? "direct / unknown"),
    sourceDomain: String(row.source_domain ?? ""),
    utmSource: String(row.utm_source ?? ""),
    utmMedium: String(row.utm_medium ?? ""),
    utmCampaign: String(row.utm_campaign ?? ""),
    shareChannel: String(row.share_channel ?? ""),
    visits: Number(row.visits ?? 0),
    qualifiedVisits: Number(row.qualified_visits ?? 0),
    activeSeconds: Number(row.active_seconds ?? 0),
  }));
}

export async function touchReferralEngagement(request: Request) {
  const attribution = getReferralAttribution(request);
  if (!attribution?.code) return;
  const { error } = await createSupabaseServerClient().rpc("touch_referral_visit", {
    requested_code: attribution.code,
    requested_visitor_hash: visitorHash(request),
  });
  if (error) throw new Error(`Could not update referral watch time: ${error.message}`);
}

export async function getReferralLeaderboard(
  contestDay = utcDay()
): Promise<ReferralLeaderboardEntry[]> {
  const supabase = createSupabaseServerClient();
  const [{ data: visits, error: visitError }, { data: codes, error: codeError }] = await Promise.all([
    supabase
      .from("referral_visits")
      .select("referral_code,visitor_hash,active_seconds,qualified")
      .eq("visit_day", contestDay)
      .returns<ReferralVisitRow[]>(),
    supabase
      .from("referral_codes")
      .select("code,display_name,payout_wallet,created_at")
      .eq("status", "active")
      .returns<ReferralCodeRow[]>(),
  ]);
  if (visitError || codeError) {
    throw new Error(`Could not load referral leaderboard: ${visitError?.message ?? codeError?.message}`);
  }

  const codeMap = new Map((codes ?? []).map((row) => [row.code, row]));
  const totals = new Map<string, { viewers: Set<string>; activeSeconds: number }>();
  for (const visit of visits ?? []) {
    if (!visit.qualified || !codeMap.has(visit.referral_code)) continue;
    const total = totals.get(visit.referral_code) ?? { viewers: new Set<string>(), activeSeconds: 0 };
    total.viewers.add(visit.visitor_hash);
    total.activeSeconds += Math.min(1800, Math.max(0, Number(visit.active_seconds) || 0));
    totals.set(visit.referral_code, total);
  }

  return [...totals.entries()]
    .map(([code, total]) => ({
      code,
      displayName: codeMap.get(code)?.display_name || code,
      qualifiedViewers: total.viewers.size,
      activeSeconds: total.activeSeconds,
      score: total.viewers.size * 300 + total.activeSeconds,
    }))
    .sort((a, b) =>
      b.qualifiedViewers - a.qualifiedViewers ||
      b.activeSeconds - a.activeSeconds ||
      a.code.localeCompare(b.code)
    )
    .slice(0, 25)
    .map((entry, index) => ({
      ...entry,
      rank: index + 1,
      prizeUsdc: PRIZES[index] ?? 0,
    }));
}

export async function finalizePreviousReferralDay() {
  const previous = new Date();
  previous.setUTCDate(previous.getUTCDate() - 1);
  const contestDay = utcDay(previous);
  const leaderboard = await getReferralLeaderboard(contestDay);
  const winners = leaderboard.slice(0, 3);
  const supabase = createSupabaseServerClient();

  for (const winner of winners) {
    const { data: code } = await supabase
      .from("referral_codes")
      .select("payout_wallet")
      .eq("code", winner.code)
      .maybeSingle<{ payout_wallet: string }>();
    const payoutWallet = code?.payout_wallet ?? "";
    const { error } = await supabase.from("referral_daily_rewards").insert({
      contest_day: contestDay,
      rank: winner.rank,
      referral_code: winner.code,
      qualified_viewers: winner.qualifiedViewers,
      active_seconds: winner.activeSeconds,
      score: winner.score,
      reward_usdc: winner.prizeUsdc,
      payout_wallet: payoutWallet,
      status: payoutWallet ? "pending" : "needs_wallet",
    });
    if (error && error.code !== "23505") {
      throw new Error(`Could not finalize referral place ${winner.rank}: ${error.message}`);
    }
  }

  const { data: pending, error: pendingError } = await supabase
    .from("referral_daily_rewards")
    .select("id,referral_code,reward_usdc,payout_wallet,status")
    .gte("contest_day", utcDay(new Date(previous.getTime() - 30 * 24 * 60 * 60 * 1000)))
    .lte("contest_day", contestDay)
    .in("status", ["pending", "needs_wallet"])
    .order("contest_day", { ascending: true })
    .limit(50)
    .returns<Array<{
      id: string;
      referral_code: string;
      reward_usdc: number | string;
      payout_wallet: string;
      status: string;
    }>>();
  if (pendingError) throw new Error(`Could not load referral payouts: ${pendingError.message}`);

  const results: Array<{ id: string; status: string; signature?: string }> = [];
  for (const reward of pending ?? []) {
    const { data: code } = await supabase
      .from("referral_codes")
      .select("payout_wallet")
      .eq("code", reward.referral_code)
      .maybeSingle<{ payout_wallet: string }>();
    const payoutWallet = reward.payout_wallet || code?.payout_wallet || "";
    if (!payoutWallet) {
      results.push({ id: reward.id, status: "needs_wallet" });
      continue;
    }
    try {
      const normalizedWallet = new PublicKey(payoutWallet).toBase58();
      const { data: claimed } = await supabase
        .from("referral_daily_rewards")
        .update({ status: "processing", payout_wallet: normalizedWallet, payout_error: "" })
        .eq("id", reward.id)
        .in("status", ["pending", "needs_wallet"])
        .select("id")
        .maybeSingle<{ id: string }>();
      if (!claimed) continue;

      let signature = "";
      try {
        const payment = await sendRewardUsdc(normalizedWallet, Number(reward.reward_usdc));
        signature = payment.signature;
        const { error: signatureError } = await supabase
          .from("referral_daily_rewards")
          .update({ payout_signature: signature })
          .eq("id", reward.id)
          .eq("status", "processing");
        if (signatureError) throw new Error("Payout submitted and awaiting manual reconciliation.");
        const confirmation = await payment.connection.confirmTransaction(
          {
            signature,
            blockhash: payment.latest.blockhash,
            lastValidBlockHeight: payment.latest.lastValidBlockHeight,
          },
          "confirmed"
        );
        if (confirmation.value.err) throw new Error("The Solana network reported a failed payout.");
        await supabase
          .from("referral_daily_rewards")
          .update({ status: "paid", paid_at: new Date().toISOString() })
          .eq("id", reward.id)
          .eq("payout_signature", signature);
        results.push({ id: reward.id, status: "paid", signature });
      } catch (error) {
        await supabase
          .from("referral_daily_rewards")
          .update({
            status: signature ? "payout_review" : "pending",
            payout_error: (error instanceof Error ? error.message : "Payout failed").slice(0, 300),
          })
          .eq("id", reward.id);
        results.push({ id: reward.id, status: signature ? "payout_review" : "pending", signature });
      }
    } catch (error) {
      await supabase
        .from("referral_daily_rewards")
        .update({ status: "needs_wallet", payout_error: "Invalid payout wallet." })
        .eq("id", reward.id);
      results.push({ id: reward.id, status: "needs_wallet" });
    }
  }

  return { success: true, contestDay, winners: winners.length, payouts: results };
}

