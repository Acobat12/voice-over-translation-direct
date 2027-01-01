import { UmpHelper } from "./ump.js";

export default class NHKHelper extends UmpHelper {
  siteId = "nhk";
  getVideoElement() {
    return document.querySelector("video");
  }

  isNHKPage(url = new URL(location.href)) {
    return (
      (url.hostname === "www3.nhk.or.jp" &&
        url.pathname.startsWith("/nhkworld/")) ||
      ["www.web.nhk", "news.web.nhk"].includes(url.hostname)
    );
  }

  isPlayerFrame(url = new URL(location.href)) {
    return url.pathname.includes(
      "/nhkworld/common/player/world-player/iframe/player.html",
    );
  }

  validateManifest(value) {
    if (!value) return undefined;

    try {
      const url = new URL(value);

      if (
        url.protocol !== "https:" ||
        url.port ||
        url.username ||
        url.password ||
        url.hash ||
        !this.getNHKVideoId(url)
      ) {
        return undefined;
      }

      return url.href;
    } catch {
      return undefined;
    }
  }

  getManifestUrl() {
    const currentUrl = new URL(location.href);

    // Inside NHK's player iframe.
    if (this.isPlayerFrame(currentUrl)) {
      const manifest = this.validateManifest(
        currentUrl.searchParams.get("src"),
      );

      if (manifest) return manifest;
    }

    // On the main episode page.
    const frames = document.querySelectorAll(
      'iframe[src*="/nhkworld/common/player/world-player/iframe/player.html"]',
    );

    for (const frame of frames) {
      try {
        const frameUrl = new URL(frame.src);
        const manifest = this.validateManifest(
          frameUrl.searchParams.get("src"),
        );

        if (manifest) return manifest;
      } catch {
        // Ignore malformed iframe URLs.
      }
    }

    // Additional supported discovery: player and page URLs containing an
    // explicitly allowed NHK HLS manifest. No arbitrary external URLs.
    const candidates = [currentUrl.searchParams.get("src")];
    for (const frame of document.querySelectorAll("iframe[src]")) {
      try {
        const u = new URL(frame.src, location.href);
        if (
          u.hostname === "www3.nhk.or.jp" ||
          u.hostname === "www.web.nhk" ||
          u.hostname === "news.web.nhk"
        ) {
          candidates.push(u.searchParams.get("src"));
        }
      } catch {
        /* ignore */
      }
    }
    for (const candidate of candidates) {
      const manifest = this.validateManifest(candidate);
      if (manifest) return manifest;
    }
    // The current NHK WORLD clip player uses MediaSource (blob:), while
    // its actual HLS playlist is visible in PerformanceResourceTiming.
    const resources = [];
    const collectResources = (perf) => {
      try {
        for (const entry of perf.getEntriesByType("resource")) {
          if (/\.m3u8(?:[?#]|$)/i.test(entry.name)) resources.push(entry.name);
        }
      } catch {
        /* Cross-origin or unavailable performance entries. */
      }
    };
    collectResources(performance);
    // The clip player is same-origin but has its own Performance timeline.
    for (const frame of document.querySelectorAll("iframe[src]")) {
      try {
        const frameUrl = new URL(frame.src, location.href);
        if (frameUrl.origin === location.origin) {
          collectResources(frame.contentWindow?.performance);
        }
      } catch {
        /* Ignore inaccessible frames. */
      }
    }
    for (const resource of resources.reverse()) {
      const manifest = this.validateManifest(resource);
      if (manifest) return manifest;
    }
    return undefined;
  }

  getNHKVideoId(manifestUrl) {
    if (!manifestUrl) return undefined;

    try {
      const url = new URL(manifestUrl);

      if (url.hostname === "masterpl.hls.nhkworld.jp" && !url.search) {
        return /^\/hls\/w\/([0-9]{12,24})\/master_nocc\.m3u8$/.exec(
          url.pathname,
        )?.[1];
      }
      if (url.hostname === "vod-stream.nhk.jp") {
        return /^\/nhkworld\/upld\/medias\/news\/(?:video\/)?([A-Za-z0-9_-]+)\/index(?:_[A-Za-z0-9_-]+)?\.m3u8$/.exec(
          url.pathname,
        )?.[1];
      }
    } catch {
      return undefined;
    }
  }

  getNHKTitle() {
    const pageTitle = document.title
      ?.replace(/\s*\|\s*NHK WORLD-JAPAN.*$/i, "")
      ?.trim();

    if (pageTitle && !/NHK World Player/i.test(pageTitle)) {
      return pageTitle;
    }

    // The player iframe can contain the episode title
    // in analyticsContentId.
    try {
      const url = new URL(location.href);
      const analytics = url.searchParams.get("analyticsContentId");

      if (analytics) {
        const parts = analytics.split(";");
        if (parts[1]) return parts[1].trim();
      }
    } catch {
      // Ignore invalid URL.
    }

    return "NHK WORLD-JAPAN";
  }

  async registerProxyVideo(manifestUrl, videoId) {
    if (
      !this.validateManifest(manifestUrl) ||
      this.getNHKVideoId(manifestUrl) !== videoId
    ) {
      return undefined;
    }
    return await this.registerUmp(
      {
        videoId,
        manifestUrl,
        format: "hls",
        legacyEndpoint: "/api/nhk/register",
        legacyPayload: { manifestUrl, videoId },
        expectedPathname: `/media/nhk/${videoId}/audio.m4a`,
        cacheKey: `${videoId}:${manifestUrl}`,
      },
      { timeoutMs: 15000 },
    );
  }

  async getVideoData() {
    if (!this.isNHKPage()) return undefined;

    const manifestUrl = this.getManifestUrl();

    if (!manifestUrl) {
      console.warn("[FORK][nhk] HLS manifest not found");
      return undefined;
    }

    const videoId = this.getNHKVideoId(manifestUrl);
    const video = this.getVideoElement();

    console.info("[FORK][nhk] HLS source detected", {
      manifestUrl,
      videoId,
      title: this.getNHKTitle(),
    });

    const mediaUrl = await this.registerProxyVideo(manifestUrl, videoId);

    if (!mediaUrl) {
      console.warn(
        "[FORK][nhk] UMP registration unavailable; translation skipped",
      );
      return undefined;
    }

    return {
      url: mediaUrl,
      videoId,
      host: "nhk",
      duration: Number.isFinite(video?.duration) ? video.duration : undefined,
      isStream: false,
      title: this.getNHKTitle(),
    };
  }

  async getVideoId(url) {
    const pageUrl = url instanceof URL ? url : new URL(url);
    if (!this.isNHKPage(pageUrl)) return undefined;

    return this.getNHKVideoId(this.getManifestUrl());
  }
}
