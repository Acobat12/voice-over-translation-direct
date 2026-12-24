/**
 * YandexGPT Video Summarizer Slide-Out Sidebar Drawer Panel.
 * Supports smooth slide-in/out, horizontal dragging, loading skeleton,
 * executive summary card, clickable chapter timecodes, one-click clipboard copy,
 * inline 60+ language selector in header, and fullscreen container re-parenting.
 */

import type { SummaryResult } from "./cache";
import type { SummaryProgress } from "./client";
import { clearElement, setSafeHTML } from "./domUtils";
import {
  ensureSummaryLocaleStrings,
  getAvailableSummaryLanguages,
  getSummaryLocaleStrings,
  normalizeTargetSummaryLang,
  type SummaryLocaleStrings,
} from "./i18n";

const ICONS = {
  SPARKLES: `<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M19 9l1.25-2.75L23 5l-2.75-1.25L19 1l-1.25 2.75L15 5l2.75 1.25L19 9zm-7.5.5L9 4 6.5 9.5 1 12l5.5 2.5L9 20l2.5-5.5L17 12l-5.5-2.5zM19 15l-1.25 2.75L15 19l2.75 1.25L19 23l1.25-2.75L23 19l-2.75-1.25L19 15z"/></svg>`,
  COPY: `<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/></svg>`,
  CLOSE: `<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>`,
  PLAY: `<svg viewBox="0 0 24 24" width="10" height="10"><polygon fill="currentColor" points="6 4 20 12 6 20 6 4"/></svg>`,
  CHEVRON: `<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z"/></svg>`,
  ERROR: `<svg viewBox="0 0 24 24" width="40" height="40"><path fill="#e53935" d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg>`,
};

export class SummaryDrawerPanel {
  readonly element: HTMLElement;
  private container: HTMLElement;
  private readonly doc: Document;
  private readonly onClose?: () => void;
  private readonly onTimecodeClick?: (seconds: number) => void;
  private readonly onRetry?: () => void;
  private readonly onLanguageSelect?: (langCode: string) => void;

  private headerEl: HTMLElement | null = null;
  private headerTitleTextEl: HTMLElement | null = null;
  private langSelectEl: HTMLSelectElement | null = null;
  private contentEl: HTMLElement | null = null;
  private copyBtn: HTMLButtonElement | null = null;
  private closeBtn: HTMLButtonElement | null = null;

  private currentLanguage = "en";
  private strings: SummaryLocaleStrings = getSummaryLocaleStrings("en");
  private currentSummary: SummaryResult | null = null;
  private openState = false;
  private readonly abortController = new AbortController();

  constructor({
    container,
    language = "en",
    doc = document,
    onClose,
    onTimecodeClick,
    onRetry,
    onLanguageSelect,
  }: {
    container?: HTMLElement;
    language?: string;
    doc?: Document;
    onClose?: () => void;
    onTimecodeClick?: (seconds: number) => void;
    onRetry?: () => void;
    onLanguageSelect?: (langCode: string) => void;
  } = {}) {
    this.doc = doc;
    this.container = container ?? doc.body ?? doc.documentElement;
    this.currentLanguage = normalizeTargetSummaryLang(language);
    this.strings = getSummaryLocaleStrings(this.currentLanguage);
    this.onClose = onClose;
    this.onTimecodeClick = onTimecodeClick;
    this.onRetry = onRetry;
    this.onLanguageSelect = onLanguageSelect;

    this.element = this.doc.createElement("div");
    this.initDOM();
    this.initDragging();
    this.initEventGuards();
    void this.refreshAsyncStrings();
  }

