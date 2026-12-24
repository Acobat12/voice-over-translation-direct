import type { ServiceConf, VideoService } from "@vot.js/ext/types/service";
import type { RequestLang, ResponseLang } from "@vot.js/shared/types/data";
import type { CacheSubtitle } from "../types/core/cacheManager";
import type { StorageData } from "../types/storage";
import debug from "../utils/debug";
import { containsCrossShadow } from "../utils/dom";
import { hasResolvableMediaSource } from "../utils/media";
import {
  getPageKey,
  isMobileYouTubePage,
  isVkPage,
} from "../utils/pageContext";
import type { VideoData } from "../videoHandler/shared";
import { findConnectedContainerBySelector } from "./containerResolution";
import {
  hideLifecycleOverlay,
  resetAndHideLifecycle,
  resetLifecycleTranslation,
} from "./lifecycleShared";
import type { SourceAudioAvailabilityState } from "./sourceAudioAvailability";

interface LifecycleOverlayView {
  showUpdateNoticeForVideo?(videoKey: string): Promise<void>;
  votButton: { container: HTMLElement; opacity: number };
  votMenu: { container: HTMLElement; hidden: boolean };
}

interface LifecycleUIManager {
  votOverlayView: LifecycleOverlayView;
}

interface VideoLifecycleHost {
  video: HTMLVideoElement;
  site: ServiceConf<VideoService>;
  container: HTMLElement;
  firstPlay: boolean;
  stopTranslation(): void | Promise<void>;
  resetSubtitlesWidget(): void;
  uiManager: LifecycleUIManager;
  getVideoData(): Promise<VideoData | undefined>;
  cacheManager: {
    getSubtitles(key: string): CacheSubtitle[] | undefined;
  };
  updateSubtitlesLangSelect(): Promise<void>;
  setSelectMenuValues(from: RequestLang, to: ResponseLang): void;
  translateToLang: ResponseLang | string;
  data: Partial<StorageData>;
  subtitles: CacheSubtitle[];
  subtitlesCacheKey: string | null;
  videoData?: VideoData;
  actionsAbortController?: AbortController;
  resetActionsAbortController?(reason?: unknown): void;
  getSubtitlesCacheKey(
    videoId: string,
    detectedLanguage: RequestLang,
    responseLanguage: ResponseLang,
  ): string;
  translationOrchestrator: {
    reset(): void;
    runAutoTranslationIfEligible(): Promise<void>;
  };
  enableSubtitlesForCurrentLangPair(): Promise<unknown>;
  queueOverlayAutoHide?(): void;
  onPrimaryAttachReady?(): void;
  syncSourceAudioAvailabilityUi(options?: {
    forceVisible?: boolean;
  }): SourceAudioAvailabilityState;
}

export class VideoLifecycleController {
  private readonly host: VideoLifecycleHost;
  private lifecycleGeneration = 0;
  private lastSetCanPlaySourceKey = "";
  private activeSetCanPlaySourceKey = "";
  private setCanPlayRequested = false;
  private setCanPlayLoopPromise?: Promise<void>;
  private autoRetryTimer?: ReturnType<typeof setTimeout>;
  private autoRetryAttempts = 0;
  private deferredAutoStartupTimer?: ReturnType<typeof setTimeout>;

  constructor(host: VideoLifecycleHost) {
    this.host = host;
  }

  private logMobileOverlay(message: string, details?: unknown): void {
    if (!isMobileYouTubePage()) {
      return;
    }

    console.log(
      `[FORK][mobile-overlay][lifecycle-controller] ${message}`,
      details ?? {},
    );
  }

  private isGracefulMobileYouTubeSite(): boolean {
    return (
      this.host.site.host === "youtube" &&
      (this.host.site.additionalData === "mobile" ||
        this.host.site.additionalData === "music")
    );
  }

  private shouldKeepOverlayAlive(expectedPageKey?: string): boolean {
    if (!this.isGracefulMobileYouTubeSite()) {
      return false;
    }

    return getPageKey() === (expectedPageKey ?? getPageKey());
  }

  private isStale(generation: number) {
    return generation !== this.lifecycleGeneration;
  }

