import { BaseHelper } from "./base.js";

export const UMP_RUNTIME_GLOBAL_KEY = "__VOT_UMP_CONFIG__";

const NON_UMP_INFRA_HOSTS = new Set([
  "api.browser.yandex.ru",
  "vot-worker.kload.workers.dev",
  "media-proxy.toil.cc",
]);

const RETRYABLE_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
const CAPABILITIES_TTL_MS = 5 * 60 * 1000;
const REGISTRATION_CACHE_LIMIT = 100;
const DEFAULT_REGISTRATION_CACHE_TTL_MS = 2 * 60 * 1000;

const capabilitiesCache = new Map();
const capabilitiesInFlight = new Map();
const registrationInFlight = new Map();
const registrationCache = new Map();

function isLoopbackHost(hostname) {
  const h = String(hostname || "").toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";
}

export function normalizeUmpOrigin(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed || trimmed.includes("\\")) return undefined;
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed.charCodeAt(i);
    if (c <= 31 || c === 127) return undefined;
  }
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    return undefined;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return undefined;
  }
  if (NON_UMP_INFRA_HOSTS.has(parsed.hostname.toLowerCase())) {
    return undefined;
  }
  const isHttps = parsed.protocol === "https:";
  const isLocalHttp =
    parsed.protocol === "http:" && isLoopbackHost(parsed.hostname);
  if (!isHttps && !isLocalHttp) {
    return undefined;
  }
  return parsed.origin;
}

function readGmStoredUmpOrigin() {
  try {
    if (typeof GM_getValue === "function") {
      const direct = normalizeUmpOrigin(GM_getValue("umpBaseUrl", ""));
      if (direct) return direct;
      const fromWorker = normalizeUmpOrigin(GM_getValue("proxyWorkerHost", ""));
      if (fromWorker) return fromWorker;
    }
  } catch {
    // Ignore storage read error
  }
  try {
    if (typeof localStorage !== "undefined") {
      const rawUmp = localStorage.getItem("umpBaseUrl");
      if (rawUmp) {
        const parsed = normalizeUmpOrigin(JSON.parse(rawUmp));
        if (parsed) return parsed;
      }
      const rawWorker = localStorage.getItem("proxyWorkerHost");
      if (rawWorker) {
        const parsed = normalizeUmpOrigin(JSON.parse(rawWorker));
        if (parsed) return parsed;
      }
    }
  } catch {
    // Ignore inaccessible localStorage
  }
  return undefined;
}

export function resolveUmpOrigin(opts = {}) {
  const fromOpts = normalizeUmpOrigin(opts?.umpBaseUrl || opts?.proxyOrigin);
  if (fromOpts) return fromOpts;

  const runtimeCfg = globalThis[UMP_RUNTIME_GLOBAL_KEY];
  if (runtimeCfg && typeof runtimeCfg === "object") {
    const fromRuntime = normalizeUmpOrigin(runtimeCfg.origin);
    if (fromRuntime) return fromRuntime;
  }

  if (typeof globalThis.VOT_UMP_BASE_URL === "string") {
    const fromGlobal = normalizeUmpOrigin(globalThis.VOT_UMP_BASE_URL);
    if (fromGlobal) return fromGlobal;
  }

  try {
    const env = globalThis.process?.env;
    const fromEnv = normalizeUmpOrigin(
      env?.VOT_UMP_BASE_URL || env?.UMP_BASE_URL,
    );
    if (fromEnv) return fromEnv;
  } catch {
    // Ignore browser env access
  }

  return readGmStoredUmpOrigin();
}

export function verifyUmpMediaUrl(mediaUrl, siteId, opts = {}) {
  if (typeof mediaUrl !== "string" || !mediaUrl || mediaUrl.includes("\\")) {
    return undefined;
  }
  const expectedOrigin = resolveUmpOrigin(opts);
  if (!expectedOrigin) return undefined;

  let parsed;
  try {
    parsed = new URL(mediaUrl);
  } catch {
    return undefined;
  }
  if (
    parsed.origin !== expectedOrigin ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    parsed.pathname.includes("..") ||
    /%2e|%2f|%5c/i.test(parsed.pathname)
  ) {
    return undefined;
  }
  const prefix = siteId ? `/media/${siteId}/` : "/media/";
  if (!parsed.pathname.startsWith(prefix)) {
    return undefined;
  }
  if (
    typeof opts.expectedPathname === "string" &&
    parsed.pathname !== opts.expectedPathname
  ) {
    return undefined;
  }
  if (
    opts.pathnamePattern instanceof RegExp &&
    !opts.pathnamePattern.test(parsed.pathname)
  ) {
    return undefined;
  }
  return parsed.href;
}

