import type { VideoHandler } from "..";
import { maxAudioVolume, repositoryUrl } from "../config/config";
import { dispatchGoogleDriveBridgeSync } from "../core/google-drive-bridge";
import { getShortTranslationError } from "../core/translationErrorDisplay";
import type { AutoTranslationOutcome } from "../core/translationOrchestrator";
import { localizationProvider } from "../localization/localizationProvider";
import { serializeProcessedSubtitles } from "../subtitles/standards";
import type { Status } from "../types/components/votRail";
import type { StorageData } from "../types/storage";
import type { YouTubeRestoreMethod } from "../types/translationRecovery";
import type { OverlayMount, UIManagerProps } from "../types/uiManager";
import ui from "../ui";
import debug from "../utils/debug";
import { resolveScopedFullscreenElement } from "../utils/dom";
import { downloadTranslation } from "../utils/download";
import { isAbortError } from "../utils/errors";
import { GM_fetch } from "../utils/gm";
import type { IntervalIdleChecker } from "../utils/intervalIdleChecker";
import { votStorage } from "../utils/storage";
import {
  clamp,
  clearFileName,
  type DownloadBlobOptions,
  downloadBlob,
} from "../utils/utils";
import VOTLocalizedError from "../utils/VOTLocalizedError";
import { applyOverlayMountUpdate } from "./mount";
import { OverlayView } from "./views/overlay";
import { SettingsView } from "./views/settings";

export class UIManager {
  mount: OverlayMount;
  private translationActionInFlight = false;
  private translationActionGeneration = 0;

  private menuReloadInFlight = false;
  private overlayEventsBound = false;
  private settingsEventsBound = false;
  private initialized = false;
  private readonly videoHandler?: VideoHandler;
  private readonly intervalIdleChecker: IntervalIdleChecker;
  data: Partial<StorageData>;

  votGlobalPortal?: HTMLElement;
  /**
   * Contains all elements over video player e.g. button, menu and etc
   */
  votOverlayView?: OverlayView;
  /**
   * Dialog settings menu
   */
  votSettingsView?: SettingsView;

  constructor({
    mount,
    data = {},
    videoHandler,
    intervalIdleChecker,
  }: UIManagerProps) {
    this.mount = mount;
    this.videoHandler = videoHandler;
    this.data = data;
    this.intervalIdleChecker = intervalIdleChecker;
  }

  get root(): HTMLElement {
    return this.mount.root;
  }

  get portalContainer(): HTMLElement {
    return this.mount.portalContainer;
  }

  get tooltipLayoutRoot(): HTMLElement | undefined {
    return this.mount.tooltipLayoutRoot;
  }

  private isOverlayButtonVisible(button: HTMLElement): boolean {
    if (!button.isConnected || button.hidden) {
      return false;
    }

    const style = globalThis.getComputedStyle(button);
    if (style.display === "none" || style.visibility === "hidden") {
      return false;
    }

    return button.getClientRects().length > 0;
  }

  getOverlayVerificationState(options: { requireVisible?: boolean } = {}) {
    const requireVisible = options.requireVisible !== false;
    const overlayView = this.votOverlayView;
    const button = overlayView?.votButton;
    const buttonContainer = button?.container;
    const root = this.mount.root;

    const initialized = this.isInitialized();
    const rootConnected = Boolean(root?.isConnected);
    const portalConnected = Boolean(this.votGlobalPortal?.isConnected);
    const overlayViewInitialized = Boolean(overlayView?.isInitialized());
    const buttonConnected = Boolean(buttonContainer?.isConnected);
    const buttonVisible = buttonContainer
      ? this.isOverlayButtonVisible(buttonContainer)
      : false;

    const verified =
      initialized &&
      rootConnected &&
      portalConnected &&
      overlayViewInitialized &&
      buttonConnected &&
      (!requireVisible || buttonVisible);

    return {
      initialized,
      rootConnected,
      portalConnected,
      overlayViewInitialized,
      buttonConnected,
      buttonVisible,
      verified,
    };
  }

  ensureOverlayMounted(options: { forceVisible?: boolean } = {}) {
    if (!this.isInitialized()) {
      this.initUI();
      this.initUIEvents();
    }

    const overlayView = this.votOverlayView;
    if (!overlayView?.isInitialized()) {
      return this.getOverlayVerificationState({
        requireVisible: options.forceVisible,
      });
    }

    const globalPortalHost = this.getGlobalPortalHost(this.mount);
    if (this.votGlobalPortal?.parentElement !== globalPortalHost) {
      globalPortalHost.appendChild(this.votGlobalPortal);
    }

    overlayView.updateMount(this.mount);
    overlayView.ensureMountedNodes();

    if (options.forceVisible) {
      overlayView.votButton.hidden = false;
      overlayView.updateButtonOpacity(1);
    }

    return this.getOverlayVerificationState({
      requireVisible: options.forceVisible,
    });
  }

  private getSubtitlesMountContainer(): HTMLElement {
    return this.mount.subtitlesMountContainer;
  }

  isInitialized(): this is {
    votGlobalPortal: HTMLElement;
    votOverlayView: OverlayView;
    votSettingsView: SettingsView;
  } {
    return this.initialized;
  }

  initUI() {
    if (this.isInitialized()) {
      throw new Error("[FORK] UIManager is already initialized");
    }

    this.initialized = true;

    this.votGlobalPortal = ui.createPortal();
    this.getGlobalPortalHost(this.mount).appendChild(this.votGlobalPortal);

    this.votOverlayView = new OverlayView({
      mount: this.mount,
      globalPortal: this.votGlobalPortal,
      data: this.data,
      videoHandler: this.videoHandler,
      intervalIdleChecker: this.intervalIdleChecker,
    });
    // Preserve the user's last chosen button position across UI reloads
    // (e.g. when changing the menu language).
    this.votOverlayView.initUI(this.data.buttonPos ?? "default");

    this.votSettingsView = new SettingsView({
      globalPortal: this.votGlobalPortal,
      data: this.data,
      videoHandler: this.videoHandler,
    });
    this.votSettingsView.initUI();

    this.videoHandler?.subtitlesWidget?.updateMount({
      container: this.getSubtitlesMountContainer(),
      tooltipLayoutRoot: this.mount.tooltipLayoutRoot,
    });

    return this;
  }

