import {
  buildUmpEndpoints,
  getActiveUmpOrigin,
  parseCanonicalUmpMediaUrl,
} from "../config/umpConfig";
import { GM_fetch } from "../utils/gm";

export type UmpAdapterCapability = {
  id: string;
  domains: string[];
  mediaHosts: string[];
  formats: string[];
  range: boolean;
  head?: boolean;
  stableMedia: boolean;
  mediaTranslation: boolean;
  registration: {
    universal: boolean;
    requiresRegistration: boolean;
    modes: string[];
    legacyEndpoints: string[];
  };
  fallbacks?: string[];
};

export type UmpServerCapabilities = {
  ok: boolean;
  protocolVersion: string;
  origin: string;
  publicBaseUrl: string;
  endpoints: {
    health: string;
    capabilities: string;
    resolve: string;
    register: string;
    mediaPrefix: string;
    votPrefix: string | null;
    mediaTranslation?: string | null;
  };
  features: {
    formats: string[];
    range: boolean;
    head?: boolean;
    votEnvelope: boolean;
    universalRegistration: boolean;
    capabilityDiscovery?: boolean;
    ssrfProtection?: boolean;
    fallbacks?: string[];
  };
  adapters: UmpAdapterCapability[];
};

export type UmpMediaRegistrationRequest = {
  site: string;
  videoId: string;
  pageUrl?: string;
  mediaUrl?: string;
  manifestUrl?: string;
  url?: string;
  format?: "auto" | "mp4" | "m4a" | "hls" | "dash";
  fallbacks?: string[];
  metadata?: Record<string, unknown>;
  legacyPayload?: Record<string, unknown>;
  legacyEndpoint?: string;
};

export type UmpMediaRegistrationResult = {
  site: string;
  videoId?: string | null;
  format?: string;
  range?: boolean;
  expiresIn?: number;
  mediaUrl: string;
};

export type UmpClientOptions = {
  umpBaseUrl?: string | null;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  retries?: number;
  baseDelayMs?: number;
  signal?: AbortSignal;
  cacheTtlMs?: number;
};

const CAPABILITIES_TTL_MS = 5 * 60 * 1000;
const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

const capabilitiesCache = new Map<
  string,
  { value: UmpServerCapabilities; expiresAt: number }
>();
const capabilitiesInFlight = new Map<string, Promise<UmpServerCapabilities>>();

export function clearUmpCapabilitiesCache(): void {
  capabilitiesCache.clear();
  capabilitiesInFlight.clear();
}

