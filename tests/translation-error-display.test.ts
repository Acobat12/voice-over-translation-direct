import { expect, test } from "bun:test";
import { getShortTranslationError } from "../src/core/translationErrorDisplay";
import ru from "../src/localization/locales/ru.json";
import type { Phrase } from "../src/types/localization";
import { toFlatObj } from "../src/utils/utils";

const phrases = toFlatObj(ru);
const format = (message: string) =>
  getShortTranslationError(message, (key: Phrase) => phrases[key]);

test("renders distinct short errors in Russian", () => {
  expect(format("Не удалось перевести видео — похоже, в нём нет речи")).toBe(
    "Нет речи",
  );
  expect(format("No speech was detected in the source video.")).toBe(
    "Нет речи",
  );
  expect(format(ru.VOTAudioNotDetected)).toBe("Нет аудио");
  expect(format(ru.VOTStartVideoForTranslation)).toBe("Запустите видео");
  expect(format(ru.VOTYouTubeSignInSuggested)).toBe("Войдите в YouTube");
  expect(format("TypeError: Failed to fetch")).toBe("Ошибка сети");
  expect(format("Request failed with HTTP 429")).toBe("Слишком много запросов");
  expect(format("Audio download wait timeout")).toBe("Время ожидания истекло");
  expect(format("Translated audio did not start")).toBe("Сбой воспроизведения");
  expect(format("Audio downloader. Stream ended without a last chunk")).toBe(
    "Сбой загрузки аудио",
  );
});

test("unknown diagnostics receive a generic label instead of appearing in the menu", () => {
  expect(
    format("Unexpected protobuf field 12. See console for the response."),
  ).toBe("Ошибка перевода");
});
