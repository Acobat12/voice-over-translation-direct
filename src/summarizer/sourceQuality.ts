/**
 * Source Summary Validation & Monotonic IDF-Weighted Timecode Alignment.
 *
 * Principles:
 *  1) Detect and remove legacy service banners ("Пересказана только часть...",
 *     disclaimers) without deleting, merging, or pruning genuine returned chapters
 *     or theses.
 *  2) Keep valid distinct timecodes and re-check repeated ones against subtitles.
 *  3) When a legacy text summary omits `start_time` on chapters, align chapters to the
 *     timed Russian subtitle cues via Global Monotonic IDF-Weighted Dynamic Programming:
 *     - Filters out Russian stopwords so common words never trigger false +20–30 min jumps.
 *     - Weights distinctive terms, proper names, acronyms, and numbers by Inverse Document
 *       Frequency (IDF) across transcript windows.
 *     - Never assumes chapters must stretch to 100% of video duration (preventing fake
 *       30-minute gaps when upstream server input limits truncate long transcripts).
 */

import { normalizeCloudPlatformVideoTitle } from "../utils/text";
import {
  SUMMARY_RAW_SOURCE_VERSION,
  type SummaryKeypoint,
  type SummaryResult,
} from "./cache";
import type { TimedTranscriptCue } from "./transcript";

export type SourceQualityRepairReport = {
  retriedTruncatedBlocks: number;
  removedStubNotices: number;
  deduplicatedTheses: number;
  mergedBrokenChapters: number;
  reorderedChapters: number;
  correctedTimecodes: number;
  transcriptCoverageRatio?: number;
  detectedSponsorTheses?: number;
};

const YANDEX_TRUNCATION_NOTICES = [
  /^пересказана\s+только\s+часть(?:\s+(?:текста|видео|оригинала))?[.!…]*$/iu,
  /^(?:пересказана\s+только\s+часть[.!…]+\s*)?для\s+продолжения\s+перейдите\s+(?:в\s+режим\s+подробного\s+пересказа|к\s+чтению\s+оригинала)[.!…]*$/iu,
];

const YANDEX_SERVICE_STUB_PATTERNS = [
  // Match legacy banner wording with a model name written as a single Latin token.
  /^к\s+сожалению,?\s+нейросеть\s+не\s+смогла\s+пересказать(?:\s+(?:текст|видео))?[.!…]*$/iu,
  /^ответ\s+сгенерирован\s+нейросетью\s+[a-z][\w.-]*\s+и\s+может\s+содержать\s+неточности[.!…]*$/iu,
  /^пересказ\s+создан\s+с\s+помощью\s+[a-z][\w.-]*[.!…]*$/iu,
];

export function isYandexTruncationNotice(text: string): boolean {
  const cleaned = text.trim();
  return YANDEX_TRUNCATION_NOTICES.some((notice) => notice.test(cleaned));
}

export function isYandexServiceStubNotice(text: string): boolean {
  const cleaned = text.trim();
  return (
    isYandexTruncationNotice(cleaned) ||
    YANDEX_SERVICE_STUB_PATTERNS.some((notice) => notice.test(cleaned))
  );
}