  private resetActions(reason: string): void {
    if (typeof this.host.resetActionsAbortController === "function") {
      this.host.resetActionsAbortController(reason);
      return;
    }
    this.host.actionsAbortController?.abort(reason);
  }

  private invalidateActiveSession(reason: string): void {
    this.clearDeferredAutoStartup();
    this.clearAutoRetry();
    if (this.lifecycleGeneration === 0) return;
    this.lifecycleGeneration += 1;
    this.resetActions(`[VideoLifecycle] ${reason}`);
    debug.log(
      `[VideoLifecycle] cancelled active session (active: ${this.lifecycleGeneration})`,
      { reason },
    );
  }

  private startSession(reason: string): number {
    this.clearAutoRetry();
    this.autoRetryAttempts = 0;
    this.lifecycleGeneration += 1;
    const sessionId = this.lifecycleGeneration;
    this.resetActions(`[VideoLifecycle][session:${sessionId}] ${reason}`);
    debug.log(`[VideoLifecycle][session:${sessionId}] started`, { reason });
    return sessionId;
  }

  private shouldAbortHandleSrcChanged(callId: number, stage: string): boolean {
    if (!this.isStale(callId)) {
      return false;
    }

    debug.log(
      `[VideoLifecycle][session:${callId}] handleSrcChanged aborted at ${stage} (active: ${this.lifecycleGeneration})`,
    );
    return true;
  }

  private showOverlayButton(overlayView: LifecycleOverlayView): void {
    overlayView.votButton.container.hidden = false;
    overlayView.votButton.opacity = 1;
    this.host.queueOverlayAutoHide?.();
  }

  teardown() {
    this.logMobileOverlay("teardown controller", {
      pageKey: getPageKey(),
      videoId: this.host.videoData?.videoId,
    });
    this.clearDeferredAutoStartup();
    this.setCanPlayRequested = false;
    this.invalidateActiveSession("teardown");
  }

  private clearDeferredAutoStartup(): void {
    if (this.deferredAutoStartupTimer === undefined) {
      return;
    }

    clearTimeout(this.deferredAutoStartupTimer);
    this.deferredAutoStartupTimer = undefined;
  }

  private clearAutoRetry(): void {
    if (this.autoRetryTimer !== undefined) clearTimeout(this.autoRetryTimer);
    this.autoRetryTimer = undefined;
  }

  private scheduleAutoRetry(sessionId: number, sourceKey: string): void {
    if (
      this.autoRetryTimer !== undefined ||
      this.autoRetryAttempts >= 30 ||
      this.isStale(sessionId) ||
      !this.host.firstPlay ||
      !this.host.data.autoTranslate ||
      !this.host.videoData?.videoId
    )
      return;
    this.autoRetryTimer = setTimeout(async () => {
      this.autoRetryTimer = undefined;
      if (
        this.isStale(sessionId) ||
        this.getCurrentSourceKey() !== sourceKey ||
        !this.host.firstPlay ||
        !this.host.data.autoTranslate
      )
        return;
      this.autoRetryAttempts++;
      try {
        await this.host.translationOrchestrator.runAutoTranslationIfEligible();
      } catch (error) {
        debug.log("[VideoLifecycle] auto retry failed", error);
        return;
      }
      this.scheduleAutoRetry(sessionId, sourceKey);
    }, 1000);
  }

  private shouldDeferAutoStartup(): boolean {
    return this.host.site.host === "youtube" && !this.host.site.additionalData;
  }

  private hasAutoStartupWork(): boolean {
    return Boolean(
      this.host.data.autoTranslate || this.host.data.autoSubtitles,
    );
  }

