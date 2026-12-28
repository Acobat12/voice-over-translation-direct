/**
 * Multi-Tier Contextual Summary Translation Engine (v5 — Experimental Architecture).
 *
 * Implements and unifies 7 non-silent, structurally verified translation tiers across
 * all 63 drawer languages (+ 11 extra subtitle/CIS languages):
 *  1) `madlad-400` (Experimental opt-in Gradio v6 `/gradio_api/call/translate` on
 *     `https://darylalim-madlad-400-translate.hf.space`, `google/madlad400-3b-mt`):
 *     - Full Gradio SSE queue handling (`queueWaitMs` telemetry, strict timeout,
 *       ZeroGPU quota detection, instant circuit breaker cooldown, and privacy
 *       bypass on private cloud videos).
 *     - Disabled by default for mass 2,000+ user traffic due to Hugging Face
 *       ZeroGPU anonymous IP quota (~60–140s/day); cleanly togglable for testing.
 *  2) `google-clients-html` (`https://clients5.google.com/translate_a/t?client=dict-chrome-ex&format=html`):
 *     - Full 4,800-character chapter-group contextual blocks (5.7x wider context
 *       window than Bing's 840-char limit -> 1–3 requests even for 2h42m summaries).
 *     - Native `<p data-s="N">` structural slot preservation and `<span translate="no">`
 *       protection for brands, filenames, hardware/legal identifiers, and numbers
 *       (eliminates Cyrillic transliteration corruption of Latin tech terms on `sr`, etc.).
 *  3) `google-gtx` (`https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&dj=1`):
 *     - Requested Google GTX endpoint with 3,800-character contextual `⟦0⟧..⟦N⟧` blocks
 *       and strict HTTP 429 cooldown circuit-breaking.
 *  4) `bing-llm` (`https://www.bing.com/ttranslatev3`, 840-character sliding-overlap blocks).
 *  5) `yandex-browser-html` (`browser.translate.yandex.net` HTML mode, 7,000-character blocks).
 *  6) `yandex-web-html` (`translate.yandex.net` HTML mode, 7,000-character blocks).
 *  7) `foswly-worker` (Cloudflare Worker array fallback, 6,000-character blocks).
 *
 * Empirical Per-Language v5 Routing:
 *  - `direct-yandex` (`kk`, `ky`, `tt`, `ba`, `tg`, `my`, + `cv`, `mhr`, `os`, `sah`, `udm`):
 *    Yandex Browser HTML primary -> Google Clients HTML -> Yandex Web HTML -> Google GTX -> Worker.
 *  - `direct-google` (50 drawer languages including `en`, `de`, `fr`, `es`, `it`, `pt`, `nl`,
 *    `pl`, `cs`, `sk`, `sl`, `hr`, `bs`, `mk`, `bg`, `uk`, `be`, `da`, `sv`, `fi`, `et`, `lv`,
 *    `lt`, `hu`, `ro`, `el`, `tr`, `ar`, `fa`, `ur`, `he`, `hi`, `ne`, `ml`, `si`, `zh`, `ja`,
 *    `ko`, `vi`, `th`, `id`, `ms`, `fil`, `hy`, `ka`, `af`, `uz`, `az`, `mn`, `bn`, `ca`, `eu`,
 *    `gl`, `jv`, `km`, `kn`, `lo`, `mt`, `pa`, `sq`, `su`, `sw`, `zu`, `cy`, `am`, `no`):
 *    Google Clients HTML primary (4,800-char context, 1-step direct without English pivot delay!)
 *    -> Bing LLM / Google GTX / Yandex HTML / Worker acyclic fallback chain.
 *  - `direct-contextual` (`sr` Serbian Cyrillic):
 *    Bing LLM primary (preserves native Latin tech terms + natural Serbian syntax) ->
 *    Google Clients HTML (with `<span translate="no">` guard) -> Yandex HTML -> Worker.
 */

import { foswlyTranslateUrl } from "../config/config";
import type { FetchOpts } from "../types/utils/gm";
import { createTimeoutSignal } from "../utils/abort";
import { isAbortError, makeAbortError } from "../utils/errors";
import { GM_fetch, isSupportGMXhr } from "../utils/gm";
import type {
  SummaryKeypoint,
  SummaryResult,
  SummaryTranslationDiagnostics,
} from "./cache";
import { splitContextText } from "./contextTranscript";
import {
  applyPreTranslationTechGlossary,
  buildVerifiedEntityGlossary,
  discoverRecurringRussianProperNouns,
  findConfidentSummaryEntities,
  type ResolvedEntityGlossary,
  restoreCanonicalNamesInLatinTranslation,
  type SummaryEntityContext,
  unifyRecurringProperNounsAcrossDocument,
  type VerifiedPersonEntity,
  wrapInvariantTechTermsHtml,
} from "./entityGlossary";

export const SUMMARY_TRANSLATION_VERSION = 8;

export const EXPERIMENTAL_MADLAD_STORAGE_KEY = "vot_summary_exp_madlad_v6";
export const SUMMARY_DEBUG_DIAGNOSTICS_STORAGE_KEY = "vot_summary_debug_v6";

export const MADLAD_PRIMARY_INSTANCE_URL =
  "https://darylalim-madlad-400-translate.hf.space";
export const MADLAD_PRIMARY_MODEL_ID = "google/madlad400-3b-mt";

export type TranslationProviderId =
  | "madlad-400"
  | "google-clients-html"
  | "google-gtx"
  | "bing-llm"
  | "yandex-browser-html"
  | "yandex-web-html"
  | "foswly-worker";

export type TranslationRoutingStrategy =
  | "direct-google"
  | "direct-contextual"
  | "direct-yandex"
  | "english-pivot"
  | "experimental-madlad";

type ChunkSegment = {
  /** Index into the caller's target array, or -1 if `contextOnly` anchor. */
  slotIndex: number;
  text: string;
  contextOnly?: boolean;
};

type ChapterGroupChunk = {
  segments: ChunkSegment[];
  totalChars: number;
};

type LogicalUnit = {
  segments: ChunkSegment[];
  unitTitleContext?: string;
};

export type ProviderChunkProfile = {
  maxChunkChars: number;
  concurrency: number;
  timeoutMs: number;
  maxRetries: number;
  useSlidingOverlap: boolean;
  cooldownOn429Ms: number;
  cooldownOn5xxMs: number;
};

export const PROVIDER_PROFILES: Readonly<
  Record<TranslationProviderId, ProviderChunkProfile>
> = {
  "madlad-400": {
    maxChunkChars: 420,
    concurrency: 1,
    timeoutMs: 18_000,
    maxRetries: 0,
    useSlidingOverlap: false,
    cooldownOn429Ms: 30 * 60_000,
    cooldownOn5xxMs: 5 * 60_000,
  },
  "google-clients-html": {
    maxChunkChars: 4_800,
    concurrency: 2,
    timeoutMs: 11_000,
    maxRetries: 1,
    useSlidingOverlap: true,
    cooldownOn429Ms: 3 * 60_000,
    cooldownOn5xxMs: 45_000,
  },
  "google-gtx": {
    maxChunkChars: 3_800,
    concurrency: 2,
    timeoutMs: 10_000,
    maxRetries: 1,
    useSlidingOverlap: true,
    cooldownOn429Ms: 5 * 60_000,
    cooldownOn5xxMs: 60_000,
  },
  "bing-llm": {
    maxChunkChars: 840,
    concurrency: 3,
    timeoutMs: 10_000,
    maxRetries: 1,
    useSlidingOverlap: true,
    cooldownOn429Ms: 2 * 60_000,
    cooldownOn5xxMs: 45_000,
  },
  "yandex-browser-html": {
    maxChunkChars: 7_000,
    concurrency: 2,
    timeoutMs: 12_000,
    maxRetries: 1,
    useSlidingOverlap: false,
    cooldownOn429Ms: 90_000,
    cooldownOn5xxMs: 30_000,
  },
  "yandex-web-html": {
    maxChunkChars: 7_000,
    concurrency: 2,
    timeoutMs: 12_000,
    maxRetries: 1,
    useSlidingOverlap: false,
    cooldownOn429Ms: 90_000,
    cooldownOn5xxMs: 30_000,
  },
  "foswly-worker": {
    maxChunkChars: 6_000,
    concurrency: 2,
    timeoutMs: 10_000,
    maxRetries: 1,
    useSlidingOverlap: false,
    cooldownOn429Ms: 60_000,
    cooldownOn5xxMs: 30_000,
  },
};

/* ────────────────────────────────────────────────────────────────────────── */
/*  Provider Circuit Breaker & Experimental / Debug Mode Flags                */
/* ────────────────────────────────────────────────────────────────────────── */

type ProviderCircuitRecord = {
  disabledUntil: number;
  reason: string;
  consecutiveFailures: number;
};

const providerCircuitMap = new Map<
  TranslationProviderId,
  ProviderCircuitRecord
>();

export function resetProviderCircuitBreakers(): void {
  providerCircuitMap.clear();
}

export function isProviderTemporarilyDisabled(
  provider: TranslationProviderId,
  now = Date.now(),
): { disabled: boolean; reason?: string } {
  const rec = providerCircuitMap.get(provider);
  if (!rec) return { disabled: false };
  if (rec.disabledUntil <= now) {
    providerCircuitMap.delete(provider);
    return { disabled: false };
  }
  return { disabled: true, reason: rec.reason };
}

export function recordProviderSuccess(provider: TranslationProviderId): void {
  providerCircuitMap.delete(provider);
}

export function recordProviderFailure(
  provider: TranslationProviderId,
  reason: string,
  statusCode?: number,
): void {
  const profile = PROVIDER_PROFILES[provider];
  const prev = providerCircuitMap.get(provider);
  const consecutive = (prev?.consecutiveFailures ?? 0) + 1;

  const isQuotaOrRateLimit =
    statusCode === 429 ||
    statusCode === 401 ||
    statusCode === 403 ||
    /zerogpu|quota|429|rate.?limit|captcha|unusual traffic/i.test(reason);
  const isServerOutage =
    (typeof statusCode === "number" && statusCode >= 500) ||
    /timeout|timed out|network|econn|enotfound|502|503|504/i.test(reason);

  if (isQuotaOrRateLimit) {
    providerCircuitMap.set(provider, {
      disabledUntil: Date.now() + profile.cooldownOn429Ms,
      reason,
      consecutiveFailures: consecutive,
    });
  } else if (
    isServerOutage &&
    (provider === "madlad-400" || consecutive >= 2)
  ) {
    providerCircuitMap.set(provider, {
      disabledUntil: Date.now() + profile.cooldownOn5xxMs,
      reason,
      consecutiveFailures: consecutive,
    });
  } else {
    providerCircuitMap.set(provider, {
      disabledUntil: consecutive >= 3 ? Date.now() + 30_000 : 0,
      reason,
      consecutiveFailures: consecutive,
    });
  }
}

export function isExperimentalMadladEnabled(): boolean {
  try {
    const g = globalThis as Record<string, unknown>;
    if (typeof g.__VOT_SUMMARY_EXP_MADLAD__ === "boolean") {
      return g.__VOT_SUMMARY_EXP_MADLAD__;
    }
    return (
      globalThis.localStorage?.getItem(EXPERIMENTAL_MADLAD_STORAGE_KEY) ===
        "1" ||
      globalThis.localStorage?.getItem("vot_summary_exp_madlad_v5") === "1"
    );
  } catch {
    return false;
  }
}

export function setExperimentalMadladEnabled(enabled: boolean): void {
  try {
    (globalThis as Record<string, unknown>).__VOT_SUMMARY_EXP_MADLAD__ =
      enabled;
    if (enabled) {
      globalThis.localStorage?.setItem(EXPERIMENTAL_MADLAD_STORAGE_KEY, "1");
    } else {
      globalThis.localStorage?.removeItem(EXPERIMENTAL_MADLAD_STORAGE_KEY);
    }
  } catch {
    // Ignore storage restrictions.
  }
}

export function isSummaryDebugDiagnosticsEnabled(): boolean {
  try {
    const g = globalThis as Record<string, unknown>;
    if (typeof g.__VOT_SUMMARY_DEBUG__ === "boolean") {
      return g.__VOT_SUMMARY_DEBUG__;
    }
    if (typeof DEBUG_MODE !== "undefined" && DEBUG_MODE) {
      return true;
    }
    return (
      globalThis.localStorage?.getItem(
        SUMMARY_DEBUG_DIAGNOSTICS_STORAGE_KEY,
      ) === "1" ||
      globalThis.localStorage?.getItem("vot_summary_debug_v5") === "1"
    );
  } catch {
    return false;
  }
}

