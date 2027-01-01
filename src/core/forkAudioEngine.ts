import { localizationProvider } from "../localization/localizationProvider";
import { GM_fetch } from "../utils/gm";
import { votStorage } from "../utils/storage";

const mobileCache =
  /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

// Safari stutters when time-stretching a progressive network stream at a rate
// other than 1x; a fully downloaded blob plays smoothly, so switch to it early.
const isSafari =
  /^((?!chrome|chromium|android|crios|fxios).)*safari/i.test(
    navigator.userAgent,
  ) || /iP(hone|ad|od)/.test(navigator.userAgent);

// 1-sample silent PCM WAV for unlocking HTMLAudioElement on user gesture in Safari.
const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

export type ForkCachePrefs = {
  enabled: boolean;
  save: boolean;
  download: boolean;
  mb: number;
  days: number;
  evict: boolean;
};

const defaults: ForkCachePrefs = {
  enabled: true,
  save: true,
  download: true,
  mb: mobileCache ? 500 : 2048,
  days: 30,
  evict: true,
};

const prefsKey = "fork-audio-cache-settings-v7";
const AUDIO_DB_OPEN_TIMEOUT_MS = 2500;

let memoryCachePrefs: ForkCachePrefs | null = null;
let globalPrefsHydrationStarted = false;
const cachePrefsSubscribers = new Set<(prefs: ForkCachePrefs) => void>();

function normalizeRawCachePrefs(raw: unknown): ForkCachePrefs {
  const p =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    enabled: p.enabled !== false,
    save: typeof p.save === "boolean" ? p.save : p.enabled !== false,
    download:
      typeof p.download === "boolean" ? p.download : p.enabled !== false,
    mb:
      typeof p.mb === "number" && Number.isFinite(p.mb) && p.mb >= 0
        ? p.mb
        : defaults.mb,
    days:
      typeof p.days === "number" && Number.isFinite(p.days) && p.days >= 0
        ? p.days
        : defaults.days,
    evict: p.evict !== false,
  };
}

function readLocalStorageCachePrefs(): ForkCachePrefs | null {
  try {
    const raw = localStorage.getItem(prefsKey);
    if (!raw) return null;
    return normalizeRawCachePrefs(JSON.parse(raw));
  } catch {
    return null;
  }
}

function writeLocalStorageCachePrefs(prefs: ForkCachePrefs): void {
  try {
    localStorage.setItem(prefsKey, JSON.stringify(prefs));
  } catch {
    // localStorage may be unavailable or restricted in third-party iframes.
  }
}

function ensureGlobalCachePrefsHydrated(): void {
  if (globalPrefsHydrationStarted) return;
  globalPrefsHydrationStarted = true;

  void votStorage
    .getRaw<Partial<ForkCachePrefs> | undefined>(prefsKey, undefined)
    .then((stored) => {
      if (stored && typeof stored === "object") {
        const normalized = normalizeRawCachePrefs(stored);
        memoryCachePrefs = normalized;
        writeLocalStorageCachePrefs(normalized);
        for (const subscriber of cachePrefsSubscribers) {
          subscriber(normalized);
        }
        return;
      }

      // Migrate existing origin-scoped localStorage preferences into global storage.
      const localExisting = readLocalStorageCachePrefs();
      if (localExisting) {
        memoryCachePrefs = localExisting;
        void votStorage.setRaw(prefsKey, localExisting).catch(() => {});
      }
    })
    .catch(() => {
      // Ignore storage hydration errors and fall back to localStorage / defaults.
    });
}

function persistCachePrefs(next: Partial<ForkCachePrefs>): ForkCachePrefs {
  const normalized = normalizeRawCachePrefs({
    ...cachePrefs(),
    ...next,
  });
  memoryCachePrefs = normalized;
  globalPrefsHydrationStarted = true;
  writeLocalStorageCachePrefs(normalized);
  void votStorage.setRaw(prefsKey, normalized).catch(() => {});
  for (const subscriber of cachePrefsSubscribers) {
    subscriber(normalized);
  }
  return normalized;
}

function cachePrefs(): ForkCachePrefs {
  ensureGlobalCachePrefsHydrated();
  if (memoryCachePrefs) {
    return { ...memoryCachePrefs };
  }
  const fromLocal = readLocalStorageCachePrefs();
  if (fromLocal) {
    memoryCachePrefs = fromLocal;
    return { ...fromLocal };
  }
  return { ...defaults };
}

function cacheLimit() {
  const mb = cachePrefs().mb;
  return mb === 0 ? Infinity : mb * 1048576;
}

const chunkSize = (mobileCache ? 256 : 1024) * 1024;
interface AudioRecord {
  key: string;
  size: number;
  count: number;
  used: number;
  type: string;
  storageKey?: string;
}

function audioDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = globalThis.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("cache open timeout"));
    }, AUDIO_DB_OPEN_TIMEOUT_MS);

    let r: IDBOpenDBRequest;
    try {
      r = indexedDB.open("fork-audio-v5", 1);
    } catch (err) {
      clearTimeout(timer);
      reject(err);
      return;
    }

    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains("files")) {
        db.createObjectStore("files", { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains("chunks")) {
        db.createObjectStore("chunks");
      }
    };
    r.onsuccess = () => {
      if (settled) {
        try {
          r.result.close();
        } catch {
          // ignore
        }
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(r.result);
    };
    r.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(r.error);
    };
    r.onblocked = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error("cache blocked"));
    };
  });
}

function dbRead<T>(
  db: IDBDatabase,
  store: string,
  key?: IDBValidKey,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store);
    const r =
      key === undefined
        ? tx.objectStore(store).getAll()
        : tx.objectStore(store).get(key);
    r.onsuccess = () => resolve(r.result as T);
    r.onerror = () => reject(r.error);
  });
}

function dbWrite(
  db: IDBDatabase,
  stores: string[],
  fn: (tx: IDBTransaction) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error);
    fn(tx);
  });
}

async function deleteAudio(db: IDBDatabase, key: string) {
  const record = await dbRead<AudioRecord | undefined>(db, "files", key);
  const storageKey = record?.storageKey || key;
  await dbWrite(db, ["files", "chunks"], (tx) => {
    tx.objectStore("files").delete(key);
    tx.objectStore("chunks").delete(
      IDBKeyRange.bound([storageKey, 0], [storageKey, Number.MAX_SAFE_INTEGER]),
    );
  });
}

const cacheProgress = new Map<string, { size: number; length: number }>();
const activeAudioKeys = new Map<string, number>();
function pinAudio(key: string) {
  activeAudioKeys.set(key, (activeAudioKeys.get(key) || 0) + 1);
}
function unpinAudio(key: string) {
  const n = (activeAudioKeys.get(key) || 1) - 1;
  if (n) activeAudioKeys.set(key, n);
  else activeAudioKeys.delete(key);
}