  private async runAutoStartupSequence(
    sessionId: number,
    mode: "immediate" | "deferred",
  ): Promise<void> {
    if (mode === "immediate") {
      const autoSubtitlesPromise = this.runAutoSubtitlesIfEnabled(sessionId);
      await this.host.translationOrchestrator.runAutoTranslationIfEligible();
      if (this.isStale(sessionId)) {
        debug.log(
          `[VideoLifecycle][session:${sessionId}] auto-translation result ignored (stale session)`,
        );
        return;
      }

      await autoSubtitlesPromise;
      if (this.isStale(sessionId)) {
        debug.log(
          `[VideoLifecycle][session:${sessionId}] auto-subtitles result ignored (stale session)`,
        );
      }
      return;
    }

    await this.host.translationOrchestrator.runAutoTranslationIfEligible();
    if (this.isStale(sessionId)) {
      debug.log(
        `[VideoLifecycle][session:${sessionId}] deferred auto-translation ignored (stale session)`,
      );
      return;
    }

    await this.runAutoSubtitlesIfEnabled(sessionId);
    if (this.isStale(sessionId)) {
      debug.log(
        `[VideoLifecycle][session:${sessionId}] deferred auto-subtitles ignored (stale session)`,
      );
    }
  }

  private scheduleDeferredAutoStartup(
    sessionId: number,
    sourceKey: string,
  ): void {
    if (!this.hasAutoStartupWork()) {
      return;
    }

    this.clearDeferredAutoStartup();
    this.deferredAutoStartupTimer = globalThis.setTimeout(() => {
      this.deferredAutoStartupTimer = undefined;

      if (this.isStale(sessionId)) {
        return;
      }

      if (this.getCurrentSourceKey() !== sourceKey) {
        debug.log(
          `[VideoLifecycle][session:${sessionId}] deferred auto startup skipped after source change`,
          { sourceKey },
        );
        return;
      }

      void this.runAutoStartupSequence(sessionId, "deferred").catch((err) => {
        debug.log(
          `[VideoLifecycle][session:${sessionId}] deferred auto startup failed`,
          err,
        );
      });
    }, 0);
  }

  private getCurrentSourceKey(): string {
    const hasSrcObject = this.host.video.srcObject ? "1" : "0";
    if (this.host.site.host === "youtube") {
      const path = globalThis.location.pathname;
      const stableUrlKey = `${globalThis.location.origin}${path}${globalThis.location.search}`;
      // YouTube can rotate media src values without changing the logical video:
      // Shorts often swap blob URLs, and regular pages can do the same on quality changes.
      // Keep lifecycle key URL-based so quality switches don't reset state.
      return `${stableUrlKey}||${hasSrcObject}`;
    }

    const src = this.host.video.currentSrc || this.host.video.src || "";
    return `${globalThis.location.href}||${src}||${hasSrcObject}`;
  }

  private resolveContainer(): HTMLElement {
    const { site, video, container } = this.host;

    if (!site.selector) {
      return video.parentElement ?? container;
    }

    const matched = findConnectedContainerBySelector(video, site.selector);
    if (matched) {
      return matched;
    }

    // Selector mismatch should not force an arbitrary container jump.
    if (container.isConnected && containsCrossShadow(container, video)) {
      return container;
    }

    return video.parentElement ?? container;
  }

  async setCanPlay() {
    this.setCanPlayRequested = true;
    if (this.setCanPlayLoopPromise !== undefined) {
      const incomingSourceKey = this.getCurrentSourceKey();
      if (
        this.activeSetCanPlaySourceKey &&
        incomingSourceKey !== this.activeSetCanPlaySourceKey
      ) {
        this.invalidateActiveSession(
          "setCanPlay source changed while previous trigger is running",
        );
      } else {
        debug.log("[VideoLifecycle] setCanPlay deduplicated for same source", {
          sourceKey: incomingSourceKey,
        });
      }
      return await this.setCanPlayLoopPromise;
    }

    const loopPromise = (async () => {
      while (this.setCanPlayRequested) {
        this.setCanPlayRequested = false;
        await this.runSetCanPlayOnce();
      }
    })();

    this.setCanPlayLoopPromise = loopPromise;
    try {
      await loopPromise;
    } finally {
      if (this.setCanPlayLoopPromise === loopPromise) {
        this.setCanPlayLoopPromise = undefined;
      }
    }
  }

