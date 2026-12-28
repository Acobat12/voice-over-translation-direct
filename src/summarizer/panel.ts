/**
 * YandexGPT Video Summarizer Slide-Out Sidebar Drawer Panel.
 * Supports smooth slide-in/out, horizontal dragging, loading skeleton,
 * executive summary card, clickable chapter timecodes, one-click clipboard copy,
 * inline 60+ language selector in header, and fullscreen container re-parenting.
 */

import { splitBriefIntoDisplayParagraphs } from "./briefSummary";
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

import type {
  NeuroDiagnosticAction,
  NeuroDiagnosticView,
} from "./neuroDiagnostics";

export class SummaryDrawerPanel {
  readonly element: HTMLElement;
  private container: HTMLElement;
  private readonly doc: Document;
  private readonly onClose?: () => void;
  private readonly onTimecodeClick?: (seconds: number) => void;
  private readonly onRetry?: () => void;
  private readonly onLanguageSelect?: (langCode: string) => void;

  private readonly onNeuroDiagnostic?: (action: NeuroDiagnosticAction) => void;
  private readonly onAliceHarImport?: (file: File) => Promise<boolean>;
  private diagnosticEl: HTMLElement | null = null;
  private importStatus: HTMLElement | null = null;
  private importGeneration = 0;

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
    onNeuroDiagnostic,
    onAliceHarImport,
  }: {
    container?: HTMLElement;
    language?: string;
    doc?: Document;
    onClose?: () => void;
    onTimecodeClick?: (seconds: number) => void;
    onRetry?: () => void;
    onLanguageSelect?: (langCode: string) => void;
    onNeuroDiagnostic?: (action: NeuroDiagnosticAction) => void;
    onAliceHarImport?: (file: File) => Promise<boolean>;
  } = {}) {
    this.doc = doc;
    this.container = container ?? doc.body ?? doc.documentElement;
    this.currentLanguage = normalizeTargetSummaryLang(language);
    this.strings = getSummaryLocaleStrings(this.currentLanguage);
    this.onClose = onClose;
    this.onTimecodeClick = onTimecodeClick;
    this.onRetry = onRetry;
    this.onLanguageSelect = onLanguageSelect;
    this.onNeuroDiagnostic = onNeuroDiagnostic;
    this.onAliceHarImport = onAliceHarImport;

    this.element = this.doc.createElement("div");
    this.initDOM();
    this.initDragging();
    this.initEventGuards();
    void this.refreshAsyncStrings();
  }

  clearAliceImportStatus(): void {
    this.importGeneration++;
    if (this.importStatus) this.importStatus.textContent = "";
  }

  updateNeuroDiagnostics(view?: NeuroDiagnosticView): void {
    const el = this.diagnosticEl;
    if (!el) return;
    clearElement(el);
    el.hidden = !view;
    if (!view) return;
    const status = this.doc.createElement("span");
    status.textContent = `${view.responses} responses. ${view.message}`;
    el.appendChild(status);
    for (const action of ["reduce", "save"] as const) {
      const button = this.doc.createElement("button");
      button.type = "button";
      button.textContent = action === "reduce" ? "Reduce" : "Save JSON";
      button.disabled = view.reducing || (action === "save" && !view.responses);
      button.addEventListener("click", () => this.onNeuroDiagnostic?.(action));
      el.appendChild(button);
    }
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
    badge.textContent = "YandexGPT";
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
    const content = createSummaryElement(
      this.doc,
      "div",
      "yt-summary-drawer-content",
    );
    content.append(
      createSummaryElement(this.doc, "div", "yt-summary-empty-msg"),
    );
    this.element.append(header, content);
    if (this.onNeuroDiagnostic || this.onAliceHarImport) {
      const tools = this.doc.createElement("div");
      tools.className = "yt-summary-diagnostic-tools";
      if (this.onNeuroDiagnostic) {
        this.diagnosticEl = this.doc.createElement("div");
        this.diagnosticEl.hidden = true;
        tools.appendChild(this.diagnosticEl);
      }
      if (this.onAliceHarImport) {
        const input = this.doc.createElement("input");
        input.type = "file";
        input.accept = ".har,.json";
        input.setAttribute("aria-label", "Import Alice HAR");
        this.importStatus = this.doc.createElement("span");
        input.addEventListener(
          "change",
          async () => {
            const file = input.files?.[0];
            input.value = "";
            if (!file) return;
            const generation = ++this.importGeneration;
            if (this.importStatus) this.importStatus.textContent = "Importing…";
            try {
              const ok = await this.onAliceHarImport?.(file);
              if (generation === this.importGeneration && this.importStatus) {
                this.importStatus.textContent = ok
                  ? "Imported"
                  : "No usable response";
              }
            } catch {
              if (generation === this.importGeneration && this.importStatus) {
                this.importStatus.textContent = "Import failed";
              }
            }
          },
          { signal: this.abortController.signal },
        );
        tools.append(input, this.importStatus);
      }
      this.element.insertBefore(tools, content);
    }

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

    const brief = summaryData.briefSummary?.trim();
    if (brief || summaryData.briefDiagnostics) {
      const card = createSummaryElement(
        this.doc,
        "div",
        "yt-summary-brief-card",
      );
      const title = createSummaryElement(
        this.doc,
        "div",
        "yt-summary-brief-title",
      );
      title.textContent = `📝 ${this.strings.briefTitle}`;
      card.appendChild(title);
      if (brief) {
        for (const paragraph of splitBriefIntoDisplayParagraphs(brief)) {
          const body = createSummaryElement(
            this.doc,
            "p",
            "yt-summary-brief-body",
          );
          body.textContent = paragraph;
          card.appendChild(body);
        }
      } else {
        const retry = createSummaryElement(
          this.doc,
          "button",
          "yt-summary-retry-btn",
        );
        retry.type = "button";
        retry.textContent = this.strings.retryButton;
        retry.addEventListener("click", () => this.onRetry?.());
        card.appendChild(retry);
      }
      this.contentEl.appendChild(card);
    }

    // Top Overview Card
    const overviewCard = this.doc.createElement("div");
    overviewCard.className = "yt-summary-overview-card";
    overviewCard.id = "yt-summary-overview-card";

    const overviewHeader = this.doc.createElement("div");
    overviewHeader.className = "yt-summary-overview-header";
    const overviewTitle = createSummaryElement(
      this.doc,
      "div",
      "yt-summary-overview-title",
    );
    overviewTitle.append(
      createSummaryIcon(this.doc, "SPARKLES"),
      createSummaryElement(this.doc, "span", "yt-summary-overview-title-text"),
      createSummaryElement(this.doc, "span", "yt-summary-overview-badge"),
    );
    const overviewToggle = createSummaryElement(
      this.doc,
      "button",
      "yt-summary-overview-toggle",
    );
    overviewToggle.type = "button";
    overviewToggle.append(createSummaryIcon(this.doc, "CHEVRON"));
    overviewHeader.append(overviewTitle, overviewToggle);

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
        const timecodeText = this.doc.createElement("span");
        timecodeText.textContent = kp.timecode;
        timecodeBtn.append(
          createSummaryIcon(this.doc, "PLAY"),
          " ",
          timecodeText,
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

    if (this.currentSummary.briefSummary?.trim()) {
      lines.push(
        `📝 ${this.strings.briefTitle}`,
        this.currentSummary.briefSummary,
        "",
      );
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
