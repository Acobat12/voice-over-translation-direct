import YoutubeHelper from "@vot.js/ext/helpers/youtube";
import type { CacheSubtitle } from "../types/core/cacheManager";
import { GM_fetch, isSupportGMXhr } from "../utils/gm";
import { stripCaptionMarkup } from "../utils/subtitlePlainText";
import { unproxifyYandexSubtitlesUrl } from "../videoHandler/modules/proxyShared";

export type CaptionTrackCandidate = {
  baseUrl: string;
  languageCode: string;
  kind?: string;
  format?: string;
  translatedFromLanguage?: string;
};

export type TimedTranscriptCue = {
  startSec: number;
  text: string;
};

export type TranscriptResult = {
  text: string;
  language: string;
  isAsr: boolean;
  cues?: TimedTranscriptCue[];
};

export type PageVideoMetadata = {
  originalTitle?: string;
  author?: string;
  description?: string;
};

type TimedTextJson3 = {
  events?: Array<{
    tStartMs?: number;
    dDurationMs?: number;
    segs?: Array<{ utf8?: string }>;
  }>;
};

export function decodeHtmlEntities(str: string): string {
  if (!str) return "";
  return str.replace(/&(?:amp|lt|gt|quot|nbsp|#\d+);/g, (entity) => {
    switch (entity) {
      case "&amp;":
        return "&";
      case "&lt;":
        return "<";
      case "&gt;":
        return ">";
      case "&quot;":
        return '"';
      case "&nbsp;":
        return " ";
      default: {
        const code = Number(entity.slice(2, -1));
        return Number.isInteger(code) &&
          code >= 0 &&
          code <= 0x10ffff &&
          !(code >= 0xd800 && code <= 0xdfff)
          ? String.fromCodePoint(code)
          : entity;
      }
    }
  });
}

export function selectBestCaptionTrack(
  tracks: CaptionTrackCandidate[],
  preferredLanguage?: string,
): CaptionTrackCandidate | null {
  if (!Array.isArray(tracks) || tracks.length === 0) {
    return null;
  }

  const matchesLang = (trackLang: string, code: string) =>
    trackLang === code || trackLang.startsWith(`${code}-`);

  const pref = String(preferredLanguage || "")
    .trim()
    .toLowerCase()
    .split(/[-_]/)[0];

  // 1. User's target summary language first (any language!)
  if (pref) {
    const prefManual = tracks.find(
      (t) => matchesLang(t.languageCode, pref) && t.kind !== "asr",
    );
    if (prefManual) return prefManual;
    const prefAsr = tracks.find((t) => matchesLang(t.languageCode, pref));
    if (prefAsr) return prefAsr;
  }

  // 2. Any manual (human-written) subtitle track in the video's original language
  const anyManual = tracks.find((t) => t.kind !== "asr");
  if (anyManual) return anyManual;

  // 3. English or Russian auto-generated tracks if available, else first track
  return (
    tracks.find((t) => matchesLang(t.languageCode, "en")) ??
    tracks.find((t) => matchesLang(t.languageCode, "ru")) ??
    tracks[0] ??
    null
  );
}

/** Normalize Chinese scripts separately; ordinary locale variants share a base. */
export function transcriptLanguageKey(language?: string): string {
  const clean = String(language || "")
    .trim()
    .toLowerCase()
    .replace(/_/g, "-");
  if (/^zh-(?:hant|tw|hk|mo)$/.test(clean)) return "zh-hant";
  if (/^zh(?:-(?:hans|cn|sg))?$/.test(clean)) return "zh-hans";
  return clean.split("-")[0];
}

export function isOriginalCaptionTrack(track: CaptionTrackCandidate): boolean {
  return (
    !track.translatedFromLanguage && !/[?&]tlang=/i.test(track.baseUrl || "")
  );
}

/**
 * Selects the original (non-translated) subtitle track of the video.
 * Never prefers a translated Russian track over the video's original language.
 */
export function selectOriginalCaptionTrack(
  tracks: CaptionTrackCandidate[],
  detectedLanguage?: string,
): CaptionTrackCandidate | null {
  if (!Array.isArray(tracks) || tracks.length === 0) {
    return null;
  }
  const detected =
    detectedLanguage && detectedLanguage !== "auto"
      ? transcriptLanguageKey(detectedLanguage)
      : "";

  if (detected) {
    const detectedOriginals = tracks.filter(
      (t) =>
        isOriginalCaptionTrack(t) &&
        transcriptLanguageKey(t.languageCode) === detected,
    );
    const manualDetected = detectedOriginals.find((t) => t.kind !== "asr");
    if (manualDetected) return manualDetected;
    if (detectedOriginals[0]) return detectedOriginals[0];
  }

  const manualOriginal = tracks.find(
    (t) => isOriginalCaptionTrack(t) && t.kind !== "asr",
  );
  if (manualOriginal) return manualOriginal;

  const asrOriginal = tracks.find(isOriginalCaptionTrack);
  if (asrOriginal) return asrOriginal;

  return null;
}

