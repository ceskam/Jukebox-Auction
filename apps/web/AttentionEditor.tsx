"use client";

import { useEffect, useState } from "react";
import { getStoredWallet, subscribeToWallet } from "./WalletConnect";
import { createSupabaseBrowserClient } from "./lib/supabase/client";
import { getYouTubeEmbedUrl } from "./lib/youtube";

type Props = {
  auctionId: string;
  winner: string | null;
  initialTitle?: string;
  initialDescription?: string;
  initialUrl?: string;
  initialImageUrl?: string;
  initialModerationStatus?: "pending" | "approved" | "hidden" | "rejected";
  initialModerationNote?: string;
};

export default function AttentionEditor({
  auctionId,
  winner,
  initialTitle = "",
  initialDescription = "",
  initialUrl = "",
  initialImageUrl = "",
  initialModerationStatus,
  initialModerationNote = "",
}: Props) {
  const [wallet, setWallet] = useState("");
  const [creditIdentity, setCreditIdentity] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState(initialDescription);
  const [url, setUrl] = useState(initialUrl);
  const [imageUrl, setImageUrl] = useState(initialImageUrl);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState("");
  const [message, setMessage] = useState("");
  const [moderationStatus, setModerationStatus] = useState(initialModerationStatus);
  const [moderationNote, setModerationNote] = useState(initialModerationNote);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setWallet(getStoredWallet());
    return subscribeToWallet(setWallet);
  }, []);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    void supabase.auth.getSession().then(({ data }) => {
      const userId = data.session?.user.id ?? "";
      setCreditIdentity(userId ? `credit:${userId}` : "");
      setAccessToken(data.session?.access_token ?? "");
    });
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      setCreditIdentity(session?.user.id ? `credit:${session.user.id}` : "");
      setAccessToken(session?.access_token ?? "");
    });
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!accessToken || !winner?.startsWith("credit:") || creditIdentity !== winner) return;
    void fetch(`/api/attention?auctionId=${encodeURIComponent(auctionId)}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
    })
      .then((response) => response.json())
      .then((content) => {
        if (!content || content.wallet !== winner) return;
        setTitle(content.title ?? "");
        setDescription(content.description ?? "");
        setUrl(content.url ?? "");
        setImageUrl(content.imageUrl ?? "");
        setModerationStatus(content.moderationStatus);
        setModerationNote(content.moderationNote ?? "");
      })
      .catch(() => undefined);
  }, [accessToken, auctionId, creditIdentity, winner]);

  useEffect(() => {
    if (!imageFile) {
      setImagePreviewUrl("");
      return;
    }

    const objectUrl = URL.createObjectURL(imageFile);
    setImagePreviewUrl(objectUrl);

    return () => URL.revokeObjectURL(objectUrl);
  }, [imageFile]);

  const ownerIdentity = wallet === winner
    ? wallet
    : creditIdentity === winner
      ? creditIdentity
      : "";
  const isWinner = Boolean(winner && ownerIdentity);
  const youtubeEmbedUrl = getYouTubeEmbedUrl(url);
  const previewTitle = title.trim() || "Your winning headline appears here";
  const previewDescription = description.trim() ||
    "Show visitors what you are building, launching, sharing, or inviting them to explore.";
  const previewTitleClass = previewTitle.length > 60
    ? "compact"
    : previewTitle.length > 36
      ? "medium"
      : "";

  async function saveAttention() {
    setIsSaving(true);
    setMessage("");

    try {
      const body = new FormData();
      body.append("auctionId", auctionId);
      body.append("wallet", ownerIdentity);
      body.append("title", title);
      body.append("description", description);
      body.append("url", url);
      body.append("imageUrl", imageUrl);

      if (imageFile) {
        body.append("image", imageFile);
      }

      const res = await fetch("/api/attention", {
        method: "POST",
        headers:
          accessToken && ownerIdentity.startsWith("credit:")
            ? { Authorization: `Bearer ${accessToken}` }
            : undefined,
        body,
      });

      const result = await res.json();

      if (!result.success) {
        setMessage(result.message);
        return;
      }

      setModerationStatus(result.content?.moderationStatus ?? "approved");
      setModerationNote(result.content?.moderationNote ?? "");
      setImageFile(null);
      setMessage(result.message ?? "Attention block published automatically.");
      window.setTimeout(() => window.location.reload(), 500);
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <section className={`editor-card winner-studio ${isWinner ? "is-winner" : "preview-mode"}`}>
      <span className="eyebrow">Winner creative studio</span>
      <h2>{isWinner ? "Build your live homepage feature" : "See what you could publish if you win"}</h2>
      <p>
        Design a headline, message, media feature, and destination link. The preview is available
        to everyone; only the authenticated winner can publish it to the homepage.
      </p>
      <div className="review-status-panel">
        <strong>
          {!isWinner
            ? "Preview mode"
            : moderationStatus
            ? `Status: ${moderationStatus}`
            : "Status: not submitted"}
        </strong>
        <p>
          {!isWinner && winner && (
            <>This block belongs to {winner.startsWith("credit:")
              ? "a signed-in card bidder"
              : `${winner.slice(0, 4)}...${winner.slice(-4)}`}. Your draft stays in this browser only.</>
          )}
          {!isWinner && !winner && "No winner is recorded yet. Use the studio to plan your feature."}
          {isWinner && moderationStatus === "approved" &&
            "Approved content is live on the homepage."}
          {isWinner && moderationStatus === "pending" &&
            "Your content is waiting for admin review before it goes live."}
          {isWinner && moderationStatus === "hidden" &&
            "This content is hidden from the homepage."}
          {isWinner && moderationStatus === "rejected" &&
            "This content was rejected. Edit and submit a new version."}
          {isWinner && !moderationStatus &&
            "Submit your title, description, image or YouTube video, and link to publish automatically. " +
              "An admin can hide or reject it afterward."}
        </p>
        {isWinner && moderationNote && <p className="hint">Admin note: {moderationNote}</p>}
      </div>

      <div className="winner-studio-grid">
        <div className="winner-studio-form">
          <label>
            <span>Headline</span>
            <input
              placeholder="What should everyone see?"
              maxLength={80}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <small>{title.length}/80 · Short headlines display best.</small>
          </label>

          <label>
            <span>Description</span>
            <textarea
              placeholder="Add a clear message and tell viewers what to do next."
              maxLength={600}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
            <small>{description.length}/600</small>
          </label>

          <label>
            <span>Upload image</span>
            <input
              accept="image/jpeg,image/png,image/webp,image/gif"
              type="file"
              onChange={(e) => setImageFile(e.target.files?.[0] ?? null)}
            />
            <small>JPG, PNG, WebP, or GIF. Max 5 MB.</small>
          </label>

          <label>
            <span>Image URL fallback</span>
            <input
              placeholder="https://example.com/image.png"
              value={imageUrl}
              onChange={(e) => setImageUrl(e.target.value)}
            />
          </label>

          <label>
            <span>Destination or YouTube URL</span>
            <input
              placeholder="https://youtube.com/watch?v=..."
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            <small>
              YouTube watch, Shorts, live, and youtu.be links play muted and repeat on the homepage.
              Other HTTPS links become the call-to-action destination.
            </small>
          </label>
        </div>

        <aside className="winner-studio-preview" aria-label="Homepage feature preview">
          <div className="winner-preview-media">
            {youtubeEmbedUrl ? (
              <iframe
                src={youtubeEmbedUrl}
                title="YouTube winner post preview"
                allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
                allowFullScreen
                referrerPolicy="strict-origin-when-cross-origin"
              />
            ) : (imagePreviewUrl || imageUrl) ? (
              <img alt="Attention block preview" src={imagePreviewUrl || imageUrl} />
            ) : (
              <div className="winner-preview-placeholder">Your image or video fills this screen</div>
            )}
          </div>
          <div className="winner-preview-copy">
            <span className="eyebrow">Live homepage preview</span>
            <h3 className={previewTitleClass}>{previewTitle}</h3>
            <p>{previewDescription}</p>
            <span className="winner-preview-cta">{url ? "Open featured link" : "Your call to action"}</span>
          </div>
        </aside>
      </div>

      <button className="primary-button" onClick={saveAttention} disabled={isSaving || !isWinner}>
        {isSaving ? "Submitting..." : isWinner ? "Publish homepage feature" : "Win a block to publish"}
      </button>

      {message && <p className="form-message">{message}</p>}
    </section>
  );
}
