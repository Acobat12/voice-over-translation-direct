// @ts-nocheck -- isolated port of the browser-tested 0.11 page adapter.
// Runs only in the dedicated top-level Alice tab, before normal VOT bootstrap.
import { aliceStorage } from "./aliceStorage";

const MESSAGE = '[data-testid="message"]';
const BUBBLE = '[data-testid="message-bubble"]';
const COMPLETED = '[data-testid="message-completion-marker"]';
const ANSWER = '[data-testid="futuris-card-renderer-progressive-markdown"]';

function normalizeMessage(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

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
    if (/^(я|you)$/iu.test(author)) {
      const bubble = message.querySelector<HTMLElement>(BUBBLE);
      matchesPrompt = normalizeMessage(bubble?.innerText ?? "") === prompt;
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
  const id = new URLSearchParams(location.hash.slice(1)).get("votjob");
  if (!id || !/^[a-f0-9-]{36}$/i.test(id)) return false;
  if (
    typeof GM_getValue !== "function" &&
    (typeof GM === "undefined" || typeof GM.getValue !== "function")
  )
    return false;
  const key = `vot-alice-worker-v1:${id}`;
  const initial = aliceStorage.get(key);
  const LIMIT = 10000;
  let job = null;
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
    if (/error|failed/.test(stage)) console.warn("[VOT Alice]", stage, meta);
    else if (debug) console.info("[VOT Alice]", stage, meta);
  };
  const Native = page.WebSocket;
  const wrap = (fn) =>
    typeof exportFunction === "function" ? exportFunction(fn, page) : fn;
  let socketCount = 0;
  function attach(ws) {
    if (new URL(ws.url).hostname !== "alice.yandex.ru") return ws;
    const number = ++socketCount;
    log("socket attached", { number });
    const send = ws.send;
    ws.send = wrap(function (raw) {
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
  try {
    const Wrapped = new Proxy(Native, {
      construct(target, args) {
        return attach(Reflect.construct(target, args));
      },
    });
    page.WebSocket = Wrapped;
    log("hook installed", { same: page.WebSocket === Wrapped });
  } catch (e) {
    log("hook installation failed", { type: e.name });
  }

  const editor = () =>
    document.querySelector(
      'textarea[data-testid="inputbase-textarea"],textarea[placeholder="Спросите о чём угодно"]',
    );
  function sendButton() {
    const candidates = [...document.querySelectorAll("button")].filter(
      (b) =>
        b.getClientRects().length &&
        /^(отправить( сообщение)?|send( message)?)$/i.test(
          (b.getAttribute("aria-label") || b.title || "").trim(),
        ),
    );
    return candidates.length === 1 ? candidates[0] : null;
  }
  async function waitFor(fn, token, ms, stage = "Подготовка") {
    const end = Date.now() + ms;
    while (job === token && (await aliceStorage.get(key)) && Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(250);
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
    };
    token.q = q;
    const e = await waitFor(
      () => {
        const x = editor();
        return x && !x.value.trim() ? x : null;
      },
      token,
      15000,
    );
    if (document.querySelector('[data-testid="file-stack-item-file"]'))
      throw Error("Обнаружено вложение.");
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    ).set.call(e, message);
    e.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(500);
    if (job !== token || compareMessage(message, editor()?.value))
      throw Error("Текст изменён или операция остановлена.");
    const b = await waitFor(
      () => {
        const x = sendButton();
        return x && !x.disabled && x.getAttribute("aria-disabled") !== "true"
          ? x
          : null;
      },
      token,
      15000,
    );
    if (compareMessage(message, editor()?.value)) throw Error("Текст изменён.");
    const previousMessages = new Set(document.querySelectorAll(MESSAGE));
    q.phase = "sending";
    say(`${label}: ожидаю регистрацию отправки`);
    log("send clicked", { sockets: socketCount });
    b.click();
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
      return;
    }
    if (busy || entry.state !== "request") return;
    busy = true;
    const token = { q: null };
    job = token;
    try {
      if (typeof entry.prompt !== "string" || !entry.prompt.trim())
        throw Error("Empty prompt");
      await aliceStorage.set(key, { state: "running", seq: entry.seq });
      const text = await ask(token, entry.prompt, "Генерация");
      if (job === token && (await aliceStorage.get(key))?.seq === entry.seq)
        await aliceStorage.set(key, { state: "done", seq: entry.seq, text });
    } catch (e) {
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
  void initial
    .then(async (entry) => {
      if (entry?.state !== "queued" || Date.now() - entry.created > 60000)
        return;
      await aliceStorage.set(key, { state: "ready" });
      timer = setInterval(() => {
        void tick().catch(() =>
          console.warn("[VOT Alice] Worker storage error"),
        );
      }, 250);
    })
    .catch(() => console.warn("[VOT Alice] Worker initialization failed"));
  return true;
}
