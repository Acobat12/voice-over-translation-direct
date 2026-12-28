import type { SummaryResult } from "./cache";

/** Export only the source material, in timeline order. */
export function formatSummaryChapters(summary: SummaryResult): string {
  const clean = (text: string) => text.replace(/\s+/gu, " ").trim();
  const sections: string[] = [];
  if (summary.title.trim()) sections.push(clean(summary.title));

  const chapterTheses = new Set(
    summary.keypoints.flatMap(({ theses }) => theses.map(clean)),
  );
  const overview = summary.overallTheses
    .map(clean)
    .filter((text) => text && !chapterTheses.has(text));
  if (overview.length) sections.push(overview.join("\n"));

  for (const chapter of summary.keypoints) {
    const section = [clean(chapter.title), ...chapter.theses.map(clean)].filter(
      Boolean,
    );
    if (section.length) sections.push(section.join("\n"));
  }
  return sections.join("\n\n");
}
