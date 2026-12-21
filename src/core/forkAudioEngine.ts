import { GM_fetch } from "../utils/gm";

const mobileCache =
  /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
// Safari stutters when time-stretching a progressive network stream at a rate
// other than 1x; a fully downloaded blob plays smoothly, so switch to it early.
const isSafari =
  /^((?!chrome|chromium|android|crios|fxios).)*safari/i.test(navigator.userAgent) ||
  /iP(hone|ad|od)/.test(navigator.userAgent);
const defaults = {
  enabled: true,
  save: true,
  download: true,
  mb: mobileCache ? 500 : 2048,
  days: 30,
  evict: true,
};
const prefsKey = "fork-audio-cache-settings-v7";
function cachePrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(prefsKey) || "{}");
    return {
      enabled: p.enabled !== false,
      save: p.save ?? p.enabled !== false,
      download: p.download ?? p.enabled !== false,
      mb:
        typeof p.mb === "number" && Number.isFinite(p.mb) && p.mb >= 0
          ? p.mb
          : defaults.mb,
      days:
        typeof p.days === "number" && Number.isFinite(p.days) && p.days >= 0
          ? p.days
          : 30,
      evict: p.evict !== false,
    };
  } catch {
    return { ...defaults };
  }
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
    const r = indexedDB.open("fork-audio-v5", 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("files", { keyPath: "key" });
      r.result.createObjectStore("chunks");
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error("cache blocked"));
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
  return blob;
}

