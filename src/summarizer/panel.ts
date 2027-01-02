/**
 * Video Summary Drawer Panel.
 * Supports smooth slide-in/out, horizontal dragging, loading skeleton,
 * executive summary card, clickable chapter timecodes, one-click clipboard copy,
 * inline 60+ language selector in header, and fullscreen container re-parenting.
 */

import { votStorage } from "../utils/storage";
import { getAiBrief, splitBriefIntoDisplayParagraphs } from "./briefSummary";
import type { SummaryResult } from "./cache";
import type { SummaryProgress } from "./client";
import {
  clearElement,
  createSummaryElement,
  createSummaryIcon,
} from "./domUtils";
import {
  ensureSummaryLocaleStrings,
  getAvailableSummaryLanguages,
  getSummaryLocaleStrings,
  normalizeTargetSummaryLang,
  type SummaryLocaleStrings,
} from "./i18n";
import { providerActionMessage, providerStatusText } from "./providerReadiness";

type TimecodeHandler = (seconds: number, closeAfterSeek: boolean) => void;
type SummarySection = "brief" | "overview";

export class SummaryDrawerPanel {
  readonly element: HTMLElement;
  private container: HTMLElement;
  private readonly doc: Document;
  private readonly onClose?: () => void;
  private readonly onTimecodeClick?: TimecodeHandler;
  private readonly onRetry?: () => void;
  private readonly onLanguageSelect?: (langCode: string) => void;

  private headerEl: HTMLElement | null = null;
  private headerTitleTextEl: HTMLElement | null = null;
  private langSelectEl: HTMLSelectElement | null = null;
  private contentEl: HTMLElement | null = null;
  private copyBtn: HTMLButtonElement | null = null;
  private closeBtn: HTMLButtonElement | null = null;
  private closeOnSeekInput: HTMLInputElement | null = null;
  private closeOnSeekLabel: HTMLElement | null = null;

  private currentLanguage = "en";
  private strings: SummaryLocaleStrings = getSummaryLocaleStrings("en");
  private currentSummary: SummaryResult | null = null;
  private readonly sectionOpen: Record<SummarySection, boolean> = {
    brief: true,
    overview: true,
  };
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
    onTimecodeClick?: TimecodeHandler;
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
    this.element.inert = true;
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

    const header = createSummaryElement(
      this.doc,
      "div",
      "yt-summary-drawer-header",
    );
    const title = createSummaryElement(
      this.doc,
      "div",
      "yt-summary-header-title",
    );
    const label = createSummaryElement(
      this.doc,
      "span",
      "yt-summary-header-label",
    );
    const badge = createSummaryElement(this.doc, "span", "yt-summary-badge");
    badge.textContent = "AI";
    title.append(createSummaryIcon(this.doc, "SPARKLES"), label, badge);
    const actions = createSummaryElement(
      this.doc,
      "div",
      "yt-summary-header-actions",
    );
    const select = createSummaryElement(
      this.doc,
      "select",
      "yt-summary-lang-select",
    );
    select.setAttribute("aria-label", "Summary language");
    const copy = createSummaryElement(
      this.doc,
      "button",
      "yt-summary-icon-btn yt-summary-btn-copy",
    );
    copy.type = "button";
    copy.append(createSummaryIcon(this.doc, "COPY"));
    const close = createSummaryElement(
      this.doc,
      "button",
      "yt-summary-icon-btn yt-summary-btn-close",
    );
    close.type = "button";
    close.append(createSummaryIcon(this.doc, "CLOSE"));
    actions.append(select, copy, close);
    header.append(title, actions);

    const seekOption = createSummaryElement(
      this.doc,
      "label",
      "yt-summary-seek-option",
    );
    const seekToggle = this.doc.createElement("input");
    seekToggle.type = "checkbox";
    seekToggle.setAttribute("role", "switch");
    const seekLabel = this.doc.createElement("span");
    seekOption.append(seekToggle, seekLabel);
    this.closeOnSeekInput = seekToggle;
    this.closeOnSeekLabel = seekLabel;

