import { UmpHelper } from "./ump.js";

const BVID = /^BV[A-Za-z0-9]{8,20}$/;
const EPISODE = /^(cheese|bangumi)\/play\/((?:ss|ep)\d{1,20})$/;

export default class BilibiliHelper extends UmpHelper {
  siteId = "bilibili";
  getVideoElement() {
    return document.querySelector("video");
  }
  getBilibiliVideoId(url) {
    const bangumiId = /\/bangumi\/play\/([^/?#]+)/.exec(url.pathname)?.[1];
    if (bangumiId) return `bangumi/play/${bangumiId}`;
    const cheeseId = /\/cheese\/play\/([^/?#]+)/.exec(url.pathname)?.[1];
    if (cheeseId) return `cheese/play/${cheeseId}`;
    const bvid = [
      /\/video\/(BV[A-Za-z0-9]+)(?:\/|$)/.exec(url.pathname)?.[1],
      url.searchParams.get("bvid"),
      window.__INITIAL_STATE__?.bvid,
      window.__INITIAL_STATE__?.videoData?.bvid,
    ].find((value) => BVID.test(value ?? ""));
    if (bvid) {
      const p = url.searchParams.get("p");
      return `video/${bvid}${/^[1-9]\d{0,3}$/.test(p ?? "") && Number(p) <= 1000 ? `/?p=${p}` : ""}`;
    }
    return /video\/[^/?#]+/.exec(url.pathname)?.[0];
  }
  getBvidAndCid(url) {
    const bvid =
      window.__INITIAL_STATE__?.bvid ||
      window.__INITIAL_STATE__?.videoData?.bvid ||
      /\/video\/(BV[^/?#]+)/.exec(url.pathname)?.[1] ||
      url.searchParams.get("bvid");
    const cid =
      window.__INITIAL_STATE__?.cid ||
      window.__INITIAL_STATE__?.videoData?.cid ||
      window.__INITIAL_STATE__?.videoData?.pages?.[0]?.cid;
    return { bvid, cid };
  }
  async getCidByBvid(bvid) {
    if (!bvid) return undefined;
    try {
      const r = await fetch(
        `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
        { credentials: "include" },
      );
      const json = await r.json();
      return json?.data?.pages?.[0]?.cid;
    } catch {
      return undefined;
    }
  }
  async getVideoUrlFromApi(bvid, cid) {
    if (!bvid || !cid) return undefined;
    try {
      const r = await fetch(
        `https://api.bilibili.com/x/player/playurl` +
          `?bvid=${encodeURIComponent(bvid)}` +
          `&cid=${encodeURIComponent(cid)}` +
          `&qn=16&type=mp4&platform=html5&high_quality=0`,
        { credentials: "include" },
      );
      const json = await r.json();
      return json?.data?.durl?.[0]?.url || json?.durl?.[0]?.url;
    } catch {
      return undefined;
    }
  }
  async registerProxyVideo(bvid, page) {
    if (
      !BVID.test(bvid) ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > 1000
    )
      return undefined;
    return await this.registerUmp(
      {
        videoId: bvid,
        pageUrl: `https://www.bilibili.com/video/${bvid}/?p=${page}`,
        extraFields: { bvid, page },
        legacyEndpoint: "/api/bilibili/register",
        legacyPayload: { bvid, page },
        expectedPathname: `/media/bilibili/${bvid}/p${page}/audio.m4a`,
        cacheKey: `bv:${bvid}:p${page}`,
      },
      { timeoutMs: 10000 },
    );
  }
  async registerDirectVideo(type, videoId, sourceUrl) {
    if (!/^(cheese|bangumi)$/.test(type) || !/^(ss|ep)\d{1,20}$/.test(videoId))
      return undefined;
    let parsed;
    try {
      parsed = new URL(sourceUrl);
      if (
        parsed.protocol !== "https:" ||
        parsed.port ||
        parsed.username ||
        parsed.password ||
        parsed.hash ||
        !(
          /^(?:[a-z0-9-]+\.)+(?:bilivideo\.com|hdslb\.com)$/i.test(
            parsed.hostname,
          ) || parsed.hostname === "upos-hz-mirrorakam.akamaized.net"
        ) ||
        !/\.(?:mp4|m4s)$/i.test(parsed.pathname)
      )
        return undefined;
    } catch {
      return undefined;
    }
    return await this.registerUmp(
      {
        videoId,
        mediaUrl: parsed.href,
        extraFields: { type, sourceUrl: parsed.href },
        legacyEndpoint: "/api/bilibili/register",
        legacyPayload: { type, videoId, sourceUrl: parsed.href },
        expectedPathname: `/media/bilibili/${type}/${videoId}/audio.m4a`,
        cacheKey: `${type}:${videoId}:${parsed.href}`,
      },
      { timeoutMs: 10000 },
    );
  }
  async getVideoData() {
    const currentUrl = new URL(location.href);
    const video = this.getVideoElement();
    const videoId = this.getBilibiliVideoId(currentUrl);
    if (!videoId) return undefined;
    const episode = EPISODE.exec(videoId);
    const ordinary = /^video\/(BV[A-Za-z0-9]{8,20})(?:\/\?p=(\d+))?$/.exec(
      videoId,
    );
    let mediaUrl;
    if (episode) {
      for (const source of new Set([video?.currentSrc, video?.src])) {
        if (!source) continue;
        mediaUrl = await this.registerDirectVideo(
          episode[1],
          episode[2],
          source,
        );
        if (mediaUrl || location.href !== currentUrl.href) break;
      }
      if (!mediaUrl && location.href === currentUrl.href) {
        const state = window.__INITIAL_STATE__;
        const episodeInfo = state?.epInfo;
        const matchingEpisode = episode[2] === `ep${episodeInfo?.id}`;
        const matchingSeason =
          episode[2] === `ss${state?.mediaInfo?.season_id}`;
        if (
          (matchingEpisode || matchingSeason) &&
          BVID.test(episodeInfo?.bvid ?? "")
        ) {
          mediaUrl = await this.registerProxyVideo(episodeInfo.bvid, 1);
        }
      }
    } else if (ordinary) {
      mediaUrl = await this.registerProxyVideo(
        ordinary[1],
        Number(ordinary[2] ?? "1"),
      );
    }
    if (location.href !== currentUrl.href) return undefined;
    if (!mediaUrl) {
      console.warn("[VOT][bilibili] UMP registration failed", videoId);
      return undefined;
    }
    return {
      url: mediaUrl,
      videoId,
      host: "bilibili",
      duration: video?.duration,
      isStream: false,
    };
  }
  async getVideoId(url) {
    return this.getBilibiliVideoId(url);
  }
}
