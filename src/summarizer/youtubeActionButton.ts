/**
 * Native YouTube Action Bar Button ("✨ Пересказ") Component & DOM Injector.
 * Injects next to Like/Dislike/Share in `#top-level-buttons-computed` on desktop
 * YouTube watch pages and avoids duplicates if a standalone userscript button is present.
 */

import { appendSafeHTML } from "./domUtils";

const AI_SPARKLES_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" focusable="false" aria-hidden="true"><path fill="currentColor" d="M19 9l1.25-2.75L23 5l-2.75-1.25L19 1l-1.25 2.75L15 5l2.75 1.25L19 9zm-7.5.5L9 4 6.5 9.5 1 12l5.5 2.5L9 20l2.5-5.5L17 12l-5.5-2.5zM19 15l-1.25 2.75L15 19l2.75 1.25L19 23l1.25-2.75L23 19l-2.75-1.25L19 15z"/></svg>`;

export type YouTubeSummaryButtonHandle = {
  getElement: () => HTMLButtonElement;
  setLoading: (loading: boolean) => void;
  setActive: (active: boolean) => void;
  setLabels: (label: string, tooltip: string) => void;
  remove: () => void;
};

export function createYouTubeActionSummaryButton({
  label = "Пересказ",
  tooltip = "Получить краткий пересказ видео с ключевыми таймкодами (YandexGPT)",
  onClick,
  doc = document,
}: {
  label?: string;
  tooltip?: string;
  onClick?: (e: MouseEvent) => void;
  doc?: Document;
} = {}): YouTubeSummaryButtonHandle {
  const btn = doc.createElement("button");
  btn.className = "yt-summary-btn yt-spec-button-shape-next";
  btn.id = "vot-yt-summary-action-btn";
  btn.type = "button";
  btn.setAttribute("aria-label", tooltip);
  btn.title = tooltip;

  const iconSpan = doc.createElement("span");
  iconSpan.className = "yt-summary-btn-icon";
  appendSafeHTML(iconSpan, AI_SPARKLES_SVG, doc);

  const textSpan = doc.createElement("span");
  textSpan.className = "yt-summary-btn-text";
  textSpan.textContent = label;

  btn.append(iconSpan, textSpan);

  if (onClick) {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick(e);
    });
  }

  return {
    getElement: () => btn,
    setLoading: (loading: boolean) => {
      btn.classList.toggle("loading", loading);
      btn.disabled = loading;
    },
    setActive: (active: boolean) => {
      btn.classList.toggle("active", active);
    },
    setLabels: (nextLabel: string, nextTooltip: string) => {
      textSpan.textContent = nextLabel;
      btn.title = nextTooltip;
      btn.setAttribute("aria-label", nextTooltip);
    },
    remove: () => {
      btn.remove();
    },
  };
}

export function injectYouTubeActionSummaryButton(
  buttonEl: HTMLElement,
  doc: Document = document,
): boolean {
  // If standalone youtube-yandex-summarizer userscript already mounted its own button, skip duplicate.
  const standaloneBtn = doc.getElementById("yt-summary-action-btn");
  if (
    standaloneBtn &&
    standaloneBtn !== buttonEl &&
    doc.body?.contains(standaloneBtn)
  ) {
    buttonEl.remove();
    return false;
  }

  const existing = doc.getElementById("vot-yt-summary-action-btn");
  if (existing && existing === buttonEl && doc.body?.contains(buttonEl)) {
    return true;
  }
  if (existing && existing !== buttonEl) {
    existing.remove();
  }

  const primaryContainers = [
    "ytd-watch-metadata #top-level-buttons-computed",
    "ytd-watch-metadata ytd-menu-renderer #top-level-buttons-computed",
    "ytd-watch-metadata #top-row #actions #top-level-buttons-computed",
    "ytd-watch-metadata #actions #top-level-buttons-computed",
    "#menu #top-level-buttons-computed",
    "#top-level-buttons-computed",
  ];

  for (const selector of primaryContainers) {
    const container = doc.querySelector(selector);
    if (container && !container.closest("yt-player-quick-action-buttons")) {
      const likeBtn = container.querySelector(
        "ytd-segmented-like-dislike-button-renderer, segmented-like-dislike-button-view-model, like-button-view-model, #segmented-like-button",
      );
      if (likeBtn) {
        try {
          container.insertBefore(buttonEl, likeBtn);
          return true;
        } catch {
          // Fall through to prepend.
        }
      }
      container.prepend(buttonEl);
      return true;
    }
  }

  const fallbackSelectors = [
    "ytd-watch-metadata yt-flexible-actions-view-model",
    "ytd-watch-metadata #actions",
    "#top-row #actions",
  ];

  for (const selector of fallbackSelectors) {
    const container = doc.querySelector(selector);
    if (container && !container.closest("yt-player-quick-action-buttons")) {
      container.prepend(buttonEl);
      return true;
    }
  }

  return false;
}
