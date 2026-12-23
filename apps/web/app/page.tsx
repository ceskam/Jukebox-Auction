import BidButton from "../BidButton";
import WalletConnect from "../WalletConnect";
import CountdownTimer from "../CountdownTimer";
import AttentionOwner from "../AttentionOwner";
import AttentionEditor from "../AttentionEditor";
import AttentionDisplay from "../AttentionDisplay";
import TrackPageView from "../TrackPageView";
import AutoRefresh from "../AutoRefresh";
import CommunityCard from "../CommunityCard";
import ShareAuction from "../ShareAuction";
import CompanyCard from "../CompanyCard";
import SiteFooter from "../SiteFooter";
import Brand from "../Brand";
import ReferralCapture from "../ReferralCapture";
import ReferralRewards from "../ReferralRewards";
import ArtDrops from "../ArtDrops";
import CardBidAccount from "../CardBidAccount";
import { getMinimumBidUsdc } from "../lib/bid-rules";
import {
  getBidHistory,
  getCurrentAuctionFallback,
  getCurrentAuctionReadOnly,
  getNextAuctionFallback,
  getNextAuctionReadOnly,
} from "../lib/auction";
import {
  getAttentionContentForAuction,
  getLatestWinnerAttentionContent,
} from "../lib/attention";
import { getPlatformMetrics, type PlatformMetrics } from "../lib/metrics";
import {
  getWalletFromSessionToken,
  WALLET_SESSION_COOKIE,
} from "../lib/security";
import { getSolscanTransactionUrl } from "../lib/solscan";
import { getPublicArtDrops } from "../lib/art-drops";
import { getRecentAttentionBlockReports } from "../lib/reports";
import { getEscrowAvailability } from "../lib/solana-escrow-server";
import { getReferralLeaderboard, type ReferralLeaderboardEntry } from "../lib/referrals";
import { cookies, headers } from "next/headers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function shortWallet(wallet: string) {
  if (wallet.startsWith("credit:")) return "Credit bidder";
  return `${wallet.slice(0, 4)}...${wallet.slice(-4)}`;
}

function firstSearchParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

async function loadOptional<T>(
  label: string,
  loader: () => Promise<T>,
  fallback: T
) {
  try {
    return await withTimeout(loader(), label);
  } catch (error) {
    console.warn(`Could not load ${label}: ${getErrorMessage(error)}`);
    return fallback;
  }
}

const HOMEPAGE_DATA_TIMEOUT_MS = 3_500;

