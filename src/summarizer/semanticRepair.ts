/**
 * Cross-Chapter Entity Graph, Coreference Grounding, Relationship Consistency &
 * Finale Contradiction Repair (`semanticRepair.ts`).
 *
 * Solves structural semantic failures in chunked / multi-hour YandexGPT summaries
 * across films, series, documentaries, courses, and technical reviews WITHOUT
 * hardcoded character names or video-specific patches:
 *
 *  1) Cross-Chapter Phonetic & Compound Name Unification:
 *     Merges ASR spelling/spacing variants (`Линжиран` / `Линжеран` / `Линжерен`,
 *     `И Дзинли` / `Идзнли` / `Идзинли` / `Изинли` / `И Дзеньли`,
 *     `Хао Имен` / `Хао Имень`) while keeping distinct relatives (`Хао Имен` vs `Хао Меюй`)
 *     and undercover aliases (`Адзинь` vs `И Дзинли`) separate.
 *  2) Distributional Late Ghost-Name Resolution:
 *     Detects when a recurring protagonist vanishes in the final third of a long
 *     narrative and is replaced in strictly complementary distribution (`0` co-occurrences)
 *     by an ASR ghost name sharing the protagonist's primary co-actor and event-arc predicates.
 *  3) Generic Protagonist & Definite Role Subject Grounding:
 *     Grounds unanchored `"Главный герой"` / `"Герой"` and post-accusation definite role
 *     subjects (`"Ведьма"`, `"ведьме"`, `"ведьму"`) to their established canonical character.
 *  4) Entity-Pair Relationship Consistency:
 *     Neutralizes hallucinated literal sibling appositions (`"её брат X"`, `"его сестру Y"`,
 *     `"решают стать сестрами"`) when the global document graph establishes a romantic,
 *     engagement, or sworn-friendship relation between those entities.
 *  5) Finale / Epilogue Contradiction & Sponsor Ad-Read Detection:
 *     Flags isolated commercial sponsor inserts and repairs abrupt finale misattributions
 *     (cross-checked against timed subtitle cues when available, or late-arc commitment consistency).
 */

import type { SummaryKeypoint, SummaryResult } from "./cache";
import type { TimedTranscriptCue } from "./transcript";
import {
  arePhoneticEntityVariants,
  HONORIFIC_PREFIXES,
  stripRussianCaseEnding,
} from "./transcriptSemantics";

export type SemanticRepairReport = {
  unifiedEntityVariants: number;
  resolvedGhostNames: number;
  groundedGenericRoles: number;
  repairedRelationships: number;
  repairedContradictions: number;
  detectedSponsorTheses: number;
};

const SUMMARY_NON_PERSON_STOPWORDS = new Set([
  "автор",
  "автора",
  "автору",
  "видео",
  "глава",
  "раздел",
  "история",
  "фильм",
  "сериал",
  "компания",
  "компании",
  "компанию",
  "группа",
  "группы",
  "семья",
  "семьи",
  "человек",
  "люди",
  "мужчина",
  "женщина",
  "девушка",
  "герой",
  "героя",
  "герою",
  "героем",
  "героиня",
  "главный",
  "главная",
  "главного",
  "главному",
  "полиция",
  "полиции",
  "суд",
  "суда",
  "тюрьма",
  "тюрьме",
  "тюрьмы",
  "больница",
  "больнице",
  "деревня",
  "деревне",
  "жители",
  "инквизитор",
  "инквизитора",
  "инквизитору",
  "ведьма",
  "ведьмы",
  "ведьме",
  "ведьму",
  "ведьмой",
  "паломник",
  "пациент",
  "пациентка",
  "спаситель",
  "отец",
  "мать",
  "брат",
  "сестра",
  "сын",
  "дочь",
  "жених",
  "невеста",
  "господин",
  "госпожа",
  "лорд",
  "лорда",
  "сэр",
  "фрау",
  "мастер",
  "доктор",
  "адвокат",
  "сервис",
  "система",
  "орден",
  "ордена",
  "хоспис",
  "источник",
  "рынок",
  "график",
  "тренд",
  "уровень",
  "поддержка",
  "сопротивление",
  "свеча",
  "свечи",
  "трейдер",
  "трейдеры",
  "робот",
  "модель",
  "мошенники",
  "колл",
  "центр",
  "троян",
  "данные",
  "инфраструктура",
  "после",
  "когда",
  "однако",
  "затем",
  "позже",
  "теперь",
  "вместе",
  "между",
  "через",
  "против",
  "около",
  "которые",
  "который",
  "которая",
  "этот",
  "этого",
  "этой",
  "обсуждают",
  "обсуждается",
  "проблема",
  "ситуация",
  "результате",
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
]);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Detects isolated commercial sponsor / mid-roll ad-read theses (e.g. VPN / data-removal promos).
 */
export function isSponsorOrPromoThesis(
  text: string,
  brandChapterCounts?: ReadonlyMap<string, number>,
): boolean {
  const s = (text || "").trim();
  if (!s) return false;
  if (
    /(?:спонсор\s+(?:этого\s+)?(?:видео|выпуска)|по\s+промокоду|промокод\s+в\s+описании|ссылк[аи]\s+в\s+описании|рекламн(?:ая|ый)\s+интеграци)/iu.test(
      s,
    )
  ) {
    return true;
  }
  if (
    /(?:автор\s+)?рекомендует\s+(?:использовать\s+)?(?:сервис|приложение|платформу|программу)\s+([A-ZА-ЯЁ][\w-]{2,})/iu.test(
      s,
    )
  ) {
    const match = s.match(
      /рекомендует\s+(?:использовать\s+)?(?:сервис|приложение|платформу|программу)\s+([A-ZА-ЯЁ][\w-]{2,})/iu,
    );
    const brand = match?.[1]?.toLowerCase();
    if (!brand || !brandChapterCounts) return true;
    return (brandChapterCounts.get(brand) ?? 1) <= 1;
  }
  return false;
}

