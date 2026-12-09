const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

function validVideoId(value: string | null | undefined) {
  const videoId = value?.trim() ?? "";
  return YOUTUBE_VIDEO_ID.test(videoId) ? videoId : "";
}

export function getYouTubeVideoId(value: string) {
  const input = value.trim();
  if (!input) return "";

  try {
    const parsed = new URL(
      /^[a-z][a-z\d+.-]*:/i.test(input) ? input : `https://${input}`,
    );

    if (parsed.protocol !== "https:") return "";

    const hostname = parsed.hostname.toLowerCase().replace(/^www\./, "");

    if (hostname === "youtu.be") {
      return validVideoId(parsed.pathname.split("/").filter(Boolean)[0]);
    }

    if (hostname !== "youtube.com" && !hostname.endsWith(".youtube.com")) {
      return "";
    }

    if (parsed.pathname === "/watch") {
      return validVideoId(parsed.searchParams.get("v"));
    }

    const [route, videoId] = parsed.pathname.split("/").filter(Boolean);
    if (["embed", "live", "shorts"].includes(route)) {
      return validVideoId(videoId);
    }
  } catch {
    return "";
  }

  return "";
}

export function getYouTubeEmbedUrl(value: string) {
  const videoId = getYouTubeVideoId(value);
  if (!videoId) return "";

  const query = new URLSearchParams({
    autoplay: "1",
    controls: "1",
    loop: "1",
    modestbranding: "1",
    mute: "1",
    playlist: videoId,
    playsinline: "1",
    rel: "0",
  });

  return `https://www.youtube-nocookie.com/embed/${videoId}?${query.toString()}`;
}
