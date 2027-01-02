import { expect, test } from "bun:test";
import {
  type AutoTranslationOutcome,
  TranslationOrchestrator,
} from "../src/core/translationOrchestrator";
import { localizationProvider } from "../src/localization/localizationProvider";
import type { Status } from "../src/types/components/votRail";

async function loadUIManager() {
  const mockedGlobals = {
    document: {
      documentElement: { hasAttribute: () => true },
      createTreeWalker: () => ({}),
    },
    location: new URL("https://www.youtube.com/shorts/fixture"),
    MutationObserver: class {},
    __votKeyboardNavInitialized: true,
  };
  const originals = Object.keys(mockedGlobals).map((key) => ({
    key,
    descriptor: Object.getOwnPropertyDescriptor(globalThis, key),
  }));
  for (const [key, value] of Object.entries(mockedGlobals)) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  try {
    return (await import("../src/ui/manager")).UIManager;
  } finally {
    for (const { key, descriptor } of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test("auto waits for audio, leaves a terminal server error visible, and still allows manual retry", async () => {
  const UIManager = await loadUIManager();
  const videoData = {
    videoId: "fixture",
    isStream: false,
    detectedLanguage: "auto",
    responseLanguage: "ru",
  };
  const rendered: Array<{ status: Status; message: string }> = [];
  const button = {
    status: "none" as Status,
    loading: false,
    setText(message: string) {
      rendered.push({ status: this.status, message });
    },
  };
  const serverError = "Не удалось перевести видео — похоже, в нём нет речи";
  let audioReady = false;
  let requestCount = 0;
  let firstPlay = true;
  const handler = {
    videoData,
    site: { host: "youtube" },
    translateFromLang: "auto",
    hasActiveSource: () => false,
    isAwaitingAutoplayRecovery: () => false,
    syncSourceAudioAvailabilityUi: () => ({ ready: audioReady }),
    videoValidator: async () => {},
    videoManager: { ensureDetectedLanguageForTranslation: async () => {} },
    translationHandler: { cancelYouTubeReprocess: () => {} },
    primePlaybackByGesture: async () => {},
    translateFunc: async () => {
      requestCount++;
      // The translation handler reports the server rejection in the menu and resolves.
      ui.transformBtn("error", serverError);
    },
  };
  const ui = new UIManager({
    videoHandler: handler,
  } as unknown as ConstructorParameters<typeof UIManager>[0]);
  ui.votOverlayView = {
    isInitialized: () => true,
    votButton: button,
    votButtonTooltip: { setContent: () => {} },
    syncVoiceModeUi: () => {},
  } as unknown as typeof ui.votOverlayView;
  const orchestrator = new TranslationOrchestrator({
    isFirstPlay: () => firstPlay,
    setFirstPlay: (next) => {
      firstPlay = next;
    },
    isAutoTranslateEnabled: () => true,
    getVideoId: () => videoData.videoId,
    scheduleAutoTranslate: () => ui.startAutomaticTranslation(),
  });

  await orchestrator.runAutoTranslationIfEligible();
  expect(requestCount).toBe(0);
  expect(firstPlay).toBe(true);

  audioReady = true;
  for (let tick = 0; tick < 4; tick++) {
    await orchestrator.runAutoTranslationIfEligible();
  }
  expect(requestCount).toBe(1);
  expect(firstPlay).toBe(false);
  expect(rendered).toEqual([
    {
      status: "error",
      message: localizationProvider.get("translationErrors.noSpeech"),
    },
  ]);
  expect(button.loading).toBe(false);

  await ui.handleTranslationBtnClick();
  expect(requestCount).toBe(2);

  const pending = localizationProvider.get("translationTakeFewMinutes");
  ui.transformBtn("error", pending, { preserveText: true });
  expect(rendered.at(-1)?.message).toBe(pending);
  expect(button.loading).toBe(true);

  const notice = localizationProvider.get("restoreTranslationUnchanged");
  ui.transformBtn("error", notice, { preserveText: true });
  expect(rendered.at(-1)?.message).toBe(notice);
  expect(button.loading).toBe(false);
});

test("a delayed result for the previous video cannot stop auto-translation on the next video", async () => {
  const oldAttempt = Promise.withResolvers<AutoTranslationOutcome>();
  let firstPlay = true;
  let videoId = "old";
  const attempts: string[] = [];
  const orchestrator = new TranslationOrchestrator({
    isFirstPlay: () => firstPlay,
    setFirstPlay: (next) => {
      firstPlay = next;
    },
    isAutoTranslateEnabled: () => true,
    getVideoId: () => videoId,
    scheduleAutoTranslate: async () => {
      attempts.push(videoId);
      return videoId === "old" ? await oldAttempt.promise : "handled";
    },
  });

  const oldRun = orchestrator.runAutoTranslationIfEligible();
  await orchestrator.runAutoTranslationIfEligible();
  expect(attempts).toEqual(["old"]);

  videoId = "new";
  orchestrator.reset();
  oldAttempt.resolve("handled");
  await oldRun;
  expect(firstPlay).toBe(true);

  await orchestrator.runAutoTranslationIfEligible();
  expect(attempts).toEqual(["old", "new"]);
  expect(firstPlay).toBe(false);
});
