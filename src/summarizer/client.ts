/** Builds a canonical Russian summary from a YouTube video or its captions. */
import type { CacheSubtitle } from "../types/core/cacheManager";
import { makeAbortError } from "../utils/errors";
import { GM_fetch } from "../utils/gm";
import {
  AI_CONFIG,
  checkAbort,
  generateWithProviders,
  withDeadline,
} from "./aiPipeline";
import { withAliceSession } from "./aliceClient";
import { BRIEF_SUMMARY_VERSION, briefLengthLimit } from "./briefSummary";
import {
  buildVersionedLocalizedCacheKey,
  SUMMARY_RAW_SOURCE_VERSION,
  SUMMARY_TRANSLATION_CACHE_VERSION,
  type SummaryCache,
  type SummaryResult,
  sharedSummaryCache,
} from "./cache";
import type { SummaryEntityContext } from "./entityGlossary";
import { mapReduceVideo } from "./geminiMapReduce";
import {
  buildGeminiYouTubePrompt,
  extractYouTubeUrlVideoId,
  extractYouTubeVideoId,
  parseGeminiYouTubeSummary,
  youtubeWatchUrl,
} from "./geminiYouTube";
import {
  ensureSummaryLocaleStrings,
  normalizeTargetSummaryLang,
  translateSummaryResult,
} from "./i18n";
import { findUnverifiedOverviewAmounts } from "./overviewAmounts";
import {
  buildTranscriptFromLoadedCues,
  extractHtmlVideoTextTracksTranscript,
  extractPageVideoMetadata,
  getAnyAvailableVideoTranscript,
  type LoadedSubtitleCueInput,
  type TranscriptResult,
} from "./transcript";

export { extractYouTubeVideoId } from "./geminiYouTube";

export type SummaryProgress = {
  status: "starting" | "progress";
  approximateWaitingTime?: number;
};

type SharedSourceTask = {
  promise: Promise<SummaryResult>;
  controller: AbortController;
  listeners: Set<(progress: SummaryProgress) => void>;
};

class SummarySubtitlesUnavailable extends Error {}

const utf8Encoder = new TextEncoder();
const utf8ByteLength = (text: string) => utf8Encoder.encode(text).length;

const GEMINI_WEB_URL = "https://gemini.google.com/app";
const GEMINI_WEB_RPC_URL =
  "https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate";
const GEMINI_TOKEN_CACHE_TTL_MS = 10 * 60 * 1000;

let cachedGeminiTokens: { at: string; bl: string; expiresAt: number } | null =
  null;
let geminiTokensInFlight: Promise<{ at: string; bl: string }> | null = null;

async function fetchGeminiWebTokens(
  signal?: AbortSignal,
  forceRefresh = false,
): Promise<{
  at: string;
  bl: string;
}> {
  if (
    !forceRefresh &&
    cachedGeminiTokens &&
    cachedGeminiTokens.expiresAt > Date.now()
  ) {
    return { at: cachedGeminiTokens.at, bl: cachedGeminiTokens.bl };
  }

  if (!forceRefresh && geminiTokensInFlight) {
    return geminiTokensInFlight;
  }

  const fetchPromise = (async () => {
    const res = await GM_fetch(GEMINI_WEB_URL, {
      method: "GET",
      headers: {
        Accept: "text/html,application/xhtml+xml",
      },
      forceGmXhr: true,
      timeout: AI_CONFIG.gemini.tokenTimeoutMs,
      signal,
    });

    if (!res.ok) {
      throw new Error(`Gemini Web GET HTTP ${res.status}`);
    }

    const html = await res.text();
    const at = /"SNlM0e":"([^"]+)"/.exec(html)?.[1] ?? "";
    const bl =
      /"cfb2h":"([^"]+)"/.exec(html)?.[1] ??
      "boq_assistant-bard-web-server_20261201.00_p0";

    cachedGeminiTokens = {
      at,
      bl,
      expiresAt: Date.now() + GEMINI_TOKEN_CACHE_TTL_MS,
    };
    return { at, bl };
  })();

  geminiTokensInFlight = fetchPromise;
  try {
    return await fetchPromise;
  } finally {
    if (geminiTokensInFlight === fetchPromise) {
      geminiTokensInFlight = null;
    }
  }
}

