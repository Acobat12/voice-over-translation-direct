/**
 * Universal Canonical Entity, Name, Surname & Terminology Anchoring (v3).
 *
 * Combines two complementary, zero-hardcoding mechanisms:
 *  1) External Video Grounding (when original metadata / subtitles are available):
 *     Extracts both 2-word (`Elena Rostova`, `Andrej Karpathy`) and 1-word
 *     (`Stiles`, `Reed`, `Kubernetes`, `Turbopack`) proper nouns and technical
 *     identifiers from the video's original title, author, description,
 *     translationHelp, and original-language subtitles.
 *  2) Intra-Document Recurring Proper Noun Clustering & Source-Aligned Unification
 *     (works even when NO subtitles or Latin metadata exist!):
 *     Discovers recurring proper nouns directly from mid-sentence capitalized
 *     Cyrillic tokens across the full Russian summary (grouping all Russian case
 *     inflections under a shared stem), resolves one canonical target spelling
 *     for the entire document, and unifies phonetic/transliteration variants
 *     ONLY inside translated sentences whose paired Russian source sentence
 *     actually contains that entity — eliminating cross-chunk name drift
 *     (`Stiles/Styles/Stajls/Stailz/Stilz`, `Reed/Reid/Ried/Ridd/Reeds`) on
 *     multi-hour summaries with zero false positives on common words.
 */

export type SummaryEntityContext = {
  originalTitle?: string;
  localizedTitle?: string;
  author?: string;
  description?: string;
  transcriptText?: string;
  transcriptLanguage?: string;
  translationHelpTerms?: string[];
};

export type VerifiedPersonEntity = {
  canonicalFull: string;
  canonicalFirst: string;
  canonicalLast: string;
  skeletonFirst: string;
  skeletonLast: string;
};

export type VerifiedSingleProperEntity = {
  canonical: string;
  skeleton: string;
  consonantSkeleton: string;
};

export type VerifiedTechEntity = {
  canonical: string;
  skeleton: string;
};

export type ResolvedEntityGlossary = {
  persons: VerifiedPersonEntity[];
  singleProperNames: VerifiedSingleProperEntity[];
  techTerms: VerifiedTechEntity[];
  exactTerms: Set<string>;
};

export type RecurringProperNounCluster = {
  stem: string;
  nominativeBase: string;
  surfaceForms: Set<string>;
  genitiveForms: Set<string>;
  skeleton: string;
  consonantSkeleton: string;
  canonicalLatin?: string;
};

const LATIN_TARGET_LANGS = new Set([
  "af",
  "az",
  "bs",
  "ca",
  "cs",
  "cy",
  "da",
  "de",
  "en",
  "eo",
  "es",
  "et",
  "eu",
  "fi",
  "fil",
  "fr",
  "ga",
  "gl",
  "hr",
  "ht",
  "hu",
  "id",
  "is",
  "it",
  "jv",
  "la",
  "lt",
  "lv",
  "mg",
  "mi",
  "ms",
  "mt",
  "nb",
  "nl",
  "no",
  "pl",
  "pt",
  "ro",
  "sk",
  "sl",
  "sq",
  "su",
  "sv",
  "sw",
  "tl",
  "tr",
  "uz",
  "vi",
  "zu",
]);

const GERMANIC_SAXON_GENITIVE_LANGS = new Set([
  "de",
  "nl",
  "sv",
  "da",
  "no",
  "nb",
  "nn",
  "is",
]);

const INFLECTED_LATIN_CASE_LANGS = new Set([
  "cs",
  "sk",
  "pl",
  "sl",
  "hr",
  "bs",
  "lt",
  "lv",
  "sr",
]);

const RUSSIAN_NON_ENTITY_CAP_WORDS = new Set([
  "автор",
  "видео",
  "восток",
  "воскресенье",
  "вторник",
  "глава",
  "декабрь",
  "запад",
  "итог",
  "июль",
  "июнь",
  "март",
  "ноябрь",
  "октябрь",
  "понедельник",
  "пятница",
  "раздел",
  "ролик",
  "север",
  "сентябрь",
  "среда",
  "суббота",
  "февраль",
  "финал",
  "часть",
  "четверг",
  "эпизод",
  "январь",
]);

/**
 * Common capitalized English/European stopwords that appear in Title Case video
 * titles or sentence starts and must NEVER be treated as person names.
 */
const TITLE_CASE_STOPWORDS = new Set([
  "a",
  "about",
  "after",
  "all",
  "also",
  "an",
  "and",
  "any",
  "are",
  "as",
  "at",
  "be",
  "because",
  "before",
  "best",
  "better",
  "between",
  "big",
  "build",
  "building",
  "but",
  "by",
  "can",
  "chapter",
  "code",
  "coding",
  "complete",
  "course",
  "create",
  "creating",
  "data",
  "day",
  "days",
  "deep",
  "demo",
  "design",
  "dev",
  "developer",
  "developers",
  "dive",
  "do",
  "does",
  "easy",
  "edition",
  "end",
  "engine",
  "episode",
  "every",
  "everything",
  "explained",
  "fast",
  "faster",
  "feature",
  "features",
  "final",
  "first",
  "for",
  "free",
  "from",
  "full",
  "future",
  "game",
  "get",
  "getting",
  "good",
  "great",
  "guide",
  "here",
  "high",
  "history",
  "how",
  "in",
  "inside",
  "into",
  "intro",
  "introduction",
  "is",
  "it",
  "its",
  "just",
  "key",
  "know",
  "language",
  "last",
  "learn",
  "learning",
  "lecture",
  "lesson",
  "let",
  "level",
  "life",
  "like",
  "live",
  "look",
  "made",
  "make",
  "making",
  "master",
  "modern",
  "more",
  "most",
  "much",
  "must",
  "my",
  "need",
  "new",
  "next",
  "no",
  "not",
  "now",
  "of",
  "official",
  "old",
  "on",
  "one",
  "only",
  "open",
  "or",
  "other",
  "our",
  "out",
  "over",
  "overview",
  "part",
  "performance",
  "podcast",
  "power",
  "pro",
  "problem",
  "problems",
  "project",
  "quick",
  "real",
  "release",
  "review",
  "right",
  "roadmap",
  "run",
  "running",
  "science",
  "secret",
  "secrets",
  "series",
  "server",
  "setup",
  "show",
  "simple",
  "smart",
  "software",
  "source",
  "speed",
  "start",
  "started",
  "state",
  "step",
  "stop",
  "story",
  "study",
  "summary",
  "system",
  "systems",
  "talk",
  "tech",
  "test",
  "testing",
  "than",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "thing",
  "things",
  "this",
  "those",
  "time",
  "tips",
  "to",
  "today",
  "tool",
  "tools",
  "top",
  "tour",
  "trailer",
  "true",
  "truth",
  "tutorial",
  "ultimate",
  "under",
  "up",
  "update",
  "use",
  "using",
  "version",
  "video",
  "vs",
  "watch",
  "way",
  "ways",
  "web",
  "week",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "will",
  "with",
  "without",
  "work",
  "working",
  "world",
  "year",
  "years",
  "you",
  "your",
  // German / French / Spanish / Afrikaans common sentence/title words
  "der",
  "die",
  "das",
  "dem",
  "den",
  "des",
  "ein",
  "eine",
  "und",
  "mit",
  "von",
  "für",
  "über",
  "nach",
  "bei",
  "aus",
  "les",
  "des",
  "pour",
  "avec",
  "los",
  "las",
  "para",
  "con",
  "van",
  "het",
  "vir",
  "oor",
  "saam",
  "later",
  "sonder",
]);