async function pruneAudio(
  db: IDBDatabase,
  reserve: number,
  protectedKey: string,
  staged = 0,
  force = false,
) {
  const prefs = cachePrefs();
  const records = (await dbRead<AudioRecord[]>(db, "files")).sort(
    (a, b) => a.used - b.used,
  );
  let total = records.reduce((n, r) => n + r.size, 0);
  let free = Infinity;
  try {
    const estimate = await navigator.storage?.estimate?.();
    if (estimate?.quota !== undefined && estimate.usage !== undefined)
      free = Math.max(0, estimate.quota - estimate.usage);
  } catch {
    /* estimate is optional */
  }
  for (const r of records) {
    if (r.key === protectedKey || activeAudioKeys.has(r.key)) continue;
    if (
      (prefs.days > 0 && Date.now() - r.used > prefs.days * 86400000) ||
      (prefs.evict &&
        (total + staged + reserve > cacheLimit() || reserve > free || force))
    ) {
      await deleteAudio(db, r.key);
      total -= r.size;
      free += r.size;
      force = false;
      console.info("[FORK][AudioCache] evicted", { bytes: r.size });
    }
  }
  if (total + staged + reserve > cacheLimit() || reserve > free)
    throw new Error("cache capacity");
}

async function writeWithEviction(
  db: IDBDatabase,
  stores: string[],
  fn: (tx: IDBTransaction) => void,
  key: string,
  staged: number,
  reserve: number,
) {
  while (true) {
    try {
      await dbWrite(db, stores, fn);
      return;
    } catch (error) {
      if ((error as DOMException)?.name !== "QuotaExceededError") throw error;
      const before = (await dbRead<AudioRecord[]>(db, "files")).length;
      await pruneAudio(db, reserve, key, staged, true);
      if ((await dbRead<AudioRecord[]>(db, "files")).length >= before)
        throw error;
    }
  }
}

function audioKey(url: string) {
  const u = new URL(url);
  // Only strip expiring signature parameters on known Yandex audio objects.
  if (
    u.hostname === "vtrans.s3-private.mds.yandex.net" &&
    /\.mp3$/i.test(u.pathname)
  )
    return u.origin + u.pathname;
  return u.href;
}

async function readAudio(
  db: IDBDatabase,
  record: AudioRecord,
  signal: AbortSignal,
) {
  const started = performance.now();
  const parts: Blob[] = [];
  // Bounded batches share a transaction; avoid one transaction per chunk.
  for (let offset = 0; offset < record.count; offset += 16) {
    if (signal.aborted) throw new Error("aborted");
    const batch = await new Promise<Blob[]>((resolve, reject) => {
      const tx = db.transaction("chunks", "readonly"),
        store = tx.objectStore("chunks");
      const result: Blob[] = [];
      tx.oncomplete = () => resolve(result);
      tx.onabort = tx.onerror = () => reject(tx.error);
      for (let i = offset; i < Math.min(offset + 16, record.count); i++) {
        const request = store.get([record.storageKey || record.key, i]);
        request.onsuccess = () => {
          if (!(request.result instanceof Blob)) {
            tx.abort();
            return;
          }
          result[i - offset] = request.result;
        };
      }
    });
    parts.push(...batch);
  }
  if (signal.aborted) throw new Error("aborted");
  const blob = new Blob(parts, { type: record.type });
  if (blob.size !== record.size || !blob.size)
    throw new Error("incomplete cache");
  console.info("[FORK][AudioCache] read complete", {
    bytes: blob.size,
    chunks: record.count,
    ms: Math.round(performance.now() - started),
  });
  return blob;
}

