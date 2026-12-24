/**
 * Yandex 300.ya.ru / YandexGPT Video & Text Summarizer Client.
 * Uses VOT's GM_fetch and @vot.js session signing so it works in Userscripts,
 * Safari isolated world, and Chrome/Firefox MV3 Extensions without third-party servers.
 * Supports ANY target language (all 60+ languages) by auto-detecting the source
 * language of YandexGPT's summary and translating chapters & key takeaways.
 */

import { YandexSessionProtobuf } from "@vot.js/core";
import { getSecYaHeaders, getSignature, getUUID } from "@vot.js/shared/secure";
import type { ClientSession } from "@vot.js/shared/types/secure";
import type { CacheSubtitle } from "../types/core/cacheManager";
import { isAbortError, makeAbortError } from "../utils/errors";
import { GM_fetch } from "../utils/gm";
import {
  type SummaryCache,
  type SummaryKeypoint,
  type SummaryResult,
  sharedSummaryCache,
} from "./cache";
import {
  detectSummarySourceLanguage,
  ensureSummaryLocaleStrings,
  normalizeTargetSummaryLang,
  translateStringsBatch,
  translateSummaryResult,
} from "./i18n";
import { getVideoTranscript } from "./transcript";

export type SummaryProgress = {
  status: "starting" | "progress";
  statusCode?: number;
  pollInterval?: number;
  approximateWaitingTime?: number;
};

type NeuroGenerationResponse = {
  status_code?: number;
  session_id?: string;
  poll_interval_ms?: number;
  approximate_waiting_time?: number;
  title?: string;
  sharing_url?: string;
  message?: string;
  keypoints?: Array<{
    id?: string | number;
    start_time?: number;
    content?: string;
    title?: string;
    theses?: Array<string | { content?: string }>;
  }>;
  thesis?: Array<string | { content?: string }>;
};

const YANDEX_SESSION_HOST = "api.browser.yandex.ru";
const YANDEX_SUMMARY_BASE_URL = "https://300.ya.ru";
const NEURO_GENERATION_PATH = "/api/neuro/generation";

let fallbackNeuroSession: ClientSession | null = null;

function isSessionValid(session: ClientSession | null | undefined): boolean {
  if (!session?.secretKey || !session.uuid) return false;
  const expiresMs = (session.expires || 0) * 1000;
  return session.timestamp + expiresMs > Date.now() + 30_000;
}

async function createDirectNeuroSession(
  signal?: AbortSignal,
): Promise<ClientSession> {
  if (isSessionValid(fallbackNeuroSession)) {
    return fallbackNeuroSession!;
  }

  const uuid = getUUID();
  const body = YandexSessionProtobuf.encodeSessionRequest(uuid, "neuroapi");
  const signature = await getSignature(body);

  const response = await GM_fetch(
    `https://${YANDEX_SESSION_HOST}/session/create`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-protobuf",
        Accept: "application/x-protobuf",
        "Vtrans-Signature": signature,
      },
      body: new Blob([body.slice()]),
      forceGmXhr: true,
      signal,
    },
  );

  if (!response.ok) {
    throw new Error(
      `Yandex session error (${response.status} ${response.statusText || ""})`.trim(),
    );
  }

  const decoded = YandexSessionProtobuf.decodeSessionResponse(
    await response.arrayBuffer(),
  );
  const session: ClientSession = {
    uuid,
    secretKey: decoded.secretKey,
    expires: decoded.expires,
    timestamp: Date.now(),
  };
  fallbackNeuroSession = session;
  return session;
}

export function extractYouTubeVideoId(urlOrId: string): string | null {
  if (typeof urlOrId !== "string") return null;
  const trimmed = urlOrId.trim();
  if (!trimmed) return null;

  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }

  const match = trimmed.match(
    /(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:embed\/|v\/|shorts\/|live\/|watch\?(?:[^&]*&)*v=))([a-zA-Z0-9_-]{11})(?=$|[?&#/])/i,
  );
  return match ? match[1] : null;
}

export function canonicalYouTubeUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

