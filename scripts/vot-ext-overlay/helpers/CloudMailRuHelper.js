import { UmpHelper } from "./ump.js";

const HLS_PATH =
  /^\/(?:video\/(?:0p|\d+p(?:_\d+)?)|videowl\/view\/[A-Za-z0-9_-]+\/g\/[A-Za-z0-9_@.%+-]+\/(?:0p|\d+p(?:_\d+)?))\/([A-Za-z0-9_+=-]+)\.m3u8$/i;
const BRIDGE_KEY = "__FORK_CLOUDMAILRU_MANIFEST__";
const BRIDGE_PAGE_KEY = "__FORK_CLOUDMAILRU_MANIFEST_PAGE__";

export function parseCloudMailRuManifest(value) {
  try {
    const url = new URL(value);
    const path = HLS_PATH.exec(url.pathname);
    if (
      !path ||
      url.protocol !== "https:" ||
      !/^cloclo\d+\.cloud\.mail\.ru$/i.test(url.hostname) ||
      url.port ||
      url.username ||
      url.password ||
      url.hash ||
      [...url.searchParams.keys()].some((key) => key !== "double_encode") ||
      (url.searchParams.has("double_encode") &&
        url.searchParams.get("double_encode") !== "1")
    )
      return undefined;
    const id = path[1].replace(/\+/g, "-").replace(/=+$/, "");
    return /^[A-Za-z0-9_-]{4,256}$/.test(id)
      ? { url: url.href, id }
      : undefined;
  } catch {
    return undefined;
  }
}

export function resolveCloudMailRuPublicManifest(html, publicUrl) {
  try {
    const dispatcher =
      /"videowl_view"\s*:\s*\{[^{}]{0,300}?"url"\s*:\s*"((?:[^"\\]|\\.)+)"/u.exec(
        html,
      )?.[1];
    const id = /^\/public\/([A-Za-z0-9_-]+\/[A-Za-z0-9_-]+)\/?$/u.exec(
      new URL(publicUrl).pathname,
    )?.[1];
    if (!dispatcher || !id) return undefined;
    const base = new URL(JSON.parse(`"${dispatcher}"`));
    if (base.search || base.hash) return undefined;
    base.pathname = `${base.pathname.replace(/\/$/u, "")}/0p/${btoa(id)}.m3u8`;
    base.searchParams.set("double_encode", "1");
    return parseCloudMailRuManifest(base.href)?.url;
  } catch {
    return undefined;
  }
}

export default class CloudMailRuHelper extends UmpHelper {
  siteId = "cloudmailru";
  constructor(opts = {}) {
    super(opts);
    this.manifestUrl = opts.manifestUrl;
  }

  getVideoElement() {
    return (
      this.video ||
      (typeof document !== "undefined"
        ? document.querySelector("video.vjs-tech, video")
        : null)
    );
  }

  isMailRuPage(url = new URL(location.href)) {
    return /^(?:(?:www\.)?cloud|app)\.mail\.ru$/i.test(url.hostname);
  }

  validateManifest(value) {
    return parseCloudMailRuManifest(value)?.url;
  }

  getManifestUrl() {
    const bridged =
      this.validateManifest(this.manifestUrl) ||
      (globalThis[BRIDGE_PAGE_KEY] === globalThis.location?.href
        ? this.validateManifest(globalThis[BRIDGE_KEY])
        : undefined);
    if (bridged) return bridged;
    // Fallback for direct helper usage without the sniffer bridge.
    const video = this.getVideoElement();
    const candidates = [];
    const add = (value) => {
      const valid = this.validateManifest(value);
      if (valid) candidates.push(valid);
    };
    const playerId = video?.id?.replace(/_html5_api$/, "");
    try {
      const player = playerId && globalThis.videojs?.getPlayer?.(playerId);
      add(player?.currentSource?.()?.src);
      for (const source of player?.currentSources?.() || []) add(source.src);
    } catch {}
    for (const el of globalThis.document?.querySelectorAll(
      "video[src], video source[src]",
    ) ?? [])
      add(el.getAttribute("src"));
    if (candidates.length === 0) {
      const publicId = this.getPublicVideoId(this.getPublicUrl());
      try {
        for (const entry of performance
          .getEntriesByType("resource")
          .reverse()) {
          const manifest = parseCloudMailRuManifest(entry.name);
          if (manifest && (!publicId || manifest.id === publicId))
            add(manifest.url);
        }
      } catch {}
    }
    candidates.sort(
      (a, b) =>
        Number(new URL(b).pathname.includes("/0p/")) -
        Number(new URL(a).pathname.includes("/0p/")),
    );
    return candidates[0];
  }

  getMailRuVideoId(manifestUrl) {
    return parseCloudMailRuManifest(manifestUrl)?.id;
  }