    const content = createSummaryElement(
      this.doc,
      "div",
      "yt-summary-drawer-content",
    );
    content.append(
      createSummaryElement(this.doc, "div", "yt-summary-empty-msg"),
    );
    this.element.append(header, seekOption, content);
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
    let preferenceChanged = false;
    let preferenceWrite = Promise.resolve();
    void votStorage
      .get("summaryCloseOnSeek", false)
      .then((value) => {
        if (!signal.aborted && !preferenceChanged)
          seekToggle.checked = value === true;
      })
      .catch(() => {});
    seekToggle.addEventListener(
      "change",
      () => {
        preferenceChanged = true;
        const checked = seekToggle.checked;
        preferenceWrite = preferenceWrite
          .then(() => votStorage.set("summaryCloseOnSeek", checked))
          .catch(() => {});
      },
      { signal },
    );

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
    if (this.closeOnSeekLabel) {
      this.closeOnSeekLabel.textContent = this.strings.closeOnSeek;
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
    this.element.inert = false;
    this.element.classList.add("open");
  }

  hide(): void {
    this.openState = false;
    this.element.inert = true;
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
    const setup = progressInfo.setup;
    const ru = /^ru\b/iu.test(
      this.doc.documentElement.lang || navigator.language,
    );
    const waitText = setup
      ? providerActionMessage(setup.state, ru)
      : waitTime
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
    mainText.textContent = setup
      ? `${setup.provider === "gemini" ? "Gemini" : ru ? "Алиса" : "Alice"} · ${providerStatusText(setup.state, ru)}`
      : this.strings.loadingMain;
    if (setup) mainText.setAttribute("role", "status");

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

  private createSection(section: SummarySection, title: string) {
    const card = createSummaryElement(
      this.doc,
      "details",
      `yt-summary-${section}-card`,
    );
    card.open = this.sectionOpen[section];
    card.addEventListener("toggle", () => {
      if (card.isConnected) this.sectionOpen[section] = card.open;
    });

    const header = createSummaryElement(
      this.doc,
      "summary",
      `yt-summary-card-toggle yt-summary-${section}-title`,
    );
    const icon =
      section === "overview"
        ? createSummaryIcon(this.doc, "SPARKLES")
        : this.doc.createElement("span");
    if (section === "brief") icon.textContent = "📝";
    icon.classList.add("yt-summary-card-icon");
    icon.setAttribute("aria-hidden", "true");

    const chevron = createSummaryIcon(this.doc, "CHEVRON");
    chevron.classList.add("yt-summary-card-chevron");
    chevron.setAttribute("aria-hidden", "true");
    header.append(icon, this.doc.createTextNode(title), chevron);

    const body = createSummaryElement(
      this.doc,
      "div",
      "yt-summary-card-content",
    );
    card.append(header, body);
    this.contentEl?.appendChild(card);
    return body;
  }

  renderSummary(
    summaryData: SummaryResult,
    onTimecodeClick?: TimecodeHandler,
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
    const overview = summaryData.overallTheses ?? [];
    if (!hasKeypoints && !overview.length && !getAiBrief(summaryData)) {
      this.renderError(this.strings.noTheses);
      return;
    }

    if (summaryData.title) {
      const titleEl = this.doc.createElement("div");
      titleEl.className = "yt-summary-video-title";
      titleEl.textContent = `📌 ${summaryData.title}`;
      this.contentEl.appendChild(titleEl);
    }

    const createRetryButton = () => {
      const retry = createSummaryElement(
        this.doc,
        "button",
        "yt-summary-retry-btn",
      );
      retry.type = "button";
      retry.textContent = this.strings.retryButton;
      retry.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.onRetry?.();
      });
      return retry;
    };

    const brief = getAiBrief(summaryData);
    if (brief) {
      const body = this.createSection("brief", this.strings.briefTitle);
      for (const paragraph of splitBriefIntoDisplayParagraphs(brief)) {
        const paragraphEl = createSummaryElement(
          this.doc,
          "p",
          "yt-summary-brief-body",
        );
        paragraphEl.textContent = paragraph;
        body.appendChild(paragraphEl);
      }
    }

    if (overview.length) {
      const body = this.createSection("overview", this.strings.overviewTitle);
      const list = createSummaryElement(
        this.doc,
        "ul",
        "yt-summary-overview-list",
      );
      for (const [index, thesis] of overview.entries()) {
        const item = createSummaryElement(
          this.doc,
          "li",
          "yt-summary-overview-item",
        );
        item.textContent = thesis;
        if (summaryData.unverifiedOverviewAmounts?.includes(index)) {
          const note = createSummaryElement(
            this.doc,
            "small",
            "yt-summary-amount-note",
          );
          note.textContent = this.strings.overviewAmountNeedsReview;
          item.appendChild(note);
        }
        list.appendChild(item);
      }
      body.appendChild(list);
    }

