import { m3u8ProxyHost, proxyWorkerHost, workerHost } from "./config";

export const UMP_RUNTIME_GLOBAL_KEY = "__VOT_UMP_CONFIG__";

export type RuntimeUmpConfig = {
  origin: string;
  mediaHost: string;
  votHost: string;
  updatedAt: number;
};

export type UmpEndpoints = {
  origin: string;
  mediaHost: string;
  votHost: string;
  votBaseUrl: string;
  capabilitiesUrl: string;
  registerUrl: string;
  resolveUrl: string;
  healthUrl: string;
};

export type UmpStorageSettingsLike = {
  umpBaseUrl?: string | null;
  proxyWorkerHost?: string | null;
  proxyServerPreset?: string | null;
};

const CANONICAL_UMP_MEDIA_PATH_RE =
  /^\/media\/([a-z0-9][a-z0-9_-]{0,40})\/[A-Za-z0-9._~/%-]+$/i;

function isLocalLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "[::1]" ||
    lower === "::1"
  );
}

function getBuiltinNonUmpHosts(): Set<string> {
  const set = new Set<string>();
  for (const candidate of [workerHost, proxyWorkerHost, m3u8ProxyHost]) {
    try {
      const parsed = new URL(
        /^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`,
      );
      set.add(parsed.hostname.toLowerCase());
    } catch {
      // Ignore malformed config entry
    }
  }
  return set;
}

export function isNonUmpInfrastructureHost(hostOrUrl?: string | null): boolean {
  if (!hostOrUrl) return false;
  try {
    const trimmed = String(hostOrUrl).trim();
    if (!trimmed) return false;
    const parsed = new URL(
      /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`,
    );
    return getBuiltinNonUmpHosts().has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function normalizeUmpOrigin(
  raw?: string | null,
  options: { allowHttpLocalhost?: boolean } = {},
): string | undefined {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed || trimmed.includes("\\")) {
    return undefined;
  }
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 31 || code === 127) return undefined;
  }

  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return undefined;
  }

  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return undefined;
  }

  const allowHttpLocal = options.allowHttpLocalhost !== false;
  const isHttps = parsed.protocol === "https:";
  const isAllowedHttp =
    allowHttpLocal &&
    parsed.protocol === "http:" &&
    isLocalLoopbackHostname(parsed.hostname);

  if (!isHttps && !isAllowedHttp) {
    return undefined;
  }

  return parsed.origin;
}

function getEnvironmentUmpOrigin(): string | undefined {
  const scope = globalThis as Record<string, unknown>;
  const globalCandidate =
    typeof scope.VOT_UMP_BASE_URL === "string"
      ? scope.VOT_UMP_BASE_URL
      : undefined;
  if (globalCandidate) {
    const normalized = normalizeUmpOrigin(globalCandidate);
    if (normalized) return normalized;
  }

  try {
    const viteEnv = (
      import.meta as unknown as { env?: Record<string, unknown> }
    )?.env;
    const envVal =
      typeof viteEnv?.VITE_UMP_BASE_URL === "string"
        ? viteEnv.VITE_UMP_BASE_URL
        : undefined;
    if (envVal) {
      const normalized = normalizeUmpOrigin(envVal);
      if (normalized) return normalized;
    }
  } catch {
    // Ignore non-Vite runtime
  }

  try {
    const proc = (
      globalThis as unknown as {
        process?: { env?: Record<string, string | undefined> };
      }
    ).process;
    const procUrl = proc?.env?.VOT_UMP_BASE_URL || proc?.env?.UMP_BASE_URL;
    if (procUrl) {
      const normalized = normalizeUmpOrigin(procUrl);
      if (normalized) return normalized;
    }
  } catch {
    // Ignore browser contexts without process
  }

  return undefined;
}

export function deriveUmpOriginFromStorage(
  data?: UmpStorageSettingsLike | null,
): string | undefined {
  const explicit = normalizeUmpOrigin(data?.umpBaseUrl);
  if (explicit) {
    return explicit;
  }

  const workerCandidate = String(data?.proxyWorkerHost ?? "").trim();
  if (workerCandidate && !isNonUmpInfrastructureHost(workerCandidate)) {
    const fromWorker = normalizeUmpOrigin(workerCandidate);
    if (fromWorker) {
      return fromWorker;
    }
  }

  return getEnvironmentUmpOrigin();
}

