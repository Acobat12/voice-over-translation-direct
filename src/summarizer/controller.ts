/**
 * VOT Video Summarizer Controller.
 * Coordinates VOTRail's summary button, YouTube's native action bar button,
 * SummaryDrawerPanel, SPA video changes, fullscreen mount changes, seeking,
 * and universal target language resolution across ALL 60+ languages:
 *  1) User's explicit language selection in the summary drawer (if overridden)
 *  2) Active VOT subtitle track language (can be any of 100+ languages!)
 *  3) VOT menu / UI language when it differs from the 3 voice-TTS languages
 *     (e.g. German, Ukrainian, Turkish, Spanish, Chinese, etc.)
 *  4) Selected VOT voice translation target language (ru / en / kk)
 *  5) Browser language (`navigator.language`)
 */

import { dispatchGoogleDriveBridgeSync } from "../core/google-drive-bridge";
import type { VideoHandler } from "../index";
import { localizationProvider } from "../localization/localizationProvider";
import type { CacheSubtitle } from "../types/core/cacheManager";
import { isAbortError } from "../utils/errors";
import { isIframe } from "../utils/iframeConnector";
import { isMobileYouTubePage } from "../utils/pageContext";
import { fetchSubtitlesForSummary } from "../videoHandler/modules/subtitles";
import { MAX_ALICE_HAR_BYTES } from "./aliceBrief";
import type { SummaryResult } from "./cache";
import {
  extractYouTubeVideoId,
  type SummaryProgress,
  sharedVideoSummarizer,
  type YandexVideoSummarizer,
} from "./client";
import {
  ensureSummaryLocaleStrings,
  getSummaryLocaleStrings,
  normalizeTargetSummaryLang,
} from "./i18n";
import {
  countNeuroResponses,
  type NeuroDiagnosticAction,
  type NeuroDiagnosticView,
  neuroDiagnosticsEnabled,
  saveNeuroResponses,
} from "./neuroDiagnostics";
import { SummaryDrawerPanel } from "./panel";
import {
  createYouTubeActionSummaryButton,
  injectYouTubeActionSummaryButton,
  type YouTubeSummaryButtonHandle,
} from "./youtubeActionButton";

const SUMMARY_CUSTOM_LANG_STORAGE_KEY = "vot_summary_custom_lang_v1";

export type BridgedSummaryViewMode = "empty" | "loading" | "summary" | "error";

export type BridgedSummarySnapshot = {
  railState: "off" | "loading" | "on";
  buttonLabel: string;
  open: boolean;
  language: string;
  viewMode: BridgedSummaryViewMode;
  loadingProgress?: Partial<SummaryProgress>;
  summaryData?: SummaryResult | null;
  errorMessage?: string | null;
  neuroDiagnostics?: NeuroDiagnosticView;
};

function extractGoogleDriveDocIdFromUrl(rawUrl: string): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(
      rawUrl,
      globalThis.location?.href || "https://drive.google.com",
    );
    const fromQuery = parsed.searchParams.get("docid")?.trim();
    if (fromQuery) return fromQuery;
    const fromPath = /\/file\/d\/([A-Za-z0-9_-]{10,})/i
      .exec(parsed.pathname)?.[1]
      ?.trim();
    if (fromPath) return fromPath;
  } catch {
    // Fallback regex below.
  }
  const match =
    /[?&]docid=([A-Za-z0-9_-]{10,})/i.exec(rawUrl) ||
    /\/file\/d\/([A-Za-z0-9_-]{10,})/i.exec(rawUrl);
  return match?.[1]?.trim() || null;
}

export class VOTSummarizerController {
  private readonly videoHandler: VideoHandler;
  private readonly summarizer: YandexVideoSummarizer;
  private panel: SummaryDrawerPanel | null = null;
  private ytActionBtn: YouTubeSummaryButtonHandle | null = null;
  private ytMutationObserver: MutationObserver | null = null;
  private ytInjectTimer: ReturnType<typeof setTimeout> | null = null;
  private requestAbortController: AbortController | null = null;
  private activeVideoKey = "";
  private activeSummaryLang = "en";
  private manualLanguageOverride: string | null = null;
  private isLoading = false;
  private isSummaryReady = false;
  private bridgedOpen = false;
  private bridgedViewMode: BridgedSummaryViewMode = "empty";
  private lastLoadingProgress: Partial<SummaryProgress> = {};
  private lastSummaryData: SummaryResult | null = null;
  private lastErrorMessage: string | null = null;
  private reduceAbortController: AbortController | null = null;
  private aliceImportController: AbortController | null = null;
  private neuroDiagnosticMessage = "";
  private currentButtonLabel = "Summary (YandexGPT)";
  private destroyed = false;

