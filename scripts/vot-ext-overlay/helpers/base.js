import { fetchWithTimeout } from "@vot.js/shared/utils/utils";
export class VideoHelperError extends Error {
  constructor(message) {
    super(message);
    this.name = "VideoHelperError";
  }
}
const defaultOrigin = () =>
  typeof window !== "undefined" && window.location?.origin
    ? window.location.origin
    : typeof location !== "undefined" && location?.origin
      ? location.origin
      : "";
const defaultReferer = () =>
  typeof document !== "undefined" && document.referrer
    ? document.referrer
    : defaultOrigin()
      ? `${defaultOrigin()}/`
      : "";
export class BaseHelper {
  API_ORIGIN = defaultOrigin();
  fetch;
  extraInfo;
  referer;
  origin;
  service;
  video;
  language;
  constructor({
    fetchFn = fetchWithTimeout,
    extraInfo = true,
    referer = defaultReferer(),
    origin = defaultOrigin(),
    service,
    video,
    language = "en",
  } = {}) {
    this.fetch = fetchFn;
    this.extraInfo = extraInfo;
    this.referer = referer;
    this.origin = /^(http(s)?):\/\//.test(String(origin))
      ? origin
      : defaultOrigin();
    this.service = service;
    this.video = video;
    this.language = language;
  }
  getVideoData(_videoId) {
    return Promise.resolve(undefined);
  }
  getVideoId(_url) {
    return Promise.resolve(undefined);
  }
  returnBaseData(videoId) {
    if (!this.service) {
      return undefined;
    }
    return {
      url: this.service.url + videoId,
      videoId,
      host: this.service.host,
      duration: undefined,
    };
  }
}