    const needsChaptersOrTranslationRetry =
      summaryData.incompleteSummary ||
      summaryData.chapterRequestFailed ||
      summaryData.translationIncomplete;

    if (needsChaptersOrTranslationRetry || summaryData.summaryMayBeIncomplete) {
      if (summaryData.translationIncomplete) {
        const warning = this.doc.createElement("p");
        warning.textContent = this.strings.errorTranslation;
        this.contentEl.appendChild(warning);
      }
      if (summaryData.chapterRequestFailed) {
        const warning = this.doc.createElement("p");
        warning.textContent = this.strings.errorDefault;
        this.contentEl.appendChild(warning);
      }
      if (summaryData.incompleteSummary || summaryData.summaryMayBeIncomplete) {
        const warning = this.doc.createElement("p");
        warning.textContent = summaryData.yandexTruncation
          ? this.strings.truncatedSummary
          : summaryData.incompleteSummary
            ? this.strings.incompleteSummary
            : this.strings.summaryMayBeIncomplete;
        this.contentEl.appendChild(warning);
      }
      if (needsChaptersOrTranslationRetry) {
        this.contentEl.appendChild(createRetryButton());
      }
    }

    if (hasKeypoints) {
      const chaptersContainer = this.doc.createElement("div");
      chaptersContainer.className = "yt-summary-chapters-list";
      const chaptersHeading = createSummaryElement(
        this.doc,
        "div",
        "yt-summary-brief-title",
      );
      chaptersHeading.textContent = this.strings.copyChaptersHeader.replace(
        /[:：]\s*$/u,
        "",
      );
      chaptersContainer.appendChild(chaptersHeading);

      for (const kp of summaryData.keypoints) {
        const chapterEl = this.doc.createElement("div");
        chapterEl.className = "yt-summary-chapter";

        const headerEl = this.doc.createElement("div");
        headerEl.className = "yt-summary-chapter-header";

        const startTime = kp.startTime;
        if (startTime !== null && kp.timecode) {
          const timecodeBtn = this.doc.createElement("button");
          timecodeBtn.type = "button";
          timecodeBtn.className = "yt-summary-timecode";
          timecodeBtn.title = this.strings.seekToTimecode(kp.timecode);
          const timecodeText = this.doc.createElement("span");
          timecodeText.textContent = kp.timecode;
          timecodeBtn.append(
            createSummaryIcon(this.doc, "PLAY"),
            " ",
            timecodeText,
          );
          timecodeBtn.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            timecodeHandler?.(
              startTime,
              this.closeOnSeekInput?.checked === true,
            );
          });
          headerEl.appendChild(timecodeBtn);
        }

        const titleSpan = this.doc.createElement("span");
        titleSpan.className = "yt-summary-chapter-title";
        titleSpan.textContent = kp.title || this.strings.chapterFallback;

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

  renderError(errorMessage: string, onRetry?: () => void): void {
    this.currentSummary = null;
    const retryHandler = onRetry ?? this.onRetry;
    if (!this.contentEl) return;

    clearElement(this.contentEl);
    const wrap = this.doc.createElement("div");
    wrap.className = "yt-summary-error";

    const iconWrap = this.doc.createElement("div");
    iconWrap.className = "yt-summary-error-icon";
    iconWrap.append(createSummaryIcon(this.doc, "ERROR"));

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

    const brief = getAiBrief(this.currentSummary);
    if (brief) {
      lines.push(`📝 ${this.strings.briefTitle}`, brief, "");
    }

    if (this.currentSummary.overallTheses?.length) {
      lines.push(
        this.strings.copyOverviewHeader,
        ...this.currentSummary.overallTheses.map((thesis, index) =>
          this.currentSummary?.unverifiedOverviewAmounts?.includes(index)
            ? `• ${thesis} (${this.strings.overviewAmountNeedsReview})`
            : `• ${thesis}`,
        ),
        "",
      );
    }

    if (this.currentSummary.keypoints.length > 0) {
      lines.push(this.strings.copyChaptersHeader);
      for (const kp of this.currentSummary.keypoints) {
        const title = kp.title || this.strings.chapterFallback;
        lines.push(kp.timecode ? `[${kp.timecode}] ${title}` : title);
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
