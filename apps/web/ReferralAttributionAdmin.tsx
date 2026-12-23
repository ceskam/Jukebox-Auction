"use client";

import { useEffect, useState } from "react";
import type { ReferralSourceSummaryEntry } from "./lib/referrals";

export default function ReferralAttributionAdmin({ active }: { active: boolean }) {
  const [sources, setSources] = useState<ReferralSourceSummaryEntry[]>([]);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);

  async function load() {
    setLoading(true);
    setMessage("");
    try {
      const response = await fetch("/api/admin/referrals", { cache: "no-store" });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message ?? "Could not load referral sources.");
      setSources(result.sources ?? []);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not load referral sources.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (active) void load();
    else setSources([]);
  }, [active]);

  if (!active) return null;

  return (
    <section className="growth-admin referral-source-admin" aria-labelledby="referral-source-title">
      <div className="growth-admin-heading">
        <div>
          <span className="eyebrow">Privacy-preserving attribution</span>
          <h2 id="referral-source-title">Today&apos;s referral sources</h2>
          <p>External domains and tagged share channels are grouped without exposing visitor IP addresses.</p>
        </div>
        <button className="ghost-button" onClick={load} disabled={loading}>
          {loading ? "Loading..." : "Refresh sources"}
        </button>
      </div>
      {message && <p className="form-message">{message}</p>}
      <div className="referral-source-table">
        <div className="referral-source-head">
          <span>Referral</span><span>Source</span><span>Visits</span><span>Qualified</span><span>Watch time</span>
        </div>
        {sources.length ? sources.map((item) => (
          <div key={`${item.referralCode}:${item.source}:${item.utmCampaign}`}>
            <strong>{item.referralCode}</strong>
            <span>{item.source}<small>{item.utmCampaign || item.utmMedium || "No campaign tag"}</small></span>
            <strong>{item.visits}</strong>
            <strong>{item.qualifiedVisits}</strong>
            <strong>{Math.floor(item.activeSeconds / 60)}m {item.activeSeconds % 60}s</strong>
          </div>
        )) : <p className="referral-empty">No tagged referral visits yet today.</p>}
      </div>
    </section>
  );
}
