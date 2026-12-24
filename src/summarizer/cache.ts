/**
 * Two-level Video Summary Cache (in-memory + persistent localStorage with TTL).
 */

export const DEFAULT_SUMMARY_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const DEFAULT_SUMMARY_KEY_PREFIX = "vot_ya_summary_v1_";

export type SummaryKeypoint = {
  id: string | number;
  startTime: number;
  timecode: string;
  title: string;
  theses: string[];
};

export type SummaryResult = {
  videoId: string;
  title: string;
  sharingUrl: string;
  keypoints: SummaryKeypoint[];
  overallTheses: string[];
  summaryLanguage?: string;
  transcriptLanguage?: string;
  isTranscriptAsr?: boolean;
  fromCache?: boolean;
};

type CachedSummaryRecord = {
  data: SummaryResult;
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

export class SummaryCache {
  private readonly memory = new Map<string, CachedSummaryRecord>();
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

  private getStorageKey(id: string): string {
    return `${this.keyPrefix}${id}`;
  }

  private readStorage(storageKey: string): CachedSummaryRecord | null {
    try {
      const raw = globalThis.localStorage?.getItem(storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<CachedSummaryRecord>;
      if (
        parsed &&
        typeof parsed === "object" &&
        typeof parsed.expiresAt === "number" &&
        parsed.data &&
        typeof parsed.data === "object"
      ) {
        return parsed as CachedSummaryRecord;
      }
    } catch {
      // localStorage may be unavailable in sandboxed iframes.
    }
    return null;
  }

  private writeStorage(storageKey: string, record: CachedSummaryRecord): void {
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

  get(videoKey: string): SummaryResult | null {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!id) return null;
    const now = Date.now();

    const memRecord = this.memory.get(id);
    if (memRecord) {
      if (memRecord.expiresAt > now) {
        return memRecord.data;
      }
      this.memory.delete(id);
      this.deleteStorage(this.getStorageKey(id));
      return null;
    }

    const storageKey = this.getStorageKey(id);
    const stored = this.readStorage(storageKey);
    if (stored) {
      if (stored.expiresAt > now) {
        this.memory.set(id, stored);
        return stored.data;
      }
      this.deleteStorage(storageKey);
    }

    return null;
  }

  set(
    videoKey: string,
    data: SummaryResult,
    ttlMs = this.defaultTtlMs,
  ): SummaryResult {
    const id = normalizeSummaryCacheKey(videoKey);
    if (!id) return data;
    const effectiveTtl = ttlMs > 0 ? ttlMs : this.defaultTtlMs;
    const record: CachedSummaryRecord = {
      data,
      expiresAt: Date.now() + effectiveTtl,
    };
    this.memory.set(id, record);
    this.writeStorage(this.getStorageKey(id), record);
    return data;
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