  getMailRuTitle() {
    let path = "";
    try {
      path = decodeURIComponent(
        location.pathname.split("/").filter(Boolean).pop() || "",
      );
    } catch {}
    const docTitle = typeof document !== "undefined" ? document.title : "";
    return path && path !== "home" ? path : docTitle || "Cloud Mail.ru";
  }

  getPublicUrl() {
    const url = new URL(location.href);
    if (!this.isMailRuPage(url)) return undefined;
    const publicMatch =
      /^\/public\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname);
    if (publicMatch)
      return `https://cloud.mail.ru/public/${publicMatch[1]}/${publicMatch[2]}`;
    const weblink = url.searchParams.get("weblink");
    if (weblink && /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(weblink)) {
      return `https://cloud.mail.ru/public/${weblink}`;
    }
    return undefined;
  }

  getPublicVideoId(publicUrl) {
    if (!publicUrl) return undefined;
    const weblink = new URL(publicUrl).pathname.replace(/^\/public\//, "");
    const encoded = btoa(weblink);
    return encoded.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  async getPublicManifest(publicUrl) {
    if (!publicUrl) return undefined;
    try {
      const response = await this.fetch(publicUrl, {
        timeout: 10000,
        redirect: "error",
      });
      if (!response.ok) return undefined;
      return resolveCloudMailRuPublicManifest(await response.text(), publicUrl);
    } catch {
      return undefined;
    }
  }

  async registerProxyVideo(manifestUrl, videoId, publicUrl) {
    const manifest = parseCloudMailRuManifest(manifestUrl);
    if (!videoId || (!publicUrl && !manifest)) return undefined;
    const manifestPayload = manifest && {
      videoId: manifest.id,
      manifestUrl: manifest.url,
    };
    const publicPayload = publicUrl && { videoId, publicUrl, prewarm: true };
    // UMP uses the CDN fast path only if both IDs agree.
    const publicMatchesManifest =
      manifest?.id === videoId && Boolean(publicPayload);
    const candidates = [
      manifestPayload && {
        ...(publicMatchesManifest ? publicPayload : {}),
        ...manifestPayload,
      },
      publicPayload,
    ].filter(Boolean);

    for (const { publicUrl: shareUrl, ...payload } of candidates) {
      try {
        const registered = await this.registerUmpDetailed(
          {
            ...payload,
            pageUrl: shareUrl,
            format: "hls",
            extraFields: shareUrl
              ? { publicUrl: shareUrl, prewarm: true }
              : undefined,
            legacyEndpoint: "/api/cloudmailru/register",
            legacyPayload: payload.manifestUrl
              ? manifestPayload
              : publicPayload,
            pathnamePattern:
              /^\/media\/cloudmailru\/[A-Za-z0-9_-]{4,256}\/(?:audio\.m4a|video\.mp4)$/,
            cacheKey: `${payload.videoId}:${shareUrl || ""}:${payload.manifestUrl || ""}`,
          },
          { timeoutMs: 45000, retries: 1 },
        );
        if (registered?.mediaUrl) return registered.mediaUrl;
      } catch (error) {
        console.warn("[FORK][mailru] UMP registration could not be completed", {
          source: payload.manifestUrl ? "hls" : "public-link",
          error: error?.name,
        });
      }
    }
    return undefined;
  }

  async getVideoId(url) {
    const pageUrl =
      url instanceof URL ? url : new URL(url || location.href, location.href);
    if (!this.isMailRuPage(pageUrl)) return undefined;
    const publicUrl = this.getPublicUrl();
    if (publicUrl) return this.getPublicVideoId(publicUrl);
    return this.getMailRuVideoId(this.getManifestUrl());
  }

  async getVideoData(videoId) {
    if (!this.isMailRuPage()) return undefined;
    const publicUrl = this.getPublicUrl();
    const manifestUrl =
      this.getManifestUrl() ?? (await this.getPublicManifest(publicUrl));
    if (!publicUrl && !manifestUrl) {
      console.warn(
        "[FORK][mailru] no HLS available from sniffer bridge or fallback",
      );
      return undefined;
    }
    const resolvedId = publicUrl
      ? this.getPublicVideoId(publicUrl)
      : this.getMailRuVideoId(manifestUrl);
    if (!resolvedId) return undefined;
    const mediaUrl = await this.registerProxyVideo(
      manifestUrl,
      resolvedId,
      publicUrl,
    );
    if (!mediaUrl) return undefined;
    const duration = this.getVideoElement()?.duration;
    return {
      url: mediaUrl,
      videoId: resolvedId,
      host: "cloudmailru",
      duration: Number.isFinite(duration) ? duration : undefined,
      isStream: false,
      title: this.getMailRuTitle(),
    };
  }
}
