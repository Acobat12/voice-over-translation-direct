/** Central generation policy. No runtime storage overrides or experimental results. */
export type BriefProvider = "gemini" | "alice";

export class ProviderInteractionError extends Error {}

export const AI_CONFIG = {
  briefOrder: ["gemini", "alice"] as readonly BriefProvider[],
  // Gemini map calls run in bounded parallel batches; strict 10,000 UTF-8 bytes per part.
  gemini: {
    enabled: true as boolean,
    inputBytes: 10_000,
    timeoutMs: 120_000,
    tokenTimeoutMs: 30_000,
    requestTimeoutMs: 60_000,
    maxTimeoutMs: 1_800_000,
  },
  // Alice uses one worker tab and processes chunks sequentially; strict 10,000 chars per part.
  alice: {
    enabled: true as boolean,
    inputChars: 10_000,
    timeoutMs: 480_000,
    maxTimeoutMs: 2_400_000,
  },
  retry: { attempts: 2, delayMs: 4_000 },
} as const;

export function abortError(): Error {
  return new DOMException("Summary request aborted", "AbortError");
}

export function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

export function abortableDelay(
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

export function isRetryable(error: unknown): boolean {
  if (error instanceof ProviderInteractionError) return false;
  const message = error instanceof Error ? error.message : String(error);
  if (
    /HTTP (?:400|401|403|404|429)\b|quota|captcha|rate.?limit|лимит/iu.test(
      message,
    )
  )
    return false;
  return /HTTP (?:408|5\d\d)\b|timeout|timed out|network|failed to fetch|empty (?:Gemini|Alice|AI) response|истекло ожидание|bridge port disconnected before response/iu.test(
    message,
  );
}

export async function runWithRetry<T>(
  run: () => Promise<T>,
  signal?: AbortSignal,
  policy: { attempts: number; delayMs: number } = AI_CONFIG.retry,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    checkAbort(signal);
    try {
      const result = await run();
      checkAbort(signal);
      return result;
    } catch (error) {
      checkAbort(signal);
      if (attempt >= policy.attempts || !isRetryable(error)) throw error;
      await abortableDelay(policy.delayMs, signal);
    }
  }
}

/** Enforce a deadline even when a transport does not honor its AbortSignal. */
export async function withDeadline<T>(
  run: (signal: AbortSignal) => Promise<T>,
  ms: number,
  parent?: AbortSignal,
): Promise<T> {
  checkAbort(parent);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: () => void = () => {};
  const guard = new Promise<never>((_, reject) => {
    abort = () => {
      controller.abort();
      reject(abortError());
    };
    parent?.addEventListener("abort", abort, { once: true });
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("Provider timeout"));
    }, ms);
  });
  try {
    return await Promise.race([
      Promise.resolve().then(() => run(controller.signal)),
      guard,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    parent?.removeEventListener("abort", abort);
  }
}

/** A provider must finish the whole summary before its result can be used. */
export async function generateWithProviders<T>(
  generate: (provider: BriefProvider, signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
  deadlineFor: (provider: BriefProvider) => number = (provider) =>
    AI_CONFIG[provider].timeoutMs,
  prepare?: (provider: BriefProvider, signal?: AbortSignal) => Promise<void>,
): Promise<{ result: T; provider: BriefProvider } | undefined> {
  let interactionError: ProviderInteractionError | undefined;
  for (const provider of AI_CONFIG.briefOrder) {
    checkAbort(signal);
    if (!AI_CONFIG[provider].enabled) continue;
    try {
      await prepare?.(provider, signal);
      const result = await withDeadline(
        (requestSignal) => generate(provider, requestSignal),
        deadlineFor(provider),
        signal,
      );
      return { result, provider };
    } catch (error) {
      checkAbort(signal);
      if (error instanceof ProviderInteractionError) interactionError = error;
      // Do not log prompts, credentials, response bodies or video URLs.
      const reason =
        error instanceof Error
          ? error.message
              .replace(/https?:\/\/\S+/giu, "[url]")
              .replace(/(?:AIza[\w-]{20,}|ya29\.[\w-]+)/gu, "[redacted]")
              .slice(0, 160)
          : "unknown error";
      console.warn(
        "[VOT Summary] Provider failed",
        provider,
        isRetryable(error) ? "transient" : "non-transient",
        reason,
      );
    }
  }
  if (interactionError) throw interactionError;
  return undefined;
}
