/** Transcript-first pipeline helpers. Never cap the total transcript length. */
import type { TimedTranscriptCue } from "./transcript";

export type ContextParagraph = {
  startSec: number;
  text: string;
};

export type ContextBlock = {
  text: string;
  paragraphs: Array<ContextParagraph & { charStart: number; charEnd: number }>;
  startSec: number;
};

/** Split on sentence/word boundaries, with a hard Unicode-safe fallback. */
export function splitContextText(text: string, limit: number): string[] {
  const pieces: string[] = [];
  let remaining = text.trim();
  if (!Number.isInteger(limit) || limit < 2)
    throw new RangeError("Invalid text limit");
  while (remaining.length > limit) {
    const prefix = remaining.slice(0, limit + 1);
    const sentence =
      [...prefix.matchAll(/[.!?。！？](?:\s|$)/gu)]
        .map((m) => (m.index ?? 0) + 1)
        .filter((i) => i <= limit)
        .pop() ?? 0;
    const space = prefix.lastIndexOf(" ", limit);
    let cut =
      sentence >= limit * 0.55
        ? sentence
        : space >= limit * 0.55
          ? space
          : limit;
    // Do not divide a UTF-16 surrogate pair.
    if (/[\uD800-\uDBFF]/.test(remaining[cut - 1])) cut -= 1;
    pieces.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trimStart();
  }
  if (remaining) pieces.push(remaining);
  return pieces.filter(Boolean);
}

/** Consecutive cues become coherent paragraphs; timestamps stay out of translator text. */
export function buildContextParagraphs(
  text: string,
  cues?: readonly TimedTranscriptCue[],
  limit = 480,
): ContextParagraph[] {
  if (!cues?.length) {
    return splitContextText(text, limit).map((t) => ({ text: t, startSec: 0 }));
  }
  const paragraphs: ContextParagraph[] = [];
  let current = "";
  let startSec = 0;
  const flush = () => {
    if (current) paragraphs.push({ text: current, startSec });
    current = "";
  };
  for (const cue of cues) {
    for (const piece of splitContextText(cue.text, limit)) {
      if (
        current &&
        (current.length + piece.length + 1 > limit ||
          cue.startSec - startSec >= 45)
      )
        flush();
      if (!current) startSec = cue.startSec;
      current = current ? `${current} ${piece}` : piece;
    }
  }
  flush();
  return paragraphs;
}

/** Repack after translation, because target-language text can grow. */
export function packContextBlocks(
  paragraphs: readonly ContextParagraph[],
  maxChars = 24_000,
  maxSpanSec = Infinity,
): ContextBlock[] {
  const blocks: ContextBlock[] = [];
  let timed: ContextBlock["paragraphs"] = [];
  let length = 0;
  const flush = () => {
    if (!timed.length) return;
    blocks.push({
      text: timed.map((p) => p.text).join("\n\n"),
      paragraphs: timed,
      startSec: timed[0].startSec,
    });
    timed = [];
    length = 0;
  };
  for (const p of paragraphs) {
    for (const text of splitContextText(p.text, maxChars)) {
      if (
        timed.length &&
        (length + 2 + text.length > maxChars ||
          p.startSec - timed[0].startSec >= maxSpanSec)
      )
        flush();
      const charStart = length + (timed.length ? 2 : 0);
      length = charStart + text.length;
      timed.push({ text, startSec: p.startSec, charStart, charEnd: length });
    }
  }
  flush();
  return blocks;
}