export function isUmpMediaUrl(value, siteId, opts = {}) {
  if (!value || typeof value !== "string") return false;
  try {
    const resolved =
      typeof location !== "undefined"
        ? new URL(value, location.href).href
        : value;
    return Boolean(verifyUmpMediaUrl(resolved, siteId, opts));
  } catch {
    return false;
  }
}

export function clearHelperUmpCaches() {
  capabilitiesCache.clear();
  capabilitiesInFlight.clear();
  registrationInFlight.clear();
  registrationCache.clear();
}

function sleepMs(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new Error("Aborted"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason || new Error("Aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function gmRequestSingle(
  url,
  { method = "GET", headers = {}, body, timeoutMs = 15000, signal },
) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new Error("Aborted"));
      return;
    }
    let handle;
    const onAbort = () => {
      try {
        handle?.abort?.();
      } catch {}
      reject(signal?.reason || new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const cleanup = () => signal?.removeEventListener("abort", onAbort);

    try {
      handle = GM_xmlhttpRequest({
        method,
        url,
        headers,
        data: body,
        timeout: timeoutMs,
        onload: (response) => {
          cleanup();
          resolve({
            status: response.status,
            responseText: String(response.responseText || ""),
          });
        },
        onerror: (err) => {
          cleanup();
          reject(
            new Error(`UMP network error${err?.error ? `: ${err.error}` : ""}`),
          );
        },
        ontimeout: () => {
          cleanup();
          const err = new Error(`UMP request timed out after ${timeoutMs}ms`);
          err.code = "ETIMEDOUT";
          reject(err);
        },
        onabort: () => {
          cleanup();
          reject(new Error("UMP request aborted"));
        },
      });
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

async function fetchRequestSingle(
  fetchImpl,
  url,
  { method = "GET", headers = {}, body, timeoutMs = 15000, signal },
) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const effectiveSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal;
  const res = await fetchImpl(url, {
    method,
    headers,
    body,
    timeout: timeoutMs,
    forceGmXhr: true,
    signal: effectiveSignal,
  });
  const responseText = await res.text();
  return {
    status: res.status,
    responseText,
  };
}

export async function umpHttpJson(url, options = {}) {
  const {
    method = "GET",
    headers = {},
    body,
    timeoutMs = 15000,
    retries = 2,
    baseDelayMs = 250,
    signal,
    transportFetch,
  } = options;

  const useGm = !transportFetch && typeof GM_xmlhttpRequest === "function";
  const fetchImpl =
    transportFetch || (typeof fetch === "function" ? fetch : null);
  if (!useGm && !fetchImpl) {
    throw new Error(
      "No HTTP transport (GM_xmlhttpRequest or fetch) available for UMP",
    );
  }

  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) {
      throw signal.reason || new Error("Aborted");
    }
    try {
      const raw = useGm
        ? await gmRequestSingle(url, {
            method,
            headers,
            body,
            timeoutMs,
            signal,
          })
        : await fetchRequestSingle(fetchImpl, url, {
            method,
            headers,
            body,
            timeoutMs,
            signal,
          });

      if (
        RETRYABLE_HTTP_STATUSES.has(raw.status) &&
        attempt < retries &&
        !signal?.aborted
      ) {
        const jitter = Math.floor(Math.random() * 75);
        await sleepMs(
          Math.min(3000, baseDelayMs * 2 ** attempt + jitter),
          signal,
        );
        continue;
      }

      let data = null;
      if (raw.responseText) {
        try {
          data = JSON.parse(raw.responseText);
        } catch {
          data = null;
        }
      }
      return {
        status: raw.status,
        data,
        responseText: raw.responseText,
      };
    } catch (error) {
      lastError = error;
      if (signal?.aborted || attempt === retries) {
        throw error;
      }
      const jitter = Math.floor(Math.random() * 75);
      await sleepMs(
        Math.min(3000, baseDelayMs * 2 ** attempt + jitter),
        signal,
      );
    }
  }
  throw lastError || new Error("UMP HTTP request failed");
}

export async function discoverUmpCapabilities(opts = {}) {
  const origin = resolveUmpOrigin(opts);
  if (!origin) return null;

  const now = Date.now();
  const cached = capabilitiesCache.get(origin);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  if (capabilitiesInFlight.has(origin)) {
    return await capabilitiesInFlight.get(origin);
  }

  const promise = (async () => {
    try {
      const res = await umpHttpJson(`${origin}/api/capabilities`, {
        method: "GET",
        headers: { Accept: "application/json" },
        timeoutMs: opts.timeoutMs || 8000,
        retries: opts.retries ?? 1,
        signal: opts.signal,
        transportFetch: opts.transportFetch,
      });
      if (
        res.status === 200 &&
        res.data?.ok === true &&
        Array.isArray(res.data.adapters)
      ) {
        capabilitiesCache.set(origin, {
          value: res.data,
          expiresAt: Date.now() + (opts.cacheTtlMs || CAPABILITIES_TTL_MS),
        });
        return res.data;
      }
      return null;
    } catch {
      return null;
    }
  })().finally(() => {
    capabilitiesInFlight.delete(origin);
  });

  capabilitiesInFlight.set(origin, promise);
  return await promise;
}