// Alias index contains stable object keys, never signed URLs.
const aliasPrefix = "fork-audio-alias-v1:";
export function rememberForkAudio(
  alias: string,
  url: string,
  lively: boolean,
  translationId?: string,
) {
  try {
    const prefs = cachePrefs();
    if (!prefs.save || !prefs.download || !/^https?:\/\//i.test(url)) return;
    const key = audioKey(url);
    if (key.includes("?")) return;
    localStorage.setItem(
      aliasPrefix + alias,
      JSON.stringify({ key, lively, translationId }),
    );
  } catch {
    /* optional index */
  }
}

function readForkAudioAlias(alias: string) {
  const entry = JSON.parse(localStorage.getItem(aliasPrefix + alias) || "null");
  if (!entry || typeof entry.key !== "string") return null;
  return {
    key: entry.key as string,
    lively: Boolean(entry.lively),
    translationId:
      typeof entry.translationId === "string" ? entry.translationId : undefined,
  };
}

export function getForkAudioTranslationId(alias: string): string | undefined {
  try {
    return readForkAudioAlias(alias)?.translationId;
  } catch {
    return undefined;
  }
}

export async function invalidateForkAudio(url: string): Promise<void> {
  const prefs = cachePrefs();
  if (!prefs.enabled && !prefs.save) return;
  let db: IDBDatabase | undefined;
  try {
    const key = audioKey(url);
    db = await audioDb();
    await deleteAudio(db, key);
  } catch (error) {
    console.warn("[FORK][AudioCache] could not refresh restored audio", error);
  } finally {
    db?.close();
  }
}

export function forgetForkAudio(alias: string) {
  try {
    localStorage.removeItem(aliasPrefix + alias);
  } catch {}
}

const preparedAudio = new Map<
  string,
  { key: string; blob: Blob; failed: () => void }
>();
export async function lookupForkAudio(
  alias: string,
  signal: AbortSignal,
  failed: () => void,
) {
  if (!cachePrefs().enabled || signal.aborted) return null;
  let db: IDBDatabase | undefined;
  try {
    const entry = readForkAudioAlias(alias);
    if (!entry) return null;
    db = await audioDb();
    const record = await dbRead<AudioRecord | undefined>(
      db,
      "files",
      entry.key,
    );
    if (
      !record ||
      (cachePrefs().days > 0 &&
        Date.now() - record.used > cachePrefs().days * 86400000)
    ) {
      forgetForkAudio(alias);
      return null;
    }
    pinAudio(record.key);
    try {
      const blob = await readAudio(db, record, signal);
      if (signal.aborted) return null;
      record.used = Date.now();
      await dbWrite(db, ["files"], (tx) => {
        tx.objectStore("files").put(record);
      });
      if (signal.aborted) return null;
      const url = URL.createObjectURL(blob);
      preparedAudio.set(url, { key: record.key, blob, failed });
      pinAudio(record.key);
      console.info("[FORK][AudioCache] cache hit before API", {
        bytes: blob.size,
      });
      return {
        url,
        usedLivelyVoice: entry.lively,
        translationId: entry.translationId,
      };
    } finally {
      unpinAudio(record.key);
    }
  } catch {
    if (!signal.aborted) forgetForkAudio(alias);
    return null;
  } finally {
    db?.close();
  }
}

export function discardForkAudio(url: string) {
  const p = preparedAudio.get(url);
  if (p) {
    preparedAudio.delete(url);
    unpinAudio(p.key);
    URL.revokeObjectURL(url);
  }
}

function setAudioParamInstant(
  param: AudioParam,
  value: number,
  context?: BaseAudioContext,
): void {
  const now = context?.currentTime;
  if (typeof now === "number" && Number.isFinite(now)) {
    try {
      if (
        typeof (param as AudioParam & { cancelAndHoldAtTime?: unknown })
          .cancelAndHoldAtTime === "function"
      ) {
        (
          param as AudioParam & { cancelAndHoldAtTime: (time: number) => void }
        ).cancelAndHoldAtTime(now);
      } else if (typeof param.cancelScheduledValues === "function") {
        param.cancelScheduledValues(now);
      }
    } catch {
      // ignore
    }

    if (typeof param.setValueAtTime === "function") {
      param.setValueAtTime(value, now);
      return;
    }
  }

  param.value = value;
}

export type ForkAudioEngineOptions = {
  video: HTMLVideoElement;
  debug?: boolean;
  getAudioContext?: () => AudioContext | undefined;
  shouldUseWebAudio?: () => boolean;
};

/**
 * Streaming audio player with lazy Web Audio graph support for:
 * - Audio Booster amplification above 100% (up to 200%) with soft peak limiting
 * - Pre-gain RMS AnalyserNode for Smart Auto-Volume ducking
 * - Smooth Safari time-stretching via early local blob handoff
 */
export class ForkNativeAudioPlayer {
  readonly audio = new Audio();
  audioContext: AudioContext | undefined = undefined;
  mediaElementSource: MediaElementAudioSourceNode | undefined = undefined;
  analyserNode: AnalyserNode | undefined = undefined;
  gainNode: GainNode | undefined = undefined;
  compressorNode: DynamicsCompressorNode | undefined = undefined;

  private desiredVolume = 1;
  private webAudioAttached = false;
  private mediaSourceFailed = false;
  private primedByGesture = false;
  private priming = false;
  private gestureCleanup?: () => void;
  private needsAlignment = true;
  private deferredResumeCleanup: (() => void) | null = null;

  private source = "";
  private pending: Promise<this> | null = null;
  private buffering = false;
  private selecting: Promise<void> | null = null;
  private sourceGeneration = 0;
  private recoveryDownload: AbortController | null = null;
  private cacheTask: Promise<void> | null = null;
  private fallbackUrl = "";
  private lastRateUpdate = 0;
  private rmsTimeline: Float32Array | null = null;
  private readonly rmsWindowSec = 0.05;

  private readonly getAudioContextFn?: () => AudioContext | undefined;
  private readonly shouldUseWebAudioFn?: () => boolean;

  getCurrentRms(): number | undefined {
    const timeline = this.rmsTimeline;
    if (!timeline || timeline.length === 0) {
      return undefined;
    }
    const a = this.audio;
    if (a.paused || a.ended || a.readyState < 2) {
      return 0;
    }
    const idx = Math.floor(Math.max(0, a.currentTime) / this.rmsWindowSec);
    if (idx < 0 || idx >= timeline.length) {
      return 0;
    }
    return timeline[idx];
  }

  private scheduleRmsTimelineAnalysis(blob: Blob, generation: number): void {
    // Only needed when Web Audio AnalyserNode isn't attached (e.g. Safari or suspended ctx)
    if (this.webAudioAttached || this.rmsTimeline) return;
    if (!blob || blob.size === 0 || blob.size > 45 * 1048576) return;

    const OfflineCtx =
      globalThis.OfflineAudioContext ??
      (
        globalThis as typeof globalThis & {
          webkitOfflineAudioContext?: typeof OfflineAudioContext;
        }
      ).webkitOfflineAudioContext;
    if (typeof OfflineCtx !== "function") return;

    void (async () => {
      try {
        const arrayBuffer = await blob.arrayBuffer();
        if (generation !== this.sourceGeneration) return;
        const offline = new OfflineCtx(1, 1, 44100);
        const decoded = await offline.decodeAudioData(arrayBuffer);
        if (generation !== this.sourceGeneration) return;

        const sampleRate = decoded.sampleRate || 44100;
        const windowSamples = Math.max(
          1,
          Math.round(sampleRate * this.rmsWindowSec),
        );
        const totalLength = decoded.length;
        const channels = Math.min(decoded.numberOfChannels, 2);
        if (totalLength <= 0 || channels <= 0) return;

        const ch0 = decoded.getChannelData(0);
        const ch1 = channels > 1 ? decoded.getChannelData(1) : null;
        const bucketCount = Math.ceil(totalLength / windowSamples);
        const timeline = new Float32Array(bucketCount);

        for (let bucket = 0; bucket < bucketCount; bucket += 1) {
          const start = bucket * windowSamples;
          const end = Math.min(totalLength, start + windowSamples);
          const count = end - start;
          if (count <= 0) continue;
          let sumSq = 0;
          if (ch1) {
            for (let i = start; i < end; i += 1) {
              const s = 0.5 * (ch0[i] + ch1[i]);
              sumSq += s * s;
            }
          } else {
            for (let i = start; i < end; i += 1) {
              const s = ch0[i];
              sumSq += s * s;
            }
          }
          timeline[bucket] = Math.sqrt(sumSq / count);
        }

        if (generation === this.sourceGeneration) {
          this.rmsTimeline = timeline;
        }
      } catch {
        // Ignore offline decode unsupported codecs.
      }
    })();
  }

  private setMediaElementSrc(targetUrl: string): void {
    this.audio.muted = false;
    this.needsAlignment = true;
    if (!isSafari && /^https?:\/\//i.test(targetUrl)) {
      let isSameOrigin = false;
      try {
        isSameOrigin =
          new URL(targetUrl, globalThis.location.href).origin ===
          globalThis.location.origin;
      } catch {
        isSameOrigin = false;
      }
      if (isSameOrigin) {
        this.audio.removeAttribute("crossorigin");
      } else {
        // Required so MediaElementAudioSourceNode can read/amplify samples
        // without CORS media tainting. Non-CORS endpoints automatically fall
        // back to GM_fetch blob recovery in recoverSource().
        this.audio.crossOrigin = "anonymous";
      }
    } else {
      this.audio.removeAttribute("crossorigin");
    }
    this.audio.src = targetUrl;
  }

  private isWebAudioDesired(): boolean {
    if (this.desiredVolume > 1.001) {
      return true;
    }
    return this.shouldUseWebAudioFn ? this.shouldUseWebAudioFn() : true;
  }

  private clearDeferredResumeListeners(): void {
    if (this.deferredResumeCleanup) {
      this.deferredResumeCleanup();
      this.deferredResumeCleanup = null;
    }
  }

  private armDeferredWebAudioResume(): void {
    if (this.deferredResumeCleanup || typeof document === "undefined") {
      return;
    }

    const events = ["pointerdown", "touchstart", "keydown", "click"] as const;
    const onGesture = () => {
      const ctx = this.audioContext ?? this.getAudioContextFn?.();
      if (!ctx || ctx.state === "closed") {
        this.clearDeferredResumeListeners();
        return;
      }
      this.audioContext = ctx;
      if (ctx.state === "running") {
        this.clearDeferredResumeListeners();
        this.ensureWebAudioGraph();
        return;
      }
      void ctx
        .resume()
        .then(() => {
          if (ctx.state === "running") {
            this.clearDeferredResumeListeners();
            this.ensureWebAudioGraph();
          }
        })
        .catch(() => {});
    };

    for (const eventName of events) {
      document.addEventListener(eventName, onGesture, {
        capture: true,
        passive: true,
      });
    }

    this.deferredResumeCleanup = () => {
      for (const eventName of events) {
        document.removeEventListener(eventName, onGesture, true);
      }
    };
  }

  ensureWebAudioGraph(): boolean {
    if (isSafari) return false;
    if (this.webAudioAttached) {
      this.applyVolumeToNodes();
      return this.audioContext?.state === "running";
    }

    if (this.mediaSourceFailed || !this.isWebAudioDesired()) {
      return false;
    }

    const ctx = this.audioContext ?? this.getAudioContextFn?.();
    if (!ctx || ctx.state === "closed") {
      return false;
    }
    this.audioContext = ctx;

    // Never route HTMLAudioElement into a suspended AudioContext, otherwise
    // native audio playback becomes silent until resume() succeeds.
    if (ctx.state !== "running") {
      void ctx
        .resume()
        .then(() => {
          if (ctx.state === "running") {
            this.clearDeferredResumeListeners();
            this.ensureWebAudioGraph();
          }
        })
        .catch(() => {});
      this.armDeferredWebAudioResume();
      return false;
    }

    try {
      const source = ctx.createMediaElementSource(this.audio);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;

      const gain = ctx.createGain();
      const compressor = ctx.createDynamicsCompressor();

      // Pre-gain tap: Smart Ducking measures speech presence independent of
      // user translation volume / booster gain.
      source.connect(analyser);
      source.connect(gain);
      gain.connect(compressor);
      compressor.connect(ctx.destination);

      this.mediaElementSource = source;
      this.analyserNode = analyser;
      this.gainNode = gain;
      this.compressorNode = compressor;
      this.webAudioAttached = true;
      this.clearDeferredResumeListeners();
      this.applyVolumeToNodes();
      return true;
    } catch (error) {
      this.mediaSourceFailed = true;
      console.warn("[FORK][NativeAudio] Web Audio graph attach failed", error);
      return false;
    }
  }

  private applyVolumeToNodes(): void {
    const vol = Number.isFinite(this.desiredVolume)
      ? Math.max(0, this.desiredVolume)
      : 1;

    if (
      this.webAudioAttached &&
      this.gainNode &&
      this.audioContext &&
      this.audioContext.state !== "closed"
    ) {
      // Keep media element at unity so GainNode is the sole volume stage
      // (avoids quadratic attenuation <100% and preserves unity RMS for analyser).
      if (this.audio.volume !== 1) {
        this.audio.volume = 1;
      }

      setAudioParamInstant(this.gainNode.gain, vol, this.audioContext);

      if (this.compressorNode) {
        if (vol > 1.01) {
          // Soft-knee brickwall limiter prevents harsh digital clipping at 101%..200%.
          setAudioParamInstant(
            this.compressorNode.threshold,
            -1.5,
            this.audioContext,
          );
          setAudioParamInstant(this.compressorNode.knee, 6, this.audioContext);
          setAudioParamInstant(
            this.compressorNode.ratio,
            12,
            this.audioContext,
          );
          setAudioParamInstant(
            this.compressorNode.attack,
            0.003,
            this.audioContext,
          );
          setAudioParamInstant(
            this.compressorNode.release,
            0.15,
            this.audioContext,
          );
        } else {
          // Transparent pass-through at <= 100%.
          setAudioParamInstant(
            this.compressorNode.threshold,
            0,
            this.audioContext,
          );
          setAudioParamInstant(this.compressorNode.knee, 0, this.audioContext);
          setAudioParamInstant(this.compressorNode.ratio, 1, this.audioContext);
          setAudioParamInstant(
            this.compressorNode.attack,
            0.003,
            this.audioContext,
          );
          setAudioParamInstant(
            this.compressorNode.release,
            0.1,
            this.audioContext,
          );
        }
      }
      return;
    }

    this.audio.volume = Math.max(0, Math.min(1, vol));
  }

  /**
   * Unlocks both AudioContext and HTMLAudioElement synchronously inside a user
   * gesture so Safari allows playback after async translation network calls.
   */
  armSafariGesture(): void {
    if (!isSafari || this.gestureCleanup) return;
    const events = ["click", "touchend", "pointerup", "keydown"] as const;
    const onGesture = (event: Event) => {
      if (event.isTrusted) void this.primeByGesture();
    };
    for (const event of events)
      document.addEventListener(event, onGesture, true);
    this.gestureCleanup = () => {
      for (const event of events)
        document.removeEventListener(event, onGesture, true);
      this.gestureCleanup = undefined;
    };
  }

  async primeByGesture(): Promise<void> {
    if (isSafari) {
      if (this.priming || this.selecting) return;
      const a = this.audio;
      if (this.source) {
        if (
          this.video.paused ||
          this.video.seeking ||
          this.video.ended ||
          !a.paused
        )
          return;
        // Call play directly in the trusted event, before any await.
        try {
          await a.play();
          this.primedByGesture = true;
          if (this.video.paused || this.video.seeking || this.video.ended)
            a.pause();
        } catch {
          this.armSafariGesture();
        }
        return;
      }
      if (this.primedByGesture) return;
      this.priming = true;
      const generation = this.sourceGeneration;
      try {
        a.muted = true;
        a.src = SILENT_WAV_DATA_URI;
        await a.play();
        if (generation === this.sourceGeneration) this.primedByGesture = true;
      } catch {
        /* Safari may require a trusted gesture. */
      } finally {
        this.priming = false;
        if (generation === this.sourceGeneration && !this.source) {
          a.pause();
          a.removeAttribute("src");
          a.load();
          a.muted = false;
        }
      }
      return;
    }
    const ctx = this.audioContext ?? this.getAudioContextFn?.();
    if (ctx && ctx.state !== "closed") {
      this.audioContext = ctx;
      if (ctx.state === "suspended") await ctx.resume().catch(() => {});
    }
    this.ensureWebAudioGraph();
  }

  refreshAudioGraphSettings(): void {
    if (this.isWebAudioDesired()) {
      this.ensureWebAudioGraph();
    }
    this.applyVolumeToNodes();
  }

  private waitForReady(generation: number, timeout = 12000): Promise<boolean> {
    const a = this.audio;
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setInterval>;
      const deadline = Date.now() + timeout;
      const check = () => {
        if (
          generation !== this.sourceGeneration ||
          a.error ||
          a.readyState >= 2 ||
          Date.now() >= deadline
        ) {
          clearInterval(timer);
          for (const event of events) a.removeEventListener(event, check);
          resolve(
            generation === this.sourceGeneration &&
              !a.error &&
              a.readyState >= 2,
          );
        }
      };
      const events = ["canplay", "loadeddata", "error", "emptied"];
      for (const event of events) a.addEventListener(event, check);
      timer = setInterval(check, 100);
      check();
    });
  }

  private async recoverSource(generation: number): Promise<boolean> {
    if (this.cacheTask)
      await Promise.race([
        this.cacheTask,
        new Promise((resolve) => setTimeout(resolve, 12000)),
      ]);
    if (generation !== this.sourceGeneration) return false;
    if (
      this.localUrl &&
      !this.localFailed &&
      this.audio.src !== this.localUrl
    ) {
      this.setMediaElementSrc(this.localUrl);
      if (await this.waitForReady(generation)) return true;
    }
    if (
      generation !== this.sourceGeneration ||
      !/^https?:\/\//i.test(this.source) ||
      this.fallbackUrl
    )
      return false;
    // Do not start a second download while the cache download is still running.
    if (this.download) return false;
    const controller = new AbortController();
    this.recoveryDownload = controller;
    try {
      const response = await GM_fetch(this.source, {
        forceGmXhr: true,
        timeout: 30000,
        signal: controller.signal,
      });
      const type = response.headers.get("content-type") || "audio/mpeg";
      const limit = (mobileCache ? 64 : 256) * 1048576;
      if (
        !response.ok ||
        /text\/|json|xml|mpegurl/i.test(type) ||
        Number(response.headers.get("content-length")) > limit
      )
        throw new Error(`Invalid audio response: HTTP ${response.status}`);
      const blob = await response.blob();
      if (
        !blob.size ||
        blob.size > limit ||
        /text\/|json|xml|mpegurl/i.test(blob.type)
      )
        throw new Error("Invalid audio blob");
      if (generation !== this.sourceGeneration || controller.signal.aborted)
        return false;
      const typedBlob = blob.type.startsWith("audio/")
        ? blob
        : new Blob([blob], { type: "audio/mpeg" });
      this.fallbackUrl = URL.createObjectURL(typedBlob);
      this.scheduleRmsTimelineAnalysis(typedBlob, generation);
      this.setMediaElementSrc(this.fallbackUrl);
      console.info("[FORK][NativeAudio] recovery MP3 loaded", {
        status: response.status,
        type,
        bytes: blob.size,
      });
      return await this.waitForReady(generation);
    } catch (error) {
      if (!controller.signal.aborted)
        console.warn("[FORK][NativeAudio] recovery download failed", error);
      return false;
    } finally {
      if (this.recoveryDownload === controller) this.recoveryDownload = null;
    }
  }

  private download: AbortController | null = null;
  private localUrl = "";
  private localFailed = false;
  private pinnedKey = "";
  private offlineFailure: (() => void) | null = null;

  private releaseCache() {
    this.download?.abort();
    this.download = null;
    this.offlineFailure = null;
    this.recoveryDownload?.abort();
    this.recoveryDownload = null;
    this.cacheTask = null;
    if (this.fallbackUrl) URL.revokeObjectURL(this.fallbackUrl);
    this.fallbackUrl = "";
    if (this.pinnedKey) unpinAudio(this.pinnedKey);
    this.pinnedKey = "";
    if (this.localUrl) URL.revokeObjectURL(this.localUrl);
    this.localUrl = "";
    this.localFailed = false;
    this.rmsTimeline = null;
  }

  private async cacheAudio(
    url: string,
    generation: number,
    select: (local?: string) => void,
  ) {
    if (!/^https?:\/\//i.test(url)) {
      select();
      return;
    }
    const prefs = cachePrefs();
    if (!prefs.enabled && !prefs.download) {
      select();
      return;
    }
    const controller = new AbortController();
    this.download = controller;

    let db: IDBDatabase | undefined;
    let staging = "";
    let progressKey = "";
    try {
      if (prefs.enabled || (prefs.save && prefs.download)) {
        try {
          db = await audioDb();
        } catch {
          /* memory fallback */
        }
      }
      const key = audioKey(url);
      if (controller.signal.aborted) return;
      this.pinnedKey = key;
      pinAudio(key);
      progressKey = key;
      let record =
        db && prefs.enabled
          ? await dbRead<AudioRecord | undefined>(db, "files", key)
          : undefined;
      if (
        db &&
        record &&
        cachePrefs().days > 0 &&
        Date.now() - record.used > cachePrefs().days * 86400000
      ) {
        await deleteAudio(db, key);
        record = undefined;
      }
      if (db && record) {
        try {
          const blob = await readAudio(db, record, controller.signal);
          if (controller.signal.aborted || generation !== this.sourceGeneration)
            return;
          this.localUrl = URL.createObjectURL(blob);
          this.scheduleRmsTimelineAnalysis(blob, generation);
          console.info("[FORK][AudioCache] cache hit; remote download skipped");
          select(this.localUrl);
          record.used = Date.now();
          const touched = record;
          await dbWrite(db, ["files"], (tx) => {
            tx.objectStore("files").put(touched);
          });
          return;
        } catch (_error) {
          if (controller.signal.aborted || generation !== this.sourceGeneration)
            return;
          if (this.localUrl) return;
          await deleteAudio(db, key).catch(() => {});
          record = undefined;
        }
      }
      select();
      if (!prefs.download || !cachePrefs().download) return;
      if (
        db &&
        !prefs.enabled &&
        prefs.save &&
        (await dbRead<AudioRecord | undefined>(db, "files", key))
      )
        return;
      if (!prefs.save || !cachePrefs().save || !db) {
        console.info("[FORK][AudioCache] temporary memory download");
        const response = await fetch(url, {
          signal: controller.signal,
          credentials: "omit",
        });
        if (response.status !== 200 || !response.body)
          throw new Error("stream unavailable");
        const type = response.headers.get("content-type") || "audio/mpeg";
        if (/text\/|json|xml|mpegurl/i.test(type))
          throw new Error("invalid audio");
        const reader = response.body.getReader(),
          parts: Blob[] = [];
        let size = 0;
        const limit = (mobileCache ? 64 : 256) * 1048576,
          length = Number(response.headers.get("content-length"));
        try {
          if (length > limit) return;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (controller.signal.aborted || !cachePrefs().download) return;
            size += value.length;
            if (size > limit) return;
            parts.push(new Blob([value]));
            cacheProgress.set(key, { size, length });
          }
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
        if (
          !size ||
          (length > 0 && length !== size) ||
          controller.signal.aborted ||
          generation !== this.sourceGeneration
        )
          return;
        const memBlob = new Blob(parts, { type });
        this.localUrl = URL.createObjectURL(memBlob);
        this.scheduleRmsTimelineAnalysis(memBlob, generation);
        console.info("[FORK][AudioCache] temporary download complete", {
          bytes: size,
        });
        if (this.video.paused || this.video.playbackRate !== 1) this.useLocal();
        return;
      }
      console.info("[FORK][AudioCache] cache miss; downloading");
      if (!record) {
        // Native streaming fetch avoids buffering the complete response in GM XHR.
        const response = await fetch(url, {
          signal: controller.signal,
          credentials: "omit",
        });
        if (response.status !== 200 || !response.body)
          throw new Error("stream unavailable");
        const type = response.headers.get("content-type") || "audio/mpeg";
        if (/text\/|json|xml|mpegurl/i.test(type))
          throw new Error("invalid audio");
        const length = Number(response.headers.get("content-length"));
        if (length > cacheLimit()) throw new Error("cache limit");
        await pruneAudio(db, length || 0, key);
        staging = `${key}#partial-${Date.now()}-${Math.random()}`;
        const reader = response.body.getReader();
        let size = 0,
          count = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (
              controller.signal.aborted ||
              !cachePrefs().save ||
              !cachePrefs().download
            )
              throw new Error("aborted");
            for (let offset = 0; offset < value.length; offset += chunkSize) {
              const part = new Blob([value.slice(offset, offset + chunkSize)]);
              size += part.size;
              if (size > cacheLimit()) throw new Error("cache limit");
              cacheProgress.set(key, { size, length });
              const index = count++;
              await pruneAudio(db, part.size, key, size - part.size);
              await writeWithEviction(
                db,
                ["chunks"],
                (tx) => {
                  tx.objectStore("chunks").put(part, [staging, index]);
                },
                key,
                size - part.size,
                part.size,
              );
            }
          }
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
        if (
          !size ||
          (length > 0 && length !== size) ||
          controller.signal.aborted ||
          !cachePrefs().save ||
          !cachePrefs().download
        )
          throw new Error("incomplete audio");
        await pruneAudio(db, 0, key, size);
        if (!cachePrefs().save || !cachePrefs().download)
          throw new Error("aborted");
        // Publish metadata only; avoid duplicating the staged audio on disk.
        record = {
          key,
          size,
          count,
          used: Date.now(),
          type,
          storageKey: staging,
        };
        const complete = record;
        await writeWithEviction(
          db,
          ["files"],
          (tx) => {
            tx.objectStore("files").put(complete);
          },
          key,
          size,
          0,
        );
        staging = "";
      }
      const blob = await readAudio(db, record, controller.signal);
      record.used = Date.now();
      const touched = record;
      await dbWrite(db, ["files"], (tx) => {
        tx.objectStore("files").put(touched);
      });
      if (
        controller.signal.aborted ||
        this.download !== controller ||
        this.source !== url
      )
        return;
      this.localUrl = URL.createObjectURL(blob);
      this.scheduleRmsTimelineAnalysis(blob, generation);
      console.info("[FORK][AudioCache] complete", { bytes: blob.size });
      if (this.video.paused || this.video.playbackRate !== 1) this.useLocal();
    } catch (error) {
      if (!controller.signal.aborted)
        console.warn(
          "[FORK][AudioCache] download failed",
          error instanceof Error ? error.name : "Error",
        );
    } finally {
      select();
      if (progressKey) cacheProgress.delete(progressKey);
      if (db) {
        if (staging) await deleteAudio(db, staging).catch(() => {});
        db.close();
      }
      if (this.download === controller) this.download = null;
    }
  }

  private useLocal() {
    if (
      this.selecting ||
      this.pending ||
      !this.localUrl ||
      this.localFailed ||
      this.audio.src === this.localUrl
    )
      return;
    this.audio.pause();
    this.setMediaElementSrc(this.localUrl);
    this.audio.playbackRate = this.video.playbackRate;
    console.info("[FORK][AudioCache] local source active");
    this.lipSync("cache");
  }

  get hasLocalCache() {
    return !!this.localUrl && !this.localFailed;
  }

  private readonly events = [
    "play",
    "playing",
    "pause",
    "waiting",
    "seeking",
    "seeked",
    "ratechange",
    "timeupdate",
    "ended",
    "emptied",
  ];

  constructor(
    private video: HTMLVideoElement,
    private readonly debug = false,
    options?: {
      getAudioContext?: () => AudioContext | undefined;
      shouldUseWebAudio?: () => boolean;
    },
  ) {
    this.getAudioContextFn = options?.getAudioContext;
    this.shouldUseWebAudioFn = options?.shouldUseWebAudio;
    this.audio.preload = "auto";
    this.audio.muted = false;

    try {
      if (localStorage.getItem("fork-audio-nopitch") === "1") {
        const el = this.audio as HTMLAudioElement & {
          webkitPreservesPitch?: boolean;
        };
        el.preservesPitch = false;
        el.webkitPreservesPitch = false;
      }
    } catch {
      /* storage unavailable */
    }

    for (const event of ["waiting", "stalled", "error"])
      this.audio.addEventListener(event, () => {
        if (
          event === "error" &&
          this.localUrl &&
          this.audio.src === this.localUrl
        ) {
          this.localFailed = true;
          if (this.offlineFailure) {
            const fail = this.offlineFailure;
            this.offlineFailure = null;
            fail();
            return;
          }
          this.setMediaElementSrc(this.source);
          console.warn(
            "[FORK][AudioCache] local source failed; remote fallback",
          );
          this.lipSync("cache");
        } else if (
          event === "error" ||
          (event === "stalled" && this.audio.readyState < 2)
        )
          this.useLocal();
      });

    for (const event of [
      "loadedmetadata",
      "canplay",
      "playing",
      "waiting",
      "stalled",
      "error",
    ]) {
      this.audio.addEventListener(event, () => {
        if (this.debug)
          console.debug("[FORK][NativeAudio]", event, {
            readyState: this.audio.readyState,
            time: this.audio.currentTime,
            muted: this.audio.muted,
            error: this.audio.error?.code,
          });
        if (event === "playing") {
          this.ensureWebAudioGraph();
        }
        if (event === "loadedmetadata" || event === "canplay")
          this.lipSync(event);
      });
    }
  }

  private onVideoEvent = (event: Event) => this.lipSync(event.type);

  addVideoEvents() {
    this.removeVideoEvents();
    for (const event of this.events)
      this.video.addEventListener(event, this.onVideoEvent);
  }

  /** Rebinds the player to a replacement video element. */
  replaceVideo(video: HTMLVideoElement) {
    if (this.video === video) return;
    this.removeVideoEvents();
    this.video = video;
    if (this.source) this.addVideoEvents();
  }

  removeVideoEvents() {
    for (const event of this.events)
      this.video.removeEventListener(event, this.onVideoEvent);
  }

  lipSync(mode: string | false = false) {
    if (isSafari) return this.syncSafari(mode);
    if (!this.source || this.selecting) return this;
    if (mode === "pause") this.useLocal();

    const v = this.video;
    const a = this.audio;

    if (mode === "waiting" || mode === "seeking") this.buffering = true;
    if (mode === "playing" || mode === "seeked" || mode === "play")
      this.buffering = false;

    const baseRate =
      Number.isFinite(v.playbackRate) && v.playbackRate > 0
        ? v.playbackRate
        : 1;

    if (mode === "ratechange" && baseRate !== 1) {
      // Switch to in-memory blob if ready so Safari time-stretching doesn't stutter.
      this.useLocal();
    }

    const drift = v.currentTime - a.currentTime;
    const hardSeekThreshold = Math.max(0.55, 0.35 * baseRate);

    if (
      a.readyState >= 1 &&
      Number.isFinite(v.currentTime) &&
      (mode === "seeked" ||
        mode === "loadedmetadata" ||
        mode === "cache" ||
        (mode === "ratechange" && isSafari && Math.abs(drift) > 0.12) ||
        (Number.isFinite(drift) &&
          Math.abs(drift) > (isSafari ? hardSeekThreshold : 1.2)))
    ) {
      try {
        a.currentTime = v.currentTime;
      } catch {
        /* seek range not ready */
      }
    }

    if (isSafari) {
      // Safari's CoreAudio time-pitch unit warbles/stutters if playbackRate is
      // micro-modulated every second; keep it locked to the exact video rate.
      if (a.playbackRate !== baseRate) {
        a.playbackRate = baseRate;
      }
    } else {
      const active =
        !v.paused &&
        !v.ended &&
        !v.seeking &&
        !a.seeking &&
        !a.paused &&
        a.readyState >= 2 &&
        !this.buffering;

      const updatedDrift = v.currentTime - a.currentTime;
      const correction =
        active &&
        Number.isFinite(updatedDrift) &&
        Math.abs(updatedDrift) > 0.15 &&
        Math.abs(updatedDrift) <= 1.2
          ? Math.max(-0.03, Math.min(0.03, updatedDrift * 0.1))
          : 0;

      const targetRate = baseRate * (1 + correction);
      const now = performance.now();

      if (
        mode === "ratechange" ||
        (now - this.lastRateUpdate >= 1000 &&
          (Math.abs(a.playbackRate - targetRate) > 0.015 ||
            (correction === 0 && a.playbackRate !== baseRate)))
      ) {
        if (a.playbackRate !== targetRate) {
          a.playbackRate = targetRate;
          this.lastRateUpdate = now;
        }
      }
    }

    if (
      v.paused ||
      v.ended ||
      v.seeking ||
      this.buffering ||
      mode === "emptied"
    )
      a.pause();
    else if (mode !== "timeupdate" && mode !== "ratechange")
      void this.play().catch(() => {});
    return this;
  }

  private syncSafari(mode: string | false): this {
    const v = this.video,
      a = this.audio;
    if (mode === "waiting" || mode === "seeking") this.buffering = true;
    if (mode === "playing" || mode === "seeked" || mode === "play")
      this.buffering = false;
    if (mode === "seeked" || mode === "loadedmetadata" || mode === "cache")
      this.needsAlignment = true;
    const stopped =
      v.paused || v.ended || v.seeking || this.buffering || mode === "emptied";
    if (stopped) a.pause();
    if (!this.source || this.selecting) return this;
    if (a.playbackRate !== v.playbackRate && v.playbackRate > 0)
      a.playbackRate = v.playbackRate;
    // Only align on source changes, explicit seeks, or a genuine resume.
    if (
      this.needsAlignment &&
      !a.seeking &&
      !v.seeking &&
      a.readyState >= 1 &&
      Number.isFinite(v.currentTime)
    ) {
      try {
        if (Math.abs(a.currentTime - v.currentTime) > 0.15)
          a.currentTime = v.currentTime;
        this.needsAlignment = false;
      } catch {
        /* retry once media is ready */
      }
    }
    if (!stopped && mode !== "timeupdate" && mode !== "ratechange")
      void this.play().catch(() => {});
    return this;
  }

  async play(): Promise<this> {
    const generation = this.sourceGeneration;
    if (this.selecting) await this.selecting;
    if (generation !== this.sourceGeneration) return this;
    if (
      !this.source ||
      this.video.paused ||
      this.video.ended ||
      this.video.seeking ||
      this.buffering
    )
      return this;
    if (this.pending) return this.pending;
    if (!this.audio.paused) return this;
    const playStarted = performance.now();
    const task = (async () => {
      if (
        !(await this.waitForReady(generation)) &&
        !(await this.recoverSource(generation))
      ) {
        if (generation !== this.sourceGeneration) return this;
        console.warn("[FORK][NativeAudio] source not ready", {
          readyState: this.audio.readyState,
          networkState: this.audio.networkState,
          code: this.audio.error?.code,
          message: this.audio.error?.message,
        });
        throw new Error("Translated audio source not ready");
      }
      if (
        generation !== this.sourceGeneration ||
        this.video.paused ||
        this.video.ended ||
        this.video.seeking ||
        this.buffering
      )
        return this;

      this.ensureWebAudioGraph();
      this.applyVolumeToNodes();

      if (
        !isSafari &&
        Number.isFinite(this.video.currentTime) &&
        Math.abs(this.audio.currentTime - this.video.currentTime) > 0.1
      ) {
        try {
          this.audio.currentTime = this.video.currentTime;
        } catch {}
      }
      if (
        Number.isFinite(this.video.playbackRate) &&
        this.video.playbackRate > 0 &&
        this.audio.playbackRate !== this.video.playbackRate
      ) {
        this.audio.playbackRate = this.video.playbackRate;
      }

      if (isSafari && this.needsAlignment) this.syncSafari("timeupdate");
      try {
        await this.audio.play();
        if (
          isSafari &&
          (this.video.paused ||
            this.video.seeking ||
            this.video.ended ||
            this.buffering)
        )
          this.audio.pause();
      } catch (error) {
        if (isSafari && (error as DOMException)?.name === "NotAllowedError")
          this.armSafariGesture();
        throw error;
      }
      console.info("[FORK][NativeAudio] playing", {
        ms: Math.round(performance.now() - playStarted),
      });
      return this;
    })();
    this.pending = task;
    try {
      return await task;
    } finally {
      if (this.pending === task) this.pending = null;
    }
  }

  async pause() {
    this.audio.pause();
    return this;
  }

  async clear() {
    this.removeVideoEvents();
    this.clearDeferredResumeListeners();
    this.gestureCleanup?.();
    this.needsAlignment = true;
    this.sourceGeneration++;
    this.selecting = null;
    this.source = "";
    this.buffering = false;
    this.pending = null;
    this.audio.pause();
    this.audio.removeAttribute("src");
    this.audio.removeAttribute("crossorigin");
    this.audio.load();
    this.releaseCache();
    return this;
  }

  get src() {
    return this.source;
  }

  set src(url: string) {
    if (!url) {
      if (this.source) void this.clear();
      return;
    }
    if (url === this.source) return;
    this.audio.pause();
    this.releaseCache();
    this.pending = null;
    this.buffering = false;
    this.source = url;
    this.audio.muted = false;
    this.audio.removeAttribute("src");
    this.audio.load();
    const generation = ++this.sourceGeneration;
    const prepared = preparedAudio.get(url);
    if (prepared) {
      preparedAudio.delete(url);
      this.pinnedKey = prepared.key;
      this.localUrl = url;
      this.offlineFailure = prepared.failed;
      this.scheduleRmsTimelineAnalysis(prepared.blob, generation);
      this.setMediaElementSrc(url);
      this.ensureWebAudioGraph();
      this.applyVolumeToNodes();
      console.info("[FORK][NativeAudio] disk source selected; API skipped");
      return;
    }
    let resolveSelection!: () => void;
    this.selecting = new Promise<void>((resolve) => {
      resolveSelection = resolve;
    });
    let selected = false;
    const select = (local?: string) => {
      if (selected) return;
      selected = true;
      if (generation === this.sourceGeneration) {
        this.setMediaElementSrc(local || url);
        this.ensureWebAudioGraph();
        this.applyVolumeToNodes();
        this.selecting = null;
      }
      resolveSelection();
    };
    this.cacheTask = this.cacheAudio(url, generation, select).catch(() =>
      select(),
    );
  }

  get currentSrc() {
    return this.source;
  }

  get volume() {
    return this.desiredVolume;
  }

  set volume(value: number) {
    const numeric = Number(value);
    this.desiredVolume = Number.isFinite(numeric) ? Math.max(0, numeric) : 0;
    if (this.isWebAudioDesired()) {
      this.ensureWebAudioGraph();
    }
    this.applyVolumeToNodes();
  }

  get currentTime() {
    return this.audio.currentTime;
  }

  get playbackRate() {
    return this.audio.playbackRate;
  }

  set playbackRate(value: number) {
    this.audio.playbackRate = value;
  }
}

