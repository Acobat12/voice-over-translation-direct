/**
 * Two-level video summary cache (in-memory and localStorage with TTL).
 * The raw record and each localized record contain the whole summary.
 */

export const DEFAULT_SUMMARY_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const DEFAULT_SUMMARY_KEY_PREFIX = "vot_ya_summary_v2_";
export const SUMMARY_TRANSLATION_CACHE_VERSION = 9;
export const SUMMARY_RAW_SOURCE_VERSION = 14;
export const CURRENT_BRIEF_VERSION = 12;
export const RUSSIAN_SUBTITLES_CACHE_VERSION = 2;

export type SummaryKeypoint = {
  id: string | number;
  startTime: number | null;
  timecode: string;
  title: string;
  theses: string[];
};

export type CachedRussianSubtitles = {
  text: string;
  language: "ru";
  isAsr: boolean;
  sourceLanguage?: string;
  translationSource?: "gemini" | "alice" | "native-ru" | "fallback-ru-track";
  cues?: Array<{ startSec: number; text: string }>;
};

export type SummaryTranslationDiagnostics = {
  translationVersion: number;
  sourceVersion?: number;
  primaryProvider: string;
  strategyUsed: string;
  routeChain: string[];
  madladModel?: string;
  madladInstance?: string;
  madladExperimentalEnabled?: boolean;
  requestCount: number;
  retryCount: number;
  errorCount: number;
  chunkCharSizes: number[];
  queueWaitMs: number;
  translationDurationMs: number;
  fallbackReasons: string[];
  cacheHit: boolean;
  cacheLayer?: "localized-v9" | "raw-source" | "miss";
  providerBreakdown: Record<string, number>;
  transcriptFirst?: {
    sourceLanguage: string;
    inputLanguage: string;
    totalParagraphs: number;
    translatedParagraphs: number;
    translationRequests: number;
    summaryTranslationRequests: number;
    processedBlocks: number;
    totalBlocks: number;
    partialBlocks: number;
    emptyBlocks: number;
  };
  sourceQualityRepairs?: {
    retriedTruncatedBlocks: number;
    removedStubNotices: number;
    deduplicatedTheses: number;
    mergedBrokenChapters: number;
    reorderedChapters: number;
    correctedTimecodes: number;
    transcriptCoverageRatio?: number;
    unifiedEntityVariants?: number;
    resolvedGhostNames?: number;
    groundedGenericRoles?: number;
    repairedRelationships?: number;
    repairedContradictions?: number;
    detectedSponsorTheses?: number;
  };
};

export type SummaryResult = {
  videoId: string;
  title: string;
  sharingUrl: string;
  keypoints: SummaryKeypoint[];
  overallTheses: string[];
  briefSummary?: string;
  briefDiagnostics?: {
    map: number;
    final: number;
    elapsedMs: number;
    reason: string;
  };
  briefSummaryProvider?: "alice" | "gemini";
  briefSummaryVersion?: number;
  /** Prevent automatic repeated provider calls after a failed brief attempt. */
  briefSummaryAttemptedVersion?: number;
  briefSummaryTranslated?: boolean;
  briefSummaryLanguage?: string;
  videoDurationSec?: number;
  summaryLanguage?: string;
  chapterSource?: "yandex-video" | "yandex-text" | "gemini" | "alice";
  overviewSource?:
    | "gemini"
    | "alice"
    | "yandex-overview"
    | "yandex-chapters"
    | "yandex-text-overview"
    | "yandex-text-chapters";
  overviewLanguage?: string;
  overviewNeedsRetry?: boolean;
  unverifiedOverviewAmounts?: number[];
  // Only for localized results; never changes the raw generation state.
  translationIncomplete?: boolean;
  transcriptLanguage?: string;
  isTranscriptAsr?: boolean;
  translationVersion?: number;
  rawSourceVersion?: number;
  incompleteSummary?: boolean;
  yandexTruncation?: "chapters" | "overview" | "both";
  chapterRequestFailed?: boolean;
  summaryMayBeIncomplete?: boolean;
  fromCache?: boolean;
  diagnostics?: SummaryTranslationDiagnostics;
};

type CachedSummaryRecord<V> = {
  data: V;
  expiresAt: number;
};

type StoredRussianSubtitlesPayload = {
  language: "ru";
  isAsr: boolean;
  sourceLanguage?: string;
  translationSource?: CachedRussianSubtitles["translationSource"];
  text?: string;
  compactCues?: Array<[number, string]>;
};

