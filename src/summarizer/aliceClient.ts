import { aliceStorage } from "./aliceStorage";

// Dedicated userscript tab. No direct anonymous WebSocket or credential replay.
declare function GM_openInTab(
  url: string,
  options: { active: boolean; insert: boolean },
): { close(): void; closed?: boolean };
type Job = { state: string; seq?: number; text?: string; error?: string };
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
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
    console.info(
      "[VOT Alice] Background tab opened",
      native ? "native" : "userscript",
    );
    await wait((v) => v.state === "ready", 60000);
    return await run(async (prompt, requestSignal) => {
      check();
      if (requestSignal?.aborted) throw new Error("Alice aborted");
      if (prompt.length > 90000) throw new Error("Alice prompt too long");
      const n = ++seq;
      await aliceStorage.set(key, { state: "request", seq: n, prompt });
      const v = await wait(
        (v) => v.seq === n && (v.state === "done" || v.state === "error"),
        410000,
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
      console.info("[VOT Alice] Session ended");
    }
  }
}
