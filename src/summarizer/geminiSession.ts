import { GM_fetch } from "../utils/gm";
import {
  AI_CONFIG,
  abortableDelay,
  checkAbort,
  ProviderInteractionError,
} from "./aiPipeline";
import { aliceStorage } from "./aliceStorage";
import { watchProviderJob } from "./providerJobEvents";
import {
  detectProviderDocument,
  detectProviderHtml,
  type ProviderReadiness,
  providerActionMessage,
  providerAddressState,
  saveProviderReadiness,
} from "./providerReadiness";
import { createProviderTab, type ProviderTabStatus } from "./providerTabs";

const WEB_URL = "https://gemini.google.com/app";
const TOKEN_TTL = 10 * 60_000;
const SETUP_TIMEOUT = 5 * 60_000;
const SETUP_KEY = "vot-gemini-setup-v1:";
const BUILD_FALLBACK = "boq_assistant-bard-web-server_20261201.00_p0";

export type GeminiWebSession = {
  at: string;
  bl: string;
  readiness?: ProviderReadiness;
};
export type SetupObserver = (state: ProviderReadiness) => void;
let cached: (GeminiWebSession & { expiresAt: number }) | undefined;
let pending: Promise<GeminiWebSession> | undefined;
let setupInFlight:
  | {
      controller: AbortController;
      promise: Promise<GeminiWebSession>;
      listeners: Set<SetupObserver>;
      state: ProviderReadiness;
      waiters: number;
    }
  | undefined;

export function clearGeminiWebSession(): void {
  cached = undefined;
}

export async function fetchGeminiWebSession(
  signal?: AbortSignal,
  refresh = false,
): Promise<GeminiWebSession> {
  if (!refresh && cached && cached.expiresAt > Date.now()) return cached;
  if (!refresh && pending) return pending;
  const task = (async () => {
    const response = await GM_fetch(WEB_URL, {
      method: "GET",
      headers: { Accept: "text/html,application/xhtml+xml" },
      forceGmXhr: true,
      timeout: AI_CONFIG.gemini.tokenTimeoutMs,
      signal,
    });
    const address = providerAddressState("gemini", response.url);
    if (!address && !response.ok && response.status !== 401)
      throw new Error(`Gemini Web GET HTTP ${response.status}`);
    const html = response.ok && !address ? await response.text() : "";
    const at = /"SNlM0e":"([^"]+)"/.exec(html)?.[1] ?? "";
    const bl = /"cfb2h":"([^"]+)"/.exec(html)?.[1] ?? BUILD_FALLBACK;
    const readiness =
      address ??
      (response.status === 401
        ? "sign-in"
        : detectProviderHtml("gemini", response.url, html, Boolean(at)));
    const session = { at, bl, readiness };
    if (readiness === "ready" || !readiness)
      cached = { ...session, expiresAt: Date.now() + TOKEN_TTL };
    return session;
  })();
  pending = task;
  try {
    return await task;
  } finally {
    if (pending === task) pending = undefined;
  }
}

export function canResumeGeminiSetup(
  required: ProviderReadiness,
  tab: ProviderTabStatus | undefined,
  page: ProviderReadiness | undefined,
  session: ProviderReadiness | undefined,
): boolean {
  if (
    tab === "consent" ||
    tab === "sign-in" ||
    tab === "closed" ||
    tab === "other"
  )
    return false;
  if (
    page === "consent" ||
    page === "activation" ||
    session === "consent" ||
    session === "activation"
  )
    return false;
  if (
    ((required === "activation" || required === "connection-error") &&
      page !== "ready") ||
    (required === "sign-in" && page === "sign-in")
  )
    return false;
  return (
    session === "ready" ||
    (required === "consent" &&
      page === "ready" &&
      (session === "sign-in" || session === undefined))
  );
}