/**
 * Selects an available Russian subtitle track, preferring original captions.
 */
export function selectRussianCaptionTrack(
  tracks: CaptionTrackCandidate[],
): CaptionTrackCandidate | null {
  if (!Array.isArray(tracks) || tracks.length === 0) {
    return null;
  }
  const ruTracks = tracks.filter(
    (t) => transcriptLanguageKey(t.languageCode) === "ru",
  );
  if (!ruTracks.length) return null;

  return (
    ruTracks.find((t) => isOriginalCaptionTrack(t) && t.kind !== "asr") ??
    ruTracks.find(isOriginalCaptionTrack) ??
    ruTracks.find((t) => t.kind !== "asr") ??
    ruTracks[0] ??
    null
  );
}

export function selectContextCaptionTrack(
  tracks: CaptionTrackCandidate[],
  preferredLanguage?: string,
): CaptionTrackCandidate | null {
  if (!Array.isArray(tracks) || tracks.length === 0) {
    return null;
  }
  const preferred = transcriptLanguageKey(preferredLanguage);
  const isOriginal = (t: CaptionTrackCandidate) =>
    !t.translatedFromLanguage && !/[?&]tlang=/i.test(t.baseUrl);
  const byLanguage = (lang: string) => {
    const matches = tracks.filter(
      (t) => transcriptLanguageKey(t.languageCode) === lang,
    );
    return (
      matches.find((t) => isOriginal(t) && t.kind !== "asr") ??
      matches.find(isOriginal) ??
      matches.find((t) => t.kind !== "asr") ??
      matches[0]
    );
  };
  return (
    (preferred ? byLanguage(preferred) : undefined) ??
    byLanguage("ru") ??
    tracks.find((t) => isOriginal(t) && t.kind !== "asr") ??
    tracks.find(isOriginal) ??
    tracks[0] ??
    null
  );
}

export function parseTimedTextEventsWithCues(json3: TimedTextJson3): {
  text: string;
  cues: TimedTranscriptCue[];
} {
  if (!json3 || !Array.isArray(json3.events)) {
    return { text: "", cues: [] };
  }

  const textParts: string[] = [];
  const cues: TimedTranscriptCue[] = [];
  for (const event of json3.events) {
    if (!Array.isArray(event.segs) || event.segs.length === 0) continue;
    const segText = event.segs
      .map((s) => s?.utf8 ?? "")
      .join("")
      .replace(/[\r\n]+/g, " ")
      .trim();
    const cleanText = decodeHtmlEntities(segText).replace(/\s+/g, " ").trim();
    if (cleanText) {
      textParts.push(cleanText);
      const startSec = Math.max(0, (Number(event.tStartMs) || 0) / 1000);
      cues.push({ startSec, text: cleanText });
    }
  }

  return {
    text: textParts.join(" ").replace(/\s+/g, " ").trim(),
    cues,
  };
}

export function parseTimedTextEvents(json3: TimedTextJson3): string {
  return parseTimedTextEventsWithCues(json3).text;
}

function parseTimestampToSeconds(raw: string): number | null {
  const cleaned = raw.trim().replace(",", ".");
  const parts = cleaned.split(":");
  if (parts.length < 2 || parts.length > 3) return null;
  const nums = parts.map((p) => Number.parseFloat(p));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (nums.length === 3) {
    return nums[0] * 3600 + nums[1] * 60 + nums[2];
  }
  return nums[0] * 60 + nums[1];
}

