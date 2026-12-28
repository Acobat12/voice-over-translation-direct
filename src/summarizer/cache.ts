/**
 * Two-level Video Summary Cache (in-memory + persistent localStorage with TTL).
 */

export const DEFAULT_SUMMARY_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const DEFAULT_SUMMARY_KEY_PREFIX = "vot_ya_summary_v2_";
export const SUMMARY_TRANSLATION_CACHE_VERSION = 9;
export const SUMMARY_RAW_SOURCE_VERSION = 5;
export const CURRENT_BRIEF_VERSION = 10;

export type SummaryKeypoint = {
  id: string | number;
  startTime: number;
  timecode: string;
  title: string;
  theses: string[];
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
  briefSummaryTranslated?: boolean;
  briefSummaryLanguage?: string;
  videoDurationSec?: number;
  summaryLanguage?: string;
  transcriptLanguage?: string;
  isTranscriptAsr?: boolean;
  translationVersion?: number;
  rawSourceVersion?: number;
  incompleteSummary?: boolean;
  summaryMayBeIncomplete?: boolean;
  fromCache?: boolean;
  diagnostics?: SummaryTranslationDiagnostics;
};

type CachedSummaryRecord<T> = {
  data: T;
  expiresAt: number;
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
    if (
      (id.endsWith("::raw") || id.includes("::lang_")) &&
      (!Array.isArray(summary.keypoints) ||
        !Array.isArray(summary.overallTheses) ||
        summary.briefSummaryVersion !== CURRENT_BRIEF_VERSION ||
        summary.keypoints.some((kp) => !kp || !Array.isArray(kp.theses)))
    )
      return false;
    if (id.endsWith("::raw"))
      return summary.rawSourceVersion === SUMMARY_RAW_SOURCE_VERSION;
    if (id.includes("::lang_"))
      return (
        id.endsWith(`::tr_v${SUMMARY_TRANSLATION_CACHE_VERSION}`) &&
        summary.translationVersion === SUMMARY_TRANSLATION_CACHE_VERSION &&
        summary.rawSourceVersion === SUMMARY_RAW_SOURCE_VERSION
      );
    return true;
  }

  private getStorageKey(id: string): string {
    return `${this.keyPrefix}${id}`;
  }

  private readStorage(storageKey: string): CachedSummaryRecord<T> | null {
    try {
      const raw = globalThis.localStorage?.getItem(storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<CachedSummaryRecord<T>>;
      if (
        parsed &&
        typeof parsed === "object" &&
        typeof parsed.expiresAt === "number" &&
        parsed.data &&
        typeof parsed.data === "object"
      ) {
        return parsed as CachedSummaryRecord<T>;
      }
    } catch {
      // localStorage may be unavailable in sandboxed iframes.
    }
    return null;
  }

  private writeStorage(
    storageKey: string,
    record: CachedSummaryRecord<T>,
  ): void {
    try {
      globalThis.localStorage?.setItem(storageKey, JSON.stringify(record));
    } catch {
      // Ignore quota exceeded / storage restrictions.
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
      this.memory.delete(id);
      this.deleteStorage(this.getStorageKey(id));
      return null;
    }

    const storageKey = this.getStorageKey(id);
    const stored = this.readStorage(storageKey);
    if (stored) {
      if (stored.expiresAt > now && this.isCurrentRecord(id, stored.data)) {
        this.memory.set(id, stored);
        return stored.data;
      }
      this.deleteStorage(storageKey);
    }

    return null;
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
    this.writeStorage(this.getStorageKey(id), record);
    return data;
  }

  updateExisting(videoKey: string, data: T): void {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!this.get(id)) return;
    const record = this.memory.get(id);
    if (!record) return;
    const updated = { ...record, data };
    this.memory.set(id, updated);
    this.writeStorage(this.getStorageKey(id), updated);
  }

  has(videoKey: string): boolean {
    return this.get(videoKey) !== null;
  }

  delete(videoKey: string): void {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!id) return;
    this.memory.delete(id);
    this.deleteStorage(this.getStorageKey(id));
  }

  deleteVideoSummaries(videoKey: string): void {
    const id = normalizeSummaryCacheKey(videoKey);
    const matches = (key: string) =>
      key === id || key === `${id}::raw` || key.startsWith(`${id}::lang_`);
    for (const key of this.memory.keys())
      if (matches(key)) this.memory.delete(key);
    try {
      const storage = globalThis.localStorage;
      const keys: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (
          key?.startsWith(this.keyPrefix) &&
          matches(key.slice(this.keyPrefix.length))
        )
          keys.push(key);
      }
      for (const key of keys) storage.removeItem(key);
    } catch {
      /* Storage may be unavailable. */
    }
  }

  clear(): void {
    this.memory.clear();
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
