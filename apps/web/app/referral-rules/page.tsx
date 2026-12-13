export const metadata = {
  title: "Daily Referral Challenge Rules | AdBidCoin",
  description: "Qualification, ranking, anti-abuse, and payout rules for AdBidCoin's daily referral challenge.",
};

export default function ReferralRulesPage() {
  return (
    <main className="page-shell legal-page">
      <nav className="top-nav">
        <Brand />
        <div />
        <a className="ghost-button" href="/#referrals">View leaderboard</a>
      </nav>
      <article className="legal-card">
        <span className="eyebrow">Daily audience challenge</span>
        <h1>Referral Reward Rules</h1>
        <p className="hint">Last updated December 13, 2026</p>
        <p>
          No purchase is necessary. Each UTC day is a separate challenge. AdBidCoin awards
          10 USDC to first place, 3 USDC to second place, and 2 USDC to third place.
        </p>
        <h2>How ranking works</h2>
        <p>
          A referred visitor qualifies after at least 60 seconds of visible, heartbeat-confirmed
          activity on AdBidCoin. Qualified unique viewers determine rank. Verified watch time is
          the first tie-breaker, followed by referral code in alphabetical order.
        </p>
        <h2>Attribution and safeguards</h2>
        <p>
          The first valid referral for a visitor receives that day&apos;s credit. A privacy-preserving
          visitor identifier can count once per UTC day, watch time is capped at 30 minutes per
          viewer, and self-referrals do not count. Automated, purchased, incentivized, duplicated,
          or manipulated traffic may be removed and may disqualify a participant.
        </p>
        <h2>Payouts</h2>
        <p>
          Winners need an authenticated Solana wallet before payout. Rewards are operator-funded
          and normally sent after the daily results are finalized and anti-abuse checks complete.
          A payout may be held for review when data or wallet activity appears invalid.
        </p>
      </article>
      <SiteFooter />
    </main>
  );
}
import Brand from "../../Brand";
import SiteFooter from "../../SiteFooter";

