import { availableLangs } from "@vot.js/shared/consts";
import { UmpHelper } from "./ump.js";

export default class DouyinHelper extends UmpHelper {
  siteId = "douyin";
  decodeText(value) {
    return String(value || "").replace(
      /\\u0026(?:amp;)?|\\\/|&amp;/g,
      (escape) => (escape === "\\/" ? "/" : "&"),
    );
  }

  cleanUrl(url) {
    try {
      const u = new URL(url);
      return `${u.origin}${u.pathname}`;
    } catch {
      return String(url || "").split("?")[0];
    }
  }
  getCurrentAweme() {
    return this.getPlayer()?.config?.awemeInfo;
  }
  getCurrentAwemeId() {
    const aweme = this.getCurrentAweme();
    return [aweme?.awemeId, aweme?.aweme_id, aweme?.groupId, aweme?.group_id]
      .filter(
        (value) => typeof value === "string" || Number.isSafeInteger(value),
      )
      .map(String)
      .find((value) => /^\d{16,22}$/.test(value));
  }
  getPlayer() {
    return typeof player === "undefined" ? window.player : player;
  }
  getAwemeInfo() {
    return this.getPlayer()?.config?.awemeInfo;
  }

  getJingxuanUrl(awemeId) {
    if (!/^\d{16,22}$/.test(String(awemeId || ""))) {
      return undefined;
    }
    return `https://www.douyin.com/jingxuan?modal_id=${encodeURIComponent(awemeId)}`;
  }