export function formatTimecode(seconds: number): string {
  const totalSec = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;

  const mm = String(minutes).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  if (hours > 0) {
    const hh = String(hours).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function buildLocalizedSummaryCacheKey(
  baseId: string,
  targetLang: string,
): string {
  return `${baseId}::lang_${normalizeTargetSummaryLang(targetLang)}`;
}

function buildRawSummaryCacheKey(baseId: string): string {
  return `${baseId}::raw`;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(makeAbortError());
      return;
    }

    const onAbort = () => {
      globalThis.clearTimeout(timer);
      reject(makeAbortError());
    };

    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export class YandexVideoSummarizer {
  readonly cache: SummaryCache;
  private readonly baseUrl: string;

  constructor({
    cache = sharedSummaryCache,
    baseUrl = YANDEX_SUMMARY_BASE_URL,
  }: {
    cache?: SummaryCache;
    baseUrl?: string;
  } = {}) {
    this.cache = cache;
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  private async resolveNeuroSession(
    getVotSession?: () => Promise<ClientSession>,
    signal?: AbortSignal,
  ): Promise<ClientSession> {
    if (getVotSession) {
      try {
        const votSession = await getVotSession();
        if (votSession?.secretKey && votSession.uuid) {
          return votSession;
        }
      } catch (err) {
        if (isAbortError(err)) throw makeAbortError();
      }
    }
    return await createDirectNeuroSession(signal);
  }

  private async buildNeuroSummaryHeaders(
    session: ClientSession,
  ): Promise<Record<string, string>> {
    const secHeaders = await (
      getSecYaHeaders as unknown as (
        secType: string,
        s: ClientSession,
        body: Uint8Array | undefined,
        path: string,
      ) => Promise<Record<string, string>>
    )("Ya-Summary", session, undefined, NEURO_GENERATION_PATH);

    return {
      "Content-Type": "application/json",
      "X-Neuro-Page": "yes",
      ...secHeaders,
    };
  }

  deleteCachedForVideo(videoKey: string, targetLang?: string): void {
    const ytId = extractYouTubeVideoId(videoKey);
    const baseId = ytId || videoKey.trim();
    if (!baseId) return;
    if (targetLang) {
      this.cache.delete(buildLocalizedSummaryCacheKey(baseId, targetLang));
    }
    this.cache.delete(buildRawSummaryCacheKey(baseId));
    this.cache.delete(buildLocalizedSummaryCacheKey(baseId, "ru"));
    this.cache.delete(baseId);
  }

  async summarizeVideo(
    target: {
      videoKey: string;
      videoUrl: string;
      targetLanguage?: string;
      fallbackTitle?: string;
      votSubtitles?: CacheSubtitle[];
      loadedSubtitleCues?: Array<{ text?: string }>;
      fetchOnDemandSubtitles?: () => Promise<CacheSubtitle[] | undefined>;
      getNeuroSession?: () => Promise<ClientSession>;
    },
    {
      signal,
      onProgress,
      onChaptersReady,
    }: {
      signal?: AbortSignal;
      onProgress?: (progress: SummaryProgress) => void;
      onChaptersReady?: (intermediate: SummaryResult) => void;
    } = {},
  ): Promise<SummaryResult> {
    if (signal?.aborted) {
      throw makeAbortError();
    }

    const targetLang = normalizeTargetSummaryLang(target.targetLanguage);
    const localeStrings = await ensureSummaryLocaleStrings(targetLang);

    const ytId =
      extractYouTubeVideoId(target.videoKey) ??
      extractYouTubeVideoId(target.videoUrl);
    const baseId = ytId || target.videoKey.trim();
    if (!baseId) {
      throw new Error(localeStrings.errorNoVideo);
    }

    const langCacheKey = buildLocalizedSummaryCacheKey(baseId, targetLang);
    const rawCacheKey = buildRawSummaryCacheKey(baseId);

    // 1. Direct cache hit in the requested target language
    const cachedLocalized = this.cache.get(langCacheKey);
    if (cachedLocalized) {
      const hit = {
        ...cachedLocalized,
        videoId: baseId,
        summaryLanguage: targetLang,
        fromCache: true,
      };
      onChaptersReady?.(hit);
      return hit;
    }

    // 2. If raw YandexGPT summary is already cached (user switched to ANY language!),
    // translate it immediately without re-polling 300.ya.ru!
    const cachedRaw =
      this.cache.get(rawCacheKey) ??
      this.cache.get(buildLocalizedSummaryCacheKey(baseId, "ru")) ??
      this.cache.get(baseId);
    if (cachedRaw) {
      const translatedFromRaw = await translateSummaryResult(
        { ...cachedRaw, videoId: baseId },
        targetLang,
        signal,
      );
      if (signal?.aborted) throw makeAbortError();
      this.cache.set(langCacheKey, translatedFromRaw);
      const hit = { ...translatedFromRaw, fromCache: true };
      onChaptersReady?.(hit);
      return hit;
    }

    const requestVideoUrl = ytId
      ? canonicalYouTubeUrl(ytId)
      : target.videoUrl.trim();

    let rawVideoResult: SummaryResult | null = null;
    let videoEndpointError: unknown;

    if (/^https?:\/\//i.test(requestVideoUrl)) {
      try {
        rawVideoResult = await this.requestVideoKeypoints(
          baseId,
          requestVideoUrl,
          target.fallbackTitle,
          target.getNeuroSession,
          signal,
          onProgress,
        );
      } catch (err) {
        if (isAbortError(err)) throw makeAbortError();
        videoEndpointError = err;
      }
    }

    if (rawVideoResult) {
      // Detect the actual language YandexGPT produced & translate Stage 1 chapters to targetLang
      const stage1Sample = [
        rawVideoResult.title,
        ...rawVideoResult.keypoints
          .slice(0, 4)
          .flatMap((kp) => [kp.title, ...(kp.theses?.slice(0, 2) ?? [])]),
      ]
        .filter(Boolean)
        .join(". ");
      const rawLang = await detectSummarySourceLanguage(stage1Sample);
      if (rawLang) {
        rawVideoResult.summaryLanguage = rawLang;
      }

      const stage1Localized = await translateSummaryResult(
        rawVideoResult,
        targetLang,
        signal,
      );

      if (signal?.aborted) throw makeAbortError();
      onChaptersReady?.({ ...stage1Localized });

      // Stage 2: Executive summary
      let rawOverallTheses: string[] = [];
      try {
        let subtitles = target.votSubtitles;
        if (
          (!subtitles || subtitles.length === 0) &&
          target.fetchOnDemandSubtitles
        ) {
          subtitles = await target
            .fetchOnDemandSubtitles()
            .catch(() => undefined);
        }
        const transcriptData = await getVideoTranscript({
          votSubtitles: subtitles,
          loadedSubtitleCues: target.loadedSubtitleCues,
          preferredLanguage: targetLang,
          signal,
          maxChars: 150000,
        });

        if (transcriptData?.text && transcriptData.text.length > 30) {
          rawVideoResult.transcriptLanguage = transcriptData.language;
          rawVideoResult.isTranscriptAsr = transcriptData.isAsr;
          stage1Localized.transcriptLanguage = transcriptData.language;
          stage1Localized.isTranscriptAsr = transcriptData.isAsr;
          const overall = await this.summarizeText(transcriptData.text, {
            signal,
            getNeuroSession: target.getNeuroSession,
          });
          if (overall.length > 0) {
            rawOverallTheses = overall;
          }
        }
      } catch (err) {
        if (isAbortError(err)) throw makeAbortError();
      }

      if (rawOverallTheses.length === 0) {
        const combinedTheses = rawVideoResult.keypoints
          .map((kp) => {
            const thesesText = kp.theses.join(". ");
            return kp.title ? `${kp.title}: ${thesesText}` : thesesText;
          })
          .filter(Boolean)
          .join("\n");

        if (combinedTheses.length > 20) {
          try {
            const overall = await this.summarizeText(combinedTheses, {
              signal,
              getNeuroSession: target.getNeuroSession,
            });
            if (overall.length > 0) {
              rawOverallTheses = overall;
            }
          } catch (err) {
            if (isAbortError(err)) throw makeAbortError();
          }
        }
      }

      if (rawOverallTheses.length === 0) {
        rawOverallTheses = rawVideoResult.keypoints
          .map((kp) => kp.theses[0] || kp.title)
          .filter(Boolean)
          .slice(0, 8);
      }

      rawVideoResult.overallTheses = rawOverallTheses;
      this.cache.set(rawCacheKey, rawVideoResult);
      if (rawVideoResult.summaryLanguage) {
        this.cache.set(
          buildLocalizedSummaryCacheKey(baseId, rawVideoResult.summaryLanguage),
          rawVideoResult,
        );
      }

      const localizedOverall = await translateStringsBatch(
        rawOverallTheses,
        targetLang,
        {
          signal,
        },
      );
      if (signal?.aborted) throw makeAbortError();

      const finalLocalized: SummaryResult = {
        ...stage1Localized,
        overallTheses: localizedOverall,
        summaryLanguage: targetLang,
      };
      this.cache.set(langCacheKey, finalLocalized);
      return finalLocalized;
    }

    // Fallback when 300.ya.ru video mode does not support this host/video:
    // summarize subtitles directly via YandexGPT text summarization!
    let subtitles = target.votSubtitles;
    if (
      (!subtitles || subtitles.length === 0) &&
      target.fetchOnDemandSubtitles
    ) {
      subtitles = await target.fetchOnDemandSubtitles().catch(() => undefined);
    }
    const transcriptData = await getVideoTranscript({
      votSubtitles: subtitles,
      loadedSubtitleCues: target.loadedSubtitleCues,
      preferredLanguage: targetLang,
      signal,
      maxChars: 150000,
    });

    if (transcriptData?.text && transcriptData.text.length > 30) {
      const rawOverall = await this.summarizeText(transcriptData.text, {
        signal,
        onProgress,
        getNeuroSession: target.getNeuroSession,
      });
      if (rawOverall.length > 0) {
        const rawTextLang = await detectSummarySourceLanguage(
          rawOverall.slice(0, 5).join(". "),
        );
        const rawTextOnlyResult: SummaryResult = {
          videoId: baseId,
          title: target.fallbackTitle || document.title || "",
          sharingUrl: "",
          keypoints: [],
          overallTheses: rawOverall,
          summaryLanguage: rawTextLang || undefined,
          transcriptLanguage: transcriptData.language,
          isTranscriptAsr: transcriptData.isAsr,
        };
        this.cache.set(rawCacheKey, rawTextOnlyResult);

        const localizedTextOnly = await translateSummaryResult(
          rawTextOnlyResult,
          targetLang,
          signal,
        );
        if (signal?.aborted) throw makeAbortError();
        this.cache.set(langCacheKey, localizedTextOnly);
        return localizedTextOnly;
      }
    }

    if (videoEndpointError instanceof Error) {
      throw videoEndpointError;
    }
    throw new Error(localeStrings.errorDefault);
  }

  private async requestVideoKeypoints(
    baseId: string,
    videoUrl: string,
    fallbackTitle: string | undefined,
    getVotSession: (() => Promise<ClientSession>) | undefined,
    signal?: AbortSignal,
    onProgress?: (progress: SummaryProgress) => void,
  ): Promise<SummaryResult> {
    const session = await this.resolveNeuroSession(getVotSession, signal);
    const headers = await this.buildNeuroSummaryHeaders(session);

    const initialRes = await GM_fetch(
      `${this.baseUrl}${NEURO_GENERATION_PATH}`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ video_url: videoUrl, type: "video" }),
        forceGmXhr: true,
        signal,
      },
    );

    if (!initialRes.ok) {
      throw new Error(
        `Yandex API HTTP ${initialRes.status} ${initialRes.statusText || ""}`.trim(),
      );
    }

    let data = (await initialRes.json()) as NeuroGenerationResponse;
    const MAX_POLL_ITERATIONS = 60;

    for (let iteration = 0; iteration < MAX_POLL_ITERATIONS; iteration += 1) {
      if (signal?.aborted) {
        throw makeAbortError();
      }

      const statusCode = data.status_code;
      if (statusCode === 0) {
        const keypoints: SummaryKeypoint[] = (data.keypoints || []).map(
          (kp, idx) => ({
            id: kp.id ?? idx,
            startTime: kp.start_time ?? 0,
            timecode: formatTimecode(kp.start_time ?? 0),
            title: kp.content || kp.title || "",
            theses: (kp.theses || [])
              .map((th) =>
                typeof th === "string" ? th : String(th?.content || ""),
              )
              .filter(Boolean),
          }),
        );

        return {
          videoId: baseId,
          title: data.title || fallbackTitle || "",
          sharingUrl: data.sharing_url || "",
          keypoints,
          overallTheses: [],
        };
      }

      if (statusCode === 1 || statusCode === 3 || statusCode === 4) {
        onProgress?.({
          status: "progress",
          statusCode,
          pollInterval: data.poll_interval_ms,
          approximateWaitingTime: data.approximate_waiting_time,
        });

        await abortableSleep(data.poll_interval_ms || 1000, signal);

        const pollRes = await GM_fetch(
          `${this.baseUrl}${NEURO_GENERATION_PATH}`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Neuro-Page": "yes",
            },
            body: JSON.stringify({
              session_id: data.session_id,
              type: "video",
            }),
            forceGmXhr: true,
            signal,
          },
        );

        if (!pollRes.ok) {
          throw new Error(
            `Yandex polling HTTP ${pollRes.status} ${pollRes.statusText || ""}`.trim(),
          );
        }

        data = (await pollRes.json()) as NeuroGenerationResponse;
        continue;
      }

      if (statusCode === 2) {
        throw new Error(
          data.message || "Yandex could not summarize this video",
        );
      }

      throw new Error(
        `Unexpected Yandex API status: ${String(statusCode ?? "unknown")}`,
      );
    }

    throw new Error("Summarization request timed out");
  }

  async summarizeText(
    text: string,
    {
      signal,
      onProgress,
      getNeuroSession,
    }: {
      signal?: AbortSignal;
      onProgress?: (progress: SummaryProgress) => void;
      getNeuroSession?: () => Promise<ClientSession>;
    } = {},
  ): Promise<string[]> {
    if (signal?.aborted) {
      throw makeAbortError();
    }

    const cleanText = text.trim();
    if (!cleanText) return [];

    const session = await this.resolveNeuroSession(getNeuroSession, signal);
    const headers = await this.buildNeuroSummaryHeaders(session);

    const initialRes = await GM_fetch(
      `${this.baseUrl}${NEURO_GENERATION_PATH}`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ text: cleanText, type: "text" }),
        forceGmXhr: true,
        signal,
      },
    );

    if (!initialRes.ok) {
      throw new Error(`Yandex text summarization HTTP ${initialRes.status}`);
    }

    let data = (await initialRes.json()) as NeuroGenerationResponse;
    const MAX_POLL_ITERATIONS = 60;

    for (let iteration = 0; iteration < MAX_POLL_ITERATIONS; iteration += 1) {
      if (signal?.aborted) {
        throw makeAbortError();
      }

      const theses = Array.isArray(data.thesis) ? data.thesis : [];
      if (
        data.status_code === 0 ||
        (data.status_code === 2 && theses.length > 0)
      ) {
        return theses
          .map((t) => (typeof t === "string" ? t : String(t?.content || "")))
          .filter(Boolean);
      }

      if (
        data.status_code === 1 ||
        data.status_code === 3 ||
        data.status_code === 4
      ) {
        onProgress?.({
          status: "progress",
          statusCode: data.status_code,
          pollInterval: data.poll_interval_ms,
          approximateWaitingTime: data.approximate_waiting_time,
        });

        await abortableSleep(data.poll_interval_ms || 1000, signal);

        const pollRes = await GM_fetch(
          `${this.baseUrl}${NEURO_GENERATION_PATH}`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Neuro-Page": "yes",
            },
            body: JSON.stringify({
              session_id: data.session_id,
              type: "text",
            }),
            forceGmXhr: true,
            signal,
          },
        );

        if (!pollRes.ok) {
          throw new Error(`Yandex text polling HTTP ${pollRes.status}`);
        }

        data = (await pollRes.json()) as NeuroGenerationResponse;
        continue;
      }

      if (data.status_code === 2) {
        throw new Error(data.message || "Text could not be summarized");
      }

      throw new Error(
        `Unexpected text summarization status: ${String(data.status_code)}`,
      );
    }

    throw new Error("Text summarization request timed out");
  }
}

export const sharedVideoSummarizer = new YandexVideoSummarizer();