export function formatSecondsToTimecode(seconds: number): string {
  const totalSec = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  if (hours > 0) {
    return `${String(hours).padStart(2, "0")}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function parseTimecodeStringToSeconds(raw: string): number | undefined {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return undefined;
  if (/^\d+(?:\.\d+)?$/u.test(trimmed)) {
    const numeric = Number(trimmed);
    return Number.isFinite(numeric) && numeric >= 0 ? numeric : undefined;
  }
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:[.,](\d+))?$/u.exec(trimmed);
  if (!match) return undefined;
  const fraction = match[4] ? Number(`0.${match[4]}`) : 0;
  if (match[3] !== undefined) {
    const h = Number.parseInt(match[1], 10);
    const m = Number.parseInt(match[2], 10);
    const s = Number.parseInt(match[3], 10);
    if (m >= 60 || s >= 60) return undefined;
    return h * 3600 + m * 60 + s + fraction;
  }
  const m = Number.parseInt(match[1], 10);
  const s = Number.parseInt(match[2], 10);
  if (s >= 60) return undefined;
  return m * 60 + s + fraction;
}

/**
 * Extracts an explicit leading timecode if the summary includes `[MM:SS]` or `HH:MM:SS`
 * at the start of a chapter heading.
 */
export function extractLeadingTimecodeFromTitle(rawTitle: string): {
  startTime?: number;
  cleanTitle: string;
} {
  const trimmed = String(rawTitle || "")
    .replace(/\s+/gu, " ")
    .trim();
  const match =
    /^(?:\[\s*((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d+)?)\s*\]|((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d+)?)\s*[-–—:|])\s*(.*)$/u.exec(
      trimmed,
    );
  if (!match) {
    return { cleanTitle: trimmed };
  }
  const parsed = parseTimecodeStringToSeconds(match[1] ?? match[2] ?? "");
  if (parsed === undefined) {
    return { cleanTitle: trimmed };
  }
  return {
    startTime: parsed,
    cleanTitle: (match[3] || "").trim() || trimmed,
  };
}

export function computeTranscriptCoverageRatio(
  cues?: ReadonlyArray<TimedTranscriptCue>,
  videoDurationSec?: number,
): number | undefined {
  if (!Array.isArray(cues) || cues.length < 2) {
    return undefined;
  }
  const maxCueSec = cues.reduce((mx, c) => Math.max(mx, c.startSec), 0);
  if (
    !videoDurationSec ||
    !Number.isFinite(videoDurationSec) ||
    videoDurationSec <= 30
  ) {
    return maxCueSec > 0 ? 1 : undefined;
  }
  return Math.min(1, Number((maxCueSec / videoDurationSec).toFixed(3)));
}

const RUSSIAN_STOPWORD_STEMS = new Set<string>([
  "будет",
  "будут",
  "бывае",
  "более",
  "больш",
  "будто",
  "важно",
  "вдруг",
  "весьм",
  "вмест",
  "вокруг",
  "вообщ",
  "всегд",
  "всего",
  "всюд",
  "говори",
  "давай",
  "далее",
  "делае",
  "делат",
  "друго",
  "други",
  "жизни",
  "затем",
  "зачем",
  "здесь",
  "знаеш",
  "значи",
  "именн",
  "иногд",
  "кажды",
  "кажет",
  "какой",
  "какие",
  "каких",
  "когда",
  "конеч",
  "котор",
  "кроме",
  "лучше",
  "между",
  "менее",
  "много",
  "могут",
  "может",
  "можно",
  "навер",
  "назад",
  "након",
  "напри",
  "начин",
  "неког",
  "некот",
  "нелз",
  "неско",
  "нибуд",
  "никог",
  "ничег",
  "новый",
  "нужно",
  "обычн",
  "однак",
  "около",
  "опять",
  "особе",
  "очень",
  "первы",
  "перед",
  "показ",
  "получ",
  "понят",
  "после",
  "потом",
  "почт",
  "поэтом",
  "приме",
  "прост",
  "пусть",
  "работ",
  "разве",
  "разны",
  "самом",
  "самый",
  "своей",
  "своем",
  "своих",
  "сегод",
  "сейча",
  "сказа",
  "сколь",
  "случа",
  "смотр",
  "снача",
  "снова",
  "совсе",
  "сразу",
  "стали",
  "такие",
  "таким",
  "таких",
  "такой",
  "также",
  "такую",
  "тепер",
  "тогда",
  "тольк",
  "точно",
  "хотя",
  "части",
  "часто",
  "челов",
  "через",
  "чтобы",
  "этого",
  "этому",
  "этот",
]);

type ExtractedToken = {
  key: string;
  boost: number;
};

function extractContentTokens(text: string): ExtractedToken[] {
  const rawMatches =
    String(text || "").match(/[\p{L}\p{N}]+(?:[-+.][\p{L}\p{N}]+)*/gu) ?? [];
  const seen = new Map<string, number>();

  for (const raw of rawMatches) {
    const clean = raw.replace(/^[-+.]+|[-+.]+$/gu, "");
    if (clean.length < 2) continue;

    const hasDigit = /\d/u.test(clean);
    const isUpperAcronym =
      clean.length >= 2 &&
      clean.length <= 12 &&
      /^[A-ZА-ЯЁ0-9+-]+$/u.test(clean) &&
      /[A-ZА-ЯЁ]/u.test(clean);

    if (hasDigit || isUpperAcronym) {
      const key = `#${clean.toLowerCase().replace(/ё/gu, "е")}`;
      const boost = hasDigit && /[a-zа-яё]/iu.test(clean) ? 2.2 : 1.8;
      seen.set(key, Math.max(seen.get(key) ?? 0, boost));
      continue;
    }

    const lower = clean.toLowerCase().replace(/ё/gu, "е");
    if (lower.length < 4) continue;
    const stem5 = lower.slice(0, 5);
    if (RUSSIAN_STOPWORD_STEMS.has(stem5)) continue;
    const key = lower.slice(0, 6);
    seen.set(key, Math.max(seen.get(key) ?? 0, 1.0));
  }

  return Array.from(seen.entries(), ([key, boost]) => ({ key, boost }));
}

