const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("winner-only settlement runs when the attention block starts", () => {
  const source = read("apps/web/lib/settlements.ts");
  assert.match(source, /\.lte\("starts_at", nowMs\)/);
  assert.doesNotMatch(source, /\.lte\("ends_at", nowMs\)/);
});

test("card bidding appears before unavailable wallet bidding", () => {
  const source = read("apps/web/app/page.tsx");
  assert.ok(source.indexOf("<CardBidAccount") < source.indexOf("<BidButton"));
  assert.match(source, /href="#card-bidding">Bid with Card/);
});

test("card bidding exposes availability before sign-in and clears expired sessions", () => {
  const component = read("apps/web/CardBidAccount.tsx");
  const availabilityRoute = read("apps/web/app/api/card-bids/availability/route.ts");
  assert.match(component, /fetch\("\/api\/card-bids\/availability"/);
  assert.match(component, /response\.status === 401/);
  assert.match(component, /Your secure sign-in expired/);
  assert.match(availabilityRoute, /getCardBidAvailability\(\)/);
});

test("share graphics use ImageResponse-compatible flex layouts", () => {
  const source = read("apps/web/app/api/reports/[auctionId]/image/route.ts");
  assert.doesNotMatch(source, /display: "grid"/);
  assert.match(source, /ADBIDCOIN · VERIFIED PERFORMANCE/);
  assert.match(source, /metric\("Impressions"/);
  assert.match(source, /metric\("Link clicks"/);
});

test("Art Drops are capped at ten randomized 2.50 USDC opportunities per UTC day", () => {
  const source = read("apps/web/lib/art-drops.ts");
  assert.match(source, /return 2\.5;/);
  assert.match(source, /return 25;/);
  assert.match(source, /minimum: 1\.5, maximum: 3\.3/);
  assert.match(source, /\.neq\("status", "cancelled"\)/);
});

test("X report links include per-block campaign attribution", () => {
  const source = read("apps/web/lib/reports.ts");
  assert.match(source, /utm_source/);
  assert.match(source, /utm_campaign/);
  assert.match(source, /block_\$\{report\.blockSequence\}/);
});
