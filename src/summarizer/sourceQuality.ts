/**
 * Source AI-Summary Quality Verification, Repair & Grounded Timecode Refinement (v5).
 *
 * Runs BEFORE translation on the raw Russian YandexGPT summary so that:
 *  1) YandexGPT service stubs ("Пересказана только часть...", neuro-disclaimer banners)
 *     are detected BEFORE translation — triggering sub-block re-summarization rather
 *     than silently hiding incomplete coverage.
 *  2) Transcript coverage is audited against video duration / full cue span.
 *  3) Duplicate or near-duplicate theses (across and within chapters / overview)
 *     are eliminated without losing distinct facts.
 *  4) Broken / nameless micro-chapters sharing identical timestamps are cleanly merged,
 *     and chronological monotonicity of chapter timestamps is enforced.
 *  5) Erroneous chapter timecodes are corrected ONLY when original timed subtitle cues
 *     provide strong, unambiguous lexical/numeric anchor confirmation (never guessed!).
 *  6) Cloud platform titles (Google Drive, Yandex Disk, Cloud Mail.ru, local media)
 *     are normalized cleanly while preserving genuine video titles.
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
  unifiedEntityVariants?: number;
  resolvedGhostNames?: number;
  groundedGenericRoles?: number;
  repairedRelationships?: number;
  repairedContradictions?: number;
  detectedSponsorTheses?: number;
};

const YANDEX_SERVICE_STUB_PATTERNS: readonly RegExp[] = [
  /пересказана\s+только\s+часть[\s\S]*?(?:подробного\s+пересказа|продолжения)/iu,
  /для\s+продолжения\s+перейдите\s+в\s+режим\s+подробного\s+пересказа/iu,
  /к\s+сожалению,?\s+нейросеть\s+не\s+смогла\s+пересказать/iu,
  /ответ\s+сгенерирован\s+нейросетью\s+yandexgpt\s+и\s+может\s+содержать\s+неточности/iu,
  /пересказ\s+создан\s+с\s+помощью\s+yandexgpt/iu,
];

/**
 * Detects YandexGPT service banners / truncation notices before translation.
 */
export function isYandexServiceStubNotice(text: string): boolean {
  const cleaned = String(text || "").trim();
  if (!cleaned) return false;
  return YANDEX_SERVICE_STUB_PATTERNS.some((re) => re.test(cleaned));
}

export function containsTruncationStub(texts: ReadonlyArray<string>): boolean {
  return texts.some((t) =>
    /пересказана\s+только\s+часть|режим\s+подробного\s+пересказа/iu.test(
      String(t || ""),
    ),
  );
}

/**
 * Checks whether a cached raw Russian summary needs source-level re-processing
 * (e.g. contains legacy truncation stubs, lacks `rawSourceVersion >= 2` when
 * derived from text-only fallback without chapters, or has unsorted timecodes).
 */