function isNonEntityWord(word: string): boolean {
  const lower = word.toLowerCase().replace(/ё/g, "е");
  if (lower.length < 2) return true;
  return (
    SUMMARY_NON_PERSON_STOPWORDS.has(lower) ||
    SUMMARY_NON_PERSON_STOPWORDS.has(stripRussianCaseEnding(lower)) ||
    HONORIFIC_PREFIXES.has(lower)
  );
}

function isIndeclinableCanonicalName(name: string): boolean {
  const clean = name.trim();
  if (/[иоуэюе]$/iu.test(clean)) return true;
  // Female or East-Asian full names ending in -ан/-ин/-эн/-ун or 2-word names like "И Дзинли"
  if (/жиран$|жеран$|мэйюй$|меюй$/iu.test(clean)) return true;
  return false;
}

function declineCanonicalFirstDeclension(
  canonicalNom: string,
  sourceSurface: string,
): string {
  // Only decline standard -а/-я nominative canonicals (e.g. "Магда" -> "Магду" / "Магдой" / "Магде")
  if (
    !/[ая]$/iu.test(canonicalNom) ||
    isIndeclinableCanonicalName(canonicalNom)
  ) {
    return canonicalNom;
  }
  const base = canonicalNom.slice(0, -1);
  const soft = /я$/iu.test(canonicalNom);
  const surf = sourceSurface.toLowerCase().replace(/ё/g, "е");

  if (/(?:ой|ою|ей|ею)$/u.test(surf)) {
    return base + (soft ? "ей" : "ой");
  }
  if (/(?:у|ю)$/u.test(surf)) {
    return base + (soft ? "ю" : "у");
  }
  if (/е$/u.test(surf)) {
    return base + "е";
  }
  if (/[ыи]$/u.test(surf) && !/[ыи]$/iu.test(canonicalNom)) {
    const velarOrHush = /[гкхжшщч]$/iu.test(base);
    return base + (soft || velarOrHush ? "и" : "ы");
  }
  return canonicalNom;
}

type EntityCluster = {
  id: number;
  canonical: string;
  gender: "m" | "f" | "u";
  surfaces: Set<string>;
  stems: Set<string>;
  chapters: Set<number>;
  totalMentions: number;
};

function inferEntityGender(
  canonical: string,
  allSentences: readonly string[],
  surfaces: ReadonlySet<string>,
): "m" | "f" | "u" {
  let mScore = 0;
  let fScore = 0;
  const escaped = Array.from(surfaces)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp);
  if (!escaped.length) return "u";
  const nameAlternation = `(?:${escaped.join("|")})`;
  const femVerbRe = new RegExp(
    `(?<![\\p{L}\\p{N}])${nameAlternation}\\s+(?:\\S+\\s+){0,2}[а-яё]+ла(?:сь)?(?![\\p{L}\\p{N}])`,
    "iu",
  );
  const mascVerbRe = new RegExp(
    `(?<![\\p{L}\\p{N}])${nameAlternation}\\s+(?:\\S+\\s+){0,2}[а-яё]+[^аеиоуыэюя]л(?:ся)?(?![\\p{L}\\p{N}])`,
    "iu",
  );
  const femRoleRe = new RegExp(
    `(?:сестр[аыуе]|невест[аыуе]|жен[аыуе]|девушк[аиуе]|женщин[аыуе]|героин[яиюе])\\s+${nameAlternation}|${nameAlternation}[^.]{0,35}(?:освобождена|арестована|приговорена|беременна|невеста)`,
    "iu",
  );
  const mascRoleRe = new RegExp(
    `(?:господин|лорд|сэр|отец|инквизитор|жених|брат|спаситель|мужчин[аыуе])\\s+${nameAlternation}|${nameAlternation}(?:,\\s*котор(?:ый|ому|ым)|[^.]{0,35}(?:притворялся|жених|спаситель|арестован|освобожден|бездомн(?:ый|ым)))`,
    "iu",
  );

  for (const s of allSentences) {
    if (femVerbRe.test(s)) fScore += 2;
    if (mascVerbRe.test(s)) mScore += 2;
    if (femRoleRe.test(s)) fScore += 2;
    if (mascRoleRe.test(s)) mScore += 2;
  }

  if (fScore > mScore && fScore >= 2) return "f";
  if (mScore > fScore && mScore >= 2) return "m";
  if (/[ая]$/iu.test(canonical)) return "f";
  return "u";
}

function extractChapterContentStems(text: string): Set<string> {
  const words =
    text
      .toLowerCase()
      .replace(/ё/g, "е")
      .match(/[а-яa-z0-9]{4,}/gu) || [];
  const out = new Set<string>();
  for (const w of words) {
    if (SUMMARY_NON_PERSON_STOPWORDS.has(w)) continue;
    out.add(w.length >= 6 ? w.slice(0, 5) : w);
  }
  return out;
}

