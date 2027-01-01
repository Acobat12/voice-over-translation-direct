import { expect, test } from "bun:test";
import { mapReduceVideo } from "../src/summarizer/geminiMapReduce";

test("maps the full original track before reducing, even when the final overview is omitted", async () => {
  const cues = Array.from({ length: 270 }, (_, index) => ({
    startSec: index * 5.5 + 0.125,
    text: `Original caption ${index + 1}: ${"the story develops and the evidence is reviewed ".repeat(2)}`,
  }));
  const requests: string[] = [];
  const sentCues: number[] = [];
  const result = await mapReduceVideo(
    {
      cues,
      text: cues.map((cue) => cue.text).join("\n"),
      language: "en",
      isAsr: false,
    },
    {
      provider: "gemini",
      maxBriefChars: 800,
      videoDurationSec: 1498,
      signal: new AbortController().signal,
      send: async (prompt) => {
        requests.push(prompt);
        expect(new TextEncoder().encode(prompt).length).toBeLessThanOrEqual(
          10_000,
        );
        const ids = [
          ...prompt.matchAll(/^\[(\d+)\] \S+ Original caption \d+:/gmu),
        ].map((match) => Number(match[1]));
        if (!ids.length) {
          expect(prompt).toContain("Заметки до реплики 270.");
          expect(sentCues).toHaveLength(cues.length);
          return JSON.stringify({ brief: "Краткий пересказ всего видео." });
        }
        sentCues.push(...ids);
        const last = ids.at(-1);
        return JSON.stringify({
          notes: `Заметки до реплики ${last}.`,
          chapters: [
            { cue: last, title: `Глава ${last}`, theses: [`Факт ${last}`] },
          ],
        });
      },
    },
  );
  expect(requests.length).toBeGreaterThan(2);
  expect(sentCues).toEqual(cues.map((_, index) => index + 1));
  expect(result.chapters.at(-1)?.startTime).toBe(cues.at(-1)?.startSec);
  expect(result.chapters.at(-1)?.timecode).toBe("24:39");
  expect(result.overview).toContain("Факт 270");
});

test("rejects unknown cues and keeps different topics that start in the same displayed second", async () => {
  const cues = [
    { startSec: 0.1, text: "First topic in the opening of the video." },
    { startSec: 0.8, text: "Second topic that starts in the same second." },
    {
      startSec: 7.25,
      text: "A distinct conclusion after the first two topics.",
    },
  ];
  let mapAttempts = 0;
  const result = await mapReduceVideo(
    {
      cues,
      text: cues.map((cue) => cue.text).join("\n"),
      language: "en",
      isAsr: false,
    },
    {
      provider: "alice",
      maxBriefChars: 500,
      signal: new AbortController().signal,
      send: async (prompt) => {
        if (!prompt.includes(cues[0].text)) {
          return '\x60\x60\x60json\n{"brief":"Пересказ.","overview":["Вывод"]}\n\x60\x60\x60';
        }
        const ids = ++mapAttempts === 1 ? [1, 200, 3] : [1, 2, 3];
        return JSON.stringify({
          notes: "В видео рассмотрены разные темы.",
          chapters: ids.map((cue) => ({
            cue,
            title: `Тема ${cue}`,
            theses: [`Факт ${cue}`],
          })),
        });
      },
    },
  );
  expect(mapAttempts).toBe(2);
  expect(result.chapters.map(({ title }) => title)).toEqual([
    "Тема 1",
    "Тема 2",
    "Тема 3",
  ]);
  expect(
    result.chapters.map(({ startTime, timecode }) => [startTime, timecode]),
  ).toEqual([
    [0.1, "00:00"],
    [null, ""],
    [7.25, "00:07"],
  ]);
  expect(result.overview).toEqual(["Вывод"]);
});