export function parseGeminiStreamResponse(rawText: string): string {
  const lines = rawText.split(/\r?\n/);
  let lastAnswer = "";
  let rpcErrorMessage = "";

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('[["wrb.fr"')) continue;

    try {
      const outer = JSON.parse(trimmed) as unknown[][];
      const innerStr = outer?.[0]?.[2];
      if (typeof innerStr === "string") {
        const inner = JSON.parse(innerStr) as unknown[];
        const candidates = inner?.[4] as Array<unknown[]> | undefined;
        const text = candidates?.[0]?.[1]?.[0];
        if (typeof text === "string" && text.trim()) {
          lastAnswer = text.trim();
        }
        continue;
      }
      const errSlot = outer?.[0]?.[5];
      if (Array.isArray(errSlot) && !rpcErrorMessage) {
        const rawErr = JSON.stringify(errSlot);
        if (/BardErrorInfo|permission|quota|1007/iu.test(rawErr)) {
          rpcErrorMessage = "Gemini RPC HTTP 403 (permission or quota denied)";
        }
      }
    } catch {
      // Ignore incomplete chunks.
    }
  }

  const cleaned = lastAnswer
    .replace(/https?:\/\/googleusercontent\.com\/\S+/giu, "")
    .replace(/\r\n?/gu, "\n")
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();

  if (!cleaned && rpcErrorMessage) {
    throw new Error(rpcErrorMessage);
  }
  return cleaned;
}

export async function requestGeminiPrompt(
  prompt: string,
  {
    lang = "ru",
    signal,
  }: {
    lang?: string;
    signal?: AbortSignal;
  } = {},
): Promise<string> {
  const promptBytes = utf8ByteLength(prompt);
  if (promptBytes > AI_CONFIG.gemini.inputBytes) {
    throw new Error(
      `Gemini prompt exceeds ${AI_CONFIG.gemini.inputBytes} bytes (${promptBytes})`,
    );
  }

  const sendPost = async (tokens: { at: string; bl: string }) => {
    const reqPayload = [
      [prompt, 0, null, null, null, null, 0],
      [lang],
      ["", "", "", null, null, null, null, null, null, ""],
    ];

    const body = new URLSearchParams({
      "f.req": JSON.stringify([null, JSON.stringify(reqPayload)]),
      ...(tokens.at ? { at: tokens.at } : {}),
    }).toString();

    const reqId =
      (crypto.getRandomValues(new Uint32Array(1))[0] % 900000) + 100000;
    const url = `${GEMINI_WEB_RPC_URL}?bl=${encodeURIComponent(tokens.bl)}&_reqid=${reqId}&rt=c`;

    return GM_fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        Origin: "https://gemini.google.com",
        Referer: "https://gemini.google.com/",
      },
      body,
      forceGmXhr: true,
      timeout: AI_CONFIG.gemini.requestTimeoutMs,
      signal,
    });
  };

  let tokens = await fetchGeminiWebTokens(signal, false);
  let res = await sendPost(tokens);
  if (
    !res.ok &&
    (res.status === 400 || res.status === 401 || res.status === 403)
  ) {
    cachedGeminiTokens = null;
    tokens = await fetchGeminiWebTokens(signal, true);
    res = await sendPost(tokens);
  }

  if (!res.ok) {
    throw new Error(`Gemini Web POST HTTP ${res.status}`);
  }

  const raw = await res.text();
  return parseGeminiStreamResponse(raw);
}

export type SummaryVideoTarget = {
  videoKey: string;
  videoUrl: string;
  targetLanguage?: string;
  detectedLanguage?: string;
  fallbackTitle?: string;
  localizedTitle?: string;
  author?: string;
  description?: string;
  translationHelpTerms?: string[];
  votSubtitles?: CacheSubtitle[];
  loadedSubtitleLanguage?: string;
  loadedSubtitleCues?: LoadedSubtitleCueInput[];
  videoElement?: HTMLVideoElement | null;
  videoDurationSec?: number;
  isPrivateCloudVideo?: boolean;
  fetchOnDemandSubtitles?: (
    signal?: AbortSignal,
  ) => Promise<CacheSubtitle[] | undefined>;
  fetchOnDemandSubtitleContent?: (
    mode?: "original" | "ru" | "any",
    signal?: AbortSignal,
  ) => Promise<
    | {
        cues: NonNullable<SummaryVideoTarget["loadedSubtitleCues"]>;
        language: string;
        isTranslated?: boolean;
      }
    | undefined
  >;
};

export class VideoSummarizer {
  private readonly sourceInFlight = new Map<string, SharedSourceTask>();
  private readonly sourceContexts = new Map<string, SummaryEntityContext>();
  private readonly translationFailures = new Set<string>();

  constructor(readonly cache: SummaryCache = sharedSummaryCache) {}