export function parseTimedSubtitlePayload(rawText: string): {
  text: string;
  cues: TimedTranscriptCue[];
} {
  const trimmed = rawText.trim();
  if (!trimmed) return { text: "", cues: [] };

  // JSON format (YouTube json3 or VOT subtitle JSON)
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (Array.isArray((parsed as TimedTextJson3).events)) {
        return parseTimedTextEventsWithCues(parsed as TimedTextJson3);
      }
      const rawArray = Array.isArray(parsed.subtitles)
        ? parsed.subtitles
        : Array.isArray(parsed)
          ? parsed
          : null;
      if (rawArray) {
        const cues: TimedTranscriptCue[] = [];
        const textParts: string[] = [];
        let lastStartSec = 0;
        let hasTimestamp = false;
        for (const item of rawArray as Array<Record<string, unknown>>) {
          const directText = String(item?.text ?? item?.content ?? "")
            .replace(/\s+/g, " ")
            .trim();
          const tokensText =
            !directText && Array.isArray(item?.tokens)
              ? (item.tokens as Array<Record<string, unknown>>)
                  .map((tok) => String(tok?.text ?? ""))
                  .join("")
                  .replace(/\s+/g, " ")
                  .trim()
              : "";
          const clean = directText || tokensText;
          if (!clean) continue;
          textParts.push(clean);
          const rawStartMs =
            typeof item?.startMs === "number"
              ? item.startMs
              : typeof item?.tStartMs === "number"
                ? item.tStartMs
                : typeof item?.startTime === "number"
                  ? item.startTime * 1000
                  : typeof item?.start === "number"
                    ? item.start * 1000
                    : null;
          if (rawStartMs !== null && Number.isFinite(rawStartMs)) {
            lastStartSec = Math.max(0, rawStartMs / 1000);
            hasTimestamp = true;
          }
          cues.push({ startSec: lastStartSec, text: clean });
        }
        return {
          text: textParts.join(" ").replace(/\s+/g, " ").trim(),
          cues: hasTimestamp ? cues : [],
        };
      }
    } catch {
      // Fall through to VTT/SRT/ASS parsing.
    }
  }

  // Strip WebVTT / SRT / ASS headers while capturing cue start timestamps.
  const rawLines = trimmed.split(/\r?\n/);
  const textLines: string[] = [];
  const cues: TimedTranscriptCue[] = [];
  let currentCueStartSec: number | null = null;
  let currentCueParts: string[] = [];

  const flushCurrentCue = () => {
    if (currentCueStartSec !== null && currentCueParts.length > 0) {
      const joinedCue = currentCueParts.join(" ").replace(/\s+/g, " ").trim();
      if (joinedCue) {
        cues.push({ startSec: currentCueStartSec, text: joinedCue });
      }
    }
    currentCueParts = [];
  };

  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line) {
      flushCurrentCue();
      currentCueStartSec = null;
      continue;
    }
    if (/^WEBVTT/i.test(line)) continue;
    if (/^(NOTE|STYLE|REGION)\b/i.test(line)) continue;
    if (/^\d+$/.test(line) && currentCueStartSec === null) continue;
    if (
      /^(\[Script Info\]|\[V4\+? Styles\]|\[Events\]|Format:|Style:)/i.test(
        line,
      )
    ) {
      continue;
    }

    const timingMatch =
      /^((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)\s*-->/.exec(line);
    if (timingMatch) {
      flushCurrentCue();
      currentCueStartSec = parseTimestampToSeconds(timingMatch[1]);
      continue;
    }

    const assMatch =
      /^Dialogue:\s*[^,]*,\s*((?:\d+:)?\d{1,2}:\d{2}(?:\.\d+)?)\s*,[^,]*,(?:[^,]*,){6}(.*)$/i.exec(
        line,
      );
    if (assMatch) {
      flushCurrentCue();
      const assSec = parseTimestampToSeconds(assMatch[1]);
      const assBody = decodeHtmlEntities(
        stripCaptionMarkup(
          assMatch[2].replace(/\\N/gi, " ").replace(/\{[^}]*\}/g, " "),
          " ",
        ).trim(),
      )
        .replace(/\s+/g, " ")
        .trim();
      if (assBody) {
        textLines.push(assBody);
        if (assSec !== null) {
          cues.push({ startSec: assSec, text: assBody });
        }
      }
      currentCueStartSec = null;
      continue;
    }

    if (line.includes("-->") || line.includes("--!>")) continue;

    const cleanLine = decodeHtmlEntities(
      stripCaptionMarkup(line.replace(/\{[^}]*\}/g, " "), " ").trim(),
    )
      .replace(/\s+/g, " ")
      .trim();

    if (cleanLine) {
      textLines.push(cleanLine);
      if (currentCueStartSec !== null) {
        currentCueParts.push(cleanLine);
      }
    }
  }
  flushCurrentCue();

  return {
    text: textLines.join(" ").replace(/\s+/g, " ").trim(),
    cues,
  };
}

export function parsePlainSubtitlePayload(rawText: string): string {
  return parseTimedSubtitlePayload(rawText).text;
}

export function truncateTranscriptText(
  text: string,
  maxChars = 150000,
): string {
  if (!text || !Number.isFinite(maxChars) || text.length <= maxChars) {
    return text || "";
  }

  const slice = text.slice(0, maxChars);
  const searchWindow = Math.min(500, slice.length);
  const searchSlice = slice.slice(-searchWindow);
  const lastSentenceMatch = searchSlice.search(/[.!?]\s+[A-ZА-ЯЁ0-9]/i);
  if (lastSentenceMatch !== -1) {
    const cutoff = slice.length - searchWindow + lastSentenceMatch + 1;
    return slice.slice(0, cutoff).trim();
  }

  const lastSpace = slice.lastIndexOf(" ");
  if (lastSpace > maxChars * 0.7) {
    return `${slice.slice(0, lastSpace).trim()}...`;
  }

  return `${slice.trim()}...`;
}

