import {
  actualCompatVersion,
  defaultAutoHideDelay,
  defaultAutoVolume,
  defaultDetectService,
  defaultTranslationService,
  defaultUmpBaseUrl,
  m3u8ProxyHost,
  proxyOnlyCountries,
  proxyWorkerHost,
} from "../../config/config";
import {
  deriveUmpOriginFromStorage,
  syncRuntimeUmpConfig,
} from "../../config/umpConfig";
import { isMobileYouTubeLikeSite } from "../../core/hostPolicies";
import type { VideoHandler } from "../../index";
import { VOTSummarizerController } from "../../summarizer/controller";
import type { LanguageSelectKey } from "../../types/components/select";
import debug from "../../utils/debug";
import { GM_fetch, isProxyOnlyExtension, isSupportGMXhr } from "../../utils/gm";
import { updateConfig, votStorage } from "../../utils/storage";
import { calculatedResLang } from "../../utils/utils";
import { countryCode, setCountryCode } from "../shared";

let countryCodeRequestInFlight: Promise<void> | null = null;

async function ensureCountryCode(): Promise<void> {
  if (countryCode) {
    return;
  }

  countryCodeRequestInFlight ??= (async () => {
    try {
      const response = await GM_fetch(
        "https://cloudflare-dns.com/cdn-cgi/trace",
        {
          timeout: 7000,
        },
      );
      const trace = await response.text();
      const loc = trace.split("\n").find((line) => line.startsWith("loc="));
      setCountryCode(loc?.slice(4, 6).toUpperCase());
    } catch (err) {
      console.error("[FORK] Error getting country:", err);
    }
  })().finally(() => {
    countryCodeRequestInFlight = null;
  });

  await countryCodeRequestInFlight;
}

export async function init(this: VideoHandler) {
  if (this.initialized) return;

  const audioContextSupported = this.isAudioContextSupported;

  // Retrieve settings from storage.
  this.data = await votStorage.getValues({
    autoTranslate: false,
    autoSubtitles: false,
    dontTranslateLanguages: [calculatedResLang],
    enabledDontTranslateLanguages: true,
    enabledAutoVolume: true,
    enabledSmartDucking: true,
    autoVolume: defaultAutoVolume,
    buttonPos: "default",
    showVideoSlider: true,
    syncVolume: false,
    downloadWithName: isSupportGMXhr,
    sendNotifyOnComplete: false,
    subtitlesMaxLength: 300,
    subtitlesSmartLayout: true,
    highlightWords: true,
    subtitlesFontSize: 20,
    subtitlesFontFamily: "default-sans",
    subtitlesOpacity: 20,
    subtitlesDownloadFormat: "srt",
    responseLanguage: calculatedResLang,
    defaultVolume: 100,
    onlyBypassMediaCSP: audioContextSupported,
    newAudioPlayer: audioContextSupported,
    showPiPButton: false,
    translateAPIErrors: true,
    translationService: defaultTranslationService,
    detectService: defaultDetectService,
    translationHotkey: null,
    subtitlesHotkey: null,
    m3u8ProxyHost,
    proxyWorkerHost,
    umpBaseUrl: "",
    proxyServerPreset: "builtin",
    translateProxyEnabled: 0,
    translateProxyEnabledDefault: true,
    audioBooster: false,
    useLivelyVoice: false,
    autoHideButtonDelay: defaultAutoHideDelay,
    // Audio download now uses direct network requests (GM_fetch/GM_xmlhttpRequest).
    useAudioDownload: isSupportGMXhr,
    compatVersion: "",
    account: {},
    localeHash: "",
    localeUpdatedAt: 0,
  });
  if (this.data.compatVersion !== actualCompatVersion) {
    this.data = await updateConfig(this.data);
    await votStorage.set("compatVersion", actualCompatVersion);
  }

  if (!this.data.umpBaseUrl?.trim()) {
    this.data.umpBaseUrl =
      deriveUmpOriginFromStorage(this.data) ?? defaultUmpBaseUrl;
    await votStorage.set("umpBaseUrl", this.data.umpBaseUrl);
  }

  try {
    if (
      calculatedResLang === "en" &&
      this.data?.enabledDontTranslateLanguages &&
      Array.isArray(this.data?.dontTranslateLanguages) &&
      this.data.dontTranslateLanguages.length === 1 &&
      this.data.dontTranslateLanguages[0] === "en" &&
      typeof this.data.responseLanguage === "string" &&
      this.data.responseLanguage !== "en"
    ) {
      const responseLang = this.data.responseLanguage as LanguageSelectKey;
      this.data.dontTranslateLanguages = [responseLang];
      await votStorage.set(
        "dontTranslateLanguages",
        this.data.dontTranslateLanguages,
      );
    }
  } catch {
    // Ignore migration errors
  }

  this.uiManager.data = this.data;
  syncRuntimeUmpConfig(this.data);
  // Translation volume starts from the user's saved default volume.
  console.log("[FORK] data from db:", this.data);

  // Enable translate proxy if extension isn't compatible with GM_xmlhttpRequest
  if (!this.data.translateProxyEnabled && isProxyOnlyExtension) {
    this.data.translateProxyEnabled = 1;
  }

  // Determine country for proxy purposes
  await ensureCountryCode();

  if (
    countryCode &&
    proxyOnlyCountries.includes(countryCode) &&
    this.data.translateProxyEnabledDefault
  ) {
    this.data.translateProxyEnabled = 2;
  }

  debug.log(
    "translateProxyEnabled",
    this.data.translateProxyEnabled,
    this.data.translateProxyEnabledDefault,
  );
  debug.log("Extension compatibility passed...");

  await this.initVOTClient();

  // Initialize UI elements and events.
  this.uiManager.initUI();
  this.uiManager.initUIEvents();
  if (!this.summarizerController) {
    this.summarizerController = new VOTSummarizerController(this);
  }
  this.summarizerController.init();

  if (isMobileYouTubeLikeSite(this.site)) {
    // Mobile/music YouTube does not have a reliable hover lifecycle, so keep
    // the widget discoverable immediately after UI bootstrap, then arm the
    // normal idle auto-hide timer.
    this.uiManager.votOverlayView?.updateButtonOpacity(1);
    if (this.uiManager.votOverlayView?.votButton?.container) {
      this.uiManager.votOverlayView.votButton.container.hidden = false;
    }
    this.overlayVisibility?.queueAutoHide();
  }

  this.translateToLang = this.data.responseLanguage ?? "ru";
  this.initExtraEvents();

  if (this.site.host === "custom") {
    this.overlayVisibility?.queueAutoHide();
  }

  this.initialized = true;
}
