import { DomUtils, parseDocument } from "htmlparser2";
import { UmpHelper } from "./ump.js";

const PAGE_HOSTS = new Set([
  "learn.deeplearning.ai",
  "learn-staging.deeplearning.ai",
  "learn-dev.deeplearning.ai",
  "www.deeplearning.ai",
  "deeplearning.ai",
]);
const CDN_HOST = "video.deeplearning.ai";

function normalizedLessonUrl(url) {
  const origin = [
    "learn.deeplearning.ai",
    "www.deeplearning.ai",
    "deeplearning.ai",
  ].includes(url.hostname)
    ? "https://www.deeplearning.ai"
    : url.origin;
  return origin + url.pathname.replace(/\/$/, "");
}

function readJsonObject(payload, offset) {
  const tokens = /"(?:[^"\\]|\\.)*"|[{}]/g;
  tokens.lastIndex = offset;
  let depth = 0;
  for (let token = tokens.exec(payload); token; token = tokens.exec(payload)) {
    if (token[0] === "{") depth++;
    if (token[0] !== "}") continue;
    depth--;
    if (depth === 0) {
      try {
        return JSON.parse(payload.slice(offset, tokens.lastIndex));
      } catch {
        return undefined;
      }
    }
  }
}

function readLessonVideo(scripts) {
  const chunks = [];
  for (const script of scripts) {
    const data = /^\s*self\.__next_f\.push\((\[[\s\S]*\])\);?\s*$/.exec(
      script,
    )?.[1];
    if (!data) continue;
    try {
      const [type, chunk] = JSON.parse(data);
      if (type === 1 && typeof chunk === "string") chunks.push(chunk);
    } catch {
      /* Ignore incomplete hydration chunks. */
    }
  }

  const payload = chunks.join("");
  const videos = new Map();
  for (const match of payload.matchAll(/"json":\s*(\{)\s*"videoId"\s*:/g)) {
    const video = readJsonObject(payload, match.index + match[0].indexOf("{"));
    if (!Number.isSafeInteger(video?.videoId) || video.videoId <= 0) continue;
    const sources = [video.mp4360pUrl, video.mp4Url, video.webmUrl]
      .map(parseCdnSource)
      .filter(Boolean);
    if (sources.length) videos.set(video.videoId, sources);
  }
  if (videos.size !== 1) return undefined;
  const [id, sources] = videos.entries().next().value;
  return {
    id: `lesson-${id}`,
    mp4: sources.find((url) => url.pathname.endsWith(".mp4"))?.href,
    manifest: sources.find((url) => url.pathname.endsWith(".m3u8"))?.href,
  };
}

function parseCdnSource(value) {
  if (typeof value !== "string" || value.length > 8192) return undefined;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.hostname !== CDN_HOST ||
      url.port ||
      url.username ||
      url.password ||
      url.hash ||
      !/^\/[A-Za-z0-9_%./-]+\.(?:mp4|m3u8)$/.test(url.pathname) ||
      url.pathname.includes("..") ||
      /%2f|%5c|%2e/i.test(url.pathname)
    )
      return undefined;
    return url;
  } catch {
    return undefined;
  }
}

export default class DeepLearningAIHelper extends UmpHelper {
  siteId = "deeplearningai";
  getVideoElement() {
    return (
      this.video ??
      document.querySelector(
        ".dlai-video-player video, .lesson-video-player video",
      ) ??
      document.querySelector("video")
    );
  }

  isPage(url = new URL(location.href)) {
    return (
      url.protocol === "https:" &&
      PAGE_HOSTS.has(url.hostname) &&
      !url.port &&
      !url.username &&
      !url.password &&
      /^\/courses\/[^/]+\/lesson\/[^/]+(?:\/|$)/.test(url.pathname)
    );
  }

  lessonUrl() {
    const url = new URL(location.href);
    if (!this.isPage(url)) return undefined;
    return normalizedLessonUrl(url);
  }