export type AlignableChapterInput = {
  id?: string | number;
  startTime?: number;
  title: string;
  theses: string[];
};

/**
 * Aligns legacy chapters to Russian subtitles. A chapter can remain untimed.
 */
export function alignChaptersToTimedCues(
  chapters: ReadonlyArray<AlignableChapterInput>,
  cues?: ReadonlyArray<TimedTranscriptCue>,
  videoDurationSec?: number,
): SummaryKeypoint[] {
  if (!chapters.length) return [];

  const validCues = (cues ?? []).filter(
    (cue) =>
      cue.text.trim() && Number.isFinite(cue.startSec) && cue.startSec >= 0,
  );
  const maxCueSec = validCues.reduce((mx, c) => Math.max(mx, c.startSec), 0);
  const maxValidModelSec =
    videoDurationSec &&
    Number.isFinite(videoDurationSec) &&
    videoDurationSec > 10
      ? Math.max(videoDurationSec + 15, maxCueSec + 15)
      : Infinity;

  const hasModelTimestamp = (sec?: number): sec is number =>
    typeof sec === "number" &&
    Number.isFinite(sec) &&
    sec >= 0 &&
    sec <= maxValidModelSec;

  const usedSeconds = new Set<number>();
  const times = chapters.map((chapter): number | null => {
    if (!hasModelTimestamp(chapter.startTime)) return null;
    const second = Math.floor(chapter.startTime);
    if (usedSeconds.has(second)) return null;
    usedSeconds.add(second);
    return chapter.startTime;
  });
  const withTimecodes = () =>
    chapters.map((chapter, index) => {
      const time = times[index];
      return {
        id: chapter.id ?? index,
        startTime: time,
        timecode: time === null ? "" : formatSecondsToTimecode(time),
        title: chapter.title,
        theses: [...chapter.theses],
      };
    });
  if (maxCueSec === 0 || times.every((time) => time !== null)) {
    return withTimecodes();
  }

  // Keep nearby openings distinct on subtitle tracks with many short cues.
  type CueWindow = {
    startSec: number;
    tokens: Set<string>;
  };

  const windowSpanSec = validCues.length <= 60 ? 0 : 6;
  const windows: CueWindow[] = [];
  let winStart = validCues[0].startSec;
  let winParts: string[] = [];

  const flushWindow = () => {
    if (!winParts.length) return;
    const tokens = new Set<string>();
    for (const tok of extractContentTokens(winParts.join(" "))) {
      tokens.add(tok.key);
    }
    windows.push({ startSec: winStart, tokens });
    winParts = [];
  };

  for (const cue of validCues) {
    if (
      winParts.length > 0 &&
      (windowSpanSec === 0 || cue.startSec - winStart >= windowSpanSec)
    ) {
      flushWindow();
      winStart = cue.startSec;
    }
    if (!winParts.length) winStart = cue.startSec;
    winParts.push(cue.text);
  }
  flushWindow();

  const W = windows.length;
  const K = chapters.length;

  // Compute Document Frequency across windows for IDF weighting.
  const docFreq = new Map<string, number>();
  for (const win of windows) {
    for (const tok of win.tokens) {
      docFreq.set(tok, (docFreq.get(tok) ?? 0) + 1);
    }
  }
  const idfOf = (key: string): number =>
    Math.log(1 + W / (1 + (docFreq.get(key) ?? 0)));

  // Precompute weighted query features for each chapter.
  const chapterFeatures = chapters.map((ch) => {
    const weighted = new Map<string, number>();
    for (const tok of extractContentTokens(ch.title)) {
      const w = 2.2 * tok.boost * idfOf(tok.key);
      weighted.set(tok.key, (weighted.get(tok.key) ?? 0) + w);
    }
    for (const tok of extractContentTokens(ch.theses.join(" "))) {
      const w = 1.0 * tok.boost * idfOf(tok.key);
      weighted.set(tok.key, (weighted.get(tok.key) ?? 0) + w);
    }
    let norm = 0;
    for (const v of weighted.values()) norm += v;
    return { weighted, norm };
  });

  const closestWindowForSec = (targetSec: number): number => {
    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let w = 0; w < W; w += 1) {
      const diff = Math.abs(windows[w].startSec - targetSec);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = w;
      }
    }
    return bestIdx;
  };

  // Emission matrix `rawScore[c][w]` in [0..1]: matches chapter c against the forward
  // onset span [w, w+1, w+2] so the maximum sits at the start of the topic.
  const rawScores: Float64Array[] = Array.from(
    { length: K },
    () => new Float64Array(W),
  );
  const pinnedWindow = new Int32Array(K).fill(-1);

  for (let c = 0; c < K; c += 1) {
    const modelSec = times[c];
    if (modelSec !== null) {
      pinnedWindow[c] = closestWindowForSec(modelSec);
      rawScores[c][pinnedWindow[c]] = 1;
      continue;
    }

    const { weighted, norm } = chapterFeatures[c];
    if (norm <= 0) continue;

    for (let w = 0; w < W; w += 1) {
      let hitSum = 0;
      const w0 = windows[w].tokens;
      const w1 = w + 1 < W ? windows[w + 1].tokens : null;
      const w2 = w + 2 < W ? windows[w + 2].tokens : null;

      for (const [key, weight] of weighted) {
        if (w0.has(key)) {
          hitSum += weight;
        } else if (w1?.has(key)) {
          hitSum += weight * 0.65;
        } else if (w2?.has(key)) {
          hitSum += weight * 0.35;
        }
      }
      rawScores[c][w] = hitSum / norm;
    }
  }

  // Global Monotonic Dynamic Programming: w_0 <= w_1 <= ... <= w_{K-1}.
  const NEG_INF = -1e12;
  const dp: Float64Array[] = Array.from({ length: K }, () =>
    new Float64Array(W).fill(NEG_INF),
  );
  const backptr: Int32Array[] = Array.from({ length: K }, () =>
    new Int32Array(W).fill(0),
  );

  const tieBias = (w: number) => -1e-5 * w;

  for (let w = 0; w < W; w += 1) {
    if (pinnedWindow[0] !== -1 && w !== pinnedWindow[0]) continue;
    dp[0][w] = rawScores[0][w] + tieBias(w);
  }

  const stepAdvanceBonus = 0.02;

  for (let c = 1; c < K; c += 1) {
    let bestSameVal = NEG_INF;
    let bestSameIdx = 0;
    let bestStrictVal = NEG_INF;
    let bestStrictIdx = 0;

    for (let w = 0; w < W; w += 1) {
      if (w > 0 && dp[c - 1][w - 1] > bestStrictVal) {
        bestStrictVal = dp[c - 1][w - 1];
        bestStrictIdx = w - 1;
      }
      if (dp[c - 1][w] > bestSameVal) {
        bestSameVal = dp[c - 1][w];
        bestSameIdx = w;
      }

      if (pinnedWindow[c] !== -1 && w !== pinnedWindow[c]) {
        continue;
      }

      const viaStrict =
        bestStrictVal > NEG_INF / 2
          ? bestStrictVal + stepAdvanceBonus
          : NEG_INF;
      const viaSame = bestSameVal;

      if (viaStrict >= viaSame && viaStrict > NEG_INF / 2) {
        dp[c][w] = viaStrict + rawScores[c][w] + tieBias(w);
        backptr[c][w] = bestStrictIdx;
      } else if (viaSame > NEG_INF / 2) {
        dp[c][w] = viaSame + rawScores[c][w] + tieBias(w);
        backptr[c][w] = bestSameIdx;
      }
    }
  }

  const chosenWin = new Int32Array(K);
  let lastBestW = 0;
  let lastBestScore = NEG_INF;
  for (let w = 0; w < W; w += 1) {
    if (dp[K - 1][w] > lastBestScore) {
      lastBestScore = dp[K - 1][w];
      lastBestW = w;
    }
  }
  if (lastBestScore === NEG_INF) return withTimecodes();
  chosenWin[K - 1] = lastBestW;
  for (let c = K - 1; c >= 1; c -= 1) {
    chosenWin[c - 1] = backptr[c][chosenWin[c]];
  }

  for (let index = 0; index < K; index += 1) {
    if (times[index] !== null) continue;
    const window = chosenWin[index];
    const startSec = windows[window].startSec;
    const second = Math.floor(startSec);
    if (rawScores[index][window] < 0.12 || usedSeconds.has(second)) continue;
    const terms = Array.from(chapterFeatures[index].weighted.keys());
    const matchCount = terms.filter(
      (term) =>
        windows[window].tokens.has(term) ||
        windows[window + 1]?.tokens.has(term) ||
        windows[window + 2]?.tokens.has(term),
    ).length;
    if (
      matchCount < 2 ||
      !terms.some((term) => windows[window].tokens.has(term))
    )
      continue;
    times[index] = startSec;
    usedSeconds.add(second);
  }

  return withTimecodes();
}

