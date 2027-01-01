import { isUmpMediaUrl, UmpHelper } from "./ump.js";

const ID_RE = /^\d{10,25}$/;

// VOT identity is the canonical TikTok page path, not the UMP media ID.
// Query parameters, fragments and CDN URLs must not affect the translation key.
function getTikTokVotVideoId(pageUrl) {
  const url = new URL(pageUrl);
  if (
    url.protocol !== "https:" ||
    !["www.tiktok.com", "tiktok.com", "m.tiktok.com"].includes(url.hostname)
  ) {
    throw new Error("Invalid TikTok page URL for VOT");
  }
  const pathname = url.pathname.replace(/\/+$/, "");
  if (
    !/^\/@[^/]+\/video\/\d{10,25}$/.test(pathname) &&
    !/^\/shortdrama\/episode\/\d{10,25}\/\d{1,6}$/.test(pathname)
  ) {
    throw new Error("Unsupported TikTok video path for VOT");
  }
  return pathname;
}

// Ignore proxy URLs only when identifying the original TikTok player.
// Registered proxy MP4 URLs remain valid translation inputs.
function isProxyTikTokMediaUrl(value, opts) {
  return isUmpMediaUrl(value, "tiktok", opts);
}

export default class TikTokHelper extends UmpHelper {
  siteId = "tiktok";
  constructor(...args) {
    super(...args);

    this.lastDetectedVideoId = null;
  }

