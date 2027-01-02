import { describe, expect, test } from "bun:test";
import {
  type AliceSendEvidence,
  type AliceSendMethod,
  aliceSendButton,
  sendAliceDraft,
} from "../src/summarizer/aliceSend";
import { requestGeminiPrompt } from "../src/summarizer/client";
import {
  canResumeGeminiSetup,
  clearGeminiWebSession,
} from "../src/summarizer/geminiSession";
import { watchProviderJob } from "../src/summarizer/providerJobEvents";
import {
  detectProviderHtml,
  isFirefoxAndroid,
  providerAddressState,
} from "../src/summarizer/providerReadiness";

const gemini = "https://gemini.google.com/app";

describe("Gemini first-use readiness", () => {
  test.each([
    "Прежде чем продолжить: мы используем файлы cookie. Принять все. Отклонить все. Другие варианты",
    "Before you continue: we use cookies. Accept all. Reject all. Other options",
    "Wir verwenden Cookies. Alle akzeptieren. Alle ablehnen",
    "Nous utilisons des cookies. Tout accepter. Tout refuser",
    "Usamos cookies. Aceptar todo. Rechazar todo",
    "すべてのクッキー。すべて拒否。",
  ])("detects a visible localized cookie dialog", (content) => {
    expect(
      detectProviderHtml(
        "gemini",
        gemini,
        `<div role="dialog">${content}</div>`,
        true,
      ),
    ).toBe("consent");
  });

  test("separates consent redirects, sign-in and activation from an unknown response", () => {
    expect(
      providerAddressState(
        "gemini",
        "https://consent.google.com/m?continue=gemini",
      ),
    ).toBe("consent");
    expect(
      providerAddressState(
        "gemini",
        "https://accounts.google.com/ServiceLogin",
      ),
    ).toBe("sign-in");
    expect(
      providerAddressState(
        "gemini",
        "https://consent.google.com.example/consent",
      ),
    ).toBeUndefined();
    expect(
      detectProviderHtml(
        "gemini",
        gemini,
        "<main><button>Включить</button></main>",
        true,
      ),
    ).toBe("activation");
    expect(
      detectProviderHtml(
        "gemini",
        gemini,
        "<script>var onboarding = 'reject all cookies';</script>",
      ),
    ).toBeUndefined();
    expect(
      detectProviderHtml(
        "gemini",
        gemini,
        '<a href="https://accounts.google.com/ServiceLogin">Войти</a>',
      ),
    ).toBe("sign-in");
    expect(
      detectProviderHtml("gemini", gemini, "<rich-textarea></rich-textarea>"),
    ).toBe("ready");
  });

  test("resumes after rejecting optional cookies when the guest composer is usable", () => {
    expect(canResumeGeminiSetup("consent", "consent", "ready", "ready")).toBe(
      false,
    );
    expect(canResumeGeminiSetup("consent", "service", "consent", "ready")).toBe(
      false,
    );
    expect(canResumeGeminiSetup("consent", "service", "ready", "consent")).toBe(
      false,
    );
    expect(canResumeGeminiSetup("consent", "service", "ready", "sign-in")).toBe(
      true,
    );
    expect(
      canResumeGeminiSetup("activation", "service", undefined, "ready"),
    ).toBe(false);
    expect(
      canResumeGeminiSetup("activation", "service", "ready", "ready"),
    ).toBe(true);
  });

  test("reads provider controls from parsed markup and ignores script text and comments", () => {
    expect(
      detectProviderHtml(
        "gemini",
        gemini,
        `
      <dialog open><p>We use cookies</p><button><span>Reject</span>&nbsp;all</button></dialog>
    `,
      ),
    ).toBe("consent");
    expect(
      detectProviderHtml(
        "gemini",
        gemini,
        `
      <script>const text = '<button>Enable</button>';</script>
      <!-- <button>Enable</button> -->
      <rich-textarea></rich-textarea>
    `,
      ),
    ).toBe("ready");
    expect(
      detectProviderHtml(
        "gemini",
        gemini,
        `
      <main><button title="Continue >"><span>Enable</span></button></main>
    `,
      ),
    ).toBe("activation");
    expect(
      detectProviderHtml(
        "alice",
        "https://alice.yandex.ru/",
        `
      <TEXTAREA data-testid=inputbase-textarea></TEXTAREA>
    `,
      ),
    ).toBe("ready");
  });
});