/**
 * Validates legacy summary output: removes only known service stub
 * notices and normalizes cloud platform video titles while preserving 100% of
 * genuine returned chapters, theses, and timecodes.
 */
export function repairAndValidateRawSummary(
  raw: SummaryResult,
  options: {
    cues?: ReadonlyArray<TimedTranscriptCue>;
    videoDurationSec?: number;
    fallbackTitle?: string;
    retriedTruncatedBlocks?: number;
  } = {},
): { summary: SummaryResult; report: SourceQualityRepairReport } {
  let removedStubNotices = 0;

  const rawTitleCandidate = (raw.title || options.fallbackTitle || "").trim();
  const normalizedCloudTitle =
    normalizeCloudPlatformVideoTitle(rawTitleCandidate) ||
    normalizeCloudPlatformVideoTitle(options.fallbackTitle) ||
    rawTitleCandidate;

  const preservedChapters: SummaryKeypoint[] = [];
  for (let i = 0; i < (raw.keypoints || []).length; i += 1) {
    const kp = raw.keypoints[i];
    const rawKpTitle = String(kp.title || "")
      .replace(/\s+/gu, " ")
      .trim();
    const titleIsStub = isYandexServiceStubNotice(rawKpTitle);
    if (titleIsStub) {
      removedStubNotices += 1;
    }
    const cleanTitle = titleIsStub ? "" : rawKpTitle;

    const cleanTheses: string[] = [];
    for (const rawThesis of kp.theses || []) {
      const trimmed = String(rawThesis || "")
        .replace(/\s+/gu, " ")
        .trim();
      if (!trimmed) continue;
      if (isYandexServiceStubNotice(trimmed)) {
        removedStubNotices += 1;
        continue;
      }
      cleanTheses.push(trimmed);
    }

    if (!cleanTitle && cleanTheses.length === 0) {
      continue;
    }

    const startSec =
      kp.startTime !== null && Number.isFinite(kp.startTime)
        ? Math.max(0, kp.startTime)
        : null;
    preservedChapters.push({
      id: kp.id ?? preservedChapters.length,
      startTime: startSec,
      timecode: startSec === null ? "" : formatSecondsToTimecode(startSec),
      title: cleanTitle,
      theses: cleanTheses,
    });
  }

  const transcriptCoverageRatio = computeTranscriptCoverageRatio(
    options.cues,
    options.videoDurationSec,
  );

  const report: SourceQualityRepairReport = {
    retriedTruncatedBlocks: options.retriedTruncatedBlocks ?? 0,
    removedStubNotices,
    deduplicatedTheses: 0,
    mergedBrokenChapters: 0,
    reorderedChapters: 0,
    correctedTimecodes: 0,
    transcriptCoverageRatio,
  };

  return {
    summary: {
      ...raw,
      title: normalizedCloudTitle,
      keypoints: preservedChapters,
      overallTheses: raw.overallTheses.filter(
        (thesis) => thesis.trim() && !isYandexServiceStubNotice(thesis),
      ),
      rawSourceVersion: SUMMARY_RAW_SOURCE_VERSION,
    },
    report,
  };
}