function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Aborted"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchJsonWithRetry<T>(
  url: string,
  init: {
    method?: string;
    body?: string;
    headers?: Record<string, string>;
  },
  options: UmpClientOptions = {},
): Promise<{ status: number; data: T | null }> {
  const retries = Math.max(0, Math.min(4, options.retries ?? 2));
  const timeoutMs = Math.max(1000, options.timeoutMs ?? 12000);
  const baseDelayMs = Math.max(50, options.baseDelayMs ?? 250);
  const customFetch = options.fetchFn;

  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (options.signal?.aborted) {
      throw options.signal.reason ?? new Error("Request aborted");
    }

    try {
      const response = customFetch
        ? await customFetch(url, {
            method: init.method ?? "GET",
            headers: init.headers,
            body: init.body,
            signal: options.signal
              ? AbortSignal.any([
                  options.signal,
                  AbortSignal.timeout(timeoutMs),
                ])
              : AbortSignal.timeout(timeoutMs),
          })
        : await GM_fetch(url, {
            method: init.method ?? "GET",
            headers: init.headers,
            body: init.body,
            timeout: timeoutMs,
            signal: options.signal,
            forceGmXhr: true,
          });

      if (RETRYABLE_STATUSES.has(response.status) && attempt < retries) {
        const delay = Math.min(3000, baseDelayMs * 2 ** attempt);
        await waitMs(delay, options.signal);
        continue;
      }

      const text = await response.text();
      let parsed: T | null = null;
      if (text) {
        try {
          parsed = JSON.parse(text) as T;
        } catch {
          parsed = null;
        }
      }
      return { status: response.status, data: parsed };
    } catch (error) {
      lastError = error;
      if (options.signal?.aborted || attempt === retries) {
        throw error;
      }
      const delay = Math.min(3000, baseDelayMs * 2 ** attempt);
      await waitMs(delay, options.signal);
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("UMP network request failed");
}

export async function discoverUmpServerCapabilities(
  options: UmpClientOptions = {},
): Promise<UmpServerCapabilities> {
  const origin = getActiveUmpOrigin(options.umpBaseUrl);
  const endpoints = buildUmpEndpoints(origin);
  if (!endpoints) {
    throw new Error("UMP server address is not configured");
  }

  const now = Date.now();
  const cached = capabilitiesCache.get(endpoints.origin);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const pending = capabilitiesInFlight.get(endpoints.origin);
  if (pending) {
    return await pending;
  }

  const ttlMs = options.cacheTtlMs ?? CAPABILITIES_TTL_MS;
  const task = (async () => {
    const { status, data } = await fetchJsonWithRetry<UmpServerCapabilities>(
      endpoints.capabilitiesUrl,
      {
        method: "GET",
        headers: { Accept: "application/json" },
      },
      options,
    );

    if (
      status !== 200 ||
      !data ||
      data.ok !== true ||
      !Array.isArray(data.adapters)
    ) {
      throw new Error(`UMP capability discovery failed (HTTP ${status})`);
    }

    capabilitiesCache.set(endpoints.origin, {
      value: data,
      expiresAt: Date.now() + ttlMs,
    });
    return data;
  })().finally(() => {
    capabilitiesInFlight.delete(endpoints.origin);
  });

  capabilitiesInFlight.set(endpoints.origin, task);
  return await task;
}

export async function findUmpAdapterCapability(
  siteIdOrHostname: string,
  options: UmpClientOptions = {},
): Promise<UmpAdapterCapability | null> {
  const caps = await discoverUmpServerCapabilities(options);
  const needle = siteIdOrHostname.trim().toLowerCase();
  const byId = caps.adapters.find((a) => a.id.toLowerCase() === needle);
  if (byId) return byId;

  return (
    caps.adapters.find((a) =>
      a.domains.some((d) => needle === d || needle.endsWith(`.${d}`)),
    ) ?? null
  );
}

export async function registerMediaWithUmp(
  request: UmpMediaRegistrationRequest,
  options: UmpClientOptions = {},
): Promise<UmpMediaRegistrationResult> {
  const origin = getActiveUmpOrigin(options.umpBaseUrl);
  const endpoints = buildUmpEndpoints(origin);
  if (!endpoints) {
    throw new Error("UMP server address is not configured");
  }

  const site = String(request.site || "").trim();
  if (!site) {
    throw new Error("UMP registration requires a site identifier");
  }

  const universalBody: Record<string, unknown> = {
    site,
    videoId: request.videoId,
    ...(request.pageUrl ? { pageUrl: request.pageUrl } : {}),
    ...(request.mediaUrl ? { mediaUrl: request.mediaUrl } : {}),
    ...(request.manifestUrl ? { manifestUrl: request.manifestUrl } : {}),
    ...(request.url ? { url: request.url } : {}),
    ...(request.format ? { format: request.format } : {}),
    ...(request.fallbacks?.length ? { fallbacks: request.fallbacks } : {}),
    ...(request.metadata ? { metadata: request.metadata } : {}),
    ...(request.legacyPayload ? request.legacyPayload : {}),
  };

  let response = await fetchJsonWithRetry<UmpMediaRegistrationResult>(
    endpoints.registerUrl,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(universalBody),
    },
    options,
  );

  // Backward compatibility if connected to an older UMP node without /api/media/register
  if (response.status === 404) {
    const legacyPath = request.legacyEndpoint || `/api/${site}/register`;
    const legacyUrl = new URL(legacyPath, endpoints.origin).href;
    response = await fetchJsonWithRetry<UmpMediaRegistrationResult>(
      legacyUrl,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(request.legacyPayload ?? universalBody),
      },
      options,
    );
  }

  if (response.status !== 200 || !response.data?.mediaUrl) {
    throw new Error(
      `UMP media registration failed for ${site} (HTTP ${response.status})`,
    );
  }

  const verified = parseCanonicalUmpMediaUrl(response.data.mediaUrl, [
    endpoints.origin,
  ]);
  if (!verified || verified.siteId.toLowerCase() !== site.toLowerCase()) {
    throw new Error(
      `UMP returned untrusted or mismatched media URL for ${site}`,
    );
  }

  return {
    ...response.data,
    site,
    mediaUrl: verified.href,
  };
}