async function waitForGeminiSetup(
  required: ProviderReadiness,
  signal: AbortSignal,
  notify: SetupObserver,
): Promise<GeminiWebSession> {
  const id = crypto.randomUUID();
  const key = SETUP_KEY + id;
  const tab = createProviderTab("gemini", id);
  const events = await watchProviderJob(key, id);
  let opened = false;
  let resumed = false;
  const ru =
    !globalThis.navigator?.language || /^ru\b/iu.test(navigator.language);
  const start = Date.now();
  let lastState = required;
  try {
    await aliceStorage.set(key, { state: "queued" });
    await tab.open(true);
    opened = true;
    console.info("[VOT Gemini] setup tab opened", { readiness: required });
    await saveProviderReadiness("gemini", required);
    while (Date.now() - start < SETUP_TIMEOUT) {
      checkAbort(signal);
      const version = events.version;
      const { status, hasJob } = await tab.status();
      if (status === "closed")
        throw new ProviderInteractionError(
          ru
            ? "Вкладка настройки Gemini закрыта."
            : "The Gemini setup tab was closed.",
        );
      const entry = await aliceStorage.get<{ readiness?: ProviderReadiness }>(
        key,
      );
      if (status === "consent" || status === "sign-in") resumed = false;
      if (status === "service" && !hasJob && !resumed) {
        resumed = true;
        await tab.resume();
      }
      const needsAction =
        status === "consent" || status === "sign-in"
          ? status
          : entry?.readiness;
      if (needsAction && needsAction !== "ready" && needsAction !== lastState) {
        lastState = needsAction;
        if (needsAction === "consent") required = "consent";
        await saveProviderReadiness("gemini", needsAction);
        notify(needsAction);
        console.info("[VOT Gemini] setup stage", { readiness: needsAction });
      }
      if (status !== "consent" && status !== "sign-in") {
        const probeSignal = AbortSignal.any([
          signal,
          AbortSignal.timeout(6000),
        ]);
        const session = await fetchGeminiWebSession(probeSignal, true).catch(
          () => undefined,
        );
        if (
          session?.readiness === "consent" ||
          session?.readiness === "activation"
        ) {
          if (session.readiness === "consent") required = "consent";
          if (session.readiness !== lastState) {
            lastState = session.readiness;
            await saveProviderReadiness("gemini", lastState);
            notify(lastState);
          }
        }
        if (
          session &&
          canResumeGeminiSetup(
            required,
            status,
            entry?.readiness,
            session.readiness,
          )
        ) {
          await saveProviderReadiness("gemini", "ready");
          console.info("[VOT Gemini] setup complete", { readiness: "ready" });
          return session;
        }
      }
      await events.wait(version, 1800, signal);
    }
    throw new ProviderInteractionError(
      (ru
        ? "Настройка Gemini не завершена. "
        : "Gemini setup was not completed. ") +
        providerActionMessage(lastState, ru).replace(
          / (?:Пересказ продолжится автоматически\.|The summary will resume automatically\.)$/u,
          "",
        ),
    );
  } finally {
    events.close();
    await aliceStorage.remove(key).catch(() => undefined);
    if (opened)
      await tab
        .close()
        .catch(() => console.warn("[VOT Gemini] Tab cleanup failed"));
  }
}

export async function setupGemini(
  required: ProviderReadiness,
  signal?: AbortSignal,
  onSetup?: SetupObserver,
): Promise<GeminiWebSession> {
  checkAbort(signal);
  if (!setupInFlight || setupInFlight.controller.signal.aborted) {
    const controller = new AbortController();
    const listeners = new Set<SetupObserver>();
    const job = {
      controller,
      listeners,
      state: required,
      waiters: 0,
      promise: Promise.resolve({ at: "", bl: "" } as GeminiWebSession),
    };
    job.promise = waitForGeminiSetup(required, controller.signal, (state) => {
      job.state = state;
      for (const listener of listeners) listener(state);
    }).finally(() => {
      if (setupInFlight === job) setupInFlight = undefined;
    });
    setupInFlight = job;
  }
  const job = setupInFlight;
  job.waiters++;
  if (onSetup) {
    job.listeners.add(onSetup);
    onSetup(job.state);
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    if (signal?.aborted) abort();
    return await Promise.race([
      job.promise,
      abortableDelay(SETUP_TIMEOUT + 10_000, controller.signal).then(() => {
        throw new ProviderInteractionError("Gemini setup timed out");
      }),
    ]);
  } finally {
    controller.abort();
    signal?.removeEventListener("abort", abort);
    if (onSetup) job.listeners.delete(onSetup);
    if (--job.waiters === 0) job.controller.abort();
  }
}

export async function prepareGemini(
  signal?: AbortSignal,
  onSetup?: SetupObserver,
): Promise<GeminiWebSession> {
  const session = await fetchGeminiWebSession(signal);
  if (session.readiness === "consent" || session.readiness === "activation") {
    return await setupGemini(session.readiness, signal, onSetup);
  }
  return session;
}

export function startGeminiSetupWorker(): boolean {
  if (location.hostname !== "gemini.google.com" || window.top !== window)
    return false;
  let running = false;
  const start = () => {
    const id = new URLSearchParams(location.hash.slice(1)).get("votsetup");
    if (!id || !/^[a-f0-9-]{36}$/iu.test(id) || running) return;
    running = true;
    const key = SETUP_KEY + id;
    let last: ProviderReadiness | undefined;
    let busy = false;
    const poll = async () => {
      if (busy) return;
      busy = true;
      try {
        const entry = await aliceStorage.get(key);
        if (!entry) {
          clearInterval(timer);
          running = false;
          return;
        }
        const readiness = detectProviderDocument("gemini", document);
        if (readiness && readiness !== last) {
          await aliceStorage.set(key, { readiness });
          last = readiness;
        }
      } catch {
        /* The owning tab handles the connection deadline. */
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(() => void poll(), 500);
    void poll();
  };
  window.addEventListener("hashchange", start);
  start();
  return true;
}