  private readonly onYouTubeNavigate = () => {
    this.syncForVideoChange();
    this.scheduleYouTubeActionButtonInjection();
  };

  constructor(
    videoHandler: VideoHandler,
    summarizer: YandexVideoSummarizer = sharedVideoSummarizer,
  ) {
    this.videoHandler = videoHandler;
    this.summarizer = summarizer;
    try {
      const savedOverride = globalThis.localStorage?.getItem(
        SUMMARY_CUSTOM_LANG_STORAGE_KEY,
      );
      if (savedOverride?.trim()) {
        this.manualLanguageOverride = normalizeTargetSummaryLang(savedOverride);
      }
    } catch {
      // Ignore storage access errors.
    }
  }

  init(): void {
    if (this.destroyed) return;
    this.activeSummaryLang = this.resolveTargetSummaryLanguage();
    if (this.shouldMountYouTubeActionBarButton()) {
      this.setupYouTubeActionBarObserver();
    }
    this.syncLocalizedUiLabels();
    this.syncForVideoChange();
  }

  private getActiveSubtitleLanguage(): string | null {
    const overlayView = this.videoHandler.uiManager?.votOverlayView;
    const selectedValues = overlayView?.subtitlesSelect?.selectedValues;
    const selectedValue = selectedValues
      ? Array.from(selectedValues)[0]
      : undefined;
    if (!selectedValue || selectedValue === "disabled") {
      return null;
    }
    const idx = Number.parseInt(selectedValue, 10);
    if (!Number.isInteger(idx) || idx < 0) {
      return null;
    }
    const track = this.videoHandler.subtitles?.[idx] as
      | { language?: string }
      | undefined;
    if (track?.language && track.language !== "auto") {
      return normalizeTargetSummaryLang(track.language);
    }
    return null;
  }

  /**
   * Resolves the best target language for the summary without hardcoding Russian:
   * - Explicit language chosen in the drawer header selector (if set)
   * - Currently enabled VOT subtitle track language (supports any language!)
   * - VOT Menu/UI language if the user explicitly set a non-TTS locale (e.g. `de`, `uk`, `tr`, `es`, `zh`)
   * - VOT target voice translation language (`responseLanguage` / `translateToLang`)
   * - Browser UI language (`navigator.language`)
   */
  resolveTargetSummaryLanguage(): string {
    if (this.manualLanguageOverride) {
      return this.manualLanguageOverride;
    }

    const activeSubtitleLang = this.getActiveSubtitleLanguage();
    if (activeSubtitleLang) {
      return activeSubtitleLang;
    }

    const voiceTarget =
      this.videoHandler.data?.responseLanguage ||
      this.videoHandler.videoData?.responseLanguage ||
      this.videoHandler.translateToLang;

    // If the user explicitly overrode VOT's Menu Language in settings (e.g. German,
    // Ukrainian, French, Spanish, Turkish) while voice TTS only offers ru/en/kk,
    // honor their chosen menu language unless they actively switched voice target!
    const menuOverride = localizationProvider.langOverride;
    if (
      menuOverride &&
      menuOverride !== "auto" &&
      (!voiceTarget || voiceTarget === "en")
    ) {
      return normalizeTargetSummaryLang(menuOverride);
    }

    if (voiceTarget) {
      return normalizeTargetSummaryLang(String(voiceTarget));
    }

    if (localizationProvider.lang) {
      return normalizeTargetSummaryLang(localizationProvider.lang);
    }

    return normalizeTargetSummaryLang(globalThis.navigator?.language || "en");
  }

  private clearManualLanguageOverride(): void {
    this.manualLanguageOverride = null;
    try {
      globalThis.localStorage?.removeItem(SUMMARY_CUSTOM_LANG_STORAGE_KEY);
    } catch {
      // Ignore storage restrictions.
    }
  }

  private setManualLanguageOverride(langCode: string): void {
    const normalized = normalizeTargetSummaryLang(langCode);
    this.manualLanguageOverride = normalized;
    try {
      globalThis.localStorage?.setItem(
        SUMMARY_CUSTOM_LANG_STORAGE_KEY,
        normalized,
      );
    } catch {
      // Ignore storage restrictions.
    }
  }