async function summaryFetch(
  url: string,
  opts: FetchOpts = {},
): Promise<Response> {
  if (
    isSupportGMXhr ||
    typeof GM_xmlhttpRequest !== "undefined" ||
    typeof (globalThis as Record<string, unknown>).GM !== "undefined"
  ) {
    return await GM_fetch(url, { ...opts, forceGmXhr: true });
  }
  const {
    timeout = 12_000,
    forceGmXhr: _fg,
    responseCache: _rc,
    ...init
  } = opts;
  const { signal, cleanup } = createTimeoutSignal(timeout, init.signal);
  try {
    return await fetch(url, { ...init, signal });
  } finally {
    cleanup();
  }
}

class ProviderHttpError extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = "ProviderHttpError";
    this.statusCode = statusCode;
  }
}

export class SummaryTranslationError extends Error {
  readonly targetLang: string;
  readonly causes: string[];

  constructor(message: string, targetLang: string, causes: string[] = []) {
    super(message);
    this.name = "SummaryTranslationError";
    this.targetLang = targetLang;
    this.causes = causes;
  }
}

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

const CJK_NO_SPACE_LANGS = new Set(["zh", "ja", "th", "lo", "km", "my"]);
const CYRILLIC_TARGET_LANGS = new Set([
  "ru",
  "uk",
  "be",
  "kk",
  "ky",
  "tg",
  "tt",
  "ba",
  "cv",
  "bg",
  "mk",
  "sr",
  "mn",
  "os",
  "sah",
  "udm",
  "mhr",
]);

/**
 * Languages empirically verified to achieve higher accuracy on direct `ru -> lang`
 * Yandex HTML NMT than Google (`tt` Tatar avoids Google's `Theөҗүмче` / `чәчү`
 * errors, `ba` Bashkir shares Volga-Kipchak morphology, `my` Burmese preserves
 * `$400 -> $40,000` numeric contrast where Google collapsed `$40,000 -> $400`,
 * plus regional CIS Cyrillic languages unsupported by Google/Bing).
 *
 * Note: `kk` (Kazakh), `ky` (Kyrgyz), and `tg` (Tajik) were empirically upgraded
 * to `google-clients-html` primary after live tests showed Yandex HTML corrupted
 * `$400 -> 4 400`, `$39,600 -> 3 39,600`, verb `правил -> rules`, `Стайлз -> styles`,
 * `Tesla Bot Gen 3 -> ЭЖТ 3` (`ky`), and `олень -> хирс/bear` (`tg`).
 */
const YANDEX_NATIVE_DIRECT_FROM_RU_LANGS = new Set([
  "ba",
  "cv",
  "mhr",
  "my",
  "os",
  "sah",
  "tt",
  "udm",
]);

/**
 * Languages where Bing LLM direct contextual translation outperforms Google NMT
 * as the first choice (`sr` Serbian Cyrillic: Bing LLM preserves natural Serbian
 * inflection and keeps Latin product names intact without aggressive phoneticization).
 */
const BING_LLM_PRIMARY_LANGS = new Set(["sr"]);

const GOOGLE_UNSUPPORTED_BASE_LANGS = new Set([
  "cv",
  "mhr",
  "os",
  "sah",
  "udm",
]);

const BING_UNSUPPORTED_BASE_LANGS = new Set([
  "eo",
  "tg",
  "jv",
  "cv",
  "os",
  "sah",
  "udm",
  "mhr",
]);

const SLAVIC_CYRILLIC_SOURCE_LANGS = new Set(["ru", "uk", "be"]);

/**
 * Legacy v4 pivot set retained as fallback metadata when both Google endpoints
 * are temporarily blocked/rate-limited on a user's IP.
 */
const ENGLISH_PIVOT_FALLBACK_FROM_SLAVIC_LANGS = new Set([
  "af",
  "bn",
  "ca",
  "eu",
  "ga",
  "ht",
  "is",
  "jv",
  "ka",
  "km",
  "kn",
  "lo",
  "mg",
  "mi",
  "mt",
  "pa",
  "su",
  "sw",
  "zu",
]);

const PREFER_YANDEX_BEFORE_BING_FALLBACK_LANGS = new Set([
  ...ENGLISH_PIVOT_FALLBACK_FROM_SLAVIC_LANGS,
  "kk",
  "ky",
  "tg",
]);

function getBaseLang(rawLang: string): string {
  return String(rawLang || "")
    .trim()
    .toLowerCase()
    .split(/[-_]/)[0];
}

export function mapToGoogleLangCode(rawLang: string): string | null {
  const cleaned = String(rawLang || "")
    .trim()
    .toLowerCase();
  if (!cleaned) return null;

  if (
    cleaned === "zh" ||
    cleaned === "zh-cn" ||
    cleaned === "zh-hans" ||
    cleaned === "zh-sg"
  ) {
    return "zh-CN";
  }
  if (
    cleaned === "zh-tw" ||
    cleaned === "zh-hk" ||
    cleaned === "zh-hant" ||
    cleaned === "zh-mo"
  ) {
    return "zh-TW";
  }
  if (cleaned === "sr-latn") return "sr-Latn";

  const base = getBaseLang(cleaned);
  if (GOOGLE_UNSUPPORTED_BASE_LANGS.has(base)) {
    return null;
  }

  const map: Record<string, string> = {
    he: "iw",
    iw: "iw",
    jv: "jw",
    fil: "tl",
    tl: "tl",
    nb: "no",
    nn: "no",
    ji: "yi",
    in: "id",
  };

  return map[base] ?? base;
}

export function mapToBingLangCode(rawLang: string): string | null {
  const cleaned = String(rawLang || "")
    .trim()
    .toLowerCase();
  if (!cleaned) return null;

  if (
    cleaned === "zh" ||
    cleaned === "zh-cn" ||
    cleaned === "zh-hans" ||
    cleaned === "zh-sg"
  ) {
    return "zh-Hans";
  }
  if (
    cleaned === "zh-tw" ||
    cleaned === "zh-hk" ||
    cleaned === "zh-hant" ||
    cleaned === "zh-mo"
  ) {
    return "zh-Hant";
  }
  if (cleaned === "pt-pt") return "pt-PT";
  if (cleaned === "sr-latn") return "sr-Latn";

  const base = cleaned.split(/[-_]/)[0] || cleaned;
  if (BING_UNSUPPORTED_BASE_LANGS.has(base)) {
    return null;
  }

  const map: Record<string, string> = {
    mn: "mn-Cyrl",
    sr: "sr-Cyrl",
    no: "nb",
    nn: "nb",
    tl: "fil",
    iw: "he",
    ji: "yi",
    in: "id",
  };

  return map[base] ?? base;
}

export function mapToYandexLangCode(rawLang: string): string {
  const cleaned = String(rawLang || "")
    .trim()
    .toLowerCase();
  if (!cleaned) return "en";

  const base = cleaned.split(/[-_]/)[0] || cleaned;
  const map: Record<string, string> = {
    nb: "no",
    nn: "no",
    fil: "tl",
    iw: "he",
    in: "id",
    ji: "yi",
  };

  return map[base] ?? base;
}

/**
 * Maps all 63 VOT summary languages (+ extra codes) to exact MADLAD-400
 * dropdown enum labels on `darylalim/madlad-400-translate` (`<Name> (<code>)`).
 */
const MADLAD_ENUM_BY_BASE_LANG: Readonly<Record<string, string>> = {
  af: "Afrikaans (af)",
  am: "Amharic (am)",
  ar: "Arabic (ar)",
  az: "Azerbaijani (az)",
  ba: "Bashkir (ba)",
  be: "Belarusian (be)",
  bg: "Bulgarian (bg)",
  bn: "Bengali (bn)",
  bs: "Bosnian (bs)",
  ca: "Catalan (ca)",
  cs: "Czech (cs)",
  cv: "Chuvash (cv)",
  cy: "Welsh (cy)",
  da: "Danish (da)",
  de: "German (de)",
  el: "Greek (el)",
  en: "English (en)",
  eo: "Esperanto (eo)",
  es: "Spanish (es)",
  et: "Estonian (et)",
  eu: "Basque (eu)",
  fa: "Persian (fa)",
  fi: "Finnish (fi)",
  fil: "Filipino (fil)",
  fr: "French (fr)",
  ga: "Irish (ga)",
  gl: "Galician (gl)",
  he: "Hebrew (he)",
  hi: "Hindi (hi)",
  hr: "Croatian (hr)",
  ht: "Haitian Creole (ht)",
  hu: "Hungarian (hu)",
  hy: "Armenian (hy)",
  id: "Indonesian (id)",
  is: "Icelandic (is)",
  it: "Italian (it)",
  iw: "Hebrew (he)",
  ja: "Japanese (ja)",
  jv: "Javanese (jv)",
  ka: "Georgian (ka)",
  kk: "Kazakh (kk)",
  km: "Khmer (km)",
  kn: "Kannada (kn)",
  ko: "Korean (ko)",
  ky: "Kyrghyz (ky)",
  lo: "Lao (lo)",
  lt: "Lithuanian (lt)",
  lv: "Latvian (lv)",
  mg: "Malagasy (mg)",
  mhr: "Meadow Mari (chm)",
  mi: "Maori (mi)",
  mk: "Macedonian (mk)",
  ml: "Malayalam (ml)",
  mn: "Mongolian (mn)",
  ms: "Malay (ms)",
  mt: "Maltese (mt)",
  my: "Myanmar (Burmese) (my)",
  nb: "Norwegian (no)",
  ne: "Nepali (ne)",
  nl: "Dutch (nl)",
  nn: "Norwegian (no)",
  no: "Norwegian (no)",
  os: "Ossetian (os)",
  pa: "Punjabi (pa)",
  pl: "Polish (pl)",
  pt: "Portuguese (pt)",
  ro: "Romanian (ro)",
  ru: "Russian (ru)",
  sah: "Yakut (sah)",
  si: "Sinhala (si)",
  sk: "Slovak (sk)",
  sl: "Slovenian (sl)",
  sq: "Albanian (sq)",
  sr: "Serbian (sr)",
  su: "Sundanese (su)",
  sv: "Swedish (sv)",
  sw: "Swahili (sw)",
  tg: "Tajik (tg)",
  th: "Thai (th)",
  tl: "Filipino (fil)",
  tr: "Turkish (tr)",
  tt: "Tatar (tt)",
  udm: "Udmurt (udm)",
  uk: "Ukrainian (uk)",
  ur: "Urdu (ur)",
  uz: "Uzbek (uz)",
  vi: "Vietnamese (vi)",
  zh: "Mandarin Chinese (zh)",
  zu: "Zulu (zu)",
};

export function mapToMadladLanguageName(rawLang: string): string | null {
  const base = getBaseLang(rawLang);
  return MADLAD_ENUM_BY_BASE_LANG[base] ?? null;
}

/**
 * Resolves the empirical v5 routing strategy for `(fromLang -> toLang)`.
 */
export function resolveLanguageRoutingStrategy(
  fromLang: string,
  toLang: string,
  options: { experimentalMadlad?: boolean; isPrivateCloudVideo?: boolean } = {},
): TranslationRoutingStrategy {
  const fromBase = getBaseLang(fromLang || "ru");
  const toBase = getBaseLang(toLang);

  if (fromBase === toBase) {
    return "direct-google";
  }

  if (
    options.experimentalMadlad &&
    !options.isPrivateCloudVideo &&
    mapToMadladLanguageName(toBase)
  ) {
    return "experimental-madlad";
  }

  if (SLAVIC_CYRILLIC_SOURCE_LANGS.has(fromBase)) {
    if (YANDEX_NATIVE_DIRECT_FROM_RU_LANGS.has(toBase)) {
      return "direct-yandex";
    }
    if (BING_LLM_PRIMARY_LANGS.has(toBase)) {
      return "direct-contextual";
    }
  }

  if (mapToGoogleLangCode(toLang)) {
    return "direct-google";
  }

  if (
    SLAVIC_CYRILLIC_SOURCE_LANGS.has(fromBase) &&
    ENGLISH_PIVOT_FALLBACK_FROM_SLAVIC_LANGS.has(toBase)
  ) {
    return "english-pivot";
  }

  return mapToBingLangCode(toLang) ? "direct-contextual" : "direct-yandex";
}

/**
 * Returns the exact ordered provider fallback chain for `(fromLang -> toLang)` in v5.
 */
