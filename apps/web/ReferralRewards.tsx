"use client";

import { useEffect, useMemo, useState } from "react";
import { createSupabaseBrowserClient } from "./lib/supabase/client";
import type { ReferralLeaderboardEntry, UserReferralCode } from "./lib/referrals";
import { getStoredWallet, subscribeToWallet } from "./WalletConnect";

export default function ReferralRewards({
  leaderboard,
}: {
  leaderboard: ReferralLeaderboardEntry[];
}) {
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [wallet, setWallet] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [referral, setReferral] = useState<UserReferralCode | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setWallet(getStoredWallet());
    return subscribeToWallet(setWallet);
  }, []);

  useEffect(() => {
    void supabase.auth.getSession().then(({ data }) => {
      setAccessToken(data.session?.access_token ?? "");
    });
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      setAccessToken(session?.access_token ?? "");
    });
    return () => data.subscription.unsubscribe();
  }, [supabase]);

  useEffect(() => {
    if (!wallet && !accessToken) {
      setReferral(null);
      return;
    }
    let active = true;
    setBusy(true);
    void fetch("/api/referrals/me", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: "{}",
    })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.message ?? "Could not create referral code.");
        if (active) setReferral(result.referral ?? null);
      })
      .catch((error) => {
        if (active) setMessage(error instanceof Error ? error.message : "Could not load referral code.");
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [accessToken, wallet]);

  const ownEntry = referral
    ? leaderboard.find((entry) => entry.code === referral.code)
    : undefined;
  function referralUrlFor(channel: "copy" | "x" | "telegram") {
    if (!referral) return "";
    const base = typeof window === "undefined" ? "https://adbidcoin.com" : window.location.origin;
    const url = new URL("/", base);
    url.searchParams.set("ref", referral.code);
    url.searchParams.set("utm_source", channel === "copy" ? "direct_share" : channel);
    url.searchParams.set("utm_medium", channel === "copy" ? "referral" : "social");
    url.searchParams.set("utm_campaign", "daily_referral_challenge");
    url.searchParams.set("share_channel", channel);
    return url.toString();
  }

  const referralUrl = referralUrlFor("copy");
  const xShareUrl = referral
    ? `https://x.com/intent/post?${new URLSearchParams({
        text: "Compete for the next 30-minute attention block on AdBidCoin.",
        url: referralUrlFor("x"),
      })}`
    : "";
  const telegramShareUrl = referral
    ? `https://t.me/share/url?${new URLSearchParams({
        text: "Compete for the next 30-minute attention block on AdBidCoin.",
        url: referralUrlFor("telegram"),
      })}`
    : "";

  async function copyReferralLink() {
    if (!referralUrl) return;
    await navigator.clipboard.writeText(referralUrl);
    setMessage("Referral link copied.");
  }

  return (
    <section className="referral-challenge" id="referrals" aria-labelledby="referral-title">
      <div className="referral-heading">
        <div>
          <span className="eyebrow">Daily audience challenge</span>
          <h2 id="referral-title">Bring qualified attention. Win USDC.</h2>
          <p>
            Rankings reset at 00:00 UTC. A qualified viewer must remain visibly active for at
            least 60 seconds. Unique viewers lead the ranking; verified watch time breaks ties.
          </p>
        </div>
        <div className="referral-prizes" aria-label="Daily referral prizes">
          <div><span>1st</span><strong>10 USDC</strong></div>
          <div><span>2nd</span><strong>3 USDC</strong></div>
          <div><span>3rd</span><strong>2 USDC</strong></div>
        </div>
      </div>

      <div className="referral-account-card">
        {referral ? (
          <>
            <div>
              <span className="eyebrow">Your unique code</span>
              <strong className="referral-code">{referral.code}</strong>
              <small>
                {referral.payoutWallet
                  ? `Rewards pay to ${referral.payoutWallet.slice(0, 4)}...${referral.payoutWallet.slice(-4)}`
                  : "Connect and authenticate Phantom before the daily close to receive USDC prizes."}
              </small>
            </div>
            <div className="referral-account-actions">
              <button className="primary-button" onClick={copyReferralLink}>Copy referral link</button>
              <div className="referral-share-actions">
                <a className="ghost-button" href={xShareUrl} target="_blank" rel="noreferrer">Share on X</a>
                <a className="ghost-button" href={telegramShareUrl} target="_blank" rel="noreferrer">Share on Telegram</a>
              </div>
              <strong>{ownEntry ? `Current place: #${ownEntry.rank}` : "Qualify your first viewer"}</strong>
            </div>
          </>
        ) : (
          <div>
            <span className="eyebrow">Your referral link</span>
            <strong>{busy ? "Creating your code..." : "Connect Phantom or sign in by email"}</strong>
            <small>Authenticated users receive one permanent, unique referral code.</small>
          </div>
        )}
      </div>

      {message && <p className="form-message">{message}</p>}

      <div className="referral-leaderboard">
        <div className="referral-table-head">
          <span>Place</span><span>Referrer</span><span>Qualified viewers</span><span>Watch time</span><span>Prize</span>
        </div>
        {leaderboard.length > 0 ? leaderboard.slice(0, 10).map((entry) => (
          <div className={entry.code === referral?.code ? "is-you" : ""} key={entry.code}>
            <strong>#{entry.rank}</strong>
            <span>{entry.displayName}<small>{entry.code}</small></span>
            <strong>{entry.qualifiedViewers}</strong>
            <strong>{Math.floor(entry.activeSeconds / 60)}m {entry.activeSeconds % 60}s</strong>
            <strong>{entry.prizeUsdc ? `${entry.prizeUsdc} USDC` : "—"}</strong>
          </div>
        )) : (
          <p className="referral-empty">No qualified traffic yet today. Share your link to take first place.</p>
        )}
      </div>
      <p className="fine-print">
        Anti-abuse controls count a privacy-preserving viewer only once per UTC day, credit the
        first valid referral, cap watch time per viewer, reject self-referrals, and score only
        visible heartbeat-confirmed activity. Rewards are operator-funded and subject to review.{" "}
        <a href="/referral-rules">Read the daily challenge rules.</a>
      </p>
    </section>
  );
}

