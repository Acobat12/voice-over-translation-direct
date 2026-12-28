/**
 * Full-Transcript Semantic Pre-Processing, Phonetic Entity Canonicalization &
 * Stateful Rolling Context Packing.
 *
 * Operates across 100% of raw subtitles (up to 4 hours) BEFORE YandexGPT block
 * summarization so that:
 *  1) ASR noise (`>>`, `[музыка]`, glued prepositions like `вавтокатастрофе`,
 *     `вШенчене`, `в200.000`, rolling duplicate cue tails) is cleaned without
 *     altering numbers, dates, acronyms, or factual terms.
 *  2) Phonetic & compound proper-noun variants (`Линжиран` / `Линжеран` / `Линжерен`,
 *     `И Дзинли` / `И Дзеньли` / `Идзнли` / `Идзинли` / `Изинли`,
 *     `Хао Имен` / `Хао Имень`) are clustered globally across the complete
 *     transcript and normalized to a single canonical spelling before chunking.
 *  3) Multi-block transcripts (> 24,000 chars) are split on natural scene pauses
 *     and carry a compact, factual rolling context header (recurring entity roster +
 *     prior plot/topic anchors) so YandexGPT maintains character identity and
 *     cause-and-effect continuity in hours 2–4 instead of degrading to `"Главный герой"`.
 */

import {
  buildContextParagraphs,
  type ContextBlock,
  type ContextParagraph,
  packContextBlocks,
  splitContextText,
} from "./contextTranscript";
import type { TimedTranscriptCue, TranscriptResult } from "./transcript";

export const MAX_STATEFUL_BLOCK_BODY_CHARS = 23_200;
export const ROLLING_CONTEXT_HEADER_PREFIX =
  "[Справочный контекст предыдущих сцен";

const ASR_STAGE_TAG_RE =
  /\[(?:музыка|аплодисменты|смех|вздох|крик|крики|плач|шум|тишина|music|applause|laughter|sigh|scream|cheering|silence)\]/giu;

const COMMON_CAPITALIZED_STOPWORDS = new Set([
  // Russian sentence starters, pronouns, discourse words, generic roles
  "автор",
  "автора",
  "автору",
  "видео",
  "глава",
  "раздел",
  "часть",
  "история",
  "фильм",
  "сериал",
  "курс",
  "урок",
  "обзор",
  "компания",
  "компании",
  "группа",
  "группы",
  "семья",
  "семьи",
  "человек",
  "люди",
  "мужчина",
  "женщина",
  "девушка",
  "парень",
  "ребенок",
  "герой",
  "героиня",
  "главный",
  "главная",
  "полиция",
  "суд",
  "судья",
  "тюрьма",
  "больница",
  "деревня",
  "город",
  "жители",
  "инквизитор",
  "отец",
  "мать",
  "брат",
  "сестра",
  "жених",
  "невеста",
  "господин",
  "госпожа",
  "лорд",
  "мастер",
  "молодой",
  "старый",
  "доктор",
  "адвокат",
  "профессор",
  "сервис",
  "система",
  "рынок",
  "график",
  "тренд",
  "уровень",
  "свеча",
  "свечи",
  "робот",
  "модель",
  "теперь",
  "однако",
  "после",
  "когда",
  "потому",
  "поэтому",
  "затем",
  "позже",
  "вместе",
  "сейчас",
  "сегодня",
  "вчера",
  "завтра",
  "просто",
  "только",
  "очень",
  "может",
  "нужно",
  "можно",
  "спасибо",
  "привет",
  "конечно",
  "давайте",
  "смотрите",
  "которые",
  "который",
  "которая",
  "этот",
  "этого",
  "этой",
  "этом",
  "между",
  "через",
  "против",
  "около",
  "снова",
  "вдруг",
  "тогда",
  "здесь",
  // Months
  "января",
  "февраля",
  "марта",
  "апреля",
  "мая",
  "июня",
  "июля",
  "августа",
  "сентября",
  "октября",
  "ноября",
  "декабря",
  // English sentence starters & common terms
  "the",
  "this",
  "that",
  "these",
  "those",
  "there",
  "their",
  "they",
  "when",
  "where",
  "what",
  "which",
  "while",
  "after",
  "before",
  "because",
  "however",
  "therefore",
  "actually",
  "basically",
  "finally",
  "first",
  "second",
  "third",
  "today",
  "people",
  "company",
  "police",
  "market",
  "price",
  "action",
  "chart",
  "candle",
  "candles",
  "support",
  "resistance",
  "trend",
  "level",
  "levels",
  "robot",
  "human",
  "world",
  "video",
]);