  private initDOM(): void {
    const existing = this.doc.getElementById("yt-summary-drawer-panel");
    if (existing && existing !== this.element) {
      existing.remove();
    }

    this.element.className = "yt-summary-drawer";
    this.element.id = "yt-summary-drawer-panel";

    setSafeHTML(
      this.element,
      `
      <div class="yt-summary-drawer-header">
        <div class="yt-summary-header-title">
          ${ICONS.SPARKLES}
          <span class="yt-summary-header-label"></span>
          <span class="yt-summary-badge">YandexGPT</span>
        </div>
        <div class="yt-summary-header-actions">
          <select class="yt-summary-lang-select" aria-label="Summary language"></select>
          <button type="button" class="yt-summary-icon-btn yt-summary-btn-copy">
            ${ICONS.COPY}
          </button>
          <button type="button" class="yt-summary-icon-btn yt-summary-btn-close">
            ${ICONS.CLOSE}
          </button>
        </div>
      </div>
      <div class="yt-summary-drawer-content">
        <div class="yt-summary-empty-msg"></div>
      </div>
    `,
      this.doc,
    );

    this.headerEl = this.element.querySelector(".yt-summary-drawer-header");
    this.headerTitleTextEl = this.element.querySelector(
      ".yt-summary-header-label",
    );
    this.langSelectEl = this.element.querySelector(".yt-summary-lang-select");
    this.contentEl = this.element.querySelector(".yt-summary-drawer-content");
    this.copyBtn = this.element.querySelector(".yt-summary-btn-copy");
    this.closeBtn = this.element.querySelector(".yt-summary-btn-close");

    this.populateLanguageOptions();
    this.applyHeaderLocalization();
    const emptyEl = this.contentEl?.querySelector(".yt-summary-empty-msg");
    if (emptyEl) {
      emptyEl.textContent = this.strings.emptyPrompt;
    }

    const { signal } = this.abortController;

    this.langSelectEl?.addEventListener(
      "change",
      (e) => {
        e.stopPropagation();
        const nextLang = normalizeTargetSummaryLang(this.langSelectEl?.value);
        this.setLanguage(nextLang);
        this.onLanguageSelect?.(nextLang);
      },
      { signal },
    );

    this.copyBtn?.addEventListener(
      "click",
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.copyFullText();
      },
      { signal },
    );