  /**
   * Called when the user switches target translation language, subtitle language,
   * or menu language in VOT. Clears any previous drawer-only override so VOT's
   * new selection takes immediate effect!
   */
  onTargetLanguageChanged(nextLang?: string): void {
    if (this.destroyed) return;
    if (nextLang) {
      this.clearManualLanguageOverride();
    }
    const resolved = normalizeTargetSummaryLang(
      nextLang ?? this.resolveTargetSummaryLanguage(),
    );
    this.applyLanguageChangeInternal(resolved);
  }

  /**
   * Called when the user picks any of the 60+ languages directly from the
   * language dropdown in the summary drawer header.
   */
  onDrawerLanguageSelected(langCode: string): void {
    if (this.destroyed) return;
    const resolved = normalizeTargetSummaryLang(langCode);
    this.setManualLanguageOverride(resolved);
    this.applyLanguageChangeInternal(resolved);
  }

  private isTopFrameSummaryBridgeActive(): boolean {
    return (
      String(this.videoHandler.site?.host || "").toLowerCase() ===
        "googledrive" &&
      (globalThis as Record<string, unknown>)
        .__VOT_GOOGLE_DRIVE_TOP_FRAME_CONNECTED__ === true
    );
  }

  private isDrawerOpen(): boolean {
    return this.isTopFrameSummaryBridgeActive()
      ? this.bridgedOpen
      : Boolean(this.panel?.isOpen());
  }

  onTopFrameBridgeConnected(): void {
    if (this.destroyed) return;
    if (this.panel?.isOpen()) {
      this.bridgedOpen = true;
      this.panel.hide();
    }
    this.syncButtonsUi();
  }

  getBridgeSnapshot(): BridgedSummarySnapshot {
    const open = this.isDrawerOpen();
    const railState: "off" | "loading" | "on" = this.isLoading
      ? "loading"
      : open || this.isSummaryReady
        ? "on"
        : "off";
    return {
      railState,
      buttonLabel: this.currentButtonLabel,
      open,
      language: this.activeSummaryLang,
      viewMode: this.bridgedViewMode,
      loadingProgress: this.lastLoadingProgress,
      summaryData: this.lastSummaryData,
      errorMessage: this.lastErrorMessage,
      ...(neuroDiagnosticsEnabled && {
        neuroDiagnostics: this.getNeuroDiagnosticView(),
      }),
    };
  }

  private getNeuroDiagnosticView(): NeuroDiagnosticView | undefined {
    if (!neuroDiagnosticsEnabled || !this.lastSummaryData) return;
    return {
      responses: countNeuroResponses(this.lastSummaryData.videoId),
      reducing: Boolean(this.reduceAbortController),
      message: this.neuroDiagnosticMessage,
    };
  }

  async runNeuroDiagnostic(action: NeuroDiagnosticAction): Promise<void> {
    if (!neuroDiagnosticsEnabled || this.destroyed || this.isLoading) return;
    const summary = this.lastSummaryData;
    if (!summary) return;
    if (action === "save") {
      const saved = await saveNeuroResponses(summary.videoId).catch(
        () => false,
      );
      if (
        !saved &&
        !this.destroyed &&
        this.lastSummaryData?.videoId === summary.videoId
      ) {
        this.neuroDiagnosticMessage = "Could not save the JSON report.";
        this.syncButtonsUi();
      }
      return;
    }
    if (this.reduceAbortController) return;
    const client = this.videoHandler.votClient;
    if (!client) {
      this.neuroDiagnosticMessage = "No VOT Direct session is available.";
      this.syncButtonsUi();
      return;
    }
    const controller = new AbortController();
    this.reduceAbortController = controller;
    this.neuroDiagnosticMessage = "";
    this.syncButtonsUi();
    try {
      const result = await this.summarizer.runDiagnosticReduce(summary, {
        signal: controller.signal,
        getNeuroSession: () => client.getSession("neuroapi"),
      });
      if (!controller.signal.aborted) {
        const warning =
          result.hadTruncationStub || result.overviewTruncationStub
            ? " The service indicated truncation."
            : "";
        this.neuroDiagnosticMessage = `Reduce returned ${result.theses.length} takeaways and ${result.chapters.length} chapters.${warning}`;
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const description = String(error instanceof Error ? error.message : "");
        this.neuroDiagnosticMessage =
          /^(?:There are no chapters|The chapters contain|No usable VOT|Yandex text (?:summarization|polling) HTTP \d{3}|Text summarization request timed out)/.test(
            description,
          )
            ? description
            : "Yandex could not complete the Reduce test.";
      }
    } finally {
      if (this.reduceAbortController === controller) {
        this.reduceAbortController = null;
        this.syncButtonsUi();
      }
    }
  }