function extractYouTubeWindowCaptionTracks(): CaptionTrackCandidate[] {
  const results: CaptionTrackCandidate[] = [];
  const win = globalThis as Record<string, any>;
  const unsafeWin =
    typeof unsafeWindow !== "undefined"
      ? (unsafeWindow as unknown as Record<string, any>)
      : null;

  const pushFromPlayerResponse = (pr: any) => {
    const tracks = pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    if (!Array.isArray(tracks)) return;
    for (const track of tracks) {
      if (typeof track?.baseUrl === "string" && track.baseUrl) {
        results.push({
          baseUrl: track.baseUrl,
          languageCode: String(track.languageCode || "unknown"),
          kind: typeof track.kind === "string" ? track.kind : undefined,
          format: "json3",
        });
      }
    }
  };

  for (const candidateWin of [unsafeWin, win]) {
    if (!candidateWin) continue;
    pushFromPlayerResponse(candidateWin.ytInitialPlayerResponse);
    if (results.length > 0) return results;
  }

  if (typeof document !== "undefined") {
    const flexy = document.querySelector("ytd-watch-flexy") as any;
    pushFromPlayerResponse(flexy?.playerData);
    if (results.length > 0) return results;

    const moviePlayer = document.querySelector("#movie_player") as any;
    try {
      pushFromPlayerResponse(moviePlayer?.getPlayerResponse?.());
    } catch {
      // Isolated world may not expose getPlayerResponse directly.
    }
  }

  return results;
}

/**
 * Extracts original video metadata (canonical title, channel/author name, and
 * description) from YouTube's player response or DOM when available.
 */
export function extractPageVideoMetadata(): PageVideoMetadata {
  const win = globalThis as Record<string, any>;
  const unsafeWin =
    typeof unsafeWindow !== "undefined"
      ? (unsafeWindow as unknown as Record<string, any>)
      : null;

  const readVideoDetails = (pr: any): PageVideoMetadata | null => {
    const vd = pr?.videoDetails;
    if (!vd || typeof vd !== "object") return null;
    const originalTitle =
      typeof vd.title === "string" && vd.title.trim()
        ? vd.title.trim()
        : undefined;
    const author =
      typeof vd.author === "string" && vd.author.trim()
        ? vd.author.trim()
        : undefined;
    const description =
      typeof vd.shortDescription === "string" && vd.shortDescription.trim()
        ? vd.shortDescription.trim().slice(0, 6_000)
        : undefined;
    if (!originalTitle && !author && !description) return null;
    return { originalTitle, author, description };
  };

  for (const candidateWin of [unsafeWin, win]) {
    if (!candidateWin) continue;
    const meta = readVideoDetails(candidateWin.ytInitialPlayerResponse);
    if (meta) return meta;
  }

  if (typeof document !== "undefined") {
    const flexy = document.querySelector("ytd-watch-flexy") as any;
    const fromFlexy = readVideoDetails(flexy?.playerData);
    if (fromFlexy) return fromFlexy;

    const moviePlayer = document.querySelector("#movie_player") as any;
    try {
      const fromPlayer = readVideoDetails(moviePlayer?.getPlayerResponse?.());
      if (fromPlayer) return fromPlayer;
    } catch {
      // Isolated world may block direct player method access.
    }

    const domTitle = document
      .querySelector(
        "ytd-watch-metadata h1 yt-formatted-string, h1.ytd-video-primary-info-renderer",
      )
      ?.textContent?.trim();
    const domAuthor = document
      .querySelector("#upload-info #channel-name a, ytd-channel-name a")
      ?.textContent?.trim();
    const metaDesc = document
      .querySelector<HTMLMetaElement>('meta[name="description"]')
      ?.content?.trim();

    const bridgedDriveTitle = String(
      (globalThis as Record<string, unknown>)
        .__VOT_GOOGLE_DRIVE_TOP_FRAME_TITLE__ ?? "",
    )
      .replace(/\s*[-–—]\s*Google\s+(?:Drive|Диск)\s*$/iu, "")
      .trim();

    const cloudHeadingTitle = document
      .querySelector(
        '[data-qa="viewer-title"], [class*="ViewerHeader"] [title], [class*="FileViewerHeader"] h1, .b-viewer__header-title, .viewer-head__title',
      )
      ?.textContent?.trim();

    return {
      originalTitle:
        bridgedDriveTitle ||
        domTitle ||
        cloudHeadingTitle ||
        (document.title
          ? document.title
              .replace(/\s*[-–—]\s*YouTube$/iu, "")
              .replace(/\s*[-–—|•·]\s*Google\s+(?:Drive|Диск)$/iu, "")
              .replace(
                /\s*[-–—|•·]\s*(?:Яндекс[\s.\u00A0]*Диск|Yandex[\s.\u00A0]*Disk|Яндекс\s*360)$/iu,
                "",
              )
              .replace(
                /\s*[-–—|•·]\s*(?:Облако\s*Mail\.?(?:ru)?|Cloud\s*Mail\.?(?:ru)?)$/iu,
                "",
              )
              .trim()
          : undefined),
      author: domAuthor || undefined,
      description: metaDesc || undefined,
    };
  }

  return {};
}