  getPlayerVideoId() {
    const player = this.getPlayer();
    const aweme = this.getAwemeInfo();
    const video = aweme?.video || {};
    const candidates = [
      video.playApiH265,
      video.playApi,
      player?.curDefinition?.url,
      player?.curDefinition?.fallback_url,
      player?.vodLogger?.apiLog?.dynamic_video,
    ].flat();
    for (const value of candidates) {
      const text =
        typeof value === "string" ? value : this.safeStringify(value || "");
      const id = this.getVideoIdFromUrl(text);
      if (/^v[a-zA-Z0-9_-]{10,}$/.test(id || "")) {
        return id;
      }
    }
    return undefined;
  }
  getCurrentMediaResource() {
    const entry = performance
      .getEntriesByType("resource")
      .filter((entry) => {
        const url = entry.name || "";
        return (
          /douyinvod\.com/.test(url) &&
          /media-video/.test(url) &&
          !/media-audio/.test(url)
        );
      })
      .sort((a, b) => b.startTime - a.startTime)[0];
    if (!entry) return undefined;
    const url = entry.name;
    return {
      url,
      videoId: this.cleanUrl(url),
      rawVideoId: this.getVideoIdFromUrl(url),
      from: "performance media-video",
    };
  }
  async waitCurrentMediaResource(timeout = 1200) {
    const started = performance.now();
    while (performance.now() - started < timeout) {
      const media = this.getCurrentMediaResource();
      if (media?.url) return media;
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
  }

  getFileIdFromUrl(value) {
    if (!value) return undefined;
    const decoded = this.decodeText(value);
    return (
      /[?&]file_id=([^&"'\\\s]+)/.exec(decoded)?.[1] ||
      /["']file_id["']\s*:\s*["']([^"']+)/.exec(decoded)?.[1]
    );
  }
  getPlayerFileId() {
    const video = this.getAwemeInfo()?.video || {};
    const candidates = [
      video.playApiH265,
      video.playApi,
      this.getPlayer()?.vodLogger?.apiLog?.dynamic_video,
      this.getPlayer()?.curDefinition?.url,
      this.getPlayer()?.curDefinition?.fallback_url,
    ].flat();
    for (const value of candidates) {
      const text =
        typeof value === "string" ? value : this.safeStringify(value || "");
      const fileId = this.getFileIdFromUrl(text);
      if (fileId && /^[a-zA-Z0-9_-]{16,256}$/.test(fileId)) return fileId;
    }
  }

  safeStringify(value) {
    const seen = new WeakSet();
    try {
      return JSON.stringify(value, (key, val) => {
        if (typeof val === "object" && val !== null) {
          if (seen.has(val)) return "[Circular]";
          seen.add(val);
        }
        return val;
      });
    } catch {
      return String(value || "");
    }
  }
  getVideoIdFromText(value) {
    if (!value) return undefined;
    const decoded = this.decodeText(value);
    return (
      /[?&]video_id=(v[a-zA-Z0-9_-]{10,})/.exec(decoded)?.[1] ||
      /["']video_id["']\s*:\s*["'](v[a-zA-Z0-9_-]{10,})/.exec(decoded)?.[1] ||
      /["']videoId["']\s*:\s*["'](v[a-zA-Z0-9_-]{10,})/.exec(decoded)?.[1] ||
      /[?&]vid=(v[a-zA-Z0-9_-]{10,})/.exec(decoded)?.[1] ||
      /["']vid["']\s*:\s*["'](v[a-zA-Z0-9_-]{10,})/.exec(decoded)?.[1]
    );
  }
  getVideoIdFromUrl(value) {
    return this.getVideoIdFromText(value);
  }
  async fetchText(url, timeout = 5000) {
    return new Promise((resolve) => {
      if (typeof GM_xmlhttpRequest === "undefined") {
        resolve(undefined);
        return;
      }
      GM_xmlhttpRequest({
        method: "GET",
        url,
        anonymous: false,
        timeout,
        headers: {
          Referer: "https://www.douyin.com/",
        },
        onload: (res) => resolve(res.responseText || ""),
        onerror: () => resolve(undefined),
        ontimeout: () => resolve(undefined),
      });
    });
  }
  async getVideoIdFromJingxuan(awemeId) {
    const url = this.getJingxuanUrl(awemeId);
    if (!url) return undefined;
    const html = await this.fetchText(url, 5000);
    if (!html) return undefined;
    return this.getVideoIdFromText(html);
  }
  async getResolvedVideoId(timeout = 3500) {
    const started = performance.now();
    while (performance.now() - started < timeout) {
      const videoId = this.getPlayerVideoId();
      if (videoId) {
        return videoId;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const awemeId = this.getCurrentAwemeId();
    if (awemeId) {
      return await this.getVideoIdFromJingxuan(awemeId);
    }
    return undefined;
  }

  async waitPlayerVideoId(timeout = 2500) {
    const started = performance.now();
    while (performance.now() - started < timeout) {
      const videoId = this.getPlayerVideoId();
      if (videoId) return videoId;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  getAwemeId() {
    return this.getCurrentAwemeId();
  }
  getBoundVideoElement() {
    return (
      this.video ||
      this.videoElement ||
      this.media ||
      this.target ||
      this.container?.querySelector?.("video") ||
      undefined
    );
  }
  getActiveVideoElement() {
    const videos = [...document.querySelectorAll("video")];
    return videos
      .map((video) => {
        const rect = video.getBoundingClientRect();
        return {
          video,
          paused: video.paused,
          readyState: video.readyState,
          visible:
            rect.width > 100 &&
            rect.height > 100 &&
            rect.bottom > 0 &&
            rect.top < window.innerHeight,
          centerDistance: Math.abs(
            rect.top + rect.height / 2 - window.innerHeight / 2,
          ),
        };
      })
      .filter((x) => x.visible)
      .sort((a, b) => {
        if (a.paused !== b.paused) return a.paused ? 1 : -1;
        if (a.readyState !== b.readyState) return b.readyState - a.readyState;
        return a.centerDistance - b.centerDistance;
      })[0]?.video;
  }
  isCurrentHandlerVideoActive() {
    const bound = this.getBoundVideoElement();
    const active = this.getActiveVideoElement();
    if (!bound || !active) return true;
    return bound === active;
  }

  async registerProxyVideo(awemeId, videoId) {
    if (
      !/^\d{16,22}$/.test(String(awemeId)) ||
      !/^v[a-zA-Z0-9_-]{10,}$/.test(String(videoId))
    )
      return undefined;
    return await this.registerUmp(
      {
        videoId: String(videoId),
        extraFields: { awemeId: String(awemeId) },
        legacyEndpoint: "/api/douyin/register",
        legacyPayload: { awemeId: String(awemeId), videoId: String(videoId) },
        expectedPathname: `/media/douyin/${awemeId}/audio.mp4`,
        cacheKey: `${awemeId}:${videoId}`,
      },
      { timeoutMs: 10000 },
    );
  }
  async getVideoData() {
    if (!this.isCurrentHandlerVideoActive()) return undefined;
    const requestAwemeId = this.getCurrentAwemeId();
    if (!requestAwemeId) return undefined;
    const player = this.getPlayer();
    const video = this.getActiveVideoElement();
    const lang = player?.config?.lang;
    const videoId = await this.getResolvedVideoId(3500);
    if (
      !videoId ||
      !this.isCurrentHandlerVideoActive() ||
      requestAwemeId !== this.getCurrentAwemeId()
    ) {
      return undefined;
    }
    // The UMP adapter resolves the CDN URL from the two IDs.
    const title =
      player?.config?.title || player?.config?.desc || document.title;
    const stableUrl = await this.registerProxyVideo(requestAwemeId, videoId);
    if (!stableUrl) {
      console.warn(
        "[VOT][douyin] proxy registration failed; translation request skipped to avoid unstable CDN URL",
      );
      return undefined;
    }
    if (
      !this.isCurrentHandlerVideoActive() ||
      requestAwemeId !== this.getCurrentAwemeId()
    )
      return undefined;
    const originalDuration = Number(video?.duration);
    const duration =
      Number.isFinite(originalDuration) && originalDuration > 0
        ? Math.ceil(originalDuration) + 3
        : undefined;

    return {
      url: stableUrl,
      videoId: `/video/${requestAwemeId}`,
      host: this.service?.host || "douyin",
      title,
      isStream: false,
      ...(duration !== undefined ? { duration } : {}),
      ...(availableLangs.includes(lang) ? { detectedLanguage: lang } : {}),
    };
  }
  async getVideoId() {
    if (!this.isCurrentHandlerVideoActive()) return undefined;
    const awemeId = this.getCurrentAwemeId();
    return awemeId ? `/video/${awemeId}` : undefined;
  }
}