export function resolveProviderChainForLanguage(
  fromLang: string,
  toLang: string,
  options: { experimentalMadlad?: boolean; isPrivateCloudVideo?: boolean } = {},
): TranslationProviderId[] {
  const strategy = resolveLanguageRoutingStrategy(fromLang, toLang, options);
  const canGoogle = Boolean(mapToGoogleLangCode(toLang));
  const canBing = Boolean(mapToBingLangCode(toLang));
  const canMadlad =
    Boolean(options.experimentalMadlad) &&
    !options.isPrivateCloudVideo &&
    Boolean(mapToMadladLanguageName(toLang));

  const chain: TranslationProviderId[] = [];
  const push = (p: TranslationProviderId) => {
    if (!chain.includes(p)) chain.push(p);
  };

  if (canMadlad) {
    push("madlad-400");
  }

  if (strategy === "direct-yandex") {
    push("yandex-browser-html");
    if (canGoogle) push("google-clients-html");
    push("yandex-web-html");
    if (canGoogle) push("google-gtx");
    push("foswly-worker");
    return chain;
  }

  if (strategy === "direct-contextual") {
    if (canBing) push("bing-llm");
    if (canGoogle) push("google-clients-html");
    if (canGoogle) push("google-gtx");
    push("yandex-browser-html");
    push("yandex-web-html");
    push("foswly-worker");
    return chain;
  }

  // `direct-google` (and post-madlad fallback):
  // For former pivot languages (`af`, `ka`, `bn`, `jv`, `km`, `kn`, `lo`, `mt`, `pa`, `su`, `sw`, `zu`, `ca`, `eu`),
  // Google Clients HTML & Google GTX are direct 1-step neural translators; Bing direct `ru->X` is placed
  // AFTER Yandex HTML on low-resource Slavic->Asian/African pairs to prevent small-LLM hallucinations.
  const toBase = getBaseLang(toLang);
  const preferYandexBeforeBing =
    PREFER_YANDEX_BEFORE_BING_FALLBACK_LANGS.has(toBase);

  if (canGoogle) {
    push("google-clients-html");
  }
  if (!preferYandexBeforeBing && canBing) {
    push("bing-llm");
  }
  if (canGoogle) {
    push("google-gtx");
  }
  push("yandex-browser-html");
  push("yandex-web-html");
  if (preferYandexBeforeBing && canBing) {
    push("bing-llm");
  }
  push("foswly-worker");

  return chain;
}

export function postProcessTargetLanguageTypography(
  text: string,
  targetLang: string,
): string {
  if (!text) return text;
  const base = getBaseLang(targetLang);
  if (base === "af") {
    return text.replace(/([\p{L}\p{N}])'n\b/gu, "$1 'n");
  }
  return text;
}

function verifyNotUntranslatedCyrillicEcho(
  inputs: string[],
  outputs: string[],
  fromLang: string,
  toLang: string,
): boolean {
  const fromBase = getBaseLang(fromLang || "ru");
  const toBase = getBaseLang(toLang);
  if (fromBase === toBase || CYRILLIC_TARGET_LANGS.has(toBase)) {
    return true;
  }

  const inputJoined = inputs.join(" ");
  const outputJoined = outputs.join(" ");
  const inCyr = inputJoined.match(/[\u0400-\u04FF]/g)?.length ?? 0;
  if (inCyr < 10) {
    return true;
  }

  const outCyr = outputJoined.match(/[\u0400-\u04FF]/g)?.length ?? 0;
  return outCyr < inCyr * 0.65;
}

export function verifyNoDegenerateRepetition(
  outputs: ReadonlyArray<string>,
): boolean {
  for (const line of outputs) {
    // Catch T5/MADLAD autoregressive repetition loops like "1600 МГц 1600 МГц 1600 МГц" or "aeaeaeaeaeae"
    if (/(.{4,24})\1{3,}/u.test(line)) {
      return false;
    }
  }
  return true;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  1. Experimental MADLAD-400 Public Gradio v6 Provider                      */
/* ────────────────────────────────────────────────────────────────────────── */

type ChunkExecutionTelemetry = {
  outputs: string[];
  queueWaitMs: number;
  retriesUsed: number;
  madladModel?: string;
  madladInstance?: string;
};

async function translateSingleChunkMadlad400(
  chunk: ChapterGroupChunk,
  fromLang: string,
  toLang: string,
  signal?: AbortSignal,
): Promise<ChunkExecutionTelemetry> {
  const targetLangName = mapToMadladLanguageName(toLang);
  if (!targetLangName) {
    throw new ProviderHttpError(
      `MADLAD-400 does not map language '${toLang}'`,
      400,
    );
  }

  const profile = PROVIDER_PROFILES["madlad-400"];
  const outputs: string[] = [];
  let totalQueueWaitMs = 0;

  // MADLAD-400 T5 is a sentence/short-paragraph encoder-decoder without multiline
  // `⟦0⟧` instruction tuning; translate each segment cleanly inside the small chunk.
  for (const seg of chunk.segments) {
    if (signal?.aborted) throw makeAbortError();
    const cleanInput = seg.text.trim();
    if (!cleanInput) {
      outputs.push("");
      continue;
    }

    // Dynamic token budget (`<= 256`) minimizes ZeroGPU reservation (`30 + tokens//8`s)
    const estimatedTokens = Math.max(
      48,
      Math.min(256, Math.ceil(cleanInput.length * 1.15)),
    );

    const tEnqueue = Date.now();
    const callRes = await summaryFetch(
      `${MADLAD_PRIMARY_INSTANCE_URL}/gradio_api/call/translate`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          data: [cleanInput, targetLangName, estimatedTokens, 1, 1.0],
        }),
        timeout: 8_000,
        forceGmXhr: true,
        signal,
      },
    );

    if (!callRes.ok) {
      throw new ProviderHttpError(
        `MADLAD-400 enqueue HTTP ${callRes.status}`,
        callRes.status,
      );
    }

    const callData = (await callRes.json()) as {
      event_id?: string;
      error?: string;
    };
    if (!callData?.event_id) {
      throw new ProviderHttpError(
        `MADLAD-400 missing event_id (${callData?.error || "invalid queue response"})`,
        502,
      );
    }

    const sseRes = await summaryFetch(
      `${MADLAD_PRIMARY_INSTANCE_URL}/gradio_api/call/translate/${encodeURIComponent(callData.event_id)}`,
      {
        method: "GET",
        headers: {
          Accept: "text/event-stream",
        },
        timeout: profile.timeoutMs,
        forceGmXhr: true,
        signal,
      },
    );

    totalQueueWaitMs += Math.max(0, Date.now() - tEnqueue);

    if (!sseRes.ok) {
      throw new ProviderHttpError(
        `MADLAD-400 stream HTTP ${sseRes.status}`,
        sseRes.status,
      );
    }

    const sseRaw = await sseRes.text();
    const parsedSse = parseGradioSseTranslation(sseRaw);
    if (parsedSse.error) {
      const isQuota = /zerogpu|quota|exceeded|rate/i.test(parsedSse.error);
      throw new ProviderHttpError(
        `MADLAD-400 Gradio error: ${parsedSse.error}`,
        isQuota ? 429 : 502,
      );
    }
    if (!parsedSse.translation) {
      throw new ProviderHttpError(
        "MADLAD-400 returned empty SSE translation",
        502,
      );
    }

    outputs.push(
      postProcessTargetLanguageTypography(parsedSse.translation, toLang),
    );
  }

  if (!verifyNoDegenerateRepetition(outputs)) {
    throw new ProviderHttpError(
      "MADLAD-400 T5 degenerate token repetition detected",
      422,
    );
  }

  if (
    !verifyNotUntranslatedCyrillicEcho(
      chunk.segments.map((s) => s.text),
      outputs,
      fromLang,
      toLang,
    )
  ) {
    throw new ProviderHttpError(
      "MADLAD-400 echoed untranslated source text",
      422,
    );
  }

  return {
    outputs,
    queueWaitMs: totalQueueWaitMs,
    retriesUsed: 0,
    madladModel: MADLAD_PRIMARY_MODEL_ID,
    madladInstance: MADLAD_PRIMARY_INSTANCE_URL,
  };
}

export function parseGradioSseTranslation(sseText: string): {
  translation: string | null;
  error: string | null;
} {
  const lines = String(sseText || "").split(/\r?\n/);
  let currentEvent = "";

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith("event:")) {
      currentEvent = line.slice(6).trim().toLowerCase();
      continue;
    }
    if (!line.startsWith("data:")) continue;
    const payloadStr = line.slice(5).trim();
    if (!payloadStr || payloadStr === "null") {
      if (currentEvent === "error") {
        return { translation: null, error: "Gradio runtime error (null)" };
      }
      continue;
    }

    try {
      const parsed = JSON.parse(payloadStr) as unknown;
      if (currentEvent === "error") {
        const errMsg =
          parsed && typeof parsed === "object" && "error" in parsed
            ? String((parsed as { error?: unknown }).error || "Gradio error")
            : String(parsed);
        return { translation: null, error: errMsg };
      }
      if (currentEvent === "complete" && Array.isArray(parsed)) {
        const first = parsed[0];
        if (typeof first === "string" && first.trim()) {
          return { translation: first.trim(), error: null };
        }
      }
    } catch {
      // Ignore intermediate heartbeat/log JSON fragments.
    }
  }

  return { translation: null, error: null };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  2. Google Translate Contextual Providers (Clients5 HTML + GTX Endpoint)   */
/* ────────────────────────────────────────────────────────────────────────── */

async function translateSingleChunkGoogleClientsHtml(
  chunk: ChapterGroupChunk,
  fromLang: string,
  toLang: string,
  exactTerms?: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<ChunkExecutionTelemetry> {
  const gTo = mapToGoogleLangCode(toLang);
  if (!gTo) {
    throw new ProviderHttpError(
      `Google Translate does not support language '${toLang}'`,
      400,
    );
  }
  const gFrom = fromLang ? (mapToGoogleLangCode(fromLang) ?? "auto") : "auto";
  const htmlPayload = buildYandexHtmlPayload(chunk.segments, exactTerms);
  const profile = PROVIDER_PROFILES["google-clients-html"];

  let retriesUsed = 0;
  for (let attempt = 0; attempt <= profile.maxRetries; attempt += 1) {
    if (signal?.aborted) throw makeAbortError();
    retriesUsed = attempt;

    const params = new URLSearchParams({
      client: "dict-chrome-ex",
      sl: gFrom,
      tl: gTo,
      format: "html",
    });

    const res = await summaryFetch(
      `https://clients5.google.com/translate_a/t?${params.toString()}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
          "User-Agent": DEFAULT_UA,
        },
        body: new URLSearchParams({ q: htmlPayload }).toString(),
        timeout: profile.timeoutMs,
        forceGmXhr: true,
        signal,
      },
    );

    if (!res.ok) {
      if (
        res.status === 429 ||
        res.status === 401 ||
        res.status === 403 ||
        attempt === profile.maxRetries
      ) {
        throw new ProviderHttpError(
          `Google Clients HTML HTTP ${res.status}`,
          res.status,
        );
      }
      continue;
    }

    const rawBody = await res.text();
    if (rawBody.trim().startsWith("<")) {
      throw new ProviderHttpError(
        "Google Clients HTML returned challenge/HTML error page",
        429,
      );
    }

    let data: unknown;
    try {
      data = JSON.parse(rawBody);
    } catch {
      throw new ProviderHttpError("Google Clients HTML invalid JSON", 502);
    }

    let translatedHtml = "";
    if (Array.isArray(data)) {
      if (typeof data[0] === "string") {
        translatedHtml = data[0];
      } else if (Array.isArray(data[0]) && typeof data[0][0] === "string") {
        translatedHtml = data[0][0];
      }
    } else if (
      data &&
      typeof data === "object" &&
      Array.isArray(
        (data as { sentences?: Array<{ trans?: string }> }).sentences,
      )
    ) {
      translatedHtml = (
        (data as { sentences: Array<{ trans?: string }> }).sentences || []
      )
        .map((s) => s.trans || "")
        .join("");
    }

    const parsed = parseYandexHtmlPayload(
      translatedHtml,
      chunk.segments.length,
      toLang,
    );
    if (!parsed) {
      if (attempt < profile.maxRetries) continue;
      throw new ProviderHttpError(
        "Google Clients HTML structural data-s integrity check failed",
        422,
      );
    }

    if (
      !verifyNotUntranslatedCyrillicEcho(
        chunk.segments.map((s) => s.text),
        parsed,
        fromLang,
        toLang,
      )
    ) {
      throw new ProviderHttpError(
        "Google Clients HTML echoed untranslated source text",
        422,
      );
    }

    return {
      outputs: parsed,
      queueWaitMs: 0,
      retriesUsed,
    };
  }

  throw new ProviderHttpError("Google Clients HTML exhausted retries", 502);
}

async function translateSingleChunkGoogleGtx(
  chunk: ChapterGroupChunk,
  fromLang: string,
  toLang: string,
  signal?: AbortSignal,
): Promise<ChunkExecutionTelemetry> {
  const gTo = mapToGoogleLangCode(toLang);
  if (!gTo) {
    throw new ProviderHttpError(
      `Google GTX does not support language '${toLang}'`,
      400,
    );
  }
  const gFrom = fromLang ? (mapToGoogleLangCode(fromLang) ?? "auto") : "auto";
  const payloadText = formatMarkedChunk(chunk.segments);
  const profile = PROVIDER_PROFILES["google-gtx"];

  let retriesUsed = 0;
  for (let attempt = 0; attempt <= profile.maxRetries; attempt += 1) {
    if (signal?.aborted) throw makeAbortError();
    retriesUsed = attempt;

    const params = new URLSearchParams({
      client: "gtx",
      sl: gFrom,
      tl: gTo,
      dt: "t",
      dj: "1",
    });

    const res = await summaryFetch(
      `https://translate.googleapis.com/translate_a/single?${params.toString()}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
          "User-Agent": DEFAULT_UA,
        },
        body: new URLSearchParams({ q: payloadText }).toString(),
        timeout: profile.timeoutMs,
        forceGmXhr: true,
        signal,
      },
    );

    if (!res.ok) {
      if (
        res.status === 429 ||
        res.status === 401 ||
        res.status === 403 ||
        attempt === profile.maxRetries
      ) {
        throw new ProviderHttpError(
          `Google GTX HTTP ${res.status}`,
          res.status,
        );
      }
      continue;
    }

    const rawBody = await res.text();
    if (rawBody.trim().startsWith("<")) {
      throw new ProviderHttpError(
        "Google GTX returned HTML rate-limit challenge",
        429,
      );
    }

    let json: { sentences?: Array<{ trans?: string }> } | unknown[];
    try {
      json = JSON.parse(rawBody);
    } catch {
      throw new ProviderHttpError("Google GTX invalid JSON payload", 502);
    }

    let translatedBlock = "";
    if (Array.isArray(json)) {
      const sentencesArr = Array.isArray(json[0]) ? json[0] : [];
      translatedBlock = sentencesArr
        .map((item: unknown) =>
          Array.isArray(item) && typeof item[0] === "string" ? item[0] : "",
        )
        .join("");
    } else if (
      json &&
      typeof json === "object" &&
      Array.isArray(json.sentences)
    ) {
      translatedBlock = json.sentences.map((s) => s?.trans || "").join("");
    }

    if (!translatedBlock.trim()) {
      throw new ProviderHttpError("Google GTX returned empty translation", 502);
    }

    const parsed = parseMarkedChunkResponse(
      translatedBlock,
      chunk.segments.length,
    );
    if (!parsed) {
      if (attempt < profile.maxRetries) continue;
      throw new ProviderHttpError(
        "Google GTX structural marker integrity check failed",
        422,
      );
    }

    if (
      !verifyNotUntranslatedCyrillicEcho(
        chunk.segments.map((s) => s.text),
        parsed,
        fromLang,
        toLang,
      )
    ) {
      throw new ProviderHttpError(
        "Google GTX echoed untranslated source text",
        422,
      );
    }

    return {
      outputs: parsed.map((line) =>
        postProcessTargetLanguageTypography(line, toLang),
      ),
      queueWaitMs: 0,
      retriesUsed,
    };
  }

  throw new ProviderHttpError("Google GTX exhausted retry attempts", 502);
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  3. Bing Web LLM Translator Session & Transport                            */
/* ────────────────────────────────────────────────────────────────────────── */