export async function getUmpAdapterCapability(siteId, opts = {}) {
  const caps = await discoverUmpCapabilities(opts);
  if (!caps || !Array.isArray(caps.adapters)) return null;
  const target = String(siteId || "").toLowerCase();
  return (
    caps.adapters.find((a) => String(a.id || "").toLowerCase() === target) ||
    null
  );
}

/**
 * Universal Helper -> UMP registration client.
 * Sends the standardized registration contract to `/api/media/register` with
 * fallback to site-specific registration when the universal route is incompatible,
 * single-flight deduplication, bounded caching, retries, and strict URL spoofing verification.
 */
export async function registerUmpMedia(request, opts = {}) {
  const origin = resolveUmpOrigin(opts);
  if (!origin) {
    console.warn(
      `[FORK][${request?.site || "ump"}] UMP server address is not configured in VOT settings`,
    );
    return undefined;
  }
  const site = String(request?.site || "").trim();
  if (!site) {
    throw new Error("registerUmpMedia requires a site identifier");
  }

  const cacheKey = request.cacheKey
    ? `${origin}::${site}::${request.cacheKey}`
    : null;

  if (cacheKey) {
    const cached = registrationCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.result;
    }
    if (registrationInFlight.has(cacheKey)) {
      return await registrationInFlight.get(cacheKey);
    }
  }

  const run = async () => {
    const payload = {
      site,
      ...(request.videoId !== undefined ? { videoId: request.videoId } : {}),
      ...(request.pageUrl ? { pageUrl: request.pageUrl } : {}),
      ...(request.mediaUrl ? { mediaUrl: request.mediaUrl } : {}),
      ...(request.manifestUrl ? { manifestUrl: request.manifestUrl } : {}),
      ...(request.url ? { url: request.url } : {}),
      ...(request.format ? { format: request.format } : {}),
      ...(Array.isArray(request.fallbacks) && request.fallbacks.length
        ? { fallbacks: request.fallbacks }
        : {}),
      ...(request.metadata ? { metadata: request.metadata } : {}),
      ...(request.extraFields ? request.extraFields : {}),
    };

    const reqOpts = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      timeoutMs: opts.timeoutMs || 15000,
      retries: opts.retries ?? 2,
      baseDelayMs: opts.baseDelayMs ?? 250,
      signal: opts.signal,
      transportFetch: opts.transportFetch,
    };

    const urlOptions = {
      ...opts,
      umpBaseUrl: origin,
      expectedPathname: request.expectedPathname,
      pathnamePattern: request.pathnamePattern,
    };
    const checkResponse = ({ status, data }) => {
      const ok = status >= 200 && status < 300;
      const url = ok && verifyUmpMediaUrl(data?.mediaUrl, site, urlOptions);
      const accepted =
        url &&
        (typeof request.validateResponse !== "function" ||
          request.validateResponse(data, url));
      return { ok, url, accepted };
    };

    let response = await umpHttpJson(`${origin}/api/media/register`, reqOpts);
    let checked = checkResponse(response);
    // A 404 can also describe this video on a v2 node. Keep the legacy fallback scoped to this request.
    const incompatible =
      request.legacyEndpoint &&
      (response.status === 400 ||
        response.status === 422 ||
        (checked.ok && !checked.accepted));
    if (response.status === 404 || incompatible) {
      const legacyPath = request.legacyEndpoint || `/api/${site}/register`;
      const legacyBody = request.legacyPayload || payload;
      response = await umpHttpJson(new URL(legacyPath, origin).href, {
        ...reqOpts,
        body: JSON.stringify(legacyBody),
      });
      checked = checkResponse(response);
    }

    if (!checked.ok || !response.data?.mediaUrl) {
      if (opts.throwOnError) {
        throw new Error(
          `${site} UMP registration HTTP ${response.status}: ${String(response.responseText || "").slice(0, 200)}`,
        );
      }
      console.warn(
        `[FORK][${site}] UMP registration failed (HTTP ${response.status})`,
        String(response.responseText || "").slice(0, 200),
      );
      return undefined;
    }

    if (!checked.url) {
      if (opts.throwOnError) {
        throw new Error(`Invalid or untrusted UMP media URL for ${site}`);
      }
      console.warn(
        `[FORK][${site}] Rejected untrusted UMP mediaUrl`,
        response.data.mediaUrl,
      );
      return undefined;
    }

    if (!checked.accepted) {
      if (opts.throwOnError) {
        throw new Error(
          `UMP registration response validation failed for ${site}`,
        );
      }
      return undefined;
    }

    const result = {
      mediaUrl: checked.url,
      data: response.data,
    };

    if (cacheKey) {
      while (registrationCache.size >= REGISTRATION_CACHE_LIMIT) {
        const oldestKey = registrationCache.keys().next().value;
        if (!oldestKey) break;
        registrationCache.delete(oldestKey);
      }
      registrationCache.set(cacheKey, {
        result,
        expiresAt:
          Date.now() + (opts.cacheTtlMs || DEFAULT_REGISTRATION_CACHE_TTL_MS),
      });
    }

    return result;
  };

  if (!cacheKey) {
    return await run();
  }

  const promise = run().finally(() => {
    if (registrationInFlight.get(cacheKey) === promise) {
      registrationInFlight.delete(cacheKey);
    }
  });
  registrationInFlight.set(cacheKey, promise);
  return await promise;
}

