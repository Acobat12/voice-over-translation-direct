import { proxyWorkerHost } from "../../config/config";
import {
  buildUmpEndpoints,
  deriveUmpOriginFromStorage,
  isNonUmpInfrastructureHost,
} from "../../config/umpConfig";

const AUDIO_SOURCE_PREFIX =
  "https://vtrans.s3-private.mds.yandex.net/tts/prod/";
const AUDIO_PROXY_PATH_PREFIX = "/video-translation/audio-proxy/";

const SUBTITLE_SOURCE_PREFIX =
  "https://brosubs.s3-private.mds.yandex.net/vtrans/";
const SUBTITLE_PROXY_PATH_PREFIX = "/video-subtitles/subtitles-proxy/";

export type ProxyConfig = {
  translateProxyEnabled?: number | null;
  proxyWorkerHost?: string | null;
  umpBaseUrl?: string | null;
  proxyServerPreset?: string | null;
};

function getProxyHost(config: ProxyConfig): string {
  const preset = config.proxyServerPreset;
  if (preset === "builtin" || !preset) return proxyWorkerHost;

  const umpOrigin = deriveUmpOriginFromStorage(config);
  const endpoints = buildUmpEndpoints(umpOrigin);

  if (preset === "ump-protobuf") {
    return endpoints?.votHost || proxyWorkerHost;
  }

  const rawHost = String(config.proxyWorkerHost || "").trim();
  if (rawHost && !isNonUmpInfrastructureHost(rawHost)) {
    return rawHost.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  }

  return endpoints?.votHost || proxyWorkerHost;
}

function isProxyRoutingEnabled(config: ProxyConfig): boolean {
  return (
    config.translateProxyEnabled === 2 &&
    config.proxyServerPreset !== "ump-media"
  );
}

export function proxifyYandexAudioUrl(
  audioUrl: string,
  config: ProxyConfig,
): string {
  if (
    !isProxyRoutingEnabled(config) ||
    !audioUrl.startsWith(AUDIO_SOURCE_PREFIX)
  ) {
    return audioUrl;
  }

  return audioUrl.replace(
    AUDIO_SOURCE_PREFIX,
    `https://${getProxyHost(config)}${AUDIO_PROXY_PATH_PREFIX}`,
  );
}

export function unproxifyYandexAudioUrl(audioUrl: string): string {
  const str = String(audioUrl || "");
  if (!str) return str;

  try {
    const url = new URL(str);
    const marker = `/vot${AUDIO_PROXY_PATH_PREFIX}`;
    if (
      !url.pathname.startsWith(AUDIO_PROXY_PATH_PREFIX) &&
      !url.pathname.startsWith(marker)
    ) {
      return str;
    }

    url.host = "vtrans.s3-private.mds.yandex.net";
    url.pathname = `/tts/prod/${url.pathname
      .slice(
        url.pathname.startsWith(marker)
          ? marker.length
          : AUDIO_PROXY_PATH_PREFIX.length,
      )
      .replace(/^\/+/, "")}`;
    url.protocol = "https:";
    return url.toString();
  } catch {
    return str;
  }
}

export function isYandexAudioUrlOrProxy(
  url: string,
  config: ProxyConfig,
): boolean {
  return (
    url.startsWith(AUDIO_SOURCE_PREFIX) ||
    (config.proxyServerPreset !== "ump-media" &&
      url.startsWith(
        `https://${getProxyHost(config)}${AUDIO_PROXY_PATH_PREFIX}`,
      ))
  );
}

export function proxifyYandexSubtitlesUrl(
  subtitlesUrl: string,
  config: ProxyConfig,
): string {
  if (
    !isProxyRoutingEnabled(config) ||
    !subtitlesUrl.startsWith(SUBTITLE_SOURCE_PREFIX)
  ) {
    return subtitlesUrl;
  }

  const subtitlesPath = subtitlesUrl.slice(SUBTITLE_SOURCE_PREFIX.length);
  return `https://${getProxyHost(config)}${SUBTITLE_PROXY_PATH_PREFIX}${subtitlesPath}`;
}

export function unproxifyYandexSubtitlesUrl(subtitlesUrl: string): string {
  const str = String(subtitlesUrl || "");
  if (!str) return str;

  try {
    const url = new URL(str);
    const marker = `/vot${SUBTITLE_PROXY_PATH_PREFIX}`;
    if (
      !url.pathname.startsWith(SUBTITLE_PROXY_PATH_PREFIX) &&
      !url.pathname.startsWith(marker)
    ) {
      return str;
    }

    url.host = "brosubs.s3-private.mds.yandex.net";
    url.pathname = `/vtrans/${url.pathname
      .slice(
        url.pathname.startsWith(marker)
          ? marker.length
          : SUBTITLE_PROXY_PATH_PREFIX.length,
      )
      .replace(/^\/+/, "")}`;
    url.protocol = "https:";
    return url.toString();
  } catch {
    return str;
  }
}