  deleteCachedForVideo(videoKey: string): void {
    const baseId = extractYouTubeVideoId(videoKey) || videoKey.trim();
    if (!baseId) return;
    this.sourceInFlight.get(baseId)?.controller.abort();
    this.sourceInFlight.delete(baseId);
    this.sourceContexts.delete(baseId);
    for (const key of this.translationFailures) {
      if (key.startsWith(`${baseId}::lang_`))
        this.translationFailures.delete(key);
    }
    this.cache.deleteVideoSummaries(baseId);
  }

  async summarizeVideo(
    target: SummaryVideoTarget,
    {
      signal,
      onProgress,
      retry = false,
    }: {
      signal?: AbortSignal;
      onProgress?: (progress: SummaryProgress) => void;
      retry?: boolean;
    } = {},
  ): Promise<SummaryResult> {
    checkAbort(signal);
    const targetLang = normalizeTargetSummaryLang(target.targetLanguage);
    const baseId =
      extractYouTubeUrlVideoId(target.videoUrl) ||
      extractYouTubeUrlVideoId(target.videoKey) ||
      target.videoKey.trim();
    if (!baseId) {
      throw new Error(
        (await ensureSummaryLocaleStrings(targetLang)).errorNoVideo,
      );
    }
    const rawKey = `${baseId}::raw`;
    const langKey = buildVersionedLocalizedCacheKey(baseId, targetLang);
    const retryTranslation = retry && this.translationFailures.has(langKey);
    let raw = this.cache.get(rawKey);
    let fromCache = true;
    let generationFailed = false;
    if (
      !raw ||
      this.sourceInFlight.has(baseId) ||
      (retry && !retryTranslation)
    ) {
      try {
        raw = await this.waitForSource(
          target,
          baseId,
          rawKey,
          signal,
          onProgress,
        );
        fromCache = false;
      } catch (sourceErr) {
        checkAbort(signal);
        console.warn(
          "[VOT Summary] Source generation failed",
          sourceErr instanceof Error ? sourceErr.message : String(sourceErr),
        );
        if (!raw) {
          const strings = await ensureSummaryLocaleStrings(targetLang);
          throw new Error(
            sourceErr instanceof SummarySubtitlesUnavailable
              ? strings.errorNoSubtitles
              : strings.errorDefault,
          );
        }
        generationFailed = true;
      }
    }
    checkAbort(signal);

    const cached = retryTranslation ? null : this.cache.get(langKey);
    if (cached)
      return {
        ...cached,
        fromCache: true,
        chapterRequestFailed: generationFailed,
      };

    let localized: SummaryResult;
    try {
      localized = await translateSummaryResult(raw, targetLang, signal, {
        entityContext:
          this.sourceContexts.get(baseId) ?? this.buildEntityContext(target),
        isPrivateCloudVideo: target.isPrivateCloudVideo,
      });
      if (
        !localized.briefSummary ||
        localized.overallTheses.length !== raw.overallTheses.length ||
        localized.keypoints.length !== raw.keypoints.length ||
        localized.keypoints.some(
          (chapter, i) =>
            chapter.theses.length !== raw.keypoints[i].theses.length ||
            chapter.startTime !== raw.keypoints[i].startTime ||
            chapter.timecode !== raw.keypoints[i].timecode,
        )
      ) {
        throw new Error("Translation did not preserve the summary structure");
      }
    } catch {
      checkAbort(signal);
      console.warn("[VOT Summary] Summary localization failed", targetLang);
      if (this.translationFailures.size >= 100) {
        const oldest = this.translationFailures.values().next().value;
        if (oldest !== undefined) this.translationFailures.delete(oldest);
      }
      this.translationFailures.add(langKey);
      return {
        ...raw,
        summaryLanguage: targetLang,
        translationIncomplete: true,
        chapterRequestFailed: generationFailed,
        fromCache,
      };
    }
    checkAbort(signal);
    this.translationFailures.delete(langKey);
    const result = {
      ...localized,
      briefSummaryLanguage: targetLang,
      overviewLanguage: targetLang,
      translationVersion: SUMMARY_TRANSLATION_CACHE_VERSION,
      fromCache,
    };
    // A localization that started before a retry must not replace the new result.
    if (this.cache.get(rawKey) === raw) this.cache.set(langKey, result);
    return { ...result, chapterRequestFailed: generationFailed };
  }