async function withTimeout<T>(promise: Promise<T>, label: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out.`)),
          HOMEPAGE_DATA_TIMEOUT_MS
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function loadAuctionSnapshot<T>(
  label: string,
  loader: () => Promise<T>,
  fallback: T
) {
  try {
    return { value: await withTimeout(loader(), label), available: true };
  } catch (error) {
    console.warn(`Could not load ${label}: ${getErrorMessage(error)}`);
    return { value: fallback, available: false };
  }
}

const EMPTY_PLATFORM_METRICS: PlatformMetrics = {
  totalViews: 0,
  totalBidUsdc: 0,
  totalLinkClicks: 0,
};

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const resolvedSearchParams = await searchParams;
  const referralCode = firstSearchParam(resolvedSearchParams.ref);
  const requestHeaders = await headers();
  const referralReferrer = requestHeaders.get("referer") ?? "";
  const utmSource = firstSearchParam(resolvedSearchParams.utm_source);
  const utmMedium = firstSearchParam(resolvedSearchParams.utm_medium);
  const utmCampaign = firstSearchParam(resolvedSearchParams.utm_campaign);
  const shareChannel = firstSearchParam(resolvedSearchParams.share_channel);
  const cookieStore = await cookies();
  const authenticatedWallet = getWalletFromSessionToken(
    cookieStore.get(WALLET_SESSION_COOKIE)?.value
  );
  const [currentAuctionResult, nextAuctionResult, referralLeaderboard] = await Promise.all([
    loadAuctionSnapshot(
      "current auction",
      getCurrentAuctionReadOnly,
      getCurrentAuctionFallback()
    ),
    loadAuctionSnapshot(
      "next auction",
      getNextAuctionReadOnly,
      getNextAuctionFallback()
    ),
    loadOptional<ReferralLeaderboardEntry[]>(
      "daily referral leaderboard",
      () => getReferralLeaderboard(),
      []
    ),
  ]);
  const currentAuction = currentAuctionResult.value;
  const nextAuction = nextAuctionResult.value;
  const auctionDataDegraded =
    !currentAuctionResult.available || !nextAuctionResult.available;
  let displayedAttention: Awaited<
    ReturnType<typeof getLatestWinnerAttentionContent>
  >;
  let loadedEditorAttention: Awaited<
    ReturnType<typeof getAttentionContentForAuction>
  >;
  let liveBids: Awaited<ReturnType<typeof getBidHistory>>;
  let platformMetrics: PlatformMetrics;
  let artDrops: Awaited<ReturnType<typeof getPublicArtDrops>>;
  let recentReports: Awaited<ReturnType<typeof getRecentAttentionBlockReports>>;

  if (auctionDataDegraded) {
    displayedAttention = undefined;
    loadedEditorAttention = undefined;
    liveBids = [];
    platformMetrics = EMPTY_PLATFORM_METRICS;
    artDrops = { active: undefined, recent: [] };
    recentReports = [];
  } else {
    [
      displayedAttention,
      loadedEditorAttention,
      liveBids,
      platformMetrics,
      artDrops,
      recentReports,
    ] = await Promise.all([
      loadOptional<Awaited<ReturnType<typeof getLatestWinnerAttentionContent>>>(
        "latest winning attention content",
        getLatestWinnerAttentionContent,
        undefined
      ),
      authenticatedWallet && authenticatedWallet === currentAuction.winner
        ? loadOptional<
            Awaited<ReturnType<typeof getAttentionContentForAuction>>
          >(
            "winner attention editor content",
            () => getAttentionContentForAuction(currentAuction.id),
            undefined
          )
        : Promise.resolve(undefined),
      loadOptional<Awaited<ReturnType<typeof getBidHistory>>>(
        "live bids",
        () => getBidHistory(nextAuction.id, 6),
        []
      ),
      loadOptional(
        "platform metrics",
        getPlatformMetrics,
        EMPTY_PLATFORM_METRICS
      ),
      loadOptional("Art Drops", getPublicArtDrops, {
        active: undefined,
        recent: [],
      }),
      loadOptional(
        "attention block reports",
        () => getRecentAttentionBlockReports(3),
        []
      ),
    ]);
  }
  const isRepostedWinner = Boolean(
    displayedAttention && displayedAttention.auctionId !== currentAuction.id
  );
  const editorAttention =
    loadedEditorAttention?.wallet === authenticatedWallet
      ? loadedEditorAttention
      : undefined;
  const walletEscrow = getEscrowAvailability();
  return (
    <main className="page-shell">
      <ReferralCapture
        code={referralCode}
        referrer={referralReferrer}
        utmSource={utmSource}
        utmMedium={utmMedium}
        utmCampaign={utmCampaign}
        shareChannel={shareChannel}
      />
      <AutoRefresh />
      <TrackPageView
        auctionId={currentAuction.id}
        featuredContentAuctionId={displayedAttention?.auctionId ?? ""}
      />

      <nav className="top-nav">
        <Brand />
        <div className="nav-links" aria-label="Primary navigation">
          <a href="#auction">Auction</a>
          <a href="#card-bidding">Bid with card</a>
          <a href="#leaderboard">Leaderboard</a>
          <a href="#how-it-works">How it works</a>
          <a href="#community">Community</a>
          <a href="#art-drops">Art drops</a>
          <a href="#referrals">Referral rewards</a>
          <a href="#share">Share</a>
          <a href="/about">Company</a>
          <a href="/white-paper">White paper</a>
        </div>
        <WalletConnect />
      </nav>

      {auctionDataDegraded && (
        <section className="service-notice" role="status" aria-live="polite">
          <strong>Live auction data is reconnecting.</strong>
          <span>
            The public site remains available, but new bids are temporarily
            paused until the database connection recovers. Refresh in a few
            minutes.
          </span>
        </section>
      )}

      <section className="featured-explainer" aria-labelledby="featured-explainer-title">
        <div>
          <span className="eyebrow">Win the homepage</span>
          <h2 id="featured-explainer-title">Your post could be featured here!</h2>
          <p>
            Bid in the current AdBidCoin auction for a chance to win a 30-minute attention
            block showcasing your content, image or looping YouTube video, and link. The last
            winning post continues to appear until a new auction winner takes its place.
          </p>
        </div>
        <div className="featured-explainer-actions">
          <a className="primary-link" href="#card-bidding">Bid with Card</a>
          <a className="secondary-link" href="#auction">View Current Auction</a>
        </div>
      </section>

      <section
        className="featured-attention"
        id="winning-post"
        aria-label="Winning homepage feature"
      >
        <AttentionDisplay
          auctionId={displayedAttention?.auctionId ?? currentAuction.id}
          blockAuctionId={currentAuction.id}
          title={displayedAttention?.title ?? ""}
          description={displayedAttention?.description ?? ""}
          url={displayedAttention?.url ?? ""}
          imageUrl={displayedAttention?.imageUrl ?? ""}
          isReposted={isRepostedWinner}
        />
      </section>

      <section className="hero-section">
        <img
          className="hero-logo"
          src="/adbidcoin-logo.png"
          alt="AdBidCoin logo"
          width="420"
          height="420"
        />
        <div className="hero-copy">
          <span className="eyebrow">The 30-minute attention market</span>
          <h1>Own the next block.</h1>
          <p>
            Every 30 minutes, the highest bidder wins the dominant public
            homepage feature. Only the winner pays; losing card holds and wallet
            escrows are released.
          </p>
        </div>
      </section>

      <CompanyCard />

      <ArtDrops active={artDrops.active} recent={artDrops.recent} />

      <ReferralRewards leaderboard={referralLeaderboard} />

      <ShareAuction auctionId={currentAuction.id} />

      {recentReports.length > 0 && (
        <section className="recent-reports" aria-labelledby="recent-reports-title">
          <div className="section-heading">
            <div>
              <span className="eyebrow">Verified performance</span>
              <h2 id="recent-reports-title">Recent attention-block reports</h2>
            </div>
          </div>
          <div className="report-card-grid">
            {recentReports.map((report) => (
              <a href={`/reports/${report.blockAuctionId}`} key={report.blockAuctionId}>
                <img
                  src={`/api/reports/${report.blockAuctionId}/image`}
                  alt={`Performance report for block ${report.blockSequence}`}
                  loading="lazy"
                />
                <div className="report-card-summary">
                  <div>
                    <strong>Block #{report.blockSequence}</strong>
                    <span>{report.isRepeat ? "Repeat appearance" : "New auction win"}</span>
                  </div>
                  <span className="report-card-cta">View report</span>
                </div>
              </a>
            ))}
          </div>
        </section>
      )}

      <section
        className="white-paper-banner"
        id="white-paper"
        aria-labelledby="white-paper-title"
      >
        <div className="white-paper-copy">
          <span className="eyebrow">White paper · Version 6.1</span>
          <h2 id="white-paper-title">
            The market for the next 30 minutes of attention.
          </h2>
          <p>
            Read the market thesis, perpetual-auction design, infrastructure,
            company structure, funding pathways, tokenization boundaries,
            roadmap, and key risks behind AdBidCoin.
          </p>
          <span className="white-paper-meta">Discussion draft · 7-page PDF</span>
        </div>
        <div className="white-paper-actions">
          <a
            className="primary-link"
            href="/white-paper"
          >
            White paper overview
          </a>
          <a
            className="ghost-button"
            href="/attention-bid-white-paper-v6-1.pdf"
            download="Attention-Bid-White-Paper-v6-1.pdf"
          >
            Download PDF
          </a>
        </div>
      </section>

      <section className="auction-grid" id="auction">
        <div className="main-column">
          <CountdownTimer
            startsAt={currentAuction.startsAt}
            endsAt={currentAuction.endsAt}
          />

          <div className="stats-grid" id="leaderboard">
            <div>
              <span className="eyebrow">Current block</span>
              <strong>{currentAuction.id}</strong>
            </div>
            <div>
              <span className="eyebrow">Next block</span>
              <strong>{nextAuction.id}</strong>
            </div>
            <div>
              <span className="eyebrow">Current bid</span>
              <strong>{nextAuction.highestBid.toFixed(2)} USDC</strong>
            </div>
          </div>

          <section className="platform-stats" aria-label="AdBidCoin totals">
            <div>
              <span className="eyebrow">Total views</span>
              <strong>{platformMetrics.totalViews.toLocaleString()}</strong>
            </div>
            <div>
              <span className="eyebrow">User USDC bid</span>
              <strong>
                {platformMetrics.totalBidUsdc.toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}{" "}
                USDC
              </strong>
            </div>
            <div>
              <span className="eyebrow">Link clicks</span>
              <strong>{platformMetrics.totalLinkClicks.toLocaleString()}</strong>
            </div>
          </section>

          {auctionDataDegraded ? (
            <section
              className="auction-paused-card"
              aria-label="Bidding temporarily paused"
            >
              <span className="eyebrow">Protected degraded mode</span>
              <h2>Bidding will resume automatically.</h2>
              <p>
                We are preserving the public site while live auction storage
                reconnects. No card authorization or wallet escrow can be
                started from this page until verified auction data is available
                again.
              </p>
            </section>
          ) : (
            <>
              <CardBidAccount
                auctionId={nextAuction.id}
                minimumBid={getMinimumBidUsdc(nextAuction.highestEffectiveBid, 1)}
              />

              <BidButton
                currentHighestEffectiveBid={nextAuction.highestEffectiveBid}
                auctionId={nextAuction.id}
                escrowEnabled={walletEscrow.enabled}
                escrowUnavailableReason={walletEscrow.reason}
              />

              <AttentionEditor
                auctionId={currentAuction.id}
                winner={currentAuction.winner}
                initialTitle={editorAttention?.title}
                initialDescription={editorAttention?.description}
                initialUrl={editorAttention?.url}
                initialImageUrl={editorAttention?.imageUrl}
                initialModerationStatus={editorAttention?.moderationStatus}
                initialModerationNote={editorAttention?.moderationNote}
              />
            </>
          )}
        </div>

        <aside className="side-column">
          <AttentionOwner
            winner={nextAuction.winner}
            highestBid={nextAuction.highestBid}
            auctionId={nextAuction.id}
          />

          <section className="bid-history-card">
            <div className="section-heading">
              <span className="eyebrow">Live bids</span>
              <strong>{liveBids.length}</strong>
            </div>

            {liveBids.length > 0 ? (
              <ol className="bid-list">
                {liveBids.map((bid) => (
                  <li key={bid.id}>
                    <div>
                      <span>
                        {shortWallet(bid.wallet)}
                      </span>
                      {bid.paymentSignature && (
                        <a
                          href={getSolscanTransactionUrl(bid.paymentSignature)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Receipt
                        </a>
                      )}
                    </div>
                    <strong>
                      {bid.amountUsdc.toFixed(2)} USDC
                    </strong>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="hint">No bids yet. Be first into the next block.</p>
            )}
          </section>

          <CommunityCard />

          <section className="how-card" id="how-it-works">
            <span className="eyebrow">How it works</span>
            <ol>
              <li>Connect Phantom for a USDC escrow bid, or sign in to authorize a card bid.</li>
              <li>Authorize a card bid or deposit wallet USDC into the audited auction escrow.</li>
              <li>Highest verified USDC bid wins when the timer ends.</li>
              <li>Only the winning bid is collected. Losing card holds and wallet escrows are released.</li>
              <li>Approved winner content appears on the homepage.</li>
              <li>
                The latest approved winning post stays live until a newer winner
                publishes a replacement.
              </li>
            </ol>
          </section>
        </aside>
      </section>

      <SiteFooter />
    </main>
  );
}
