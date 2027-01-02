import { expect, test } from "bun:test";
import {
  getYouTubeAudioMetadata,
  isYouTubeTranslationRequestLanguage,
  selectYouTubeAudioTrack,
} from "../src/audioDownloader/strategies/youtubeAudioMetadata";
import { resolveDetectedLanguageForVideo } from "../src/core/videoManager";

const audio = (
  itag: number,
  bitrate: number,
  id?: string,
  isDefault = false,
) => ({
  itag,
  bitrate,
  mimeType: "audio/webm",
  ...(id ? { audioTrack: { id, audioIsDefault: isDefault } } : {}),
});

test("YouTube accepts auto as a translation request without treating it as a track language", () => {
  expect(isYouTubeTranslationRequestLanguage("auto")).toBe(true);
  expect(isYouTubeTranslationRequestLanguage("en-GB")).toBe(true);
  expect(isYouTubeTranslationRequestLanguage("pt")).toBe(false);
});

test("auto chooses a supported audio-only track from formats without captions or unique itags", () => {
  const unsupported = audio(249, 30_000, "pt.4", true);
  const english = audio(249, 49_000, "en.3");
  const larger = audio(251, 100_000, "en.3");
  const selected = selectYouTubeAudioTrack([unsupported, english, larger], {
    requestedLanguage: "auto",
    originalLanguage: "pt",
  });
  expect(selected?.format).toBe(english);
  expect(selected?.formats).toEqual([english, larger]);
  expect(selected?.trackId).toBe("en.3");
  expect(selected?.language).toBe("en");
});

test("auto prefers the playable default and explicit language selects the matching track", () => {
  const french = audio(249, 25_000, "fr.3");
  const english = audio(249, 48_000, "en.4", true);
  const formats = [french, english];
  expect(
    selectYouTubeAudioTrack(formats, { requestedLanguage: "auto" })?.format,
  ).toBe(english);
  expect(
    selectYouTubeAudioTrack(formats, { requestedLanguage: "fr-FR" })?.format,
  ).toBe(french);
  expect(
    selectYouTubeAudioTrack(formats, { requestedLanguage: "de" }),
  ).toBeUndefined();
});

test("auto can use the sole unlabelled audio track while preserving language autodetection", () => {
  const smallest = audio(249, 35_000);
  const larger = audio(251, 100_000);
  const formats = [larger, { ...smallest, mimeType: "video/mp4" }, smallest];
  const selected = selectYouTubeAudioTrack(formats, {
    requestedLanguage: "auto",
    originalLanguage: "und",
  });
  expect(selected?.format).toBe(smallest);
  expect(selected?.language).toBeUndefined();
  expect(
    selectYouTubeAudioTrack(formats, { requestedLanguage: "fr" }),
  ).toBeUndefined();
  expect(
    selectYouTubeAudioTrack(formats, {
      requestedLanguage: "auto",
      originalLanguage: "pt",
    }),
  ).toBeUndefined();
});

test("auto recognizes a language from format metadata when the player omits track IDs", () => {
  const serialOne = { ...audio(249, 32_000), languageCode: "pt-BR" };
  const serialTwo = { ...audio(249, 48_000), languageCode: "es-419" };
  const selected = selectYouTubeAudioTrack([serialOne, serialTwo], {
    requestedLanguage: "auto",
  });
  expect(selected?.format).toBe(serialTwo);
  expect(selected?.formats).toEqual([serialTwo]);
  expect(selected?.language).toBe("es");
});

test("current player metadata discovers alternate audio on a mobile response without caption tracks", () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      querySelectorAll: () => [
        {
          getPlayerResponse: () => ({
            videoDetails: { videoId: "fixture" },
            streamingData: {
              adaptiveFormats: [
                audio(249, 30_000, "pt.4", true),
                audio(249, 45_000, "en.3"),
              ],
            },
          }),
        },
      ],
    },
  });
  try {
    expect(getYouTubeAudioMetadata("fixture")).toMatchObject({
      originalLanguage: "pt",
      language: "en",
      trackId: "en.3",
      usingAlternative: true,
    });
    expect(getYouTubeAudioMetadata("oldVideo")).toBeUndefined();
  } finally {
    if (old) Object.defineProperty(globalThis, "document", old);
    else Reflect.deleteProperty(globalThis, "document");
  }
});

test("YouTube auto follows the active audio track and ignores localized text or a different video", async () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "document");
  let trackId = "fr.3";
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      querySelectorAll: () => [
        {
          getPlayerResponse: () => {
            throw new Error("Player is being replaced");
          },
        },
        {
          getAudioTrack: () => ({ getLanguageInfo: () => ({ id: trackId }) }),
          getPlayerResponse: () => ({
            videoDetails: { videoId: "active-audio" },
            streamingData: {
              adaptiveFormats: [
                audio(249, 30_000, "en.4", true),
                audio(249, 45_000, "fr.3"),
                audio(249, 50_000, "es.3"),
              ],
            },
          }),
        },
      ],
    },
  });
  const options = {
    isStream: false,
    host: "youtube",
    videoId: "active-audio",
    possibleLanguage: "ru",
    title: "Русский перевод заголовка видеоролика",
    allowTextLanguageDetection: true,
    detectLanguage: async () => {
      throw new Error("The title must not be sent");
    },
  };
  try {
    expect(await resolveDetectedLanguageForVideo(options)).toEqual({
      detectedLanguage: "fr",
    });
    trackId = "es-419";
    expect(getYouTubeAudioMetadata(options.videoId)).toMatchObject({
      language: "es",
      trackId: "es.3",
    });
    expect(
      await resolveDetectedLanguageForVideo({ ...options, videoId: "other" }),
    ).toEqual({
      detectedLanguage: "auto",
    });
    expect(
      await resolveDetectedLanguageForVideo({
        ...options,
        userOverrideLanguage: "de",
      }),
    ).toEqual({
      detectedLanguage: "de",
    });
  } finally {
    if (old) Object.defineProperty(globalThis, "document", old);
    else Reflect.deleteProperty(globalThis, "document");
  }
});