describe("Alice send confirmation", () => {
  test("matches the public Alice arrow even with no label, without choosing the microphone or stop control", () => {
    const make = (name: string) => ({
      getClientRects: () => [1],
      getAttribute: () => null,
      matches: (selector: string) => selector.includes(name),
    });
    const mic = make("StandaloneOknyx_oknyx");
    const stop = make("StandaloneOknyx_translatorStop");
    const arrow = make("StandaloneOknyx_arrow");
    const editor = {
      closest: () => ({ querySelectorAll: () => [mic, stop, arrow] }),
    } as unknown as HTMLTextAreaElement;
    expect(aliceSendButton(editor)).toBe(arrow);
  });

  test("falls back to Enter only after the first click was not sent", async () => {
    const invoked: AliceSendMethod[] = [];
    const outcomes: AliceSendEvidence[] = ["not-sent", "confirmed"];
    await sendAliceDraft({
      attempt: (method) => {
        invoked.push(method);
        return true;
      },
      waitForEvidence: async () => outcomes.shift()!,
      evidence: () => "not-sent",
      log: () => {},
    });
    expect(invoked).toEqual(["button", "enter"]);
  });

  test("does not repeat a click when the composer has changed without an acknowledgement", async () => {
    const invoked: AliceSendMethod[] = [];
    await expect(
      sendAliceDraft({
        attempt: (method) => {
          invoked.push(method);
          return true;
        },
        waitForEvidence: async () => "uncertain",
        evidence: () => "uncertain",
        log: () => {},
      }),
    ).rejects.toThrow("не подтвердила");
    expect(invoked).toEqual(["button"]);
  });

  test("rechecks late acknowledgements before starting a retry", async () => {
    let acknowledgement: AliceSendEvidence = "not-sent";
    let clicks = 0;
    await sendAliceDraft({
      attempt: () => {
        clicks++;
        return true;
      },
      waitForEvidence: async () => {
        acknowledgement = "confirmed";
        return "not-sent";
      },
      evidence: () => acknowledgement,
      log: () => {},
    });
    expect(clicks).toBe(1);
  });

  test("caps attempts and only treats Android Firefox as mobile Firefox", async () => {
    let attempts = 0;
    await expect(
      sendAliceDraft({
        attempt: () => {
          attempts++;
          return true;
        },
        waitForEvidence: async () => "not-sent",
        evidence: () => "not-sent",
        log: () => {},
      }),
    ).rejects.toThrow("не отправила");
    expect(attempts).toBe(4);
    expect(
      isFirefoxAndroid(
        "Mozilla/5.0 (Android 13; Mobile; rv:145.0) Gecko/145.0 Firefox/145.0",
      ),
    ).toBe(true);
    expect(
      isFirefoxAndroid(
        "Mozilla/5.0 (Windows NT 10.0; rv:145.0) Gecko/20100101 Firefox/145.0",
      ),
    ).toBe(false);
    expect(
      isFirefoxAndroid("Mozilla/5.0 (Linux; Android 13) Chrome/145.0"),
    ).toBe(false);
  });
});

test("a provider storage event wakes the initiating tab without waiting for a background timer", async () => {
  const key = "vot-alice-worker-v1:00000000-0000-0000-0000-000000000001";
  const job = key.slice(key.lastIndexOf(":") + 1);
  const descriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "__votWatchAIJob",
  );
  const listeners = new Map<string, () => void>();
  Object.defineProperty(globalThis, "__votWatchAIJob", {
    configurable: true,
    value: async (name: string, handler: () => void) => {
      listeners.set(name, handler);
      return () => listeners.delete(name);
    },
  });
  try {
    const watch = await watchProviderJob(key, job);
    const started = watch.version;
    const wait = watch.wait(started, 15 * 60_000);
    listeners.get(key)!();
    await wait;
    await watch.wait(started, 15 * 60_000);
    expect(watch.version).toBe(1);
    watch.close();
    expect(listeners.size).toBe(0);
  } finally {
    if (descriptor)
      Object.defineProperty(globalThis, "__votWatchAIJob", descriptor);
    else Reflect.deleteProperty(globalThis, "__votWatchAIJob");
  }
});