  private async waitForSource(
    target: SummaryVideoTarget,
    baseId: string,
    rawKey: string,
    signal?: AbortSignal,
    onProgress?: (progress: SummaryProgress) => void,
  ): Promise<SummaryResult> {
    let task = this.sourceInFlight.get(baseId);
    if (!task) {
      if (this.sourceInFlight.size >= 2) {
        const oldest = this.sourceInFlight.keys().next().value;
        if (oldest !== undefined) {
          this.sourceInFlight.get(oldest)?.controller.abort();
          this.sourceInFlight.delete(oldest);
        }
      }
      const controller = new AbortController();
      const listeners = new Set<(progress: SummaryProgress) => void>();
      const promise = Promise.resolve()
        .then(() =>
          this.generateSource(target, baseId, controller.signal, (progress) => {
            for (const listener of listeners) {
              try {
                listener(progress);
              } catch {
                console.warn("[VOT Summary] Progress listener failed");
              }
            }
          }),
        )
        .then((result) => {
          checkAbort(controller.signal);
          this.cache.deleteLocalizedSummaries(baseId);
          return this.cache.set(rawKey, result);
        })
        .finally(() => {
          if (this.sourceInFlight.get(baseId)?.controller === controller) {
            this.sourceInFlight.delete(baseId);
          }
        });
      task = { promise, controller, listeners };
      this.sourceInFlight.set(baseId, task);
    }
    const { listeners, promise } = task;
    if (onProgress) listeners.add(onProgress);
    try {
      return await new Promise<SummaryResult>((resolve, reject) => {
        const abort = () => reject(makeAbortError());
        signal?.addEventListener("abort", abort, { once: true });
        void promise
          .then(resolve, reject)
          .finally(() => signal?.removeEventListener("abort", abort));
        if (signal?.aborted) abort();
      });
    } finally {
      if (onProgress) listeners.delete(onProgress);
    }
  }

  private async readTranscript(
    target: SummaryVideoTarget,
    signal: AbortSignal,
  ): Promise<TranscriptResult | null> {
    const readTracks = (tracks?: CacheSubtitle[]) =>
      getAnyAvailableVideoTranscript({
        votSubtitles: tracks,
        preferredLanguage: target.targetLanguage,
        detectedLanguage: target.detectedLanguage,
        preferOriginal:
          Boolean(extractYouTubeUrlVideoId(target.videoUrl)) ||
          normalizeTargetSummaryLang(target.targetLanguage) !== "ru",
        videoElement: target.videoElement,
        signal,
      });

    const available =
      buildTranscriptFromLoadedCues(
        target.loadedSubtitleCues,
        target.loadedSubtitleLanguage,
      ) ??
      extractHtmlVideoTextTracksTranscript(
        target.videoElement,
        target.loadedSubtitleLanguage || target.detectedLanguage || "ru",
      ) ??
      (await readTracks(target.votSubtitles));
    checkAbort(signal);
    if (available) return available;

    const discovered = await target
      .fetchOnDemandSubtitles?.(signal)
      .catch(() => undefined);
    checkAbort(signal);
    if (discovered?.length) {
      const knownUrls = new Set(target.votSubtitles?.map((track) => track.url));
      const newTracks = discovered.filter((track) => !knownUrls.has(track.url));
      if (newTracks.length) {
        const transcript = await readTracks(newTracks);
        checkAbort(signal);
        if (transcript) return transcript;
      }
    }

    // Some tracks are only readable through the player's subtitle processor.
    const loaded = await target
      .fetchOnDemandSubtitleContent?.("any", signal)
      .catch(() => undefined);
    checkAbort(signal);
    return buildTranscriptFromLoadedCues(loaded?.cues, loaded?.language);
  }

  private buildEntityContext(
    target: SummaryVideoTarget,
    transcript?: TranscriptResult,
  ): SummaryEntityContext {
    const meta = extractPageVideoMetadata();
    return {
      originalTitle: meta.originalTitle || target.fallbackTitle,
      localizedTitle: target.localizedTitle,
      author: target.author || meta.author,
      description: target.description || meta.description,
      translationHelpTerms: target.translationHelpTerms,
      transcriptText: transcript?.text.slice(0, 40_000),
      transcriptLanguage: transcript?.language,
    };
  }

  private async tryGeminiYouTube(
    videoId: string,
    duration: number | undefined,
    signal: AbortSignal,
  ) {
    try {
      const response = await withDeadline(
        (requestSignal) =>
          requestGeminiPrompt(
            buildGeminiYouTubePrompt(
              videoId,
              Math.min(1200, briefLengthLimit(duration)),
            ),
            { signal: requestSignal },
          ),
        AI_CONFIG.gemini.requestTimeoutMs,
        signal,
      );
      const summary = parseGeminiYouTubeSummary(response, videoId, duration);
      if (summary) return summary;
      console.info(
        "[VOT Summary] Gemini YouTube response unavailable or incomplete",
      );
    } catch (error) {
      checkAbort(signal);
      const status =
        error instanceof Error
          ? /\bHTTP \d{3}\b/u.exec(error.message)?.[0]
          : undefined;
      console.info(
        "[VOT Summary] Gemini YouTube request failed",
        status ?? "transport",
      );
    }
    return null;
  }

