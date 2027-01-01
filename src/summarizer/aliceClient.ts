import { AI_CONFIG } from "./aiPipeline";
import { aliceStorage } from "./aliceStorage";

// Dedicated userscript tab. No direct anonymous WebSocket or credential replay.
declare function GM_openInTab(
  url: string,
  options: { active: boolean; insert: boolean },
): { close(): void; closed?: boolean };
type Job = { state: string; seq?: number; text?: string; error?: string };
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

// The worker waits up to 300 s for Alice's final streaming frame. Keep the
// client poll alive slightly longer so storage propagation cannot win a race.
const ALICE_READY_TIMEOUT_MS = 60_000;
const ALICE_REQUEST_TIMEOUT_MS = 310_000;
export async function withAliceSession<T>(
  run: (
    request: (prompt: string, signal?: AbortSignal) => Promise<string>,
  ) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) throw new Error("Alice aborted");
  const native = (globalThis as any).__votAliceTabs as
    | { open(id: string): Promise<void>; close(id: string): Promise<void> }
    | undefined;
  if (!native && typeof GM_openInTab !== "function")
    throw new Error("Alice tab API unavailable");
  const id = crypto.randomUUID(),
    key = `vot-alice-worker-v1:${id}`;
  let tab: ReturnType<typeof GM_openInTab> | undefined;
  let seq = 0;
  const check = () => {
    if (signal?.aborted || tab?.closed)
      throw new Error("Alice aborted or tab closed");
  };
  const wait = async (
    accept: (v: Job) => boolean,
    ms: number,
    requestSignal?: AbortSignal,
  ): Promise<Job> => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      check();
      if (requestSignal?.aborted) throw new Error("Alice aborted");
      const v = await aliceStorage.get<Job>(key);
      if (v && accept(v)) return v;
      await sleep(250);
    }
    throw new Error("Alice background timeout");
  };
  try {
    await aliceStorage.set(key, { state: "queued", created: Date.now() });
    if (native) await native.open(id);
    else
      tab = GM_openInTab(`https://alice.yandex.ru/#votjob=${id}`, {
        active: false,
        insert: true,
      });
    await wait((v) => v.state === "ready", ALICE_READY_TIMEOUT_MS);
    return await run(async (prompt, requestSignal) => {
      check();
      if (requestSignal?.aborted) throw new Error("Alice aborted");
      if (prompt.length > AI_CONFIG.alice.inputChars)
        throw new Error(
          `Alice prompt exceeds ${AI_CONFIG.alice.inputChars} chars (${prompt.length})`,
        );
      const n = ++seq;
      await aliceStorage.set(key, { state: "request", seq: n, prompt });
      const v = await wait(
        (v) => v.seq === n && (v.state === "done" || v.state === "error"),
        ALICE_REQUEST_TIMEOUT_MS,
        requestSignal,
      );
      if (v.state !== "done" || !v.text?.trim())
        throw new Error(v.error || "Empty Alice response");
      return v.text;
    });
  } finally {
    try {
      await aliceStorage.remove(key);
    } finally {
      if (native)
        await native
          .close(id)
          .catch(() => console.warn("[VOT Alice] Tab cleanup failed"));
      else tab?.close();
    }
  }
}
