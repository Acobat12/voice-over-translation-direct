import { UmpHelper } from "./ump.js";

const SITE = "anthropic-partners.skilljar.com";
const ID = /^[A-Za-z0-9]{8}$/;

export default class AnthropicSkilljarHelper extends UmpHelper {
  siteId = "anthropicskilljar";
  getVideoElement() {
    return document.querySelector("video");
  }
  isPage(url = new URL(location.href)) {
    return url.protocol === "https:" && url.hostname === SITE;
  }
  currentItem() {
    if (typeof jwplayer !== "function") return null;
    try {
      const player = jwplayer();
      const item = player?.getPlaylistItem?.();
      if (!ID.test(item?.mediaid || "")) return null;
      return {
        id: item.mediaid,
        title: item.title || document.title,
        duration: player.getDuration?.(),
        item,
      };
    } catch {
      return null;
    }
  }
  async getVideoId(url = location.href) {
    try {
      const parsed = url instanceof URL ? url : new URL(url);
      return this.isPage(parsed) ? this.currentItem()?.id : undefined;
    } catch {
      return undefined;
    }
  }
  async register(id) {
    const current = this.currentItem();
    if (!current || current.id !== id)
      throw new Error("[anthropicskilljar] Player changed before registration");
    const manifests = [];
    for (const source of current.item.sources ?? []) {
      if (typeof source?.file !== "string") continue;
      try {
        const url = new URL(source.file);
        if (
          url.protocol !== "https:" ||
          url.hostname !== "cdn.jwplayer.com" ||
          url.port ||
          url.username ||
          url.password ||
          url.hash ||
          url.pathname !== `/manifests/${id}.m3u8`
        )
          continue;
        if (
          url.search &&
          ([...url.searchParams.keys()].some(
            (key) => key !== "exp" && key !== "sig",
          ) ||
            !/^\d{8,12}$/.test(url.searchParams.get("exp") ?? "") ||
            !/^[A-Fa-f0-9]{16,128}$/.test(url.searchParams.get("sig") ?? ""))
        )
          continue;
        manifests.push(url);
      } catch {
        /* Ignore malformed player sources. */
      }
    }
    const manifestUrl = (manifests.find((url) => url.search) ?? manifests[0])
      ?.href;
    if (!manifestUrl)
      throw new Error(
        "[anthropicskilljar] Signed HLS source unavailable from JW Player",
      );
    const pageUrl = location.origin + location.pathname;
    const mediaUrl = await this.registerUmp(
      {
        videoId: id,
        manifestUrl,
        pageUrl,
        format: "hls",
        legacyEndpoint: "/api/anthropicskilljar/register",
        legacyPayload: { videoId: id, manifestUrl, pageUrl },
        expectedPathname: `/media/anthropicskilljar/${id}/audio.m4a`,
        cacheKey: `${pageUrl}:${id}:${manifestUrl}`,
      },
      { timeoutMs: 15000, throwOnError: true },
    );
    if (!mediaUrl) {
      throw new Error(
        "Skilljar UMP registration unavailable: verify UMP server address in VOT settings",
      );
    }
    return mediaUrl;
  }
  async getVideoData() {
    if (!this.isPage()) return undefined;
    const pageUrl = location.origin + location.pathname;
    const before = this.currentItem();
    if (!before)
      throw new Error("[anthropicskilljar] JW Player mediaid unavailable");
    const url = await this.register(before.id);
    if (
      location.origin + location.pathname !== pageUrl ||
      this.currentItem()?.id !== before.id
    )
      throw new Error("[anthropicskilljar] Video changed during registration");
    return {
      url,
      videoId: before.id,
      host: "anthropicskilljar",
      duration:
        Number.isFinite(before.duration) && before.duration > 0
          ? before.duration
          : undefined,
      isStream: false,
      title: before.title,
    };
  }
}
