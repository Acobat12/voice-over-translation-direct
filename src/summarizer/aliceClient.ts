import { AI_CONFIG, checkAbort, ProviderInteractionError } from "./aiPipeline";
import { aliceStorage } from "./aliceStorage";
import { watchProviderJob } from "./providerJobEvents";
import {
  isFirefoxAndroid,
  type ProviderReadiness,
  providerActionMessage,
  saveProviderReadiness,
} from "./providerReadiness";
import { createProviderTab } from "./providerTabs";

type Job = {
  state: string;
  seq?: number;
  text?: string;
  error?: string;
  readiness?: ProviderReadiness;
};
const ALICE_READY_TIMEOUT_MS = 35_000;
const ALICE_SETUP_TIMEOUT_MS = 5 * 60_000;
const ALICE_SEND_TIMEOUT_MS = 48_000;
const ALICE_REPLY_TIMEOUT_MS = 310_000;

type AliceOptions = {
  active?: boolean;
  onSetup?: (state: ProviderReadiness) => void;
};

export async function withAliceSession<T>(
  run: (
    request: (prompt: string, signal?: AbortSignal) => Promise<string>,
  ) => Promise<T>,
  signal?: AbortSignal,
  options: AliceOptions = {},
): Promise<T> {
  checkAbort(signal);
  const id = crypto.randomUUID();
  const key = `vot-alice-worker-v1:${id}`;
  const tab = createProviderTab("alice", id);
  const events = await watchProviderJob(key, id);
  const mobile = isFirefoxAndroid();
  const active = options.active === true || mobile;
  const ru =
    !globalThis.navigator?.language || /^ru\b/iu.test(navigator.language);
  let seq = 0;
  let requesting = false;
  let opened = false;
  let lastTabStatusCheck = 0;
  let lastTabEventVersion = -1;

  const inspectTab = async () => {
    if (
      lastTabEventVersion === events.version &&
      Date.now() - lastTabStatusCheck < 1500
    )
      return undefined;
    lastTabEventVersion = events.version;
    lastTabStatusCheck = Date.now();
    const state = await tab.status();
    if (state.status === "closed") {
      throw new ProviderInteractionError(
        ru ? "Вкладка Алисы закрыта." : "The Alice tab was closed.",
      );
    }
    return state;
  };
  const wait = async (
    accept: (v: Job) => boolean,
    ms: number,
    error: string,
    workSignal?: AbortSignal,
  ): Promise<Job> => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      checkAbort(workSignal);
      const version = events.version;
      const value = await aliceStorage.get<Job>(key);
      if (value && accept(value)) return value;
      await inspectTab();
      await events.wait(version, 220, workSignal);
    }
    throw new ProviderInteractionError(error);
  };
  try {
    await aliceStorage.set(key, { state: "queued" });
    await tab.open(active);
    opened = true;
    console.info("[VOT Alice] tab opened", { active, mobile });
    const started = Date.now();
    let deadline = started + ALICE_READY_TIMEOUT_MS;
    let setup: ProviderReadiness | undefined;
    let focused = active;
    let resumed = false;
    let ready = false;
    while (Date.now() < deadline) {
      checkAbort(signal);
      const version = events.version;
      const entry = await aliceStorage.get<Job>(key);
      if (entry?.state === "error")
        throw new ProviderInteractionError(entry.error);
      if (entry?.state === "ready") {
        ready = true;
        break;
      }
      const state = await inspectTab();
      if (state?.status === "sign-in") resumed = false;
      if (state?.status === "service" && !state.hasJob && !resumed) {
        resumed = true;
        await tab.resume();
      }
      const required =
        state?.status === "sign-in" ? "sign-in" : entry?.readiness;
      if (required && required !== "ready" && required !== setup) {
        if (!setup) deadline = started + ALICE_SETUP_TIMEOUT_MS;
        setup = required;
        await saveProviderReadiness("alice", required);
        options.onSetup?.(required);
        console.info("[VOT Alice] setup required", {
          readiness: required,
          mobile,
        });
        if (!focused) {
          await tab.focus();
          focused = true;
        }
      }
      await events.wait(version, 250, signal);
    }
    if (!ready) {
      if (!setup) await saveProviderReadiness("alice", "connection-error");
      throw new ProviderInteractionError(
        setup
          ? providerActionMessage(setup, ru)
          : ru
            ? "Не удалось подготовить вкладку Алисы. Откройте настройки AI-провайдеров и проверьте доступ."
            : "Could not prepare the Alice tab. Check access in the AI provider settings.",
      );
    }
    return await run(async (prompt, requestSignal) => {
      const workSignal =
        signal && requestSignal
          ? AbortSignal.any([signal, requestSignal])
          : (signal ?? requestSignal);
      checkAbort(workSignal);
      if (requesting)
        throw new ProviderInteractionError("Alice requests must be sequential");
      if (!prompt.trim() || prompt.length > AI_CONFIG.alice.inputChars)
        throw new Error("Invalid Alice prompt length");
      requesting = true;
      try {
        const n = ++seq;
        await aliceStorage.set(key, { state: "request", seq: n, prompt });
        console.info("[VOT Alice] request queued", {
          seq: n,
          chars: prompt.length,
        });
        let value = await wait(
          (v) => v.seq === n && ["sent", "done", "error"].includes(v.state),
          ALICE_SEND_TIMEOUT_MS,
          ru
            ? "Алиса не подтвердила отправку. Проверьте вкладку или чат перед повтором."
            : "Alice did not confirm sending. Check the tab or chat before retrying.",
          workSignal,
        );
        if (value.state === "sent") {
          value = await wait(
            (v) => v.seq === n && ["done", "error"].includes(v.state),
            ALICE_REPLY_TIMEOUT_MS,
            ru
              ? "Алиса приняла сообщение, но не завершила ответ. Проверьте чат."
              : "Alice received the message but did not complete its reply. Check the chat.",
            workSignal,
          );
        }
        if (value.state !== "done" || !value.text?.trim())
          throw new ProviderInteractionError(
            value.error ||
              (ru
                ? "Алиса вернула пустой ответ."
                : "Alice returned an empty reply."),
          );
        return value.text;
      } finally {
        requesting = false;
      }
    });
  } finally {
    events.close();
    await aliceStorage.remove(key).catch(() => undefined);
    if (opened)
      await tab
        .close()
        .catch(() => console.warn("[VOT Alice] Tab cleanup failed"));
  }
}