type BingWebSession = {
  key: string;
  token: string;
  ig: string;
  iid: string;
  expiresAt: number;
};

let cachedBingSession: BingWebSession | null = null;
let pendingBingSessionPromise: Promise<BingWebSession> | null = null;

async function fetchBingWebSession(
  signal?: AbortSignal,
  forceRefresh = false,
): Promise<BingWebSession> {
  const now = Date.now();
  if (!forceRefresh && cachedBingSession && cachedBingSession.expiresAt > now) {
    return cachedBingSession;
  }
  if (!forceRefresh && pendingBingSessionPromise) {
    return await pendingBingSessionPromise;
  }

  const promise = (async (): Promise<BingWebSession> => {
    const res = await summaryFetch("https://www.bing.com/translator", {
      method: "GET",
      headers: {
        "User-Agent": DEFAULT_UA,
        Accept: "text/html,application/xhtml+xml",
      },
      timeout: 8_000,
      forceGmXhr: true,
      signal,
    });

    if (!res.ok) {
      throw new ProviderHttpError(
        `Bing session HTTP ${res.status}`,
        res.status,
      );
    }

    const html = await res.text();
    const helperMatch =
      /var\s+params_AbusePreventionHelper\s*=\s*\[\s*(\d+)\s*,\s*"([^"]+)"\s*,\s*(\d+)\s*\]/.exec(
        html,
      );
    if (!helperMatch) {
      throw new ProviderHttpError("Bing abuse-prevention token not found", 502);
    }

    const [, key, token, rawMaxAge] = helperMatch;
    const ig =
      /"ig"\s*:\s*"([^"]+)"/i.exec(html)?.[1] ??
      /IG\s*:\s*"([^"]+)"/.exec(html)?.[1] ??
      cryptoRandomHex(32).toUpperCase();
    const iid = /data-iid="([^"]+)"/i.exec(html)?.[1] || "translator.5026";
    const ttlMs = Math.max(
      60_000,
      Math.min(Number(rawMaxAge) || 600_000, 1_500_000) - 30_000,
    );

    const session: BingWebSession = {
      key,
      token,
      ig,
      iid,
      expiresAt: Date.now() + ttlMs,
    };
    cachedBingSession = session;
    return session;
  })().finally(() => {
    pendingBingSessionPromise = null;
  });

  pendingBingSessionPromise = promise;
  return await promise;
}

export function formatMarkedChunk(
  segments: ReadonlyArray<ChunkSegment>,
): string {
  if (segments.length === 1) {
    return segments[0].text;
  }
  return segments.map((seg, idx) => `⟦${idx}⟧ ${seg.text}`).join("\n");
}

/**
 * Parses `⟦0⟧ .. ⟦N-1⟧` markers with strict structural integrity checks.
 * Also safely recovers when an LLM/NMT omits ONLY the leading `⟦0⟧` prefix while
 * keeping `⟦1⟧ .. ⟦N-1⟧` in exact ascending order with non-empty leading text.
 */
export function parseMarkedChunkResponse(
  translatedRaw: string,
  expectedCount: number,
): string[] | null {
  const cleaned = String(translatedRaw || "").trim();
  if (!cleaned) return null;

  if (expectedCount === 1) {
    const stripped = cleaned.replace(/^⟦0⟧\s*/, "").trim();
    if (!stripped || /[⟦⟧]/.test(stripped)) return null;
    return [stripped];
  }

  const markerRe = /⟦\s*(\d+)\s*⟧/g;
  const matches = Array.from(cleaned.matchAll(markerRe));

  // Safe recovery if only leading ⟦0⟧ was omitted before ⟦1⟧..⟦N-1⟧
  if (
    matches.length === expectedCount - 1 &&
    Number.parseInt(matches[0][1], 10) === 1 &&
    (matches[0].index ?? 0) > 0
  ) {
    const firstSlice = cleaned.slice(0, matches[0].index ?? 0).trim();
    if (firstSlice && !/[⟦⟧]/.test(firstSlice)) {
      const outputs: string[] = [firstSlice];
      for (let i = 0; i < matches.length; i += 1) {
        const m = matches[i];
        if (Number.parseInt(m[1], 10) !== i + 1) return null;
        const startOffset = (m.index ?? 0) + m[0].length;
        const endOffset =
          i + 1 < matches.length
            ? (matches[i + 1].index ?? cleaned.length)
            : cleaned.length;
        const slice = cleaned.slice(startOffset, endOffset).trim();
        if (!slice || /[⟦⟧]/.test(slice)) return null;
        outputs.push(slice);
      }
      return outputs;
    }
  }

  if (matches.length !== expectedCount) {
    return null;
  }

  const outputs: string[] = [];
  for (let i = 0; i < expectedCount; i += 1) {
    const m = matches[i];
    const parsedIdx = Number.parseInt(m[1], 10);
    if (parsedIdx !== i) {
      return null;
    }
    const startOffset = (m.index ?? 0) + m[0].length;
    const endOffset =
      i + 1 < expectedCount
        ? (matches[i + 1].index ?? cleaned.length)
        : cleaned.length;
    const slice = cleaned.slice(startOffset, endOffset).trim();
    if (!slice || /[⟦⟧]/.test(slice)) {
      return null;
    }
    outputs.push(slice);
  }

  return outputs;
}