export default class ForkAudioEngine {
  readonly player: ForkNativeAudioPlayer;

  constructor({
    video,
    debug = false,
    getAudioContext,
    shouldUseWebAudio,
  }: ForkAudioEngineOptions) {
    this.player = new ForkNativeAudioPlayer(video, debug, {
      getAudioContext,
      shouldUseWebAudio,
    });
  }

  get audioContext(): AudioContext | undefined {
    return this.player.audioContext;
  }

  async replaceVideo(video: HTMLVideoElement) {
    this.player.replaceVideo(video);
  }

  async primeByGesture() {
    await this.player.primeByGesture();
  }

  refreshAudioGraphSettings() {
    this.player.refreshAudioGraphSettings();
  }

  async init() {
    this.player.addVideoEvents();
    this.player.armSafariGesture();
    this.player.ensureWebAudioGraph();
    this.player.lipSync("play");
  }
}

/** Cache settings panel, persisted globally across sites and auto-saved on change. */
export function createForkCachePanel(): HTMLElement {
  const root = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = localizationProvider.get("forkAudioCache.title");
  root.append(summary);
  root.style.cssText =
    "padding:8px;display:block;max-width:100%;overflow-wrap:anywhere";

  const p = cachePrefs();
  function field(label: string, type: string, value: number | boolean) {
    const row = document.createElement("label");
    row.style.cssText =
      "display:flex;gap:8px;align-items:center;justify-content:space-between;margin:8px 0";
    const input = document.createElement("input");
    input.type = type;
    if (type === "checkbox") input.checked = Boolean(value);
    else {
      input.value = String(value);
      input.min = "0";
      input.step = "1";
      input.style.width = "100px";
    }
    row.append(document.createTextNode(label), input);
    root.append(row);
    return input;
  }

  const enabled = field(
    localizationProvider.get("forkAudioCache.enabled"),
    "checkbox",
    p.enabled,
  );
  const persist = field(
    localizationProvider.get("forkAudioCache.saveNew"),
    "checkbox",
    p.save,
  );
  const download = field(
    localizationProvider.get("forkAudioCache.background"),
    "checkbox",
    p.download,
  );
  const mb = field(
    localizationProvider.get("forkAudioCache.limit"),
    "number",
    p.mb,
  );
  const days = field(
    localizationProvider.get("forkAudioCache.retention"),
    "number",
    p.days,
  );
  const evict = field(
    localizationProvider.get("forkAudioCache.evict"),
    "checkbox",
    p.evict,
  );

  const status = document.createElement("p"),
    list = document.createElement("div");
  list.style.cssText = "max-height:240px;overflow:auto";

  const syncDependentControls = () => {
    persist.disabled = !download.checked;
    persist.style.opacity = persist.disabled ? "0.5" : "1";
  };
  syncDependentControls();

  const applyPrefsToInputs = (next: ForkCachePrefs) => {
    enabled.checked = next.enabled;
    persist.checked = next.save;
    download.checked = next.download;
    evict.checked = next.evict;
    if (document.activeElement !== mb) {
      mb.value = String(next.mb);
    }
    if (document.activeElement !== days) {
      days.value = String(next.days);
    }
    syncDependentControls();
  };

  let applyingFromSubscriber = false;
  cachePrefsSubscribers.add((next) => {
    if (applyingFromSubscriber) return;
    applyPrefsToInputs(next);
  });

  const saveCurrentControls = (): boolean => {
    const parsedMb =
      mb.value !== "" && mb.checkValidity()
        ? Number(mb.value)
        : cachePrefs().mb;
    const parsedDays =
      days.value !== "" && days.checkValidity()
        ? Number(days.value)
        : cachePrefs().days;

    applyingFromSubscriber = true;
    try {
      persistCachePrefs({
        enabled: enabled.checked,
        save: persist.checked,
        download: download.checked,
        mb: Number.isFinite(parsedMb) && parsedMb >= 0 ? parsedMb : defaults.mb,
        days:
          Number.isFinite(parsedDays) && parsedDays >= 0
            ? parsedDays
            : defaults.days,
        evict: evict.checked,
      });
    } finally {
      applyingFromSubscriber = false;
    }
    syncDependentControls();
    return true;
  };

  // Auto-save immediately on every checkbox or number field change so unchecking
  // checkboxes persists without requiring an extra click on "Сохранить".
  for (const checkboxInput of [enabled, persist, download, evict]) {
    checkboxInput.addEventListener("change", () => {
      saveCurrentControls();
    });
  }

  let numberPersistTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleNumberSave = () => {
    if (numberPersistTimer !== undefined) {
      clearTimeout(numberPersistTimer);
    }
    numberPersistTimer = setTimeout(() => {
      numberPersistTimer = undefined;
      if (
        mb.checkValidity() &&
        days.checkValidity() &&
        mb.value !== "" &&
        days.value !== ""
      ) {
        saveCurrentControls();
      }
    }, 250);
  };

  for (const numInput of [mb, days]) {
    numInput.addEventListener("input", scheduleNumberSave);
    numInput.addEventListener("change", () => {
      if (numberPersistTimer !== undefined) {
        clearTimeout(numberPersistTimer);
        numberPersistTimer = undefined;
      }
      if (
        mb.checkValidity() &&
        days.checkValidity() &&
        mb.value !== "" &&
        days.value !== ""
      ) {
        saveCurrentControls();
      }
    });
  }

  const button = (label: string, fn: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.style.cssText =
      "margin:4px;padding:5px;color:inherit;background:transparent;border:1px solid currentColor;border-radius:4px;cursor:pointer";
    b.addEventListener("click", fn);
    return b;
  };

  const run = async (fn: (db: IDBDatabase) => Promise<void>) => {
    let db: IDBDatabase | undefined;
    try {
      db = await audioDb();
      await fn(db);
    } catch (e) {
      status.textContent =
        localizationProvider.get("forkAudioCache.error") + String(e);
    } finally {
      db?.close();
    }
  };

  const fmt = (n: number) => `${(n / 1048576).toFixed(1)} MiB`;
  const refresh = () =>
    run(async (db) => {
      const records = await dbRead<AudioRecord[]>(db, "files");
      const estimate = await navigator.storage
        ?.estimate?.()
        .catch(() => undefined);
      status.textContent =
        localizationProvider.get("forkAudioCache.stored") +
        records.length +
        " / " +
        fmt(records.reduce((n, r) => n + r.size, 0)) +
        (estimate?.quota !== undefined && estimate.usage !== undefined
          ? " · " +
            localizationProvider.get("forkAudioCache.quota") +
            fmt(Math.max(0, estimate.quota - estimate.usage))
          : "");
      for (const v of cacheProgress.values())
        status.textContent +=
          " · " +
          localizationProvider.get("forkAudioCache.downloading") +
          fmt(v.size) +
          (v.length > 0 ? ` / ${fmt(v.length)}` : "");
      list.replaceChildren();
      for (const r of records.sort((a, b) => b.used - a.used)) {
        const row = document.createElement("div");
        row.textContent =
          r.key.split("/").pop()?.split("?")[0] +
          " · " +
          fmt(r.size) +
          " · " +
          new Date(r.used).toLocaleDateString();
        const del = button(
          localizationProvider.get("forkAudioCache.delete"),
          () => {
            void run(async (d) => {
              if (!activeAudioKeys.has(r.key)) await deleteAudio(d, r.key);
            }).then(refresh);
          },
        );
        del.disabled = activeAudioKeys.has(r.key);
        row.append(del);
        list.append(row);
      }
    });

  const save = button(localizationProvider.get("forkAudioCache.save"), () => {
    if (
      !mb.checkValidity() ||
      !days.checkValidity() ||
      mb.value === "" ||
      days.value === ""
    )
      return;
    saveCurrentControls();
    void refresh();
  });

  const clear = button(localizationProvider.get("forkAudioCache.clear"), () => {
    if (!confirm(localizationProvider.get("forkAudioCache.confirm"))) return;
    void run(async (db) => {
      for (const r of await dbRead<AudioRecord[]>(db, "files"))
        if (!activeAudioKeys.has(r.key)) await deleteAudio(db, r.key);
    }).then(refresh);
  });

  root.append(
    save,
    button(
      localizationProvider.get("forkAudioCache.refresh"),
      () => void refresh(),
    ),
    clear,
    status,
    list,
  );

  root.addEventListener("toggle", () => {
    if (root.open) {
      applyPrefsToInputs(cachePrefs());
      void refresh();
    }
  });

  return root;
}