export function buildUmpEndpoints(
  originOrInput?: string | null,
): UmpEndpoints | null {
  const origin = normalizeUmpOrigin(originOrInput);
  if (!origin) return null;

  const parsed = new URL(origin);
  const mediaHost = parsed.host;
  const votHost = `${parsed.host}/vot`;

  return {
    origin,
    mediaHost,
    votHost,
    votBaseUrl: `${origin}/vot`,
    capabilitiesUrl: `${origin}/api/capabilities`,
    registerUrl: `${origin}/api/media/register`,
    resolveUrl: `${origin}/api/resolve`,
    healthUrl: `${origin}/health`,
  };
}

export function syncRuntimeUmpConfig(
  data?: UmpStorageSettingsLike | null,
): RuntimeUmpConfig | null {
  const scope = globalThis as Record<string, unknown>;
  const origin = deriveUmpOriginFromStorage(data);
  const endpoints = buildUmpEndpoints(origin);

  if (!endpoints) {
    scope[UMP_RUNTIME_GLOBAL_KEY] = null;
    return null;
  }

  const runtimeConfig: RuntimeUmpConfig = {
    origin: endpoints.origin,
    mediaHost: endpoints.mediaHost,
    votHost: endpoints.votHost,
    updatedAt: Date.now(),
  };
  scope[UMP_RUNTIME_GLOBAL_KEY] = runtimeConfig;
  return runtimeConfig;
}

export function getRuntimeUmpConfig(): RuntimeUmpConfig | null {
  const scope = globalThis as Record<string, unknown>;
  const candidate = scope[UMP_RUNTIME_GLOBAL_KEY];
  if (!candidate || typeof candidate !== "object") {
    return null;
  }
  const record = candidate as Record<string, unknown>;
  const origin = normalizeUmpOrigin(
    typeof record.origin === "string" ? record.origin : undefined,
  );
  if (!origin) return null;
  const endpoints = buildUmpEndpoints(origin);
  if (!endpoints) return null;

  return {
    origin: endpoints.origin,
    mediaHost: endpoints.mediaHost,
    votHost: endpoints.votHost,
    updatedAt:
      typeof record.updatedAt === "number" ? record.updatedAt : Date.now(),
  };
}

export function getActiveUmpOrigin(
  explicitOrigin?: string | null,
): string | undefined {
  const normalizedExplicit =
    explicitOrigin && !isNonUmpInfrastructureHost(explicitOrigin)
      ? normalizeUmpOrigin(explicitOrigin)
      : undefined;
  if (normalizedExplicit) {
    return normalizedExplicit;
  }

  const runtime = getRuntimeUmpConfig();
  if (runtime?.origin) {
    return runtime.origin;
  }

  return getEnvironmentUmpOrigin();
}

export type ParsedCanonicalUmpMediaUrl = {
  origin: string;
  siteId: string;
  pathname: string;
  href: string;
};

export function parseCanonicalUmpMediaUrl(
  url: string,
  allowedOrigins?: ReadonlyArray<string | null | undefined>,
): ParsedCanonicalUmpMediaUrl | null {
  if (!url || typeof url !== "string" || url.includes("\\")) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return null;
  }

  if (
    parsed.protocol !== "https:" &&
    !(parsed.protocol === "http:" && isLocalLoopbackHostname(parsed.hostname))
  ) {
    return null;
  }

  if (parsed.pathname.includes("..") || /%2e|%2f|%5c/i.test(parsed.pathname)) {
    return null;
  }

  const pathMatch = CANONICAL_UMP_MEDIA_PATH_RE.exec(parsed.pathname);
  if (!pathMatch) {
    return null;
  }

  const candidateOrigins = new Set<string>();
  if (Array.isArray(allowedOrigins)) {
    for (const rawOrigin of allowedOrigins) {
      if (!rawOrigin || isNonUmpInfrastructureHost(rawOrigin)) continue;
      const normalized = normalizeUmpOrigin(rawOrigin);
      if (normalized) candidateOrigins.add(normalized);
    }
  }
  const activeOrigin = getActiveUmpOrigin();
  if (activeOrigin) {
    candidateOrigins.add(activeOrigin);
  }

  if (!candidateOrigins.size || !candidateOrigins.has(parsed.origin)) {
    return null;
  }

  return {
    origin: parsed.origin,
    siteId: pathMatch[1],
    pathname: parsed.pathname,
    href: parsed.href,
  };
}

export function isCanonicalUmpMediaUrl(
  url: string,
  allowedOrigins?: string | null | ReadonlyArray<string | null | undefined>,
): boolean {
  const list = Array.isArray(allowedOrigins)
    ? allowedOrigins
    : [allowedOrigins];
  return parseCanonicalUmpMediaUrl(url, list) !== null;
}
