import { proxyWorkerHost, workerHost } from "./config";
import {
  buildUmpEndpoints,
  deriveUmpOriginFromStorage,
  isNonUmpInfrastructureHost,
} from "./umpConfig";

export type ProxyPreset = "builtin" | "ump-media" | "ump-protobuf" | "custom";

export function normalizeProxyHost(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes("\\")) {
    throw new Error("Proxy address cannot be empty");
  }
  const url = new URL(
    /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`,
  );
  const isLoopbackHttp =
    url.protocol === "http:" &&
    (url.hostname === "localhost" ||
      url.hostname === "127.0.0.1" ||
      url.hostname === "[::1]");
  if (
    (url.protocol !== "https:" && !isLoopbackHttp) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "Proxy must be an HTTPS address without credentials, query or fragment",
    );
  }
  return `${url.host}${url.pathname.replace(/\/+$/, "")}`;
}

export function resolveProxyRouting(
  mode: number,
  preset: ProxyPreset,
  customHost?: string | null,
  umpBaseUrl?: string | null,
) {
  const umpOrigin = deriveUmpOriginFromStorage({
    umpBaseUrl,
    proxyWorkerHost: customHost,
    proxyServerPreset: preset,
  });
  const umpEndpoints = buildUmpEndpoints(umpOrigin);

  if (mode === 0 || preset === "ump-media") {
    return {
      host: workerHost,
      client: "direct" as const,
      umpOrigin: umpEndpoints?.origin,
    };
  }

  if (preset === "ump-protobuf") {
    if (umpEndpoints) {
      return {
        host: umpEndpoints.votHost,
        client: "envelope" as const,
        umpOrigin: umpEndpoints.origin,
      };
    }
    if (customHost && !isNonUmpInfrastructureHost(customHost)) {
      const normalized = normalizeProxyHost(customHost);
      const hostWithVot = normalized.endsWith("/vot")
        ? normalized
        : `${normalized}/vot`;
      return {
        host: hostWithVot,
        client: "envelope" as const,
        umpOrigin: buildUmpEndpoints(customHost)?.origin,
      };
    }
    console.warn(
      "[FORK][VOT routing] UMP address is not configured for ump-protobuf preset; falling back to builtin worker until UMP URL is set",
    );
    return {
      host: proxyWorkerHost,
      client: "worker" as const,
      umpOrigin: undefined,
    };
  }

  if (preset === "custom") {
    const rawCustom = String(customHost ?? "").trim();
    if (rawCustom) {
      return {
        host: normalizeProxyHost(rawCustom),
        client: "envelope" as const,
        umpOrigin: umpEndpoints?.origin,
      };
    }
    if (umpEndpoints) {
      return {
        host: umpEndpoints.votHost,
        client: "envelope" as const,
        umpOrigin: umpEndpoints.origin,
      };
    }
    console.warn(
      "[FORK][VOT routing] Custom proxy address is empty; falling back to builtin worker until proxy URL is set",
    );
    return {
      host: proxyWorkerHost,
      client: "worker" as const,
      umpOrigin: undefined,
    };
  }

  return {
    host: proxyWorkerHost,
    client: "worker" as const,
    umpOrigin: umpEndpoints?.origin,
  };
}