export function isLatinScriptTargetLanguage(langCode: string): boolean {
  const base = String(langCode || "")
    .trim()
    .toLowerCase()
    .split(/[-_]/)[0];
  return LATIN_TARGET_LANGS.has(base);
}

/**
 * Strips common Russian nominal/adjectival case inflections from proper names
 * (`Торвальдса` -> `Торвальдс`, `Стайлзом` -> `Стайлз`, `Риду` -> `Рид`)
 * while preserving short 3-letter stems like `Рид`.
 */
export function stripRussianCaseSuffix(word: string): string {
  const lower = word.toLowerCase().replace(/ё/g, "е");
  if (lower.length <= 3) return lower;

  const suffixes = [
    "овича",
    "евича",
    "овны",
    "евны",
    "ому",
    "ему",
    "ыми",
    "ими",
    "ого",
    "его",
    "ами",
    "ями",
    "ом",
    "ем",
    "ой",
    "ей",
    "ою",
    "ею",
    "ам",
    "ям",
    "ах",
    "ях",
    "ов",
    "ев",
    "а",
    "я",
    "у",
    "ю",
    "е",
    "и",
    "ы",
  ];

  for (const suf of suffixes) {
    if (lower.length - suf.length >= 3 && lower.endsWith(suf)) {
      return lower.slice(0, -suf.length);
    }
  }
  return lower;
}

/**
 * Maps either Cyrillic or Latin words onto a shared coarse phonetic skeleton
 * so transliterated & cross-chunk variants (`Stiles` / `Styles` / `Stilz` /
 * `Stajls` / `Stailz` <-> `Стайлз`, `Reed` / `Reid` / `Ried` / `Ridd` <-> `Рид`,
 * `Карпаты` <-> `Karpathy`, `Кубернетес` <-> `Kubernetes`) map to a unified key.
 */
export function toPhoneticSkeleton(
  raw: string,
  isRussianInflected = false,
): string {
  let s = raw.trim().toLowerCase();
  if (!s) return "";

  if (isRussianInflected && /[\u0400-\u04FF]/u.test(s)) {
    s = stripRussianCaseSuffix(s);
  }

  const cyrMap: Record<string, string> = {
    а: "a",
    б: "b",
    в: "v",
    г: "g",
    д: "d",
    е: "e",
    ё: "o",
    ж: "j",
    з: "z",
    и: "i",
    й: "i",
    к: "k",
    л: "l",
    м: "m",
    н: "n",
    о: "o",
    п: "p",
    р: "r",
    с: "s",
    т: "t",
    у: "u",
    ф: "f",
    х: "h",
    ц: "ts",
    ч: "ch",
    ш: "sh",
    щ: "sh",
    ъ: "",
    ы: "i",
    ь: "",
    э: "e",
    ю: "u",
    я: "a",
    і: "i",
    ї: "i",
    є: "e",
    ґ: "g",
    ў: "u",
  };

  let out = "";
  for (const ch of s) {
    out += Object.hasOwn(cyrMap, ch) ? cyrMap[ch] : ch;
  }

  out = out
    .replace(/[àáâãäå]/g, "a")
    .replace(/[èéêë]/g, "e")
    .replace(/[ìíîï]/g, "i")
    .replace(/[òóôõöø]/g, "o")
    .replace(/[ùúûü]/g, "u")
    .replace(/ñ/g, "n")
    .replace(/ç/g, "s")
    .replace(/ß/g, "s")
    // Normalize English silent `-e-` before final `-s` (`Stiles`/`Styles` -> `Stils`)
    .replace(/([bcdfghjklmnpqrstvwxyz])es$/g, "$1s")
    .replace(/sch/g, "sh")
    .replace(/tsch/g, "ch")
    .replace(/shch/g, "sh")
    .replace(/ph/g, "f")
    .replace(/th/g, "t")
    .replace(/kh/g, "h")
    .replace(/ck/g, "k")
    .replace(/qu/g, "kv")
    .replace(/x/g, "ks")
    .replace(/w/g, "v")
    .replace(/c(?=[eiy])/g, "s")
    .replace(/c/g, "k")
    .replace(/q/g, "k")
    .replace(/dge/g, "j")
    .replace(/dzh/g, "j")
    .replace(/au|ou|ow/g, "au")
    .replace(/oo/g, "u")
    .replace(/ee|ea|ie/g, "i")
    .replace(/ey|ei|ay|ai|ej|aj/g, "i")
    .replace(/j/g, "i")
    .replace(/y/g, "i")
    .replace(/z$/g, "s")
    .replace(/h(?![aeiou])/g, "")
    .replace(/[^a-z0-9]/g, "");

  out = out.replace(/(.)\1+/g, "$1");

  if (out.length > 2) {
    const head = out[0];
    const body = out.slice(1).replace(/e/g, "i").replace(/o/g, "a");
    out = (head + body).replace(/(.)\1+/g, "$1");
  }

  return out;
}

export function toConsonantSkeleton(
  raw: string,
  isRussianInflected = false,
): string {
  const sk = toPhoneticSkeleton(raw, isRussianInflected);
  if (!sk) return "";
  return sk
    .replace(/z/g, "s")
    .replace(/[aeiou]/g, "")
    .replace(/(.)\1+/g, "$1");
}