/**
 * Base class for site Helpers backed by Universal Media Proxy.
 * New sites only need to define `siteId`, `getVideoId(url)`, and `resolveUmpSource(videoId)`.
 */
export class UmpHelper extends BaseHelper {
  siteId = "";
  umpBaseUrl;
  umpTransportFetch;

  constructor(opts = {}) {
    super(opts);
    this.umpBaseUrl = opts?.umpBaseUrl || opts?.proxyOrigin;
    this.umpTransportFetch = opts?.umpTransportFetch ?? opts?.fetchFn;
  }

  getUmpOptions(overrides = {}) {
    return {
      umpBaseUrl: this.umpBaseUrl,
      transportFetch: this.umpTransportFetch,
      ...overrides,
    };
  }

  getUmpOrigin() {
    return resolveUmpOrigin(this.getUmpOptions());
  }

  isOwnUmpMediaUrl(value, siteId = this.siteId) {
    return isUmpMediaUrl(value, siteId, this.getUmpOptions());
  }

  async discoverUmpCapabilities(overrides = {}) {
    return await discoverUmpCapabilities(this.getUmpOptions(overrides));
  }

  async getAdapterCapability(siteId = this.siteId, overrides = {}) {
    return await getUmpAdapterCapability(siteId, this.getUmpOptions(overrides));
  }

  async registerUmp(request, overrides = {}) {
    const result = await registerUmpMedia(
      { site: this.siteId, ...request },
      this.getUmpOptions(overrides),
    );
    return result?.mediaUrl;
  }

  async registerUmpDetailed(request, overrides = {}) {
    return await registerUmpMedia(
      { site: this.siteId, ...request },
      this.getUmpOptions(overrides),
    );
  }

  /**
   * Override in declarative subclasses to return:
   * `{ videoId, pageUrl?, mediaUrl?, manifestUrl?, format?, fallbacks?, title?, duration?, isStream?, detectedLanguage? }`
   */
  async resolveUmpSource(_videoId) {
    return undefined;
  }

  async getVideoData(videoId) {
    if (!this.siteId) return undefined;
    const source = await this.resolveUmpSource(videoId);
    if (!source || !source.videoId) return undefined;

    const mediaUrl = await this.registerUmp({
      videoId: source.videoId,
      pageUrl: source.pageUrl,
      mediaUrl: source.mediaUrl,
      manifestUrl: source.manifestUrl,
      url: source.url,
      format: source.format,
      fallbacks: source.fallbacks,
      metadata: source.metadata,
      extraFields: source.extraFields,
      legacyEndpoint: source.legacyEndpoint,
      legacyPayload: source.legacyPayload,
      expectedPathname: source.expectedPathname,
      pathnamePattern: source.pathnamePattern,
      validateResponse: source.validateResponse,
      cacheKey:
        source.cacheKey ||
        `${source.videoId}:${source.manifestUrl || source.mediaUrl || source.pageUrl || ""}`,
    });
    if (!mediaUrl) return undefined;

    return {
      url: mediaUrl,
      videoId: source.votVideoId || source.videoId,
      host: this.service?.host || this.siteId,
      duration:
        Number.isFinite(source.duration) && source.duration > 0
          ? source.duration
          : undefined,
      isStream: Boolean(source.isStream),
      ...(source.title ? { title: source.title } : {}),
      ...(source.detectedLanguage
        ? { detectedLanguage: source.detectedLanguage }
        : {}),
      ...(source.subtitles ? { subtitles: source.subtitles } : {}),
    };
  }
}