  updateMount(mount: OverlayMount) {
    const globalPortalHost = this.getGlobalPortalHost(mount);
    if (this.votGlobalPortal?.parentElement !== globalPortalHost) {
      globalPortalHost.appendChild(this.votGlobalPortal);
    }

    this.mount = applyOverlayMountUpdate(this.mount, mount, (nextMount) => {
      this.votOverlayView?.updateMount(nextMount);
    });

    this.videoHandler?.subtitlesWidget?.updateMount({
      container: this.getSubtitlesMountContainer(),
      tooltipLayoutRoot: mount.tooltipLayoutRoot,
    });
    if (this.votGlobalPortal) {
      this.videoHandler?.summarizerController?.updateMount(
        this.votGlobalPortal,
      );
    }

    return this;
  }

  private getGlobalPortalHost(mount: OverlayMount): HTMLElement {
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
    };
    const fullscreenEl = doc.fullscreenElement ?? doc.webkitFullscreenElement;
    const isCurrentVideoFullscreen = Boolean(
      resolveScopedFullscreenElement(fullscreenEl, [mount.root], {
        allowDocumentViewport: true,
      }),
    );
    return isCurrentVideoFullscreen ? mount.root : document.documentElement;
  }

  initUIEvents() {
    if (!this.isInitialized()) {
      throw new Error("[FORK] UIManager isn't initialized");
    }

    this.votOverlayView.initUIEvents();
    if (!this.overlayEventsBound) {
      this.bindOverlayViewEvents();
      this.overlayEventsBound = true;
    }

    this.votSettingsView.initUIEvents();
    if (!this.settingsEventsBound) {
      this.bindSettingsViewEvents();
      this.settingsEventsBound = true;
    }
  }

  private bindOverlayViewEvents() {
    const overlayView = this.votOverlayView;
    if (!overlayView) {
      return;
    }

    overlayView
      .addEventListener("click:translate", async () => {
        await this.handleTranslationBtnClick();
      })
      .addEventListener("click:pip", async () => {
        if (!this.videoHandler) {
          return;
        }

        try {
          const isPiPActive =
            this.videoHandler.video === document.pictureInPictureElement;
          await (isPiPActive
            ? document.exitPictureInPicture()
            : this.videoHandler.video.requestPictureInPicture());
        } catch (err) {
          debug.warn("[FORK] Failed to toggle Picture-in-Picture", err);
        }
      })
      .addEventListener("click:subtitles", async () => {
        if (!this.videoHandler) {
          return;
        }

        try {
          await this.videoHandler.toggleSubtitlesForCurrentLangPair();
        } catch (err) {
          debug.warn("[FORK] Failed to toggle subtitles", err);
        }
      })
      .addEventListener("click:summary", async () => {
        if (!this.videoHandler?.summarizerController) {
          return;
        }

        try {
          await this.videoHandler.summarizerController.toggleOrSummarize();
        } catch (err) {
          debug.warn("[FORK] Failed to toggle video summary", err);
        }
      })
      .addEventListener("click:settings", async () => {
        this.openSettingsFromOverlay();
      })
      .addEventListener("click:downloadTranslation", async () => {
        await this.handleDownloadTranslationClick();
      })
      .addEventListener("click:downloadSubtitles", async () => {
        await this.handleDownloadSubtitlesClick();
      })
      .addEventListener("select:voiceMode", async (mode) => {
        const livelyEnabled = mode === "lively";
        if (livelyEnabled && !this.data.account?.token) {
          this.openSettingsFromOverlay();
          return;
        }

        const previousMode = this.data.useLivelyVoice ? "lively" : "standard";
        debug.log("[voice-menu] selected mode", {
          previousMode,
          mode,
          translationActive: this.videoHandler?.hasActiveSource() ?? false,
          translationBusy: this.isTranslationBusy(),
        });

        if (
          this.deferVoiceModeChangeDuringSourceAudioUpload(
            previousMode,
            mode,
            "rail-menu",
          )
        ) {
          return;
        }

        this.data.useLivelyVoice = livelyEnabled;
        if (this.votSettingsView.useLivelyVoiceCheckbox) {
          this.votSettingsView.useLivelyVoiceCheckbox.checked = livelyEnabled;
        }
        this.votOverlayView?.syncVoiceModeUi();

        if (!this.videoHandler) {
          this.runDetached(
            votStorage.set("useLivelyVoice", livelyEnabled),
            "Failed to persist voice mode selection",
          );
          return;
        }

        try {
          debug.log("[voice-menu] applyVoiceModeSelection called", {
            previousMode,
            nextMode: mode,
            startWhenIdle: true,
          });
          await this.applyVoiceModeSelection(previousMode, mode, {
            startWhenIdle: true,
          });
        } catch (err) {
          debug.warn("[voice-menu] translation failed", err);
          debug.warn("[FORK] Failed to apply voice mode selection", err);
        } finally {
          this.runDetached(
            votStorage.set("useLivelyVoice", livelyEnabled),
            "Failed to persist voice mode selection",
          );
        }
      })
      .addEventListener("input:videoVolume", (volume) => {
        if (!this.videoHandler) {
          return;
        }

        this.videoHandler.setVideoVolume(volume / 100);
        this.videoHandler.applyManualVideoVolumeOverride(volume / 100);
        if (!this.data.syncVolume) {
          this.videoHandler.onVideoVolumeSliderSynced(volume);
          return;
        }

        this.videoHandler.syncVolumeWrapper("video", volume);
      })
      .addEventListener("input:translationVolume", (volume) => {
        if (!this.videoHandler) {
          return;
        }

        // Prefer the actual event payload (the overlay also updates `data`, but
        // using the payload is simpler and avoids accidental desyncs).
        const nextVolume = volume ?? this.data.defaultVolume ?? 100;
        this.syncTranslationVolume(nextVolume);
      })
      .addEventListener("select:subtitles", (data) => {
        if (!this.videoHandler) {
          return;
        }

        this.runDetached(
          this.videoHandler.changeSubtitlesLang(data).then(() => {
            this.videoHandler?.summarizerController?.onTargetLanguageChanged();
          }),
          "Failed to change subtitles language",
        );
      })
      .addEventListener("select:toLanguage", (language) => {
        this.videoHandler?.summarizerController?.onTargetLanguageChanged(
          String(language),
        );
      });
  }

  private snapshotDriveSelectItems(select: any) {
    const rawItems = Array.isArray(select?._items) ? select._items : [];
    return rawItems.map((item: any) => ({
      label: String(item?.label ?? ""),
      value: String(item?.value ?? ""),
      selected: item?.selected === true,
      disabled: item?.disabled === true,
    }));
  }

  getDriveQuickMenuState() {
    const overlayView = this.votOverlayView;
    if (!overlayView?.isInitialized()) {
      return null;
    }

    const fromSelect = overlayView.languagePairSelect?.fromSelect as any;
    const toSelect = overlayView.languagePairSelect?.toSelect as any;
    const subtitlesSelect = overlayView.subtitlesSelect as any;
    const videoVolumeSlider = overlayView.videoVolumeSlider;
    const translationVolumeSlider = overlayView.translationVolumeSlider;

    return {
      fromItems: this.snapshotDriveSelectItems(fromSelect),
      toItems: this.snapshotDriveSelectItems(toSelect),
      subtitlesItems: this.snapshotDriveSelectItems(subtitlesSelect),
      videoVolume: Math.round(
        videoVolumeSlider?.value ??
          (this.videoHandler?.getVideoVolume?.() ?? 1) * 100,
      ),
      translationVolume: Math.round(
        translationVolumeSlider?.value ?? this.data.defaultVolume ?? 100,
      ),
      translationVolumeMax:
        translationVolumeSlider?.max ??
        (this.data.audioBooster ? maxAudioVolume : 100),
      showVideoSlider:
        !videoVolumeSlider?.hidden && Boolean(this.data.showVideoSlider),
    };
  }

  getDriveVoiceState() {
    const configuredMode = this.data.useLivelyVoice ? "lively" : "standard";
    const actualMode = this.videoHandler?.activeVoiceMode;
    const displayedMode =
      this.videoHandler?.hasActiveSource() && actualMode
        ? actualMode
        : configuredMode;
    const buttonStatus = this.votOverlayView?.votButton?.status ?? "none";
    const hasSuccessfulStatus = buttonStatus === "success";
    const isLoading =
      !hasSuccessfulStatus &&
      (this.votOverlayView?.votButton?.loading === true ||
        Boolean(this.videoHandler?.hadAsyncWait));

    if (isLoading) {
      return {
        voiceMode: displayedMode,
        voicePlaybackState: "loading",
        loading: true,
      } as const;
    }

    if (!this.videoHandler?.hasActiveSource()) {
      return {
        voiceMode: displayedMode,
        voicePlaybackState: "idle",
        loading: false,
      } as const;
    }

    if (buttonStatus === "error" || buttonStatus === "disabled") {
      return {
        voiceMode: displayedMode,
        voicePlaybackState: "idle",
        loading: false,
      } as const;
    }

    return {
      voiceMode: displayedMode,
      voicePlaybackState: this.videoHandler.video?.paused
        ? "paused"
        : "playing",
      loading: false,
    } as const;
  }

  private isTranslationBusy(): boolean {
    return Boolean(
      this.translationActionInFlight ||
        this.votOverlayView?.votButton?.loading === true ||
        this.isSourceAudioUploadInProgress() ||
        this.videoHandler?.hadAsyncWait,
    );
  }

  private isSourceAudioUploadInProgress(): boolean {
    return Boolean(
      this.videoHandler?.translationHandler?.isSourceAudioUploadInProgress(),
    );
  }

  private restoreVoiceModeUi(mode: "standard" | "lively"): void {
    const livelyEnabled = mode === "lively";
    this.data.useLivelyVoice = livelyEnabled;

    if (
      this.votSettingsView?.useLivelyVoiceCheckbox &&
      this.votSettingsView.useLivelyVoiceCheckbox.checked !== livelyEnabled
    ) {
      this.votSettingsView.useLivelyVoiceCheckbox.checked = livelyEnabled;
    }

    this.votOverlayView?.syncVoiceModeUi();
  }

  private deferVoiceModeChangeDuringSourceAudioUpload(
    previousMode: "standard" | "lively",
    nextMode: "standard" | "lively",
    source: string,
  ): boolean {
    if (previousMode === nextMode || !this.isSourceAudioUploadInProgress()) {
      return false;
    }

    debug.warn(
      "[voice-menu] voice mode change deferred during source audio upload",
      {
        previousMode,
        nextMode,
        source,
      },
    );
    this.restoreVoiceModeUi(previousMode);
    return true;
  }

  private async waitForTranslationActionSettled(timeoutMs = 2000) {
    const startedAt = Date.now();
    while (this.isTranslationBusy()) {
      if (Date.now() - startedAt >= timeoutMs) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  private async startTranslationFlow(
    videoHandler: VideoHandler,
    automatic = false,
  ): Promise<AutoTranslationOutcome> {
    debug.log("[voice-menu] startTranslationFlow called", {
      status: this.votOverlayView?.votButton.status,
      loading: this.votOverlayView?.votButton.loading ?? false,
      hasActiveSource: videoHandler.hasActiveSource(),
      activeTranslation: Boolean(videoHandler.activeTranslation),
    });
    if (!automatic) await videoHandler.videoValidator();
    const sourceAudioState = videoHandler.syncSourceAudioAvailabilityUi({
      forceVisible: true,
    });
    if (!sourceAudioState.ready) {
      debug.warn("[voice-menu] startTranslationFlow early return reason", {
        reason: "source-audio-not-ready",
        state: sourceAudioState,
      });
      return "not-ready";
    }
    if (automatic) await videoHandler.videoValidator();
    if (this.votOverlayView?.votButton.status === "disabled") {
      this.transformBtn("none", localizationProvider.get("translateVideo"));
    }

    if (this.votOverlayView?.votButton.status === "error") {
      this.transformBtn("none", localizationProvider.get("translateVideo"));
    } else if (
      this.votOverlayView?.votButton.status !== "disabled" &&
      this.votOverlayView?.votButton.status !== "none" &&
      !videoHandler.hasActiveSource()
    ) {
      debug.log("[startTranslationFlow] reset stale button state");
      this.transformBtn("none", localizationProvider.get("translateVideo"));
    }

    debug.log("[startTranslationFlow] trying execute translation");

    if (!automatic)
      await videoHandler.primePlaybackByGesture("translate-button");

    const videoData = await this.getVideoDataForTranslation(videoHandler);

    // Reset the previous video's automatic fallback BEFORE resolving the new
    // video's language. Otherwise ensureDetectedLanguageForTranslation sees
    // the old es/en/... instead of auto and cannot switch the new video.
    if (
      videoHandler.autoSourceLanguageOverrideVideoId &&
      videoHandler.autoSourceLanguageOverrideVideoId !== videoData.videoId
    ) {
      videoHandler.translateFromLang = "auto";
      videoHandler.autoSourceLanguageOverride = undefined;
      videoHandler.autoSourceLanguageOverrideVideoId = undefined;
      videoHandler.setSelectMenuValues("auto", videoData.responseLanguage);
      debug.log(
        "[startTranslationFlow] reset automatic source language to auto",
        {
          videoId: videoData.videoId,
        },
      );
    }

    await videoHandler.videoManager.ensureDetectedLanguageForTranslation(
      videoData,
    );

    debug.log("[startTranslationFlow] Run translateFunc", {
      videoId: videoData.videoId,
      detectedLanguage: videoData.detectedLanguage,
      translateFromLang: videoHandler.translateFromLang,
    });

    try {
      const requestLang =
        videoHandler.translateFromLang === "auto" &&
        videoHandler.site.host !== "youtube"
          ? videoData.detectedLanguage
          : videoHandler.translateFromLang;

      await videoHandler.translateFunc(
        videoData.videoId,
        videoData.isStream,
        requestLang,
        videoData.responseLanguage,
        videoData.translationHelp,
      );
      debug.log("[voice-menu] translation started", {
        videoId: videoData.videoId,
        hasActiveSource: videoHandler.hasActiveSource(),
        loading: this.votOverlayView?.votButton.loading ?? false,
        activeTranslation: Boolean(videoHandler.activeTranslation),
      });
    } catch (err) {
      debug.warn("[voice-menu] translation failed", err);
      throw err;
    }
    // The translation handler owns server polling and displays terminal errors.
    return "handled";
  }

  private async applyVoiceModeSelection(
    previousMode: "standard" | "lively",
    nextMode: "standard" | "lively",
    options: { startWhenIdle?: boolean } = {},
  ) {
    const videoHandler = this.videoHandler;
    if (!videoHandler) {
      return;
    }

    const { startWhenIdle = false } = options;
    const hasActiveSource = videoHandler.hasActiveSource();
    const isBusy = this.isTranslationBusy();

    debug.log("[voice-menu] applyVoiceModeSelection called", {
      previousMode,
      nextMode,
      startWhenIdle,
      hasActiveSource,
      isBusy,
      loading: this.votOverlayView?.votButton.loading ?? false,
      translationActionInFlight: this.translationActionInFlight,
    });

    if (!hasActiveSource && !isBusy && !startWhenIdle) {
      debug.warn("[voice-menu] startTranslationFlow early return reason", {
        reason: "idle-and-startWhenIdle-disabled",
      });
      return;
    }

    if (previousMode === nextMode && hasActiveSource && !isBusy) {
      debug.warn("[voice-menu] startTranslationFlow early return reason", {
        reason: "same-mode-while-translation-active",
      });
      return;
    }

    try {
      await videoHandler.primePlaybackByGesture("voice-mode-selection");
    } catch (err) {
      debug.warn(
        "[FORK] Failed to prime playback before voice mode switch",
        err,
      );
    }

    if (hasActiveSource || isBusy) {
      try {
        await this.stopTranslationAndWait(videoHandler);
      } catch (err) {
        debug.warn(
          "[FORK] Failed to stop translation before voice mode restart",
          err,
        );
      }
    }

    if (videoHandler.hasActiveSource()) {
      debug.warn("[voice-menu] startTranslationFlow early return reason", {
        reason: "active-source-still-present-after-stop",
      });
      return;
    }

    if (this.translationActionInFlight) {
      await this.waitForTranslationActionSettled();
    }

    if (this.translationActionInFlight) {
      // stopTranslation() already aborted the old actionsAbortController.
      // Invalidate the stale action instead of blocking the newly selected
      // voice mode until the old Promise eventually settles.
      this.translationActionGeneration += 1;
      this.translationActionInFlight = false;
      debug.log(
        "[voice-menu] invalidated stale translation action after mode switch",
        {
          previousMode,
          nextMode,
          generation: this.translationActionGeneration,
        },
      );
    }

    const actionGeneration = ++this.translationActionGeneration;
    this.translationActionInFlight = true;
    try {
      await this.startTranslationFlow(videoHandler);
    } finally {
      if (this.translationActionGeneration === actionGeneration) {
        this.translationActionInFlight = false;
      }
    }
  }

  private openSettingsFromOverlay() {
    this.videoHandler?.subtitlesWidget?.releaseTooltip();
    this.videoHandler?.overlayVisibility?.cancel();
    this.videoHandler?.overlayVisibility?.show();
    this.votSettingsView.open();
  }

  private async stopTranslationAndWait(videoHandler: VideoHandler) {
    await videoHandler.stopTranslation();
    await videoHandler.waitForPendingStopTranslate();
    await this.waitForTranslationActionSettled();
  }

  private async restartDriveTranslationIfActive() {
    const videoHandler = this.videoHandler;
    if (!videoHandler || !this.votOverlayView?.isInitialized()) {
      return;
    }

    if (!videoHandler.hasActiveSource()) {
      return;
    }

    try {
      await this.stopTranslationAndWait(videoHandler);
      await this.handleTranslationBtnClick();
    } catch (err) {
      debug.warn(
        "[FORK] Failed to restart translation after Drive change",
        err,
      );
    }
  }

  async applyDriveFromLanguage(value: string) {
    if (!this.videoHandler) {
      return;
    }
    this.videoHandler.translateFromLang = value as any;

    if (this.videoHandler.videoData) {
      this.videoHandler.videoManager.rememberUserLanguageSelection(
        this.videoHandler.videoData.videoId,
        value as any,
      );
    }

    this.videoHandler.setSelectMenuValues(
      value as any,
      this.videoHandler.videoData?.responseLanguage ??
        this.videoHandler.translateToLang,
    );
    await this.videoHandler.ensureSubtitlesForCurrentLangPair?.();
    await this.videoHandler.updateSubtitlesLangSelect?.();
    await this.restartDriveTranslationIfActive();
  }

  async applyDriveToLanguage(value: string) {
    if (!this.videoHandler) {
      return;
    }

    this.data.responseLanguage = value as any;
    void votStorage.set("responseLanguage", value as any);

    this.videoHandler.setSelectMenuValues(
      (this.videoHandler.videoData?.detectedLanguage ??
        this.videoHandler.translateFromLang) as any,
      value as any,
    );
    await this.videoHandler.ensureSubtitlesForCurrentLangPair?.();
    await this.videoHandler.updateSubtitlesLangSelect?.();
    this.videoHandler.summarizerController?.onTargetLanguageChanged(
      String(value),
    );
    await this.restartDriveTranslationIfActive();
  }

  async applyDriveSubtitles(value: string) {
    if (!this.videoHandler) {
      return;
    }

    await this.videoHandler.changeSubtitlesLang(value);
    this.videoHandler.summarizerController?.onTargetLanguageChanged();
  }

  applyDriveVideoVolume(volume: number) {
    if (!this.videoHandler) {
      return;
    }

    const overlayView = this.votOverlayView;
    const nextVolume = clamp(Math.round(volume), 0, 100);
    if (overlayView?.isInitialized() && overlayView.videoVolumeSlider) {
      overlayView.videoVolumeSlider.value = nextVolume;
    }

    this.videoHandler.setVideoVolume(nextVolume / 100);
    this.videoHandler.applyManualVideoVolumeOverride(nextVolume / 100);
    if (!this.data.syncVolume) {
      this.videoHandler.onVideoVolumeSliderSynced(nextVolume);
      return;
    }

    this.videoHandler.syncVolumeWrapper("video", nextVolume);
  }

  applyDriveTranslationVolume(volume: number) {
    if (!this.videoHandler) {
      return;
    }

    const overlayView = this.votOverlayView;
    const maxVolume =
      overlayView?.isInitialized() && overlayView.translationVolumeSlider
        ? overlayView.translationVolumeSlider.max
        : this.data.audioBooster
          ? maxAudioVolume
          : 100;
    const nextVolume = clamp(Math.round(volume), 0, maxVolume);

    if (overlayView?.isInitialized() && overlayView.translationVolumeSlider) {
      overlayView.translationVolumeSlider.value = nextVolume;
    } else if (this.data.defaultVolume !== nextVolume) {
      this.data.defaultVolume = nextVolume;
      void votStorage.set("defaultVolume", nextVolume);
    }

    this.syncTranslationVolume(nextVolume);
  }

  private syncTranslationVolume(nextVolume: number) {
    this.videoHandler.syncTranslationPlaybackVolume();
    if (!this.data.syncVolume) {
      this.videoHandler.onTranslationVolumeSliderSynced(nextVolume);
      return;
    }

    const syncResult = this.videoHandler.syncVolumeWrapper(
      "translation",
      nextVolume,
    );
    if (typeof syncResult?.nextVideo === "number") {
      this.videoHandler.applyManualVideoVolumeOverride(
        syncResult.nextVideo / 100,
      );
    }
  }

  applyDriveSyncVolume(enabled: boolean) {
    if (!this.videoHandler) {
      return;
    }

    this.data.syncVolume = enabled;
    this.updateVolumeLink(enabled);
  }

  private updateVolumeLink(enabled: boolean) {
    if (!this.videoHandler) return;
    this.videoHandler.setupAudioSettings();
    if (!enabled) {
      return;
    }

    this.withInitializedOverlayView((overlayView) => {
      const videoSlider = overlayView.videoVolumeSlider;
      const translationSlider = overlayView.translationVolumeSlider;
      if (!videoSlider || !translationSlider) {
        return;
      }

      this.videoHandler?.syncTranslationPlaybackVolume();
      this.videoHandler?.resetVolumeLinkState(
        Number(videoSlider.value),
        Number(translationSlider.value),
      );
    });
  }

  applyDriveEnabledAutoVolume(enabled: boolean) {
    this.data.enabledAutoVolume = enabled;
    if (this.videoHandler) {
      this.videoHandler.smartVolumeManualTarget = undefined;
      this.videoHandler.setupAudioSettings();
    }
  }

  applyDriveSmartDucking(enabled: boolean) {
    this.data.enabledSmartDucking = enabled;
    if (this.videoHandler) {
      this.videoHandler.smartVolumeManualTarget = undefined;
      this.videoHandler.setupAudioSettings();
    }
  }

  applyDriveAutoVolume(volume: number) {
    const nextVolume = clamp(Math.round(volume), 0, 100);
    this.data.autoVolume = nextVolume;
    if (this.videoHandler) {
      this.videoHandler.smartVolumeManualTarget = undefined;
      this.videoHandler.setupAudioSettings();
    }
  }

  applyDriveShowVideoSlider(checked: boolean) {
    this.data.showVideoSlider = checked;

    this.updateVideoSliderVisibility();
  }

  private updateVideoSliderVisibility() {
    this.withInitializedOverlayView((overlayView) => {
      if (!overlayView.videoVolumeSlider || !overlayView.votButton) {
        return;
      }

      const shouldHide =
        !this.data.showVideoSlider ||
        overlayView.votButton.status !== "success";
      if (!shouldHide) {
        this.videoHandler?.syncVideoVolumeSlider();
      }
      overlayView.videoVolumeSlider.hidden = shouldHide;
    });
  }

  applyDriveAudioBooster(enabled: boolean) {
    this.data.audioBooster = enabled;

    this.updateTranslationVolumeRange();
  }

  private updateTranslationVolumeRange() {
    this.videoHandler?.audioPlayer?.refreshAudioGraphSettings?.();
    this.withInitializedOverlayView((overlayView) => {
      if (!overlayView.translationVolumeSlider) {
        return;
      }

      const currentVolume = overlayView.translationVolumeSlider.value;
      const maxVolume = this.data.audioBooster ? maxAudioVolume : 100;
      overlayView.translationVolumeSlider.max = maxVolume;
      const nextVolume = clamp(currentVolume, 0, maxVolume);
      overlayView.translationVolumeSlider.value = nextVolume;
      if (this.data.defaultVolume !== nextVolume) {
        this.data.defaultVolume = nextVolume;
        void votStorage.set("defaultVolume", nextVolume);
      }
      this.videoHandler?.onTranslationVolumeSliderSynced(nextVolume);
      this.videoHandler?.syncTranslationPlaybackVolume();
    });
  }

  async applyDriveUseLivelyVoice(enabled: boolean) {
    const previousMode = this.data.useLivelyVoice ? "lively" : "standard";
    const nextMode = enabled ? "lively" : "standard";

    if (
      this.deferVoiceModeChangeDuringSourceAudioUpload(
        previousMode,
        nextMode,
        "google-drive-top-frame",
      )
    ) {
      return;
    }

    this.data.useLivelyVoice = enabled;

    if (!this.videoHandler) {
      return;
    }

    if (!this.videoHandler.hasActiveSource() && !this.isTranslationBusy()) {
      return;
    }

    await this.applyVoiceModeSelection(previousMode, nextMode);
  }

  private bindSettingsViewEvents() {
    const settingsView = this.votSettingsView;
    if (!settingsView) {
      return;
    }

    settingsView
      .addEventListener("click:restoreTranslation", async (method) => {
        try {
          await this.handleRestoreTranslationClick(method);
        } catch (error) {
          debug.warn("[FORK] Failed to restore translation", error);
        }
      })
      .addEventListener("update:account", async (account) => {
        if (!this.videoHandler) {
          return;
        }

        this.videoHandler.votClient.apiToken = account?.token;
      })
      .addEventListener("change:autoTranslate", async (checked) => {
        const videoHandler = this.videoHandler;
        if (checked && videoHandler && !videoHandler.hasActiveSource()) {
          await this.handleTranslationBtnClick();
        }
      })
      .addEventListener("change:autoSubtitles", async (checked) => {
        if (!this.videoHandler?.videoData?.videoId) return;
        if (!checked) {
          await this.videoHandler.changeSubtitlesLang("disabled");
          return;
        }
        await this.videoHandler.enableSubtitlesForCurrentLangPair();
      })
      .addEventListener("change:showVideoVolume", () => {
        this.updateVideoSliderVisibility();
      })
      .addEventListener("change:audioBooster", () => {
        this.updateTranslationVolumeRange();
      })
      .addEventListener("change:syncVolume", (checked) => {
        this.updateVolumeLink(checked);
      })
      .addEventListener("change:useLivelyVoice", (checked) => {
        if (!this.videoHandler) {
          return;
        }

        this.votOverlayView?.syncVoiceModeUi();

        const nextMode = checked ? "lively" : "standard";
        const previousMode = checked ? "standard" : "lively";

        if (
          this.deferVoiceModeChangeDuringSourceAudioUpload(
            previousMode,
            nextMode,
            "settings",
          )
        ) {
          this.runDetached(
            votStorage.set("useLivelyVoice", previousMode === "lively"),
            "Failed to restore voice mode selection",
          );
          return;
        }

        this.runDetached(
          this.applyVoiceModeSelection(previousMode, nextMode),
          "Failed to apply voice mode change",
        );
      })
      .addEventListener("change:subtitlesHighlightWords", (checked) => {
        this.updateSubtitlesWidgetSetting(
          checked,
          this.data.highlightWords,
          (widget, value) => {
            widget.setHighlightWords(value);
          },
        );
      })
      .addEventListener("change:subtitlesSmartLayout", (checked) => {
        this.updateSubtitlesWidgetSetting(
          checked,
          this.data.subtitlesSmartLayout,
          (widget, value) => {
            widget.setSmartLayout(value);
          },
        );
      })
      .addEventListener("input:subtitlesMaxLength", (value) => {
        this.updateSubtitlesWidgetSetting(
          value,
          this.data.subtitlesMaxLength,
          (widget, nextValue) => {
            widget.setMaxLength(nextValue);
          },
        );
      })
      .addEventListener("input:subtitlesFontSize", (value) => {
        this.updateSubtitlesWidgetSetting(
          value,
          this.data.subtitlesFontSize,
          (widget, nextValue) => {
            widget.setFontSize(nextValue);
          },
        );
      })
      .addEventListener("select:subtitlesFontFamily", (item) => {
        this.updateSubtitlesWidgetSetting(
          item,
          this.data.subtitlesFontFamily,
          (widget, nextValue) => {
            widget.setFontFamily(nextValue);
          },
        );
      })
      .addEventListener("input:subtitlesBackgroundOpacity", (value) => {
        this.updateSubtitlesWidgetSetting(
          value,
          this.data.subtitlesOpacity,
          (widget, nextValue) => {
            widget.setOpacity(nextValue);
          },
        );
      })
      .addEventListener("change:proxyWorkerHost", (_value) => {
        if (!this.videoHandler) {
          return;
        }

        // Proxy host changes invalidate cached requests/URLs and should stop
        // the current translation session.
        this.runDetached(
          this.videoHandler.handleProxySettingsChanged("proxyWorkerHost"),
          "Failed to apply proxyWorkerHost change",
        );
      })
      .addEventListener("select:proxyTranslationStatus", () => {
        // Switching proxy mode changes request routing. Drop stale cache and
        // stop translation so the next run starts with fresh settings.
        if (!this.videoHandler) {
          return;
        }

        this.runDetached(
          this.videoHandler.handleProxySettingsChanged(
            "proxyTranslationStatus",
          ),
          "Failed to apply proxyTranslationStatus change",
        );
      })
      .addEventListener("change:useNewAudioPlayer", () => {
        this.restartAudioPlayer();
      })
      .addEventListener("change:onlyBypassMediaCSP", () => {
        this.restartAudioPlayer();
      })
      .addEventListener("select:translationTextService", () => {
        this.withSubtitlesWidget((widget) => {
          widget.resetTranslationContext(true);
        });
      })
      .addEventListener("change:showPiPButton", () => {
        this.withInitializedOverlayView((overlayView) => {
          if (!overlayView.votButton) {
            return;
          }

          overlayView.votButton.showPiPButton(overlayView.pipButtonVisible);
        });
      })
      .addEventListener("select:buttonPosition", (item) => {
        this.withInitializedOverlayView((overlayView) => {
          const preferredPosition = this.data.buttonPos ?? item;
          const { position, direction } =
            overlayView.calcButtonLayout(preferredPosition);
          overlayView.updateButtonLayout(position, direction);
          overlayView.syncVoiceModeUi();
        });
      })
      .addEventListener("select:menuLanguage", async () => {
        await this.reloadMenu();
        if (this.votGlobalPortal) {
          this.videoHandler?.summarizerController?.updateMount(
            this.votGlobalPortal,
          );
        }
        this.videoHandler?.summarizerController?.onTargetLanguageChanged();
      })
      .addEventListener("click:bugReport", () => {
        if (!this.videoHandler) {
          return;
        }

        const params = new URLSearchParams(
          this.videoHandler.collectReportInfo(),
        ).toString();

        globalThis
          .open(`${repositoryUrl}/issues/new?${params}`, "_blank")
          ?.focus();
      })
      .addEventListener("click:resetSettings", async () => {
        await votStorage.reset();

        globalThis.location.reload();
      });
  }
  async downloadCurrentSubtitles() {
    await this.handleDownloadSubtitlesClick();
  }
  private async handleDownloadTranslationClick() {
    const overlayView = this.votOverlayView;
    const videoHandler = this.videoHandler;
    if (
      !overlayView?.isInitialized() ||
      !videoHandler?.downloadTranslationUrl ||
      !videoHandler.videoData
    ) {
      return;
    }

    const downloadButton = overlayView.downloadTranslationButton;
    const downloadUrl = videoHandler.downloadTranslationUrl;
    const filename = this.data.downloadWithName
      ? clearFileName(videoHandler.getDownloadBaseName())
      : `translation_${videoHandler.videoData.videoId}`;
    const isMobile = this.isLikelyMobileDownloadContext();
    const saveOptions: DownloadBlobOptions = { preferShare: isMobile };

    const setProgress = (progress: number) => {
      if (downloadButton) {
        downloadButton.progress = progress;
      }
    };

    setProgress(0);
    try {
      await this.downloadTranslationAudio(
        downloadUrl,
        filename,
        setProgress,
        saveOptions,
      );
    } catch (err) {
      console.error("[FORK] Download translation failed:", err);
      if (!this.triggerUrlDownload(downloadUrl, `${filename}.mp3`)) {
        globalThis.open(downloadUrl, "_blank")?.focus();
      }
    } finally {
      setProgress(0);
    }
  }

  private async downloadTranslationAudio(
    downloadUrl: string,
    filename: string,
    onProgress: (progress: number) => void,
    saveOptions: DownloadBlobOptions,
  ) {
    // Download the full audio. A range request (bytes=0-0) only returns a tiny
    // fragment (~1 byte + headers), which results in a silent ~5KB file.
    const response = await GM_fetch(downloadUrl, { timeout: 0 });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    await downloadTranslation(response, filename, onProgress, saveOptions);
  }

  private async handleDownloadSubtitlesClick() {
    const videoHandler = this.videoHandler;
    if (!videoHandler?.yandexSubtitles || !videoHandler.videoData) {
      return;
    }

    const subsFormat = this.data.subtitlesDownloadFormat ?? "json";
    const subsContent = serializeProcessedSubtitles(
      videoHandler.yandexSubtitles,
      subsFormat,
      {
        assTitle:
          videoHandler.videoData.localizedTitle ??
          videoHandler.videoData.title ??
          videoHandler.videoData.downloadTitle,
      },
    );
    const blob = new Blob(
      [
        subsFormat === "json"
          ? JSON.stringify(subsContent)
          : (subsContent as string),
      ],
      {
        type: "text/plain",
      },
    );
    const filename = this.data.downloadWithName
      ? clearFileName(videoHandler.getDownloadBaseName())
      : `subtitles_${videoHandler.videoData.videoId}`;
    const targetFilename = `${filename}.${subsFormat}`;
    const isMobile = this.isLikelyMobileDownloadContext();
    const saveOptions: DownloadBlobOptions = { preferShare: isMobile };

    await downloadBlob(blob, targetFilename, saveOptions);
  }

  async reloadMenu() {
    if (this.menuReloadInFlight) return this;
    this.menuReloadInFlight = true;
    try {
      return await this.rebuildMenu();
    } finally {
      this.menuReloadInFlight = false;
    }
  }

  private async rebuildMenu() {
    if (!this.votOverlayView?.isInitialized()) {
      throw new Error("[FORK] OverlayView isn't initialized");
    }

    // Preserve overlay state across UI rebuild.
    const prevButtonOpacity = this.votOverlayView.votButton.opacity;
    const prevButtonHidden = this.votOverlayView.votButton.container.hidden;
    const prevMenuHidden = this.votOverlayView.votMenu.hidden;
    const prevButtonPos = this.data.buttonPos ?? "default";
    const settingsWasOpen =
      this.votSettingsView?.dialog?.container?.hidden === false;

    try {
      await this.videoHandler?.stopTranslation();
    } catch (err) {
      debug.warn("[FORK] Failed to stop translation before menu reload", err);
    }
    this.release();
    this.initUI();
    this.initUIEvents();
    if (!this.videoHandler) {
      return this;
    }

    // Restore button/menu visibility + layout.
    try {
      const { position, direction } =
        this.votOverlayView.calcButtonLayout(prevButtonPos);
      this.votOverlayView.updateButtonLayout(position, direction);
      this.votOverlayView.votMenu.hidden = prevMenuHidden;
      this.votOverlayView.votButton.container.hidden = prevButtonHidden;
      this.votOverlayView.votButton.opacity = prevButtonOpacity;
      this.votOverlayView.syncVoiceModeUi();
    } catch (err) {
      debug.warn(
        "[FORK] Failed to restore overlay state after menu reload",
        err,
      );
    }

    // Re-bind overlay visibility interactions (overlay elements were recreated).
    try {
      this.videoHandler.rebindOverlayVisibilityTargets();
    } catch (err) {
      debug.warn("[FORK] Failed to rebind overlay visibility targets", err);
    }

    // Keep settings open when language changes (better UX).
    if (settingsWasOpen) {
      try {
        this.votSettingsView?.open();
      } catch (err) {
        debug.warn("[FORK] Failed to reopen settings after menu reload", err);
      }
    }

    await this.videoHandler.updateSubtitlesLangSelect();
    const widget = this.videoHandler.subtitlesWidget;
    if (widget) {
      widget.resetTranslationContext(true);
    }

    return this;
  }

  async handleRestoreTranslationClick(method: YouTubeRestoreMethod) {
    const videoHandler = this.videoHandler;
    if (!videoHandler || videoHandler.site.host !== "youtube") return this;

    // Resolve the current video first so the one-shot flag is tied to exactly
    // one YouTube video and can never leak to the next navigation.
    const videoData = await this.getVideoDataForTranslation(videoHandler);
    if (!videoData.videoId) return this;

    if (videoHandler.hasActiveSource() || this.isTranslationBusy()) {
      await this.stopTranslationAndWait(videoHandler);
    }

    if (videoHandler.videoData?.videoId !== videoData.videoId) return this;

    const finishRestore =
      videoHandler.translationHandler.enableYouTubeReprocessOnce(
        videoData.videoId,
        videoData.responseLanguage,
        method,
      );
    try {
      await this.runTranslationAction(videoHandler);
      return this;
    } finally {
      finishRestore();
    }
  }

  // Automatic startup must never toggle an already active translation off.
  async startAutomaticTranslation(): Promise<AutoTranslationOutcome> {
    const handler = this.videoHandler;
    if (!handler || !this.votOverlayView?.isInitialized()) return "not-ready";
    if (handler.hasActiveSource()) return "handled";
    return this.handleTranslationAction(false, true);
  }

  async handleTranslationBtnClick(
    preserveYouTubeReprocess = false,
    automatic = false,
  ) {
    await this.handleTranslationAction(preserveYouTubeReprocess, automatic);
    return this;
  }

  private async handleTranslationAction(
    preserveYouTubeReprocess: boolean,
    automatic: boolean,
  ): Promise<AutoTranslationOutcome> {
    if (!this.votOverlayView?.isInitialized()) {
      throw new Error("[FORK] OverlayView isn't initialized");
    }

    const videoHandler = this.videoHandler;
    if (!videoHandler) {
      return "not-ready";
    }

    // A normal Translate/voice-mode action must never inherit a pending
    // one-shot reprocessing flag from an interrupted or stale action. The
    // explicit New Translation path is the only caller allowed to preserve it.
    if (!preserveYouTubeReprocess) {
      videoHandler.translationHandler.cancelYouTubeReprocess(
        "normal translation action",
      );
    }

    debug.log("[handleTranslationBtnClick] click translationBtn", {
      preserveYouTubeReprocess,
    });

    if (videoHandler.isAwaitingAutoplayRecovery()) {
      debug.log("[handleTranslationBtnClick] resume pending autoplay recovery");
      await videoHandler.resumePendingAutoplayRecovery("button");
      return "handled";
    }

    // Реально выключаем только если перевод уже играет
    if (videoHandler.hasActiveSource()) {
      if (automatic) return "handled";
      debug.log("[handleTranslationBtnClick] stop active translation");
      await videoHandler.stopTranslation();
      return "handled";
    }

    // Если уже идёт запуск перевода — игнорируем повторный вызов
    if (
      this.translationActionInFlight ||
      this.votOverlayView.votButton.loading
    ) {
      debug.log("[handleTranslationBtnClick] ignore re-entry while loading");
      return "not-ready";
    }

    return this.runTranslationAction(videoHandler, automatic);
  }

  private async runTranslationAction(
    videoHandler: VideoHandler,
    automatic = false,
  ): Promise<AutoTranslationOutcome> {
    const actionGeneration = ++this.translationActionGeneration;
    this.translationActionInFlight = true;

    try {
      return await this.startTranslationFlow(videoHandler, automatic);
    } catch (err) {
      if (this.isAbortError(err)) {
        this.transformBtn("none", localizationProvider.get("translateVideo"));
        return "not-ready";
      }

      if (
        automatic &&
        err instanceof VOTLocalizedError &&
        (err.unlocalizedMessage === "VOTStartVideoForTranslation" ||
          err.unlocalizedMessage === "VOTAudioNotYetAvailable")
      ) {
        videoHandler.syncSourceAudioAvailabilityUi();
        return "not-ready";
      }

      console.error("[FORK]", err);

      if (!(err instanceof Error)) {
        this.transformBtn("error", String(err));
        return "handled";
      }

      const message =
        err.name === "VOTLocalizedError"
          ? (err as VOTLocalizedError).localizedMessage
          : err.message;

      this.transformBtn("error", message);
    } finally {
      if (this.translationActionGeneration === actionGeneration) {
        this.translationActionInFlight = false;
      }
    }

    return "handled";
  }

  private async getVideoDataForTranslation(videoHandler: VideoHandler) {
    if (!videoHandler.videoData?.videoId) {
      videoHandler.videoData = await videoHandler.getVideoData();
    }

    if (this.shouldRefreshVideoDataBeforeTranslation(videoHandler)) {
      videoHandler.videoData = await videoHandler.getVideoData();
    }

    if (!videoHandler.videoData?.videoId) {
      throw new VOTLocalizedError("VOTNoVideoIDFound");
    }

    return videoHandler.videoData;
  }

  private shouldRefreshVideoDataBeforeTranslation(videoHandler: VideoHandler) {
    return (
      videoHandler.site.host === "vk" &&
      videoHandler.site.additionalData === "clips"
    );
  }

  private isAbortError(error: unknown) {
    return isAbortError(error);
  }

  private isLoadingText(text: string) {
    // Localization keys have historically varied in casing across builds.
    const delayed = localizationProvider.get("TranslationDelayed");
    return (
      typeof text === "string" &&
      (text.includes(localizationProvider.get("translationTake")) ||
        (delayed ? text.includes(delayed) : false))
    );
  }

  transformBtn(status: Status, text: string, { preserveText = false } = {}) {
    if (!this.votOverlayView?.isInitialized()) {
      throw new Error("[FORK] OverlayView isn't initialized");
    }

    const loading = status === "error" && this.isLoadingText(text);
    const label =
      (status === "error" || status === "disabled") && !loading && !preserveText
        ? getShortTranslationError(text, (key) => localizationProvider.get(key))
        : text;
    if (status === "error" && label !== text) {
      debug.log("[VOT] Translation error details", text);
    }
    this.votOverlayView.votButton.status = status;
    this.votOverlayView.votButton.loading = loading;
    this.votOverlayView.votButton.setText(label);
    this.votOverlayView.votButtonTooltip.setContent(label);
    this.votOverlayView.syncVoiceModeUi();
    dispatchGoogleDriveBridgeSync();
    return this;
  }

  release() {
    if (!this.isInitialized()) {
      return this;
    }

    if (
      /^(m|music)\.youtube\.com$/i.test(
        String(globalThis.location.hostname || ""),
      )
    ) {
      console.log("[FORK][mobile-overlay][ui] UIManager release");
    }

    // Release child views before removing the shared portal.
    // Each view is now idempotent and releases events before DOM.
    this.votOverlayView?.release();
    this.votSettingsView?.release();
    this.votGlobalPortal?.remove();
    this.overlayEventsBound = false;
    this.settingsEventsBound = false;

    this.initialized = false;
    return this;
  }

  private withInitializedOverlayView(
    callback: (overlayView: OverlayView) => void,
  ) {
    if (!this.votOverlayView?.isInitialized()) {
      return;
    }

    callback(this.votOverlayView);
  }

  private withSubtitlesWidget(
    callback: (widget: NonNullable<VideoHandler["subtitlesWidget"]>) => void,
  ) {
    const widget = this.videoHandler?.subtitlesWidget;
    if (!widget) {
      return;
    }

    callback(widget);
  }

  private updateSubtitlesWidgetSetting<T>(
    nextValue: T,
    storedValue: T | undefined,
    apply: (
      widget: NonNullable<VideoHandler["subtitlesWidget"]>,
      value: T,
    ) => void,
  ) {
    this.withSubtitlesWidget((widget) => {
      apply(widget, storedValue ?? nextValue);
    });
  }

  private runDetached(task: Promise<unknown>, errorMessage: string) {
    void task.catch((err) => {
      debug.warn(`[FORK] ${errorMessage}`, err);
    });
  }

  private triggerUrlDownload(url: string, filename: string): boolean {
    try {
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      // Cross-origin downloads can ignore `download`; keep navigation off the
      // current tab in that case.
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      a.remove();
      return true;
    } catch {
      return false;
    }
  }

  private isLikelyMobileDownloadContext(): boolean {
    if (
      this.videoHandler?.site.additionalData === "mobile" ||
      this.videoHandler?.site.additionalData === "music"
    ) {
      return true;
    }

    return (
      typeof matchMedia === "function" &&
      matchMedia("(pointer: coarse)").matches
    );
  }

  private restartAudioPlayer() {
    void this.restartAudioPlayerSafely();
  }

  private async restartAudioPlayerSafely() {
    const videoHandler = this.videoHandler;
    if (!videoHandler) {
      return;
    }

    try {
      await videoHandler.stopTranslate();
      videoHandler.createPlayer();
    } catch (err) {
      debug.warn("[FORK] Failed to restart audio player", err);
    }
  }
}