export function normalizeSummaryCacheKey(key: string): string {
  const trimmed = String(key || "").trim();
  if (!trimmed) return "";
  const match = trimmed.match(
    /(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|shorts\/|live\/|watch\?(?:[^&]*&)*v=))([a-zA-Z0-9_-]{11})(?=$|[?&#/])/i,
  );
  return match ? match[1] : trimmed;
}

export function normalizeCacheLangCode(rawLang?: string | null): string {
  const cleaned = String(rawLang || "")
    .trim()
    .toLowerCase();
  if (!cleaned || cleaned === "auto") return "en";
  if (cleaned === "zh-hans" || cleaned === "zh-hant") return cleaned;
  return cleaned.split(/[-_]/)[0] || "en";
}

export function buildVersionedLocalizedCacheKey(
  baseId: string,
  targetLang: string,
): string {
  return `${baseId}::lang_${normalizeCacheLangCode(targetLang)}::tr_v${SUMMARY_TRANSLATION_CACHE_VERSION}`;
}

export class SummaryCache<
  T extends Partial<
    Pick<
      SummaryResult,
      | "summaryLanguage"
      | "translationVersion"
      | "incompleteSummary"
      | "keypoints"
      | "overallTheses"
    >
  > = SummaryResult,
> {
  private readonly memory = new Map<string, CachedSummaryRecord<T>>();
  private readonly subtitlesMemory = new Map<
    string,
    CachedSummaryRecord<CachedRussianSubtitles>
  >();
  private readonly defaultTtlMs: number;
  private readonly keyPrefix: string;

  constructor({
    defaultTtlMs = DEFAULT_SUMMARY_CACHE_TTL_MS,
    keyPrefix = DEFAULT_SUMMARY_KEY_PREFIX,
  }: {
    defaultTtlMs?: number;
    keyPrefix?: string;
  } = {}) {
    this.defaultTtlMs = defaultTtlMs;
    this.keyPrefix = keyPrefix;
  }

  private isCurrentRecord(id: string, data: T): boolean {
    const summary = data as Partial<SummaryResult>;
    if (id.includes("::brief_v")) {
      return (
        summary.briefSummaryVersion === CURRENT_BRIEF_VERSION &&
        typeof summary.briefSummary === "string" &&
        Boolean(summary.briefSummary.trim())
      );
    }
    if (id.includes("::brief_lang_")) {
      return (
        id.endsWith(`::tr_v${SUMMARY_TRANSLATION_CACHE_VERSION}`) &&
        summary.briefSummaryVersion === CURRENT_BRIEF_VERSION &&
        summary.translationVersion === SUMMARY_TRANSLATION_CACHE_VERSION &&
        typeof summary.briefSummary === "string" &&
        Boolean(summary.briefSummary.trim())
      );
    }
    if (id.includes("::chapters_v")) {
      return (
        summary.rawSourceVersion === SUMMARY_RAW_SOURCE_VERSION &&
        Array.isArray(summary.overallTheses) &&
        Array.isArray(summary.keypoints) &&
        summary.keypoints.every((kp) => kp && Array.isArray(kp.theses))
      );
    }
    if (id.includes("::chapters_lang_")) {
      return (
        id.endsWith(`::tr_v${SUMMARY_TRANSLATION_CACHE_VERSION}`) &&
        summary.rawSourceVersion === SUMMARY_RAW_SOURCE_VERSION &&
        summary.translationVersion === SUMMARY_TRANSLATION_CACHE_VERSION &&
        Array.isArray(summary.overallTheses) &&
        Array.isArray(summary.keypoints) &&
        summary.keypoints.every((kp) => kp && Array.isArray(kp.theses))
      );
    }
    if (
      (id.endsWith("::raw") || id.includes("::lang_")) &&
      (!Array.isArray(summary.keypoints) ||
        !Array.isArray(summary.overallTheses) ||
        summary.briefSummaryVersion !== CURRENT_BRIEF_VERSION ||
        summary.keypoints.some((kp) => !kp || !Array.isArray(kp.theses)))
    ) {
      return false;
    }
    if (id.endsWith("::raw")) {
      return summary.rawSourceVersion === SUMMARY_RAW_SOURCE_VERSION;
    }
    if (id.includes("::lang_")) {
      return (
        id.endsWith(`::tr_v${SUMMARY_TRANSLATION_CACHE_VERSION}`) &&
        summary.translationVersion === SUMMARY_TRANSLATION_CACHE_VERSION &&
        summary.rawSourceVersion === SUMMARY_RAW_SOURCE_VERSION
      );
    }
    return true;
  }

  private getStorageKey(id: string): string {
    return `${this.keyPrefix}${id}`;
  }

  private readStorageRecord<V>(
    storageKey: string,
  ): CachedSummaryRecord<V> | null {
    try {
      const raw = globalThis.localStorage?.getItem(storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<CachedSummaryRecord<V>>;
      if (
        parsed &&
        typeof parsed === "object" &&
        typeof parsed.expiresAt === "number" &&
        parsed.data &&
        typeof parsed.data === "object"
      ) {
        return parsed as CachedSummaryRecord<V>;
      }
    } catch {
      // localStorage may be unavailable in sandboxed iframes.
    }
    return null;
  }

  private writeStorageRecord<V>(
    storageKey: string,
    record: CachedSummaryRecord<V>,
    evictOldSubtitlesOnQuota = false,
  ): void {
    const serialized = JSON.stringify(record);
    try {
      globalThis.localStorage?.setItem(storageKey, serialized);
      return;
    } catch {
      if (!evictOldSubtitlesOnQuota) return;
    }
    try {
      const storage = globalThis.localStorage;
      if (!storage) return;
      const subtitleEntries: Array<{ key: string; expiresAt: number }> = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key?.startsWith(this.keyPrefix) && key.includes("::ru_subs_v")) {
          const rec = this.readStorageRecord<unknown>(key);
          subtitleEntries.push({
            key,
            expiresAt: rec?.expiresAt ?? 0,
          });
        }
      }
      subtitleEntries.sort((a, b) => a.expiresAt - b.expiresAt);
      for (const item of subtitleEntries.slice(0, 3)) {
        storage.removeItem(item.key);
      }
      storage.setItem(storageKey, serialized);
    } catch {
      // Keep in-memory cache when storage quota remains full.
    }
  }

  private deleteStorage(storageKey: string): void {
    try {
      globalThis.localStorage?.removeItem(storageKey);
    } catch {
      // Ignore storage restrictions.
    }
  }

  get(videoKey: string): T | null {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!id) return null;
    const now = Date.now();

    const memRecord = this.memory.get(id);
    if (memRecord) {
      if (
        memRecord.expiresAt > now &&
        this.isCurrentRecord(id, memRecord.data)
      ) {
        return memRecord.data;
      }
      this.preserveArtifactsFromStaleRaw(id, memRecord);
      this.memory.delete(id);
      this.deleteStorage(this.getStorageKey(id));
      return null;
    }

    const storageKey = this.getStorageKey(id);
    const stored = this.readStorageRecord<T>(storageKey);
    if (stored) {
      if (stored.expiresAt > now && this.isCurrentRecord(id, stored.data)) {
        this.memory.set(id, stored);
        return stored.data;
      }
      this.preserveArtifactsFromStaleRaw(id, stored);
      this.deleteStorage(storageKey);
    }

    return null;
  }

  private preserveArtifactsFromStaleRaw(
    id: string,
    record: CachedSummaryRecord<T>,
  ): void {
    if (!id.endsWith("::raw")) return;
    const summary = record.data as Partial<SummaryResult>;
    const baseId = id.slice(0, -"::raw".length);
    if (
      summary.briefSummary?.trim() &&
      summary.briefSummaryVersion === CURRENT_BRIEF_VERSION
    ) {
      const briefId = `${baseId}::brief_v${CURRENT_BRIEF_VERSION}`;
      const briefData = {
        ...summary,
        keypoints: [],
        overallTheses: [],
        rawSourceVersion: SUMMARY_RAW_SOURCE_VERSION,
        briefSummaryVersion: CURRENT_BRIEF_VERSION,
      } as unknown as T;
      const briefRecord: CachedSummaryRecord<T> = {
        data: briefData,
        expiresAt: record.expiresAt,
      };
      this.memory.set(briefId, briefRecord);
      this.writeStorageRecord(this.getStorageKey(briefId), briefRecord);
    }
  }

  getRussianSubtitles(videoKey: string): CachedRussianSubtitles | null {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!id) return null;
    const subId = `${id}::ru_subs_v${RUSSIAN_SUBTITLES_CACHE_VERSION}`;
    const now = Date.now();

    const mem = this.subtitlesMemory.get(subId);
    if (mem) {
      if (mem.expiresAt > now && mem.data.text.trim()) {
        return mem.data;
      }
      this.subtitlesMemory.delete(subId);
      this.deleteStorage(this.getStorageKey(subId));
      return null;
    }

    const storageKey = this.getStorageKey(subId);
    const stored =
      this.readStorageRecord<StoredRussianSubtitlesPayload>(storageKey);
    if (stored && stored.expiresAt > now) {
      const cues = Array.isArray(stored.data.compactCues)
        ? stored.data.compactCues
            .filter(
              (entry) =>
                Array.isArray(entry) &&
                typeof entry[0] === "number" &&
                typeof entry[1] === "string" &&
                Boolean(entry[1].trim()),
            )
            .map(([startSec, text]) => ({ startSec, text }))
        : undefined;
      const text =
        (typeof stored.data.text === "string" && stored.data.text.trim()) ||
        (cues?.length ? cues.map((c) => c.text).join("\n") : "");
      if (text) {
        const hydrated: CachedRussianSubtitles = {
          text,
          language: "ru",
          isAsr: Boolean(stored.data.isAsr),
          sourceLanguage: stored.data.sourceLanguage,
          translationSource: stored.data.translationSource,
          cues: cues?.length ? cues : undefined,
        };
        this.subtitlesMemory.set(subId, {
          data: hydrated,
          expiresAt: stored.expiresAt,
        });
        return hydrated;
      }
    }
    if (stored) {
      this.deleteStorage(storageKey);
    }
    return null;
  }

  setRussianSubtitles(
    videoKey: string,
    subtitles: CachedRussianSubtitles,
    ttlMs = this.defaultTtlMs,
  ): CachedRussianSubtitles {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!id || !subtitles.text.trim()) return subtitles;
    const subId = `${id}::ru_subs_v${RUSSIAN_SUBTITLES_CACHE_VERSION}`;
    const effectiveTtl = ttlMs > 0 ? ttlMs : this.defaultTtlMs;
    const expiresAt = Date.now() + effectiveTtl;
    this.subtitlesMemory.set(subId, { data: subtitles, expiresAt });

    const payload: StoredRussianSubtitlesPayload = subtitles.cues?.length
      ? {
          language: "ru",
          isAsr: subtitles.isAsr,
          sourceLanguage: subtitles.sourceLanguage,
          translationSource: subtitles.translationSource,
          compactCues: subtitles.cues.map((c) => [c.startSec, c.text]),
        }
      : {
          language: "ru",
          isAsr: subtitles.isAsr,
          sourceLanguage: subtitles.sourceLanguage,
          translationSource: subtitles.translationSource,
          text: subtitles.text,
        };

    this.writeStorageRecord(
      this.getStorageKey(subId),
      { data: payload, expiresAt },
      true,
    );
    return subtitles;
  }

  getBrief(videoKey: string): T | null {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!id) return null;
    return this.get(`${id}::brief_v${CURRENT_BRIEF_VERSION}`);
  }

  setBrief(videoKey: string, data: T, ttlMs = this.defaultTtlMs): T {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!id) return data;
    const briefData = {
      ...data,
      keypoints: [],
      overallTheses: [],
      rawSourceVersion: SUMMARY_RAW_SOURCE_VERSION,
      briefSummaryVersion: CURRENT_BRIEF_VERSION,
    } as unknown as T;
    return this.set(`${id}::brief_v${CURRENT_BRIEF_VERSION}`, briefData, ttlMs);
  }

  getLocalizedBrief(videoKey: string, targetLang: string): T | null {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!id) return null;
    const lang = normalizeCacheLangCode(targetLang);
    return this.get(
      `${id}::brief_lang_${lang}::tr_v${SUMMARY_TRANSLATION_CACHE_VERSION}`,
    );
  }

  setLocalizedBrief(
    videoKey: string,
    targetLang: string,
    data: T,
    ttlMs = this.defaultTtlMs,
  ): T {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!id) return data;
    const lang = normalizeCacheLangCode(targetLang);
    const briefData = {
      ...data,
      keypoints: [],
      overallTheses: [],
      rawSourceVersion: SUMMARY_RAW_SOURCE_VERSION,
      briefSummaryVersion: CURRENT_BRIEF_VERSION,
      translationVersion: SUMMARY_TRANSLATION_CACHE_VERSION,
    } as unknown as T;
    return this.set(
      `${id}::brief_lang_${lang}::tr_v${SUMMARY_TRANSLATION_CACHE_VERSION}`,
      briefData,
      ttlMs,
    );
  }

  getChapters(videoKey: string): T | null {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!id) return null;
    return this.get(`${id}::chapters_v${SUMMARY_RAW_SOURCE_VERSION}`);
  }

  setChapters(videoKey: string, data: T, ttlMs = this.defaultTtlMs): T {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!id) return data;
    const chaptersData = {
      ...data,
      briefSummary: undefined,
      briefSummaryProvider: undefined,
      rawSourceVersion: SUMMARY_RAW_SOURCE_VERSION,
    } as unknown as T;
    return this.set(
      `${id}::chapters_v${SUMMARY_RAW_SOURCE_VERSION}`,
      chaptersData,
      ttlMs,
    );
  }

  getLocalizedChapters(videoKey: string, targetLang: string): T | null {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!id) return null;
    const lang = normalizeCacheLangCode(targetLang);
    return this.get(
      `${id}::chapters_lang_${lang}::tr_v${SUMMARY_TRANSLATION_CACHE_VERSION}`,
    );
  }

  setLocalizedChapters(
    videoKey: string,
    targetLang: string,
    data: T,
    ttlMs = this.defaultTtlMs,
  ): T {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!id) return data;
    const lang = normalizeCacheLangCode(targetLang);
    const chaptersData = {
      ...data,
      briefSummary: undefined,
      briefSummaryProvider: undefined,
      rawSourceVersion: SUMMARY_RAW_SOURCE_VERSION,
      translationVersion: SUMMARY_TRANSLATION_CACHE_VERSION,
    } as unknown as T;
    return this.set(
      `${id}::chapters_lang_${lang}::tr_v${SUMMARY_TRANSLATION_CACHE_VERSION}`,
      chaptersData,
      ttlMs,
    );
  }

  set(videoKey: string, data: T, ttlMs = this.defaultTtlMs): T {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!id) return data;
    const effectiveTtl = ttlMs > 0 ? ttlMs : this.defaultTtlMs;
    const record: CachedSummaryRecord<T> = {
      data,
      expiresAt: Date.now() + effectiveTtl,
    };
    this.memory.set(id, record);
    this.writeStorageRecord(this.getStorageKey(id), record);
    return data;
  }

  updateExisting(videoKey: string, data: T): void {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!this.get(id)) return;
    const record = this.memory.get(id);
    if (!record) return;
    const updated = { ...record, data };
    this.memory.set(id, updated);
    this.writeStorageRecord(this.getStorageKey(id), updated);
  }

  has(videoKey: string): boolean {
    return this.get(videoKey) !== null;
  }

  delete(videoKey: string): void {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!id) return;
    this.memory.delete(id);
    this.subtitlesMemory.delete(id);
    this.deleteStorage(this.getStorageKey(id));
  }

  deleteLocalizedSummaries(videoKey: string): void {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!id) return;
    const matches = (key: string) =>
      key.startsWith(`${id}::lang_`) ||
      key.startsWith(`${id}::chapters_lang_`) ||
      key.startsWith(`${id}::brief_lang_`);
    for (const key of [...this.memory.keys()]) {
      if (matches(key)) this.memory.delete(key);
    }
    try {
      const storage = globalThis.localStorage;
      if (!storage) return;
      const keys: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (
          key?.startsWith(this.keyPrefix) &&
          matches(key.slice(this.keyPrefix.length))
        ) {
          keys.push(key);
        }
      }
      for (const key of keys) storage.removeItem(key);
    } catch {
      /* Storage may be unavailable. */
    }
  }

  deleteVideoSummaries(videoKey: string): void {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!id) return;
    const matches = (key: string) =>
      key === id ||
      key === `${id}::raw` ||
      key.startsWith(`${id}::lang_`) ||
      key.startsWith(`${id}::brief_v`) ||
      key.startsWith(`${id}::brief_lang_`) ||
      key.startsWith(`${id}::chapters_v`) ||
      key.startsWith(`${id}::chapters_lang_`) ||
      key.startsWith(`${id}::ru_subs_v`);
    for (const key of [...this.memory.keys()]) {
      if (matches(key)) this.memory.delete(key);
    }
    for (const key of [...this.subtitlesMemory.keys()]) {
      if (matches(key)) this.subtitlesMemory.delete(key);
    }
    try {
      const storage = globalThis.localStorage;
      if (!storage) return;
      const keys: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (
          key?.startsWith(this.keyPrefix) &&
          matches(key.slice(this.keyPrefix.length))
        ) {
          keys.push(key);
        }
      }
      for (const key of keys) storage.removeItem(key);
    } catch {
      /* Storage may be unavailable. */
    }
  }

  clear(): void {
    this.memory.clear();
    this.subtitlesMemory.clear();
    try {
      const storage = globalThis.localStorage;
      if (!storage) return;
      const keysToRemove: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key?.startsWith(this.keyPrefix)) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        storage.removeItem(key);
      }
    } catch {
      // Ignore storage errors.
    }
  }
}

export const sharedSummaryCache = new SummaryCache();