  closeFromBridge(): void {
    if (this.destroyed) return;
    this.bridgedOpen = false;
    this.panel?.hide();
    this.syncButtonsUi();
  }

  async retryFromBridge(): Promise<void> {
    if (this.destroyed) return;
    this.bridgedOpen = true;
    await this.runSummarization(true);
  }

  private applyLanguageChangeInternal(resolved: string): void {
    const changed = resolved !== this.activeSummaryLang;
    this.activeSummaryLang = resolved;

    this.syncLocalizedUiLabels();
    this.panel?.setLanguage(resolved);

    if (!changed) {
      dispatchGoogleDriveBridgeSync();
      return;
    }

    if (this.isDrawerOpen() || this.isLoading) {
      void this.runSummarization(false);
    } else {
      this.isSummaryReady = false;
      this.lastSummaryData = null;
      this.lastErrorMessage = null;
      this.bridgedViewMode = "empty";
      this.syncButtonsUi();
    }
  }

  private syncLocalizedUiLabels(): void {
    const lang = this.resolveTargetSummaryLanguage();
    const applyStrings = (strings: {
      buttonLabel: string;
      buttonTooltip: string;
    }) => {
      const fullButtonLabel = `${strings.buttonLabel} (YandexGPT)`;
      this.currentButtonLabel = fullButtonLabel;
      this.ytActionBtn?.setLabels(strings.buttonLabel, strings.buttonTooltip);
      this.videoHandler.uiManager?.votOverlayView?.votButton?.setButtonLabels?.(
        {
          summary: fullButtonLabel,
        },
      );
      dispatchGoogleDriveBridgeSync();
    };

    applyStrings(getSummaryLocaleStrings(lang));
    void ensureSummaryLocaleStrings(lang).then((asyncStrings) => {
      if (!this.destroyed && this.resolveTargetSummaryLanguage() === lang) {
        applyStrings(asyncStrings);
      }
    });
  }

  private shouldMountYouTubeActionBarButton(): boolean {
    if (isIframe() || isMobileYouTubePage()) {
      return false;
    }
    const host = String(this.videoHandler.site?.host || "").toLowerCase();
    const pageHost = String(globalThis.location?.hostname || "").toLowerCase();
    return (
      host === "youtube" &&
      !this.videoHandler.site?.additionalData &&
      (pageHost === "www.youtube.com" || pageHost === "youtube.com")
    );
  }

  private isYouTubeWatchPage(): boolean {
    const href = globalThis.location?.href || "";
    return /\/watch\b/i.test(href) && Boolean(extractYouTubeVideoId(href));
  }

