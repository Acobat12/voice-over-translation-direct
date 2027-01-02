import { expect, test } from "bun:test";
import { detectTextWithProviders } from "../src/utils/translateApis";

test("automatic detection uses the first valid result and normalizes its tag", async () => {
  const calls: string[] = [];
  const result = await detectTextWithProviders(
    " Bonjour à tous ",
    "auto",
    async (service, text) => {
      calls.push(service);
      expect(text).toBe("Bonjour à tous");
      return " FR_fr ";
    },
  );

  expect(result).toBe("fr-fr");
  expect(calls).toEqual(["yandexbrowser"]);
});

test("HTTP 500 from the preferred Edge detector falls back to Yandex", async () => {
  const calls: Array<string | null> = [];
  const original = Object.getOwnPropertyDescriptor(
    globalThis,
    "GM_xmlhttpRequest",
  );
  Object.defineProperty(globalThis, "GM_xmlhttpRequest", {
    configurable: true,
    value: (details: { url: string; onload: (response: object) => void }) => {
      const service = new URL(details.url).searchParams.get("service");
      calls.push(service);
      const isEdge = service === "msedge";
      details.onload({
        status: isEdge ? 500 : 200,
        response: new Blob([
          JSON.stringify(
            isEdge
              ? {
                  type: "about:blank",
                  title: "Internal Server Error",
                  status: 500,
                }
              : { lang: "de", score: null },
          ),
        ]),
        responseHeaders: "Content-Type: application/json",
      });
    },
  });

  try {
    expect(
      await detectTextWithProviders(
        "Das ist ein deutsches Beispiel.",
        "msedge",
      ),
    ).toBe("de");
    expect(calls).toEqual(["msedge", "yandexbrowser"]);
  } finally {
    if (original)
      Object.defineProperty(globalThis, "GM_xmlhttpRequest", original);
    else Reflect.deleteProperty(globalThis, "GM_xmlhttpRequest");
  }
});

test("invalid detector results leave the source undetermined", async () => {
  const calls: string[] = [];
  const result = await detectTextWithProviders(
    "Hola a todos",
    "rust-server",
    async (service) => {
      calls.push(service);
      return service === "rust-server"
        ? "Service unavailable"
        : service === "yandexbrowser"
          ? "und"
          : undefined;
    },
  );

  expect(result).toBeUndefined();
  expect(calls).toEqual(["rust-server", "yandexbrowser", "msedge"]);
});

test("detection skips text that has no letters", async () => {
  let requests = 0;
  const result = await detectTextWithProviders(
    " \t12345: ? ",
    "auto",
    async () => {
      requests++;
      return "en";
    },
  );

  expect(result).toBeUndefined();
  expect(requests).toBe(0);
});
