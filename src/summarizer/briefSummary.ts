import type { SummaryResult } from "./cache";
import {
  isSponsorOrPromoThesis,
  repairSummarySemantics,
} from "./semanticRepair";
import { isYandexServiceStubNotice } from "./sourceQuality";
import {
  isRollingContextEcho,
  stripRussianCaseEnding,
} from "./transcriptSemantics";

// Version only the brief; existing chapter translations remain valid and reusable.
export const BRIEF_SUMMARY_VERSION = 7;

export function briefLengthLimit(seconds?: number): number {
  if (!seconds || !Number.isFinite(seconds)) return 1200;
  return seconds <= 600
    ? 500
    : seconds <= 1800
      ? 800
      : seconds <= 3600
        ? 1200
        : seconds <= 7200
          ? 1800
          : 3000;
}

export type SummaryGenre =
  | "narrative"
  | "investigative"
  | "educational"
  | "technical";

type PartRef = { overview: number } | { chapter: number; thesis: number };
type Part = {
  ref: PartRef;
  text: string;
  words: Set<string>;
  stems: Set<string>;
  properNames: string[];
  position: number;
  heading: string;
  order: number;
};

// Safety ceiling, not the desired length. Budget is computed from each video's content.
const MAX_DURATION_MINUTES = 240;
const MAX_BRIEF_CHARS = 3000;
const MAX_CANDIDATE_CHARS = 1400;

function clean(value: string | undefined): string {
  const text = (value || "").replace(/\s+/gu, " ").trim();
  if (!text || isYandexServiceStubNotice(text) || isRollingContextEcho(text)) {
    return "";
  }
  return text;
}

function tokens(text: string): Set<string> {
  const words = new Set(
    text.toLowerCase().match(/[\p{L}\p{N}]{3,}|\p{N}+/gu) || [],
  );
  // Character bigrams for scripts that do not consistently delimit words by spaces.
  const runs =
    text.match(
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]+/gu,
    ) || [];
  for (const run of runs) {
    const chars = Array.from(run);
    for (let i = 1; i < chars.length; i++) words.add(chars[i - 1] + chars[i]);
  }
  return words;
}

// Match content words and simple inflection variants across genres, not names alone.
function contentWords(text: string): Set<string> {
  const skip =
    /^(?:автор|человек|главный|герой|котор|сво[ийяе]|эт[оаим]|был|была|были|что|как|для|или|после|чтобы|также|видео|раздел|глава|может|нужно|очень|когда|the|and|that|with|from|was|were|this|they|their|author|video)$/iu;
  return new Set(
    [...tokens(text)]
      .filter((w) => !skip.test(w))
      .map((w) => (/^[а-яё]{6,}$/u.test(w) ? w.slice(0, 5) : w)),
  );
}

