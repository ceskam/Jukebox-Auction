import { timingSafeEqual } from "node:crypto";

import { finalizePreviousReferralDay } from "../../../../lib/referrals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function hasValidCronSecret(request: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  const supplied = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  const suppliedBytes = Buffer.from(supplied);
  const expectedBytes = Buffer.from(expected);
  return Boolean(
    secret.length >= 32 &&
      suppliedBytes.length === expectedBytes.length &&
      timingSafeEqual(suppliedBytes, expectedBytes)
  );
}

export async function GET(request: Request) {
  if (!hasValidCronSecret(request)) {
    return Response.json({ success: false }, { status: 401 });
  }
  try {
    return Response.json(await finalizePreviousReferralDay(), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.error("Referral reward finalization failed.", error);
    return Response.json(
      { success: false, message: error instanceof Error ? error.message : "Referral finalization failed." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}