export function phoneticSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  if (Math.abs(a.length - b.length) > Math.ceil(maxLen * 0.45)) {
    return 0;
  }

  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;

  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }

  return 1 - prev[b.length] / maxLen;
}

function isLikelyTechToken(token: string): boolean {
  if (token.length < 2 || token.length > 40) return false;
  if (/^https?:\/\//i.test(token)) return false;
  if (/^[A-Za-z][A-Za-z0-9]*\.[A-Za-z0-9.+#-]+$/.test(token)) return true;
  if (/^[A-Za-z]+[a-z][A-Z][A-Za-z0-9+#.-]*$/.test(token)) return true;
  if (/^[A-Z]{2,}[a-z][A-Za-z0-9+#.-]*$/.test(token)) return true;
  if (
    /^[A-Za-z][A-Za-z0-9]*[-_][A-Za-z0-9._+-]+$/.test(token) &&
    /[A-Z0-9]/.test(token)
  ) {
    return true;
  }
  if (/^(?:C\+\+|C#|F#|[A-Z]{1,5}\d+[A-Za-z0-9.-]*)$/.test(token)) return true;
  return false;
}

/**
 * Builds a verified glossary of 2-word person names, 1-word proper names, and
 * technical terms strictly from the video's actual metadata & original subtitles.
 */
export function buildVerifiedEntityGlossary(
  context?: SummaryEntityContext,
): ResolvedEntityGlossary {
  const personsMap = new Map<string, VerifiedPersonEntity>();
  const singleProperMap = new Map<string, VerifiedSingleProperEntity>();
  const techMap = new Map<string, VerifiedTechEntity>();
  const exactTerms = new Set<string>();

  if (!context) {
    return {
      persons: [],
      singleProperNames: [],
      techTerms: [],
      exactTerms,
    };
  }

  const highTrustSources = [
    context.originalTitle || "",
    context.localizedTitle || "",
    context.author || "",
    ...(context.translationHelpTerms || []),
  ].filter(Boolean);

  const broadSources = [
    ...highTrustSources,
    (context.description || "").slice(0, 6_000),
    (context.transcriptText || "").slice(0, 50_000),
  ].filter(Boolean);

  const combinedText = broadSources.join("\n");
  if (!combinedText.trim()) {
    return {
      persons: [],
      singleProperNames: [],
      techTerms: [],
      exactTerms,
    };
  }

  // 1. Extract invariant technical / brand tokens
  const techTokenRe =
    /\b(?:C\+\+|C#|F#|[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9+#-]+)+|[A-Za-z0-9]+[-_][A-Za-z0-9._+-]+|[A-Za-z]{2,32})\b/g;
  for (const match of combinedText.matchAll(techTokenRe)) {
    const token = match[0].replace(/[.,;:!?]+$/, "");
    if (!token) continue;
    if (isLikelyTechToken(token)) {
      exactTerms.add(token);
      if (token.length >= 5 && /^[A-Za-z]/.test(token)) {
        const sk = toPhoneticSkeleton(token, false);
        if (sk.length >= 4 && !techMap.has(sk)) {
          techMap.set(sk, { canonical: token, skeleton: sk });
        }
      }
    }
  }

  const capCounts = new Map<string, number>();
  const capWordRe = /\b([A-Z][a-zA-Z0-9]{4,24})\b/g;
  for (const match of combinedText.matchAll(capWordRe)) {
    const word = match[1];
    if (TITLE_CASE_STOPWORDS.has(word.toLowerCase())) continue;
    capCounts.set(word, (capCounts.get(word) ?? 0) + 1);
  }
  const highTrustJoined = highTrustSources.join(" ");
  for (const [word, count] of capCounts.entries()) {
    // A single capitalized occurrence is commonly just sentence-initial casing.
    // Require recurrence in the transcript or explicit metadata confirmation.
    if (count >= 2 || highTrustJoined.includes(word)) {
      const sk = toPhoneticSkeleton(word, false);
      if (sk.length >= 5 && !techMap.has(sk)) {
        techMap.set(sk, { canonical: word, skeleton: sk });
      }
    }
  }

  // 2. Extract 2-word Title-Case Person Names via sliding window
  const twoWordCounts = new Map<
    string,
    { first: string; last: string; count: number; inHighTrust: boolean }
  >();
  const singleLatinCapRe = /\b([A-ZÀ-ÖØ-Þ][a-zA-Zà-öø-ÿ'-]{1,24})\b/g;
  const latinMatches = Array.from(combinedText.matchAll(singleLatinCapRe));

  for (let i = 0; i + 1 < latinMatches.length; i += 1) {
    const m1 = latinMatches[i];
    const m2 = latinMatches[i + 1];
    const end1 = (m1.index ?? 0) + m1[0].length;
    const between = combinedText.slice(end1, m2.index ?? end1);
    if (!/^[ \t]+$/.test(between)) continue;

    const first = m1[1];
    const last = m2[1];
    if (!/^[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ]{1,20}$/.test(first)) continue;
    if (
      TITLE_CASE_STOPWORDS.has(first.toLowerCase()) ||
      TITLE_CASE_STOPWORDS.has(last.toLowerCase())
    ) {
      continue;
    }
    const full = `${first} ${last}`;
    const prev = twoWordCounts.get(full);
    if (prev) {
      prev.count += 1;
    } else {
      twoWordCounts.set(full, {
        first,
        last,
        count: 1,
        inHighTrust: highTrustJoined.includes(full),
      });
    }
  }

  for (const [full, info] of twoWordCounts.entries()) {
    if (!info.inHighTrust && info.count < 2) {
      continue;
    }
    const skFirst = toPhoneticSkeleton(info.first, false);
    const skLast = toPhoneticSkeleton(info.last, false);
    if (skFirst.length >= 2 && skLast.length >= 2) {
      personsMap.set(full.toLowerCase(), {
        canonicalFull: full,
        canonicalFirst: info.first,
        canonicalLast: info.last,
        skeletonFirst: skFirst,
        skeletonLast: skLast,
      });
    }
  }

  // 3. Extract verified 1-word Proper Names (length >= 3, e.g. `Stiles`, `Reed`)
  // Require strict mid-sentence capitalization (>= 2 times after lowercase word in
  // transcript/description) OR explicit presence in high-trust metadata.
  const midSentenceSingleCounts = new Map<string, number>();
  const midSentenceLatinRe =
    /(?<=[a-zà-öø-ÿ0-9]),?[ \t]+([A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ]{2,22})\b/g;
  for (const m of combinedText.matchAll(midSentenceLatinRe)) {
    const word = m[1];
    if (TITLE_CASE_STOPWORDS.has(word.toLowerCase())) continue;
    midSentenceSingleCounts.set(
      word,
      (midSentenceSingleCounts.get(word) ?? 0) + 1,
    );
  }

  for (const m of highTrustJoined.matchAll(
    /\b([A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ]{2,22})\b/g,
  )) {
    const word = m[1];
    if (TITLE_CASE_STOPWORDS.has(word.toLowerCase())) continue;
    midSentenceSingleCounts.set(
      word,
      (midSentenceSingleCounts.get(word) ?? 0) + 2,
    );
  }

  for (const [word, score] of midSentenceSingleCounts.entries()) {
    if (score < 2) continue;
    const sk = toPhoneticSkeleton(word, false);
    const csk = toConsonantSkeleton(word, false);
    if (
      sk.length >= 2 &&
      csk.length >= 2 &&
      !singleProperMap.has(word.toLowerCase())
    ) {
      singleProperMap.set(word.toLowerCase(), {
        canonical: word,
        skeleton: sk,
        consonantSkeleton: csk,
      });
    }
  }

  return {
    persons: Array.from(personsMap.values()),
    singleProperNames: Array.from(singleProperMap.values()),
    techTerms: Array.from(techMap.values()),
    exactTerms,
  };
}

/**
 * Discovers recurring proper nouns directly from the Russian summary text
 * using strict mid-sentence capitalization + Russian declension stem clustering.
 * Works universally for any video, character, person, or place without hardcoding!
 */
export function discoverRecurringRussianProperNouns(
  russianTexts: ReadonlyArray<string>,
  glossary?: ResolvedEntityGlossary,
  existingCanonicalByStem?: ReadonlyMap<string, string>,
): RecurringProperNounCluster[] {
  const fullText = russianTexts.join("\n");
  if (!fullText.trim()) return [];

  // 1. Identify stems that appear strictly mid-sentence (after a lowercase Cyrillic letter)
  const midSentenceStemCounts = new Map<string, number>();
  const midSentenceRuRe =
    /(?<=[а-яё]),?[ \t]+([А-ЯЁ][а-яё]{2,24})(?![А-ЯЁа-яё])/g;

  for (const m of fullText.matchAll(midSentenceRuRe)) {
    const word = m[1];
    if (RUSSIAN_NON_ENTITY_CAP_WORDS.has(word.toLowerCase())) continue;
    const stem = stripRussianCaseSuffix(word);
    if (stem.length < 3) continue;
    midSentenceStemCounts.set(stem, (midSentenceStemCounts.get(stem) ?? 0) + 1);
  }

  // 2. Collect all capitalized occurrences (including sentence-initial) for discovered stems
  const rawClusters = new Map<
    string,
    {
      formsCount: Map<string, number>;
      totalCount: number;
      midCount: number;
    }
  >();

  const anyCyrCapRe = /(?<![А-ЯЁа-яё])([А-ЯЁ][а-яё]{2,24})(?![А-ЯЁа-яё])/g;
  for (const m of fullText.matchAll(anyCyrCapRe)) {
    const word = m[1];
    if (RUSSIAN_NON_ENTITY_CAP_WORDS.has(word.toLowerCase())) continue;
    const stem = stripRussianCaseSuffix(word);
    if (stem.length < 3) continue;

    const midCount = midSentenceStemCounts.get(stem) ?? 0;
    if (midCount === 0) continue;

    let entry = rawClusters.get(stem);
    if (!entry) {
      entry = { formsCount: new Map(), totalCount: 0, midCount };
      rawClusters.set(stem, entry);
    }
    entry.totalCount += 1;
    entry.formsCount.set(word, (entry.formsCount.get(word) ?? 0) + 1);
  }

  const singlePool: VerifiedSingleProperEntity[] = [
    ...(glossary?.singleProperNames ?? []),
    ...(glossary?.persons ?? []).flatMap((p) => [
      {
        canonical: p.canonicalFirst,
        skeleton: p.skeletonFirst,
        consonantSkeleton: toConsonantSkeleton(p.canonicalFirst, false),
      },
      {
        canonical: p.canonicalLast,
        skeleton: p.skeletonLast,
        consonantSkeleton: toConsonantSkeleton(p.canonicalLast, false),
      },
    ]),
  ];

  const clusters: RecurringProperNounCluster[] = [];

  for (const [stem, entry] of rawClusters.entries()) {
    // Pick base/nominative guess: prefer shortest form whose lowercase equals `stem`,
    // otherwise most frequent shortest form (e.g. `Стайлз` over `Стайлза`, `Рид` over `Рида`, `Елена` over `Елены`)
    const sortedForms = Array.from(entry.formsCount.entries()).sort(
      ([fA, cA], [fB, cB]) => {
        const aIsExactStem =
          fA.toLowerCase().replace(/ё/g, "е") === stem ? 1 : 0;
        const bIsExactStem =
          fB.toLowerCase().replace(/ё/g, "е") === stem ? 1 : 0;
        if (aIsExactStem !== bIsExactStem) return bIsExactStem - aIsExactStem;
        const aNomFem = /[ая]$/i.test(fA) ? 1 : 0;
        const bNomFem = /[ая]$/i.test(fB) ? 1 : 0;
        if (aNomFem !== bNomFem && fA.length === fB.length)
          return bNomFem - aNomFem;
        if (fA.length !== fB.length) return fA.length - fB.length;
        return cB - cA;
      },
    );

    const nominativeBase = sortedForms[0][0];
    const sk = toPhoneticSkeleton(nominativeBase, false);
    const skStem = toPhoneticSkeleton(stem, false);
    const csk = toConsonantSkeleton(nominativeBase, false);

    // Check if this stem has an external canonical match in video metadata/subtitles
    let canonicalLatin = existingCanonicalByStem?.get(stem);
    if (!canonicalLatin && singlePool.length > 0) {
      let bestCand: VerifiedSingleProperEntity | null = null;
      let bestScore = 0;
      let secondScore = 0;

      for (const cand of singlePool) {
        const candStem =
          cand.skeleton.length >= 4 && cand.skeleton.endsWith("a")
            ? cand.skeleton.slice(0, -1)
            : cand.skeleton;
        const sim = Math.max(
          phoneticSimilarity(sk, cand.skeleton),
          phoneticSimilarity(skStem, cand.skeleton),
          phoneticSimilarity(skStem, candStem),
        );
        const consBonus =
          csk.length >= 2 && csk === cand.consonantSkeleton ? 0.05 : 0;
        const score = Math.min(1, sim + consBonus);
        if (score > bestScore) {
          secondScore = bestScore;
          bestScore = score;
          bestCand = cand;
        } else if (score > secondScore) {
          secondScore = score;
        }
      }

      if (bestCand && bestScore >= 0.86 && bestScore - secondScore >= 0.06) {
        canonicalLatin = bestCand.canonical;
      }
    }

    // Require >= 2 occurrences across document (or 1 mid-sentence occurrence backed by verified metadata)
    if (entry.totalCount < 2 && !canonicalLatin) {
      continue;
    }

    const surfaceForms = new Set(entry.formsCount.keys());
    const genitiveForms = new Set<string>();
    for (const form of surfaceForms) {
      if (form !== nominativeBase && /[аяыи]$/i.test(form)) {
        genitiveForms.add(form);
      }
    }

    clusters.push({
      stem,
      nominativeBase,
      surfaceForms,
      genitiveForms,
      skeleton: sk,
      consonantSkeleton: csk,
      canonicalLatin,
    });
  }

  return clusters;
}

function isTokenPhoneticVariantOfCluster(
  cleanLatinWord: string,
  cluster: RecurringProperNounCluster,
): boolean {
  if (cleanLatinWord.length < 2) return false;
  const wordSk = toPhoneticSkeleton(cleanLatinWord, false);
  const wordCsk = toConsonantSkeleton(cleanLatinWord, false);
  if (!wordSk || !wordCsk) return false;

  // Exact phonetic skeleton match (`Stiles` == `Styles` == `Stilz` == `Stajls` == `Stailz` -> `stils`;
  // `Reed` == `Reid` == `Ried` == `Ridd` -> `rid`)
  if (wordSk === cluster.skeleton) {
    return true;
  }

  // Handle NMT false de-pluralization of `-s`-ending proper names (`Miles` -> `Mile`,
  // `Styles`/`Stiles` -> `Style`, `Brooks` -> `Brook`, `James` -> `Jame`)
  if (
    cluster.skeleton.endsWith("s") &&
    cleanLatinWord.length >= 3 &&
    toPhoneticSkeleton(`${cleanLatinWord}s`, false) === cluster.skeleton
  ) {
    return true;
  }

  const clusterStemSk =
    cluster.skeleton.length >= 4 && cluster.skeleton.endsWith("a")
      ? cluster.skeleton.slice(0, -1)
      : cluster.skeleton;
  const wordStemSk =
    wordSk.length >= 4 && wordSk.endsWith("a") ? wordSk.slice(0, -1) : wordSk;

  if (wordStemSk === clusterStemSk && wordCsk === cluster.consonantSkeleton) {
    return true;
  }

  const sim = Math.max(
    phoneticSimilarity(wordSk, cluster.skeleton),
    phoneticSimilarity(wordStemSk, clusterStemSk),
  );

  // For short names (2-3 consonants like `rd`, `stls`), require identical consonant skeleton!
  if (cluster.consonantSkeleton.length <= 3) {
    return wordCsk === cluster.consonantSkeleton && sim >= 0.75;
  }

  return sim >= 0.84 || (wordCsk === cluster.consonantSkeleton && sim >= 0.74);
}

function scoreCandidateCanonicalSpelling(
  word: string,
  cluster: RecurringProperNounCluster,
  inNominativeSentence: boolean,
): number {
  let score = inNominativeSentence ? 3.0 : 1.5;

  // Penalize awkward raw Slavic-phonetic transliteration artifacts (`Stajls`, `Stailz`, `Stilz`)
  // when clean target orthography (`Stiles`, `Reed`) is present across the summary
  if (/[aeiou]jz|[aeiou]jl|aj|yj|zj/i.test(word)) {
    score -= 1.6;
  }
  if (/z$/i.test(word) && !/z$/i.test(cluster.nominativeBase)) {
    score -= 0.8;
  }
  if (/[bcdfghklmnprstvwx]z$/i.test(word)) {
    score -= 1.1;
  }
  // Penalize trailing plural/genitive `-s` if the Russian nominative base does NOT end in `с`/`з`
  if (/s$/i.test(word) && !/[сзшщц]$/i.test(cluster.nominativeBase)) {
    score -= 1.2;
  }

  return score;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function segmentContainsAnyForm(
  sourceRu: string,
  forms: ReadonlySet<string>,
): boolean {
  for (const form of forms) {
    const re = new RegExp(`(?<![А-ЯЁа-яё])${escapeRegExp(form)}(?![А-ЯЁа-яё])`);
    if (re.test(sourceRu)) return true;
  }
  return false;
}

/**
 * Resolves a single canonical spelling per recurring proper-noun cluster across
 * ALL segments of the document and unifies any drifted variants ONLY inside
 * translated segments whose paired Russian source sentence actually mentions
 * that entity!
 */
export function unifyRecurringProperNounsAcrossDocument(
  sourceRuSegments: ReadonlyArray<string>,
  translatedSegments: ReadonlyArray<string>,
  targetLang: string,
  clusters: ReadonlyArray<RecurringProperNounCluster>,
  canonicalMapOut?: Map<string, string>,
): string[] {
  if (
    !isLatinScriptTargetLanguage(targetLang) ||
    clusters.length === 0 ||
    sourceRuSegments.length !== translatedSegments.length
  ) {
    return [...translatedSegments];
  }

  const baseLang = String(targetLang || "")
    .trim()
    .toLowerCase()
    .split(/[-_]/)[0];
  const allowsSaxonGenitiveS = GERMANIC_SAXON_GENITIVE_LANGS.has(baseLang);
  const allowsInflectedLatinCase = INFLECTED_LATIN_CASE_LANGS.has(baseLang);
  const inflectedCaseRe =
    /^([A-ZÀ-ÖØ-Þ][a-zA-Zà-öø-ÿ]{2,22}?)(ovi|ové|ovy|ova|ovu|owi|iem|ami|em|om|as|is|ui|am|e|a|u|i)$/;

  // Step 1: Ensure every cluster has ONE canonical Latin spelling across the document
  const activeClusters: Array<
    RecurringProperNounCluster & { resolvedCanonical: string }
  > = [];

  const capTokenRe = /\b([A-ZÀ-ÖØ-Þ][a-zA-Zà-öø-ÿ'’-]{2,26})\b/g;

  for (const cluster of clusters) {
    let resolved = cluster.canonicalLatin ?? canonicalMapOut?.get(cluster.stem);

    if (!resolved) {
      const candidateScores = new Map<string, number>();

      for (let i = 0; i < sourceRuSegments.length; i += 1) {
        const src = sourceRuSegments[i];
        if (!segmentContainsAnyForm(src, cluster.surfaceForms)) continue;

        const hasNominative = segmentContainsAnyForm(
          src,
          new Set([cluster.nominativeBase]),
        );
        const tr = translatedSegments[i] || "";

        for (const m of tr.matchAll(capTokenRe)) {
          const rawTok = m[1];
          const cleanTok = rawTok.replace(/(?:'s|’s|')$/i, "");
          if (TITLE_CASE_STOPWORDS.has(cleanTok.toLowerCase())) continue;

          // Also check stem without German genitive `-s` if base doesn't end in s/z
          let candidateWord = cleanTok;
          if (
            !/[сзшщц]$/i.test(cluster.nominativeBase) &&
            /s$/i.test(cleanTok) &&
            cleanTok.length >= 4 &&
            isTokenPhoneticVariantOfCluster(cleanTok.slice(0, -1), cluster)
          ) {
            candidateWord = cleanTok.slice(0, -1);
          }

          if (isTokenPhoneticVariantOfCluster(candidateWord, cluster)) {
            const add = scoreCandidateCanonicalSpelling(
              candidateWord,
              cluster,
              hasNominative,
            );
            candidateScores.set(
              candidateWord,
              (candidateScores.get(candidateWord) ?? 0) + add,
            );
          }
        }
      }

      let bestWord = "";
      let bestScore = -Infinity;
      for (const [word, sc] of candidateScores.entries()) {
        if (sc > bestScore) {
          bestScore = sc;
          bestWord = word;
        }
      }

      if (bestWord) {
        resolved = bestWord;
      }
    }

    if (resolved) {
      canonicalMapOut?.set(cluster.stem, resolved);
      activeClusters.push({ ...cluster, resolvedCanonical: resolved });
    }
  }

  if (activeClusters.length === 0) {
    return [...translatedSegments];
  }

  // Step 2: Source-aligned per-segment unification
  return translatedSegments.map((trSeg, segIdx) => {
    const srcSeg = sourceRuSegments[segIdx] || "";
    const presentClusters = activeClusters.filter((c) =>
      segmentContainsAnyForm(srcSeg, c.surfaceForms),
    );
    if (presentClusters.length === 0) {
      return trSeg;
    }

    return trSeg.replace(capTokenRe, (fullWord: string) => {
      let stemWord = fullWord;
      let aposSuffix = "";
      const aposMatch =
        /^(.*?)('(?:[a-zA-Zà-öø-ÿ]{1,6})?|’(?:[a-zA-Zà-öø-ÿ]{1,6})?)$/i.exec(
          fullWord,
        );
      if (aposMatch && aposMatch[1].length >= 2) {
        stemWord = aposMatch[1];
        aposSuffix = aposMatch[2];
      }

      if (TITLE_CASE_STOPWORDS.has(stemWord.toLowerCase())) {
        return fullWord;
      }

      for (const cluster of presentClusters) {
        const canonical = cluster.resolvedCanonical;
        const canonicalEndsWithSibilant = /[szx]$/i.test(canonical);

        // Case A: Direct match on `stemWord` (e.g. `Styles` -> `Stiles`, `Stailz` -> `Stiles`, `Ridd` -> `Reed`)
        if (isTokenPhoneticVariantOfCluster(stemWord, cluster)) {
          // Strip erroneous trailing `-s` if `canonical` doesn't end in sibilant (e.g. `Reeds` when not genitive)
          if (
            !canonicalEndsWithSibilant &&
            !aposSuffix &&
            /s$/i.test(stemWord) &&
            isTokenPhoneticVariantOfCluster(stemWord.slice(0, -1), cluster)
          ) {
            const hasRuGenitive = segmentContainsAnyForm(
              srcSeg,
              cluster.genitiveForms,
            );
            return allowsSaxonGenitiveS && hasRuGenitive
              ? `${canonical}s`
              : canonical;
          }
          return `${canonical}${aposSuffix}`;
        }

        // Case B: `stemWord` has trailing `-s` (`Rieds`, `Reeds`, `Ridds`) on a non-sibilant canonical (`Reed`)
        if (
          !canonicalEndsWithSibilant &&
          /s$/i.test(stemWord) &&
          stemWord.length >= 4 &&
          isTokenPhoneticVariantOfCluster(stemWord.slice(0, -1), cluster)
        ) {
          if (aposSuffix) {
            return `${canonical}${aposSuffix}`;
          }
          const hasRuGenitive = segmentContainsAnyForm(
            srcSeg,
            cluster.genitiveForms,
          );
          return allowsSaxonGenitiveS && hasRuGenitive
            ? `${canonical}s`
            : canonical;
        }

        // Case C: Inflected Slavic/Baltic Latin case suffix on consonant-final proper name
        // (e.g. Czech `Stylesovi` / `Stylzovi` -> `Stilesovi`, `Stylese` -> `Stilese`, `Redovi` -> `Reidovi`)
        if (
          allowsInflectedLatinCase &&
          !aposSuffix &&
          !/[aeiouy]$/i.test(canonical)
        ) {
          const inflMatch = inflectedCaseRe.exec(stemWord);
          if (
            inflMatch &&
            isTokenPhoneticVariantOfCluster(inflMatch[1], cluster)
          ) {
            return `${canonical}${inflMatch[2]}`;
          }
        }
      }

      return fullWord;
    });
  });
}

/**
 * Finds which verified 2-word person entities and technical brands from the
 * video's metadata/subtitles are mentioned in the Russian summary text.
 */
export function findConfidentSummaryEntities(
  russianTexts: string[],
  glossary: ResolvedEntityGlossary,
): {
  matchedPersons: VerifiedPersonEntity[];
  matchedTechReplacements: Array<{ cyrillicWord: string; canonical: string }>;
} {
  if (glossary.persons.length === 0 && glossary.techTerms.length === 0) {
    return { matchedPersons: [], matchedTechReplacements: [] };
  }

  const fullRu = russianTexts.join("\n");
  const matchedPersonsMap = new Map<string, VerifiedPersonEntity>();

  if (glossary.persons.length > 0) {
    const cyrCapWordRe = /(?<![А-ЯЁа-яё])([А-ЯЁ][а-яё-]{1,26})(?![А-ЯЁа-яё])/g;
    const cyrMatches = Array.from(fullRu.matchAll(cyrCapWordRe));
    const stripTrailingFemA = (sk: string) =>
      sk.length >= 4 && sk.endsWith("a") ? sk.slice(0, -1) : sk;

    for (let i = 0; i + 1 < cyrMatches.length; i += 1) {
      const cm1 = cyrMatches[i];
      const cm2 = cyrMatches[i + 1];
      const end1 = (cm1.index ?? 0) + cm1[0].length;
      const between = fullRu.slice(end1, cm2.index ?? end1);
      if (!/^[ \t]+$/.test(between)) continue;

      const sk1Inf = toPhoneticSkeleton(cm1[1], true);
      const sk1Raw = toPhoneticSkeleton(cm1[1], false);
      const sk2Inf = toPhoneticSkeleton(cm2[1], true);
      const sk2Raw = toPhoneticSkeleton(cm2[1], false);
      if (sk1Inf.length < 2 || sk2Inf.length < 2) continue;

      let best: VerifiedPersonEntity | null = null;
      let bestScore = 0;
      let secondBestScore = 0;

      for (const candidate of glossary.persons) {
        const candFirstStem = stripTrailingFemA(candidate.skeletonFirst);
        const candLastStem = stripTrailingFemA(candidate.skeletonLast);
        const sFirst = Math.max(
          phoneticSimilarity(sk1Inf, candidate.skeletonFirst),
          phoneticSimilarity(sk1Raw, candidate.skeletonFirst),
          phoneticSimilarity(sk1Inf, candFirstStem),
        );
        const sLast = Math.max(
          phoneticSimilarity(sk2Inf, candidate.skeletonLast),
          phoneticSimilarity(sk2Raw, candidate.skeletonLast),
          phoneticSimilarity(sk2Inf, candLastStem),
        );
        if (sFirst < 0.78 || sLast < 0.82) continue;
        const combined = sFirst * 0.4 + sLast * 0.6;
        if (combined > bestScore) {
          secondBestScore = bestScore;
          bestScore = combined;
          best = candidate;
        } else if (combined > secondBestScore) {
          secondBestScore = combined;
        }
      }

      if (best && bestScore >= 0.84 && bestScore - secondBestScore >= 0.08) {
        matchedPersonsMap.set(best.canonicalFull, best);
      }
    }
  }

  const matchedPersons = Array.from(matchedPersonsMap.values());
  const personSurnamesSkeletons = new Set(
    glossary.persons.flatMap((p) => [p.skeletonFirst, p.skeletonLast]),
  );

  const techReplacementMap = new Map<string, string>();
  if (glossary.techTerms.length > 0) {
    const cyrSingleCapRe = /(?<![А-ЯЁа-яё])([А-ЯЁ][а-яё]{4,26})(?![А-ЯЁа-яё])/g;
    for (const m of fullRu.matchAll(cyrSingleCapRe)) {
      const rawCyr = m[1];
      const exactSkeleton = toPhoneticSkeleton(rawCyr, false);
      if (
        exactSkeleton.length < 5 ||
        personSurnamesSkeletons.has(exactSkeleton)
      ) {
        continue;
      }

      let bestTech: VerifiedTechEntity | null = null;
      let bestScore = 0;
      let secondScore = 0;

      for (const tech of glossary.techTerms) {
        if (tech.canonical.length < 6) continue;
        const sim = phoneticSimilarity(exactSkeleton, tech.skeleton);
        if (sim > bestScore) {
          secondScore = bestScore;
          bestScore = sim;
          bestTech = tech;
        } else if (sim > secondScore) {
          secondScore = sim;
        }
      }

      if (bestTech && bestScore >= 0.92 && bestScore - secondScore >= 0.08) {
        techReplacementMap.set(rawCyr, bestTech.canonical);
      }
    }
  }

  return {
    matchedPersons,
    matchedTechReplacements: Array.from(techReplacementMap.entries()).map(
      ([cyrillicWord, canonical]) => ({ cyrillicWord, canonical }),
    ),
  };
}

export function applyPreTranslationTechGlossary(
  text: string,
  techReplacements: ReadonlyArray<{ cyrillicWord: string; canonical: string }>,
): string {
  if (!text || techReplacements.length === 0) return text;
  let out = text;
  for (const { cyrillicWord, canonical } of techReplacements) {
    const escaped = escapeRegExp(cyrillicWord);
    const re = new RegExp(
      `(?<![А-ЯЁа-яёA-Za-z0-9])${escaped}(?![А-ЯЁа-яёA-Za-z0-9])`,
      "g",
    );
    out = out.replace(re, canonical);
  }
  return out;
}

export function restoreCanonicalNamesInLatinTranslation(
  translatedText: string,
  targetLang: string,
  matchedPersons: ReadonlyArray<VerifiedPersonEntity>,
): string {
  if (
    !translatedText ||
    matchedPersons.length === 0 ||
    !isLatinScriptTargetLanguage(targetLang)
  ) {
    return translatedText;
  }

  let out = translatedText;

  const latinTwoWordRe =
    /\b([A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ]{1,22})\s+([A-ZÀ-ÖØ-Þ][a-zA-Zà-öø-ÿ'-]{2,26})\b/g;

  out = out.replace(latinTwoWordRe, (fullMatch, w1: string, w2: string) => {
    if (TITLE_CASE_STOPWORDS.has(w1.toLowerCase())) {
      return fullMatch;
    }
    let cleanW2 = w2;
    let suffix = "";
    const possMatch = /^(.*?)('s|’s|')$/.exec(w2);
    if (possMatch && possMatch[1].length >= 2) {
      cleanW2 = possMatch[1];
      suffix = possMatch[2];
    }

    const sk1 = toPhoneticSkeleton(w1, false);
    const sk2 = toPhoneticSkeleton(cleanW2, false);

    for (const person of matchedPersons) {
      if (w1 === person.canonicalFirst && cleanW2 === person.canonicalLast) {
        return fullMatch;
      }
      const sim1 = phoneticSimilarity(sk1, person.skeletonFirst);
      const sim2 = phoneticSimilarity(sk2, person.skeletonLast);
      const sameLastPrefix =
        sk2.length >= 5 &&
        person.skeletonLast.length >= 5 &&
        sk2.slice(0, 5) === person.skeletonLast.slice(0, 5);
      const sameInitial = sk1[0] && sk1[0] === person.skeletonFirst[0];
      if (
        (sim1 >= 0.78 && (sim2 >= 0.83 || (sameLastPrefix && sim2 >= 0.72))) ||
        (sameInitial &&
          sim1 >= 0.55 &&
          sim2 >= 0.86 &&
          person.skeletonLast.length >= 4)
      ) {
        if (
          !suffix &&
          targetLang.startsWith("de") &&
          cleanW2.endsWith("s") &&
          !person.canonicalLast.endsWith("s") &&
          phoneticSimilarity(
            toPhoneticSkeleton(cleanW2.slice(0, -1), false),
            person.skeletonLast,
          ) >= 0.9
        ) {
          suffix = "s";
        }
        return `${person.canonicalFirst} ${person.canonicalLast}${suffix}`;
      }
    }

    return fullMatch;
  });

  const latinSingleCapRe = /\b([A-ZÀ-ÖØ-Þ][a-zA-Zà-öø-ÿ'-]{3,26})\b/g;
  out = out.replace(latinSingleCapRe, (word: string) => {
    if (TITLE_CASE_STOPWORDS.has(word.toLowerCase())) return word;
    let cleanWord = word;
    let suffix = "";
    const possMatch = /^(.*?)('s|’s|')$/.exec(word);
    if (possMatch && possMatch[1].length >= 3) {
      cleanWord = possMatch[1];
      suffix = possMatch[2];
    }

    const sk = toPhoneticSkeleton(cleanWord, false);
    const consonantSk = toConsonantSkeleton(cleanWord, false);
    for (const person of matchedPersons) {
      if (person.canonicalLast.length < 4) continue;
      if (
        cleanWord === person.canonicalLast ||
        cleanWord === person.canonicalFirst
      ) {
        return word;
      }
      const sim = phoneticSimilarity(sk, person.skeletonLast);
      const personConsonantSk = toConsonantSkeleton(
        person.canonicalLast,
        false,
      );
      if (
        sim >= 0.85 ||
        (consonantSk.length >= 3 &&
          consonantSk === personConsonantSk &&
          sim >= 0.8)
      ) {
        return `${person.canonicalLast}${suffix}`;
      }
    }
    return word;
  });

  return out;
}

export function escapeHtmlText(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Wraps invariant Latin technical tokens and explicitly verified proper names
 * (e.g. `Next.js 15`, `GPT-4o`, `Cybertria`, `C++`, `USB-C`) in
 * `<span translate="no">` for HTML-mode NMT providers.
 */
export function wrapInvariantTechTermsHtml(
  plainText: string,
  extraExactTerms?: ReadonlySet<string>,
): string {
  if (!plainText) return "";

  const techPattern =
    /(?:C\+\+|C#|F#|\bv?\d+\.\d+(?:\.\d+)*[A-Za-z0-9-]*\b|\b[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9+#-]+)+(?:\s+\d+(?:\.\d+)*)?\b|\b(?:[A-Z]{2,}[0-9][A-Za-z0-9.-]*|[A-Za-z]+[a-z][A-Z][A-Za-z0-9+#.-]*|[A-Z]{2,}[a-z][A-Za-z0-9+#.-]*|[A-Z][A-Za-z0-9]*-[A-Z0-9][A-Za-z0-9.-]*)\b)/g;

  let result = "";
  let lastIndex = 0;

  for (const match of plainText.matchAll(techPattern)) {
    const idx = match.index ?? 0;
    const token = match[0];
    result += escapeHtmlText(plainText.slice(lastIndex, idx));
    result += `<span translate="no">${escapeHtmlText(token)}</span>`;
    lastIndex = idx + token.length;
  }

  result += escapeHtmlText(plainText.slice(lastIndex));

  // 3) Invariant Legal, Financial, Standards, Units & Hardware Identifiers
  const domainTechnicalMatches = plainText.matchAll(
    /\b(?:DDR[345]X?|LPDDR[45]X?|GDDR[67]X?|DIMM|SODIMM|PMIC|ECC|tRFC|tRCD|tRP|tRAS|UCLK|MEMCLK|FCLK|XMP|EXPO|NVMe|PCIe|VRAM|SRAM|DRAM|FPBS|VWAP|CCTV|DOM|HTML5?|CSS3?|HTTP\/[23]|gRPC|OAuth2?|JWT|AES-\d+|SHA-\d+|GDPR|HIPAA|PCI-DSS|NDA|SLA|IPO|SEC|KYC|AML|LLC|GmbH|CL\d{2}(?:-\d{2}){1,3})\b/g,
  );
  let out = result;
  for (const m of domainTechnicalMatches) {
    const term = m[0];
    const escapedTerm = escapeHtmlText(term);
    const safeRe = new RegExp(
      `(?<!translate="no">)\\b${escapeRegExp(escapedTerm)}\\b(?![^<]*<\\/span>)`,
      "g",
    );
    out = out.replace(safeRe, `<span translate="no">${escapedTerm}</span>`);
  }
  result = out;

  if (extraExactTerms && extraExactTerms.size > 0) {
    for (const term of extraExactTerms) {
      if (
        term.length < 3 ||
        !/^[A-Za-z0-9.+#_/-]+(?:\s+[A-Za-z0-9.+#_/-]+){0,3}$/.test(term)
      ) {
        continue;
      }
      const escapedTerm = escapeHtmlText(term);
      if (!result.includes(escapedTerm)) continue;
      const safeRe = new RegExp(
        `(?<!translate="no">)\\b${escapeRegExp(escapedTerm)}\\b(?![^<]*<\\/span>)`,
        "g",
      );
      result = result.replace(
        safeRe,
        `<span translate="no">${escapedTerm}</span>`,
      );
    }
  }

  return result;
}
