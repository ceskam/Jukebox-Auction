import AttentionImage from "./AttentionImage";
import TrackedAttentionLink from "./TrackedAttentionLink";
import { getYouTubeEmbedUrl } from "./lib/youtube";

type Props = {
  auctionId: string;
  blockAuctionId: string;
  title: string;
  description: string;
  url: string;
  imageUrl: string;
  isReposted?: boolean;
};

export default function AttentionDisplay({
  auctionId,
  blockAuctionId,
  title,
  description,
  url,
  imageUrl,
  isReposted = false,
}: Props) {
  const youtubeEmbedUrl = getYouTubeEmbedUrl(url);
  const titleClass = title.length > 60 ? "compact" : title.length > 36 ? "medium" : "";

  return (
    <section className="attention-card">
      {youtubeEmbedUrl ? (
        <div className="attention-video-shell">
          <iframe
            className="attention-video"
            src={youtubeEmbedUrl}
            title={title ? `${title} YouTube video` : "Winning AdBidCoin YouTube video"}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
          <span className="attention-video-note">Playing muted · Loops automatically</span>
        </div>
      ) : imageUrl ? (
        <AttentionImage
          className="attention-image"
          src={imageUrl}
          alt={title ? `${title} preview` : "Attention block preview"}
        />
      ) : null}

      <div className="attention-copy">
        <span className="eyebrow">
          {isReposted
            ? "Latest winning auction post · Still live"
            : "Current winning auction post"}
        </span>
        <h2 className={titleClass}>{title || "The next winner controls this space"}</h2>
        <p className="attention-description">
          {description ||
            "Bid in USDC for the next 30-minute block and put your link, launch, or message in front of everyone watching."}
        </p>

        {url && (
          <TrackedAttentionLink
            auctionId={blockAuctionId}
            featuredContentAuctionId={auctionId}
            url={url}
            label={youtubeEmbedUrl ? "Watch on YouTube" : "Open featured link"}
          />
        )}
      </div>
    </section>
  );
}
