import {
  defaultDetectService,
  defaultTranslationService,
  detectRustServerUrl,
  foswlyTranslateUrl,
} from "../config/config";
import { GM_fetch } from "./gm";
import { votStorage } from "./storage";

// Small in-memory caches to avoid repeated async storage reads.
// Settings rarely change during a session, but `translate()` can be
// called from retry/error flows where every call used to hit storage.
const SETTINGS_CACHE_TTL_MS = 5_000;
// Reuse translation results for identical requests.
const IMMUTABLE_API_CACHE_TTL_MS = Number.MAX_SAFE_INTEGER;

function createServiceReader(key: "translationService", fallback: string) {
  let cachedValue: string | null = null;
  let cachedAt = 0;
  return async (): Promise<string> => {
    const now = Date.now();
    if (!cachedValue || now - cachedAt >= SETTINGS_CACHE_TTL_MS) {
      cachedValue = String(await votStorage.get(key, fallback));
      cachedAt = now;
    }
    return cachedValue;
  };
}

const getTranslationServiceCached = createServiceReader(
  "translationService",
  defaultTranslationService,
);
type FOSWLYErrorResponse = {
  error: string;
};

// Services supported by our FOSWLY Translate API wrapper.
const foswlyServices = ["yandexbrowser", "msedge"] as const;
type FoswlyService = (typeof foswlyServices)[number];
const detectionProviders = [...foswlyServices, "rust-server"] as const;
type DetectionProvider = (typeof detectionProviders)[number];
const detectServices = ["auto", ...detectionProviders] as const;

/**
 * Limit: 10k symbols for yandex, 50k for msedge
 */
const FOSWLYTranslateAPI = new (class {
  isFOSWLYError<T extends object>(
    data: T | FOSWLYErrorResponse,
  ): data is FOSWLYErrorResponse {
    return Object.hasOwn(data, "error");
  }

  async request<T extends object>(
    path: string,
    opts: Record<string, unknown> = {},
  ) {
    try {
      const res = await GM_fetch(`${foswlyTranslateUrl}${path}`, {
        ...opts,
        timeout: 3000,
        forceGmXhr: true,
        responseCache: {
          ttlMs: IMMUTABLE_API_CACHE_TTL_MS,
          cacheName: "vot-foswly-api-v1",
          allowStaleOnError: true,
        },
      });

      const data = (await res.json()) as T | FOSWLYErrorResponse;
      if (this.isFOSWLYError<T>(data)) {
        throw new Error(data.error);
      }

      return data;
    } catch (err) {
      console.error(
        `[FORK] Failed to get data from FOSWLY Translate API, because ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return undefined;
    }
  }

  async translateMultiple(
    text: string[],
    lang: string,
    service: FoswlyService,
  ) {
    const result = await this.request<{ translations: string[] }>(
      "/translate",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          text,
          lang,
          service,
        }),
      },
    );

    return result ? result.translations : text;
  }

  async translate(text: string, lang: string, service: FoswlyService) {
    const result = await this.request<{ translations: string[] }>(
      `/translate?${new URLSearchParams({
        text,
        lang,
        service,
      })}`,
    );

    return result ? result.translations[0] : text;
  }

  async detect(text: string, service: FoswlyService) {
    const query = new URLSearchParams({ text, service });
    const response = await GM_fetch(`${foswlyTranslateUrl}/detect?${query}`, {
      timeout: 3000,
      forceGmXhr: true,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const result = (await response.json()) as { lang?: unknown } | null;
    return result?.lang;
  }
})();

const RustServerAPI = {
  async detect(text: string) {
    const response = await GM_fetch(detectRustServerUrl, {
      method: "POST",
      body: text,
      timeout: 3000,
      forceGmXhr: true,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  },
};

async function translate(
  text: string | string[],
  fromLang = "",
  toLang = "ru",
) {
  if (fromLang && toLang && fromLang === toLang) {
    return text;
  }

  const service = await getTranslationServiceCached();
  switch (service) {
    case "yandexbrowser":
    case "msedge": {
      const langPair = fromLang && toLang ? `${fromLang}-${toLang}` : toLang;
      return Array.isArray(text)
        ? await FOSWLYTranslateAPI.translateMultiple(text, langPair, service)
        : await FOSWLYTranslateAPI.translate(text, langPair, service);
    }
    default:
      return text;
  }
}

function normalizeDetectedLanguage(result: unknown): string | undefined {
  if (typeof result !== "string") return undefined;
  const tag = result.trim().toLowerCase().replaceAll("_", "-");
  const base = tag.split("-")[0];
  if (
    /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/u.test(tag) &&
    !["und", "mul", "zxx", "err"].includes(base)
  )
    return tag;
}

async function requestDetection(service: DetectionProvider, text: string) {
  return service === "rust-server"
    ? await RustServerAPI.detect(text)
    : await FOSWLYTranslateAPI.detect(text, service);
}

export async function detectTextWithProviders(
  text: string,
  preferred: unknown,
  request = requestDetection,
): Promise<string | undefined> {
  const sample = text.trim();
  if (!/\p{L}/u.test(sample)) return undefined;
  const first = detectionProviders.find((service) => service === preferred);
  const order = first
    ? [first, ...detectionProviders.filter((service) => service !== first)]
    : detectionProviders;
  for (const service of order) {
    try {
      const language = normalizeDetectedLanguage(
        await request(service, sample),
      );
      if (language) return language;
    } catch (error) {
      const status =
        error instanceof Error
          ? /\bHTTP \d{3}\b/u.exec(error.message)?.[0]
          : undefined;
      console.warn(
        "[VOT language] Detection service failed",
        service,
        status ?? "request",
      );
    }
  }
}

async function detect(text: string) {
  const preferred = await votStorage.get("detectService", defaultDetectService);
  return await detectTextWithProviders(text, preferred);
}

export {
  detect,
  detectServices,
  foswlyServices as translateServices,
  translate,
};