  private setupYouTubeActionBarObserver(): void {
    const strings = getSummaryLocaleStrings(this.activeSummaryLang);
    if (!this.ytActionBtn) {
      this.ytActionBtn = createYouTubeActionSummaryButton({
        label: strings.buttonLabel,
        tooltip: strings.buttonTooltip,
        onClick: () => {
          void this.toggleOrSummarize();
        },
      });
    }

    globalThis.addEventListener("yt-navigate-finish", this.onYouTubeNavigate);
    globalThis.addEventListener("spfdone", this.onYouTubeNavigate);
    globalThis.addEventListener("popstate", this.onYouTubeNavigate);

    if (
      typeof MutationObserver !== "undefined" &&
      document.body &&
      !this.ytMutationObserver
    ) {
      this.ytMutationObserver = new MutationObserver(() => {
        if (this.isYouTubeWatchPage()) {
          this.scheduleYouTubeActionButtonInjection();
        }
      });
      this.ytMutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
      });
    }

    this.scheduleYouTubeActionButtonInjection();
  }

  private scheduleYouTubeActionButtonInjection(): void {
    if (!this.ytActionBtn || this.destroyed) return;
    if (!this.isYouTubeWatchPage()) {
      this.ytActionBtn.remove();
      return;
    }

    const btnEl = this.ytActionBtn.getElement();
    if (document.body?.contains(btnEl)) {
      return;
    }

    if (this.ytInjectTimer !== null) return;
    this.ytInjectTimer = globalThis.setTimeout(() => {
      this.ytInjectTimer = null;
      if (this.destroyed || !this.ytActionBtn || !this.isYouTubeWatchPage()) {
        return;
      }
      this.syncLocalizedUiLabels();
      injectYouTubeActionSummaryButton(this.ytActionBtn.getElement(), document);
    }, 120);
  }

  private ensurePanel(): SummaryDrawerPanel {
    const portalHost =
      this.videoHandler.uiManager?.votGlobalPortal ??
      document.body ??
      document.documentElement;
    const targetLang = this.resolveTargetSummaryLanguage();

    if (!this.panel) {
      this.panel = new SummaryDrawerPanel({
        container: portalHost,
        language: targetLang,
        onClose: () => {
          this.syncButtonsUi();
        },
        onTimecodeClick: (seconds) => this.seekTo(seconds),
        onRetry: () => {
          void this.runSummarization(true);
        },
        onLanguageSelect: (selectedLang) => {
          this.onDrawerLanguageSelected(selectedLang);
        },
        ...(neuroDiagnosticsEnabled && {
          onNeuroDiagnostic: (action: NeuroDiagnosticAction) =>
            void this.runNeuroDiagnostic(action),
          onAliceHarImport: (file: File) => this.importAliceHar(file),
        }),
      });
      this.videoHandler.rebindOverlayVisibilityTargets?.();
    } else {
      this.panel.updateContainer(portalHost);
      this.panel.setLanguage(targetLang);
    }

    return this.panel;
  }

  private async importAliceHar(file: File): Promise<boolean> {
    const target = this.resolveVideoTarget();
    if (!target || file.size > MAX_ALICE_HAR_BYTES) {
      throw new Error("Cannot import this HAR.");
    }
    this.aliceImportController?.abort();
    const controller = new AbortController();
    this.aliceImportController = controller;
    const language = this.resolveTargetSummaryLanguage();
    const current = this.lastSummaryData;
    const baseline =
      current?.videoId === target.videoKey &&
      current.summaryLanguage === language
        ? current
        : {
            videoId: target.videoKey,
            title: target.title || "",
            sharingUrl: "",
            keypoints: [],
            overallTheses: [],
            summaryLanguage: language,
          };

    try {
      const { summary } = await this.summarizer.importAliceBrief(
        await file.text(),
        baseline,
        target.videoUrl,
        language,
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        this.resolveVideoTarget()?.videoKey !== target.videoKey ||
        this.resolveTargetSummaryLanguage() !== language
      ) {
        throw new DOMException("Import cancelled", "AbortError");
      }
      if (summary.briefSummaryProvider !== "alice") return false;
      this.requestAbortController?.abort();
      this.requestAbortController = null;
      this.isLoading = false;
      this.isSummaryReady = true;
      this.bridgedViewMode = "summary";
      this.lastSummaryData = summary;
      this.lastErrorMessage = null;
      this.panel?.renderSummary(summary, (seconds) => this.seekTo(seconds));
      this.syncButtonsUi();
      return true;
    } finally {
      if (this.aliceImportController === controller)
        this.aliceImportController = null;
    }
  }

  updateMount(portalHost?: HTMLElement): void {
    if (!this.panel) return;
    const host =
      portalHost ??
      this.videoHandler.uiManager?.votGlobalPortal ??
      document.body;
    if (host) {
      this.panel.updateContainer(host);
    }
  }

  getPanelElement(): HTMLElement | undefined {
    return this.panel?.element;
  }

  containsNode(node: Node): boolean {
    const panelEl = this.panel?.element;
    const ytBtnEl = this.ytActionBtn?.getElement();
    return Boolean(
      (panelEl && panelEl.contains(node)) ||
        (ytBtnEl && ytBtnEl.contains(node)),
    );
  }

  private resolveVideoTarget(): {
    videoKey: string;
    videoUrl: string;
    title?: string;
  } | null {
    const pageUrl = globalThis.location?.href || "";
    const vd = this.videoHandler.videoData;
    const siteHost = String(this.videoHandler.site?.host || "").toLowerCase();

    if (siteHost === "googledrive") {
      const driveDocId =
        (vd?.videoId && !vd.videoId.startsWith("http")
          ? vd.videoId.trim()
          : null) ||
        (vd?.url ? extractGoogleDriveDocIdFromUrl(vd.url) : null) ||
        extractGoogleDriveDocIdFromUrl(pageUrl);
      const bridgedTitle = String(
        (globalThis as Record<string, unknown>)
          .__VOT_GOOGLE_DRIVE_TOP_FRAME_TITLE__ ?? "",
      )
        .replace(/\s*[-–—]\s*Google\s+(?:Drive|Диск)\s*$/iu, "")
        .trim();

      if (driveDocId) {
        return {
          videoKey: `googledrive:${driveDocId}`,
          videoUrl: `https://drive.google.com/file/d/${driveDocId}/view`,
          title: vd?.title || bridgedTitle || vd?.localizedTitle,
        };
      }
    }

    const ytFromPage = extractYouTubeVideoId(pageUrl);
    const ytFromVd =
      (vd?.videoId ? extractYouTubeVideoId(vd.videoId) : null) ??
      (vd?.url ? extractYouTubeVideoId(vd.url) : null);
    const ytId = ytFromVd ?? ytFromPage;

    if (ytId) {
      return {
        videoKey: ytId,
        videoUrl: `https://www.youtube.com/watch?v=${ytId}`,
        title: vd?.title || vd?.localizedTitle,
      };
    }

    if (vd?.videoId) {
      return {
        videoKey: `${String(this.videoHandler.site?.host || "site")}:${vd.videoId}`,
        videoUrl: vd.url || pageUrl,
        title: vd.title || vd.localizedTitle,
      };
    }

    if (pageUrl.startsWith("http")) {
      return {
        videoKey: pageUrl,
        videoUrl: pageUrl,
        title: document.title,
      };
    }

    return null;
  }

  syncForVideoChange(): void {
    this.activeSummaryLang = this.resolveTargetSummaryLanguage();
    this.syncLocalizedUiLabels();

    const target = this.resolveVideoTarget();
    const nextKey = target?.videoKey ?? "";
    if (nextKey === this.activeVideoKey) {
      this.syncButtonsUi();
      return;
    }

    this.activeVideoKey = nextKey;
    if (neuroDiagnosticsEnabled) {
      this.aliceImportController?.abort();
      this.panel?.clearAliceImportStatus();
      this.reduceAbortController?.abort();
      this.reduceAbortController = null;
      this.neuroDiagnosticMessage = "";
    }
    this.requestAbortController?.abort();
    this.requestAbortController = null;
    this.isLoading = false;
    this.isSummaryReady = false;
    this.bridgedOpen = false;
    this.bridgedViewMode = "empty";
    this.lastLoadingProgress = {};
    this.lastSummaryData = null;
    this.lastErrorMessage = null;

    if (this.panel?.isOpen()) {
      this.panel.hide();
    }
    this.syncButtonsUi();
  }

  private syncButtonsUi(): void {
    const panelOpen = this.isDrawerOpen();
    const railState: "off" | "loading" | "on" = this.isLoading
      ? "loading"
      : panelOpen || this.isSummaryReady
        ? "on"
        : "off";

    this.videoHandler.uiManager?.votOverlayView?.syncSummaryButtonUi?.(
      railState,
    );
    this.ytActionBtn?.setLoading(this.isLoading);
    this.ytActionBtn?.setActive(panelOpen || this.isSummaryReady);
    if (neuroDiagnosticsEnabled) {
      this.panel?.updateNeuroDiagnostics(this.getNeuroDiagnosticView());
    }
    dispatchGoogleDriveBridgeSync();
  }

  seekTo(seconds: number): void {
    const targetSeconds = Math.max(0, Number(seconds) || 0);
    const video = this.videoHandler.video?.isConnected
      ? this.videoHandler.video
      : document.querySelector<HTMLVideoElement>(
          "video.html5-main-video, .html5-main-video, video",
        );
    if (!video) return;

    try {
      video.currentTime = targetSeconds;
      const playPromise = video.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(() => {});
      }
    } catch {
      // Ignore seek restrictions.
    }
  }

  async toggleOrSummarize(): Promise<void> {
    const targetLang = this.resolveTargetSummaryLanguage();
    this.activeSummaryLang = targetLang;
    this.syncLocalizedUiLabels();

    const useBridge = this.isTopFrameSummaryBridgeActive();
    const target = this.resolveVideoTarget();

    if (useBridge) {
      this.panel?.hide();
      const renderedLang = this.lastSummaryData
        ? normalizeTargetSummaryLang(
            this.lastSummaryData.summaryLanguage ?? this.activeSummaryLang,
          )
        : null;
      const matchesRendered =
        Boolean(target) &&
        this.isSummaryReady &&
        this.bridgedViewMode === "summary" &&
        this.lastSummaryData?.videoId === target?.videoKey &&
        renderedLang === targetLang;

      if ((!this.isLoading && matchesRendered) || this.isLoading) {
        this.bridgedOpen = !this.bridgedOpen;
        this.syncButtonsUi();
        return;
      }

      this.bridgedOpen = true;
      await this.runSummarization(false);
      return;
    }

    const panel = this.ensurePanel();
    const rendered = panel.getRenderedState();

    if (
      !this.isLoading &&
      target &&
      this.isSummaryReady &&
      rendered?.videoId === target.videoKey &&
      rendered?.language === targetLang
    ) {
      panel.toggle();
      this.syncButtonsUi();
      return;
    }

    if (this.isLoading) {
      panel.toggle();
      this.syncButtonsUi();
      return;
    }

    await this.runSummarization(false);
  }

  private async collectVotSubtitles(): Promise<CacheSubtitle[] | undefined> {
    const existing = this.videoHandler.subtitles;
    if (Array.isArray(existing) && existing.length > 0) {
      return existing;
    }
    const fromVd = this.videoHandler.videoData?.subtitles as
      | CacheSubtitle[]
      | undefined;
    if (Array.isArray(fromVd) && fromVd.length > 0) {
      return fromVd;
    }
    return undefined;
  }

  private async runSummarization(forceRetry: boolean): Promise<void> {
    if (neuroDiagnosticsEnabled) this.aliceImportController?.abort();
    const targetLang = this.resolveTargetSummaryLanguage();
    this.activeSummaryLang = targetLang;
    this.syncLocalizedUiLabels();

    const useBridge = this.isTopFrameSummaryBridgeActive();
    const panel = useBridge ? null : this.ensurePanel();
    if (useBridge) {
      this.bridgedOpen = true;
      this.panel?.hide();
    } else {
      panel?.show();
    }

    const strings = await ensureSummaryLocaleStrings(targetLang);
    panel?.setLanguage(targetLang);

    if (!this.videoHandler.videoData?.videoId) {
      try {
        this.videoHandler.videoData = await this.videoHandler.getVideoData();
      } catch {
        // Handled below if target cannot be resolved.
      }
    }

    let target = this.resolveVideoTarget();
    if (!target) {
      try {
        this.videoHandler.videoData = await this.videoHandler.getVideoData();
        target = this.resolveVideoTarget();
      } catch {
        // Handled below.
      }
    }

    if (!target) {
      this.bridgedViewMode = "error";
      this.lastErrorMessage = strings.errorNoVideo;
      this.lastSummaryData = null;
      panel?.renderError(strings.errorNoVideo, () => {
        void this.runSummarization(true);
      });
      this.syncButtonsUi();
      return;
    }

    this.activeVideoKey = target.videoKey;
    if (forceRetry) {
      this.summarizer.deleteCachedForVideo(target.videoKey, targetLang);
    }

    this.requestAbortController?.abort();
    const controller = new AbortController();
    this.requestAbortController = controller;

    this.isLoading = true;
    this.isSummaryReady = false;
    this.bridgedViewMode = "loading";
    this.lastLoadingProgress = { status: "starting" };
    this.lastErrorMessage = null;
    panel?.setLoading({ status: "starting" });
    this.syncButtonsUi();

    try {
      let chaptersRendered = false;
      const initialSubs = await this.collectVotSubtitles();
      const vd = this.videoHandler.videoData;
      const translationHelpTerms = Array.isArray(vd?.translationHelp)
        ? vd.translationHelp
            .map((item) =>
              typeof (item as { targetUrl?: string; text?: string })?.text ===
              "string"
                ? String((item as { text?: string }).text)
                : "",
            )
            .filter(Boolean)
        : undefined;

      const siteHost = String(this.videoHandler.site?.host || "").toLowerCase();
      const isPrivateCloudSite =
        siteHost === "googledrive" ||
        siteHost === "yandexdisk" ||
        siteHost === "cloudmailru";
      const videoDurationSec =
        Number(vd?.duration) ||
        Number(this.videoHandler.video?.duration) ||
        undefined;

      const summaryResult = await this.summarizer.summarizeVideo(
        {
          videoKey: target.videoKey,
          videoUrl: target.videoUrl,
          targetLanguage: targetLang,
          fallbackTitle: vd?.title || target.title,
          localizedTitle: vd?.localizedTitle,
          description: vd?.description,
          translationHelpTerms,
          votSubtitles: initialSubs,
          loadedSubtitleLanguage:
            vd?.detectedLanguage && vd.detectedLanguage !== "auto"
              ? vd.detectedLanguage
              : undefined,
          loadedSubtitleCues: this.videoHandler.yandexSubtitles?.subtitles,
          videoDurationSec,
          isPrivateCloudVideo: isPrivateCloudSite,
          fetchOnDemandSubtitles: async () => {
            try {
              if (!this.videoHandler.videoData?.videoId) {
                this.videoHandler.videoData =
                  await this.videoHandler.getVideoData();
              }
              if (this.videoHandler.videoData?.detectedLanguage === "auto") {
                await this.videoHandler.videoManager?.ensureDetectedLanguageForTranslation?.(
                  this.videoHandler.videoData,
                );
              }
              await this.videoHandler.loadSubtitles(true);
              return this.videoHandler.subtitles;
            } catch {
              return undefined;
            }
          },
          fetchOnDemandSubtitleContent: () =>
            fetchSubtitlesForSummary(this.videoHandler),
          getNeuroSession: this.videoHandler.votClient
            ? () => this.videoHandler.votClient.getSession("neuroapi")
            : undefined,
        },
        {
          signal: controller.signal,
          onProgress: (progress) => {
            if (!chaptersRendered && !controller.signal.aborted) {
              this.bridgedViewMode = "loading";
              this.lastLoadingProgress = progress;
              if (!this.isTopFrameSummaryBridgeActive()) {
                panel?.setLoading(progress);
              }
              dispatchGoogleDriveBridgeSync();
            }
          },
          onChaptersReady: (intermediate) => {
            if (controller.signal.aborted) return;
            chaptersRendered = true;
            this.isLoading = false;
            this.isSummaryReady = true;
            this.bridgedViewMode = "summary";
            this.lastSummaryData = { ...intermediate };
            this.lastErrorMessage = null;
            if (!this.isTopFrameSummaryBridgeActive()) {
              panel?.renderSummary(intermediate, (sec) => this.seekTo(sec));
            }
            this.syncButtonsUi();
          },
        },
      );

      if (controller.signal.aborted) return;

      this.isLoading = false;
      this.isSummaryReady = true;
      this.bridgedViewMode = "summary";
      this.lastSummaryData = { ...summaryResult };
      this.lastErrorMessage = null;

      if (!this.isTopFrameSummaryBridgeActive()) {
        if (!chaptersRendered) {
          panel?.renderSummary(summaryResult, (sec) => this.seekTo(sec));
        } else if (summaryResult.overallTheses.length > 0) {
          panel?.updateOverview(summaryResult.overallTheses);
        }
      }
      this.syncButtonsUi();
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) {
        return;
      }
      this.isLoading = false;
      this.isSummaryReady = false;
      const message =
        err instanceof Error && err.message
          ? err.message
          : strings.errorDefault;
      this.bridgedViewMode = "error";
      this.lastErrorMessage = message;
      this.lastSummaryData = null;
      if (!this.isTopFrameSummaryBridgeActive()) {
        panel?.renderError(message, () => {
          void this.runSummarization(true);
        });
      }
      this.syncButtonsUi();
    } finally {
      if (this.requestAbortController === controller) {
        this.requestAbortController = null;
        this.isLoading = false;
        this.syncButtonsUi();
      }
    }
  }

  destroy(): void {
    this.destroyed = true;
    if (neuroDiagnosticsEnabled) {
      this.aliceImportController?.abort();
      this.reduceAbortController?.abort();
      this.reduceAbortController = null;
    }
    this.requestAbortController?.abort();
    this.requestAbortController = null;

    if (this.ytInjectTimer !== null) {
      globalThis.clearTimeout(this.ytInjectTimer);
      this.ytInjectTimer = null;
    }

    this.ytMutationObserver?.disconnect();
    this.ytMutationObserver = null;

    globalThis.removeEventListener(
      "yt-navigate-finish",
      this.onYouTubeNavigate,
    );
    globalThis.removeEventListener("spfdone", this.onYouTubeNavigate);
    globalThis.removeEventListener("popstate", this.onYouTubeNavigate);

    this.ytActionBtn?.remove();
    this.ytActionBtn = null;

    this.panel?.destroy();
    this.panel = null;
  }
}