  private async runSetCanPlayOnce() {
    const sourceKey = this.getCurrentSourceKey();
    const pageKey = getPageKey();
    if (
      this.host.videoData?.videoId &&
      sourceKey === this.lastSetCanPlaySourceKey
    ) {
      debug.log("[VideoLifecycle] setCanPlay deduplicated for same source", {
        sourceKey,
      });
      const overlayView = this.host.uiManager.votOverlayView;
      this.showOverlayButton(overlayView);
      const sourceAudioState = this.host.syncSourceAudioAvailabilityUi({
        forceVisible: true,
      });
      console.log("[FORK][source-audio] status refresh after setCanPlay", {
        sourceKey,
        kind: sourceAudioState.kind,
        ready: sourceAudioState.ready,
        audioDetected: sourceAudioState.audioDetected,
        detectionSource: sourceAudioState.detectionSource,
      });
      this.scheduleAutoRetry(this.lifecycleGeneration, sourceKey);
      if (this.shouldDeferAutoStartup()) {
        if (this.host.data.autoTranslate && this.host.firstPlay) {
          this.scheduleDeferredAutoStartup(this.lifecycleGeneration, sourceKey);
        }
        return;
      }
      if (this.host.data.autoTranslate && this.host.firstPlay) {
        await this.host.translationOrchestrator.runAutoTranslationIfEligible();
      }
      await this.runAutoSubtitlesIfEnabled(this.lifecycleGeneration);
      return;
    }

    let nextVideoData: VideoData | undefined;
    try {
      nextVideoData = await this.host.getVideoData();
    } catch (err) {
      debug.log(
        `[VideoLifecycle] getVideoData failed for source ${sourceKey}`,
        err,
      );
      this.host.videoData = undefined;
      void this.host.uiManager.votOverlayView.showUpdateNoticeForVideo?.(
        sourceKey,
      );
      debug.log(
        `[VideoLifecycle] keeping overlay visible despite getVideoData failure`,
        { sourceKey },
      );
      this.logMobileOverlay("keep overlay after getVideoData failure", {
        sourceKey,
        pageKey,
        hasResolvableMediaSource: hasResolvableMediaSource(this.host.video),
      });
      this.showOverlayButton(this.host.uiManager.votOverlayView);
      this.host.syncSourceAudioAvailabilityUi({ forceVisible: true });
      return;
    }

    if (this.getCurrentSourceKey() !== sourceKey) {
      debug.log(
        "[VideoLifecycle] discarded stale getVideoData result after source change",
        { sourceKey },
      );
      return;
    }

    this.host.videoData = nextVideoData;
    void this.host.uiManager.votOverlayView.showUpdateNoticeForVideo?.(
      nextVideoData?.videoId || sourceKey,
    );
    if (isVkPage()) {
      console.log("[FORK][VK probe] videoData", {
        videoId: nextVideoData?.videoId,
        host: nextVideoData?.host,
        url: nextVideoData?.url,
        duration: nextVideoData?.duration,
        subtitles: Array.isArray(nextVideoData?.subtitles)
          ? nextVideoData.subtitles.length
          : null,
      });
    }
    this.activeSetCanPlaySourceKey = sourceKey;
    const currentId = this.startSession(`setCanPlay (source: ${sourceKey})`);
    debug.log(`[VideoLifecycle][session:${currentId}] setCanPlay started`, {
      sourceKey,
    });

    try {
      await this.handleSrcChanged(currentId, sourceKey);

      if (this.isStale(currentId)) {
        debug.log(
          `[VideoLifecycle][session:${currentId}] setCanPlay aborted after src change (active: ${this.lifecycleGeneration})`,
        );
        return;
      }

      this.scheduleAutoRetry(currentId, sourceKey);
      if (this.shouldDeferAutoStartup()) {
        this.scheduleDeferredAutoStartup(currentId, sourceKey);
        debug.log(
          `[VideoLifecycle][session:${currentId}] deferred auto startup scheduled`,
          { sourceKey },
        );
        return;
      }

      await this.runAutoStartupSequence(currentId, "immediate");
      debug.log(`[VideoLifecycle][session:${currentId}] setCanPlay finished`);
    } finally {
      if (this.activeSetCanPlaySourceKey === sourceKey) {
        this.activeSetCanPlaySourceKey = "";
      }
    }
  }

