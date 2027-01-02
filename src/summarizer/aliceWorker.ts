// @ts-nocheck -- isolated port of the browser-tested 0.11 page adapter.
// Runs only in the dedicated top-level Alice tab, before normal VOT bootstrap.

import {
  activateAliceSend,
  aliceCanSend,
  aliceEditor,
  alicePromptBubble,
  aliceSendButton,
  ALICE_MESSAGE as MESSAGE,
  normalizeAliceText as normalizeMessage,
  sendAliceDraft,
  writeAliceDraft,
} from "./aliceSend";
import { aliceStorage } from "./aliceStorage";
import {
  detectProviderDocument,
  isFirefoxAndroid,
  saveProviderReadiness,
} from "./providerReadiness";

const COMPLETED = '[data-testid="message-completion-marker"]';
const ANSWER = '[data-testid="futuris-card-renderer-progressive-markdown"]';

export function readCompletedAliceReply(
  doc: Document,
  previousMessages: ReadonlySet<Element>,
  expectedPrompt: string,
): string | undefined {
  const messages = Array.from(doc.querySelectorAll(MESSAGE));
  const prompt = normalizeMessage(expectedPrompt);
  let matchesPrompt = false;
  for (const message of messages) {
    if (previousMessages.has(message)) continue;
    const author = message.querySelector("h1")?.textContent?.trim() ?? "";
    const userText = alicePromptBubble(message);
    if (userText !== undefined) {
      matchesPrompt = userText === prompt;
    } else if (matchesPrompt && /^(алиса|alice)$/iu.test(author)) {
      if (!message.querySelector(COMPLETED)) return undefined;
      return (
        Array.from(message.querySelectorAll<HTMLElement>(ANSWER))
          .map((answer) => answer.innerText.trim())
          .filter(Boolean)
          .join("\n") || undefined
      );
    }
  }
  return undefined;
}

