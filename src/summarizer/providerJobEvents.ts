import { abortError, checkAbort } from "./aiPipeline";

export async function watchProviderJob(key: string, job: string) {
  const subscribe = (
    globalThis as {
      __votWatchAIJob?: (
        key: string,
        notify: () => void,
      ) => Promise<() => void>;
    }
  ).__votWatchAIJob;
  let version = 0;
  const wakeups = new Set<() => void>();
  const notify = () => {
    version++;
    for (const wake of wakeups) wake();
  };
  const stops = subscribe
    ? await Promise.all(
        [key, `vot-ai-provider-navigation-v1:${job}`].map((item) =>
          subscribe(item, notify).catch(() => undefined),
        ),
      )
    : [];

  return {
    get version() {
      return version;
    },
    async wait(since: number, ms: number, signal?: AbortSignal): Promise<void> {
      checkAbort(signal);
      if (since !== version) return;
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          cleanup();
          reject(abortError());
        };
        const wake = () => {
          cleanup();
          resolve();
        };
        const timer = setTimeout(wake, ms);
        function cleanup() {
          wakeups.delete(wake);
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
        }
        wakeups.add(wake);
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
      });
    },
    close() {
      for (const stop of stops) stop?.();
    },
  };
}