  private async runAutoSubtitlesIfEnabled(sessionId: number): Promise<void> {
    if (!this.host.data.autoSubtitles || !this.host.videoData?.videoId) {
      return;
    }

    try {
      await this.host.enableSubtitlesForCurrentLangPair();
    } catch (err) {
      debug.log(
        `[VideoLifecycle][session:${sessionId}] auto-subtitles failed`,
        err,
      );
    }
  }

  async handleSrcChanged(callId?: number, expectedSourceKey?: string) {
    const sessionId =
      typeof callId === "number"
        ? callId
        : this.startSession("manual handleSrcChanged");
    const sourceKey =
      typeof expectedSourceKey === "string" && expectedSourceKey.length > 0
        ? expectedSourceKey
        : this.getCurrentSourceKey();
    const pageKey = getPageKey();

    if (this.shouldAbortHandleSrcChanged(sessionId, "before start")) {
      return;
    }

    debug.log(`[VideoLifecycle][session:${sessionId}] src changed`, {
      sourceKey,
    });
    this.host.translationOrchestrator.reset();
    this.host.firstPlay = true;

    const overlayView = this.host.uiManager.votOverlayView;
    if (this.shouldKeepOverlayAlive(pageKey)) {
      this.logMobileOverlay("reset lifecycle without hiding overlay", {
        sourceKey,
        pageKey,
        videoId: this.host.videoData?.videoId,
      });
      resetLifecycleTranslation(this.host, { requireVideoData: true });
      overlayView.votMenu.hidden = true;
    } else {
      resetAndHideLifecycle(this.host, overlayView, { requireVideoData: true });
    }

    const noSrc =
      !this.host.video.src &&
      !this.host.video.currentSrc &&
      !this.host.video.srcObject;
    if (noSrc && !this.shouldKeepOverlayAlive(pageKey)) {
      hideLifecycleOverlay(overlayView, { hideMenu: true });
    } else if (noSrc) {
      this.logMobileOverlay(
        "keep overlay with empty currentSrc during src change",
        {
          sourceKey,
          pageKey,
        },
      );
    }

    const nextContainer = this.resolveContainer();
    if (nextContainer !== this.host.container) {
      this.host.container = nextContainer;
    }

    if (this.shouldAbortHandleSrcChanged(sessionId, "before getVideoData")) {
      return;
    }

    this.showOverlayButton(overlayView);
    this.host.syncSourceAudioAvailabilityUi({ forceVisible: true });

    if (this.shouldAbortHandleSrcChanged(sessionId, "after getVideoData")) {
      return;
    }

    if (!this.host.videoData?.videoId) {
      debug.log(`[VideoLifecycle][session:${sessionId}] No videoId resolved`);
      debug.log(
        `[VideoLifecycle][session:${sessionId}] keeping overlay visible for manual retry`,
        { sourceKey },
      );
      this.logMobileOverlay("keep overlay without resolved videoId", {
        sourceKey,
        pageKey,
        hasResolvableMediaSource: hasResolvableMediaSource(this.host.video),
      });
      this.showOverlayButton(overlayView);
      this.host.syncSourceAudioAvailabilityUi({ forceVisible: true });
      return;
    }

    const cacheKey = this.host.getSubtitlesCacheKey(
      this.host.videoData.videoId,
      this.host.videoData.detectedLanguage,
      this.host.videoData.responseLanguage,
    );

    const cachedSubtitles = this.host.cacheManager.getSubtitles(cacheKey);
    this.host.subtitles = cachedSubtitles ?? [];
    this.host.subtitlesCacheKey =
      cachedSubtitles !== undefined ? cacheKey : null;

    await this.host.updateSubtitlesLangSelect();
    if (this.shouldAbortHandleSrcChanged(sessionId, "after subtitles update")) {
      return;
    }

    this.host.translateToLang = this.host.data.responseLanguage ?? "ru";
    this.host.setSelectMenuValues(
      this.host.videoData.detectedLanguage,
      this.host.videoData.responseLanguage,
    );

    this.showOverlayButton(overlayView);
    this.host.syncSourceAudioAvailabilityUi({ forceVisible: true });
    this.lastSetCanPlaySourceKey = sourceKey;
    this.host.onPrimaryAttachReady?.();
    debug.log(`[VideoLifecycle][session:${sessionId}] src handling finished`);
  }
}