export function needsRawSourceSummaryUpgrade(
  summary: SummaryResult | null | undefined,
): boolean {
  if (!summary) return true;

  const allLines = [
    ...(summary.overallTheses || []),
    ...(summary.keypoints || []).flatMap((kp) => [
      kp.title,
      ...(kp.theses || []),
    ]),
  ];
  if (allLines.some((line) => isYandexServiceStubNotice(line))) {
    return true;
  }

  // Legacy text-only fallback entries that dropped all detailed chapters
  if (
    (!Array.isArray(summary.keypoints) || summary.keypoints.length === 0) &&
    !summary.sharingUrl &&
    Array.isArray(summary.overallTheses) &&
    summary.overallTheses.length > 0 &&
    (summary.rawSourceVersion ?? 0) < SUMMARY_RAW_SOURCE_VERSION
  ) {
    return true;
  }

  // Out-of-order chapter timestamps
  if (Array.isArray(summary.keypoints) && summary.keypoints.length > 1) {
    for (let i = 1; i < summary.keypoints.length; i += 1) {
      if (summary.keypoints[i].startTime < summary.keypoints[i - 1].startTime) {
        return true;
      }
    }
  }

  return false;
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

function normalizeThesisFingerprint(text: string): string {
  return String(text || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildTokenSet(text: string): Set<string> {
  const fp = normalizeThesisFingerprint(text);
  if (!fp) return new Set();
  return new Set(fp.split(" ").filter((w) => w.length >= 3 || /^\d+$/.test(w)));
}

function areThesesNearDuplicate(a: string, b: string): boolean {
  const fpA = normalizeThesisFingerprint(a);
  const fpB = normalizeThesisFingerprint(b);
  if (!fpA || !fpB) return false;
  if (fpA === fpB) return true;

  // Never collapse two theses that contain different numbers/amounts/dates!
  const numsA = (a.match(/\d+(?:[.,]\d+)?/g) || []).join("|");
  const numsB = (b.match(/\d+(?:[.,]\d+)?/g) || []).join("|");
  if (numsA !== numsB) {
    return false;
  }

  const setA = buildTokenSet(a);
  const setB = buildTokenSet(b);
  if (setA.size < 4 || setB.size < 4) return false;

  let intersection = 0;
  for (const tok of setA) {
    if (setB.has(tok)) intersection += 1;
  }
  const jaccard = intersection / (setA.size + setB.size - intersection);
  return jaccard >= 0.84;
}

export function deduplicateThesesList(theses: ReadonlyArray<string>): {
  cleaned: string[];
  removedStubs: number;
  deduplicated: number;
} {
  const cleaned: string[] = [];
  let removedStubs = 0;
  let deduplicated = 0;

  for (const raw of theses) {
    const trimmed = String(raw || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!trimmed) continue;

    if (isYandexServiceStubNotice(trimmed)) {
      removedStubs += 1;
      continue;
    }

    if (cleaned.some((existing) => areThesesNearDuplicate(existing, trimmed))) {
      deduplicated += 1;
      continue;
    }
    cleaned.push(trimmed);
  }

  return { cleaned, removedStubs, deduplicated };
}

function extractDistinctiveAnchors(text: string): {
  acronymsAndNumbers: string[];
  stems: string[];
} {
  const rawTokens = String(text || "").match(/[\p{L}\p{N}.+-]{2,}/gu) || [];
  const acronymsAndNumbers: string[] = [];
  const stems: string[] = [];

  for (const tok of rawTokens) {
    const clean = tok.replace(/^[.+-]+|[.+-]+$/g, "");
    if (!clean) continue;
    if (
      /\d/.test(clean) ||
      (/^[A-Z][A-Z0-9+-]{1,11}$/.test(clean) && clean.length >= 2)
    ) {
      acronymsAndNumbers.push(clean.toLowerCase());
    } else if (clean.length >= 5) {
      stems.push(clean.toLowerCase().replace(/ё/g, "е").slice(0, 6));
    }
  }

  return {
    acronymsAndNumbers: Array.from(new Set(acronymsAndNumbers)),
    stems: Array.from(new Set(stems)),
  };
}

/**
 * Audits transcript coverage ratio (`0..1`) against known `videoDurationSec`
 * when timed cues are present.
 */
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

/**
 * Grounded Timecode Verification & Repair:
 * Corrects a chapter's `startTime` ONLY when:
 *  - `cues` are available, AND
 *  - either `startTime` exceeds video duration / is negative, OR the chapter has
 *    a high-confidence, unique lexical + numeric/acronym anchor match in the
 *    subtitle cues that differs significantly (> 25s) from an ungrounded/drifted
 *    estimate while preserving chronological order!
 * Never modifies accurate or ambiguous timecodes.
 */
export function verifyAndRefineKeypointTimecodes(
  keypoints: ReadonlyArray<SummaryKeypoint>,
  cues?: ReadonlyArray<TimedTranscriptCue>,
  videoDurationSec?: number,
): { keypoints: SummaryKeypoint[]; correctedCount: number } {
  if (!Array.isArray(keypoints) || keypoints.length === 0) {
    return { keypoints: [], correctedCount: 0 };
  }
  if (!Array.isArray(cues) || cues.length < 4) {
    const clamped = keypoints.map((kp) => {
      let sec = Math.max(0, Math.floor(Number(kp.startTime) || 0));
      if (
        videoDurationSec &&
        Number.isFinite(videoDurationSec) &&
        videoDurationSec > 10 &&
        sec >= videoDurationSec
      ) {
        sec = Math.max(0, Math.floor(videoDurationSec - 5));
      }
      return {
        ...kp,
        startTime: sec,
        timecode: formatSecondsToTimecode(sec),
      };
    });
    return { keypoints: clamped, correctedCount: 0 };
  }

  // Group cues into ~20-second windows for high-precision anchor matching
  type CueWindow = {
    startSec: number;
    endSec: number;
    textLower: string;
    stems: Set<string>;
  };
  const windows: CueWindow[] = [];
  let wStart = cues[0].startSec;
  let wEnd = wStart;
  let wParts: string[] = [];

  const flushWindow = () => {
    if (wParts.length === 0) return;
    const joined = wParts.join(" ").toLowerCase().replace(/ё/g, "е");
    const words = joined.match(/[\p{L}\p{N}]{2,}/gu) || [];
    const stems = new Set<string>();
    for (const w of words) {
      stems.add(w);
      if (w.length >= 5) stems.add(w.slice(0, 6));
    }
    windows.push({
      startSec: wStart,
      endSec: wEnd,
      textLower: joined,
      stems,
    });
    wParts = [];
  };

  for (const cue of cues) {
    if (wParts.length > 0 && cue.startSec - wStart >= 20) {
      flushWindow();
      wStart = cue.startSec;
    }
    if (wParts.length === 0) wStart = cue.startSec;
    wEnd = cue.startSec;
    wParts.push(cue.text);
  }
  flushWindow();

  const maxValidSec =
    videoDurationSec &&
    Number.isFinite(videoDurationSec) &&
    videoDurationSec > 10
      ? Math.floor(videoDurationSec - 2)
      : Math.max(...cues.map((c) => c.startSec), 0) + 30;

  let correctedCount = 0;
  const refined: SummaryKeypoint[] = [];
  let prevSec = 0;

  for (let i = 0; i < keypoints.length; i += 1) {
    const kp = keypoints[i];
    let currentSec = Math.max(0, Math.floor(Number(kp.startTime) || 0));
    const outOfBounds = currentSec > maxValidSec || currentSec < prevSec;

    const anchors = extractDistinctiveAnchors(
      `${kp.title} ${kp.theses.join(" ")}`,
    );
    const totalAnchorFeatures =
      anchors.acronymsAndNumbers.length * 3 + anchors.stems.length;

    let bestWindow: CueWindow | null = null;
    let bestScore = 0;
    let secondBestScore = 0;

    if (totalAnchorFeatures >= 5 && windows.length > 1) {
      for (const win of windows) {
        if (win.startSec + 5 < prevSec) continue;
        let score = 0;
        let exactAcronymHits = 0;
        for (const ac of anchors.acronymsAndNumbers) {
          if (win.stems.has(ac) || win.textLower.includes(ac)) {
            score += 3.5;
            exactAcronymHits += 1;
          }
        }
        for (const st of anchors.stems) {
          if (win.stems.has(st)) {
            score += 1;
          }
        }
        if (exactAcronymHits === 0 && anchors.acronymsAndNumbers.length >= 2) {
          score *= 0.6;
        }
        if (score > bestScore) {
          secondBestScore = bestScore;
          bestScore = score;
          bestWindow = win;
        } else if (score > secondBestScore) {
          secondBestScore = score;
        }
      }
    }

    // Check how well the CURRENT timestamp's nearby window (+/- 25s) already matches
    let currentNearbyScore = 0;
    for (const win of windows) {
      if (Math.abs(win.startSec - currentSec) <= 25) {
        let sc = 0;
        for (const ac of anchors.acronymsAndNumbers) {
          if (win.stems.has(ac) || win.textLower.includes(ac)) sc += 3.5;
        }
        for (const st of anchors.stems) {
          if (win.stems.has(st)) sc += 1;
        }
        if (sc > currentNearbyScore) currentNearbyScore = sc;
      }
    }

    // Upper bound from next chapter if next chapter is valid
    const nextOrigSec =
      i + 1 < keypoints.length
        ? Math.floor(Number(keypoints[i + 1].startTime) || Infinity)
        : Infinity;

    const hasStrongUniqueEvidence =
      bestWindow !== null &&
      bestScore >= 6.5 &&
      bestScore >= secondBestScore * 1.35 &&
      bestScore >= currentNearbyScore + 4.5 &&
      bestWindow.startSec >= prevSec &&
      (bestWindow.startSec <= nextOrigSec || outOfBounds);

    if (
      outOfBounds &&
      bestWindow &&
      bestScore >= 4 &&
      bestWindow.startSec >= prevSec
    ) {
      currentSec = Math.min(maxValidSec, bestWindow.startSec);
      correctedCount += 1;
    } else if (
      hasStrongUniqueEvidence &&
      bestWindow &&
      Math.abs(bestWindow.startSec - currentSec) > 25 &&
      !(i === 0 && currentSec === 0 && bestWindow.startSec < 25)
    ) {
      currentSec = Math.min(maxValidSec, bestWindow.startSec);
      correctedCount += 1;
    } else if (currentSec > maxValidSec) {
      currentSec = Math.max(prevSec, maxValidSec);
      correctedCount += 1;
    } else if (currentSec < prevSec) {
      currentSec = prevSec;
      correctedCount += 1;
    }

    prevSec = currentSec;
    refined.push({
      ...kp,
      startTime: currentSec,
      timecode: formatSecondsToTimecode(currentSec),
    });
  }

  return { keypoints: refined, correctedCount };
}

/**
 * Full pre-translation quality verification and structural repair pipeline for
 * raw YandexGPT summaries.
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
  let deduplicatedTheses = 0;
  let mergedBrokenChapters = 0;
  let reorderedChapters = 0;

  // 1. Clean cloud platform suffixes / raw container extensions from title
  const rawTitleCandidate = (raw.title || options.fallbackTitle || "").trim();
  const normalizedCloudTitle =
    normalizeCloudPlatformVideoTitle(rawTitleCandidate) ||
    normalizeCloudPlatformVideoTitle(options.fallbackTitle) ||
    rawTitleCandidate;

  // 2. Clean & deduplicate executive overview theses
  const ovClean = deduplicateThesesList(raw.overallTheses || []);
  removedStubNotices += ovClean.removedStubs;
  deduplicatedTheses += ovClean.deduplicated;

  // 3. Clean chapters, merge broken/duplicate-timestamp fragments, and enforce chronological order
  const cleanedChapters: SummaryKeypoint[] = [];
  for (const kp of raw.keypoints || []) {
    const rawKpTitle = String(kp.title || "")
      .replace(/\s+/g, " ")
      .trim();
    const titleIsStub = isYandexServiceStubNotice(rawKpTitle);
    if (titleIsStub) {
      removedStubNotices += 1;
    }
    const cleanTitle = titleIsStub ? "" : rawKpTitle;
    const thClean = deduplicateThesesList(kp.theses || []);
    removedStubNotices += thClean.removedStubs;
    deduplicatedTheses += thClean.deduplicated;

    if (!cleanTitle && thClean.cleaned.length === 0) {
      continue;
    }

    const startSec = Math.max(0, Math.floor(Number(kp.startTime) || 0));
    const prev = cleanedChapters[cleanedChapters.length - 1];

    // Merge broken split chapters (same timestamp or nameless continuation fragment, or identical title within 15s)
    if (
      prev &&
      ((!cleanTitle && Math.abs(startSec - prev.startTime) <= 10) ||
        (cleanTitle &&
          normalizeThesisFingerprint(cleanTitle) ===
            normalizeThesisFingerprint(prev.title) &&
          Math.abs(startSec - prev.startTime) <= 20) ||
        (prev.theses.length === 0 && startSec === prev.startTime))
    ) {
      if (!prev.title && cleanTitle) {
        prev.title = cleanTitle;
      }
      const mergedTheses = deduplicateThesesList([
        ...prev.theses,
        ...thClean.cleaned,
      ]);
      deduplicatedTheses += mergedTheses.deduplicated;
      prev.theses = mergedTheses.cleaned;
      mergedBrokenChapters += 1;
      continue;
    }

    cleanedChapters.push({
      id: kp.id,
      startTime: startSec,
      timecode: formatSecondsToTimecode(startSec),
      title: cleanTitle,
      theses: thClean.cleaned,
    });
  }

  // 4. Check chronological ordering (sort stably if non-monotonic timestamps were produced across blocks)
  let wasOutOfOrder = false;
  for (let i = 1; i < cleanedChapters.length; i += 1) {
    if (cleanedChapters[i].startTime < cleanedChapters[i - 1].startTime) {
      wasOutOfOrder = true;
      break;
    }
  }
  if (wasOutOfOrder) {
    cleanedChapters.sort((a, b) => a.startTime - b.startTime);
    reorderedChapters = 1;
  }

  // Cross-chapter duplicate thesis pruning (keep first chronological occurrence)
  const seenCrossChapterTheses: string[] = [];
  for (const kp of cleanedChapters) {
    const kept: string[] = [];
    for (const th of kp.theses) {
      if (
        seenCrossChapterTheses.some((prevTh) =>
          areThesesNearDuplicate(prevTh, th),
        )
      ) {
        deduplicatedTheses += 1;
      } else {
        seenCrossChapterTheses.push(th);
        kept.push(th);
      }
    }
    kp.theses = kept;
  }

  // Re-index chapter IDs cleanly after merges/reordering
  const reindexedChapters = cleanedChapters
    .filter((kp) => Boolean(kp.title) || kp.theses.length > 0)
    .map((kp, idx) => ({
      ...kp,
      id: idx,
    }));

  // 5. Grounded subtitle timecode verification & refinement
  const { keypoints: timecodeVerifiedChapters, correctedCount } =
    verifyAndRefineKeypointTimecodes(
      reindexedChapters,
      options.cues,
      options.videoDurationSec,
    );

  const transcriptCoverageRatio = computeTranscriptCoverageRatio(
    options.cues,
    options.videoDurationSec,
  );

  const report: SourceQualityRepairReport = {
    retriedTruncatedBlocks: options.retriedTruncatedBlocks ?? 0,
    removedStubNotices,
    deduplicatedTheses,
    mergedBrokenChapters,
    reorderedChapters,
    correctedTimecodes: correctedCount,
    transcriptCoverageRatio,
  };

  return {
    summary: {
      ...raw,
      title: normalizedCloudTitle,
      keypoints: timecodeVerifiedChapters,
      overallTheses: ovClean.cleaned,
      rawSourceVersion: SUMMARY_RAW_SOURCE_VERSION,
    },
    report,
  };
}