async function translateSingleChunkBing(
  chunk: ChapterGroupChunk,
  fromLang: string,
  toLang: string,
  signal?: AbortSignal,
): Promise<ChunkExecutionTelemetry> {
  const bingTo = mapToBingLangCode(toLang);
  if (!bingTo) {
    throw new ProviderHttpError(
      `Language '${toLang}' is not supported by Bing translator`,
      400,
    );
  }
  const bingFrom = fromLang
    ? (mapToBingLangCode(fromLang) ?? "auto-detect")
    : "auto-detect";
  const payloadText = formatMarkedChunk(chunk.segments);
  const profile = PROVIDER_PROFILES["bing-llm"];

  for (let attempt = 0; attempt <= profile.maxRetries; attempt += 1) {
    if (signal?.aborted) throw makeAbortError();
    const session = await fetchBingWebSession(signal, attempt > 0);
    const params = new URLSearchParams({
      isVertical: "1",
      IG: session.ig,
      IID: session.iid,
    });

    const body = new URLSearchParams({
      fromLang: bingFrom,
      to: bingTo,
      tryFetchingGenderDebiasedTranslations: "true",
      token: session.token,
      key: session.key,
      text: payloadText,
    }).toString();

    const res = await summaryFetch(
      `https://www.bing.com/ttranslatev3?${params.toString()}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": DEFAULT_UA,
        },
        body,
        timeout: profile.timeoutMs,
        forceGmXhr: true,
        signal,
      },
    );

    if (!res.ok) {
      if (attempt === 0 && (res.status === 401 || res.status === 403)) {
        continue;
      }
      throw new ProviderHttpError(
        `Bing translate HTTP ${res.status}`,
        res.status,
      );
    }

    const data = (await res.json()) as
      | Array<{ translations?: Array<{ text?: string }> }>
      | { statusCode?: number; errorMessage?: string };

    if (!Array.isArray(data)) {
      if (
        attempt === 0 &&
        (data?.statusCode === 205 || data?.statusCode === 401)
      ) {
        continue;
      }
      throw new ProviderHttpError(
        `Bing translate API error (${String(data?.statusCode ?? "unknown")}): ${data?.errorMessage || "invalid response"}`,
        data?.statusCode,
      );
    }

    const translatedBlock = data[0]?.translations?.[0]?.text;
    if (typeof translatedBlock !== "string" || !translatedBlock.trim()) {
      throw new ProviderHttpError(
        "Bing translate returned empty translation",
        502,
      );
    }

    const parsed = parseMarkedChunkResponse(
      translatedBlock,
      chunk.segments.length,
    );
    if (!parsed) {
      if (attempt < profile.maxRetries) continue;
      throw new ProviderHttpError(
        "Bing translate structural marker integrity check failed",
        422,
      );
    }

    if (
      !verifyNotUntranslatedCyrillicEcho(
        chunk.segments.map((s) => s.text),
        parsed,
        fromLang,
        toLang,
      )
    ) {
      throw new ProviderHttpError(
        "Bing translate echoed untranslated source text",
        422,
      );
    }

    return {
      outputs: parsed.map((line) =>
        postProcessTargetLanguageTypography(line, toLang),
      ),
      queueWaitMs: 0,
      retriesUsed: attempt,
    };
  }

  throw new ProviderHttpError("Bing translate exhausted retry attempts", 502);
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  4. Direct Yandex Browser & Yandex Web HTML Translators                    */
/* ────────────────────────────────────────────────────────────────────────── */

function cryptoRandomHex(length: number): string {
  let out = "";
  while (out.length < length) {
    out += Math.floor(Math.random() * 16).toString(16);
  }
  return out.slice(0, length);
}

const yandexWebSid = `${Date.now().toString(16)}${cryptoRandomHex(16)}`.slice(
  0,
  16,
);
let yandexWebReqCounter = 0;

export function buildYandexHtmlPayload(
  segments: ReadonlyArray<ChunkSegment>,
  exactTerms?: ReadonlySet<string>,
): string {
  return segments
    .map(
      (seg, idx) =>
        `<p data-s="${idx}">${wrapInvariantTechTermsHtml(seg.text, exactTerms)}</p>`,
    )
    .join("");
}

export function parseYandexHtmlPayload(
  rawHtml: string,
  expectedCount: number,
  targetLang: string,
): string[] | null {
  if (typeof rawHtml !== "string" || !rawHtml.trim()) {
    return null;
  }

  const baseLang = getBaseLang(targetLang);
  const needsWordSpacing = !CJK_NO_SPACE_LANGS.has(baseLang);

  const outputs = new Array<string | undefined>(expectedCount);
  const blockRe =
    /<(?:p|div)\b[^>]*\bdata-s=["']\s*(\d+)\s*["'][^>]*>([\s\S]*?)<\/(?:p|div)>/gi;

  for (const match of rawHtml.matchAll(blockRe)) {
    const idx = Number.parseInt(match[1], 10);
    if (!Number.isInteger(idx) || idx < 0 || idx >= expectedCount) {
      continue;
    }

    let inner = match[2];
    if (needsWordSpacing) {
      inner = inner
        .replace(/([\p{L}\p{N}])(<span\b[^>]*>)/gu, "$1 $2")
        .replace(/(<\/span>)([\p{L}\p{N}])/gu, "$1 $2");
    }

    // Decode the translated HTML through a real parser. Removing tags with a
    // regex can expose a new tag after adjacent tokens are concatenated.
    // textContent is always plain text; it is never interpreted as markup.
    if (typeof DOMParser === "undefined") return null;
    let innerText: string;
    try {
      innerText =
        new DOMParser().parseFromString(`<body>${inner}</body>`, "text/html")
          .body.textContent ?? "";
    } catch {
      return null;
    }
    const plain = postProcessTargetLanguageTypography(
      innerText
        .replace(/\s+/g, " ")
        .replace(/\s+([.,;:!?])(?=\s|$)/g, "$1")
        .trim(),
      targetLang,
    );

    if (!plain) {
      return null;
    }
    outputs[idx] = plain;
  }

  const finalized: string[] = [];
  for (let i = 0; i < expectedCount; i += 1) {
    const val = outputs[i];
    if (typeof val !== "string" || !val.trim()) {
      return null;
    }
    finalized.push(val);
  }

  return finalized;
}

async function translateSingleChunkYandexBrowserHtml(
  chunk: ChapterGroupChunk,
  fromLang: string,
  toLang: string,
  exactTerms?: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<ChunkExecutionTelemetry> {
  const yaTo = mapToYandexLangCode(toLang);
  const yaFrom = fromLang ? mapToYandexLangCode(fromLang) : "";
  const langParam = yaFrom ? `${yaFrom}-${yaTo}` : yaTo;
  const htmlPayload = buildYandexHtmlPayload(chunk.segments, exactTerms);
  const profile = PROVIDER_PROFILES["yandex-browser-html"];

  const params = new URLSearchParams([
    ["srv", "browser_video_translation"],
    ["lang", langParam],
    ["format", "html"],
    ["text", htmlPayload],
  ]);

  const body = new URLSearchParams({
    maxRetryCount: "2",
    fetchAbortTimeout: "500",
  }).toString();

  const res = await summaryFetch(
    `https://browser.translate.yandex.net/api/v1/tr.json/translate?${params.toString()}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": DEFAULT_UA,
      },
      body,
      timeout: profile.timeoutMs,
      forceGmXhr: true,
      signal,
    },
  );

  if (!res.ok) {
    throw new ProviderHttpError(
      `Yandex Browser HTML HTTP ${res.status}`,
      res.status,
    );
  }

  const data = (await res.json()) as {
    code?: number;
    message?: string;
    text?: string[];
  };
  if (
    (data.code && data.code > 399) ||
    !Array.isArray(data.text) ||
    !data.text[0]
  ) {
    throw new ProviderHttpError(
      `Yandex Browser HTML API error: ${data.message || String(data.code ?? "empty")}`,
      data.code,
    );
  }

  const parsed = parseYandexHtmlPayload(
    data.text[0],
    chunk.segments.length,
    toLang,
  );
  if (!parsed) {
    throw new ProviderHttpError(
      "Yandex Browser HTML structural integrity check failed",
      422,
    );
  }

  if (
    !verifyNotUntranslatedCyrillicEcho(
      chunk.segments.map((s) => s.text),
      parsed,
      fromLang,
      toLang,
    )
  ) {
    throw new ProviderHttpError(
      "Yandex Browser HTML echoed untranslated source text",
      422,
    );
  }

  return {
    outputs: parsed,
    queueWaitMs: 0,
    retriesUsed: 0,
  };
}

async function translateSingleChunkYandexWebHtml(
  chunk: ChapterGroupChunk,
  fromLang: string,
  toLang: string,
  exactTerms?: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<ChunkExecutionTelemetry> {
  const yaTo = mapToYandexLangCode(toLang);
  const yaFrom = fromLang ? mapToYandexLangCode(fromLang) : "auto";
  const htmlPayload = buildYandexHtmlPayload(chunk.segments, exactTerms);
  const profile = PROVIDER_PROFILES["yandex-web-html"];

  const yu = `${Math.floor(1e9 + Math.random() * 9e9)}${Math.floor(1e8 + Math.random() * 9e8)}`;
  const yum = String(Math.floor(Date.now() * 1_000_000));
  const id = `${yandexWebSid}-${yandexWebReqCounter++}-0`;

  const params = new URLSearchParams({
    srv: "tr-image",
    yu,
    yum,
    id,
    source_lang: yaFrom,
    target_lang: yaTo,
    reason: "ocr",
    format: "html",
    strategy: "0",
    disable_cache: "false",
  });

  const body = new URLSearchParams([
    ["options", "4"],
    ["text", htmlPayload],
  ]).toString();

  const res = await summaryFetch(
    `https://translate.yandex.net/api/v1/tr.json/translate?${params.toString()}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": DEFAULT_UA,
        Origin: "https://translate.yandex.ru",
        Referer: "https://translate.yandex.ru/",
      },
      body,
      timeout: profile.timeoutMs,
      forceGmXhr: true,
      signal,
    },
  );

  if (!res.ok) {
    throw new ProviderHttpError(
      `Yandex Web HTML HTTP ${res.status}`,
      res.status,
    );
  }

  const data = (await res.json()) as {
    code?: number;
    message?: string;
    text?: string[];
  };
  if (
    data.message ||
    (data.code && data.code > 399) ||
    !Array.isArray(data.text) ||
    !data.text[0]
  ) {
    throw new ProviderHttpError(
      `Yandex Web HTML API error: ${data.message || String(data.code ?? "empty")}`,
      data.code,
    );
  }

  const parsed = parseYandexHtmlPayload(
    data.text[0],
    chunk.segments.length,
    toLang,
  );
  if (!parsed) {
    throw new ProviderHttpError(
      "Yandex Web HTML structural integrity check failed",
      422,
    );
  }

  if (
    !verifyNotUntranslatedCyrillicEcho(
      chunk.segments.map((s) => s.text),
      parsed,
      fromLang,
      toLang,
    )
  ) {
    throw new ProviderHttpError(
      "Yandex Web HTML echoed untranslated source text",
      422,
    );
  }

  return {
    outputs: parsed,
    queueWaitMs: 0,
    retriesUsed: 0,
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  5. Cloudflare Worker Fallback (Final Non-Silent Tier)                     */
/* ────────────────────────────────────────────────────────────────────────── */

async function translateSingleChunkFoswlyWorker(
  chunk: ChapterGroupChunk,
  fromLang: string,
  toLang: string,
  signal?: AbortSignal,
): Promise<ChunkExecutionTelemetry> {
  const yaTo = mapToYandexLangCode(toLang);
  const yaFrom = fromLang ? mapToYandexLangCode(fromLang) : "";
  const langPair = yaFrom ? `${yaFrom}-${yaTo}` : yaTo;
  const texts = chunk.segments.map((s) => s.text);
  const profile = PROVIDER_PROFILES["foswly-worker"];

  const res = await summaryFetch(`${foswlyTranslateUrl}/translate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      text: texts,
      lang: langPair,
      service: "yandexbrowser",
    }),
    timeout: profile.timeoutMs,
    forceGmXhr: true,
    signal,
  });

  if (!res.ok) {
    throw new ProviderHttpError(`FOSWLY worker HTTP ${res.status}`, res.status);
  }

  const data = (await res.json()) as {
    translations?: string[];
    error?: string;
  };
  if (data.error) {
    throw new ProviderHttpError(`FOSWLY worker error: ${data.error}`, 502);
  }

  if (
    !Array.isArray(data.translations) ||
    data.translations.length !== texts.length ||
    data.translations.some((item) => typeof item !== "string" || !item.trim())
  ) {
    throw new ProviderHttpError(
      "FOSWLY worker structural length mismatch",
      422,
    );
  }

  const cleaned = data.translations.map((item) =>
    postProcessTargetLanguageTypography(item.trim(), toLang),
  );
  if (!verifyNotUntranslatedCyrillicEcho(texts, cleaned, fromLang, toLang)) {
    throw new ProviderHttpError(
      "FOSWLY worker returned untranslated source text",
      422,
    );
  }

  return {
    outputs: cleaned,
    queueWaitMs: 0,
    retriesUsed: 0,
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  6. Provider-Adaptive Chapter-Group Chunking with Sliding Sentence Overlap */
/* ────────────────────────────────────────────────────────────────────────── */

export function packLogicalUnitsIntoChunks(
  units: ReadonlyArray<LogicalUnit>,
  maxChars: number,
  globalTitleContext?: string,
  includeSlidingOverlap = true,
): ChapterGroupChunk[] {
  const cleanGlobalTitle = (globalTitleContext || "").trim().slice(0, 120);
  const chunks: ChapterGroupChunk[] = [];

  let currentSegments: ChunkSegment[] = [];
  let currentChars = 0;
  let lastFlushedRealSentence = "";

  const flushCurrent = () => {
    const realSegs = currentSegments.filter((s) => !s.contextOnly);
    if (realSegs.length > 0) {
      lastFlushedRealSentence = realSegs[realSegs.length - 1].text
        .trim()
        .slice(0, 150);
      chunks.push({
        segments: currentSegments,
        totalChars: currentChars,
      });
    }
    currentSegments = [];
    currentChars = 0;
  };

  const startFreshChunkWithContext = (extraUnitTitle?: string) => {
    currentSegments = [];
    currentChars = 0;
    if (
      includeSlidingOverlap &&
      cleanGlobalTitle &&
      cleanGlobalTitle.length + 6 <= maxChars * 0.55
    ) {
      currentSegments.push({
        slotIndex: -1,
        text: cleanGlobalTitle,
        contextOnly: true,
      });
      currentChars += cleanGlobalTitle.length + 6;
    }
    const cleanUnitTitle = (extraUnitTitle || "").trim().slice(0, 110);
    if (
      includeSlidingOverlap &&
      cleanUnitTitle &&
      cleanUnitTitle !== cleanGlobalTitle &&
      currentChars + cleanUnitTitle.length + 6 <= maxChars * 0.6
    ) {
      currentSegments.push({
        slotIndex: -1,
        text: cleanUnitTitle,
        contextOnly: true,
      });
      currentChars += cleanUnitTitle.length + 6;
    }
    if (
      includeSlidingOverlap &&
      lastFlushedRealSentence &&
      lastFlushedRealSentence !== cleanGlobalTitle &&
      lastFlushedRealSentence !== cleanUnitTitle &&
      currentChars + lastFlushedRealSentence.length + 6 <= maxChars * 0.65
    ) {
      currentSegments.push({
        slotIndex: -1,
        text: lastFlushedRealSentence,
        contextOnly: true,
      });
      currentChars += lastFlushedRealSentence.length + 6;
    }
  };

  for (let uIdx = 0; uIdx < units.length; uIdx += 1) {
    const unit = units[uIdx];
    if (unit.segments.length === 0) continue;

    const unitCost = unit.segments.reduce(
      (acc, s) => acc + s.text.length + 6,
      0,
    );

    if (currentSegments.length > 0 && currentChars + unitCost <= maxChars) {
      currentSegments.push(...unit.segments);
      currentChars += unitCost;
      continue;
    }

    if (currentSegments.length > 0) {
      flushCurrent();
    }

    const startsWithGlobalTitle =
      Boolean(cleanGlobalTitle) && unit.segments[0]?.text === cleanGlobalTitle;
    if (
      !startsWithGlobalTitle &&
      (cleanGlobalTitle || lastFlushedRealSentence)
    ) {
      startFreshChunkWithContext();
    }

    if (currentChars + unitCost <= maxChars) {
      currentSegments.push(...unit.segments);
      currentChars += unitCost;
      continue;
    }

    currentSegments = [];
    currentChars = 0;
    if (
      !startsWithGlobalTitle &&
      (cleanGlobalTitle || lastFlushedRealSentence)
    ) {
      startFreshChunkWithContext();
    }

    for (let sIdx = 0; sIdx < unit.segments.length; sIdx += 1) {
      const seg = unit.segments[sIdx];
      const segCost = seg.text.length + 6;

      if (
        currentSegments.some((s) => !s.contextOnly) &&
        currentChars + segCost > maxChars
      ) {
        flushCurrent();
        startFreshChunkWithContext(unit.unitTitleContext);
      }

      currentSegments.push(seg);
      currentChars += segCost;
    }
  }

  flushCurrent();
  return chunks;
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const runners = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (nextIndex < items.length) {
        const current = nextIndex;
        nextIndex += 1;
        results[current] = await worker(items[current], current);
      }
    },
  );

  await Promise.all(runners);
  return results;
}