    this.closeBtn?.addEventListener(
      "click",
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.hide();
        this.onClose?.();
      },
      { signal },
    );

    this.container.appendChild(this.element);
  }

  populateLanguageOptions(): void {
    const select = this.langSelectEl;
    if (!select) return;

    clearElement(select);
    const languages = getAvailableSummaryLanguages();
    let hasCurrent = false;

    for (const item of languages) {
      const opt = this.doc.createElement("option");
      opt.value = item.code;
      opt.textContent = item.label;
      if (item.code === this.currentLanguage) {
        opt.selected = true;
        hasCurrent = true;
      }
      select.appendChild(opt);
    }

    if (!hasCurrent && this.currentLanguage) {
      const customOpt = this.doc.createElement("option");
      customOpt.value = this.currentLanguage;
      customOpt.textContent = this.currentLanguage.toUpperCase();
      customOpt.selected = true;
      select.prepend(customOpt);
    }
  }

  private applyHeaderLocalization(): void {
    if (this.headerTitleTextEl) {
      this.headerTitleTextEl.textContent = this.strings.drawerTitle;
    }
    if (this.langSelectEl) {
      if (
        !Array.from(this.langSelectEl.options).some(
          (o) => o.value === this.currentLanguage,
        )
      ) {
        this.populateLanguageOptions();
      }
      this.langSelectEl.value = this.currentLanguage;
    }
    if (this.copyBtn) {
      this.copyBtn.title = this.strings.copyTitle;
      this.copyBtn.dataset.copiedLabel = this.strings.copiedToast;
    }
    if (this.closeBtn) {
      this.closeBtn.title = this.strings.closeTitle;
    }
  }

  private async refreshAsyncStrings(): Promise<void> {
    const target = this.currentLanguage;
    const loaded = await ensureSummaryLocaleStrings(target);
    if (this.currentLanguage !== target) return;
    this.strings = loaded;
    this.applyHeaderLocalization();
    if (!this.currentSummary) {
      const emptyEl = this.contentEl?.querySelector(".yt-summary-empty-msg");
      if (emptyEl) {
        emptyEl.textContent = this.strings.emptyPrompt;
      }
    }
  }

  setLanguage(langCode: string): void {
    const normalized = normalizeTargetSummaryLang(langCode);
    this.currentLanguage = normalized;
    this.strings = getSummaryLocaleStrings(normalized);
    this.applyHeaderLocalization();

    if (!this.currentSummary) {
      const emptyEl = this.contentEl?.querySelector(".yt-summary-empty-msg");
      if (emptyEl) {
        emptyEl.textContent = this.strings.emptyPrompt;
      }
    }

    void this.refreshAsyncStrings();
  }

  private initEventGuards(): void {
    const { signal } = this.abortController;
    for (const evt of ["click", "dblclick", "wheel", "keydown"] as const) {
      this.element.addEventListener(
        evt,
        (e) => {
          e.stopPropagation();
        },
        { signal },
      );
    }

    this.doc.addEventListener(
      "keydown",
      (e) => {
        if (this.openState && e.key === "Escape") {
          this.hide();
          this.onClose?.();
        }
      },
      { signal },
    );
  }

  private initDragging(): void {
    if (!this.headerEl) return;
    const { signal } = this.abortController;

    let isDragging = false;
    let startX = 0;
    let startRight = 16;

    const onPointerMove = (e: PointerEvent) => {
      if (!isDragging) return;
      const deltaX = e.clientX - startX;
      const maxRight = Math.max(16, globalThis.innerWidth - 300);
      const newRight = Math.max(10, Math.min(maxRight, startRight - deltaX));
      this.element.style.right = `${newRight}px`;
    };

    const onPointerUp = () => {
      if (!isDragging) return;
      isDragging = false;
      this.doc.removeEventListener("pointermove", onPointerMove);
      this.doc.removeEventListener("pointerup", onPointerUp);
      this.doc.removeEventListener("pointercancel", onPointerUp);
    };

    this.headerEl.addEventListener(
      "pointerdown",
      (e) => {
        const target = e.target as Element | null;
        if (
          target?.closest("button") ||
          target?.closest("select") ||
          target?.closest(".yt-summary-icon-btn")
        ) {
          return;
        }
        if (e.button !== 0 && e.pointerType === "mouse") return;

        isDragging = true;
        startX = e.clientX;
        const computedRight = Number.parseInt(
          this.element.style.right || "16",
          10,
        );
        startRight = Number.isNaN(computedRight) ? 16 : computedRight;

        this.doc.addEventListener("pointermove", onPointerMove);
        this.doc.addEventListener("pointerup", onPointerUp);
        this.doc.addEventListener("pointercancel", onPointerUp);
      },
      { signal },
    );
  }

  updateContainer(nextContainer: HTMLElement): void {
    if (!nextContainer || this.element.parentElement === nextContainer) {
      return;
    }
    this.container = nextContainer;
    nextContainer.appendChild(this.element);
  }

  isOpen(): boolean {
    return this.openState;
  }

  getRenderedState(): { videoId: string; language: string } | null {
    if (!this.currentSummary) return null;
    return {
      videoId: this.currentSummary.videoId,
      language: normalizeTargetSummaryLang(
        this.currentSummary.summaryLanguage ?? this.currentLanguage,
      ),
    };
  }

  show(): void {
    if (!this.element.isConnected && this.container) {
      this.container.appendChild(this.element);
    }
    this.populateLanguageOptions();
    this.applyHeaderLocalization();
    this.openState = true;
    this.element.classList.add("open");
  }

  hide(): void {
    this.openState = false;
    this.element.classList.remove("open");
  }

  toggle(): void {
    if (this.openState) {
      this.hide();
    } else {
      this.show();
    }
  }

  setLoading(progressInfo: Partial<SummaryProgress> = {}): void {
    this.currentSummary = null;
    const waitTime = progressInfo.approximateWaitingTime;
    const waitText = waitTime
      ? this.strings.loadingEta(waitTime)
      : this.strings.loadingDefault;

    clearElement(this.contentEl);
    if (!this.contentEl) return;

    const wrap = this.doc.createElement("div");
    wrap.className = "yt-summary-loading";

    const spinner = this.doc.createElement("div");
    spinner.className = "yt-summary-spinner";

    const mainText = this.doc.createElement("div");
    mainText.className = "yt-summary-loading-text";
    mainText.textContent = this.strings.loadingMain;

    const subText = this.doc.createElement("div");
    subText.className = "yt-summary-loading-subtext";
    subText.textContent = waitText;

    const skeleton = this.doc.createElement("div");
    skeleton.className = "yt-summary-skeleton-container";
    for (const width of ["85%", "100%", "70%", "90%"]) {
      const bar = this.doc.createElement("div");
      bar.className = "yt-summary-skeleton-bar";
      bar.style.width = width;
      skeleton.appendChild(bar);
    }

    wrap.append(spinner, mainText, subText, skeleton);
    this.contentEl.appendChild(wrap);
  }

  renderSummary(
    summaryData: SummaryResult,
    onTimecodeClick?: (seconds: number) => void,
  ): void {
    if (summaryData?.summaryLanguage) {
      this.setLanguage(summaryData.summaryLanguage);
    }
    this.currentSummary = summaryData ? { ...summaryData } : null;
    const timecodeHandler = onTimecodeClick ?? this.onTimecodeClick;

    clearElement(this.contentEl);
    if (!this.contentEl) return;

    const hasKeypoints =
      Array.isArray(summaryData?.keypoints) && summaryData.keypoints.length > 0;
    const hasOverall =
      Array.isArray(summaryData?.overallTheses) &&
      summaryData.overallTheses.length > 0;

    if (!hasKeypoints && !hasOverall) {
      const emptyEl = this.doc.createElement("div");
      emptyEl.className = "yt-summary-empty-msg";
      emptyEl.textContent = this.strings.noTheses;
      this.contentEl.appendChild(emptyEl);
      return;
    }

    if (summaryData.title) {
      const titleEl = this.doc.createElement("div");
      titleEl.className = "yt-summary-video-title";
      titleEl.textContent = summaryData.title;
      this.contentEl.appendChild(titleEl);
    }

    // Top Overview Card
    const overviewCard = this.doc.createElement("div");
    overviewCard.className = "yt-summary-overview-card";
    overviewCard.id = "yt-summary-overview-card";

    const overviewHeader = this.doc.createElement("div");
    overviewHeader.className = "yt-summary-overview-header";
    setSafeHTML(
      overviewHeader,
      `
      <div class="yt-summary-overview-title">
        ${ICONS.SPARKLES}
        <span class="yt-summary-overview-title-text"></span>
        <span class="yt-summary-overview-badge"></span>
      </div>
      <button type="button" class="yt-summary-overview-toggle">
        ${ICONS.CHEVRON}
      </button>
    `,
      this.doc,
    );

    const ovTitleText = overviewHeader.querySelector(
      ".yt-summary-overview-title-text",
    );
    if (ovTitleText) ovTitleText.textContent = this.strings.overviewTitle;
    const ovBadge = overviewHeader.querySelector(".yt-summary-overview-badge");
    if (ovBadge) ovBadge.textContent = this.strings.overviewBadge;

    const toggleBtn = overviewHeader.querySelector<HTMLButtonElement>(
      ".yt-summary-overview-toggle",
    );
    if (toggleBtn) {
      toggleBtn.title = this.strings.overviewToggleTitle;
      toggleBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        overviewCard.classList.toggle("collapsed");
      });
    }

    overviewCard.appendChild(overviewHeader);

    const overviewBody = this.doc.createElement("div");
    overviewBody.className = "yt-summary-overview-body";

    if (hasOverall) {
      const listEl = this.doc.createElement("ul");
      listEl.className = "yt-summary-overview-list";
      for (const item of summaryData.overallTheses) {
        const li = this.doc.createElement("li");
        li.className = "yt-summary-overview-item";
        li.textContent = item;
        listEl.appendChild(li);
      }
      overviewBody.appendChild(listEl);
    } else {
      const loadingRow = this.doc.createElement("div");
      loadingRow.className = "yt-summary-overview-loading";
      const sp = this.doc.createElement("div");
      sp.className = "yt-summary-overview-spinner";
      const txt = this.doc.createElement("span");
      txt.textContent = this.strings.overviewGenerating;
      loadingRow.append(sp, txt);
      overviewBody.appendChild(loadingRow);
    }

    overviewCard.appendChild(overviewBody);
    this.contentEl.appendChild(overviewCard);

    if (hasKeypoints) {
      const chaptersContainer = this.doc.createElement("div");
      chaptersContainer.className = "yt-summary-chapters-list";

      for (const kp of summaryData.keypoints) {
        const chapterEl = this.doc.createElement("div");
        chapterEl.className = "yt-summary-chapter";

        const headerEl = this.doc.createElement("div");
        headerEl.className = "yt-summary-chapter-header";

        const timecodeBtn = this.doc.createElement("button");
        timecodeBtn.type = "button";
        timecodeBtn.className = "yt-summary-timecode";
        timecodeBtn.title = this.strings.seekToTimecode(kp.timecode);
        setSafeHTML(
          timecodeBtn,
          `${ICONS.PLAY} <span>${kp.timecode}</span>`,
          this.doc,
        );

        timecodeBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          timecodeHandler?.(kp.startTime);
        });

        const titleSpan = this.doc.createElement("span");
        titleSpan.className = "yt-summary-chapter-title";
        titleSpan.textContent = kp.title || this.strings.chapterFallback;

        headerEl.appendChild(timecodeBtn);
        headerEl.appendChild(titleSpan);
        chapterEl.appendChild(headerEl);

        if (Array.isArray(kp.theses) && kp.theses.length > 0) {
          const listEl = this.doc.createElement("ul");
          listEl.className = "yt-summary-theses";

          for (const thesis of kp.theses) {
            const itemEl = this.doc.createElement("li");
            itemEl.className = "yt-summary-thesis";
            itemEl.textContent = thesis;
            listEl.appendChild(itemEl);
          }

          chapterEl.appendChild(listEl);
        }

        chaptersContainer.appendChild(chapterEl);
      }

      this.contentEl.appendChild(chaptersContainer);
    }
  }

  updateOverview(overallTheses: string[]): void {
    if (this.currentSummary) {
      this.currentSummary.overallTheses = overallTheses;
    }
    const overviewCard = this.contentEl?.querySelector(
      "#yt-summary-overview-card",
    );
    const overviewBody = overviewCard?.querySelector(
      ".yt-summary-overview-body",
    );
    if (!overviewBody) return;

    clearElement(overviewBody);
    if (overallTheses.length > 0) {
      const listEl = this.doc.createElement("ul");
      listEl.className = "yt-summary-overview-list";
      for (const item of overallTheses) {
        const li = this.doc.createElement("li");
        li.className = "yt-summary-overview-item";
        li.textContent = item;
        listEl.appendChild(li);
      }
      overviewBody.appendChild(listEl);
    }
  }

  renderError(errorMessage: string, onRetry?: () => void): void {
    const retryHandler = onRetry ?? this.onRetry;
    if (!this.contentEl) return;

    clearElement(this.contentEl);
    const wrap = this.doc.createElement("div");
    wrap.className = "yt-summary-error";

    const iconWrap = this.doc.createElement("div");
    iconWrap.className = "yt-summary-error-icon";
    setSafeHTML(iconWrap, ICONS.ERROR, this.doc);

    const msgEl = this.doc.createElement("div");
    msgEl.className = "yt-summary-error-msg";
    msgEl.textContent = errorMessage || this.strings.errorDefault;

    const retryBtn = this.doc.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "yt-summary-retry-btn";
    retryBtn.textContent = this.strings.retryButton;
    retryBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      retryHandler?.();
    });

    wrap.append(iconWrap, msgEl, retryBtn);
    this.contentEl.appendChild(wrap);
  }

  copyFullText(): string {
    if (!this.currentSummary) return "";

    const lines: string[] = [];
    if (this.currentSummary.title) {
      lines.push(`📌 ${this.currentSummary.title}`);
      lines.push("");
    }

    if (this.currentSummary.overallTheses.length > 0) {
      lines.push(this.strings.copyOverviewHeader);
      for (const th of this.currentSummary.overallTheses) {
        lines.push(`• ${th}`);
      }
      lines.push("");
    }

    if (this.currentSummary.keypoints.length > 0) {
      lines.push(this.strings.copyChaptersHeader);
      for (const kp of this.currentSummary.keypoints) {
        lines.push(`[${kp.timecode}] ${kp.title || ""}`.trim());
        for (const thesis of kp.theses) {
          lines.push(`• ${thesis}`);
        }
        lines.push("");
      }
    }

    const fullText = lines.join("\n").trim();
    if (!fullText) return "";

    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(fullText).catch(() => {
        this.fallbackCopyText(fullText);
      });
    } else {
      this.fallbackCopyText(fullText);
    }

    if (this.copyBtn) {
      this.copyBtn.classList.add("copied");
      globalThis.setTimeout(() => {
        this.copyBtn?.classList.remove("copied");
      }, 2000);
    }

    return fullText;
  }

  private fallbackCopyText(text: string): void {
    try {
      const textarea = this.doc.createElement("textarea");
      textarea.value = text;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      this.doc.body.appendChild(textarea);
      textarea.select();
      this.doc.execCommand("copy");
      textarea.remove();
    } catch {
      // Ignore fallback clipboard failure.
    }
  }

  destroy(): void {
    this.abortController.abort();
    this.element.remove();
  }
}
