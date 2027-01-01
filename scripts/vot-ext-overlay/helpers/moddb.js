import { UmpHelper } from "./ump.js";

/** ModDB native Video.js player (not third-party YouTube embeds). */
export default class ModDBHelper extends UmpHelper {
  siteId = "moddb";
  getVideoElement() {
    return this.video instanceof HTMLVideoElement
      ? this.video
      : document.querySelector("#mediaplayer_html5_api, video.video-js, video");
  }

  getVideoSrc() {
    const video = this.getVideoElement();
    const candidates = [
      video?.currentSrc,
      video?.src,
      ...Array.from(
        video?.querySelectorAll("source[src]") ?? [],
        (el) => el.src,
      ),
    ];
    for (const candidate of candidates) {
      if (!candidate) continue;
      try {
        const parsed = new URL(candidate, location.href);
        if (
          parsed.protocol !== "https:" ||
          parsed.hostname !== "cdn.dbolical.com" ||
          parsed.port ||
          parsed.username ||
          parsed.password ||
          parsed.hash
        )
          continue;
        // Match the source accepted by UMP's ModDB registration endpoint.
        if (
          !/^\/cache\/videos\/[a-zA-Z0-9_./%~-]+\.mp4$/i.test(
            parsed.pathname,
          ) ||
          parsed.pathname.includes("..") ||
          /%2f|%5c|%2e/i.test(parsed.pathname)
        )
          continue;
        return parsed.href;
      } catch {
        /* Try next source */
      }
    }
    return undefined;
  }

  getPageUrl(url) {
    // On /media/iframe/<id> use the actual working iframe URL.
    if (/^\/media\/iframe\/\d+\/?$/.test(url.pathname)) {
      return `${url.origin}${url.pathname.replace(/\/$/, "")}`;
    }
    // On a standard /videos/<slug> page prefer the canonical page URL.
    if (/\/videos\/[^/]+\/?$/.test(url.pathname)) {
      return `${url.origin}${url.pathname.replace(/\/$/, "")}`;
    }
    // Fallback to the actual page URL, never concatenate service.url + videoId.
    return `${url.origin}${url.pathname}${url.search}`;
  }

  async getVideoId(url) {
    if (!/(^|\.)moddb\.com$/i.test(url.hostname)) return undefined;
    const direct = /^\/media\/iframe\/(\d+)\/?$/.exec(url.pathname);
    if (direct) return direct[1];
    if (!/\/videos\/[^/]+\/?$/.test(url.pathname)) return undefined;
    const ids = [
      ...new Set(
        Array.from(
          document.documentElement.outerHTML.matchAll(
            /\/media\/iframe\/(\d+)(?!\d)/g,
          ),
          (m) => m[1],
        ),
      ),
    ];
    if (ids.length !== 1) {
      console.warn("[FORK][moddb] Ambiguous or missing video ID", ids);
      return undefined;
    }
    return ids[0];
  }

  async registerMedia(mediaUrl, videoId, pageUrl) {
    return await this.registerUmp(
      {
        videoId,
        pageUrl,
        mediaUrl,
        format: "mp4",
        legacyEndpoint: "/api/moddb/register",
        legacyPayload: { pageUrl, videoId, mediaUrl },
        expectedPathname: `/media/moddb/${videoId}/video.mp4`,
        cacheKey: `${videoId}:${mediaUrl}`,
      },
      { timeoutMs: 15000 },
    );
  }

  async getVideoData(videoId) {
    const id = await this.getVideoId(new URL(location.href));
    const pageUrl = this.getPageUrl(new URL(location.href));
    const source = this.getVideoSrc();
    if (!id || !source) return undefined;
    const key = JSON.stringify([id, source]);
    if (this._registration?.key !== key) {
      this._registration = {
        key,
        promise: this.registerMedia(source, id, pageUrl),
      };
    }
    const registration = this._registration;
    const proxyUrl = await registration.promise;
    if (!proxyUrl) {
      if (this._registration === registration) this._registration = undefined;
      return undefined;
    }
    if (
      this._registration !== registration ||
      source !== this.getVideoSrc() ||
      id !== (await this.getVideoId(new URL(location.href)))
    )
      return undefined;
    const duration = this.getVideoElement()?.duration;
    console.info("[FORK][moddb] Registered proxy media", {
      url: proxyUrl,
      videoId: id,
    });
    return {
      url: proxyUrl,
      videoId: id,
      host: "moddb",
      duration:
        Number.isFinite(duration) && duration > 0 ? duration : undefined,
      isStream: false,
      title: document.title,
    };
  }
}
