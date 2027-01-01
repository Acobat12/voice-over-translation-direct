import { UmpHelper } from "./ump.js";

const WEB_NHK = /^(?:[a-z0-9-]+\.)*web\.nhk$/i;
const MEDIA_HOST = "media.vd.st.nhk";

export default class NHKJapanHelper extends UmpHelper {
  siteId = "nhk-japan";
  getVideoElement() {
    return document.querySelector("video");
  }

  isPage() {
    return WEB_NHK.test(location.hostname);
  }

  validate(value) {
    if (typeof value !== "string" || !value || value.length > 4096) return;
    try {
      const u = new URL(value, location.href);
      if (
        u.protocol !== "https:" ||
        u.hostname !== MEDIA_HOST ||
        u.port ||
        u.username ||
        u.password ||
        u.hash ||
        u.href.length > 4096
      )
        return;

      // News and educational NHK media have different directory layouts.
      if (
        !/^\/(?:news\/nd\/[A-Za-z0-9_-]+|das\/[A-Za-z0-9_-]+\/[A-Z]\d{10}_\d{5}_V_\d+)\/(?:hdntl=[A-Za-z0-9%~+._*=-]{1,600}\/)?index(?:_[A-Za-z0-9_-]+)?\.m3u8$/.test(
          u.pathname,
        )
      )
        return;
      // Accept the CDN's known signed URL query parameters, but nothing else.
      for (const [key, token] of u.searchParams) {
        if (
          !["hdnts", "aka_me_session_id", "aka_media_format_type"].includes(
            key,
          ) ||
          !token ||
          token.length > 700 ||
          (key === "aka_media_format_type" && token !== "hls")
        )
          return;
      }
      return u.href;
    } catch {
      return;
    }
  }

  pageDasId() {
    const id = new URL(location.href).searchParams.get("das_id");
    return id && /^[A-Z]\d{10}_\d{5}$/.test(id) ? id : null;
  }

  manifest() {
    const pageId = this.pageDasId();
    // A watch page must never use a manifest belonging to a different episode.
    if (location.pathname.includes("/watch/") && !pageId) return;
    const candidates = [];
    const add = (value) => {
      if (typeof value === "string") candidates.push(value);
    };

    // Page/player URLs can contain an explicit mrurl parameter.
    add(location.href);
    for (const frame of document.querySelectorAll("iframe[src]"))
      add(frame.src);
    for (const video of document.querySelectorAll("video, source")) {
      add(video.currentSrc);
      add(video.src);
      add(video.getAttribute("src"));
    }

    // HLS requests often appear as performance resources even when video.src is blob:.
    try {
      for (const entry of performance.getEntriesByType("resource"))
        add(entry.name);
    } catch {
      /* unavailable */
    }

    // Prefer the master playlist with an hdnts query signature. Directly
    // opening a nested hdntl rendition can return 403 even when the master
    // playlist is accessible and FFmpeg can follow its signed child URLs.
    const valid = [];
    for (let i = candidates.length - 1; i >= 0; i--) {
      const value = candidates[i];
      const direct = this.validate(value);
      if (direct) valid.push(direct);
      try {
        const u = new URL(value, location.href);
        if (WEB_NHK.test(u.hostname)) {
          const nested = this.validate(u.searchParams.get("mrurl"));
          if (nested) valid.push(nested);
        }
      } catch {
        /* ignore malformed URLs */
      }
    }
    const unique = [...new Set(valid)].filter(
      (value) => !pageId || this.videoId(value) === pageId,
    );
    const masters = unique.filter((value) => {
      const u = new URL(value);
      return (
        !u.pathname.includes("/hdntl=") && /\/index\.m3u8$/.test(u.pathname)
      );
    });
    return (
      masters.find((value) => new URL(value).searchParams.has("hdnts")) ??
      masters[0] ??
      unique[0]
    );
  }

  // Stable NHK identifier extracted from the signed CDN path.
  videoId(url) {
    const path = new URL(url).pathname;
    const das = /^\/das\/[^/]+\/([A-Z]\d{10}_\d{5})_V_\d+\//.exec(path);
    if (das) return das[1];
    const news = /^\/news\/nd\/([A-Za-z0-9_-]+)\//.exec(path);
    return news?.[1];
  }

  async getVideoData() {
    if (!this.isPage()) return;
    const pageUrl = location.href;
    const manifestUrl = this.manifest();
    if (!manifestUrl) return;
    const videoId = this.videoId(manifestUrl);
    if (!videoId || (this.pageDasId() && videoId !== this.pageDasId())) return;
    const mediaUrl = await this.registerUmp(
      {
        videoId,
        manifestUrl,
        format: "hls",
        legacyEndpoint: "/api/nhk-japan/register",
        legacyPayload: { manifestUrl, videoId },
        expectedPathname: `/media/nhk-japan/${videoId}/audio.m4a`,
        cacheKey: `${videoId}:${manifestUrl}`,
      },
      { timeoutMs: 15000 },
    );
    if (!mediaUrl || location.href !== pageUrl) return;
    const video = this.getVideoElement();
    return {
      url: mediaUrl,
      videoId,
      host: "NHKJapan",
      duration: Number.isFinite(video?.duration) ? video.duration : 0,
      isStream: false,
      title: document.title || "NHK Japan",
    };
  }

  async getVideoId() {
    const pageId = this.pageDasId();
    if (pageId) return pageId;
    const url = this.manifest();
    if (!url) return undefined;
    return this.videoId(url);
  }
}
