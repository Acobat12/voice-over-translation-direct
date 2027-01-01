import { VideoService as CoreVideoService } from "@vot.js/core/types/service";
import { localLinkRe, VideoDataError } from "@vot.js/core/utils/videoData";
import sites from "../data/sites.js";
import VideoHelper, { availableHelpers } from "../helpers/index.js";

function hasHelper(host) {
  return host in availableHelpers;
}
export function getService() {
  if (localLinkRe.exec(window.location.href)) {
    return [];
  }
  const hostname = window.location.hostname;
  const enteredURL = new URL(window.location.href);
  const isMatches = (match) => {
    if (match instanceof RegExp) {
      return match.test(hostname);
    } else if (typeof match === "string") {
      return hostname.includes(match);
    } else if (typeof match === "function") {
      return match(enteredURL);
    }
    return false;
  };
  return sites.filter((e) => {
    return (
      !!e.match &&
      (Array.isArray(e.match) ? e.match.some(isMatches) : isMatches(e.match)) &&
      e.host &&
      e.url
    );
  });
}
export async function getVideoID(service, opts = {}) {
  const url = new URL(window.location.href);
  const serviceHost = service.host;
  if (hasHelper(serviceHost)) {
    const helper = new VideoHelper(opts).getHelper(serviceHost);
    return await helper.getVideoId(url);
  }
  return serviceHost === CoreVideoService.custom ? url.href : undefined;
}
export async function getVideoData(service, opts = {}) {
  const currentUrl = new URL(window.location.href);
  const videoId = await getVideoID(service, opts);
  if (!videoId) {
    throw new VideoDataError(`Entered unsupported link: "${service.host}"`);
  }
  const origin = currentUrl.origin;
  if (
    [
      CoreVideoService.peertube,
      CoreVideoService.coursehunterLike,
      CoreVideoService.bunnystream,
      CoreVideoService.cloudflarestream,
    ].includes(service.host)
  ) {
    service.url = origin;
  }
  if (service.rawResult) {
    return {
      url: videoId,
      videoId,
      host: service.host,
      duration: undefined,
    };
  }
  if (!service.needExtraData) {
    return {
      url: service.url + videoId,
      videoId,
      host: service.host,
      duration: undefined,
    };
  }
  if (!hasHelper(service.host)) {
    throw new VideoDataError(`No helper is available for "${service.host}"`);
  }
  const helper = new VideoHelper({
    ...opts,
    service,
    origin,
  }).getHelper(service.host);
  const result = await helper.getVideoData(videoId);
  if (!result) {
    throw new VideoDataError(`Failed to get video raw url for ${service.host}`);
  }
  return {
    ...result,
    url: result.url,
    videoId,
    host: service.host,
  };
}
