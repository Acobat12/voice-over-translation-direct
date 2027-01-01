import { expect, test } from "bun:test";
import {
  buildGeminiYouTubePrompt,
  extractYouTubeUrlVideoId,
  parseGeminiYouTubeSummary,
} from "../src/summarizer/geminiYouTube";

const videoId = "bQCCfqln1Iw";
const response = {
  status: "ok",
  videoId,
  title: "Заголовок видео",
  brief: "Краткий пересказ.\n\nСвязный итог.",
  overview: ["Раз", "Два", "Три", "Четыре", "Пять", "Шесть"],
  chapters: [
    { timecode: "[00:00]", title: "Начало", theses: ["Вводный тезис."] },
    { timecode: "31:02", title: "Основная часть", theses: ["Главный тезис."] },
    { timecode: "1:13:00", title: "Итог", theses: ["Заключительный тезис."] },
  ],
};

test("the direct route accepts video URLs on YouTube hosts only", () => {
  for (const url of [
    `https://www.youtube.com/watch?list=foo&v=${videoId}&t=20`,
    `https://m.youtube.com/shorts/${videoId}`,
    `https://youtu.be/${videoId}?si=tracking`,
    `https://www.youtube-nocookie.com/embed/${videoId}`,
  ]) {
    expect(extractYouTubeUrlVideoId(url)).toBe(videoId);
  }
  for (const url of [
    videoId,
    `https://example.test/https://www.youtube.com/watch?v=${videoId}`,
    `https://notyoutube.com/watch?v=${videoId}`,
    `https://youtube.com.example.test/watch?v=${videoId}`,
    `ftp://www.youtube.com/watch?v=${videoId}`,
  ]) {
    expect(extractYouTubeUrlVideoId(url)).toBeNull();
  }
  expect(buildGeminiYouTubePrompt(videoId, 1200).split("\n")[0]).toBe(
    `https://www.youtube.com/watch?v=${videoId}`,
  );
});

test("Gemini can return all sections with seekable timestamps beyond one hour", () => {
  const parsed = parseGeminiYouTubeSummary(
    JSON.stringify(response),
    videoId,
    4700,
  );
  expect(parsed?.brief).toBe("Краткий пересказ. Связный итог.");
  expect(parsed?.overview).toHaveLength(6);
  expect(
    parsed?.chapters.map(({ startTime, timecode }) => [startTime, timecode]),
  ).toEqual([
    [0, "00:00"],
    [1862, "31:02"],
    [4380, "01:13:00"],
  ]);
});

test("unavailable, incomplete or invalid responses fall through to subtitles", () => {
  const times = (first: string, last: string) => [
    { ...response.chapters[0], timecode: first },
    { ...response.chapters[1], timecode: last },
  ];
  for (const data of [
    { status: "unavailable" },
    { ...response, videoId: "EWG_xdR0_Vw" },
    { ...response, overview: [] },
    { ...response, chapters: times("00:00", "03:49") },
    { ...response, chapters: times("01:13:00", "01:13:00") },
    { ...response, chapters: times("00:00", "02:00:00") },
    { ...response, chapters: times("00:00", "01:13:99") },
  ]) {
    expect(
      parseGeminiYouTubeSummary(JSON.stringify(data), videoId, 4700),
    ).toBeNull();
  }
});