  getVisibleArea(video) {
    const r = video.getBoundingClientRect();

    const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));

    const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));

    return w * h;
  }

  // The player DOM differs between the feed, profile, search and /@user/video pages.
  // Prefer a playing, visible native player; do not mistake our proxy MP4 for TikTok media.
  getVideoElement() {
    const umpOpts = this.getUmpOptions();
    const videos = [...document.querySelectorAll("video")].filter(
      (video) =>
        video.isConnected &&
        !isProxyTikTokMediaUrl(video.currentSrc, umpOpts) &&
        !isProxyTikTokMediaUrl(video.getAttribute("src"), umpOpts) &&
        !isProxyTikTokMediaUrl(
          video.querySelector("source[src]")?.src,
          umpOpts,
        ) &&
        this.getVisibleArea(video) > 0,
    );
    if (!videos.length) return undefined;
    const playing = videos.filter((video) => !video.paused && !video.ended);
    const candidates = playing.length ? playing : videos;
    const centerDistance = (video) => {
      const r = video.getBoundingClientRect();
      return Math.hypot(
        (r.left + r.right) / 2 - innerWidth / 2,
        (r.top + r.bottom) / 2 - innerHeight / 2,
      );
    };
    candidates.sort(
      (a, b) =>
        this.getVisibleArea(b) - this.getVisibleArea(a) ||
        centerDistance(a) - centerDistance(b),
    );
    return candidates[0];
  }

  parseVideoPageUrl(value) {
    try {
      const url = new URL(value, location.href);
      if (
        !["www.tiktok.com", "tiktok.com", "m.tiktok.com"].includes(
          url.hostname,
        ) ||
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.port
      )
        return undefined;
      const match = /^\/@([^/]+)\/video\/(\d{10,25})\/?$/.exec(url.pathname);
      if (!match) return undefined;
      return {
        id: match[2],
        pageUrl: `https://www.tiktok.com/@${match[1]}/video/${match[2]}`,
      };
    } catch {
      return undefined;
    }
  }

  getActivePost(video = this.getVideoElement()) {
    const umpOpts = this.getUmpOptions();
    if (
      !video ||
      !video.isConnected ||
      isProxyTikTokMediaUrl(video.currentSrc, umpOpts) ||
      isProxyTikTokMediaUrl(video.getAttribute("src"), umpOpts)
    )
      return undefined;

    // TikTok feed players expose the actual post ID in their own wrapper.
    // Resolve the ID from THIS video, not from another (possibly backup) player.
    const wrapper = video.closest('[id^="xgwrapper-"]');
    const wrapperId = wrapper?.id.match(/(?:^|-)\d+-(\d{10,25})$/)?.[1];
    const card = video.closest(
      '[class*="SectionMediaCardContainer"],' +
        '[data-e2e="recommend-list-item-container"],' +
        '[data-e2e="browse-video"],' +
        '[data-e2e="video-feed-item"],article',
    );

    if (ID_RE.test(wrapperId || "") && card) {
      // Author links belong to the SAME media card. Never search the page globally.
      const authors = [...card.querySelectorAll('a[href*="/@"]')]
        .map((link) => {
          try {
            const url = new URL(link.href);
            if (
              !["www.tiktok.com", "tiktok.com", "m.tiktok.com"].includes(
                url.hostname,
              )
            )
              return undefined;
            return /^\/@([^/]+)\/?$/.exec(url.pathname)?.[1];
          } catch {
            return undefined;
          }
        })
        .filter(Boolean);
      const author = authors[0];
      if (author) {
        return this.parseVideoPageUrl(
          `https://www.tiktok.com/@${author}/video/${wrapperId}`,
        );
      }
    }

    // Dedicated post URLs are usable only if the player is unambiguous.
    const pagePost = this.parseVideoPageUrl(location.href);
    if (pagePost && (!wrapperId || pagePost.id === wrapperId)) {
      const visibleNative = [...document.querySelectorAll("video")].filter(
        (v) =>
          v.isConnected &&
          this.getVisibleArea(v) > 0 &&
          !isProxyTikTokMediaUrl(v.currentSrc, umpOpts) &&
          !isProxyTikTokMediaUrl(v.getAttribute("src"), umpOpts),
      );
      if (visibleNative.length === 1 && visibleNative[0] === video)
        return pagePost;
    }
    return undefined;
  }

  parseShortDramaPageUrl(value) {
    try {
      const url = new URL(value, location.href);
      if (
        url.protocol !== "https:" ||
        !["www.tiktok.com", "tiktok.com", "m.tiktok.com"].includes(url.hostname)
      )
        return undefined;
      if (url.username || url.password || url.port) return undefined;
      const match = /^\/shortdrama\/episode\/(\d{10,25})\/(\d{1,6})\/?$/.exec(
        url.pathname,
      );
      if (!match) return undefined;
      const id = `${match[1]}/${match[2]}`;
      const pageUrl = `https://www.tiktok.com/shortdrama/episode/${id}`;
      return { id, pageUrl, shortDrama: true };
    } catch {
      return undefined;
    }
  }

  getActiveShortDrama(video = this.getVideoElement()) {
    const umpOpts = this.getUmpOptions();
    if (
      !video ||
      !video.isConnected ||
      isProxyTikTokMediaUrl(video.currentSrc, umpOpts) ||
      isProxyTikTokMediaUrl(video.getAttribute("src"), umpOpts)
    )
      return undefined;
    return this.parseShortDramaPageUrl(location.href);
  }

  async registerShortDrama(value, video) {
    const parsedDrama = this.parseShortDramaPageUrl(value);
    if (!parsedDrama) return undefined;
    const { id, pageUrl } = parsedDrama;
    const dims =
      video &&
      Number.isFinite(video.duration) &&
      video.duration > 0 &&
      video.duration < 86400 &&
      Number.isInteger(video.videoWidth) &&
      video.videoWidth > 0 &&
      video.videoWidth <= 8192 &&
      Number.isInteger(video.videoHeight) &&
      video.videoHeight > 0 &&
      video.videoHeight <= 8192
        ? {
            duration: video.duration,
            width: video.videoWidth,
            height: video.videoHeight,
          }
        : {};
    return await this.registerUmp(
      {
        videoId: id,
        pageUrl,
        extraFields: { shortDrama: true, ...dims },
        legacyEndpoint: "/api/tiktok/shortdrama/register",
        legacyPayload: { pageUrl, ...dims },
        expectedPathname: `/media/tiktok/shortdrama/${id}/video.mp4`,
        cacheKey: `shortdrama:${pageUrl}:${JSON.stringify(dims)}`,
      },
      { timeoutMs: 10000 },
    );
  }

  async getVideoId() {
    const video = this.getVideoElement();
    const drama = this.getActiveShortDrama(video);
    if (drama) return getTikTokVotVideoId(drama.pageUrl);
    const post = this.getActivePost(video);
    return post ? getTikTokVotVideoId(post.pageUrl) : undefined;
  }

  async registerProxyVideo(videoId, value) {
    const post = this.parseVideoPageUrl(value);
    if (!post || post.id !== String(videoId)) return undefined;
    const { id, pageUrl } = post;
    return await this.registerUmp(
      {
        videoId: id,
        pageUrl,
        legacyEndpoint: "/api/tiktok/register",
        legacyPayload: { videoId: id, pageUrl },
        expectedPathname: `/media/tiktok/${id}/video.mp4`,
        cacheKey: `post:${pageUrl}`,
      },
      { timeoutMs: 10000 },
    );
  }

  async getVideoData() {
    const video = this.getVideoElement();
    const drama = this.getActiveShortDrama(video);
    if (drama) {
      const registeredUrl = await this.registerShortDrama(drama.pageUrl, video);
      if (!registeredUrl)
        throw new Error(
          "TikTok ShortDrama: UMP registration failed or returned an unexpected media URL",
        );
      if (
        this.getActiveShortDrama(this.getVideoElement())?.pageUrl !==
        drama.pageUrl
      )
        return undefined;
      const votVideoId = getTikTokVotVideoId(drama.pageUrl);
      console.info("[FORK][tiktok] VOT identity", {
        type: "shortdrama",
        videoId: votVideoId,
        originalUrl: drama.pageUrl,
      });
      return {
        url: registeredUrl,
        originalUrl: drama.pageUrl,
        videoId: votVideoId,
        host: "tiktok",
        duration: Number.isFinite(video.duration) ? video.duration : undefined,
        isStream: false,
      };
    }
    const post = this.getActivePost(video);

    if (!post) return undefined;

    if (this.lastDetectedVideoId !== post.id) {
      console.info("[FORK][tiktok] active video changed", {
        previous: this.lastDetectedVideoId,
        current: post.id,
        paused: video.paused,
        ended: video.ended,
      });

      this.lastDetectedVideoId = post.id;
    }

    // VOT must never receive an unregistered proxy MP4 URL.
    const registeredUrl = await this.registerProxyVideo(post.id, post.pageUrl);
    if (!registeredUrl) return undefined;

    // TikTok is an SPA: the active post may have changed while awaiting.
    if (this.getActivePost(this.getVideoElement())?.pageUrl !== post.pageUrl) {
      return undefined;
    }

    const votVideoId = getTikTokVotVideoId(post.pageUrl);
    console.info("[FORK][tiktok] VOT identity", {
      type: "video",
      videoId: votVideoId,
      originalUrl: post.pageUrl,
    });
    return {
      url: registeredUrl,
      originalUrl: post.pageUrl,
      videoId: votVideoId,
      host: "tiktok",
      duration: Number.isFinite(video.duration) ? video.duration : undefined,
      isStream: false,
    };
  }
}