function mapVotSubtitlesToCandidates(
  subtitles: CacheSubtitle[] | undefined,
): CaptionTrackCandidate[] {
  if (!Array.isArray(subtitles) || subtitles.length === 0) {
    return [];
  }

  return subtitles
    .filter((sub) => typeof sub?.url === "string" && sub.url.length > 0)
    .map((sub) => ({
      baseUrl: sub.url,
      languageCode: String(sub.language || "unknown"),
      kind: sub.isAutoGenerated ? "asr" : undefined,
      format: sub.format,
      translatedFromLanguage: sub.translatedFromLanguage,
    }));
}

function truncateTimedCues(
  cues: TimedTranscriptCue[],
  maxChars: number,
): TimedTranscriptCue[] {
  if (cues.length === 0) return [];
  if (!Number.isFinite(maxChars)) return [...cues];
  const kept: TimedTranscriptCue[] = [];
  let total = 0;
  for (const cue of cues) {
    if (total + cue.text.length > maxChars && kept.length > 0) {
      break;
    }
    kept.push(cue);
    total += cue.text.length + 1;
  }
  return kept;
}

function appendYoutubeTimedTextParams(rawUrl: string): string {
  let targetUrl = rawUrl;
  if (!targetUrl.includes("fmt=")) {
    targetUrl += `${targetUrl.includes("?") ? "&" : "?"}fmt=json3`;
  }
  const poToken = YoutubeHelper.getPoToken?.();
  if (!poToken) return targetUrl;

  let normalizedPoToken = poToken;
  for (let i = 0; i < 6; i += 1) {
    try {
      const next = decodeURIComponent(normalizedPoToken);
      if (next === normalizedPoToken) break;
      normalizedPoToken = next;
    } catch {
      break;
    }
  }
  const deviceParamsRaw = YoutubeHelper.getDeviceParams?.();
  const normalizedDeviceParams =
    typeof deviceParamsRaw === "string"
      ? deviceParamsRaw.replace(/^[?&]+/u, "")
      : "";

  try {
    const parsed = new URL(targetUrl);
    if (!parsed.searchParams.has("pot")) {
      parsed.searchParams.set("potc", "1");
      parsed.searchParams.set("pot", normalizedPoToken);
    }
    if (normalizedDeviceParams) {
      const dp = new URLSearchParams(normalizedDeviceParams);
      for (const [k, v] of dp.entries()) {
        if (!parsed.searchParams.has(k)) parsed.searchParams.set(k, v);
      }
    }
    return parsed.toString();
  } catch {
    return targetUrl;
  }
}

async function fetchSingleTrackUrl(
  targetUrl: string,
  signal?: AbortSignal,
  maxChars = Infinity,
): Promise<{ text: string; cues: TimedTranscriptCue[] } | null> {
  const tryFetch = async (forceGmXhr: boolean) => {
    try {
      const res = await GM_fetch(targetUrl, {
        signal,
        timeout: 12000,
        forceGmXhr,
      });
      if (!res.ok) return null;
      const raw = await res.text();
      if (!raw.trim() || /^\s*(?:<!doctype\s+html|<html\b)/i.test(raw)) {
        return null;
      }
      const parsed = parseTimedSubtitlePayload(raw);
      if (!parsed.text) return null;
      return {
        text: truncateTranscriptText(parsed.text, maxChars),
        cues: truncateTimedCues(parsed.cues, maxChars),
      };
    } catch {
      return null;
    }
  };

  const primary = await tryFetch(false);
  if (primary || signal?.aborted || !isSupportGMXhr) return primary;
  return tryFetch(true);
}

