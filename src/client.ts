import { YandexSessionProtobuf } from "@vot.js/core";
import { VOTJSError } from "@vot.js/core/client";
import type { ClientResponse as CoreClientResponse } from "@vot.js/core/types/client";
import ExtVOTClient, { VOTWorkerClient } from "@vot.js/ext/client";
import { getSignature, getUUID } from "@vot.js/shared/secure";
import type { SessionModule } from "@vot.js/shared/types/secure";

import {
  getActiveUmpOrigin,
  isCanonicalUmpMediaUrl,
  isNonUmpInfrastructureHost,
  normalizeUmpOrigin,
} from "./config/umpConfig";
import { isAbortError, makeAbortError } from "./utils/errors";

type ClientResponse<T = ArrayBuffer> = CoreClientResponse<T> & {
  status?: number;
  headers?: Record<string, string>;
  responseText?: string;
  responseJson?: unknown;
  errorCode?: string;
  errorMessage?: string;
};

export type ForkVOTClientOpts = ConstructorParameters<
  typeof ExtVOTClient<string>
>[0] & {
  umpOrigin?: string | null;
  maxRetries?: number;
  retryDelayMs?: number;
};

const RETRYABLE_HTTP_STATUSES = new Set([408, 425, 429, 502, 503, 504]);

function getResponseHeadersObject(
  headers: Headers,
): Record<string, string> | undefined {
  try {
    return Object.fromEntries(headers.entries());
  } catch {
    return undefined;
  }
}

function parseJsonText(text: string | undefined): unknown {
  if (!text) {
    return undefined;
  }

  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function buildBinaryResponseResult<T = ArrayBuffer>(
  res: Response,
): Promise<ClientResponse<T>> {
  const responseTextPromise = res
    .clone()
    .text()
    .catch(() => undefined);
  const data = (await res.arrayBuffer()) as T;
  const responseText = await responseTextPromise;

  return {
    success: res.status === 200,
    status: res.status,
    headers: getResponseHeadersObject(res.headers),
    responseText,
    responseJson: parseJsonText(responseText),
    data,
  };
}

function buildRequestErrorResult<T>(error: unknown): ClientResponse<T> {
  const err = error as {
    name?: unknown;
    message?: unknown;
  };

  return {
    success: false,
    status: undefined,
    headers: undefined,
    responseText: undefined,
    responseJson: undefined,
    errorCode: typeof err?.name === "string" ? err.name : undefined,
    errorMessage:
      typeof err?.message === "string" ? err.message : String(error ?? ""),
    data: typeof err?.message === "string" ? err.message : String(error ?? ""),
  };
}

function waitWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(makeAbortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export default class VOTClient extends ExtVOTClient<string> {
  protected configuredUmpOrigin?: string;
  protected maxRetries: number;
  protected retryDelayMs: number;

  constructor(opts?: ForkVOTClientOpts) {
    super(opts);
    this.configuredUmpOrigin = normalizeUmpOrigin(opts?.umpOrigin);
    this.maxRetries = Math.max(0, Math.min(3, opts?.maxRetries ?? 1));
    this.retryDelayMs = Math.max(50, opts?.retryDelayMs ?? 250);
  }

  protected getTrustedUmpOrigins(): string[] {
    const origins = new Set<string>();
    if (this.configuredUmpOrigin) {
      origins.add(this.configuredUmpOrigin);
    }

    const hostCandidate = `${this.schema}://${this.host}`;
    if (!isNonUmpInfrastructureHost(hostCandidate)) {
      const fromClientHost = normalizeUmpOrigin(hostCandidate);
      if (fromClientHost) {
        origins.add(fromClientHost);
      }
    }

    const activeRuntime = getActiveUmpOrigin();
    if (activeRuntime) {
      origins.add(activeRuntime);
    }

    return [...origins];
  }

  override isCustomLink(url: string): boolean {
    if (isCanonicalUmpMediaUrl(url, this.getTrustedUmpOrigins())) {
      return false;
    }

    return super.isCustomLink(url);
  }

  override async request<T = ArrayBuffer>(
    path: string,
    body: Uint8Array,
    headers: Record<string, string> = {},
    method = "POST",
  ): Promise<CoreClientResponse<T>> {
    const signal = (this.fetchOpts as { signal?: AbortSignal } | undefined)
      ?.signal;
    const targetUrl = `${this.schema}://${this.host}${path}`;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const options = this.getOpts(new Blob([body.slice()]), headers, method);
      try {
        const res = await this.fetch(targetUrl, options);
        if (
          RETRYABLE_HTTP_STATUSES.has(res.status) &&
          attempt < this.maxRetries &&
          !signal?.aborted
        ) {
          await waitWithSignal(this.retryDelayMs * 2 ** attempt, signal);
          continue;
        }
        return await buildBinaryResponseResult<T>(res);
      } catch (error) {
        if (isAbortError(error) || signal?.aborted) {
          throw makeAbortError();
        }
        if (attempt < this.maxRetries) {
          await waitWithSignal(this.retryDelayMs * 2 ** attempt, signal);
          continue;
        }

        console.error("[FORK] request failed:", error);
        return buildRequestErrorResult<T>(error);
      }
    }

    return buildRequestErrorResult<T>(new Error("Request retries exhausted"));
  }

  override async createSession(module: SessionModule) {
    const uuid = getUUID();
    const body = YandexSessionProtobuf.encodeSessionRequest(uuid, module);
    const res = await this.request("/session/create", body, {
      "Vtrans-Signature": await getSignature(body),
    });

    if (!res.success) {
      console.error("[FORK] createSession failed:", res);
      throw new VOTJSError("Failed to request create session", res);
    }

    const sessionResponse = YandexSessionProtobuf.decodeSessionResponse(
      res.data as ArrayBuffer,
    );

    return {
      ...sessionResponse,
      uuid,
    };
  }
}

export { VOTWorkerClient };