  private async generateFromTranscript(
    transcript: TranscriptResult,
    duration: number | undefined,
    signal: AbortSignal,
    onProgress: (progress: SummaryProgress) => void,
  ) {
    const maxBriefChars = briefLengthLimit(duration);
    const timedCues = transcript.cues ?? [];
    const clipSpan =
      (timedCues.at(-1)?.startSec ?? 0) - (timedCues[0]?.startSec ?? 0);
    const estimatedParts = Math.max(1, Math.ceil(clipSpan / 240));
    return generateWithProviders(
      (provider, requestSignal) => {
        const run = (send: (prompt: string) => Promise<string>) =>
          mapReduceVideo(transcript, {
            provider,
            maxBriefChars,
            videoDurationSec: duration,
            signal: requestSignal,
            send,
            onProgress: (completed, total) => {
              console.info("[VOT Summary] Subtitle parts", {
                provider,
                completed,
                total,
              });
              if (!completed) onProgress({ status: "progress" });
            },
          });
        return provider === "gemini"
          ? run((prompt) =>
              requestGeminiPrompt(prompt, { signal: requestSignal }),
            )
          : withAliceSession(
              (send) => run((prompt) => send(prompt, requestSignal)),
              requestSignal,
            );
      },
      signal,
      (provider) => {
        const policy = AI_CONFIG[provider];
        const gemini = provider === "gemini";
        const textSize = gemini
          ? utf8ByteLength(transcript.text)
          : transcript.text.length;
        const requests = estimatedParts + Math.ceil(textSize / 5500);
        return Math.min(
          policy.maxTimeoutMs,
          policy.timeoutMs +
            (gemini ? Math.ceil(requests / 3) * 60_000 : requests * 90_000),
        );
      },
    );
  }

  private async generateSource(
    target: SummaryVideoTarget,
    baseId: string,
    signal: AbortSignal,
    onProgress: (progress: SummaryProgress) => void,
  ): Promise<SummaryResult> {
    onProgress({ status: "starting" });
    const duration = target.videoDurationSec;
    const youtubeId = extractYouTubeUrlVideoId(target.videoUrl);
    const direct =
      youtubeId && AI_CONFIG.gemini.enabled && !target.isPrivateCloudVideo
        ? await this.tryGeminiYouTube(youtubeId, duration, signal)
        : null;
    checkAbort(signal);
    const transcript = direct
      ? null
      : await this.readTranscript(target, signal);
    checkAbort(signal);
    if (!direct && !transcript)
      throw new SummarySubtitlesUnavailable("No usable subtitle track");

    const generated = direct
      ? { provider: "gemini" as const, result: direct }
      : await this.generateFromTranscript(
          transcript,
          duration,
          signal,
          onProgress,
        );
    checkAbort(signal);
    if (!generated) throw new Error("Every summary provider failed");

    const { provider, result } = generated;
    if (!this.sourceContexts.has(baseId) && this.sourceContexts.size >= 8) {
      const oldest = this.sourceContexts.keys().next().value;
      if (oldest !== undefined) this.sourceContexts.delete(oldest);
    }
    this.sourceContexts.set(
      baseId,
      this.buildEntityContext(target, transcript ?? undefined),
    );
    console.info("[VOT Summary] Summary ready", {
      provider,
      input: direct ? "youtube-url" : "subtitles",
      sourceLanguage: transcript?.language,
      chapters: result.chapters.length,
      overview: result.overview.length,
    });
    return {
      videoId: baseId,
      title: target.fallbackTitle || direct?.title || "",
      sharingUrl: direct ? youtubeWatchUrl(youtubeId) : "",
      keypoints: result.chapters,
      overallTheses: result.overview,
      unverifiedOverviewAmounts: transcript
        ? findUnverifiedOverviewAmounts(result.overview, transcript.text)
        : undefined,
      briefSummary: result.brief,
      briefSummaryProvider: provider,
      briefSummaryVersion: BRIEF_SUMMARY_VERSION,
      briefSummaryLanguage: "ru",
      summaryLanguage: "ru",
      chapterSource: provider,
      overviewSource: provider,
      overviewLanguage: "ru",
      videoDurationSec: duration,
      transcriptLanguage: transcript?.language,
      isTranscriptAsr: transcript?.isAsr,
      rawSourceVersion: SUMMARY_RAW_SOURCE_VERSION,
    };
  }
}

export const sharedVideoSummarizer = new VideoSummarizer();