export const HONORIFIC_PREFIXES = new Set([
  "господин",
  "госпожа",
  "господина",
  "госпоже",
  "лорд",
  "лорда",
  "сэр",
  "фрау",
  "отец",
  "отца",
  "адвокат",
  "адвоката",
  "доктор",
  "доктора",
  "инквизитор",
  "инквизитора",
  "мастер",
  "мастера",
  "профессор",
  "капитан",
  "детектив",
  "офицер",
  "мистер",
  "миссис",
  "мисс",
]);

/**
 * Cleans ASR subtitle artifacts while preserving numbers, dates, prices, and acronyms.
 */
export function cleanAsrTranscriptText(raw: string): string {
  if (!raw) return "";
  return (
    raw
      .replace(/>>+/g, " ")
      .replace(ASR_STAGE_TAG_RE, " ")
      // Fix Russian ASR single-letter preposition glued to a Capitalized Name or Number
      // (e.g. "вШенчене" -> "в Шенчене", "в200.000" -> "в 200.000"), never touching all-caps acronyms like США/ВВП.
      .replace(/(^|[\s([«"'])([ВвСсКкУуОо])([А-ЯЁ][а-яё]{2,}|\d)/gu, "$1$2 $3")
      // High-frequency Russian ASR preposition+noun glues ("вавтокатастрофе", "втюрьме", "вбольнице")
      .replace(
        /(^|[\s([«"'])([Вв])(автокатастроф[а-яё]+|тюрьм[а-яё]+|больниц[а-яё]+|полици[а-яё]+)(?![\p{L}\p{N}])/gu,
        "$1$2 $3",
      )
      .replace(/\s+/gu, " ")
      .trim()
  );
}

/**
 * Strips regular Russian nominal case endings on words >= 5 chars while preserving >= 4 stem chars.
 */
export function stripRussianCaseEnding(word: string): string {
  const lower = word.toLowerCase().replace(/ё/g, "е").trim();
  if (!/^[а-я]+$/u.test(lower) || lower.length < 5) {
    return lower;
  }
  const suffixes = [
    "ами",
    "ями",
    "ого",
    "его",
    "ому",
    "ему",
    "ой",
    "ей",
    "ом",
    "ем",
    "ов",
    "ев",
    "ам",
    "ям",
    "ах",
    "ях",
    "у",
    "ю",
    "а",
    "я",
    "е",
    "и",
    "ы",
    "ь",
  ];
  for (const suf of suffixes) {
    if (lower.endsWith(suf) && lower.length - suf.length >= 4) {
      return lower.slice(0, -suf.length);
    }
  }
  return lower;
}

export function initialPhonemeGroup(stem: string): string {
  const s = stem.toLowerCase().replace(/ё/g, "е");
  if (!s) return "";
  if (s.startsWith("дж") || s.startsWith("чж")) return "j";
  if (s.startsWith("дз") || s.startsWith("цз")) return "z";
  const ch = s[0];
  if ("ао".includes(ch)) return "a";
  if ("ийы".includes(ch)) return "i";
  if ("еэ".includes(ch)) return "e";
  if ("ую".includes(ch)) return "u";
  if ("гкх".includes(ch)) return "k";
  if ("бп".includes(ch)) return "p";
  if ("дт".includes(ch)) return "t";
  if ("вф".includes(ch)) return "v";
  if ("зсц".includes(ch)) return "z";
  if ("жшщч".includes(ch)) return "s";
  return ch;
}

/**
 * Produces an inflection-tolerant phonetic skeleton for Cyrillic or Latin names.
 */
export function buildPhoneticEntitySkeleton(rawName: string): string {
  const normalized = rawName
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[-'\s]+/gu, "");
  if (!normalized) return "";

  const stem = stripRussianCaseEnding(normalized);
  return stem
    .replace(/дз|цз|з|с|ц/gu, "z")
    .replace(/дж|чж|ж|ш|щ|ч/gu, "s")
    .replace(/[ьъ]/gu, "")
    .replace(/(?!^)й/gu, "")
    .replace(/[еэиыяю]/gu, "i")
    .replace(/[оа]/gu, "a")
    .replace(/у/gu, "u")
    .replace(/г|к|х/gu, "k")
    .replace(/д|т/gu, "t")
    .replace(/б|п/gu, "p")
    .replace(/в|ф/gu, "v")
    .replace(/(.)\1+/gu, "$1");
}

function extractSonorantSignature(stem: string): string {
  return (stem.match(/[лрlrmnмн]/giu) || [])
    .join("")
    .toLowerCase()
    .replace(/(.)\1+/gu, "$1");
}

export function boundedDamerauLevenshtein(
  a: string,
  b: string,
  maxDist = 3,
): number {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;

  const dp: number[][] = Array.from({ length: la + 1 }, () =>
    new Array<number>(lb + 1).fill(0),
  );
  for (let i = 0; i <= la; i++) dp[i][0] = i;
  for (let j = 0; j <= lb; j++) dp[0][j] = j;

  for (let i = 1; i <= la; i++) {
    let rowMin = maxDist + 1;
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
  }
  return dp[la][lb];
}

function isStopEntityToken(word: string): boolean {
  const lower = word.toLowerCase().replace(/ё/g, "е");
  if (lower.length < 2) return true;
  return (
    COMMON_CAPITALIZED_STOPWORDS.has(lower) ||
    COMMON_CAPITALIZED_STOPWORDS.has(stripRussianCaseEnding(lower)) ||
    HONORIFIC_PREFIXES.has(lower)
  );
}

/**
 * Determines whether two proper-noun strings are ASR/transliteration phonetic variants
 * of the SAME entity without ever merging distinct characters (e.g. `Магда` vs `Грета`,
 * `Хао Имен` vs `Хао Меюй`, or undercover alias `Адзинь` vs `И Дзинли`).
 */
export function arePhoneticEntityVariants(
  nameA: string,
  nameB: string,
): boolean {
  const partsA = nameA.trim().split(/\s+/).filter(Boolean);
  const partsB = nameB.trim().split(/\s+/).filter(Boolean);
  if (!partsA.length || !partsB.length) return false;

  // Two 2-word names sharing the same family/first token (e.g. "Хао Имен" vs "Хао Меюй")
  // MUST match on the second token as well — prevents merging siblings/relatives!
  if (partsA.length === 2 && partsB.length === 2) {
    const famA = stripRussianCaseEnding(partsA[0]);
    const famB = stripRussianCaseEnding(partsB[0]);
    const famMatch =
      famA === famB ||
      (initialPhonemeGroup(famA) === initialPhonemeGroup(famB) &&
        boundedDamerauLevenshtein(famA, famB, 1) <= 1);
    if (!famMatch) return false;
    return areSingleTokenPhoneticVariants(partsA[1], partsB[1]);
  }

  // One 2-word compound name vs 1-word fused ASR name (e.g. "И Дзинли" vs "Идзинли" / "Идзнли" / "Изинли")
  if (
    (partsA.length === 2 && partsB.length === 1) ||
    (partsA.length === 1 && partsB.length === 2)
  ) {
    const two = partsA.length === 2 ? partsA : partsB;
    const one = partsA.length === 1 ? partsA[0] : partsB[0];
    // Only fuse when the first token is a short 1-3 letter transliterated surname (e.g. "И", "Ли", "Су", "Лу")
    if (two[0].length <= 3) {
      const fused = `${two[0]}${two[1]}`;
      if (areSingleTokenPhoneticVariants(fused, one)) return true;
    }
    return false;
  }

  if (partsA.length === 1 && partsB.length === 1) {
    if (areSingleTokenPhoneticVariants(partsA[0], partsB[0])) return true;
    // Handle 1-letter East-Asian surname ("И") fused onto given name ("Идзинли"/"Изинли" vs "Дзинли")
    const a = partsA[0].toLowerCase().replace(/ё/g, "е");
    const b = partsB[0].toLowerCase().replace(/ё/g, "е");
    if (
      a.length >= 6 &&
      b.length >= 5 &&
      /^и(?:дз|цз|з|чж|дж)/u.test(a) &&
      /^(?:дз|цз|з|чж|дж)/u.test(b)
    ) {
      return areSingleTokenPhoneticVariants(a.slice(1), b);
    }
    if (
      b.length >= 6 &&
      a.length >= 5 &&
      /^и(?:дз|цз|з|чж|дж)/u.test(b) &&
      /^(?:дз|цз|з|чж|дж)/u.test(a)
    ) {
      return areSingleTokenPhoneticVariants(a, b.slice(1));
    }
  }

  return false;
}

function areSingleTokenPhoneticVariants(tokA: string, tokB: string): boolean {
  const cleanA = tokA.toLowerCase().replace(/ё/g, "е").replace(/[-']/g, "");
  const cleanB = tokB.toLowerCase().replace(/ё/g, "е").replace(/[-']/g, "");
  if (cleanA === cleanB) return true;
  if (cleanA.length < 4 || cleanB.length < 4) return false;

  const stemA = stripRussianCaseEnding(cleanA);
  const stemB = stripRussianCaseEnding(cleanB);
  if (stemA === stemB && stemA.length >= 4) return true;

  // Guard 1: Initial phoneme group must match ("Адзинь" [a] != "Идзинли" [i]; "Имен" [i] != "Меюй" [m])
  if (initialPhonemeGroup(stemA) !== initialPhonemeGroup(stemB)) {
    return false;
  }

  // Guard 2: Liquid/sonorant consonant signature ([лр]) must match so "Стайлз" and "Рид" or "Адзинь" and "Идзинли" never collide
  const liquidsA = (stemA.match(/[лрlr]/gu) || []).join("");
  const liquidsB = (stemB.match(/[лрlr]/gu) || []).join("");
  if (liquidsA !== liquidsB) {
    return false;
  }

  const sonA = extractSonorantSignature(stemA);
  const sonB = extractSonorantSignature(stemB);
  if (boundedDamerauLevenshtein(sonA, sonB, 1) > 1) {
    return false;
  }

  const skelA = buildPhoneticEntitySkeleton(stemA);
  const skelB = buildPhoneticEntitySkeleton(stemB);
  const skelDist = boundedDamerauLevenshtein(skelA, skelB, 1);
  if (skelDist > 1) return false;

  const minStemLen = Math.min(stemA.length, stemB.length);
  const maxAllowedStemDist = minStemLen >= 5 ? 2 : 1;
  const collapseAffricates = (s: string) =>
    s.replace(/[ьъ]/gu, "").replace(/дз|цз/gu, "з").replace(/дж|чж/gu, "ж");
  const signlessStemA = collapseAffricates(stemA);
  const signlessStemB = collapseAffricates(stemB);
  const rawStemDist = boundedDamerauLevenshtein(
    signlessStemA,
    signlessStemB,
    maxAllowedStemDist,
  );
  return rawStemDist <= maxAllowedStemDist;
}

export type CanonicalTranscriptResult = {
  text: string;
  cues?: TimedTranscriptCue[];
  canonicalRoster: string[];
  variantToCanonical: Map<string, string>;
};

/**
 * Scans complete subtitle text/cues, clusters ASR phonetic variants of recurring
 * proper nouns, and normalizes rare misspellings to their dominant canonical form.
 */
export function canonicalizeTranscriptEntities(
  rawText: string,
  rawCues?: readonly TimedTranscriptCue[],
): CanonicalTranscriptResult {
  const cleanedCues = rawCues
    ?.map((c) => ({
      startSec: c.startSec,
      text: cleanAsrTranscriptText(c.text),
    }))
    .filter((c) => Boolean(c.text));

  const cleanedText = cleanedCues?.length
    ? cleanedCues.map((c) => c.text).join(" ")
    : cleanAsrTranscriptText(rawText);

  if (!cleanedText || cleanedText.length < 120) {
    return {
      text: cleanedText,
      cues: cleanedCues,
      canonicalRoster: [],
      variantToCanonical: new Map(),
    };
  }

  // Count lowercase word frequencies so sentence-initial common words are never treated as proper names
  const lowerCounts = new Map<string, number>();
  const allWords = cleanedText.match(/\p{L}{2,}/gu) || [];
  for (const w of allWords) {
    if (/^\p{Ll}/u.test(w)) {
      const k = w.toLowerCase().replace(/ё/g, "е");
      lowerCounts.set(k, (lowerCounts.get(k) ?? 0) + 1);
    }
  }

  const candidateCounts = new Map<string, number>();

  // 1. Collect recurring 2-word compound proper nouns (e.g. "И Дзинли", "Хао Имен")
  const twoWordRe =
    /(?<![\p{L}\p{N}])(\p{Lu}\p{Ll}{0,9})\s+(\p{Lu}\p{Ll}{2,14})(?![\p{L}\p{N}])/gu;
  for (const m of cleanedText.matchAll(twoWordRe)) {
    const w1 = m[1];
    const w2 = m[2];
    const l1 = w1.toLowerCase().replace(/ё/g, "е");
    const l2 = w2.toLowerCase().replace(/ё/g, "е");
    if (HONORIFIC_PREFIXES.has(l1) || COMMON_CAPITALIZED_STOPWORDS.has(l1)) {
      continue;
    }
    if (isStopEntityToken(w2)) continue;
    if ((lowerCounts.get(l2) ?? 0) >= 3) continue;
    // Allow 1-letter surname like "И" ONLY when followed by a capitalized given name
    if (w1.length === 1 && !/^[ИЛиЮЯОАЕУ]$/u.test(w1)) continue;
    if (w1.length >= 2 && (lowerCounts.get(l1) ?? 0) >= 4) continue;

    const full = `${w1} ${w2}`;
    candidateCounts.set(full, (candidateCounts.get(full) ?? 0) + 1);
  }

  // 2. Collect recurring 1-word proper nouns (e.g. "Линжиран", "Магда", "Идзинли")
  const oneWordRe = /(?<![\p{L}\p{N}])(\p{Lu}[\p{Ll}]{3,16})(?![\p{L}\p{N}])/gu;
  for (const m of cleanedText.matchAll(oneWordRe)) {
    const w = m[1];
    if (isStopEntityToken(w)) continue;
    const lw = w.toLowerCase().replace(/ё/g, "е");
    const capCount = (candidateCounts.get(w) ?? 0) + 1;
    // Track raw counts first; filter common words below
    candidateCounts.set(w, capCount);
    void lw;
  }

  const filteredCandidates = Array.from(candidateCounts.entries())
    .filter(([name, count]) => {
      if (name.includes(" ")) {
        return count >= 2;
      }
      const lw = name.toLowerCase().replace(/ё/g, "е");
      const lc = lowerCounts.get(lw) ?? 0;
      return count >= 1 && lc <= Math.floor(count * 0.4);
    })
    .sort((a, b) => {
      // Prefer higher frequency, then 2-word full name over 1-word fused variant
      if (b[1] !== a[1]) return b[1] - a[1];
      return Number(b[0].includes(" ")) - Number(a[0].includes(" "));
    });

  type Cluster = {
    canonical: string;
    totalCount: number;
    members: Array<{ form: string; count: number }>;
  };
  const clusters: Cluster[] = [];

  for (const [form, count] of filteredCandidates.slice(0, 160)) {
    let matched: Cluster | null = null;
    for (const cl of clusters) {
      if (arePhoneticEntityVariants(cl.canonical, form)) {
        matched = cl;
        break;
      }
    }
    if (matched) {
      matched.members.push({ form, count });
      matched.totalCount += count;
      // Promote a 2-word full name if it has substantial frequency (>= 35% of fused form)
      if (
        form.includes(" ") &&
        !matched.canonical.includes(" ") &&
        count >= 3 &&
        count >= matched.members[0].count * 0.35
      ) {
        matched.canonical = form;
      }
    } else {
      clusters.push({
        canonical: form,
        totalCount: count,
        members: [{ form, count }],
      });
    }
  }

  const variantToCanonical = new Map<string, string>();
  const canonicalRoster: string[] = [];

  for (const cl of clusters) {
    if (cl.totalCount >= 3) {
      canonicalRoster.push(cl.canonical);
    }
    if (cl.members.length < 2 || cl.totalCount < 4) continue;

    // Only normalize when canonical is an indeclinable or clearly dominant ASR spelling
    const canonIsIndeclinable =
      /[иоуэюе]$/iu.test(cl.canonical) ||
      (!/[ая]$/iu.test(cl.canonical) && cl.canonical.includes(" ")) ||
      /ран$|лин$|мин$|чен$|цзин$/iu.test(cl.canonical);

    for (const member of cl.members) {
      if (member.form === cl.canonical) continue;
      // Do not overwrite clean case inflections of a declinable Russian/European stem (e.g. Магда -> Магду)
      const sameDeclinedStem =
        stripRussianCaseEnding(member.form) ===
          stripRussianCaseEnding(cl.canonical) &&
        !member.form.includes(" ") &&
        !cl.canonical.includes(" ");
      if (sameDeclinedStem && !canonIsIndeclinable) continue;
      variantToCanonical.set(member.form, cl.canonical);
    }
  }

  if (variantToCanonical.size === 0) {
    return {
      text: cleanedText,
      cues: cleanedCues,
      canonicalRoster: canonicalRoster.slice(0, 10),
      variantToCanonical,
    };
  }

  const escapedVariants = Array.from(variantToCanonical.keys())
    .sort((a, b) => b.length - a.length)
    .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const replaceRe = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${escapedVariants.join("|")})(?![\\p{L}\\p{N}])`,
    "gu",
  );
  const applyMap = (s: string) =>
    s.replace(replaceRe, (hit) => variantToCanonical.get(hit) ?? hit);

  const normalizedCues = cleanedCues?.map((c) => ({
    startSec: c.startSec,
    text: applyMap(c.text),
  }));
  const normalizedText = normalizedCues?.length
    ? normalizedCues.map((c) => c.text).join(" ")
    : applyMap(cleanedText);

  return {
    text: normalizedText,
    cues: normalizedCues,
    canonicalRoster: canonicalRoster.slice(0, 10),
    variantToCanonical,
  };
}

/**
 * Groups subtitle cues into scene-coherent paragraphs (breaking on silence/scene gaps >= 6s)
 * and packs them into `<= 23,200`-char blocks so rolling context headers fit inside 24,000 chars.
 */
export function buildSceneAwareBlocks(
  transcript: TranscriptResult,
  maxBlockChars = MAX_STATEFUL_BLOCK_BODY_CHARS,
): {
  blocks: ContextBlock[];
  canonicalRoster: string[];
  cleanedTranscript: CanonicalTranscriptResult;
} {
  const cleanedTranscript = canonicalizeTranscriptEntities(
    transcript.text,
    transcript.cues,
  );
  const cues = cleanedTranscript.cues;

  let paragraphs: ContextParagraph[];
  if (!cues?.length) {
    paragraphs = buildContextParagraphs(cleanedTranscript.text, undefined, 480);
  } else {
    paragraphs = [];
    let current = "";
    let startSec = 0;
    let lastCueSec = 0;
    const flush = () => {
      if (current) paragraphs.push({ text: current, startSec });
      current = "";
    };
    for (const cue of cues) {
      const gap = cue.startSec - lastCueSec;
      for (const piece of splitContextText(cue.text, 480)) {
        const sceneBreak = gap >= 6 && current.length >= 200;
        const spanBreak =
          cue.startSec - startSec >= 45 && current.length >= 300;
        if (
          current &&
          (current.length + piece.length + 1 > 480 || sceneBreak || spanBreak)
        ) {
          flush();
        }
        if (!current) startSec = cue.startSec;
        current = current ? `${current} ${piece}` : piece;
        lastCueSec = cue.startSec;
      }
    }
    flush();
  }

  const blocks = packContextBlocks(paragraphs, maxBlockChars);
  return {
    blocks,
    canonicalRoster: cleanedTranscript.canonicalRoster,
    cleanedTranscript,
  };
}

/**
 * Builds a compact (< 450 chars) rolling context header for block `k > 0`
 * so YandexGPT preserves character names and story/topic continuity across hours 2–4.
 */
export function buildRollingContextHeader(options: {
  videoTitle?: string;
  canonicalRoster: readonly string[];
  priorAnchors: readonly string[];
  maxHeaderChars?: number;
}): string {
  const maxChars = options.maxHeaderChars ?? 440;
  const parts: string[] = [];
  const cleanTitle = (options.videoTitle || "").replace(/\s+/g, " ").trim();
  if (cleanTitle && cleanTitle.length <= 110) {
    parts.push(`тема: ${cleanTitle}`);
  }
  if (options.canonicalRoster.length > 0) {
    parts.push(
      `ключевые имена и термины: ${options.canonicalRoster.slice(0, 7).join(", ")}`,
    );
  }
  const anchors = options.priorAnchors
    .map((a) => a.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(-2);
  if (anchors.length > 0) {
    parts.push(`ранее: ${anchors.join(" ")}`);
  }
  if (parts.length === 0) return "";

  let body = `${ROLLING_CONTEXT_HEADER_PREFIX} (только для связности имён, не пересказывать повторно): ${parts.join("; ")}.]`;
  if (body.length > maxChars) {
    body = `${body.slice(0, maxChars - 2).trimEnd()}.]`;
  }
  return body;
}

/**
 * Checks whether a YandexGPT output thesis merely echoes the synthetic rolling context header.
 */
export function isRollingContextEcho(text: string): boolean {
  const s = (text || "").trim();
  if (!s) return false;
  return (
    /справочный\s+контекст\s+предыдущих\s+сцен/iu.test(s) ||
    /только\s+для\s+связности\s+им[её]н/iu.test(s) ||
    /^ключевые\s+имена\s+и\s+термины\s*:/iu.test(s)
  );
}