async function fetchTrackPayload(
  track: CaptionTrackCandidate,
  signal?: AbortSignal,
  maxChars = Infinity,
): Promise<{ text: string; cues: TimedTranscriptCue[] } | null> {
  if (!track.baseUrl) return null;

  let targetUrl = track.baseUrl;
  const isYoutubeTimedText =
    /\/(?:api\/)?timedtext(?:[/?#]|$)/i.test(targetUrl) ||
    track.format === "json3";
  if (isYoutubeTimedText) {
    targetUrl = appendYoutubeTimedTextParams(targetUrl);
  }

  const primary = await fetchSingleTrackUrl(targetUrl, signal, maxChars);
  if (primary) return primary;
  if (signal?.aborted) return null;

  // If a proxied Yandex S3 subtitle URL failed or returned empty 204, retry direct S3 once.
  const directS3Url = unproxifyYandexSubtitlesUrl(targetUrl);
  if (directS3Url && directS3Url !== targetUrl) {
    return fetchSingleTrackUrl(directS3Url, signal, maxChars);
  }
  return null;
}

export type LoadedSubtitleCueInput = {
  text?: string;
  startMs?: number;
  startTime?: number;
  tokens?: Array<{ text?: string }>;
};

export function buildTranscriptFromLoadedCues(
  loadedSubtitleCues?: LoadedSubtitleCueInput[],
  loadedSubtitleLanguage?: string,
  maxChars = Infinity,
): TranscriptResult | null {
  if (!Array.isArray(loadedSubtitleCues) || loadedSubtitleCues.length === 0) {
    return null;
  }
  const cues: TimedTranscriptCue[] = [];
  const parts: string[] = [];
  let lastSec = 0;
  let hasAnyTimestamp = false;

  for (const cue of loadedSubtitleCues) {
    const direct = String(cue?.text ?? "")
      .replace(/\s+/g, " ")
      .trim();
    const fromTokens =
      !direct && Array.isArray(cue?.tokens)
        ? cue.tokens
            .map((tok) => String(tok?.text ?? ""))
            .join("")
            .replace(/\s+/g, " ")
            .trim()
        : "";
    const clean = direct || fromTokens;
    if (!clean) continue;
    parts.push(clean);
    const startSec =
      typeof cue?.startMs === "number" && Number.isFinite(cue.startMs)
        ? Math.max(0, cue.startMs / 1000)
        : typeof cue?.startTime === "number" && Number.isFinite(cue.startTime)
          ? Math.max(0, cue.startTime)
          : null;
    if (startSec !== null) {
      lastSec = startSec;
      hasAnyTimestamp = true;
    }
    cues.push({ startSec: lastSec, text: clean });
  }

  const joined = parts.join(" ").trim();
  if (!joined) return null;
  return {
    text: truncateTranscriptText(joined, maxChars),
    language: loadedSubtitleLanguage || "vot",
    isAsr: true,
    cues: hasAnyTimestamp ? truncateTimedCues(cues, maxChars) : undefined,
  };
}

/**
 * Extracts active/in-memory HTML5 `<video>.textTracks` cues (e.g. Video.js on
 * cloud.mail.ru, HLS.js, Shaka, Plyr, JWPlayer, or native WebVTT tracks).
 */
export function extractHtmlVideoTextTracksTranscript(
  videoElement?: HTMLVideoElement | null,
  preferredLanguage?: string,
  maxChars = Infinity,
): TranscriptResult | null {
  const candidates: HTMLVideoElement[] = [];
  if (videoElement) {
    candidates.push(videoElement);
  }
  if (!videoElement && typeof document !== "undefined") {
    for (const el of Array.from(document.querySelectorAll("video"))) {
      if (!candidates.includes(el)) candidates.push(el);
    }
  }
  if (candidates.length === 0) return null;

  const prefKey = preferredLanguage
    ? transcriptLanguageKey(preferredLanguage)
    : "";

  type ParsedTrack = {
    score: number;
    result: TranscriptResult;
  };
  const parsedTracks: ParsedTrack[] = [];

  for (const video of candidates) {
    const textTracks = video?.textTracks;
    if (!textTracks || typeof textTracks.length !== "number") continue;

    for (let i = 0; i < textTracks.length; i += 1) {
      const track = textTracks[i];
      if (!track) continue;
      const kind = String(track.kind || "")
        .trim()
        .toLowerCase();
      if (kind !== "subtitles" && kind !== "captions") continue;

      const cueList = track.cues;
      if (
        !cueList ||
        typeof cueList.length !== "number" ||
        cueList.length === 0
      )
        continue;

      const rawCues: LoadedSubtitleCueInput[] = [];
      for (let c = 0; c < cueList.length; c += 1) {
        const cue = cueList[c] as unknown as {
          text?: unknown;
          startTime?: unknown;
        };
        const rawCueText =
          typeof cue?.text === "string"
            ? decodeHtmlEntities(
                stripCaptionMarkup(cue.text.replace(/\{[^}]*\}/g, " "), " "),
              )
            : "";
        if (!rawCueText.trim()) continue;
        rawCues.push({
          text: rawCueText,
          startTime:
            typeof cue?.startTime === "number" ? cue.startTime : undefined,
        });
      }

      const lang =
        String(track.language || "").trim() ||
        String(track.label || "").trim() ||
        "und";
      const built = buildTranscriptFromLoadedCues(rawCues, lang, maxChars);
      if (!built) continue;

      const langKey = transcriptLanguageKey(lang);
      const score =
        (track.mode === "showing" ? 8 : 0) +
        (prefKey && langKey === prefKey ? 6 : 0) +
        (langKey === "en" || langKey === "ru" ? 3 : 0) +
        (kind === "subtitles" ? 2 : 1);

      parsedTracks.push({
        score,
        result: {
          ...built,
          isAsr: kind === "captions",
        },
      });
    }
  }

  if (parsedTracks.length === 0) return null;
  parsedTracks.sort((a, b) => b.score - a.score);
  return parsedTracks[0].result;
}

export async function getOriginalVideoTranscript({
  votSubtitles,
  loadedSubtitleCues,
  loadedSubtitleLanguage,
  loadedSubtitleIsTranslated = false,
  detectedLanguage,
  signal,
  maxChars = Infinity,
}: {
  votSubtitles?: CacheSubtitle[];
  loadedSubtitleCues?: Array<{
    text?: string;
    startMs?: number;
    startTime?: number;
  }>;
  loadedSubtitleLanguage?: string;
  loadedSubtitleIsTranslated?: boolean;
  detectedLanguage?: string;
  signal?: AbortSignal;
  maxChars?: number;
} = {}): Promise<TranscriptResult | null> {
  const votCandidates = mapVotSubtitlesToCandidates(votSubtitles);
  const ytCandidates = extractYouTubeWindowCaptionTracks();
  const combinedCandidates =
    ytCandidates.length > 0
      ? [...ytCandidates, ...votCandidates]
      : votCandidates;

  const remaining = [...combinedCandidates];
  const attemptedUrls = new Set<string>();
  for (let attempt = 0; remaining.length > 0 && attempt < 6; attempt += 1) {
    if (signal?.aborted) return null;
    const best = selectOriginalCaptionTrack(remaining, detectedLanguage);
    if (!best) break;
    for (let i = remaining.length - 1; i >= 0; i -= 1) {
      if (remaining[i].baseUrl === best.baseUrl) remaining.splice(i, 1);
    }
    if (attemptedUrls.has(best.baseUrl)) continue;
    attemptedUrls.add(best.baseUrl);
    const payload = await fetchTrackPayload(best, signal, maxChars);
    if (payload?.text && payload.text.length > 30) {
      return {
        text: payload.text,
        language: best.languageCode,
        isAsr: best.kind === "asr",
        cues: payload.cues.length > 0 ? payload.cues : undefined,
      };
    }
  }

  if (!loadedSubtitleIsTranslated) {
    return buildTranscriptFromLoadedCues(
      loadedSubtitleCues,
      loadedSubtitleLanguage,
      maxChars,
    );
  }

  return null;
}

export async function getRussianFallbackTranscript({
  votSubtitles,
  loadedSubtitleCues,
  loadedSubtitleLanguage,
  signal,
  maxChars = Infinity,
}: {
  votSubtitles?: CacheSubtitle[];
  loadedSubtitleCues?: Array<{
    text?: string;
    startMs?: number;
    startTime?: number;
  }>;
  loadedSubtitleLanguage?: string;
  signal?: AbortSignal;
  maxChars?: number;
} = {}): Promise<TranscriptResult | null> {
  const votCandidates = mapVotSubtitlesToCandidates(votSubtitles);
  const ytCandidates = extractYouTubeWindowCaptionTracks();
  const combinedCandidates =
    ytCandidates.length > 0
      ? [...ytCandidates, ...votCandidates]
      : votCandidates;

  const remaining = [...combinedCandidates];
  const attemptedUrls = new Set<string>();
  for (let attempt = 0; remaining.length > 0 && attempt < 6; attempt += 1) {
    if (signal?.aborted) return null;
    const best = selectRussianCaptionTrack(remaining);
    if (!best) break;
    for (let i = remaining.length - 1; i >= 0; i -= 1) {
      if (remaining[i].baseUrl === best.baseUrl) remaining.splice(i, 1);
    }
    if (attemptedUrls.has(best.baseUrl)) continue;
    attemptedUrls.add(best.baseUrl);
    const payload = await fetchTrackPayload(best, signal, maxChars);
    if (payload?.text && payload.text.length > 30) {
      return {
        text: payload.text,
        language: "ru",
        isAsr: best.kind === "asr",
        cues: payload.cues.length > 0 ? payload.cues : undefined,
      };
    }
  }

  if (transcriptLanguageKey(loadedSubtitleLanguage) === "ru") {
    const loaded = buildTranscriptFromLoadedCues(
      loadedSubtitleCues,
      "ru",
      maxChars,
    );
    if (loaded) return loaded;
  }

  return null;
}

export async function getVideoTranscript({
  votSubtitles,
  loadedSubtitleCues,
  loadedSubtitleLanguage,
  preferredLanguage,
  preferRussianFallback = false,
  signal,
  maxChars = Infinity,
}: {
  votSubtitles?: CacheSubtitle[];
  loadedSubtitleCues?: Array<{
    text?: string;
    startMs?: number;
    startTime?: number;
  }>;
  loadedSubtitleLanguage?: string;
  preferredLanguage?: string;
  preferRussianFallback?: boolean;
  signal?: AbortSignal;
  maxChars?: number;
} = {}): Promise<TranscriptResult | null> {
  // 1. Try VOT's resolved subtitle descriptors (works in Safari isolated world too)
  const votCandidates = mapVotSubtitlesToCandidates(votSubtitles);
  const ytCandidates = extractYouTubeWindowCaptionTracks();
  const combinedCandidates =
    ytCandidates.length > 0
      ? [...ytCandidates, ...votCandidates]
      : votCandidates;

  const remaining = [...combinedCandidates];
  const attemptedUrls = new Set<string>();
  for (let attempt = 0; remaining.length > 0 && attempt < 6; attempt += 1) {
    if (signal?.aborted) return null;
    const best = preferRussianFallback
      ? selectContextCaptionTrack(remaining, preferredLanguage)
      : selectBestCaptionTrack(remaining, preferredLanguage);
    if (!best) break;
    for (let i = remaining.length - 1; i >= 0; i -= 1) {
      if (remaining[i].baseUrl === best.baseUrl) remaining.splice(i, 1);
    }
    if (attemptedUrls.has(best.baseUrl)) continue;
    attemptedUrls.add(best.baseUrl);
    const payload = await fetchTrackPayload(best, signal, maxChars);
    if (payload?.text && payload.text.length > 30) {
      return {
        text: payload.text,
        language: best.languageCode,
        isAsr: best.kind === "asr",
        cues: payload.cues.length > 0 ? payload.cues : undefined,
      };
    }
  }

  // 2. Fallback to already-loaded VOT active subtitle cues in memory
  return buildTranscriptFromLoadedCues(
    loadedSubtitleCues,
    loadedSubtitleLanguage,
    maxChars,
  );
}

/**
 * Reads loaded VOT and native captions before downloading an available track.
 */
export async function getAnyAvailableVideoTranscript({
  votSubtitles,
  loadedSubtitleCues,
  loadedSubtitleLanguage,
  preferredLanguage,
  detectedLanguage,
  preferOriginal = false,
  videoElement,
  signal,
  maxChars = Infinity,
}: {
  votSubtitles?: CacheSubtitle[];
  loadedSubtitleCues?: LoadedSubtitleCueInput[];
  loadedSubtitleLanguage?: string;
  preferredLanguage?: string;
  detectedLanguage?: string;
  preferOriginal?: boolean;
  videoElement?: HTMLVideoElement | null;
  signal?: AbortSignal;
  maxChars?: number;
} = {}): Promise<TranscriptResult | null> {
  if (signal?.aborted) return null;
  // Use captions already in memory before trying remote tracks.
  const fromLoaded = buildTranscriptFromLoadedCues(
    loadedSubtitleCues,
    loadedSubtitleLanguage || preferredLanguage || detectedLanguage || "vot",
    maxChars,
  );
  if (fromLoaded) {
    return fromLoaded;
  }
  const nativeTranscript = extractHtmlVideoTextTracksTranscript(
    videoElement,
    preferredLanguage || detectedLanguage,
    maxChars,
  );
  if (nativeTranscript) return nativeTranscript;

  // 2. Any downloadable subtitle track across VOT / site / YouTube descriptors
  const votCandidates = mapVotSubtitlesToCandidates(votSubtitles);
  const ytCandidates = extractYouTubeWindowCaptionTracks();
  const combinedCandidates =
    ytCandidates.length > 0
      ? [...ytCandidates, ...votCandidates]
      : votCandidates;

  const remaining = [...combinedCandidates];
  const attemptedUrls = new Set<string>();
  const prefLang =
    preferredLanguage ||
    (detectedLanguage && detectedLanguage !== "auto"
      ? detectedLanguage
      : undefined);

  for (let attempt = 0; remaining.length > 0 && attempt < 8; attempt += 1) {
    if (signal?.aborted) return null;
    const best =
      (preferOriginal
        ? (selectOriginalCaptionTrack(remaining, detectedLanguage) ??
          selectRussianCaptionTrack(remaining))
        : null) ??
      selectContextCaptionTrack(remaining, prefLang) ??
      selectBestCaptionTrack(remaining, prefLang) ??
      remaining[0];
    if (!best) break;
    for (let i = remaining.length - 1; i >= 0; i -= 1) {
      if (remaining[i].baseUrl === best.baseUrl) remaining.splice(i, 1);
    }
    if (attemptedUrls.has(best.baseUrl)) continue;
    attemptedUrls.add(best.baseUrl);
    const payload = await fetchTrackPayload(best, signal, maxChars);
    if (payload?.text) {
      return {
        text: payload.text,
        language:
          best.languageCode && best.languageCode !== "unknown"
            ? best.languageCode
            : prefLang || "vot",
        isAsr: best.kind === "asr",
        cues: payload.cues.length > 0 ? payload.cues : undefined,
      };
    }
  }

  return null;
}
