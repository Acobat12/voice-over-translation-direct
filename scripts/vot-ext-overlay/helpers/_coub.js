import { resolveUmpOrigin, UmpHelper } from "./ump.js";
export default class CoubHelper extends UmpHelper {
  siteId = "coub";
  static getVideo() {
    return (
      document.querySelector("video.viewer__video[data-active]") ||
      [...document.querySelectorAll("video.viewer__video")].find(
        (v) => !v.paused && v.getBoundingClientRect().width > 0,
      ) ||
      document.querySelector("video.viewer__video, video")
    );
  }
  static getAudio() {
    return (
      document.querySelector("audio:not([muted])") ||
      document.querySelector("audio")
    );
  }
  static getVolume() {
    return CoubHelper.getAudio()?.volume ?? 1;
  }
  static setVolume(v) {
    const a = CoubHelper.getAudio();
    if (!a) return false;
    a.volume = Math.max(0, Math.min(1, Number(v) || 0));
    return true;
  }
  static isMuted() {
    const a = CoubHelper.getAudio();
    return a ? a.muted || a.volume === 0 : false;
  }
  static videoSeek(video, time) {
    if (video && Number.isFinite(time))
      video.currentTime = Math.max(
        0,
        Math.min(time, Number.isFinite(video.duration) ? video.duration : time),
      );
  }
  static idFromUrl(value) {
    if (!value) return undefined;
    try {
      const u = new URL(value, location.href);
      if (!/^(?:www\.)?coub\.com$/i.test(u.hostname)) return undefined;
      return /^\/view\/([a-z0-9]{3,20})(?:\/|$)/i.exec(u.pathname)?.[1];
    } catch {
      return undefined;
    }
  }
  static getActiveVideoId(video = CoubHelper.getVideo()) {
    if (!video) return undefined;
    const validId = (value) =>
      /^[a-z0-9]{3,20}$/i.test(value || "") ? value : undefined;

    // data-permalink belongs to this exact player, unlike links to related videos.
    const viewer = video.closest(".viewer[data-permalink]");
    const viewerId = validId(viewer?.getAttribute("data-permalink"));
    if (viewerId) return viewerId;

    const card = video.closest(".coub[data-permalink]");
    const cardId = validId(card?.getAttribute("data-permalink"));
    if (cardId) return cardId;

    // Check attributes only on the player's own ancestors, never a global feed.
    for (
      let node = video, depth = 0;
      node && depth < 7;
      node = node.parentElement, depth++
    ) {
      for (const attr of [
        "data-permalink",
        "data-coub-id",
        "data-coubid",
        "data-video-id",
      ]) {
        const id = validId(node.getAttribute?.(attr));
        if (id) return id;
      }
    }

    // A link is safe as a fallback only if the nearest card has one unique ID.
    const container = video.closest(".coub");
    if (container) {
      const ids = [
        ...new Set(
          [...container.querySelectorAll('a[href*="/view/"]')]
            .map((a) => CoubHelper.idFromUrl(a.href))
            .filter(Boolean),
        ),
      ];
      if (ids.length === 1) return ids[0];
    }
    return undefined;
  }
  async getVideoId(url = location.href) {
    return CoubHelper.getActiveVideoId() || CoubHelper.idFromUrl(url);
  }
  static registrationJobs = new Map();
  static getProxyUrl(videoId, opts = {}) {
    const origin = resolveUmpOrigin(opts);
    return origin ? `${origin}/media/coub/${videoId}/audio.mp3` : undefined;
  }
  async registerProxyVideo(pageUrl, videoId) {
    return await this.registerUmp(
      {
        videoId,
        pageUrl,
        legacyEndpoint: "/api/coub/register",
        legacyPayload: { pageUrl, videoId },
        expectedPathname: `/media/coub/${videoId}/audio.mp3`,
        cacheKey: `${videoId}:${pageUrl}`,
      },
      { timeoutMs: 20000 },
    );
  }
  async getVideoData(videoId, sourceLanguage) {
    const id =
      CoubHelper.getActiveVideoId() ||
      CoubHelper.idFromUrl(videoId) ||
      (/^[a-z0-9]{3,20}$/i.test(String(videoId || "")) ? videoId : undefined) ||
      (await this.getVideoId());
    if (!id) return undefined;
    const pageUrl = `https://coub.com/view/${id}`;
    const mediaUrl = await this.registerProxyVideo(pageUrl, id);
    if (!mediaUrl) return undefined;
    const title =
      document.querySelector('meta[property="og:title"]')?.content ||
      document.title;
    const video = CoubHelper.getVideo();
    return {
      url: mediaUrl,
      audioUrl: mediaUrl,
      videoId: id,
      host: "coub",
      pageUrl,
      title,
      localizedTitle: title,
      description:
        document.querySelector('meta[property="og:description"]')?.content ||
        "",
      duration: Number.isFinite(video?.duration) ? video.duration : undefined,
      isStream: false,
      detectedLanguage:
        sourceLanguage && !["auto", "unknown", "und"].includes(sourceLanguage)
          ? sourceLanguage
          : "auto",
      subtitles: [],
    };
  }
}
