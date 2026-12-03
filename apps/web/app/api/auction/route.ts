import {
  getCurrentAuctionFallback,
  getCurrentAuctionReadOnly,
} from "../../../lib/auction";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(await getCurrentAuctionReadOnly(), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.warn(
      "Could not load the current auction; returning the schedule-only fallback.",
      error
    );
    return Response.json(
      { ...getCurrentAuctionFallback(), degraded: true },
      { headers: { "Cache-Control": "no-store" } }
    );
  }
}