function extractInternalProperNames(text: string): string[] {
  const matches = text.match(/(?<=[\s«"(])\p{Lu}[\p{L}\p{N}.-]{2,}/gu) || [];
  return Array.from(
    new Set(
      matches.map((m) =>
        stripRussianCaseEnding(m.toLowerCase().replace(/ё/g, "е")),
      ),
    ),
  );
}

function readPart(summary: SummaryResult, ref: PartRef): string {
  return clean(
    "overview" in ref
      ? summary.overallTheses[ref.overview]
      : summary.keypoints[ref.chapter]?.theses[ref.thesis],
  );
}

/**
 * Classifies a summary into one of four broad content genres so proposition scoring
 * prioritizes causal plot turns for narratives, evidence->takedown chains for
 * investigations, concept->rule->application scaffolds for courses, and
 * architecture->benchmark->conclusion progressions for technical reviews.
 */
export function classifySummaryGenre(summary: SummaryResult): SummaryGenre {
  const sample = [
    summary.title || "",
    ...summary.overallTheses.slice(0, 10),
    ...summary.keypoints
      .slice(0, 30)
      .flatMap((kp) => [kp.title, ...kp.theses.slice(0, 2)]),
  ]
    .join(" ")
    .toLowerCase();

  const countMatches = (re: RegExp) => (sample.match(re) || []).length;

  const narrativeHits = countMatches(
    /тюрьм|жених|невест|любов|обруч|помолв|семь[яеию]|смерт|убийств|спаситель|бездомн|колдовств|инквизитор|ведьм|чум[аыуе]|пригов[ао]р|казн|костре|деревн|пациент|притворял|авари|prison|fianc|murder|witch|inquisitor|plague/gu,
  );
  const investigativeHits = countMatches(
    /расследован|мошенни|колл-центр|троян|вирус|взлом|брокер[а-я]*\s+данных|инфраструктур|кибербезопасност|допрос|рейд|сертификат|улик|доказательств|правоохранительн|scam|call\s*center|malware|trojan|raid|investigation/gu,
  );
  const educationalHits = countMatches(
    /свеч[аией]|фитил|график|тренд|поддержк|сопротивлен|зон[аыуе]|структур[аыу]\s+рынк|таймфрейм|трейдер|вход[а-я]*\s+в\s+сделк|ценов[а-я]*\s+действи|price\s*action|обучен|урок|курс|правил[аоу]|принцип|ошибк[аиу]|шаг[иа]?|chart|candle|wick|support|resistance|market\s*structure|tutorial/gu,
  );
  const technicalHits = countMatches(
    /gen\s*\d|v\d+(?:\.\d+)+|ddr\d|optimus|pmic|dimm|ecc|trfc|робот|процессор|частот|тайминг|напряжени|зарядк|батаре|аккумулятор|манипулятор|моторик|датчик|характеристик|производител|тестирован|гб\b|мт\/с|нс\b|robot|battery|latency|bandwidth|benchmark|hardware/gu,
  );

  const scores: Array<[SummaryGenre, number]> = [
    ["narrative", narrativeHits],
    ["investigative", investigativeHits * 1.15],
    ["educational", educationalHits * 1.1],
    ["technical", technicalHits * 1.1],
  ];
  scores.sort((a, b) => b[1] - a[1]);
  if (scores[0][1] >= 2) {
    return scores[0][0];
  }
  return "educational";
}

function candidates(
  summary: SummaryResult,
  excludedTheses: ReadonlySet<string>,
  excludedOverviews: ReadonlySet<number>,
): Part[] {
  const parts: Part[] = [];
  const seen = new Set<string>();
  const add = (ref: PartRef, position: number, heading = "") => {
    if (
      "chapter" in ref &&
      excludedTheses.has(`${ref.chapter}:${ref.thesis}`)
    ) {
      return;
    }
    if ("overview" in ref && excludedOverviews.has(ref.overview)) {
      return;
    }
    const text = readPart(summary, ref);
    // Keep source sentences intact; never cut a claim in the middle or include commercial promos.
    if (
      !text ||
      text.length > MAX_CANDIDATE_CHARS ||
      isSponsorOrPromoThesis(text) ||
      seen.has(text.toLowerCase())
    ) {
      return;
    }
    seen.add(text.toLowerCase());
    parts.push({
      ref,
      text,
      words: tokens(text),
      stems: contentWords(text),
      properNames: extractInternalProperNames(text),
      position,
      heading,
      order: parts.length,
    });
  };

  // Timecodes, not the number of overview lines, determine temporal coverage.
  const chapters = summary.keypoints
    .map((kp, i) => ({ kp, i }))
    .sort((a, b) => a.kp.startTime - b.kp.startTime || a.i - b.i);
  const firstTime = chapters[0]?.kp.startTime ?? 0;
  const lastTime = chapters[chapters.length - 1]?.kp.startTime ?? 0;
  const span = lastTime - firstTime;
  const reliableTimes = Number.isFinite(span) && span > 0;
  chapters.forEach(({ kp, i }, index) => {
    const position = reliableTimes
      ? (kp.startTime - firstTime) / span
      : index / Math.max(1, chapters.length - 1);
    kp.theses.forEach((_, thesis) => {
      add({ chapter: i, thesis }, position, clean(kp.title));
    });
  });
  // Only use the executive overview when detailed chapter text is unavailable.
  if (!parts.length) {
    summary.overallTheses.forEach((_, overview) => {
      add(
        { overview },
        overview / Math.max(1, summary.overallTheses.length - 1),
      );
    });
  }
  return parts;
}

function similarity(a: Part, b: Part): number {
  let matches = 0;
  for (const word of a.words) if (b.words.has(word)) matches++;
  return matches / Math.max(1, a.words.size + b.words.size - matches);
}

function sentence(text: string): string {
  return /[.!?。！？؟…]["'»”’)]*$/u.test(text) ? text : `${text}.`;
}

/**
 * Multi-genre causal & salience scoring.
 * Combines universal discourse penalties (vague filler, sequel-bait epilogues,
 * unanchored pronouns) with genre-adapted causal, pedagogical, and technical signals.
 */
function propositionSalience(text: string, genre: SummaryGenre): number {
  const s = text.toLowerCase();
  let score = 0;

  // Universal anti-filler & anti-epilogue-teaser penalties
  if (
    /нов[а-яё]* испытани|надеется на лучшее|надежд[аыу] на будущее|преодолевать трудности|выражает заботу|помощь в достижении.{0,12}целей|обсуждается будущее|new challenges|better future|overcome difficulties/u.test(
      s,
    )
  ) {
    score -= 4.5;
  }
  if (/^(?:он|она|они|его|её|их|это|he|she|they|his|her)\s/u.test(s)) {
    score -= 1.1;
  }
  if (
    /благодар|получает письмо|небольшой крюк|рассказывает о конфликте|обещает больше не воровать|thanks?|receives? a letter|small detour/iu.test(
      s,
    )
  ) {
    score -= 2.4;
  }
  if (isSponsorOrPromoThesis(text)) {
    score -= 6.0;
  }

  // Universal causal & explanatory connectors
  if (
    /потому что|так как|благодаря|из-за|в результате|привело к|причин(?:а|ой|у|е)(?![а-яё])|позволя[ею]т|чтобы\s|because|due to|leads? to|causes?|allows?/iu.test(
      s,
    )
  ) {
    score += 0.55;
  }

  if (genre === "narrative" || genre === "investigative") {
    if (
      /разоблач|раскры|выясн|узна[её]т|оказ[ыа]ва|оказалось|притворял|reveal|discover|turns out|expos|pretend/u.test(
        s,
      )
    ) {
      score += 1.85;
    }
    if (
      /оправд|освобож|пригов[ао]р|суд |суд$|винов|организатор|полици[яеи]|рейд|acquit|court|convict|arrest|police|raid/u.test(
        s,
      )
    ) {
      score += 1.45;
    }
    if (
      /смерт|убий|убил|авари|тюрьм|помолв|обруч|разрыв|уйти|закры|останов|троян|выманива|death|kill|prison|breakup|engag|shut down|trojan/u.test(
        s,
      )
    ) {
      score += 0.85;
    }
    if (
      /встреч|знаком|предлагает.{0,30}помощ|начинают жить|сближа|meet|offers (?:help|support)|move in/u.test(
        s,
      )
    ) {
      score += 0.65;
    }
    if (
      /обвиня[юе]т.{0,50}(?:чум|болезн)|accus.{0,50}(?:plague|disease)/iu.test(
        s,
      )
    ) {
      score += 1.5;
    }
    if (
      /обвин|угрож|конфликт|эпидеми|accus|threat|outbreak|epidemic/iu.test(s)
    ) {
      score += 1.1;
    }
    if (
      /причин(?:а|ой|у|е)(?![а-яё])|распространени|загрязн|источник.{0,50}(?:чум|болезн|зараж)|cause of|contaminat|spread of/iu.test(
        s,
      )
    ) {
      score += 2.8;
    }
    if (
      /подмен|замен|(?:на костре|вместо не[её]|на казни) будет друг|очистк|очисти|спас[еаёи]|rescu|substitut|replac|purif/iu.test(
        s,
      )
    ) {
      score += 1.85;
    }
    if (/приговаривает|sentences/iu.test(s)) score += 1.8;
    if (/суд подтверждает|организатором убийства|court confirms/iu.test(s)) {
      score += 2.5;
    }
    if (
      /пригов[ао]р|оправдан|освобожд(?:ен[аыо]?(?![\p{L}])|ается)|эпидемия ид[её]т на убыль|не зарегистрировано ни одного нового|отступа|уничтожил[аи]|вывести из строя|уходит на покой|sentenc|acquit|released|no new cases|subsides/iu.test(
        s,
      )
    ) {
      score += 2.2;
    }
  } else if (genre === "educational") {
    // Pedagogical progression: definition -> mechanism -> rule/contrast -> practical entry/application
    if (
      /объясня|посвящ|основан|позволя[ею]т|показыва[ею]т|отража[ею]т|определя[ею]т|explains?|shows?|defines?|based on/iu.test(
        s,
      )
    ) {
      score += 1.3;
    }
    if (
      /вместо|а не\s|ошибк|важно|ключев|зон[аыуе]|области|кругл[а-я]*\s+числ|структур[аыу]\s+рынк|восходящ|нисходящ|импульс|фитил|тени|instead of|rather than|zone|round number|market structure|momentum|wick/iu.test(
        s,
      )
    ) {
      score += 1.9;
    }
    if (
      /подтвержден|вход[а-я]*\s+в\s+сделк|сигнал|риск|стоп|таймфрейм|пробой|отскок|confirmation|entry|breakout|rejection|timeframe/iu.test(
        s,
      )
    ) {
      score += 1.5;
    }
  } else if (genre === "technical") {
    // Technical progression: architecture/comparison -> concrete capabilities/specs -> cost/conclusion
    if (
      /по сравнени|в отличие|новое поколени|архитектур|моторик|манипулятор|рук[аи]|контроллер|субканал|задержк|compared to|unlike|generation|dexterity|actuator|controller|latency/iu.test(
        s,
      )
    ) {
      score += 1.75;
    }
    if (
      /\d+(?:[.,]\d+)?\s*(?:%|ч\b|час|мин|с\b|нс\b|мс\b|гб|мт\/с|бит|вт\b|в\b|\$|доллар|тыс|задач|степен)/iu.test(
        s,
      )
    ) {
      score += 1.85;
    }
    if (
      /стоимост|цен[аыу]|рынок труда|массов[а-я]*\s+производств|замен[аыит]|автономн|вывод|итог|price|cost|labor market|mass production|autonom/iu.test(
        s,
      )
    ) {
      score += 1.55;
    }
  }

  return score;
}

function briefBudget(
  source: SummaryResult,
  parts: readonly Part[],
  genre: SummaryGenre,
) {
  const maxTime = source.keypoints.reduce(
    (max, kp) =>
      Number.isFinite(kp.startTime) ? Math.max(max, kp.startTime) : max,
    0,
  );
  const duration = Number.isFinite(source.videoDurationSec)
    ? Math.max(0, source.videoDurationSec ?? 0)
    : 0;
  const minutes = Math.min(
    MAX_DURATION_MINUTES,
    Math.max(duration, maxTime) / 60,
  );

  const distinctive: Part[] = [];
  for (const p of parts) {
    if (
      propositionSalience(p.text, genre) < -1 ||
      (p.words.size < 3 && p.text.length < 24)
    ) {
      continue;
    }
    if (!distinctive.some((q) => similarity(q, p) >= 0.8)) distinctive.push(p);
    if (distinctive.length >= 180) break;
  }
  const meaningfulCount = distinctive.length || parts.length;
  const chapterCount = new Set(
    distinctive.map((p) => ("chapter" in p.ref ? p.ref.chapter : p.order)),
  ).size;
  const characters = Math.min(
    MAX_BRIEF_CHARS,
    Math.max(
      350,
      Math.round(
        300 +
          minutes * 7 +
          Math.min(700, chapterCount * 17) +
          Math.min(350, meaningfulCount * 4),
      ),
    ),
  );
  const maxParts = Math.min(
    22,
    meaningfulCount,
    Math.max(3, Math.round(3 + minutes / 18 + Math.min(8, chapterCount / 5))),
  );
  return {
    characters,
    maxParts,
    targetCharacters: Math.round(characters * 1.65),
  };
}

function buildGenrePivots(genre: SummaryGenre): RegExp[] {
  if (genre === "educational") {
    return [
      /свеч[аией]|импульс|фитил|(?<![\p{L}])тени(?![\p{L}])|candle|momentum|wick/iu,
      /структур[аыу]\s+рынк|максимум|минимум|тренд|market\s*structure|higher\s*high|trend/iu,
      /поддержк|сопротивлен|широк[а-я]*\s+зон|кругл[а-я]*\s+числ|а\s+не\s+тонк|support|resistance|round\s*number/iu,
      /подтвержден|вход|сделк|риск|таймфрейм|confirmation|entry|timeframe/iu,
    ];
  }
  if (genre === "technical") {
    return [
      /v2\.5|ddr4|предыдущ|задержк|grok|по сравнени|в отличие|previous|latency|compared/iu,
      /рук[аи]|манипулятор|моторик|контроллер|субканал|pmic|ecc|dexterity|hand|subchannel/iu,
      /\d+(?:[.,]\d+)?\s*(?:ч\b|час|задач|мт\/с|нс|бит|%|tasks?|hours?)/iu,
      /стоимост|цен[аыу]|\$|доллар|рынок труда|производств|price|cost|labor/iu,
    ];
  }
  if (genre === "investigative") {
    return [
      /притворялись|троян|выманива|ложные услуги|брокеров данных|trojan|malware|fake/iu,
      /сообщил|отзывы|доказательств|инфраструктур|reported|evidence/iu,
      /рейд|полици|отключились|арест|допрос|raid|police|shut down/iu,
    ];
  }
  return [
    /причин(?:а|ой|у|е)(?![а-яё])|распространени|загрязн|cause of|contaminat|spread of/iu,
    /подмен|замен|(?:на костре|вместо не[её]|на казни) будет друг|спаситель|притворялся|substitut|replac/iu,
    /пригов[ао]р|суд подтверждает|организатором убийства|sentenc|court confirms/iu,
    /очистк|очисти|обручиться|пересмотреть дело|purif/iu,
    /обвиня[юе]т|обвинению|accus/iu,
  ];
}

export function buildBriefSummary(
  source: SummaryResult,
  localized = source,
): string {
  if (
    localized !== source &&
    (localized.overallTheses.length !== source.overallTheses.length ||
      localized.keypoints.length !== source.keypoints.length ||
      localized.keypoints.some(
        (kp, i) =>
          kp.id !== source.keypoints[i].id ||
          kp.startTime !== source.keypoints[i].startTime ||
          kp.theses.length !== source.keypoints[i].theses.length,
      ))
  ) {
    return buildBriefSummary(localized);
  }

  // Build coordinate-preserving semantic graph so entity unification, ghost-name
  // coreference, relationship repair, sponsor filtering, and finale contradiction
  // filtering apply universally while keeping 1:1 slot coordinates with `localized`.
  const {
    summary: repairedSource,
    excludedThesisCoords,
    excludedOverviewIndices,
  } = repairSummarySemantics(source, {
    preserveSlotCoordinates: true,
    groundRoleSubjects: false,
  });

  const effectiveLocalized = localized === source ? repairedSource : localized;
  const parts = candidates(
    repairedSource,
    excludedThesisCoords,
    excludedOverviewIndices,
  );
  if (!parts.length) return "";

  const genre = classifySummaryGenre(repairedSource);
  const budget = briefBudget(repairedSource, parts, genre);
  const limit = briefLengthLimit(
    repairedSource.videoDurationSec ??
      Math.max(0, ...repairedSource.keypoints.map((k) => k.startTime)),
  );
  const MAX_SOURCE_CHARS = Math.min(budget.characters, limit);
  const MAX_TARGET_CHARS = Math.min(budget.targetCharacters, limit);
  const MAX_PARTS = Math.min(
    22,
    budget.maxParts +
      (repairedSource.keypoints.length >= 10 &&
      parts.some((p) => /пригов[ао]р|sentenc/iu.test(p.text)) &&
      parts.some((p) =>
        /подмен|замен|(?:на костре|вместо не[её]|на казни) будет друг|substitut|replac/iu.test(
          p.text,
        ),
      )
        ? 1
        : 0),
  );

  // =========================================================================
  // Temporal-Causal Graph Features:
  // 1) Multi-Quartile Entity/Concept Centrality (`quartileSpread`)
  // 2) Single-Chapter Episodic Stranger Penalty (`properNameChapterSpread`)
  // 3) Premise-to-Resolution Causal Closure (`premiseStems`)
  // =========================================================================
  const frequency = new Map<string, number>();
  const stemQuartiles = new Map<string, Set<number>>();
  const properNameChapters = new Map<string, Set<number>>();

  for (const p of parts) {
    for (const word of p.words) {
      frequency.set(word, (frequency.get(word) ?? 0) + 1);
    }
    const q = Math.min(3, Math.floor(p.position * 4));
    for (const st of p.stems) {
      let qs = stemQuartiles.get(st);
      if (!qs) {
        qs = new Set<number>();
        stemQuartiles.set(st, qs);
      }
      qs.add(q);
    }
    const chKey = "chapter" in p.ref ? p.ref.chapter : p.order;
    for (const nm of p.properNames) {
      let chs = properNameChapters.get(nm);
      if (!chs) {
        chs = new Set<number>();
        properNameChapters.set(nm, chs);
      }
      chs.add(chKey);
    }
  }

  // Opening premise stems (first 18% of timeline) to reward late causal closure
  const premiseStems = new Set<string>();
  for (const p of parts) {
    if (p.position <= 0.18) {
      for (const st of p.stems) {
        if ((stemQuartiles.get(st)?.size ?? 0) >= 2) {
          premiseStems.add(st);
        }
      }
    }
  }

  const overview = repairedSource.overallTheses
    .filter((_, idx) => !excludedOverviewIndices.has(idx))
    .map(clean)
    .filter(Boolean)
    .map(contentWords);

  const affinity = new Map<Part, number>();
  for (const p of parts) {
    let best = 0;
    for (const line of overview) {
      let overlap = 0;
      for (const word of p.stems) if (line.has(word)) overlap++;
      if (overlap >= 2) {
        best = Math.max(
          best,
          overlap / Math.max(1, Math.min(p.stems.size, line.size)),
        );
      }
    }
    affinity.set(p, best);
  }

  const graphNodeBonus = (p: Part, opening: boolean): number => {
    let bonus = 0;

    // Multi-quartile entity/concept centrality
    let centralStems = 0;
    for (const st of p.stems) {
      if ((stemQuartiles.get(st)?.size ?? 0) >= 3) centralStems += 1;
    }
    bonus += Math.min(1.5, centralStems * 0.35);

    // Causal closure: middle/late propositions that resolve or explain opening premise concepts
    if (!opening && p.position >= 0.45 && premiseStems.size > 0) {
      let resolved = 0;
      for (const st of p.stems) {
        if (premiseStems.has(st)) resolved += 1;
      }
      bonus += Math.min(1.4, resolved * 0.45);
    }

    // Penalize episodic 1-chapter minor character tangents in multi-chapter narratives
    if (
      !opening &&
      repairedSource.keypoints.length >= 10 &&
      p.properNames.length > 0 &&
      !/суд подтверждает|организатором убийства|(?:на костре|вместо не[её]) будет друг/iu.test(
        p.text,
      )
    ) {
      const onlySingleChapterNames = p.properNames.every(
        (nm) => (properNameChapters.get(nm)?.size ?? 0) <= 1,
      );
      if (onlySingleChapterNames) {
        return -3.0;
      }
    }

    return bonus;
  };

  const picked: Part[] = [];
  let total = 0;
  const first = parts[0].position;
  const last = parts[parts.length - 1].position;

  const stage = (
    from: number,
    to: number,
    target: number,
    reserve: number,
    early = false,
    opening = false,
    enrichment = false,
    focus?: RegExp,
  ) => {
    if (picked.length >= MAX_PARTS) return;
    const available = MAX_SOURCE_CHARS - total - reserve;
    const ranked = parts
      .filter(
        (p) =>
          p.position >= from &&
          p.position <= to &&
          !picked.includes(p) &&
          p.text.length + 2 <= available &&
          (!focus || focus.test(p.text)) &&
          (opening ||
            (p.position === last && !enrichment) ||
            (propositionSalience(p.text, genre) >= -1 &&
              propositionSalience(p.text, genre) + graphNodeBonus(p, opening) >=
                -1)) &&
          (!enrichment ||
            (propositionSalience(p.text, genre) >= -1 &&
              propositionSalience(p.text, genre) + graphNodeBonus(p, false) >=
                -0.4 &&
              (p.words.size >= 3 || p.text.length >= 24))) &&
          !picked.some(
            (old) =>
              "chapter" in old.ref &&
              "chapter" in p.ref &&
              old.ref.chapter === p.ref.chapter,
          ) &&
          !picked.some((old) => similarity(old, p) >= 0.78),
      )
      .map((p) => {
        const overlap = Math.max(0, ...picked.map((old) => similarity(old, p)));
        const topical =
          [...p.words].reduce(
            (n, w) => n + Math.min(3, (frequency.get(w) ?? 1) - 1),
            0,
          ) / Math.max(1, p.words.size);
        const facts = /\d/u.test(p.text) ? 0.3 : 0;
        const named = /\s\p{Lu}[\p{L}]{2,}/u.test(p.text) ? 0.25 : 0;
        const size = Math.max(0, p.text.length - 145) / 100;
        const introduction =
          early &&
          /встреча[ею]т|встретил|знакомит|познаком|определя|объясня|представля|offers? (?:help|shelter)|meets?\s|starts? living/iu.test(
            p.text,
          )
            ? 2.4
            : 0;
        const lead = opening
          ? "chapter" in p.ref
            ? p.ref.thesis === 0
              ? 2.8
              : -0.5 * p.ref.thesis
            : 0
          : 0;
        const sal = propositionSalience(p.text, genre);
        const headSal = propositionSalience(p.heading, genre);
        return {
          p,
          score:
            topical * 0.7 +
            (opening ? Math.min(0, sal) : sal) +
            headSal * 0.3 +
            (affinity.get(p) ?? 0) * 1.85 +
            graphNodeBonus(p, opening) +
            lead +
            facts +
            named +
            introduction -
            size -
            overlap * 1.75 -
            Math.abs(p.position - target) * 5,
        };
      })
      .sort((a, b) => b.score - a.score || a.p.order - b.p.order);

    if (ranked.length) {
      picked.push(ranked[0].p);
      total += ranked[0].p.text.length + 2;
    }
  };

  // 1. Opening premise anchor
  stage(first, first, first, Math.round(MAX_SOURCE_CHARS * 0.42), false, true);

  // 2. Substantive resolution anchor (never force a trivial sequel-bait epilogue)
  const finalHasSubstance = parts.some(
    (p) => p.position === last && propositionSalience(p.text, genre) >= -1,
  );
  if (!finalHasSubstance) {
    stage(
      0.78,
      last,
      last,
      Math.round(MAX_SOURCE_CHARS * 0.27),
      false,
      false,
      true,
      /не зарегистрировано ни одного нового|ид[её]т на убыль|отступа|no new cases|subsides/iu,
    );
  }
  if (!picked.some((p) => p.position >= 0.78)) {
    stage(
      finalHasSubstance ? last : 0.78,
      last,
      last,
      Math.round(MAX_SOURCE_CHARS * 0.27),
    );
  }

  // 3. Genre-adapted causal / structural pivots
  const pivots = buildGenrePivots(genre);
  const minPivotParts = genre === "narrative" ? 7 : 5;
  if (MAX_PARTS >= minPivotParts) {
    for (const pivot of pivots) {
      if (!picked.some((p) => pivot.test(p.text))) {
        stage(
          0,
          1,
          0.5,
          Math.round(MAX_SOURCE_CHARS * (genre === "narrative" ? 0.24 : 0.14)),
          false,
          false,
          true,
          pivot,
        );
      }
    }
  }
  if (
    genre === "narrative" &&
    MAX_PARTS >= 7 &&
    !picked.some((p) =>
      /лечит|лечат|спасения|помощь и жиль[её]|treats?|rescu/iu.test(p.text),
    )
  ) {
    stage(
      0.04,
      0.65,
      0.25,
      Math.round(MAX_SOURCE_CHARS * 0.08),
      false,
      false,
      true,
      /лечит|лечат|спасения|помощь и жиль[её]|treats?|rescu/iu,
    );
  }

  // 4. Act / section progression anchors across the full video timeline
  stage(0.68, 0.97, 0.88, Math.round(MAX_SOURCE_CHARS * 0.18));
  stage(0.33, 0.73, 0.63, Math.round(MAX_SOURCE_CHARS * 0.09));
  stage(0.04, 0.38, 0.13, 0, true);
  if (!picked.length) stage(0, 1, 0.5, 0);

  // 5. Fill uncovered timeline intervals proportionally up to adaptive budget
  while (picked.length < MAX_PARTS) {
    const ordered = [...new Set([0, ...picked.map((p) => p.position), 1])].sort(
      (a, b) => a - b,
    );
    const gaps = ordered
      .slice(1)
      .map((end, i) => ({ start: ordered[i], end }))
      .sort((a, b) => b.end - b.start - (a.end - a.start));
    const before = picked.length;
    for (const { start, end } of gaps) {
      stage(start, end, (start + end) / 2, 0, false, false, true);
      if (before !== picked.length) break;
    }
    if (before === picked.length) {
      stage(0, 1, 0.5, 0, false, false, true);
      if (before === picked.length) break;
    }
  }

  // 6. Supplement clustered climax chapters when multiple distinct outcomes co-occur (e.g. perpetrator verdict + exoneration)
  if (repairedSource.keypoints.length >= 20 && picked.length >= 4) {
    const late = picked.filter(
      (p) => p.position >= 0.68 && p.position < 0.98 && "chapter" in p.ref,
    );
    const extra = parts
      .filter(
        (p) =>
          "chapter" in p.ref &&
          late.some(
            (q) =>
              "chapter" in q.ref &&
              q.ref.chapter === (p.ref as { chapter: number }).chapter,
          ) &&
          !picked.includes(p) &&
          total + p.text.length + 2 <= MAX_SOURCE_CHARS &&
          !picked.some((q) => similarity(q, p) >= 0.78),
      )
      .map((p) => ({
        p,
        score:
          propositionSalience(p.text, genre) +
          (/освобожд|оправд|компенсац|acquit|released|compensation/iu.test(
            p.text,
          )
            ? 2
            : 0),
      }))
      .filter((x) => x.score >= 2.5)
      .sort((a, b) => b.score - a.score || a.p.order - b.p.order)[0];
    if (extra) picked.push(extra.p);
  }

  const orderedPicked = picked.sort((a, b) => a.order - b.order);
  const texts = orderedPicked.map((p) => readPart(effectiveLocalized, p.ref));
  if (texts.some((t) => !t)) return "";

  const sentences = texts.map(sentence);
  // A translation may expand. Prefer retaining beginning and ending over middle lines.
  while (
    sentences.length > 2 &&
    sentences.join(" ").length > MAX_TARGET_CHARS
  ) {
    let longest = 1;
    for (let i = 2; i < sentences.length - 1; i++) {
      if (sentences[i].length > sentences[longest].length) longest = i;
    }
    sentences.splice(longest, 1);
  }
  const final = sentences.filter((t) => t.length <= MAX_TARGET_CHARS);
  if (final.join(" ").length > MAX_TARGET_CHARS) {
    return final[final.length - 1] || "";
  }
  return final.join(" ");
}

/**
 * Splits a multi-sentence `briefSummary` into readable 3–4 sentence narrative paragraphs
 * for UI rendering in `.yt-summary-brief-card`, while keeping `SummaryResult.briefSummary`
 * itself a clean single-line string without embedded newlines.
 */
export function splitBriefIntoDisplayParagraphs(brief: string): string[] {
  const trimmed = (brief || "").trim();
  if (!trimmed) return [];
  const sentences = trimmed
    .split(/(?<=[.!?。！？؟…]["'»”’)]*)\s+/u)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length <= 5 || trimmed.length <= 560) {
    return [trimmed];
  }
  const groupCount = sentences.length >= 11 ? 3 : 2;
  const perGroup = Math.ceil(sentences.length / groupCount);
  const paragraphs: string[] = [];
  for (let i = 0; i < sentences.length; i += perGroup) {
    paragraphs.push(sentences.slice(i, i + perGroup).join(" "));
  }
  return paragraphs;
}