  // Canonical media identity is derived from the selected CDN asset, not the lesson URL.
  async getVideoId(url = location.href) {
    try {
      const u = url instanceof URL ? url : new URL(url);
      return this.isPage(u)
        ? this.assetFromCurrentLesson()?.assetId ||
            u.pathname.replace(/^\/courses\//, "").replace(/\/$/, "")
        : undefined;
    } catch {
      return undefined;
    }
  }

  assetFromCurrentLesson() {
    if (this._lessonKey === this.currentLessonKey() && this._lastSource)
      return this.assetFromUrl(this._lastSource);
    return undefined;
  }

  assetFromUrl(value, verifiedLesson = false) {
    const validated = this.validateMedia(value);
    if (!validated) return undefined;
    const path = new URL(validated).pathname;
    const match =
      /^\/upv2\/([a-zA-Z0-9_-]+)\/([^/]+)\/(\d{8,}-[a-f0-9]+)(?:-master)?\.m3u8$/i.exec(
        path,
      ) ||
      /^\/upv2\/([a-zA-Z0-9_-]+)\/([^/]+)\/\d{8,}\/video\/\d+\/(\d{8,}-[a-f0-9]+)\.m3u8$/i.exec(
        path,
      );
    if (!match) return undefined;
    const [, course, folder, assetId] = match;
    const page = new URL(location.href);
    const segments = page.pathname.split("/").filter(Boolean);
    const slug = segments[4] ?? segments[3];
    if (segments[1] !== course || !slug) return undefined;
    // Strict lesson match: do not select a manifest retained from another lesson.
    const normalizedFolder = folder.toLowerCase();
    const normalizedSlug = slug.toLowerCase();
    // Lesson slug can include a descriptive prefix absent from the media folder
    // (e.g. web-search-sources -> L4-sources). Do not accept arbitrary stale media.
    const exact = normalizedFolder.endsWith(`-${normalizedSlug}`);
    const tail = normalizedSlug.split("-").at(-1);
    const partial =
      normalizedSlug.includes("-") &&
      normalizedFolder.endsWith(`-${tail}`) &&
      normalizedSlug !== "web-search";
    if (!exact && !partial && !verifiedLesson) return undefined;
    return {
      canonicalVideoId: `${course}/${assetId}`,
      assetId,
      exact,
      url: validated,
    };
  }

  validateMedia(value) {
    const url = parseCdnSource(value);
    if (url?.pathname.startsWith("/upv2/") && url.pathname.endsWith(".m3u8"))
      return url.href;
  }

  async getLessonVideo(lessonUrl) {
    const navigation = performance.getEntriesByType("navigation")[0];
    if (
      navigation?.name &&
      normalizedLessonUrl(new URL(navigation.name)) === lessonUrl
    ) {
      const fromDocument = readLessonVideo(
        Array.from(
          document.scripts ?? [],
          (script) => script.textContent ?? "",
        ),
      );
      if (fromDocument) return fromDocument;
    }

    try {
      // The initial document can still contain the previous lesson after SPA navigation.
      const response = await this.fetch(lessonUrl, {
        credentials: "same-origin",
        signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) return undefined;
      if (response.url) {
        const finalUrl = new URL(response.url);
        if (
          !this.isPage(finalUrl) ||
          normalizedLessonUrl(finalUrl) !== lessonUrl
        )
          return undefined;
      }
      const { children } = parseDocument(await response.text());
      const scripts = DomUtils.getElementsByTagName("script", children);
      return readLessonVideo(scripts.map(DomUtils.textContent));
    } catch {
      return undefined;
    }
  }

  // Performance entries survive client-side lesson navigation. Keep the
  // observation window tied to the current lesson, not to the CDN filename.
  currentLessonKey() {
    return this.lessonUrl();
  }

  refreshLessonWindow() {
    const key = this.currentLessonKey();
    if (this._lessonKey !== key) {
      this._initialLesson = this._lessonKey === undefined;
      this._lessonKey = key;
      this._lessonSince = performance.now();
      this._lastSource = undefined;
    }
  }

  findMediaUrl() {
    this.refreshLessonWindow();
    const entries = [];
    const add = (value, startTime = performance.now()) => {
      const asset = this.assetFromUrl(value);
      if (
        asset &&
        (startTime + 1500 >= this._lessonSince ||
          (this._initialLesson && asset.exact))
      ) {
        entries.push({ url: asset.url, startTime, exact: asset.exact });
      }
    };
    const video = this.getVideoElement();
    add(video?.currentSrc);
    add(video?.src);
    for (const el of document.querySelectorAll(
      "video source[src], video[src]",
    )) {
      add(el.currentSrc);
      add(el.src);
      add(el.getAttribute("src"));
    }
    const collect = (perf) => {
      try {
        for (const entry of perf?.getEntriesByType("resource") || []) {
          const startTime =
            perf === performance
              ? entry.startTime
              : perf.timeOrigin + entry.startTime - performance.timeOrigin;
          if (Number.isFinite(startTime)) add(entry.name, startTime);
        }
      } catch {
        /* inaccessible performance timeline */
      }
    };
    collect(performance);
    for (const frame of document.querySelectorAll("iframe[src]")) {
      try {
        if (new URL(frame.src, location.href).origin === location.origin)
          collect(frame.contentWindow?.performance);
      } catch {
        /* cross-origin iframe */
      }
    }
    const rank = (url) => {
      const path = new URL(url).pathname.toLowerCase();
      if (/master[^/]*\.m3u8$/.test(path)) return 4;
      if (/\/video\/360\/.*\.m3u8$/.test(path)) return 3;
      return 2;
    };
    // Prefer a fresh master; it lets UMP select the appropriate rendition.
    entries.sort(
      (a, b) =>
        Number(b.exact) - Number(a.exact) ||
        rank(b.url) - rank(a.url) ||
        b.startTime - a.startTime,
    );
    const selected = entries[0]?.url;
    if (selected) this._lastSource = selected;
    return selected;
  }

  async waitForMediaUrl(timeoutMs = 5000) {
    const lesson = this.currentLessonKey();
    const until = performance.now() + timeoutMs;
    while (performance.now() < until && lesson === this.currentLessonKey()) {
      const source = this.findMediaUrl();
      if (source) return source;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return undefined;
  }

  async registerMedia(mediaUrl, canonicalVideoId, verifiedLesson = false) {
    const lessonUrl = this.lessonUrl();
    const asset = this.assetFromUrl(mediaUrl, verifiedLesson);
    if (!lessonUrl || !asset || asset.canonicalVideoId !== canonicalVideoId)
      return undefined;
    const { assetId, url } = asset;
    const legacyLessonUrl = lessonUrl.replace(
      "https://www.deeplearning.ai/",
      "https://learn.deeplearning.ai/",
    );
    return await this.registerUmp(
      {
        videoId: assetId,
        pageUrl: lessonUrl,
        manifestUrl: url,
        format: "hls",
        extraFields: { lessonUrl: legacyLessonUrl },
        legacyEndpoint: "/api/deeplearningai/register",
        legacyPayload: {
          lessonUrl: legacyLessonUrl,
          mediaUrl: url,
          videoId: assetId,
        },
        expectedPathname: `/media/deeplearningai/${assetId}/audio.m4a`,
        validateResponse: (data) => !data?.videoId || data.videoId === assetId,
        cacheKey: `${lessonUrl}:${canonicalVideoId}:${url}`,
      },
      { timeoutMs: 15000 },
    );
  }

  async registerLessonSource(lessonUrl, videoId, url, format) {
    const asset = format === "mp4" ? "video.mp4" : "audio.m4a";
    return await this.registerUmp(
      {
        videoId,
        pageUrl: lessonUrl,
        ...(format === "mp4" ? { mediaUrl: url } : { manifestUrl: url }),
        format,
        expectedPathname: `/media/deeplearningai/u/${videoId}/${asset}`,
        validateResponse: (data) => !data.videoId || data.videoId === videoId,
        cacheKey: `${lessonUrl}:${videoId}:${url}`,
      },
      { timeoutMs: 10000, retries: 1 },
    );
  }

  getVideoIdSync() {
    const u = new URL(location.href);
    return this.isPage(u)
      ? this.assetFromCurrentLesson()?.assetId ||
          u.pathname.replace(/^\/courses\//, "").replace(/\/$/, "")
      : undefined;
  }

  async getVideoData() {
    const lesson = this.currentLessonKey();
    if (!lesson) return undefined;
    const umpOrigin = this.getUmpOrigin();
    if (!umpOrigin) {
      console.warn("[FORK][deeplearningai] UMP address is not configured");
      return undefined;
    }
    const lessonVideo = await this.getLessonVideo(lesson);
    if (lesson !== this.currentLessonKey()) return undefined;

    let mediaUrl;
    let videoId = lessonVideo?.id;
    if (lessonVideo?.mp4) {
      mediaUrl = await this.registerLessonSource(
        lesson,
        videoId,
        lessonVideo.mp4,
        "mp4",
      );
    }
    if (!mediaUrl && lesson === this.currentLessonKey()) {
      const source = lessonVideo?.manifest ?? (await this.waitForMediaUrl());
      if (!source || lesson !== this.currentLessonKey()) {
        console.warn(
          "[FORK][deeplearningai] No media source for the current lesson",
        );
        return undefined;
      }
      const asset = this.assetFromUrl(source, Boolean(lessonVideo?.manifest));
      if (asset) {
        videoId = asset.assetId;
        mediaUrl = await this.registerMedia(
          source,
          asset.canonicalVideoId,
          Boolean(lessonVideo?.manifest),
        );
      }
      if (
        !mediaUrl &&
        lessonVideo?.manifest &&
        lesson === this.currentLessonKey()
      ) {
        videoId = lessonVideo.id;
        mediaUrl = await this.registerLessonSource(
          lesson,
          videoId,
          lessonVideo.manifest,
          "hls",
        );
      }
    }
    if (!mediaUrl || lesson !== this.currentLessonKey()) return undefined;
    console.info("[FORK][deeplearningai] UMP media registered", {
      videoId,
      umpOrigin,
    });
    const video = this.getVideoElement();
    return {
      url: mediaUrl,
      videoId,
      host: "deeplearningai",
      duration: Number.isFinite(video?.duration) ? video.duration : undefined,
      isStream: false,
      title: document.title || "DeepLearning.AI",
    };
  }
}
