import { getCardBidAvailability, getCardBidFeePercent } from "../../../../lib/card-bids";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json({
    success: true,
    feePercent: getCardBidFeePercent(),
    stripe: getCardBidAvailability(),
  });
}