// Alias index contains stable object keys, never signed URLs.
const aliasPrefix = "fork-audio-alias-v1:";
export function rememberForkAudio(alias: string, url: string, lively: boolean) {
  try {
    if (
      !(cachePrefs().enabled || cachePrefs().save) ||
      !/^https?:\/\//i.test(url)
    )
      return;
    const key = audioKey(url);
    if (key.includes("?")) return;
    localStorage.setItem(aliasPrefix + alias, JSON.stringify({ key, lively }));
  } catch {
    /* optional index */
  }
}
export function forgetForkAudio(alias: string) {
  try {
    localStorage.removeItem(aliasPrefix + alias);
  } catch {}
}
const preparedAudio = new Map<string, { key: string; failed: () => void }>();
export async function lookupForkAudio(
  alias: string,
  signal: AbortSignal,
  failed: () => void,
) {
  if (!cachePrefs().enabled || signal.aborted) return null;
  let db: IDBDatabase | undefined;
  try {
    const entry = JSON.parse(
      localStorage.getItem(aliasPrefix + alias) || "null",
    );
    if (!entry || typeof entry.key !== "string") return null;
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
      preparedAudio.set(url, { key: record.key, failed });
      pinAudio(record.key);
      return { url, usedLivelyVoice: Boolean(entry.lively) };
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

/** Independent streaming player: no Web Audio graph or full-file decode. */
export class ForkNativeAudioPlayer {
  readonly audio = new Audio();
  private source = "";
  private pending: Promise<this> | null = null;
  private buffering = false;
  private selecting: Promise<void> | null = null;
  private sourceGeneration = 0;
  private recoveryDownload: AbortController | null = null;
  private cacheTask: Promise<void> | null = null;
  private fallbackUrl = "";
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
      this.audio.src = this.localUrl;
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
      this.fallbackUrl = URL.createObjectURL(
        blob.type.startsWith("audio/")
          ? blob
          : new Blob([blob], { type: "audio/mpeg" }),
      );
      this.audio.src = this.fallbackUrl;
      return await this.waitForReady(generation);
    } catch (error) {
      if (!controller.signal.aborted)
        console.warn("[NativeAudio] recovery download failed", error);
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
        this.localUrl = URL.createObjectURL(new Blob(parts, { type }));
        if (this.video.paused || isSafari) this.useLocal();
        return;
      }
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
      if (this.video.paused || isSafari) this.useLocal();
    } catch (error) {
      if (!controller.signal.aborted)
        console.warn(
          "[AudioCache] download failed",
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
    this.audio.src = this.localUrl;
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
  ) {
    this.audio.preload = "auto";
    this.audio.muted = false;
    // Diagnostics: localStorage["fork-audio-debug"]="1" logs sync state;
    // localStorage["fork-audio-nopitch"]="1" disables pitch preservation.
    try {
      if (localStorage.getItem("fork-audio-nopitch") === "1") {
        const el = this.audio as HTMLAudioElement & {
          webkitPreservesPitch?: boolean;
        };
        el.preservesPitch = false;
        el.webkitPreservesPitch = false;
      }
      this.syncDebug = localStorage.getItem("fork-audio-debug") === "1";
    } catch {
      /* storage unavailable */
    }
    if (this.syncDebug)
      for (const event of [
        "play",
        "pause",
        "seeking",
        "seeked",
        "waiting",
        "stalled",
        "ratechange",
        "emptied",
      ])
        this.audio.addEventListener(event, () => this.logSync("audio:" + event));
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
          this.audio.src = this.source;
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
  private rateTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Safari leaves the <audio> element stuttering after a playbackRate change;
   * only reloading the source (what a pause/seek re-apply does) clears it.
   */
  private scheduleRateReload() {
    if (this.rateTimer) clearTimeout(this.rateTimer);
    const generation = this.sourceGeneration;
    this.rateTimer = setTimeout(() => {
      this.rateTimer = null;
      const a = this.audio;
      const src = a.getAttribute("src");
      if (generation !== this.sourceGeneration || !this.source || !src) return;
      a.pause();
      a.removeAttribute("src");
      a.load();
      a.src = src;
      a.playbackRate = this.video.playbackRate;
      this.lipSync("cache");
    }, 400);
  }
  private syncDebug = false;
  private lastSyncLog = 0;
  private logSync(tag: string) {
    const a = this.audio,
      v = this.video;
  }
private lastRateUpdate = 0;
lipSync(mode: string | false = false) {
    if (!this.source || this.selecting) return this;

    if (mode === "pause") this.useLocal();

    const v = this.video;
    const a = this.audio;

    if (mode === "waiting" || mode === "seeking") {
        this.buffering = true;
    }

    if (
        mode === "playing" ||
        mode === "seeked" ||
        mode === "play"
    ) {
        this.buffering = false;
    }

    // Принудительная синхронизация только при
    // перемотке или загрузке источника.
    if (
        a.readyState >= 1 &&
        Number.isFinite(v.currentTime) &&
        (mode === "seeked" || mode === "loadedmetadata")
    ) {
        try {
            a.currentTime = v.currentTime;
        } catch {}
    }

    const drift = v.currentTime - a.currentTime;
    const baseRate = v.playbackRate;

    const active =
        !v.paused &&
        !v.ended &&
        !v.seeking &&
        !a.seeking &&
        !a.paused &&
        a.readyState >= 2 &&
        !this.buffering;

    const correction =
        active &&
        Number.isFinite(drift) &&
        Math.abs(drift) > 0.15
            ? Math.max(-0.03, Math.min(0.03, drift * 0.1))
            : 0;

    const targetRate = baseRate * (1 + correction);

const now = performance.now();

if (
    mode === "ratechange" ||
    (
        now - this.lastRateUpdate >= 1000 &&
        (
            Math.abs(a.playbackRate - targetRate) > 0.015 ||
            (correction === 0 && a.playbackRate !== baseRate)
        )
    )
) {
    if (a.playbackRate !== targetRate) {
        a.playbackRate = targetRate;
        this.lastRateUpdate = now;
    }
}

    if (
        v.paused ||
        v.ended ||
        v.seeking ||
        this.buffering ||
        mode === "emptied"
    ) {
        a.pause();
    } else if (
        mode !== "timeupdate" &&
        mode !== "ratechange"
    ) {
        this.play().catch(() => {});
    }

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
      await this.audio.play();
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
    if (this.rateTimer) clearTimeout(this.rateTimer);
    this.rateTimer = null;
    this.sourceGeneration++;
    this.selecting = null;
    this.source = "";
    this.buffering = false;
    this.pending = null;
    this.audio.pause();
    this.audio.removeAttribute("src");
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
    this.audio.removeAttribute("src");
    this.audio.load();
    const generation = ++this.sourceGeneration;
    const prepared = preparedAudio.get(url);
    if (prepared) {
      preparedAudio.delete(url);
      this.pinnedKey = prepared.key;
      this.localUrl = url;
      this.offlineFailure = prepared.failed;
      this.audio.src = url;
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
        this.audio.src = local || url;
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
    return this.audio.volume;
  }
  set volume(value: number) {
    this.audio.volume = Math.max(0, Math.min(1, Number(value) || 0));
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
  audioContext: AudioContext | undefined = undefined;
  constructor({
    video,
    debug = false,
  }: { video: HTMLVideoElement; debug?: boolean }) {
    this.player = new ForkNativeAudioPlayer(video, debug);
  }
  async replaceVideo(video: HTMLVideoElement) {
    this.player.replaceVideo(video);
  }
  async init() {
    this.player.addVideoEvents();
    this.player.lipSync("play");
  }
}
