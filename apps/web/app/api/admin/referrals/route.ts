import { getReferralSourceSummary } from "../../../../lib/referrals";
import { hasAdminSession } from "../../../../lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!hasAdminSession(request)) {
    return Response.json({ success: false, message: "Admin token required." }, { status: 401 });
  }
  try {
    return Response.json({ success: true, sources: await getReferralSourceSummary() });
  } catch (error) {
    return Response.json(
      {
        success: false,
        message: error instanceof Error ? error.message : "Could not load referral sources.",
      },
      { status: 500 }
    );
  }
}
