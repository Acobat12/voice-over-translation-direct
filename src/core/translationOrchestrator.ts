import debug from "../utils/debug";

export type AutoTranslationOutcome = "not-ready" | "handled";

export type TranslationState =
  | { status: "idle" }
  | { status: "pending"; reason: "auto" }
  | { status: "deferred"; reason: "muted" }
  | { status: "error"; message: unknown };

export interface TranslationOrchestratorDeps {
  isFirstPlay(): boolean;
  setFirstPlay(next: boolean): void;
  isAutoTranslateEnabled(): boolean;
  getVideoId(): string | undefined;
  scheduleAutoTranslate(): Promise<AutoTranslationOutcome>;
  /** Returns true if on mobile YouTube and video is currently muted */
  isMobileYouTubeMuted?(): boolean;
  /** Sets up a one-time watcher to trigger callback when video is unmuted */
  setMuteWatcher?(callback: () => void): void;
}

export class TranslationOrchestrator {
  private state: TranslationState = { status: "idle" };
  private readonly deps: TranslationOrchestratorDeps;

  constructor(deps: TranslationOrchestratorDeps) {
    this.deps = deps;
  }

  get currentState(): TranslationState {
    return this.state;
  }

  private setState(next: TranslationState) {
    this.state = next;
    debug.log("[TranslationOrchestrator] state", next);
    return next;
  }

  reset() {
    this.setState({ status: "idle" });
  }

  async runAutoTranslationIfEligible() {
    if (this.state.status !== "idle") {
      return;
    }

    const videoId = this.deps.getVideoId();
    if (
      !videoId ||
      !this.deps.isFirstPlay() ||
      !this.deps.isAutoTranslateEnabled()
    ) {
      return;
    }

    // Defer auto-translate on mobile YouTube until user unmutes
    if (this.deps.isMobileYouTubeMuted?.()) {
      debug.log(
        "[TranslationOrchestrator] Mobile YouTube video is muted, deferring auto-translate",
      );
      const deferred = this.setState({ status: "deferred", reason: "muted" });
      this.deps.setMuteWatcher?.(() => {
        if (this.state !== deferred || this.deps.getVideoId() !== videoId) {
          return;
        }
        debug.log(
          "[TranslationOrchestrator] Video unmuted, running deferred auto-translate",
        );
        this.setState({ status: "idle" });
        void this.runAutoTranslationIfEligible().catch((error) => {
          debug.log(
            "[TranslationOrchestrator] deferred auto-translate failed",
            error,
          );
        });
      });
      return;
    }

    const pending = this.setState({ status: "pending", reason: "auto" });

    try {
      const outcome = await this.deps.scheduleAutoTranslate();
      if (this.state !== pending || this.deps.getVideoId() !== videoId) return;

      if (outcome === "not-ready") {
        debug.log(
          "[TranslationOrchestrator] Auto-translate prerequisites not ready yet; keeping firstPlay for retry",
        );
        this.reset();
        return;
      }
      this.deps.setFirstPlay(false);
      this.reset();
    } catch (err) {
      if (this.state !== pending || this.deps.getVideoId() !== videoId) return;
      this.deps.setFirstPlay(false);
      this.setState({ status: "error", message: err });
      throw err;
    }
  }
}
