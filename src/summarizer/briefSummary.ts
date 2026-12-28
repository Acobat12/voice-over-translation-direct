import { AI_CONFIG } from "./aiPipeline";
import { CURRENT_BRIEF_VERSION, type SummaryResult } from "./cache";

// Reject briefs from earlier pipelines, including imported results.
export const BRIEF_SUMMARY_VERSION = CURRENT_BRIEF_VERSION;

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

// Only current, explicitly attributed AI briefs are accepted.
export function getAiBrief(summary: SummaryResult): string | undefined {
  return summary.briefSummaryVersion === BRIEF_SUMMARY_VERSION &&
    (summary.briefSummaryProvider === "gemini" ||
      summary.briefSummaryProvider === "alice") &&
    AI_CONFIG[summary.briefSummaryProvider].enabled
    ? summary.briefSummary?.trim() || undefined
    : undefined;
}

export function sanitizeAiBrief(summary: SummaryResult): SummaryResult {
  if (getAiBrief(summary)) return summary;
  return {
    ...summary,
    briefSummary: undefined,
    briefSummaryProvider: undefined,
    briefSummaryTranslated: undefined,
    briefSummaryLanguage: undefined,
    briefSummaryVersion: BRIEF_SUMMARY_VERSION,
  };
}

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