export function startAliceWorker(): boolean {
  if (location.hostname !== "alice.yandex.ru" || window.top !== window)
    return false;
  if (
    typeof GM_getValue !== "function" &&
    (typeof GM === "undefined" || typeof GM.getValue !== "function")
  )
    return false;
  let key = "";
  let pageOpenedAt = 0;
  const LIMIT = 10000;
  let job = null;
  const mobile = isFirefoxAndroid();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const debug = typeof DEBUG_MODE !== "undefined" && DEBUG_MODE;
  const say = (s) => {
    if (debug) console.info("[VOT Alice]", s);
  };

  function extract(b) {
    return typeof b?.text === "string" && b.text.trim()
      ? b.text
      : (Array.isArray(b?.cards) ? b.cards : [])
          .map(
            (c) =>
              c.text_card?.text ||
              c.neuro_structured_blocks_card?.plain_text ||
              "",
          )
          .filter(Boolean)
          .join("\n");
  }
  function compareMessage(expected, actual) {
    if (typeof actual !== "string")
      return "В исходящем запросе нет текстового поля.";
    if (normalizeMessage(expected) === normalizeMessage(actual)) return "";
    let a = normalizeMessage(expected),
      b = normalizeMessage(actual),
      i = 0;
    while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
    return (
      "Отправленный текст отличается: ожидалось " +
      expected.length +
      ", отправлено " +
      actual.length +
      " символов; первое различие после нормализации: " +
      i +
      "."
    );
  }
  function inspect(ws, raw, out) {
    const q = job?.q;
    if (!q || typeof raw !== "string") return;
    let f: ReturnType<typeof JSON.parse>;
    try {
      f = JSON.parse(raw);
    } catch {
      return;
    }
    const d = out ? f.event : f.directive,
      h = d?.header || {},
      p = d?.payload || {},
      j = p.json_response || {};
    if (out) {
      if (q.phase === "sending" && h.name === "TextInput") {
        const actual = p.request?.event?.text;
        const mismatch = compareMessage(q.message, actual);
        if (mismatch) {
          q.error = mismatch;
          return;
        }
        q.ws = ws;
        q.id = h.messageId;
        q.rid = p.header?.request_id;
        q.phase = "waiting";
        q.confirmation = "websocket";
        q.outboundSeen = true;
        log("send confirmed", { source: q.confirmation, seq: job?.seq });
        say(`${q.label}: отправлено ${actual.length} символов.`);
      }
      return;
    }
    if (
      q.ws !== ws ||
      !((q.id && h.refMessageId === q.id) || (q.rid && j.request_id === q.rid))
    )
      return;
    if (h.name === "InputStartAck") say(`${q.label}: сервер принял запрос.`);
    if (h.name === "DeferredAliceResponse") {
      const n = j.response_partial_num;
      if (Number.isInteger(n) && n < q.part) return;
      if (Number.isInteger(n)) q.part = n;
      const t = extract(j.base_response);
      if (t) {
        q.text = t;
      }
      say(`${q.label}: генерация, ${q.text.length} символов`);
      if (j.is_last === true) {
        if (
          /^(дневной лимит|лимит запросов|вы исчерпали|войдите в аккаунт)/i.test(
            q.text.trim(),
          )
        )
          q.error = "Ограничение Алисы или запрос входа в аккаунт.";
        else q.done = Boolean(q.text.trim());
      }
    }
  }
  const page = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;
  const log = (stage, meta = {}) => {
    if (/error|failed|uncertain/.test(stage))
      console.warn("[VOT Alice]", stage, meta);
    else if (key || debug) console.info("[VOT Alice]", stage, meta);
  };
  const Native = page.WebSocket;
  const wrap = (fn) =>
    typeof exportFunction === "function" ? exportFunction(fn, page) : fn;
  let socketCount = 0;
  const sockets = new Set<WebSocket>();
  function attach(ws) {
    if (new URL(ws.url).hostname !== "alice.yandex.ru") return ws;
    const number = ++socketCount;
    sockets.add(ws);
    ws.addEventListener(
      "close",
      wrap(() => sockets.delete(ws)),
      { once: true },
    );
    log("socket attached", { number });
    const send = ws.send;
    ws.send = wrap(function (raw) {
      const current = job?.q;
      if (current?.outboundSeen && typeof raw === "string") {
        try {
          const event = JSON.parse(raw)?.event;
          if (
            event?.header?.name === "TextInput" &&
            !compareMessage(
              current.message,
              event.payload?.request?.event?.text,
            )
          ) {
            log("duplicate TextInput suppressed", { seq: job?.seq });
            return;
          }
        } catch {
          /* Leave unrelated frames to the native socket. */
        }
      }
      const ret = Reflect.apply(send, this, [raw]);
      observe(ws, raw, true, number);
      return ret;
    });
    ws.addEventListener(
      "message",
      wrap((e) => observe(ws, e.data, false, number)),
    );
    return ws;
  }
  function observe(ws, raw, out, number) {
    try {
      if (typeof raw !== "string") return;
      const f = JSON.parse(raw),
        d = out ? f.event : f.directive;
      const name = d?.header?.name;
      if (
        [
          "TextInput",
          "InputStartAck",
          "VinsResponse",
          "DeferredAliceResponse",
        ].includes(name)
      )
        log(out ? "outgoing" : "incoming", {
          number,
          name,
          chars: raw.length,
          phase: job?.q?.phase,
          final: d?.payload?.json_response?.is_last === true,
        });
      inspect(ws, raw, out);
    } catch (e) {
      log("observer error", { type: e.name });
    }
  }
  let hookInstalled = false;
  function installSocketHook() {
    if (hookInstalled) return;
    try {
      const Wrapped = new Proxy(Native, {
        construct(target, args) {
          return attach(Reflect.construct(target, args));
        },
      });
      page.WebSocket = Wrapped;
      hookInstalled = page.WebSocket === Wrapped;
      log("hook installed", { installed: hookInstalled });
    } catch (e) {
      log("hook installation failed", { type: e.name });
    }
  }

  async function waitFor(fn, token, ms, stage = "Подготовка") {
    const end = Date.now() + ms;
    while (job === token && (await aliceStorage.get(key)) && Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(150);
    }
    throw Error(
      job !== token
        ? "Операция отменена."
        : `${stage}: истекло ожидание (${ms / 1000} с).`,
    );
  }
  async function ask(token, message, label) {
    if (job !== token) throw Error("Остановлено.");
    if (message.length > LIMIT)
      throw Error("Превышен рабочий предел сообщения.");
    const q = {
      message,
      label,
      phase: "editing",
      part: -1,
      text: "",
      done: false,
      error: "",
      confirmation: undefined,
    };
    token.q = q;
    log("preparing draft", {
      seq: token.seq,
      chars: message.length,
      mobile,
      visibility: document.visibilityState,
    });
    if (mobile && document.visibilityState === "hidden") {
      await waitFor(
        () => document.visibilityState === "visible",
        token,
        10000,
        "Откройте вкладку Алисы для отправки в Firefox Android",
      );
    }
    const e = await waitFor(
      () => {
        const x = aliceEditor(document);
        return x && !x.disabled && !x.readOnly && !x.value.trim() ? x : null;
      },
      token,
      15000,
    );
    if (document.querySelector('[data-testid="file-stack-item-file"]'))
      throw Error("Обнаружено вложение.");
    writeAliceDraft(e, message);
    log("draft input and change dispatched", { seq: token.seq });
    const buttonReady = Date.now() + 7000;
    await waitFor(
      () => {
        const current = aliceEditor(document);
        if (!current || compareMessage(message, current.value)) return false;
        const button = aliceSendButton(current);
        if (aliceCanSend(button)) return true;
        // Enter is a fallback for the site composer if the button cannot be identified.
        return !button && Date.now() >= buttonReady;
      },
      token,
      11000,
      "Кнопка отправки Алисы не стала доступна",
    );
    const previousMessages = new Set(document.querySelectorAll(MESSAGE));
    q.phase = "sending";
    let uiChanged = false;
    const sameDraft = () => {
      const current = aliceEditor(document);
      return (
        current === e &&
        !current.disabled &&
        !current.readOnly &&
        !compareMessage(message, current.value)
      );
    };
    const evidence = () => {
      if (q.error) throw Error(q.error);
      if (q.confirmation) return "confirmed";
      for (const node of document.querySelectorAll(MESSAGE)) {
        if (previousMessages.has(node)) continue;
        if (alicePromptBubble(node) === normalizeMessage(message)) {
          q.confirmation = "dom";
          log("send confirmed", { source: q.confirmation, seq: token.seq });
          return "confirmed";
        }
        uiChanged = true;
      }
      if (!sameDraft() || !aliceCanSend(aliceSendButton(e))) uiChanged = true;
      // Retrying needs both an unchanged composer and a live intercepted socket.
      return !uiChanged &&
        Array.from(sockets).some((socket) => socket.readyState === 1) &&
        (!mobile || document.visibilityState === "visible")
        ? "not-sent"
        : "uncertain";
    };
    await sendAliceDraft({
      attempt: (method) =>
        sameDraft() &&
        (!mobile || document.visibilityState === "visible") &&
        activateAliceSend(e, method),
      evidence,
      async waitForEvidence() {
        const deadline = Date.now() + 2300;
        do {
          if (job !== token || (await aliceStorage.get(key))?.seq !== token.seq)
            throw Error("Операция отменена.");
          if (evidence() === "confirmed") return "confirmed";
          await sleep(120);
        } while (Date.now() < deadline);
        return evidence();
      },
      log: (attempt, method, result) =>
        log("send attempt", {
          seq: token.seq,
          attempt,
          method,
          result,
          visibility: document.visibilityState,
          sockets: sockets.size,
        }),
    });
    if (job !== token || (await aliceStorage.get(key))?.seq !== token.seq)
      throw Error("Операция отменена.");
    await aliceStorage.set(key, { state: "sent", seq: token.seq });
    const response = await waitFor(
      () => {
        if (q.error) throw Error(q.error);
        return (
          readCompletedAliceReply(document, previousMessages, message) ??
          (q.done ? q.text : undefined)
        );
      },
      token,
      300000,
      "Получение финального ответа",
    );
    token.q = null;
    log("reply complete", { seq: token.seq, chars: response.length });
    return response;
  }

  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    const entry = await aliceStorage.get(key).catch(() => null);
    busy = false;
    if (!entry) {
      job = null;
      clearInterval(timer);
      timer = undefined;
      return;
    }
    if (entry.state === "queued" || entry.state === "setup") {
      const readiness = detectProviderDocument("alice", document);
      if (
        !readiness &&
        entry.state === "queued" &&
        Date.now() - pageOpenedAt >= 25000
      ) {
        await aliceStorage.set(key, {
          state: "error",
          error:
            "Алиса не показала доступное поле ввода. Проверьте вкладку и вход в аккаунт.",
        });
        log("page readiness failed", {
          visibility: document.visibilityState,
          mobile,
        });
        return;
      }
      if (readiness && readiness !== entry.readiness) {
        busy = true;
        try {
          await saveProviderReadiness("alice", readiness);
          await aliceStorage.set(key, {
            state: readiness === "ready" ? "ready" : "setup",
            readiness,
          });
          log("page readiness", {
            readiness,
            visibility: document.visibilityState,
            mobile,
          });
        } finally {
          busy = false;
        }
      }
      return;
    }
    if (entry.state !== "request") return;
    busy = true;
    const token = { q: null, seq: entry.seq };
    job = token;
    try {
      if (typeof entry.prompt !== "string" || !entry.prompt.trim())
        throw Error("Empty prompt");
      await aliceStorage.set(key, { state: "running", seq: entry.seq });
      const text = await ask(token, entry.prompt, "Генерация");
      if (job === token && (await aliceStorage.get(key))?.seq === entry.seq)
        await aliceStorage.set(key, { state: "done", seq: entry.seq, text });
    } catch (e) {
      log("request failed", {
        seq: entry.seq,
        phase: token.q?.phase ?? "preparing",
        confirmed: Boolean(token.q?.confirmation),
      });
      if ((await aliceStorage.get(key))?.seq === entry.seq)
        await aliceStorage.set(key, {
          state: "error",
          seq: entry.seq,
          error: e instanceof Error ? e.message : "Alice generation failed",
        });
    } finally {
      job = null;
      busy = false;
    }
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  const start = () => {
    const id = new URLSearchParams(location.hash.slice(1)).get("votjob");
    if (!id || !/^[a-f0-9-]{36}$/i.test(id) || timer) return;
    key = `vot-alice-worker-v1:${id}`;
    pageOpenedAt = Date.now();
    installSocketHook();
    const poll = () => void tick().catch(() => log("worker storage error"));
    timer = setInterval(poll, 250);
    poll();
  };
  window.addEventListener("hashchange", start);
  document.addEventListener("visibilitychange", () => {
    if (key)
      log("tab visibility", { visibility: document.visibilityState, mobile });
  });
  start();
  return true;
}
