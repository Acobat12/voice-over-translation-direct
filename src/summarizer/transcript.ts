/**
 * Transcript & Subtitles Extractor for Executive Video Summarization.
 * Combines VOT's cross-world `videoData.subtitles` & `yandexSubtitles` with
 * YouTube's native `timedtext?fmt=json3` tracks.
 */

import type { CacheSubtitle } from "../types/core/cacheManager";
import { GM_fetch } from "../utils/gm";

export type CaptionTrackCandidate = {
  baseUrl: string;
  languageCode: string;
  kind?: string;
  format?: string;
};

export type TranscriptResult = {
  text: string;
  language: string;
  isAsr: boolean;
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
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)));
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

export function parseTimedTextEvents(json3: TimedTextJson3): string {
  if (!json3 || !Array.isArray(json3.events)) {
    return "";
  }

  const textParts: string[] = [];
  for (const event of json3.events) {
    if (!Array.isArray(event.segs) || event.segs.length === 0) continue;
    const segText = event.segs
      .map((s) => s?.utf8 ?? "")
      .join("")
      .replace(/[\r\n]+/g, " ")
      .trim();
    const cleanText = decodeHtmlEntities(segText);
    if (cleanText) {
      textParts.push(cleanText);
    }
  }

  return textParts.join(" ").replace(/\s+/g, " ").trim();
}

export function parsePlainSubtitlePayload(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return "";

  // JSON format (YouTube json3 or VOT subtitle JSON)
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (Array.isArray((parsed as TimedTextJson3).events)) {
        return parseTimedTextEvents(parsed as TimedTextJson3);
      }
      if (Array.isArray(parsed.subtitles)) {
        return parsed.subtitles
          .map((item: any) => String(item?.text ?? "").trim())
          .filter(Boolean)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
      }
      if (Array.isArray(parsed)) {
        return parsed
          .map((item: any) => String(item?.text ?? item?.content ?? "").trim())
          .filter(Boolean)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
      }
    } catch {
      // Fall through to VTT/SRT line stripping.
    }
  }

  // Strip WebVTT / SRT headers, cue indices, timecodes, and HTML/ASS tags.
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) return false;
      if (/^WEBVTT/i.test(line)) return false;
      if (/^(NOTE|STYLE|REGION)\b/i.test(line)) return false;
      if (/^\d+$/.test(line)) return false;
      if (/-->/.test(line)) return false;
      if (
        /^(\[Script Info\]|\[V4\+? Styles\]|\[Events\]|Format:|Style:)/i.test(
          line,
        )
      )
        return false;
      return true;
    })
    .map((line) => {
      // Strip ASS Dialogue prefix if present
      const assMatch = /^Dialogue:\s*(?:[^,]*,){9}(.*)$/i.exec(line);
      const body = assMatch ? assMatch[1].replace(/\\N/gi, " ") : line;
      return decodeHtmlEntities(
        body
          .replace(/\{[^}]*\}/g, " ")
          .replace(/<[^>]+>/g, " ")
          .trim(),
      );
    })
    .filter(Boolean);

  return lines.join(" ").replace(/\s+/g, " ").trim();
}

export function truncateTranscriptText(
  text: string,
  maxChars = 150000,
): string {
  if (!text || text.length <= maxChars) {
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
    }));
}

async function fetchTrackText(
  track: CaptionTrackCandidate,
  signal?: AbortSignal,
  maxChars = 150000,
): Promise<string | null> {
  if (!track.baseUrl) return null;

  let targetUrl = track.baseUrl;
  const isYoutubeTimedText =
    targetUrl.includes("youtube.com/api/timedtext") || track.format === "json3";
  if (isYoutubeTimedText && !targetUrl.includes("fmt=")) {
    targetUrl += `${targetUrl.includes("?") ? "&" : "?"}fmt=json3`;
  }

  try {
    const res = await GM_fetch(targetUrl, {
      signal,
      timeout: 15000,
    });
    if (!res.ok) return null;
    const raw = await res.text();
    const fullText = parsePlainSubtitlePayload(raw);
    if (!fullText) return null;
    return truncateTranscriptText(fullText, maxChars);
  } catch {
    return null;
  }
}

export async function getVideoTranscript({
  votSubtitles,
  loadedSubtitleCues,
  preferredLanguage,
  signal,
  maxChars = 150000,
}: {
  votSubtitles?: CacheSubtitle[];
  loadedSubtitleCues?: Array<{ text?: string }>;
  preferredLanguage?: string;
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

  if (combinedCandidates.length > 0) {
    const best = selectBestCaptionTrack(combinedCandidates, preferredLanguage);
    if (best) {
      const text = await fetchTrackText(best, signal, maxChars);
      if (text && text.length > 30) {
        return {
          text,
          language: best.languageCode,
          isAsr: best.kind === "asr",
        };
      }
    }
  }

  // 2. Fallback to already-loaded VOT active subtitle cues in memory
  if (Array.isArray(loadedSubtitleCues) && loadedSubtitleCues.length > 0) {
    const joined = loadedSubtitleCues
      .map((cue) => String(cue?.text ?? "").trim())
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (joined.length > 30) {
      return {
        text: truncateTranscriptText(joined, maxChars),
        language: "vot",
        isAsr: true,
      };
    }
  }

  return null;
}