async function dispatchSingleChunk(
  provider: TranslationProviderId,
  chunk: ChapterGroupChunk,
  fromLang: string,
  toLang: string,
  exactTerms?: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<ChunkExecutionTelemetry> {
  switch (provider) {
    case "madlad-400":
      return await translateSingleChunkMadlad400(
        chunk,
        fromLang,
        toLang,
        signal,
      );
    case "google-clients-html":
      return await translateSingleChunkGoogleClientsHtml(
        chunk,
        fromLang,
        toLang,
        exactTerms,
        signal,
      );
    case "google-gtx":
      return await translateSingleChunkGoogleGtx(
        chunk,
        fromLang,
        toLang,
        signal,
      );
    case "bing-llm":
      return await translateSingleChunkBing(chunk, fromLang, toLang, signal);
    case "yandex-browser-html":
      return await translateSingleChunkYandexBrowserHtml(
        chunk,
        fromLang,
        toLang,
        exactTerms,
        signal,
      );
    case "yandex-web-html":
      return await translateSingleChunkYandexWebHtml(
        chunk,
        fromLang,
        toLang,
        exactTerms,
        signal,
      );
    case "foswly-worker":
      return await translateSingleChunkFoswlyWorker(
        chunk,
        fromLang,
        toLang,
        signal,
      );
  }
}

function buildFallbackEdgeKey(
  provider: TranslationProviderId,
  fromLang: string,
  toLang: string,
): string {
  return `${provider}:${getBaseLang(fromLang || "auto")}->${getBaseLang(toLang)}`;
}

type DirectPassExecutionMetrics = {
  slots: string[];
  primaryProviderUsed: TranslationProviderId;
  providerBreakdown: Partial<Record<TranslationProviderId, number>>;
  requestCount: number;
  retryCount: number;
  errorCount: number;
  chunkCharSizes: number[];
  queueWaitMs: number;
  fallbackReasons: string[];
  madladModel?: string;
  madladInstance?: string;
};

async function executeDirectTranslationPass(
  units: ReadonlyArray<LogicalUnit>,
  slotCount: number,
  fromLang: string,
  toLang: string,
  options: {
    globalTitleContext?: string;
    exactTerms?: ReadonlySet<string>;
    signal?: AbortSignal;
    providerOrder: ReadonlyArray<TranslationProviderId>;
    attemptedFailedEdges?: Set<string>;
    bypassCircuitBreaker?: boolean;
    onProviderAttempt?: (edgeKey: string) => void;
  },
): Promise<DirectPassExecutionMetrics> {
  const {
    globalTitleContext,
    exactTerms,
    signal,
    providerOrder,
    attemptedFailedEdges = new Set<string>(),
    bypassCircuitBreaker = false,
    onProviderAttempt,
  } = options;
  const errors: string[] = [];
  const fallbackReasons: string[] = [];
  let totalRequestCount = 0;
  let totalRetryCount = 0;
  let totalErrorCount = 0;
  let totalQueueWaitMs = 0;
  let usedMadladModel: string | undefined;
  let usedMadladInstance: string | undefined;

  const uniqueProviders = Array.from(new Set(providerOrder));

  for (let pIdx = 0; pIdx < uniqueProviders.length; pIdx += 1) {
    const provider = uniqueProviders[pIdx];
    if (signal?.aborted) throw makeAbortError();

    const primaryEdgeKey = buildFallbackEdgeKey(provider, fromLang, toLang);
    if (attemptedFailedEdges.has(primaryEdgeKey)) {
      continue;
    }

    if (!bypassCircuitBreaker) {
      const circuit = isProviderTemporarilyDisabled(provider);
      if (circuit.disabled) {
        const skipMsg = `${provider} skipped (cooldown: ${circuit.reason || "recent failure"})`;
        fallbackReasons.push(skipMsg);
        continue;
      }
    }

    const profile = PROVIDER_PROFILES[provider];
    const chunks = packLogicalUnitsIntoChunks(
      units,
      profile.maxChunkChars,
      globalTitleContext,
      profile.useSlidingOverlap,
    );

    if (chunks.length === 0) {
      return {
        slots: new Array<string>(slotCount).fill(""),
        primaryProviderUsed: provider,
        providerBreakdown: { [provider]: 0 },
        requestCount: totalRequestCount,
        retryCount: totalRetryCount,
        errorCount: totalErrorCount,
        chunkCharSizes: [],
        queueWaitMs: totalQueueWaitMs,
        fallbackReasons,
      };
    }

    const fallbackProviders = uniqueProviders.slice(pIdx + 1);
    const providerBreakdown: Partial<Record<TranslationProviderId, number>> =
      {};

    try {
      // Probe chunk 0 first whenever using MADLAD-400 or when chunk count > 2 so
      // rate-limits / sleeping HF Spaces fail fast on 1 request instead of N!
      let probeOutput: string[] | null = null;
      if (provider === "madlad-400" || chunks.length > 2) {
        onProviderAttempt?.(primaryEdgeKey);
        totalRequestCount += 1;
        const probeTel = await dispatchSingleChunk(
          provider,
          chunks[0],
          fromLang,
          toLang,
          exactTerms,
          signal,
        );
        recordProviderSuccess(provider);
        probeOutput = probeTel.outputs;
        totalQueueWaitMs += probeTel.queueWaitMs;
        totalRetryCount += probeTel.retriesUsed;
        if (probeTel.madladModel) usedMadladModel = probeTel.madladModel;
        if (probeTel.madladInstance)
          usedMadladInstance = probeTel.madladInstance;
        providerBreakdown[provider] = (providerBreakdown[provider] ?? 0) + 1;
      }

      const remainingChunks = probeOutput ? chunks.slice(1) : chunks;
      const remainingOutputs = await runWithConcurrency(
        remainingChunks,
        profile.concurrency,
        async (chunk) => {
          if (signal?.aborted) throw makeAbortError();
          try {
            onProviderAttempt?.(primaryEdgeKey);
            totalRequestCount += 1;
            const tel = await dispatchSingleChunk(
              provider,
              chunk,
              fromLang,
              toLang,
              exactTerms,
              signal,
            );
            recordProviderSuccess(provider);
            totalQueueWaitMs += tel.queueWaitMs;
            totalRetryCount += tel.retriesUsed;
            if (tel.madladModel) usedMadladModel = tel.madladModel;
            if (tel.madladInstance) usedMadladInstance = tel.madladInstance;
            providerBreakdown[provider] =
              (providerBreakdown[provider] ?? 0) + 1;
            return tel.outputs;
          } catch (chunkErr) {
            if (isAbortError(chunkErr) || signal?.aborted) {
              throw makeAbortError();
            }
            totalErrorCount += 1;
            const cMsg =
              chunkErr instanceof Error ? chunkErr.message : String(chunkErr);
            const cStatus =
              chunkErr instanceof ProviderHttpError
                ? chunkErr.statusCode
                : undefined;
            recordProviderFailure(provider, cMsg, cStatus);
            fallbackReasons.push(`${provider} chunk fallback: ${cMsg}`);

            // Local forward-only per-chunk fallback across remaining healthy providers
            for (const fb of fallbackProviders) {
              const fbEdgeKey = buildFallbackEdgeKey(fb, fromLang, toLang);
              if (attemptedFailedEdges.has(fbEdgeKey)) {
                continue;
              }
              if (
                !bypassCircuitBreaker &&
                isProviderTemporarilyDisabled(fb).disabled
              ) {
                continue;
              }
              try {
                onProviderAttempt?.(fbEdgeKey);
                totalRequestCount += 1;
                const fbTel = await dispatchSingleChunk(
                  fb,
                  chunk,
                  fromLang,
                  toLang,
                  exactTerms,
                  signal,
                );
                recordProviderSuccess(fb);
                totalQueueWaitMs += fbTel.queueWaitMs;
                totalRetryCount += fbTel.retriesUsed;
                providerBreakdown[fb] = (providerBreakdown[fb] ?? 0) + 1;
                return fbTel.outputs;
              } catch (fbErr) {
                if (isAbortError(fbErr) || signal?.aborted) {
                  throw makeAbortError();
                }
                totalErrorCount += 1;
                attemptedFailedEdges.add(fbEdgeKey);
                const fbMsg =
                  fbErr instanceof Error ? fbErr.message : String(fbErr);
                const fbStatus =
                  fbErr instanceof ProviderHttpError
                    ? fbErr.statusCode
                    : undefined;
                recordProviderFailure(fb, fbMsg, fbStatus);
                fallbackReasons.push(`${fb}: ${fbMsg}`);
                errors.push(`${fb}: ${fbMsg}`);
              }
            }
            throw chunkErr;
          }
        },
      );

      const chunkOutputs = probeOutput
        ? [probeOutput, ...remainingOutputs]
        : remainingOutputs;

      const slots = new Array<string | undefined>(slotCount);
      for (let cIdx = 0; cIdx < chunks.length; cIdx += 1) {
        const chunk = chunks[cIdx];
        const translatedSegs = chunkOutputs[cIdx];
        if (
          !translatedSegs ||
          translatedSegs.length !== chunk.segments.length
        ) {
          throw new Error(`Provider ${provider} chunk length mismatch`);
        }

        for (let sIdx = 0; sIdx < chunk.segments.length; sIdx += 1) {
          const seg = chunk.segments[sIdx];
          if (seg.contextOnly || seg.slotIndex < 0) continue;
          slots[seg.slotIndex] = translatedSegs[sIdx].trim();
        }
      }

      const finalSlots: string[] = [];
      for (let i = 0; i < slotCount; i += 1) {
        const slot = slots[i];
        if (typeof slot !== "string" || !slot.trim()) {
          throw new Error(`Provider ${provider} left empty slot ${i}`);
        }
        finalSlots.push(slot);
      }

      let dominantProvider: TranslationProviderId = provider;
      let dominantChunks = providerBreakdown[provider] ?? 0;
      for (const [k, count] of Object.entries(providerBreakdown)) {
        if ((count ?? 0) > dominantChunks) {
          dominantProvider = k as TranslationProviderId;
          dominantChunks = count ?? 0;
        }
      }

      return {
        slots: finalSlots,
        primaryProviderUsed: dominantProvider,
        providerBreakdown,
        requestCount: totalRequestCount,
        retryCount: totalRetryCount,
        errorCount: totalErrorCount,
        chunkCharSizes: chunks.map((c) => c.totalChars),
        queueWaitMs: totalQueueWaitMs,
        fallbackReasons,
        madladModel: usedMadladModel,
        madladInstance: usedMadladInstance,
      };
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) {
        throw makeAbortError();
      }
      totalErrorCount += 1;
      attemptedFailedEdges.add(primaryEdgeKey);
      const msg = err instanceof Error ? err.message : String(err);
      const status =
        err instanceof ProviderHttpError ? err.statusCode : undefined;
      recordProviderFailure(provider, msg, status);
      fallbackReasons.push(`${provider} -> fallback (${msg})`);
      errors.push(`${provider}: ${msg}`);
    }
  }

  throw new SummaryTranslationError(
    `Failed to translate summary into '${toLang}' (${errors.join("; ")})`,
    toLang,
    errors,
  );
}

function postUnifyAllSlots(
  sourceRuSlots: ReadonlyArray<string>,
  translatedSlots: ReadonlyArray<string>,
  targetLang: string,
  matchedPersons: ReadonlyArray<VerifiedPersonEntity>,
  recurringClusters: ReturnType<typeof discoverRecurringRussianProperNouns>,
  canonicalMapOut?: Map<string, string>,
): string[] {
  const afterPersonRestore = translatedSlots.map((slot) =>
    restoreCanonicalNamesInLatinTranslation(slot, targetLang, matchedPersons),
  );

  return unifyRecurringProperNounsAcrossDocument(
    sourceRuSlots,
    afterPersonRestore,
    targetLang,
    recurringClusters,
    canonicalMapOut,
  );
}

