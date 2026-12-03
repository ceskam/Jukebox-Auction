import {
  getCurrentAuctionFallback,
  getCurrentAuctionReadOnly,
} from "../../../lib/auction";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AUCTION_READ_TIMEOUT_MS = 3_500;

async function loadCurrentAuctionWithTimeout() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      getCurrentAuctionReadOnly(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Current auction read timed out.")),
          AUCTION_READ_TIMEOUT_MS
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function GET() {
  try {
    return Response.json(await loadCurrentAuctionWithTimeout(), {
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