test("the initiating Gemini request waits for the user's cookie choice and then resumes the unchanged RPC", async () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      value,
      writable: true,
      configurable: true,
    });
  };
  const storage = new Map<string, unknown>();
  const actions: string[] = [];
  const sentPrompts: string[] = [];
  const sentRequestIds: Array<string | null> = [];
  const randomValues = [0x0f_ffff, 0, 899_999];
  const setupStates: string[] = [];
  let cookiesRejected = false;
  let markConsentSeen: () => void;
  const consentSeen = new Promise<void>((resolve) => {
    markConsentSeen = resolve;
  });
  const guestHtml =
    '<a href="https://accounts.google.com/ServiceLogin">Sign in</a>';
  const data = JSON.stringify([
    null,
    null,
    null,
    null,
    [[null, ['{"ok":true}']]],
  ]);
  const stream = JSON.stringify([["wrb.fr", null, data]]);

  setGlobal("crypto", {
    randomUUID: crypto.randomUUID.bind(crypto),
    getRandomValues: (buffer: Uint32Array) => {
      buffer[0] = randomValues.shift() ?? 0;
      return buffer;
    },
  });

  setGlobal("GM", {
    getValue: (key: string) => Promise.resolve(storage.get(key)),
    setValue: (key: string, value: unknown) =>
      Promise.resolve(storage.set(key, value)),
    deleteValue: (key: string) => Promise.resolve(storage.delete(key)),
  });
  setGlobal(
    "GM_xmlhttpRequest",
    (request: {
      method: string;
      url: string;
      data?: string;
      onload: (response: unknown) => void;
    }) => {
      const sent = request.method === "POST";
      if (sent) {
        sentRequestIds.push(new URL(request.url).searchParams.get("_reqid"));
        const body = JSON.parse(
          new URLSearchParams(request.data).get("f.req")!,
        );
        sentPrompts.push(JSON.parse(body[1])[0][0]);
      }
      queueMicrotask(() =>
        request.onload({
          status: 200,
          finalUrl:
            sent || cookiesRejected
              ? request.url
              : "https://consent.google.com/m?continue=gemini",
          responseHeaders: sent
            ? "content-type: application/json"
            : "content-type: text/html",
          response: sent
            ? stream
            : cookiesRejected
              ? guestHtml
              : "Cookie choices",
        }),
      );
      return { abort() {} };
    },
  );
  setGlobal(
    "__votProviderTabs",
    async (provider: string, id: string, action: string, active: boolean) => {
      expect(provider).toBe("gemini");
      actions.push(action);
      if (action === "open") expect(active).toBe(true);
      if (action === "status" && !cookiesRejected) {
        markConsentSeen();
        return { status: "consent", hasJob: false };
      }
      if (action === "status")
        storage.set(`vot-gemini-setup-v1:${id}`, { readiness: "ready" });
      return { status: "service", hasJob: true };
    },
  );

  try {
    clearGeminiWebSession();
    const summary = requestGeminiPrompt("original captions", {
      onSetup: (state) => setupStates.push(state),
    });
    await Promise.race([consentSeen, summary]);
    expect(sentPrompts).toEqual([]);
    // The test simulates the user pressing Reject all on Google's page.
    cookiesRejected = true;
    expect(JSON.parse(await summary)).toEqual({ ok: true });
    expect(JSON.parse(await requestGeminiPrompt("next captions"))).toEqual({
      ok: true,
    });
    expect(sentPrompts).toEqual(["original captions", "next captions"]);
    expect(sentRequestIds).toEqual(["100000", "999999"]);
    expect(randomValues).toEqual([]);
    expect(setupStates).toEqual(["consent"]);
    expect(
      actions.filter((action) => action === "open" || action === "close"),
    ).toEqual(["open", "close"]);
  } finally {
    clearGeminiWebSession();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}, 10_000);