async function executeStrategyUnitsTranslation(
  units: ReadonlyArray<LogicalUnit>,
  sourceSlots: ReadonlyArray<string>,
  fromLang: string,
  toLang: string,
  options: {
    globalTitleContext?: string;
    exactTerms?: ReadonlySet<string>;
    matchedPersons?: ReadonlyArray<VerifiedPersonEntity>;
    recurringClusters?: ReturnType<typeof discoverRecurringRussianProperNouns>;
    canonicalEntityMap?: Map<string, string>;
    signal?: AbortSignal;
    preferredProviders?: ReadonlyArray<TranslationProviderId>;
    experimentalMadlad?: boolean;
    isPrivateCloudVideo?: boolean;
  } = {},
): Promise<{
  slots: string[];
  providerUsed: TranslationProviderId;
  strategyUsed: TranslationRoutingStrategy;
  providerBreakdown: Partial<Record<TranslationProviderId, number>>;
  canonicalEntityMap: Map<string, string>;
  diagnostics: SummaryTranslationDiagnostics;
}> {
  const startedAt = Date.now();
  const {
    globalTitleContext,
    exactTerms,
    matchedPersons = [],
    recurringClusters = [],
    signal,
    preferredProviders,
    isPrivateCloudVideo = false,
  } = options;
  const expMadlad = options.experimentalMadlad ?? isExperimentalMadladEnabled();
  const canonicalEntityMap =
    options.canonicalEntityMap ?? new Map<string, string>();
  const slotCount = sourceSlots.length;

  const attemptedFailedEdges = new Set<string>();
  const strategy: TranslationRoutingStrategy = preferredProviders
    ? "direct-contextual"
    : resolveLanguageRoutingStrategy(fromLang, toLang, {
        experimentalMadlad: expMadlad,
        isPrivateCloudVideo,
      });

  const routeChain: ReadonlyArray<TranslationProviderId> =
    preferredProviders ??
    resolveProviderChainForLanguage(fromLang, toLang, {
      experimentalMadlad: expMadlad,
      isPrivateCloudVideo,
    });

  // Explicit 2-step English Pivot path (used only if Google does not support `toLang`
  // and `strategy === "english-pivot"`)
  if (strategy === "english-pivot" && !preferredProviders) {
    let step1Succeeded = false;
    try {
      const enOrder = resolveProviderChainForLanguage(fromLang, "en", {
        experimentalMadlad: false,
        isPrivateCloudVideo,
      });
      const step1 = await executeDirectTranslationPass(
        units,
        slotCount,
        fromLang,
        "en",
        {
          globalTitleContext,
          exactTerms,
          signal,
          providerOrder: enOrder,
          attemptedFailedEdges,
        },
      );
      step1Succeeded = true;

      const unifiedEnglishSlots = postUnifyAllSlots(
        sourceSlots,
        step1.slots,
        "en",
        matchedPersons,
        recurringClusters,
        canonicalEntityMap,
      );

      const enUnits: LogicalUnit[] = [
        {
          segments: unifiedEnglishSlots.map((text, idx) => ({
            slotIndex: idx,
            text,
          })),
        },
      ];

      const targetOrder: TranslationProviderId[] = [
        "yandex-browser-html",
        "yandex-web-html",
        "foswly-worker",
      ];
      const step2 = await executeDirectTranslationPass(
        enUnits,
        slotCount,
        "en",
        toLang,
        {
          exactTerms,
          signal,
          providerOrder: targetOrder,
          attemptedFailedEdges,
        },
      );

      const unifiedTargetSlots = postUnifyAllSlots(
        sourceSlots,
        step2.slots,
        toLang,
        matchedPersons,
        recurringClusters,
        canonicalEntityMap,
      );

      const combinedBreakdown: Partial<Record<TranslationProviderId, number>> =
        {
          ...step1.providerBreakdown,
        };
      for (const [k, v] of Object.entries(step2.providerBreakdown)) {
        const key = k as TranslationProviderId;
        combinedBreakdown[key] = (combinedBreakdown[key] ?? 0) + (v ?? 0);
      }

      const diagnostics: SummaryTranslationDiagnostics = {
        translationVersion: SUMMARY_TRANSLATION_VERSION,
        primaryProvider: step2.primaryProviderUsed,
        strategyUsed: "english-pivot",
        routeChain: [...enOrder, ...targetOrder],
        madladExperimentalEnabled: expMadlad,
        requestCount: step1.requestCount + step2.requestCount,
        retryCount: step1.retryCount + step2.retryCount,
        errorCount: step1.errorCount + step2.errorCount,
        chunkCharSizes: [...step1.chunkCharSizes, ...step2.chunkCharSizes],
        queueWaitMs: step1.queueWaitMs + step2.queueWaitMs,
        translationDurationMs: Math.max(0, Date.now() - startedAt),
        fallbackReasons: [...step1.fallbackReasons, ...step2.fallbackReasons],
        cacheHit: false,
        cacheLayer: "miss",
        providerBreakdown: combinedBreakdown as Record<string, number>,
      };

      return {
        slots: unifiedTargetSlots,
        providerUsed: step2.primaryProviderUsed,
        strategyUsed: "english-pivot",
        providerBreakdown: combinedBreakdown,
        canonicalEntityMap,
        diagnostics,
      };
    } catch (pivotErr) {
      if (isAbortError(pivotErr) || signal?.aborted) {
        throw makeAbortError();
      }
      if (!step1Succeeded) {
        throw pivotErr;
      }
      for (const deadHost of [
        "yandex-browser-html",
        "yandex-web-html",
        "foswly-worker",
      ] as const) {
        if (
          attemptedFailedEdges.has(buildFallbackEdgeKey(deadHost, "en", toLang))
        ) {
          attemptedFailedEdges.add(
            buildFallbackEdgeKey(deadHost, fromLang, toLang),
          );
        }
      }
    }
  }

  const directRes = await executeDirectTranslationPass(
    units,
    slotCount,
    fromLang,
    toLang,
    {
      globalTitleContext,
      exactTerms,
      signal,
      providerOrder: routeChain,
      attemptedFailedEdges,
      bypassCircuitBreaker: Boolean(preferredProviders),
    },
  );

  const unifiedDirectSlots = postUnifyAllSlots(
    sourceSlots,
    directRes.slots,
    toLang,
    matchedPersons,
    recurringClusters,
    canonicalEntityMap,
  );

  const effectiveStrategy: TranslationRoutingStrategy =
    directRes.primaryProviderUsed === "madlad-400"
      ? "experimental-madlad"
      : directRes.primaryProviderUsed === "google-clients-html" ||
          directRes.primaryProviderUsed === "google-gtx"
        ? "direct-google"
        : directRes.primaryProviderUsed === "yandex-browser-html" ||
            directRes.primaryProviderUsed === "yandex-web-html"
          ? "direct-yandex"
          : "direct-contextual";

  const diagnostics: SummaryTranslationDiagnostics = {
    translationVersion: SUMMARY_TRANSLATION_VERSION,
    primaryProvider: directRes.primaryProviderUsed,
    strategyUsed: effectiveStrategy,
    routeChain: [...routeChain],
    madladModel: directRes.madladModel,
    madladInstance: directRes.madladInstance,
    madladExperimentalEnabled: expMadlad,
    requestCount: directRes.requestCount,
    retryCount: directRes.retryCount,
    errorCount: directRes.errorCount,
    chunkCharSizes: directRes.chunkCharSizes,
    queueWaitMs: directRes.queueWaitMs,
    translationDurationMs: Math.max(0, Date.now() - startedAt),
    fallbackReasons: directRes.fallbackReasons,
    cacheHit: false,
    cacheLayer: "miss",
    providerBreakdown: directRes.providerBreakdown as Record<string, number>,
  };

  return {
    slots: unifiedDirectSlots,
    providerUsed: directRes.primaryProviderUsed,
    strategyUsed: effectiveStrategy,
    providerBreakdown: directRes.providerBreakdown,
    canonicalEntityMap,
    diagnostics,
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  7. High-Level Contextual Summary & Overview Translation APIs              */
/* ────────────────────────────────────────────────────────────────────────── */

export async function translateSummaryContextual(
  summary: SummaryResult,
  fromLang: string,
  toLang: string,
  options: {
    entityContext?: SummaryEntityContext;
    glossary?: ResolvedEntityGlossary;
    canonicalEntityMap?: Map<string, string>;
    signal?: AbortSignal;
    preferredProviders?: ReadonlyArray<TranslationProviderId>;
    experimentalMadlad?: boolean;
    isPrivateCloudVideo?: boolean;
    localizedErrorMessage?: string;
  } = {},
): Promise<{
  result: SummaryResult;
  providerUsed: TranslationProviderId;
  strategyUsed: TranslationRoutingStrategy;
  providerBreakdown: Partial<Record<TranslationProviderId, number>>;
  diagnostics: SummaryTranslationDiagnostics;
  glossary: ResolvedEntityGlossary;
  canonicalEntityMap: Map<string, string>;
}> {
  const glossary =
    options.glossary ?? buildVerifiedEntityGlossary(options.entityContext);

  const rawAllTexts: string[] = [];
  if (summary.title?.trim()) rawAllTexts.push(summary.title.trim());
  const briefText = summary.briefSummary?.trim();
  if (briefText) rawAllTexts.push(briefText);
  for (const ov of summary.overallTheses) {
    if (ov?.trim()) rawAllTexts.push(ov.trim());
  }
  for (const kp of summary.keypoints) {
    if (kp.title?.trim()) rawAllTexts.push(kp.title.trim());
    for (const th of kp.theses) {
      if (th?.trim()) rawAllTexts.push(th.trim());
    }
  }

  if (rawAllTexts.length === 0) {
    const emptyDiag: SummaryTranslationDiagnostics = {
      translationVersion: SUMMARY_TRANSLATION_VERSION,
      primaryProvider: "google-clients-html",
      strategyUsed: "direct-google",
      routeChain: [],
      requestCount: 0,
      retryCount: 0,
      errorCount: 0,
      chunkCharSizes: [],
      queueWaitMs: 0,
      translationDurationMs: 0,
      fallbackReasons: [],
      cacheHit: false,
      providerBreakdown: {},
    };
    return {
      result: {
        ...summary,
        summaryLanguage: toLang,
        translationVersion: SUMMARY_TRANSLATION_VERSION,
        diagnostics: emptyDiag,
      },
      providerUsed: "google-clients-html",
      strategyUsed: "direct-google",
      providerBreakdown: {},
      diagnostics: emptyDiag,
      glossary,
      canonicalEntityMap: options.canonicalEntityMap ?? new Map(),
    };
  }

  const { matchedPersons, matchedTechReplacements } =
    findConfidentSummaryEntities(rawAllTexts, glossary);
  const recurringClusters = discoverRecurringRussianProperNouns(
    rawAllTexts,
    glossary,
    options.canonicalEntityMap,
  );

  const prepText = (s: string) =>
    applyPreTranslationTechGlossary(s.trim(), matchedTechReplacements);

  const sourceSlots: string[] = [];
  const allocSlot = (text: string): ChunkSegment => {
    const slotIndex = sourceSlots.length;
    sourceSlots.push(text);
    return { slotIndex, text };
  };

  const units: LogicalUnit[] = [];

  // Unit 0: Video Title + Executive Overview ("Главное из видео")
  let titleSlot = -1;
  const headerSegments: ChunkSegment[] = [];
  const preparedTitle = summary.title?.trim() ? prepText(summary.title) : "";

  if (summary.title?.trim()) {
    const seg = allocSlot(preparedTitle);
    titleSlot = seg.slotIndex;
    headerSegments.push(seg);
  }

  // Keep the original paragraph breaks and pack consecutive pieces together.
  // A piece has to fit even the provider with the smallest context window.
  const briefPieceLimit = PROVIDER_PROFILES["madlad-400"].maxChunkChars - 6;
  const videoBriefSlots =
    summary.briefSummaryProvider === "yandex-video"
      ? new Map<string, number>()
      : undefined;
  const briefParts = briefText
    ? briefText.split(/(\r?\n(?:[ \t]*\r?\n)*)/u).map((part, index) => {
        if (index % 2 === 1) return part;
        const segments = splitContextText(prepText(part), briefPieceLimit).map(
          allocSlot,
        );
        if (segments.length === 1) {
          videoBriefSlots?.set(segments[0].text, segments[0].slotIndex);
        }
        headerSegments.push(...segments);
        return segments.map(({ slotIndex }) => slotIndex);
      })
    : [];

  const overallSlots: number[] = [];
  for (const ov of summary.overallTheses) {
    if (ov?.trim()) {
      const prepared = prepText(ov);
      const existingSlot = videoBriefSlots?.get(prepared);
      if (existingSlot !== undefined) {
        overallSlots.push(existingSlot);
        continue;
      }
      const seg = allocSlot(prepared);
      overallSlots.push(seg.slotIndex);
      headerSegments.push(seg);
    } else {
      overallSlots.push(-1);
    }
  }

  if (headerSegments.length > 0) {
    units.push({
      segments: headerSegments,
      unitTitleContext: preparedTitle || undefined,
    });
  }

  // Units 1..K: Each Chapter (chapter title + all its theses, WITHOUT timecodes or IDs!)
  const kpSlots: Array<{ titleSlot: number; thesisSlots: number[] }> = [];
  for (const kp of summary.keypoints) {
    const chapterSegments: ChunkSegment[] = [];
    const preparedKpTitle = kp.title?.trim() ? prepText(kp.title) : "";
    let kpTitleSlot = -1;

    if (kp.title?.trim()) {
      const seg = allocSlot(preparedKpTitle);
      kpTitleSlot = seg.slotIndex;
      chapterSegments.push(seg);
    }

    const thesisSlots: number[] = [];
    for (const th of kp.theses) {
      if (th?.trim()) {
        const prepared = prepText(th);
        const existingSlot = videoBriefSlots?.get(prepared);
        if (existingSlot !== undefined) {
          thesisSlots.push(existingSlot);
          continue;
        }
        const seg = allocSlot(prepared);
        thesisSlots.push(seg.slotIndex);
        chapterSegments.push(seg);
      } else {
        thesisSlots.push(-1);
      }
    }

    kpSlots.push({ titleSlot: kpTitleSlot, thesisSlots });
    if (chapterSegments.length > 0) {
      units.push({
        segments: chapterSegments,
        unitTitleContext: preparedKpTitle || undefined,
      });
    }
  }

  try {
    const {
      slots,
      providerUsed,
      strategyUsed,
      providerBreakdown,
      canonicalEntityMap,
      diagnostics,
    } = await executeStrategyUnitsTranslation(
      units,
      sourceSlots,
      fromLang,
      toLang,
      {
        globalTitleContext:
          preparedTitle || options.entityContext?.originalTitle,
        exactTerms: glossary.exactTerms,
        matchedPersons,
        recurringClusters,
        canonicalEntityMap: options.canonicalEntityMap,
        signal: options.signal,
        preferredProviders: options.preferredProviders,
        experimentalMadlad: options.experimentalMadlad,
        isPrivateCloudVideo: options.isPrivateCloudVideo,
      },
    );

    const translatedTitle =
      titleSlot >= 0 ? (slots[titleSlot] ?? summary.title) : summary.title;

    const translatedOverall = summary.overallTheses.map((ov, idx) => {
      const slot = overallSlots[idx];
      return slot >= 0 ? (slots[slot] ?? ov) : ov;
    });

    const translatedKeypoints: SummaryKeypoint[] = summary.keypoints.map(
      (kp, idx) => {
        const meta = kpSlots[idx];
        return {
          id: kp.id,
          startTime: kp.startTime,
          timecode: kp.timecode,
          title:
            meta.titleSlot >= 0
              ? (slots[meta.titleSlot] ?? kp.title)
              : kp.title,
          theses: kp.theses.map((th, thIdx) => {
            const slot = meta.thesisSlots[thIdx];
            return slot >= 0 ? (slots[slot] ?? th) : th;
          }),
        };
      },
    );

    if (summary.diagnostics?.sourceQualityRepairs) {
      diagnostics.sourceQualityRepairs =
        summary.diagnostics.sourceQualityRepairs;
    }
    diagnostics.sourceVersion = summary.rawSourceVersion;

    if (isSummaryDebugDiagnosticsEnabled()) {
      console.debug("[VOT][Summarizer v5 Diagnostics]", {
        videoId: summary.videoId,
        fromLang,
        toLang,
        ...diagnostics,
      });
    }

    return {
      result: {
        ...summary,
        title: translatedTitle,
        briefSummary: briefParts.length
          ? briefParts
              .map((part) =>
                typeof part === "string"
                  ? part
                  : part.map((slot) => slots[slot]).join(" "),
              )
              .join("")
          : undefined,
        briefSummaryTranslated: Boolean(briefParts.length),
        keypoints: translatedKeypoints,
        overallTheses: translatedOverall,
        summaryLanguage: toLang,
        translationVersion: SUMMARY_TRANSLATION_VERSION,
        diagnostics,
      },
      providerUsed,
      strategyUsed,
      providerBreakdown,
      diagnostics,
      glossary,
      canonicalEntityMap,
    };
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (
      err instanceof SummaryTranslationError &&
      options.localizedErrorMessage
    ) {
      throw new SummaryTranslationError(
        options.localizedErrorMessage,
        toLang,
        err.causes,
      );
    }
    throw err;
  }
}

export async function translateOverviewWithContext(
  overallTheses: string[],
  fromLang: string,
  toLang: string,
  options: {
    contextTitle?: string;
    contextChapterTitles?: string[];
    rawSummaryForEntityMatch?: string[];
    entityContext?: SummaryEntityContext;
    glossary?: ResolvedEntityGlossary;
    canonicalEntityMap?: Map<string, string>;
    signal?: AbortSignal;
    preferredProviders?: ReadonlyArray<TranslationProviderId>;
    experimentalMadlad?: boolean;
    isPrivateCloudVideo?: boolean;
    localizedErrorMessage?: string;
  } = {},
): Promise<string[]> {
  const nonEmptyIndices: number[] = [];
  for (let i = 0; i < overallTheses.length; i += 1) {
    if (overallTheses[i]?.trim()) {
      nonEmptyIndices.push(i);
    }
  }
  if (nonEmptyIndices.length === 0) {
    return overallTheses;
  }

  const glossary =
    options.glossary ?? buildVerifiedEntityGlossary(options.entityContext);
  const referenceRu = [
    options.contextTitle || "",
    ...(options.contextChapterTitles || []),
    ...(options.rawSummaryForEntityMatch || []),
    ...overallTheses,
  ].filter(Boolean);

  const { matchedPersons, matchedTechReplacements } =
    findConfidentSummaryEntities(referenceRu, glossary);
  const recurringClusters = discoverRecurringRussianProperNouns(
    referenceRu,
    glossary,
    options.canonicalEntityMap,
  );

  const prepText = (s: string) =>
    applyPreTranslationTechGlossary(s.trim(), matchedTechReplacements);

  const segments: ChunkSegment[] = [];
  if (options.contextTitle?.trim()) {
    segments.push({
      slotIndex: -1,
      text: prepText(options.contextTitle),
      contextOnly: true,
    });
  }

  const sourceSlots: string[] = [];
  const slotByInputIdx = new Map<number, number>();
  for (const idx of nonEmptyIndices) {
    const prepped = prepText(overallTheses[idx]);
    const slot = sourceSlots.length;
    sourceSlots.push(prepped);
    slotByInputIdx.set(idx, slot);
    segments.push({
      slotIndex: slot,
      text: prepped,
    });
  }

  try {
    const { slots } = await executeStrategyUnitsTranslation(
      [
        {
          segments,
          unitTitleContext: options.contextTitle
            ? prepText(options.contextTitle)
            : undefined,
        },
      ],
      sourceSlots,
      fromLang,
      toLang,
      {
        globalTitleContext: options.contextTitle
          ? prepText(options.contextTitle)
          : undefined,
        exactTerms: glossary.exactTerms,
        matchedPersons,
        recurringClusters,
        canonicalEntityMap: options.canonicalEntityMap,
        signal: options.signal,
        preferredProviders: options.preferredProviders,
        experimentalMadlad: options.experimentalMadlad,
        isPrivateCloudVideo: options.isPrivateCloudVideo,
      },
    );

    return overallTheses.map((item, idx) => {
      const slot = slotByInputIdx.get(idx);
      return slot !== undefined ? (slots[slot] ?? item) : item;
    });
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (
      err instanceof SummaryTranslationError &&
      options.localizedErrorMessage
    ) {
      throw new SummaryTranslationError(
        options.localizedErrorMessage,
        toLang,
        err.causes,
      );
    }
    throw err;
  }
}

export async function translateStringsMultiTier(
  items: string[],
  fromLang: string,
  toLang: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const nonEmptyIndices: number[] = [];
  for (let i = 0; i < items.length; i += 1) {
    if (items[i]?.trim()) nonEmptyIndices.push(i);
  }
  if (nonEmptyIndices.length === 0) return items;

  const sourceSlots: string[] = [];
  const slotMap = new Map<number, number>();
  const segments: ChunkSegment[] = nonEmptyIndices.map((idx) => {
    const text = items[idx].trim();
    const slot = sourceSlots.length;
    sourceSlots.push(text);
    slotMap.set(idx, slot);
    return { slotIndex: slot, text };
  });

  const { slots } = await executeStrategyUnitsTranslation(
    [{ segments }],
    sourceSlots,
    fromLang,
    toLang,
    { signal },
  );

  return items.map((val, idx) => {
    const slot = slotMap.get(idx);
    return slot !== undefined ? (slots[slot] ?? val) : val;
  });
}

/**
 * v6 Transcript-First Contextual Subtitle Translation:
 * Translates coherent speech paragraphs of a video transcript in large
 * provider-optimal contextual blocks (e.g. 4,800 chars on `google-clients-html`,
 * 7,000 chars on `yandex-browser-html`) with global video title context and
 * sliding sentence overlap across block boundaries.
 *
 * - Keeps timestamps out of translatable text (positional 1-to-1 paragraph mapping).
 * - Excludes experimental `madlad-400` so ZeroGPU queues/quotas never stall
 *   full-transcript processing.
 * - Respects provider circuit-breaker cooldowns on HTTP 429 / rate limits.
 */
export async function translateTranscriptParagraphs(
  paragraphs: readonly string[],
  fromLang: string,
  toLang: string,
  options: {
    signal?: AbortSignal;
    title?: string;
    isPrivateCloudVideo?: boolean;
    exactTerms?: ReadonlySet<string>;
  } = {},
): Promise<{
  texts: string[];
  providerUsed: TranslationProviderId;
  requestCount: number;
  retryCount: number;
  errorCount: number;
  queueWaitMs: number;
  chunkCharSizes: number[];
  providerBreakdown: Partial<Record<TranslationProviderId, number>>;
  fallbackReasons: string[];
  routeChain: TranslationProviderId[];
  durationMs: number;
}> {
  const started = Date.now();
  if (paragraphs.length === 0) {
    return {
      texts: [],
      providerUsed: "google-clients-html",
      requestCount: 0,
      retryCount: 0,
      errorCount: 0,
      queueWaitMs: 0,
      chunkCharSizes: [],
      providerBreakdown: {},
      fallbackReasons: [],
      routeChain: [],
      durationMs: 0,
    };
  }

  const chain = resolveProviderChainForLanguage(fromLang, toLang, {
    experimentalMadlad: false,
    isPrivateCloudVideo: options.isPrivateCloudVideo,
  }).filter((provider) => provider !== "madlad-400");

  // Group paragraphs into coherent multi-paragraph units (~8 paragraphs per unit)
  // so `packLogicalUnitsIntoChunks` packs them into optimal provider windows
  // while carrying global title + sliding sentence overlap across chunk boundaries.
  const GROUP_SIZE = 8;
  const units: LogicalUnit[] = [];
  for (let i = 0; i < paragraphs.length; i += GROUP_SIZE) {
    const slice = paragraphs.slice(i, i + GROUP_SIZE);
    units.push({
      segments: slice.map((text, offset) => ({
        slotIndex: i + offset,
        text: text.trim(),
      })),
    });
  }

  const result = await executeDirectTranslationPass(
    units,
    paragraphs.length,
    fromLang,
    toLang,
    {
      globalTitleContext: options.title?.trim() || undefined,
      exactTerms: options.exactTerms,
      signal: options.signal,
      providerOrder: chain,
    },
  );

  return {
    texts: result.slots,
    providerUsed: result.primaryProviderUsed,
    requestCount: result.requestCount,
    retryCount: result.retryCount,
    errorCount: result.errorCount,
    queueWaitMs: result.queueWaitMs,
    chunkCharSizes: result.chunkCharSizes,
    providerBreakdown: result.providerBreakdown,
    fallbackReasons: result.fallbackReasons,
    routeChain: chain,
    durationMs: Math.max(0, Date.now() - started),
  };
}