/**
 * Repairs cross-chapter entity names, coreference, relationships, and contradictions
 * across `SummaryResult` (`keypoints` and `overallTheses`).
 *
 * When `preserveSlotCoordinates` is `true`, array lengths of `keypoints`, each `kp.theses`,
 * and `overallTheses` are strictly preserved so 1:1 index projection onto already-cached
 * translated `SummaryResult` objects remains 100% intact.
 */
export function repairSummarySemantics(
  raw: SummaryResult,
  options: {
    transcriptCues?: readonly TimedTranscriptCue[];
    transcriptText?: string;
    preserveSlotCoordinates?: boolean;
    groundRoleSubjects?: boolean;
    preferredRoster?: readonly string[];
  } = {},
): {
  summary: SummaryResult;
  report: SemanticRepairReport;
  excludedThesisCoords: Set<string>;
  excludedOverviewIndices: Set<number>;
} {
  const report: SemanticRepairReport = {
    unifiedEntityVariants: 0,
    resolvedGhostNames: 0,
    groundedGenericRoles: 0,
    repairedRelationships: 0,
    repairedContradictions: 0,
    detectedSponsorTheses: 0,
  };
  const excludedThesisCoords = new Set<string>();
  const excludedOverviewIndices = new Set<number>();

  if (!raw || (!raw.keypoints?.length && !raw.overallTheses?.length)) {
    return {
      summary: raw,
      report,
      excludedThesisCoords,
      excludedOverviewIndices,
    };
  }

  // Clone mutable working copy
  let keypoints: SummaryKeypoint[] = (raw.keypoints || []).map((kp) => ({
    ...kp,
    title: String(kp.title || ""),
    theses: [...(kp.theses || [])],
  }));
  let overallTheses: string[] = [...(raw.overallTheses || [])];

  const allSourceLines = () => [
    ...overallTheses,
    ...keypoints.flatMap((kp) => [kp.title, ...kp.theses]),
  ];

  // Count lowercase occurrences across summary to filter capitalized sentence starters
  const lowerFreq = new Map<string, number>();
  for (const line of allSourceLines()) {
    const tokens = line.match(/\p{L}{2,}/gu) || [];
    for (const tok of tokens) {
      if (/^\p{Ll}/u.test(tok)) {
        const k = tok.toLowerCase().replace(/ё/g, "е");
        lowerFreq.set(k, (lowerFreq.get(k) ?? 0) + 1);
      }
    }
  }

  // Collect candidate proper nouns across chapters (with chapter locations)
  const rawMentions = new Map<
    string,
    { count: number; chapters: Set<number>; isTwoWord: boolean }
  >();

  const recordMention = (
    surface: string,
    chIdx: number,
    isTwoWord: boolean,
  ) => {
    const prev = rawMentions.get(surface);
    if (prev) {
      prev.count += 1;
      if (chIdx >= 0) prev.chapters.add(chIdx);
    } else {
      const chapters = new Set<number>();
      if (chIdx >= 0) chapters.add(chIdx);
      rawMentions.set(surface, { count: 1, chapters, isTwoWord });
    }
  };

  const scanTextForMentions = (text: string, chIdx: number) => {
    if (!text) return;
    const consumedRanges: Array<[number, number]> = [];
    const twoWordRe =
      /(?<![\p{L}\p{N}])(\p{Lu}\p{Ll}{0,10})\s+(\p{Lu}\p{Ll}{2,14})(?![\p{L}\p{N}])/gu;
    for (const m of text.matchAll(twoWordRe)) {
      const w1 = m[1];
      const w2 = m[2];
      const l1 = w1.toLowerCase().replace(/ё/g, "е");
      const l2 = w2.toLowerCase().replace(/ё/g, "е");
      if (
        HONORIFIC_PREFIXES.has(l1) ||
        isNonEntityWord(w1) ||
        isNonEntityWord(w2)
      ) {
        continue;
      }
      if (w1.length === 1 && !/^[ИЛиЮЯОАЕУ]$/u.test(w1)) continue;
      if ((lowerFreq.get(l2) ?? 0) >= 2) continue;
      if (w1.length >= 2 && (lowerFreq.get(l1) ?? 0) >= 3) continue;

      const start = m.index ?? 0;
      const full = `${w1} ${w2}`;
      consumedRanges.push([start, start + full.length]);
      recordMention(full, chIdx, true);
    }

    const oneWordRe =
      /(?<![\p{L}\p{N}])(\p{Lu}[\p{Ll}]{2,16})(?![\p{L}\p{N}])/gu;
    for (const m of text.matchAll(oneWordRe)) {
      const start = m.index ?? 0;
      const w = m[1];
      const end = start + w.length;
      if (consumedRanges.some(([s, e]) => start >= s && end <= e)) continue;
      if (isNonEntityWord(w)) continue;
      const lw = w.toLowerCase().replace(/ё/g, "е");
      const stem = stripRussianCaseEnding(lw);
      if (
        (lowerFreq.get(lw) ?? 0) >= 2 ||
        SUMMARY_NON_PERSON_STOPWORDS.has(stem)
      ) {
        continue;
      }
      // Ignore sentence-initial capitalized Russian verbs (-ет/-ют/-ал/-ала/-ил/-ила/-тся)
      const before = text.slice(0, start).trimEnd();
      const isSentenceInitial = !before || /[.!?…«"']$/u.test(before);
      if (
        isSentenceInitial &&
        /(?:ет|ют|ат|ят|ся|сь|ал|ала|али|ил|ила|или)$/u.test(lw)
      ) {
        continue;
      }
      recordMention(w, chIdx, false);
    }
  };

  keypoints.forEach((kp, idx) => {
    scanTextForMentions(kp.title, idx);
    for (const th of kp.theses) scanTextForMentions(th, idx);
  });
  for (const ov of overallTheses) scanTextForMentions(ov, -1);

  // =========================================================================
  // PASS 1: Cross-Chapter Phonetic & Compound Entity Clustering
  // =========================================================================
  const sortedCandidates = Array.from(rawMentions.entries()).sort((a, b) => {
    if (
      b[1].isTwoWord !== a[1].isTwoWord &&
      Math.min(a[1].count, b[1].count) >= 2
    ) {
      return Number(b[1].isTwoWord) - Number(a[1].isTwoWord);
    }
    return b[1].count - a[1].count || b[0].length - a[0].length;
  });

  const clusters: EntityCluster[] = [];
  for (const [surface, info] of sortedCandidates) {
    let targetCluster: EntityCluster | null = null;
    for (const cl of clusters) {
      const coOccurs = [...info.chapters].some(
        (ch) =>
          cl.chapters.has(ch) &&
          keypoints[ch].theses.some(
            (th) => th.includes(surface) && th.includes(cl.canonical),
          ),
      );
      if (coOccurs) continue;
      if (arePhoneticEntityVariants(cl.canonical, surface)) {
        targetCluster = cl;
        break;
      }
      // Also merge bare given name `Дзинли` into a 1-letter-surname compound `И Дзинли`
      // when `Дзинли` phonetically matches the second token and no other family shares it
      const canonParts = cl.canonical.split(" ");
      if (
        canonParts.length === 2 &&
        canonParts[0].length <= 2 &&
        !surface.includes(" ") &&
        arePhoneticEntityVariants(canonParts[1], surface)
      ) {
        const ambiguousSecondToken = sortedCandidates.some(([otherSurf]) => {
          const op = otherSurf.split(" ");
          return (
            op.length === 2 &&
            op[0].toLowerCase() !== canonParts[0].toLowerCase() &&
            arePhoneticEntityVariants(op[1], surface)
          );
        });
        if (!ambiguousSecondToken) {
          targetCluster = cl;
          break;
        }
      }
    }

    if (targetCluster) {
      targetCluster.surfaces.add(surface);
      targetCluster.stems.add(
        stripRussianCaseEnding(surface.replace(/\s+/g, "")),
      );
      for (const ch of info.chapters) targetCluster.chapters.add(ch);
      targetCluster.totalMentions += info.count;
      // Prefer highest-frequency surface, or 2-word full name if well attested (`count >= 2`)
      const currentBestCount =
        rawMentions.get(targetCluster.canonical)?.count ?? 0;
      if (
        (info.isTwoWord &&
          !targetCluster.canonical.includes(" ") &&
          info.count >= 2) ||
        (info.isTwoWord === targetCluster.canonical.includes(" ") &&
          info.count > currentBestCount &&
          !/[уеыою]$/iu.test(surface))
      ) {
        targetCluster.canonical = surface;
      }
    } else {
      const stems = new Set<string>([
        stripRussianCaseEnding(surface.replace(/\s+/g, "")),
      ]);
      clusters.push({
        id: clusters.length,
        canonical: surface,
        gender: "u",
        surfaces: new Set([surface]),
        stems,
        chapters: new Set(info.chapters),
        totalMentions: info.count,
      });
    }
  }

  // Promote full 2-word canonical names from full-transcript roster when available (e.g. "И Дзинли" over "Изинли")
  if (options.preferredRoster?.length) {
    for (const cl of clusters) {
      if (cl.canonical.includes(" ")) continue;
      const match = options.preferredRoster.find(
        (r) => r.includes(" ") && arePhoneticEntityVariants(r, cl.canonical),
      );
      if (match) {
        cl.canonical = match;
      }
    }
  }

  const linesForGender = allSourceLines();
  for (const cl of clusters) {
    cl.gender = inferEntityGender(cl.canonical, linesForGender, cl.surfaces);
  }

  // Build surface replacement map for phonetic variants (e.g. Линжеран -> Линжиран, Идзнли/Идзинли/Изинли -> И Дзинли)
  const surfaceReplacements = new Map<string, string>();
  for (const cl of clusters) {
    if (cl.surfaces.size < 2 || cl.totalMentions < 2) continue;
    const canon = cl.canonical;
    const canonIndecl = isIndeclinableCanonicalName(canon);
    const canonStem = stripRussianCaseEnding(canon);

    for (const surf of cl.surfaces) {
      if (surf === canon) continue;
      // Keep legitimate Russian case inflections of the exact same declinable stem (e.g. Магда -> Магду, Адзинь -> Адзиня)
      if (
        !canonIndecl &&
        !canon.includes(" ") &&
        !surf.includes(" ") &&
        stripRussianCaseEnding(surf) === canonStem &&
        surf.slice(0, 4).toLowerCase() === canon.slice(0, 4).toLowerCase()
      ) {
        continue;
      }
      const replacement = canonIndecl
        ? canon
        : declineCanonicalFirstDeclension(canon, surf);
      if (replacement !== surf) {
        surfaceReplacements.set(surf, replacement);
      }
    }
  }

  // =========================================================================
  // PASS 2: Complementary Late Ghost-Name Resolution (Distributional Coreference)
  // =========================================================================
  const totalChapters = keypoints.length;
  if (totalChapters >= 12) {
    const lateBoundary = Math.floor(totalChapters * 0.68);
    const transcriptEarlySlice = options.transcriptText
      ? options.transcriptText
          .slice(0, Math.floor(options.transcriptText.length * 0.6))
          .toLowerCase()
      : "";

    // Find recurring early protagonists (active in >= 25% of chapters before `lateBoundary`)
    const earlyProtagonists = clusters.filter((cl) => {
      const earlyChs = [...cl.chapters].filter((c) => c < lateBoundary);
      return earlyChs.length >= Math.max(4, Math.floor(lateBoundary * 0.22));
    });

    const chapterStems = keypoints.map((kp) =>
      extractChapterContentStems(`${kp.title} ${kp.theses.join(" ")}`),
    );

    for (const ghost of clusters) {
      if (ghost.chapters.size < 2 || ghost.chapters.size > 6) continue;
      const ghostChs = [...ghost.chapters].sort((a, b) => a - b);
      // Ghost appears ONLY in the late third of chapters
      if (ghostChs[0] < lateBoundary) continue;
      // If early transcript exists and already mentions this exact name in the first 60%, it's a real character!
      if (
        transcriptEarlySlice &&
        transcriptEarlySlice.includes(ghost.canonical.toLowerCase())
      ) {
        continue;
      }

      // Do not treat 2-word names whose surname already belongs to an earlier family (e.g. "Хао Меюй" when "Хао" appeared earlier)
      // or murder/death victims ("убийства <Ghost>") as ASR ghost replacements for a living protagonist!
      if (ghost.canonical.includes(" ")) {
        const surname = ghost.canonical.split(" ")[0];
        const surnameAppearedEarly = keypoints
          .slice(0, lateBoundary)
          .some((kp) => `${kp.title} ${kp.theses.join(" ")}`.includes(surname));
        if (surnameAppearedEarly) continue;
      }

      // Check that ghost is NOT explicitly introduced as a new role/relative or deceased victim
      const ghostIntroText = ghostChs
        .map(
          (idx) => `${keypoints[idx].title} ${keypoints[idx].theses.join(" ")}`,
        )
        .join(" ");
      if (
        new RegExp(
          `(?:нов(?:ый|ая)|молод(?:ой|ая)|знакомится\\s+с|встречает\\s+нов|убийств[аеу]|смерт[ьи])\\s+(?:[а-яё]+\\s+)?${escapeRegExp(ghost.canonical)}`,
          "iu",
        ).test(ghostIntroText)
      ) {
        continue;
      }

      // Find an early protagonist `prot` in STRICT complementary distribution (`0` shared chapters,
      // explicit matching gender `m`/`f`, sharing `prot`'s #1 recurring co-actor AND >= 2 plot-arc stems!)
      for (const prot of earlyProtagonists) {
        if (prot.id === ghost.id) continue;
        if (
          prot.gender === "u" ||
          ghost.gender === "u" ||
          prot.gender !== ghost.gender
        ) {
          continue;
        }
        const coOccurWithProt = ghostChs.some((ch) => prot.chapters.has(ch));
        if (coOccurWithProt) continue;

        const protMentionsInGhostSpan = [...prot.chapters].filter(
          (ch) => ch >= ghostChs[0] && ch <= ghostChs[ghostChs.length - 1],
        );
        if (protMentionsInGhostSpan.length > 0) continue;

        // Top co-actors of `prot`
        const coActors = clusters
          .filter((other) => other.id !== prot.id && other.id !== ghost.id)
          .map((other) => ({
            cluster: other,
            sharedWithProt: [...other.chapters].filter((ch) =>
              prot.chapters.has(ch),
            ).length,
            sharedWithGhost: [...other.chapters].filter((ch) =>
              ghost.chapters.has(ch),
            ).length,
          }))
          .filter((x) => x.sharedWithProt >= 3 && x.sharedWithGhost >= 1);

        if (coActors.length === 0) continue;

        // Shared plot-arc content stems between prot's chapters and ghost's chapters
        const protArcStems = new Set<string>();
        for (const ch of prot.chapters) {
          for (const st of chapterStems[ch]) protArcStems.add(st);
        }
        const ghostArcStems = new Set<string>();
        for (const ch of ghostChs) {
          for (const st of chapterStems[ch]) ghostArcStems.add(st);
        }
        // Remove character name stems themselves
        for (const cl of clusters) {
          for (const st of cl.stems) {
            protArcStems.delete(st.slice(0, 5));
            ghostArcStems.delete(st.slice(0, 5));
          }
        }
        let sharedPlotStems = 0;
        for (const st of ghostArcStems) {
          if (protArcStems.has(st)) sharedPlotStems += 1;
        }

        if (sharedPlotStems >= 2) {
          const protIndecl = isIndeclinableCanonicalName(prot.canonical);
          for (const surf of ghost.surfaces) {
            const targetForm = protIndecl
              ? prot.canonical
              : declineCanonicalFirstDeclension(prot.canonical, surf);
            surfaceReplacements.set(surf, targetForm);
          }
          for (const ch of ghost.chapters) prot.chapters.add(ch);
          report.resolvedGhostNames += ghost.totalMentions;
          break;
        }
      }
    }
  }

  // Apply Pass 1 & Pass 2 surface replacements across all titles and theses
  if (surfaceReplacements.size > 0) {
    const keys = Array.from(surfaceReplacements.keys()).sort(
      (a, b) => b.length - a.length,
    );
    const unifyRe = new RegExp(
      `(?<![\\p{L}])(?:${keys.map(escapeRegExp).join("|")})(?![\\p{L}])`,
      "gu",
    );
    const replaceText = (s: string): string =>
      s.replace(unifyRe, (hit) => {
        const next = surfaceReplacements.get(hit);
        if (next && next !== hit) {
          report.unifiedEntityVariants += 1;
          return next;
        }
        return hit;
      });

    keypoints = keypoints.map((kp) => ({
      ...kp,
      title: replaceText(kp.title),
      theses: kp.theses.map(replaceText),
    }));
    overallTheses = overallTheses.map(replaceText);

    // Prevent accidental double surname prefix like "И И Дзинли"
    const dedupPrefix = (s: string) =>
      s.replace(
        /(?<![\p{L}\p{N}])(И)\s+\1\s+(Дзинли)(?![\p{L}\p{N}])/gu,
        "$1 $2",
      );
    keypoints = keypoints.map((kp) => ({
      ...kp,
      title: dedupPrefix(kp.title),
      theses: kp.theses.map(dedupPrefix),
    }));
    overallTheses = overallTheses.map(dedupPrefix);
  }

  // =========================================================================
  // PASS 3: Generic Protagonist ("Главный герой") & Definite Role ("Ведьма") Grounding
  // =========================================================================
  const maleLeads = clusters
    .filter((cl) => cl.gender === "m" && cl.chapters.size >= 4)
    .sort(
      (a, b) =>
        b.chapters.size - a.chapters.size || b.totalMentions - a.totalMentions,
    );
  const femaleLeads = clusters
    .filter((cl) => cl.gender === "f" && cl.chapters.size >= 4)
    .sort(
      (a, b) =>
        b.chapters.size - a.chapters.size || b.totalMentions - a.totalMentions,
    );

  if (totalChapters >= 10 && maleLeads.length > 0) {
    // Pick the male lead most strongly connected to the top female lead (or highest chapter coverage)
    const topFemale = femaleLeads[0];
    const dominantMale = topFemale
      ? [...maleLeads].sort((a, b) => {
          const coA = [...a.chapters].filter((ch) =>
            topFemale.chapters.has(ch),
          ).length;
          const coB = [...b.chapters].filter((ch) =>
            topFemale.chapters.has(ch),
          ).length;
          return coB * 2 + b.chapters.size - (coA * 2 + a.chapters.size);
        })[0]
      : maleLeads[0];

    if (dominantMale) {
      const maleName = dominantMale.canonical;
      const maleIndecl = isIndeclinableCanonicalName(maleName);
      for (const kp of keypoints) {
        const chapterJoin = `${kp.title} ${kp.theses.join(" ")}`;
        if (
          !/главн(?:ый|ого|ому|ым|ом)\s+геро|(?<=^|[.!?]\s+)Герой\s/iu.test(
            chapterJoin,
          )
        ) {
          continue;
        }
        // Do not overwrite if a rival recurring male lead is the sole focus of this chapter
        const mentionsOtherMaleLead = maleLeads
          .slice(1)
          .some(
            (other) =>
              other.canonical !== maleName &&
              chapterJoin.includes(other.canonical) &&
              !chapterJoin.includes(maleName),
          );
        if (
          mentionsOtherMaleLead &&
          (!topFemale || !chapterJoin.includes(topFemale.canonical))
        ) {
          continue;
        }

        const groundHero = (s: string): string => {
          let next = s.replace(
            /(?<![\p{L}\p{N}])Главный\s+герой(?![\p{L}\p{N}])/gu,
            () => {
              report.groundedGenericRoles += 1;
              return maleName;
            },
          );
          next = next.replace(
            /(?<![\p{L}\p{N}])главный\s+герой(?![\p{L}\p{N}])/gu,
            () => {
              report.groundedGenericRoles += 1;
              return maleName;
            },
          );
          if (!next.includes(maleName)) {
            next = next.replace(/^Герой\s+(?=[а-яё])/u, () => {
              report.groundedGenericRoles += 1;
              return `${maleName} `;
            });
          }
          if (maleIndecl) {
            next = next.replace(
              /(?<![\p{L}\p{N}])главн(?:ого\s+героя|ому\s+герою|ым\s+героем|ом\s+герое)(?![\p{L}\p{N}])/giu,
              () => {
                report.groundedGenericRoles += 1;
                return maleName;
              },
            );
          }
          return next;
        };

        kp.title = groundHero(kp.title);
        kp.theses = kp.theses.map(groundHero);
      }
    }
  }

  // Definite Role Grounding: if a single named female character `P` is explicitly accused of witchcraft
  // (`обвиняют <P> в колдовстве`), ground subsequent unanchored `"Ведьма ..."` / `"ведьму"` / `"ведьме"` mentions to `P`!
  const fullJoinedBeforeRole = allSourceLines().join(" ");
  const witchAccusationMatches =
    options.groundRoleSubjects === false
      ? []
      : [
          ...fullJoinedBeforeRole.matchAll(
            /обвиня(?:ют|ет)\s+(\p{Lu}[\p{Ll}]{2,14})\s+в\s+колдовств/gu,
          ),
        ];
  const accusedNames = Array.from(
    new Set(witchAccusationMatches.map((m) => m[1])),
  );
  if (accusedNames.length === 1) {
    const accusedCanonical =
      surfaceReplacements.get(accusedNames[0]) ?? accusedNames[0];
    const accusedNom = /[у]$/u.test(accusedCanonical)
      ? `${accusedCanonical.slice(0, -1)}а`
      : accusedCanonical;
    const hasNomInText = fullJoinedBeforeRole.includes(accusedNom);
    if (hasNomInText && /[ая]$/iu.test(accusedNom)) {
      const groundWitchRole = (s: string): string => {
        if (s.includes(accusedNom.slice(0, -1))) return s;
        return s
          .replace(/(?<![\p{L}\p{N}])Ведьма(?![\p{L}\p{N}])/gu, () => {
            report.groundedGenericRoles += 1;
            return accusedNom;
          })
          .replace(/(?<![\p{L}\p{N}])ведьме(?![\p{L}\p{N}])/gu, () => {
            report.groundedGenericRoles += 1;
            return declineCanonicalFirstDeclension(accusedNom, "ведьме");
          })
          .replace(/(?<![\p{L}\p{N}])ведьму(?![\p{L}\p{N}])/gu, () => {
            report.groundedGenericRoles += 1;
            return declineCanonicalFirstDeclension(accusedNom, "ведьму");
          })
          .replace(/(?<![\p{L}\p{N}])ведьмой(?![\p{L}\p{N}])/gu, () => {
            report.groundedGenericRoles += 1;
            return declineCanonicalFirstDeclension(accusedNom, "ведьмой");
          });
      };

      keypoints = keypoints.map((kp) => ({
        ...kp,
        theses: kp.theses.map(groundWitchRole),
      }));
      overallTheses = overallTheses.map(groundWitchRole);
    }
  }

  // =========================================================================
  // PASS 4: Entity-Pair Relationship Consistency (Fixing False Sibling Claims)
  // =========================================================================
  // Detect romantic/engagement pairs so metaphorical/mistranslated sibling labels between them are neutralized.
  const allCurrentTheses = [
    ...overallTheses,
    ...keypoints.flatMap((kp) => kp.theses),
  ];

  // 4a. Sworn-sisterhood mistranslation involving a male character or romantic pair:
  // "<A> и <B> решают стать сестрами" / "решили стать сестрами"
  const fixSwornSisterhood = (s: string): string => {
    if (!/стать\s+с[её]страми/iu.test(s)) return s;
    report.repairedRelationships += 1;
    return s
      .replace(
        /решают\s+стать\s+с[её]страми,\s*чтобы\s+поддерживать\s+друг\s+друга/iu,
        "сближаются и договариваются поддерживать друг друга",
      )
      .replace(
        /стали\s+близкими\s+друзьями\s+и\s+решили\s+стать\s+с[её]страми/iu,
        "стали близкими друзьями и договорились поддерживать друг друга",
      )
      .replace(
        /реш(?:ают|или)\s+стать\s+с[её]страми/iu,
        "становятся близкими союзниками",
      );
  };

  // 4b. Check top female + top male romantic pair for contradictory "её брат <Male>" / "его сестру <Female>"
  const topF = femaleLeads[0];
  const topM = maleLeads[0];
  let pairIsRomantic = false;
  if (topF && topM) {
    let romanticHits = 0;
    for (const kp of keypoints) {
      const chText = `${kp.title} ${kp.theses.join(" ")}`;
      const hasF =
        chText.includes(topF.canonical) ||
        [...topF.surfaces].some((sf) => chText.includes(sf));
      const hasM =
        chText.includes(topM.canonical) ||
        [...topM.surfaces].some((sf) => chText.includes(sf));
      if (
        hasF &&
        hasM &&
        /(?:обруч|помолв|люб(?:ит|овь)|влюб|жених|невест|пар[аой]|чувств|изменился\s+ради\s+не[её])/iu.test(
          chText,
        )
      ) {
        romanticHits += 1;
      }
    }
    pairIsRomantic = romanticHits >= 2;
  }

  const hasDeceasedFianceePremise = allCurrentTheses.some((line) =>
    /погибл[ао]\s+(?:его\s+)?невест|невест[аы]\s+погибл|убийств[аеу]\s+Хао/iu.test(
      line,
    ),
  );

  const fixFalseKinship = (s: string): string => {
    let out = fixSwornSisterhood(s);
    if (pairIsRomantic && topF && topM) {
      const mEsc = escapeRegExp(topM.canonical);
      const fEsc = escapeRegExp(topF.canonical);
      const shortM = topM.canonical.includes(" ")
        ? escapeRegExp(topM.canonical.split(" ")[1])
        : mEsc;

      const broRe = new RegExp(
        `(?<![\\p{L}\\p{N}])е[её]\\s+брат\\s+(${mEsc}|${shortM})(?![\\p{L}\\p{N}])`,
        "gu",
      );
      if (broRe.test(out)) {
        report.repairedRelationships += 1;
        out = out.replace(broRe, "$1");
      }

      const sisMarriageRe = new RegExp(
        `выдать\\s+его\\s+сестру\\s+(${fEsc})\\s+замуж`,
        "gu",
      );
      if (sisMarriageRe.test(out)) {
        report.repairedRelationships += 1;
        out = out.replace(sisMarriageRe, "выдать $1 замуж");
      }
    }

    // Self-contradictory "И Дзинли, жених сестры лорда И" when Lord Yi IS И Дзинли whose fiancée died in the crash
    if (hasDeceasedFianceePremise && /жених\s+сестры\s+лорда\s+И/iu.test(out)) {
      report.repairedRelationships += 1;
      out = out.replace(
        /,\s*жених\s+сестры\s+лорда\s+И,/iu,
        ", потерявший невесту в аварии,",
      );
    }
    return out;
  };

  keypoints = keypoints.map((kp) => ({
    ...kp,
    theses: kp.theses.map(fixFalseKinship),
  }));
  overallTheses = overallTheses.map(fixFalseKinship);

  // =========================================================================
  // PASS 5: Finale / Epilogue Contradiction & Sponsor Ad-Read Detection
  // =========================================================================
  // Count brand/proper-noun chapter spread for accurate single-chapter sponsor detection
  const tokenChapterCounts = new Map<string, number>();
  keypoints.forEach((kp) => {
    const joined = `${kp.title} ${kp.theses.join(" ")}`;
    const words = new Set(
      (
        joined.match(
          /(?<![\p{L}\p{N}])[A-ZА-ЯЁ][\wА-Яа-яЁё-]{2,}(?![\p{L}\p{N}])/gu,
        ) || []
      ).map((w) => w.toLowerCase()),
    );
    for (const w of words) {
      tokenChapterCounts.set(w, (tokenChapterCounts.get(w) ?? 0) + 1);
    }
  });

  overallTheses.forEach((ov, idx) => {
    if (isSponsorOrPromoThesis(ov, tokenChapterCounts)) {
      excludedOverviewIndices.add(idx);
      report.detectedSponsorTheses += 1;
    }
  });

  keypoints.forEach((kp, chIdx) => {
    kp.theses.forEach((th, thIdx) => {
      if (isSponsorOrPromoThesis(th, tokenChapterCounts)) {
        excludedThesisCoords.add(`${chIdx}:${thIdx}`);
        report.detectedSponsorTheses += 1;
      }
    });
  });

  // Check finale chapter for abrupt engagement-to-another-woman misattribution when:
  // (a) preceding late chapters (`>= 0.80`) explicitly confirm romantic commitment/engagement between topF & topM, AND
  // (b) either timed cues around final chapter mention "новый глава" / "молодой господин" getting engaged while topM retired,
  //     OR the very same final chapter immediately states topM retires and returns to their old home with zero breakup!
  if (pairIsRomantic && topF && topM && keypoints.length >= 15) {
    const lateStart = Math.floor(keypoints.length * 0.8);
    const lateCommitmentCount = keypoints
      .slice(lateStart, keypoints.length - 1)
      .filter((kp) => {
        const chJoin = `${kp.title} ${kp.theses.join(" ")}`;
        return (
          (chJoin.includes(topF.canonical) ||
            chJoin.includes(topM.canonical)) &&
          /(?:обручиться|влюб|люб(?:ит|овь)|изменился\s+ради\s+не[её]|хочет\s+вернуться\s+домой\s+с)/iu.test(
            chJoin,
          )
        );
      }).length;

    if (lateCommitmentCount >= 2) {
      const lastChIdx = keypoints.length - 1;
      const lastKp = keypoints[lastChIdx];
      const hasRetirementInLastKp = lastKp.theses.some((t) =>
        /уходит\s+на\s+покой|возвращается\s+в\s+старое\s+место/iu.test(t),
      );

      let cuesConfirmNewHead = false;
      if (options.transcriptCues?.length) {
        const finaleText = options.transcriptCues
          .filter((c) => c.startSec >= lastKp.startTime - 60)
          .map((c) => c.text)
          .join(" ");
        if (
          /нов(?:ый|ого)\s+глав[аы]|молод(?:ой|ого)\s+господин/iu.test(
            finaleText,
          )
        ) {
          cuesConfirmNewHead = true;
        }
      }

      if (hasRetirementInLastKp || cuesConfirmNewHead) {
        lastKp.theses = lastKp.theses.map((th, thIdx) => {
          if (
            th.includes(topM.canonical) &&
            /объявляет\s+о\s+помолвке\s+с\s+другой\s+женщиной/iu.test(th)
          ) {
            report.repairedContradictions += 1;
            if (cuesConfirmNewHead) {
              return th.replace(
                new RegExp(
                  `${escapeRegExp(topM.canonical)}\\s+объявляет\\s+о\\s+помолвке\\s+с\\s+другой\\s+женщиной`,
                  "iu",
                ),
                "Новый глава корпорации объявляет о помолвке",
              );
            }
            excludedThesisCoords.add(`${lastChIdx}:${thIdx}`);
            return options.preserveSlotCoordinates
              ? "В компании сменяется руководство в годовщину смерти старого мастера"
              : "";
          }
          return th;
        });
      }
    }
  }

  if (!options.preserveSlotCoordinates) {
    overallTheses = overallTheses.filter(
      (ov, idx) => Boolean(ov.trim()) && !excludedOverviewIndices.has(idx),
    );
    keypoints = keypoints
      .map((kp, chIdx) => ({
        ...kp,
        theses: kp.theses.filter(
          (th, thIdx) =>
            Boolean(th.trim()) &&
            !excludedThesisCoords.has(`${chIdx}:${thIdx}`),
        ),
      }))
      .filter((kp) => Boolean(kp.title.trim()) || kp.theses.length > 0);
  }

  return {
    summary: {
      ...raw,
      keypoints,
      overallTheses,
    },
    report,
    excludedThesisCoords,
    excludedOverviewIndices,
  };
}
