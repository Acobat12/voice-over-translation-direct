import { expect, test } from "bun:test";
import { VideoTranslationStatus } from "@vot.js/core/types/yandex";
import type { VideoHandler } from "../src";
import {
  getYouTubeAudioMetadata,
  isYouTubeTranslationRequestLanguage,
  selectYouTubeAudioTrack,
} from "../src/audioDownloader/strategies/youtubeAudioMetadata";
import { VOTTranslationHandler } from "../src/core/translationHandler";
import {
  resolveDetectedLanguageForVideo,
  VOTVideoManager,
} from "../src/core/videoManager";
import { localizationProvider } from "../src/localization/localizationProvider";
import {
  refreshTranslationAudio,
  translateFunc,
} from "../src/videoHandler/modules/translation";
import { resolveTranslationSourceLanguage } from "../src/videoHandler/modules/translationShared";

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
      await resolveDetectedLanguageForVideo({
        ...options,
        videoId: "other",
        possibleLanguage: undefined,
      }),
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

test("falls back to the current YouTube helper or a single original ASR language", async () => {
  const savedDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    value: { querySelectorAll: () => [] },
    configurable: true,
  });
  try {
    const asr = {
      source: "youtube",
      format: "json" as const,
      language: "de-DE",
      url: "https://subtitles.example/fixture",
      isAutoGenerated: true,
    };
    const options = {
      host: "youtube",
      isStream: false,
      videoId: "fixture-helper",
      possibleLanguage: "es-419",
      title: "Локализованное название этого видеоролика",
      allowTextLanguageDetection: true,
      detectLanguage: async () => {
        throw new Error("Do not use the localized title");
      },
      subtitles: [
        asr,
        { ...asr, language: "ru", translatedFromLanguage: "de" },
      ],
    };
    expect(await resolveDetectedLanguageForVideo(options)).toEqual({
      detectedLanguage: "es",
    });
    expect(
      await resolveDetectedLanguageForVideo({
        ...options,
        possibleLanguage: "auto",
      }),
    ).toEqual({ detectedLanguage: "de" });
    expect(
      await resolveDetectedLanguageForVideo({
        ...options,
        possibleLanguage: "auto",
        subtitles: [...options.subtitles, { ...asr, language: "fr" }],
      }),
    ).toEqual({ detectedLanguage: "auto" });
  } finally {
    if (savedDocument)
      Object.defineProperty(globalThis, "document", savedDocument);
    else Reflect.deleteProperty(globalThis, "document");
  }
});

test("reads the Firefox player track when only playback data identifies the current video", () => {
  const savedDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    value: {
      querySelectorAll: () => [
        {
          wrappedJSObject: {
            getVideoData: () => ({ video_id: "firefox-video" }),
            getAudioTrack: () => ({ getLanguageInfo: () => ({ id: "en.4" }) }),
          },
        },
      ],
    },
    configurable: true,
  });
  try {
    expect(getYouTubeAudioMetadata("firefox-video")).toMatchObject({
      language: "en",
      trackId: "en.4",
    });
    expect(getYouTubeAudioMetadata("other")).toBeUndefined();
  } finally {
    if (savedDocument)
      Object.defineProperty(globalThis, "document", savedDocument);
    else Reflect.deleteProperty(globalThis, "document");
  }
});

test("a detected YouTube language reuses the finished translation while the selector stays automatic", async () => {
  const savedDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const savedLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "document", {
    value: { querySelectorAll: () => [] },
    configurable: true,
  });
  Object.defineProperty(globalThis, "location", {
    value: new URL("https://www.youtube.com/watch?v=finished-translation"),
    configurable: true,
  });
  const keys: string[] = [];
  const apiLanguages: string[] = [];
  const audioUrl = "https://audio.example/finished.mp3";
  const player = { src: "", hasLocalCache: false };
  const videoData = {
    videoId: "finished-translation",
    host: "youtube",
    url: "https://youtu.be/finished-translation",
    duration: 70,
    detectedLanguage: "en",
    responseLanguage: "ru",
    isStream: false,
  };
  const handler = {
    videoData,
    site: { host: "youtube" },
    translateFromLang: "auto",
    actionsGeneration: 1,
    lastTranslationVideoId: null,
    actionsAbortController: new AbortController(),
    audioPlayer: { player },
    uiManager: {
      votOverlayView: {
        votButton: { loading: false },
        isInitialized: () => false,
        syncVoiceModeUi: () => {},
      },
    },
    waitForPendingStopTranslate: async () => {},
    videoValidator: async () => {},
    getVideoVolume: () => 1,
    transformBtn: () => {},
    updateTranslationErrorMsg: async (error: unknown) => {
      throw error;
    },
    canUploadAudioForCurrentSite: () => true,
    getRequestLangForTranslation: (lang: string) => lang,
    isLivelyVoiceAllowed: () => false,
    isActionStale: () => false,
    hasActiveSource: () => Boolean(player.src),
    getTranslationCacheKey: (id: string, from: string, to: string) => {
      const key = `${id}_${from}_${to}`;
      keys.push(key);
      return key;
    },
    getSubtitlesCacheKey: () => "",
    getPreferredSubtitlesLanguage: () => "ru",
    cacheManager: { getSubtitles: () => undefined },
    updateTranslation: async (url: string) => {
      player.src = url;
    },
    scheduleTranslationRefresh: () => {},
    votClient: {
      translateVideo: async ({ requestLang }: { requestLang: string }) => {
        apiLanguages.push(requestLang);
        return {
          status: VideoTranslationStatus.FINISHED,
          translated: true,
          url: audioUrl,
          remainingTime: 0,
          translationId:
            requestLang === "auto"
              ? "explicit-server-detection-id"
              : "existing-english-id",
        };
      },
    },
  } as unknown as VideoHandler;
  handler.videoManager = new VOTVideoManager(handler);
  handler.translationHandler = new VOTTranslationHandler(handler);
  try {
    await translateFunc.call(handler, videoData.videoId, false, "auto", "ru");
    expect(apiLanguages).toEqual(["en"]);
    expect(keys).toEqual([
      "finished-translation_en_ru",
      "finished-translation_en_ru",
    ]);
    expect(handler.translateFromLang).toBe("auto");
    expect(handler.videoData?.detectedLanguage).toBe("en");
    expect(handler.videoManager.getYouTubeAutoLanguageLabel()).toContain(
      `(${localizationProvider.getLangLabel("en")})`,
    );
    expect(player.src).toBe(audioUrl);

    videoData.detectedLanguage = "de";
    await refreshTranslationAudio.call(handler);
    expect(apiLanguages).toEqual(["en", "en"]);

    const finishRestore = handler.translationHandler.enableYouTubeReprocessOnce(
      videoData.videoId,
      "ru",
      "auto-language",
    );
    try {
      await translateFunc.call(handler, videoData.videoId, false, "auto", "ru");
      expect(apiLanguages).toEqual(["en", "en", "auto"]);
    } finally {
      finishRestore();
    }
    expect(resolveTranslationSourceLanguage("auto", "auto", "youtube")).toBe(
      "auto",
    );
    expect(resolveTranslationSourceLanguage("fr", "en", "youtube")).toBe("fr");
  } finally {
    if (savedDocument)
      Object.defineProperty(globalThis, "document", savedDocument);
    else Reflect.deleteProperty(globalThis, "document");
    if (savedLocation)
      Object.defineProperty(globalThis, "location", savedLocation);
    else Reflect.deleteProperty(globalThis, "location");
  }
});
