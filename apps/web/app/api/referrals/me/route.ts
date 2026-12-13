import { NextResponse } from "next/server";

import {
  ensureUserReferralCode,
  getReferralOwner,
  getUserReferralCode,
} from "../../../../lib/referrals";
import { checkRateLimit, rateLimitResponse } from "../../../../lib/rate-limit";
import { isSameOriginRequest } from "../../../../lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const owner = await getReferralOwner(request);
  if (!owner) {
    return NextResponse.json(
      { success: false, message: "Connect a wallet or sign in by email to get your referral code." },
      { status: 401 }
    );
  }
  try {
    return NextResponse.json({
      success: true,
      referral: await getUserReferralCode(owner.identity),
    });
  } catch (error) {
    return NextResponse.json(
      { success: false, message: error instanceof Error ? error.message : "Could not load referral code." },
      { status: 503 }
    );
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ success: false, message: "Invalid request origin." }, { status: 403 });
  }
  const limit = checkRateLimit(request, { key: "referral-code", limit: 10, windowMs: 60 * 60 * 1000 });
  if (!limit.allowed) return rateLimitResponse(limit.resetAt);
  const owner = await getReferralOwner(request);
  if (!owner) {
    return NextResponse.json(
      { success: false, message: "Connect a wallet or sign in by email to create your referral code." },
      { status: 401 }
    );
  }
  try {
    const body = (await request.json().catch(() => ({}))) as { displayName?: string };
    return NextResponse.json({
      success: true,
      referral: await ensureUserReferralCode(owner, String(body.displayName ?? "")),
    });
  } catch (error) {
    return NextResponse.json(
      { success: false, message: error instanceof Error ? error.message : "Could not create referral code." },
      { status: 503 }
    );
  }
}

