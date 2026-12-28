import { normalizeSummaryCacheKey } from "./cache";

export const MAX_ALICE_HAR_BYTES = 32 * 1024 * 1024;
const MAX_BRIEF_CHARS = 100_000;

export type AliceVideoBrief = {
  videoKey: string;
  text: string;
  cacheHit?: boolean;
};

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

export function getAliceVideoKey(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  try {
    const url = new URL(value);
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      url.username ||
      url.password
    )
      return;
    if (
      url.hostname === "youtu.be" ||
      /(^|\.)youtube(?:-nocookie)?\.com$/u.test(url.hostname)
    ) {
      const youtubeUrl = url.href.replace(
        "youtube-nocookie.com",
        "youtube.com",
      );
      const id = normalizeSummaryCacheKey(youtubeUrl);
      if (/^[\w-]{11}$/u.test(id)) return `youtube:${id}`;
    }
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (key.startsWith("utm_")) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    return url.href;
  } catch {
    return;
  }
}

/** Reads the completed, plain-text video cards from a received message. */
export function parseAliceSummaryMessage(message: unknown): AliceVideoBrief[] {
  const directive = object(object(message)?.directive);
  const response = object(object(directive?.payload)?.json_response);
  if (response?.is_last !== true) return [];

  const results: AliceVideoBrief[] = [];
  for (const entry of array(object(response.base_response)?.cards)) {
    const card = object(object(entry)?.rich_uicard);
    if (card?.uicomponent_name !== "SummarizationCard") continue;
    const data = object(parseJson(object(card.data)?.json_data));
    if (data?.source_type !== "video" || typeof data.plain_text !== "string")
      continue;
    const text = data.plain_text.replace(/\r\n?/gu, "\n");
    const videoKey = getAliceVideoKey(data.source_url);
    if (!videoKey || text.length > MAX_BRIEF_CHARS || !text.trim()) continue;
    results.push({
      videoKey,
      text,
      cacheHit:
        typeof data.brief_cache_hit === "boolean"
          ? data.brief_cache_hit
          : undefined,
    });
  }
  return results;
}

/** The HAR is read locally. Request metadata is used only to identify the stream. */
export function parseAliceSummaryHar(text: string): AliceVideoBrief[] {
  if (text.length > MAX_ALICE_HAR_BYTES) {
    throw new Error("The HAR file is larger than 32 MiB.");
  }
  const log = object(object(parseJson(text.replace(/^\uFEFF/u, "")))?.log);
  if (!Array.isArray(log?.entries)) throw new Error("Invalid HAR file.");

  const latest = new Map<string, AliceVideoBrief>();
  for (const value of log.entries) {
    const entry = object(value);
    const url = object(entry?.request)?.url;
    if (
      typeof url !== "string" ||
      !/^wss:\/\/alice\.yandex\.ru\/uni\.ws(?:[?#]|$)/u.test(url) ||
      object(entry?.response)?.status !== 101
    )
      continue;
    for (const item of array(entry?._webSocketMessages)) {
      const frame = object(item);
      if (
        frame?.type !== "receive" ||
        typeof frame.data !== "string" ||
        !frame.data.includes("SummarizationCard")
      )
        continue;
      for (const brief of parseAliceSummaryMessage(parseJson(frame.data))) {
        latest.set(brief.videoKey, brief);
      }
    }
  }
  return [...latest.values()];
}
