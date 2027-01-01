import type { RequestLang, ResponseLang } from "@vot.js/shared/types/data";
import { syncRuntimeUmpConfig } from "../../config/umpConfig";
import type { VideoHandler } from "../../index";
import { localizationProvider } from "../../localization/localizationProvider";
import { SubtitlesProcessor } from "../../subtitles/processor";
import type {
  ProcessedSubtitles,
  SubtitleDescriptor,
} from "../../subtitles/types";
import debug from "../../utils/debug";
import { getSniffedSiteSubtitles } from "../../utils/siteSubtitlesSniffer";
import {
  proxifyYandexSubtitlesUrl,
  unproxifyYandexSubtitlesUrl,
} from "./proxyShared";

type IndexedSubtitleDescriptor = {
  descriptor: SubtitleDescriptor;
  index: number;
};

type SubtitlesSelectOption = {
  label: string;
  value: string;
  selected: boolean;
  disabled: boolean;
};

const DISABLED_SUBTITLES_VALUE = "disabled";
const VALID_SUBTITLE_FORMATS = new Set<SubtitleDescriptor["format"]>([
  "srt",
  "vtt",
  "ass",
  "json",
]);
const SUBTITLES_INDEX_OPTION_PATTERN = /^\d+$/u;
const subtitlesSelectionRequestVersion = new WeakMap<VideoHandler, number>();
const subtitlesListLogKey = new WeakMap<VideoHandler, string>();

const RETRY_MS = 60_000;
type SubtitleWatch = {
  key: string;
  url: string;
  enabled: boolean;
  timer?: ReturnType<typeof setTimeout>;
  running?: Promise<void>;
  lastAudio?: string;
  audioPending?: boolean;
  translationKey?: string;
  preparationPending?: boolean;
};
const watches = new WeakMap<VideoHandler, SubtitleWatch>();
function currentWatch(handler: VideoHandler, watch: SubtitleWatch) {
  return (
    watches.get(handler) === watch &&
    getCurrentSubtitlesCacheKey(handler) === watch.key &&
    handler.videoData?.url === watch.url
  );
}
export function stopSubtitlesWatch(handler: VideoHandler) {
  const watch = watches.get(handler);
  if (watch) clearTimeout(watch.timer);
  watches.delete(handler);
  nextSubtitlesSelectionRequestVersion(handler);
}
function watchFor(handler: VideoHandler): SubtitleWatch | undefined {
  const key = getCurrentSubtitlesCacheKey(handler);
  if (!key || !handler.videoData) return;
  const old = watches.get(handler);
  if (old && currentWatch(handler, old)) return old;
  stopSubtitlesWatch(handler);
  const watch: SubtitleWatch = {
    key,
    url: handler.videoData.url,
    enabled: false,
  };
  watches.set(handler, watch);
  return watch;
}
function scheduleCheck(handler: VideoHandler, watch: SubtitleWatch) {
  clearTimeout(watch.timer);
  if (!watch.enabled || !currentWatch(handler, watch)) return;
  watch.timer = setTimeout(() => {
    watch.timer = undefined;
    if (watch.enabled && currentWatch(handler, watch))
      void refreshWatchedSubtitles(handler, watch);
  }, RETRY_MS);
}
async function selectBest(handler: VideoHandler, watch: SubtitleWatch) {
  if (!watch.enabled || !currentWatch(handler, watch)) return;
  const to = getPreferredSubtitlesLanguage(handler);
  if (!to) return;
  const best = pickBestSubtitlesIndex(
    getIndexedSubtitleDescriptors(handler.subtitles),
    getCacheDetectedLanguage(handler) ?? handler.translateFromLang,
    to,
  );
  if (best == null) return;
  const select = handler.uiManager.votOverlayView?.subtitlesSelect;
  if (
    select &&
    getSelectedSubtitlesValue(select.selectedValues) === String(best) &&
    handler.yandexSubtitles?.subtitles.length
  )
    return;
  await changeSubtitlesLang.call(handler, String(best), true);
}
async function refreshWatchedSubtitles(
  handler: VideoHandler,
  watch: SubtitleWatch,
  prepare = false,
) {
  if (!currentWatch(handler, watch) || (!watch.enabled && !prepare)) return;
  if (watch.running) return watch.running;
  clearTimeout(watch.timer);
  watch.timer = undefined;
  const task = (async () => {
    try {
      await handler.loadSubtitles(prepare);
      await selectBest(handler, watch);
    } catch (error) {
      debug.log("[FORK][subtitles] background check failed", error);
    } finally {
      if (
        currentWatch(handler, watch) &&
        watch.enabled &&
        !handler.subtitles.some(
          (s) =>
            s.source === "yandex" &&
            langMatches(s.language, getPreferredSubtitlesLanguage(handler)),
        )
      )
        scheduleCheck(handler, watch);
    }
  })();
  watch.running = task;
  try {
    await task;
  } finally {
    if (watch.running === task) watch.running = undefined;
    if (watch.preparationPending && currentWatch(handler, watch)) {
      watch.preparationPending = false;
      watch.audioPending = false;
      void refreshWatchedSubtitles(handler, watch, true);
    } else if (watch.audioPending && currentWatch(handler, watch)) {
      watch.audioPending = false;
      if (
        !handler.subtitles.some(
          (s) =>
            s.source === "yandex" &&
            langMatches(s.language, getPreferredSubtitlesLanguage(handler)),
        )
      )
        void refreshWatchedSubtitles(handler, watch, !watch.enabled);
    }
  }
}
// Preparation is independent of the user's display preference.
export function subtitlesTranslationRequested(handler: VideoHandler) {
  const source = handler.translationHandler.subtitleTranslationSource;
  if (
    !source ||
    source.id !== handler.videoData?.videoId ||
    source.originalUrl !== handler.videoData?.url
  )
    return;
  const watch = watchFor(handler);
  if (!watch) return;
  const key = JSON.stringify([source.videoData.url, source.requestLang]);
  if (watch.translationKey === key) return;
  watch.translationKey = key;
  if (watch.running) {
    watch.preparationPending = true;
    return;
  }
  void refreshWatchedSubtitles(handler, watch, true);
}
export function subtitlesAudioReady(handler: VideoHandler, audioUrl: string) {
  const watch = watches.get(handler);
  if (
    !watch ||
    (!watch.enabled && !watch.translationKey) ||
    !currentWatch(handler, watch) ||
    watch.lastAudio === audioUrl
  )
    return;
  watch.lastAudio = audioUrl;
  if (
    handler.subtitles.some(
      (s) =>
        s.source === "yandex" &&
        langMatches(s.language, getPreferredSubtitlesLanguage(handler)),
    )
  )
    return;
  if (watch.running) {
    watch.audioPending = true;
    return;
  }
  void refreshWatchedSubtitles(handler, watch, !watch.enabled);
}

type SubtitleConsoleEntry = {
  index: number;
  language: string;
  translatedFromLanguage: string;
  source: string;
  isAutoGenerated: boolean;
  url: string;
};

function getCurrentSubtitlesCacheKey(handler: VideoHandler): string | null {
  const videoData = handler.videoData;
  if (!videoData?.videoId) {
    return null;
  }

  const detectedLanguage = getCacheDetectedLanguage(handler);
  if (!detectedLanguage) {
    return null;
  }

  const subtitleLanguage = getPreferredSubtitlesLanguage(handler);
  if (!subtitleLanguage) {
    return null;
  }

  return handler.getSubtitlesCacheKey(
    videoData.videoId,
    detectedLanguage,
    subtitleLanguage,
  );
}

function getPreferredSubtitlesLanguage(
  handler: Pick<
    VideoHandler,
    "videoData" | "translateToLang" | "getPreferredSubtitlesLanguage"
  >,
): string | undefined {
  const videoData = handler.videoData;
  return (
    handler.getPreferredSubtitlesLanguage(
      videoData?.detectedLanguage,
      videoData?.responseLanguage,
    ) ??
    videoData?.responseLanguage ??
    handler.translateToLang
  );
}

function getCacheDetectedLanguage(
  handler: Pick<
    VideoHandler,
    "videoData" | "translateFromLang" | "translateToLang"
  >,
): string | undefined {
  const detectedLanguage = String(handler.videoData?.detectedLanguage || "")
    .trim()
    .toLowerCase();

  if (detectedLanguage && detectedLanguage !== "auto") {
    return detectedLanguage;
  }

  const translateFromLang = String(handler.translateFromLang || "")
    .trim()
    .toLowerCase();

  if (translateFromLang && translateFromLang !== "auto") {
    return translateFromLang;
  }

  return "auto";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function asSubtitleDescriptor(value: unknown): SubtitleDescriptor | null {
  if (!isRecord(value)) {
    return null;
  }

  const descriptor = value;
  const format = descriptor.format;
  if (
    typeof descriptor.source !== "string" ||
    typeof descriptor.language !== "string" ||
    typeof descriptor.url !== "string" ||
    typeof format !== "string" ||
    !VALID_SUBTITLE_FORMATS.has(format as SubtitleDescriptor["format"])
  ) {
    return null;
  }

  return {
    source: descriptor.source,
    format: format as SubtitleDescriptor["format"],
    language: descriptor.language,
    url: descriptor.url,
    translatedFromLanguage:
      typeof descriptor.translatedFromLanguage === "string"
        ? descriptor.translatedFromLanguage
        : undefined,
    isAutoGenerated:
      typeof descriptor.isAutoGenerated === "boolean"
        ? descriptor.isAutoGenerated
        : undefined,
  };
}

function getIndexedSubtitleDescriptors(
  subtitles: readonly unknown[],
): IndexedSubtitleDescriptor[] {
  const descriptors: IndexedSubtitleDescriptor[] = [];

  for (let index = 0; index < subtitles.length; index += 1) {
    const descriptor = asSubtitleDescriptor(subtitles[index]);
    if (!descriptor) {
      continue;
    }

    descriptors.push({
      descriptor,
      index,
    });
  }

  return descriptors;
}

function toSubtitleConsoleEntry(
  item: IndexedSubtitleDescriptor,
): SubtitleConsoleEntry {
  return {
    index: item.index,
    language: item.descriptor.language,
    translatedFromLanguage: item.descriptor.translatedFromLanguage ?? "",
    source: item.descriptor.source,
    isAutoGenerated: Boolean(item.descriptor.isAutoGenerated),
    url: item.descriptor.url,
  };
}

function setSubtitleConsoleGlobals(payload: {
  tracks?: SubtitleConsoleEntry[];
  selected?: Record<string, unknown> | null;
}) {
  const scope = globalThis as Record<string, unknown>;
  if (payload.tracks) {
    scope.__VOT_SUBTITLE_TRACKS__ = payload.tracks;
  }
  if ("selected" in payload) {
    scope.__VOT_LAST_SUBTITLE_TRACK__ = payload.selected;

    const pvlSelectedUrl =
      typeof payload.selected?.effectiveUrl === "string"
        ? payload.selected.effectiveUrl
        : null;
    scope.__PVL_LAST_TRANSLATED_SUBTITLES_URL = pvlSelectedUrl;
    scope.__VOT_LAST_EXTERNAL_SUBTITLE_URL__ = pvlSelectedUrl;
  }
}

function logAvailableSubtitleDescriptors(
  handler: VideoHandler,
  subtitleDescriptors: readonly IndexedSubtitleDescriptor[],
): void {
  const entries = subtitleDescriptors.map(toSubtitleConsoleEntry);
  setSubtitleConsoleGlobals({ tracks: entries });

  const logKey = entries
    .map((entry) =>
      [
        entry.index,
        entry.language,
        entry.translatedFromLanguage,
        entry.source,
        entry.isAutoGenerated ? "1" : "0",
        entry.url,
      ].join("|"),
    )
    .join("||");

  if (subtitlesListLogKey.get(handler) === logKey) {
    return;
  }

  subtitlesListLogKey.set(handler, logKey);
}

function mergeUniqueSubtitleDescriptors(
  ...lists: ReadonlyArray<readonly unknown[]>
): SubtitleDescriptor[] {
  const merged: SubtitleDescriptor[] = [];
  const seen = new Set<string>();

  for (const list of lists) {
    for (const item of list) {
      const descriptor = asSubtitleDescriptor(item);
      if (!descriptor) {
        continue;
      }

      const key = [
        descriptor.source,
        descriptor.language,
        descriptor.translatedFromLanguage ?? "",
        descriptor.url,
      ].join("|");

      if (seen.has(key)) {
        continue;
      }

      seen.add(key);
      merged.push(descriptor);
    }
  }

  return merged;
}

function parseSubtitlesOptionIndex(value: string): number | null {
  if (!SUBTITLES_INDEX_OPTION_PATTERN.test(value)) {
    return null;
  }

  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    return null;
  }

  return parsed;
}

function getSubtitleDescriptorAtIndex(
  subtitles: readonly unknown[],
  index: number,
): SubtitleDescriptor | null {
  if (!Number.isInteger(index) || index < 0 || index >= subtitles.length) {
    return null;
  }

  return asSubtitleDescriptor(subtitles[index]);
}

function nextSubtitlesSelectionRequestVersion(handler: VideoHandler): number {
  const nextVersion = (subtitlesSelectionRequestVersion.get(handler) ?? 0) + 1;
  subtitlesSelectionRequestVersion.set(handler, nextVersion);
  return nextVersion;
}

function isCurrentSubtitlesSelectionRequest(
  handler: VideoHandler,
  requestVersion: number,
): boolean {
  return subtitlesSelectionRequestVersion.get(handler) === requestVersion;
}

function createDisabledSubtitlesOption(): SubtitlesSelectOption {
  return {
    label: localizationProvider.get("VOTSubtitlesDisabled"),
    value: DISABLED_SUBTITLES_VALUE,
    selected: true,
    disabled: false,
  };
}

function buildSubtitlesSelectOptions(
  subtitleDescriptors: readonly IndexedSubtitleDescriptor[],
  selectedValue: string = DISABLED_SUBTITLES_VALUE,
): SubtitlesSelectOption[] {
  const options: SubtitlesSelectOption[] = [
    {
      ...createDisabledSubtitlesOption(),
      selected: selectedValue === DISABLED_SUBTITLES_VALUE,
    },
  ];

  for (const { descriptor, index } of subtitleDescriptors) {
    options.push({
      label: buildSubtitleLabel(descriptor),
      value: String(index),
      selected: String(index) === selectedValue,
      disabled: false,
    });
  }

  return options;
}

function getSelectedSubtitlesValue(
  selectedValues: Iterable<string>,
): string | undefined {
  const iterator = selectedValues[Symbol.iterator]();
  const first = iterator.next();
  return first.done ? undefined : first.value;
}

function buildSubtitleLabel(subtitle: SubtitleDescriptor): string {
  const languageLabel = localizationProvider.getLangLabel(subtitle.language);
  const translatedFromLabel = subtitle.translatedFromLanguage
    ? ` ${localizationProvider.get("VOTTranslatedFrom")} ${localizationProvider.getLangLabel(
        subtitle.translatedFromLanguage,
      )}`
    : "";
  const sourceSuffix =
    subtitle.source === "yandex" ? "" : `, ${globalThis.location.hostname}`;
  const autogeneratedSuffix = subtitle.isAutoGenerated
    ? ` (${localizationProvider.get("VOTAutogenerated")})`
    : "";

  return `${languageLabel}${translatedFromLabel}${sourceSuffix}${autogeneratedSuffix}`;
}

function normalizeLang(lang?: string): string {
  return (lang ?? "").toLowerCase();
}

function baseLang(lang?: string): string {
  const normalized = normalizeLang(lang);
  // Match both BCP-47 styles (en-US) and underscore styles (en_US)
  return normalized.split(/[-_]/)[0];
}

function langMatches(candidate?: string, desired?: string): boolean {
  if (!candidate || !desired) return false;
  const cand = normalizeLang(candidate);
  const want = normalizeLang(desired);
  return cand === want || baseLang(cand) === baseLang(want);
}

/**
 * Picks the best subtitles track for the current (from -> to) language pair.
 *
 * Priority:
 * 1) Yandex subtitles for the exact language pair
 * 2) (Special case when from == to) native subtitles, then site subtitles
 *    for the target language, and only then Yandex target-language subtitles
 * 3) Yandex subtitles for the target language
 * 4) Other providers for the exact language pair
 * 5) Other providers for the target language (prefer non-autogenerated)
 *
 * If target-language subtitles are unavailable, returns null (show nothing).
 */
function pickBestSubtitlesIndex(
  subtitles: IndexedSubtitleDescriptor[],
  fromLang: string,
  toLang: string,
): number | null {
  if (!subtitles.length) return null;

  const from = normalizeLang(fromLang);
  const to = normalizeLang(toLang);
  const fromIsAuto = from === "auto" || from === "";

  const fromBase = baseLang(from);
  const toBase = baseLang(to);

  const isYandex = (s: SubtitleDescriptor) => s.source === "yandex";
  const isAutoGenerated = (s: SubtitleDescriptor) => Boolean(s.isAutoGenerated);
  const matchesPair = (
    s: SubtitleDescriptor,
    wantFrom: string,
    wantTo: string,
  ) => {
    if (!langMatches(s.language, wantTo)) return false;
    if (fromIsAuto) return true;
    return langMatches(s.translatedFromLanguage, wantFrom);
  };

  const isSameLangOriginal = (s: SubtitleDescriptor, lang: string) => {
    if (!langMatches(s.language, lang)) return false;
    // Prefer native captions when source and target language are the same.
    if (!s.translatedFromLanguage) return true;
    return langMatches(s.translatedFromLanguage, lang);
  };

  const find = (predicate: (s: SubtitleDescriptor) => boolean) =>
    subtitles.find(({ descriptor }) => predicate(descriptor))?.index ?? null;
  const findOtherTarget = (): number | null => {
    const otherTargetManual = find(
      (s) => !isYandex(s) && langMatches(s.language, to) && !isAutoGenerated(s),
    );
    if (otherTargetManual != null) return otherTargetManual;

    return find(
      (s) => !isYandex(s) && langMatches(s.language, to) && isAutoGenerated(s),
    );
  };

  // 1) Yandex exact pair
  const yandexPair = find((s) => isYandex(s) && matchesPair(s, from, to));
  if (yandexPair != null) return yandexPair;

  // Special-case: when the video language and target language are the same,
  // prefer native subtitles in that language over subtitles translated from a
  // different source language.
  if (!fromIsAuto && fromBase && toBase && fromBase === toBase) {
    const nativeManual = find(
      (s) => isSameLangOriginal(s, to) && !isAutoGenerated(s),
    );
    if (nativeManual != null) return nativeManual;

    const nativeAuto = find(
      (s) => isSameLangOriginal(s, to) && isAutoGenerated(s),
    );
    if (nativeAuto != null) return nativeAuto;

    const otherTarget = findOtherTarget();
    if (otherTarget != null) return otherTarget;

    const yandexTargetSameLang = find(
      (s) => isYandex(s) && langMatches(s.language, to),
    );
    if (yandexTargetSameLang != null) return yandexTargetSameLang;
  }

  // 2) Yandex target language
  const yandexTarget = find((s) => isYandex(s) && langMatches(s.language, to));
  if (yandexTarget != null) return yandexTarget;

  // 3) Other providers exact pair
  const otherPair = find((s) => !isYandex(s) && matchesPair(s, from, to));
  if (otherPair != null) return otherPair;

  // 4) Other providers target language, prefer non-autogenerated
  const otherTarget = findOtherTarget();
  if (otherTarget != null) return otherTarget;

  return null;
}

function clearSubtitleContent(
  handler: VideoHandler,
  overlayView: NonNullable<VideoHandler["uiManager"]["votOverlayView"]>,
): void {
  if (handler.hasSubtitlesWidget()) handler.subtitlesWidget?.setContent(null);
  overlayView.downloadSubtitlesButton.hidden = true;
  handler.yandexSubtitles = null;
  overlayView.syncSubtitlesButtonUi();
}

export async function changeSubtitlesLang(
  this: VideoHandler,
  subs: string,
  automatic = false,
): Promise<VideoHandler> {
  debug.log("[onchange] subtitles", subs);
  const requestVersion = nextSubtitlesSelectionRequestVersion(this);
  const overlayView = this.uiManager.votOverlayView;
  if (!overlayView?.subtitlesSelect || !overlayView.downloadSubtitlesButton) {
    return this;
  }
  overlayView.subtitlesSelect.setSelectedValue(subs);
  if (subs === DISABLED_SUBTITLES_VALUE) {
    const watch = watchFor(this);
    if (watch) {
      watch.enabled = false;
      clearTimeout(watch.timer);
      watch.timer = undefined;
    }
    clearSubtitleContent(this, overlayView);
    setSubtitleConsoleGlobals({ selected: null });
    return this;
  }

  if (!automatic) {
    const watch = watches.get(this);
    if (watch) {
      watch.enabled = false;
      clearTimeout(watch.timer);
      watch.timer = undefined;
    }
  }
  const subtitlesIndex = parseSubtitlesOptionIndex(subs);
  if (subtitlesIndex == null) {
    clearSubtitleContent(this, overlayView);
    return this;
  }

  const descriptor = getSubtitleDescriptorAtIndex(
    this.subtitles,
    subtitlesIndex,
  );
  if (!descriptor) {
    clearSubtitleContent(this, overlayView);
    setSubtitleConsoleGlobals({ selected: null });
    return this;
  }

  let subtitlesObj: SubtitleDescriptor = { ...descriptor };
  const proxiedSubtitlesUrl = proxifyYandexSubtitlesUrl(subtitlesObj.url, {
    translateProxyEnabled: this.data?.translateProxyEnabled,
    proxyWorkerHost: this.data?.proxyWorkerHost,
    umpBaseUrl: this.data?.umpBaseUrl,
    proxyServerPreset: this.data?.proxyServerPreset,
  });
  if (proxiedSubtitlesUrl !== subtitlesObj.url) {
    subtitlesObj = {
      ...subtitlesObj,
      url: proxiedSubtitlesUrl,
    };
    console.log(`[FORK] Subs proxied via ${subtitlesObj.url}`);
  }

  const selectedTrack = {
    index: subtitlesIndex,
    language: descriptor.language,
    translatedFromLanguage: descriptor.translatedFromLanguage ?? "",
    source: descriptor.source,
    isAutoGenerated: Boolean(descriptor.isAutoGenerated),
    originalUrl: descriptor.url,
    effectiveUrl: subtitlesObj.url,
  };
  setSubtitleConsoleGlobals({ selected: selectedTrack });

  let fetchedSubtitles: ProcessedSubtitles;

  overlayView.syncSubtitlesButtonUi(true);
  try {
    fetchedSubtitles = await SubtitlesProcessor.fetchSubtitles(subtitlesObj);
  } catch (error) {
    console.error("[FORK][subtitles][fetch failed]", subtitlesObj, error);
    if (isCurrentSubtitlesSelectionRequest(this, requestVersion))
      overlayView.syncSubtitlesButtonUi();
    return this;
  }
  if (!isCurrentSubtitlesSelectionRequest(this, requestVersion)) {
    return this;
  }

  const hasVisibleSubtitles =
    Array.isArray(fetchedSubtitles.subtitles) &&
    fetchedSubtitles.subtitles.length > 0;

  if (!hasVisibleSubtitles) {
    debug.log("[subtitles] fetched subtitles are empty", subtitlesObj);
    if (this.hasSubtitlesWidget()) {
      this.subtitlesWidget?.setContent(null);
    }
    overlayView.subtitlesSelect.setSelectedValue(DISABLED_SUBTITLES_VALUE);
    overlayView.downloadSubtitlesButton.hidden = true;
    this.yandexSubtitles = null;
    overlayView.syncSubtitlesButtonUi();
    return this;
  }

  this.yandexSubtitles = fetchedSubtitles;
  this.getSubtitlesWidget().setContent(
    this.yandexSubtitles,
    subtitlesObj.language,
  );
  overlayView.downloadSubtitlesButton.hidden = false;
  overlayView.syncSubtitlesButtonUi();
  return this;
}

export async function updateSubtitlesLangSelect(this: VideoHandler) {
  const overlayView = this.uiManager.votOverlayView;
  if (!overlayView?.subtitlesSelect) {
    return;
  }

  const subtitleDescriptors = getIndexedSubtitleDescriptors(this.subtitles);
  logAvailableSubtitleDescriptors(this, subtitleDescriptors);
  const currentValue =
    getSelectedSubtitlesValue(overlayView.subtitlesSelect.selectedValues) ??
    DISABLED_SUBTITLES_VALUE;
  const canPreserveCurrentSelection =
    currentValue !== DISABLED_SUBTITLES_VALUE && this.hasSubtitlesWidget();
  const hasCurrentOption =
    currentValue === DISABLED_SUBTITLES_VALUE ||
    subtitleDescriptors.some(({ index }) => String(index) === currentValue);
  const nextValue =
    canPreserveCurrentSelection && hasCurrentOption
      ? currentValue
      : DISABLED_SUBTITLES_VALUE;
  const updatedOptions = buildSubtitlesSelectOptions(
    subtitleDescriptors,
    nextValue,
  );
  overlayView.subtitlesSelect.updateItems(updatedOptions);
  overlayView.subtitlesSelect.setSelectedValue(nextValue);
  overlayView.syncSubtitlesButtonUi?.();

  if (nextValue !== DISABLED_SUBTITLES_VALUE) {
    return;
  }

  if (currentValue !== DISABLED_SUBTITLES_VALUE) {
    clearSubtitleContent(this, overlayView);
    setSubtitleConsoleGlobals({ selected: null });
  }
}

export async function ensureSubtitlesForCurrentLangPair(this: VideoHandler) {
  const cacheKey = getCurrentSubtitlesCacheKey(this);

  if (!cacheKey) {
    if (this.subtitlesCacheKey !== null || this.subtitles.length > 0) {
      this.subtitles = [];
      this.subtitlesCacheKey = null;
      await this.updateSubtitlesLangSelect();
    }
    return this;
  }

  if (
    this.subtitlesCacheKey === cacheKey &&
    this.subtitles.some(
      (s) =>
        s.source === "yandex" &&
        langMatches(s.language, getPreferredSubtitlesLanguage(this)),
    )
  ) {
    return this;
  }

  const siteSubtitles = Array.isArray(this.videoData?.subtitles)
    ? this.videoData.subtitles
    : [];

  const cachedSubs = this.cacheManager.getSubtitles(cacheKey);
  if (
    cachedSubs?.some(
      (s) =>
        s.source === "yandex" &&
        langMatches(s.language, getPreferredSubtitlesLanguage(this)),
    )
  ) {
    this.subtitles = mergeUniqueSubtitleDescriptors(
      siteSubtitles,
      Array.isArray(cachedSubs) ? cachedSubs : [],
    );
    this.subtitlesCacheKey = cacheKey;
    await this.updateSubtitlesLangSelect();
    return this;
  }

  await this.loadSubtitles();
  return this;
}

/**
 * Hotkey/helper: enables subtitles for the currently selected language pair.
 *
 * If an exact "from -> to" subtitles track is unavailable, falls back to any
 * subtitles track in the target language.
 * For same-language pair (from == to), prefer site subtitles before Yandex.
 */
export async function enableSubtitlesForCurrentLangPair(this: VideoHandler) {
  const overlayView = this.uiManager.votOverlayView;
  if (!overlayView?.subtitlesSelect) return this;

  const watch = watchFor(this);
  if (!watch) return this;
  if (watch.enabled && (watch.running || watch.timer)) return this;
  watch.enabled = true;
  const site = this.videoData?.subtitles ?? [];
  const cached = this.cacheManager.getSubtitles(watch.key) ?? [];
  this.subtitles = mergeUniqueSubtitleDescriptors(site, cached);
  this.subtitlesCacheKey = watch.key;
  await this.updateSubtitlesLangSelect();
  await selectBest(this, watch);
  if (watch.enabled && currentWatch(this, watch))
    void refreshWatchedSubtitles(this, watch);
  return this;
}

/**
 * Hotkey helper: toggles subtitles.
 *
 * - If subtitles are currently enabled (any non-"disabled" value), disable them.
 * - If subtitles are disabled, enable the best subtitles for the current
 *   language pair.
 */
export async function toggleSubtitlesForCurrentLangPair(this: VideoHandler) {
  const overlayView = this.uiManager.votOverlayView;
  if (!overlayView?.subtitlesSelect) return this;

  const currentValue = getSelectedSubtitlesValue(
    overlayView.subtitlesSelect.selectedValues,
  );
  const hasRenderedSubtitles =
    Array.isArray(this.yandexSubtitles?.subtitles) &&
    this.yandexSubtitles.subtitles.length > 0;
  const hasActiveSelection =
    Boolean(currentValue) && currentValue !== DISABLED_SUBTITLES_VALUE;

  if (
    watches.get(this)?.enabled ||
    (hasActiveSelection && hasRenderedSubtitles)
  ) {
    await this.changeSubtitlesLang(DISABLED_SUBTITLES_VALUE);
    return this;
  }

  if (hasActiveSelection && currentValue) {
    await this.changeSubtitlesLang(currentValue);
    return this;
  }

  await this.enableSubtitlesForCurrentLangPair();
  return this;
}

// On-demand preparation must not depend on the display preference.
const preparationLoads = new WeakMap<
  VideoHandler,
  { key: string; url: string; task: Promise<void> }
>();
const PREPARATION_ATTEMPTS = 4;
const PREPARATION_RETRY_MS = 5_000;

export async function loadSubtitles(this: VideoHandler, prepare = false) {
  if (!prepare) return loadSubtitlesOnce.call(this, false);
  const key = getCurrentSubtitlesCacheKey(this);
  const url = this.videoData?.url;
  if (!key || !url) return loadSubtitlesOnce.call(this, true);
  const existing = preparationLoads.get(this);
  if (existing?.key === key && existing.url === url) return existing.task;
  const current = () =>
    getCurrentSubtitlesCacheKey(this) === key && this.videoData?.url === url;
  const ready = () =>
    this.subtitlesCacheKey === key &&
    this.subtitles.some(
      (s) =>
        s.source === "yandex" &&
        langMatches(s.language, getPreferredSubtitlesLanguage(this)),
    );
  const task = (async () => {
    for (
      let attempt = 0;
      attempt < PREPARATION_ATTEMPTS && current();
      attempt++
    ) {
      if (ready()) return;
      await loadSubtitlesOnce.call(this, true);
      if (!current() || ready()) return;
      if (attempt + 1 < PREPARATION_ATTEMPTS) {
        debug.log(
          "[FORK][subtitles] waiting for Yandex subtitles",
          attempt + 1,
        );
        await new Promise<void>((resolve) =>
          setTimeout(resolve, PREPARATION_RETRY_MS),
        );
      }
    }
  })();
  preparationLoads.set(this, { key, url, task });
  try {
    await task;
  } finally {
    if (preparationLoads.get(this)?.task === task)
      preparationLoads.delete(this);
  }
}

async function loadSubtitlesOnce(this: VideoHandler, prepare = false) {
  if (!this.videoData?.videoId) {
    console.error(
      `[FORK] ${localizationProvider.getDefault("VOTNoVideoIDFound")}`,
    );
    this.subtitles = [];
    this.subtitlesCacheKey = null;
    return;
  }

  const subtitleLanguage = getPreferredSubtitlesLanguage(this);
  if (!subtitleLanguage) {
    this.subtitles = [];
    this.subtitlesCacheKey = null;
    await this.updateSubtitlesLangSelect();
    return;
  }

  const detectedLanguage = getCacheDetectedLanguage(this);
  if (!detectedLanguage) {
    this.subtitles = [];
    this.subtitlesCacheKey = null;
    await this.updateSubtitlesLangSelect();
    return;
  }

  const cacheKey = this.getSubtitlesCacheKey(
    this.videoData.videoId,
    detectedLanguage,
    subtitleLanguage,
  );

  const siteSubtitles = Array.isArray(this.videoData.subtitles)
    ? this.videoData.subtitles
    : [];

  const originalVideo = this.videoData;
  const requestWatch = watches.get(this);
  const originalId = originalVideo.videoId;
  const originalUrl = originalVideo.url;
  const isCurrent = () =>
    (!requestWatch || watches.get(this) === requestWatch) &&
    this.videoData?.videoId === originalId &&
    this.videoData?.url === originalUrl &&
    getCurrentSubtitlesCacheKey(this) === cacheKey;
  let preparedUrl: Promise<string> | undefined;
  const getRequestData = async () => {
    const source = this.translationHandler?.subtitleTranslationSource;
    const matched =
      source?.id === originalId &&
      source.originalUrl === originalUrl &&
      source.videoData.url
        ? source
        : undefined;
    let url = matched?.videoData.url;

    if (url == null) {
      preparedUrl ??=
        this.translationHandler.prepareSubtitlesSource(originalVideo);
      url = await preparedUrl;
    }
    if (!url) throw new Error("Missing prepared subtitles URL");
    return {
      ...originalVideo,
      url,
      detectedLanguage:
        matched?.requestLang ??
        this.getRequestLangForTranslation(
          detectedLanguage as RequestLang,
          subtitleLanguage as ResponseLang,
        ),
      responseLanguage: subtitleLanguage,
      exactTranslationSource: true,
    };
  };

  try {
    let cachedSubs = this.cacheManager.getSubtitles(cacheKey);

    if (
      !cachedSubs?.some(
        (s) =>
          s.source === "yandex" && langMatches(s.language, subtitleLanguage),
      )
    ) {
      let inflight = this.subtitlesLoadPromises.get(cacheKey);
      if (inflight === undefined) {
        inflight = SubtitlesProcessor.getSubtitles(
          this.votClient,
          {
            ...this.videoData,
            detectedLanguage,
            responseLanguage: subtitleLanguage,
          },
          { getRequestData, isCurrent },
        );
        this.subtitlesLoadPromises.set(cacheKey, inflight);
        if (!prepare || requestWatch?.enabled)
          this.uiManager.votOverlayView?.syncSubtitlesButtonUi(true);
      }

      try {
        cachedSubs = await inflight;
        if (!isCurrent()) return;
        cachedSubs = mergeUniqueSubtitleDescriptors(
          this.cacheManager.getSubtitles(cacheKey) ?? [],
          Array.isArray(cachedSubs) ? cachedSubs : [],
        ).filter((s) => s.source === "yandex");
        if (cachedSubs.some((s) => s.source === "yandex")) {
          this.cacheManager.setSubtitles(cacheKey, cachedSubs);
        } else {
          this.cacheManager.deleteSubtitles?.(cacheKey);
        }
      } finally {
        if (this.subtitlesLoadPromises.get(cacheKey) === inflight) {
          this.subtitlesLoadPromises.delete(cacheKey);
        }
      }
    }

    if (!isCurrent()) return;
    const apiSubtitles = Array.isArray(cachedSubs) ? cachedSubs : [];
    this.subtitles = mergeUniqueSubtitleDescriptors(
      siteSubtitles,
      apiSubtitles,
    );
    this.subtitlesCacheKey = cacheKey;
  } catch (error) {
    if (!isCurrent()) return;
    console.error("[FORK] Failed to load subtitles:", error);
    this.subtitles = mergeUniqueSubtitleDescriptors(
      siteSubtitles,
      this.cacheManager.getSubtitles(cacheKey) ?? [],
    );
    this.subtitlesCacheKey = null;
  }

  await this.updateSubtitlesLangSelect();
}

export function collectLiveDomTrackDescriptors(
  handler: VideoHandler,
): SubtitleDescriptor[] {
  const videoEl = handler.video;
  if (!videoEl || typeof videoEl.querySelectorAll !== "function") {
    return [];
  }
  const siteSource =
    String(
      handler.site?.host || globalThis.location?.hostname || "native",
    ).trim() || "native";
  const found: SubtitleDescriptor[] = [];
  for (const track of Array.from(videoEl.querySelectorAll("track"))) {
    const kind = String(track.kind || track.getAttribute("kind") || "")
      .trim()
      .toLowerCase();
    if (kind && kind !== "subtitles" && kind !== "captions") continue;
    const rawUrl = String(track.src || track.getAttribute("src") || "").trim();
    if (!rawUrl) continue;
    let resolvedUrl = rawUrl;
    try {
      resolvedUrl = new URL(
        rawUrl,
        typeof document !== "undefined" ? document.baseURI : undefined,
      ).href;
    } catch {
      // keep rawUrl
    }
    const cleanPath = resolvedUrl.split(/[?#]/u, 1)[0]?.toLowerCase() ?? "";
    const format: SubtitleDescriptor["format"] = cleanPath.endsWith(".srt")
      ? "srt"
      : cleanPath.endsWith(".ass")
        ? "ass"
        : cleanPath.endsWith(".json")
          ? "json"
          : "vtt";
    const language =
      String(
        track.srclang ||
          track.track?.language ||
          track.getAttribute("srclang") ||
          track.label ||
          "und",
      )
        .trim()
        .toLowerCase() || "und";
    found.push({
      source: siteSource,
      format,
      language,
      url: resolvedUrl,
      isAutoGenerated: kind === "captions",
    });
  }
  return found;
}

function collectPerformanceResourceSubtitles(
  handler: VideoHandler,
): SubtitleDescriptor[] {
  if (
    typeof performance === "undefined" ||
    typeof performance.getEntriesByType !== "function"
  ) {
    return [];
  }
  const siteSource =
    String(
      handler.site?.host || globalThis.location?.hostname || "native",
    ).trim() || "native";
  const found: SubtitleDescriptor[] = [];
  try {
    for (const entry of performance.getEntriesByType("resource")) {
      const rawUrl = String(entry?.name || "").trim();
      if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) continue;
      const cleanPath = rawUrl.split(/[?#]/u, 1)[0]?.toLowerCase() ?? "";
      const format: SubtitleDescriptor["format"] | null = cleanPath.endsWith(
        ".vtt",
      )
        ? "vtt"
        : cleanPath.endsWith(".srt")
          ? "srt"
          : cleanPath.endsWith(".ass")
            ? "ass"
            : null;
      if (!format) continue;
      if (/thumb|sprite|storyboard|preview/i.test(cleanPath)) continue;
      const langMatch =
        /[._/-]([a-z]{2}(?:-[a-z]{2})?)\.(?:vtt|srt|ass)$/i.exec(cleanPath);
      found.push({
        source: siteSource,
        format,
        language: langMatch?.[1]?.toLowerCase() || "und",
        url: rawUrl,
      });
    }
  } catch {
    // Ignore restricted resource timing entries
  }
  return found;
}

const SUMMARY_SUBTITLE_POLL_ATTEMPTS = 5;
const SUMMARY_SUBTITLE_POLL_DELAY_MS = 3_500;

function abortableSummaryWait(
  ms: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(!signal?.aborted);
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

// Discover subtitle descriptors for summarization without altering displayed subtitles or UI state.
export async function discoverSubtitlesForSummary(
  handler: VideoHandler,
  options: {
    signal?: AbortSignal;
    waitForPending?: boolean;
    pollDelayMs?: number;
    includeVotTracks?: boolean;
  } = {},
): Promise<SubtitleDescriptor[]> {
  const {
    signal,
    waitForPending = false,
    pollDelayMs = SUMMARY_SUBTITLE_POLL_DELAY_MS,
    includeVotTracks = false,
  } = options;
  const video = handler.videoData;
  if (!video?.videoId) return collectLiveDomTrackDescriptors(handler);
  if (handler.data) {
    syncRuntimeUmpConfig(handler.data);
  }
  const current = () =>
    !signal?.aborted && handler.videoData?.videoId === video.videoId;

  const siteSubtitles = Array.isArray(video.subtitles) ? video.subtitles : [];
  const domTrackSubtitles = collectLiveDomTrackDescriptors(handler);
  const perfSubtitles = collectPerformanceResourceSubtitles(handler);
  const sniffedSubtitles = getSniffedSiteSubtitles(
    String(handler.site?.host || ""),
    video.videoId,
  );
  const activeSubtitles = Array.isArray(handler.subtitles)
    ? handler.subtitles
    : [];
  const detectedLanguage = getCacheDetectedLanguage(handler) ?? "auto";
  const subtitleLanguage = getPreferredSubtitlesLanguage(handler) ?? "ru";
  const cacheKey = handler.getSubtitlesCacheKey(
    video.videoId,
    detectedLanguage,
    subtitleLanguage,
  );
  const ruCacheKey = handler.getSubtitlesCacheKey(
    video.videoId,
    detectedLanguage,
    "ru",
  );
  const cachedPrimary = handler.cacheManager.getSubtitles(cacheKey) ?? [];
  const cachedRu =
    ruCacheKey !== cacheKey
      ? (handler.cacheManager.getSubtitles(ruCacheKey) ?? [])
      : [];

  let apiSubtitles: SubtitleDescriptor[] = [];
  const existingMerged = mergeUniqueSubtitleDescriptors(
    siteSubtitles,
    domTrackSubtitles,
    perfSubtitles,
    sniffedSubtitles,
    activeSubtitles,
    cachedPrimary,
    cachedRu,
  );
  const hasOriginalTrack = existingMerged.some(
    (s) => !s.translatedFromLanguage && !/[?&]tlang=/i.test(s.url),
  );
  const hasRussianTrack = existingMerged.some((s) =>
    langMatches(s.language, "ru"),
  );

  if (
    (includeVotTracks || !hasOriginalTrack || !hasRussianTrack) &&
    handler.votClient
  ) {
    let preparedUrl: Promise<string> | undefined;
    const getRequestData = async () => {
      const source = handler.translationHandler?.subtitleTranslationSource;
      const matched =
        source?.id === video.videoId && source.videoData.url
          ? source
          : undefined;
      let url = matched?.videoData.url;
      if (url == null && handler.translationHandler) {
        preparedUrl ??=
          handler.translationHandler.prepareSubtitlesSource(video);
        url = await preparedUrl;
      }
      if (!url) url = video.url;
      return {
        ...video,
        url,
        detectedLanguage:
          matched?.requestLang ??
          handler.getRequestLangForTranslation(
            detectedLanguage as RequestLang,
            "ru",
          ),
        responseLanguage: "ru" as ResponseLang,
        exactTranslationSource: true,
      };
    };

    const maxAttempts = waitForPending ? SUMMARY_SUBTITLE_POLL_ATTEMPTS : 1;
    let triggeredTranslationWarmup = false;

    for (let attempt = 0; attempt < maxAttempts && current(); attempt += 1) {
      let pollMeta = { waiting: false, count: 0 };
      try {
        const fetched = await SubtitlesProcessor.getSubtitles(
          handler.votClient,
          {
            ...video,
            detectedLanguage,
            responseLanguage: "ru",
          },
          {
            getRequestData,
            isCurrent: current,
            onResponse: (meta) => {
              pollMeta = meta;
            },
          },
        );
        if (current() && Array.isArray(fetched) && fetched.length > 0) {
          apiSubtitles = fetched;
          const yandexOnly = fetched.filter((s) => s.source === "yandex");
          if (yandexOnly.length > 0) {
            handler.cacheManager.setSubtitles(ruCacheKey, yandexOnly);
          }
          break;
        }
      } catch {
        // Keep site/cached descriptors when background API lookup fails.
        break;
      }

      if (!waitForPending || !current()) break;

      // On non-YouTube sites (e.g. cloud.mail.ru, UMP sites), Yandex often does not
      // start ASR subtitle generation until a translation request has been registered.
      const siteHost = String(
        handler.site?.host || video.host || "",
      ).toLowerCase();
      if (
        !pollMeta.waiting &&
        !triggeredTranslationWarmup &&
        (includeVotTracks || existingMerged.length === 0) &&
        siteHost !== "youtube" &&
        !handler.translationHandler?.subtitleTranslationSource &&
        typeof (handler.votClient as { translateVideo?: unknown })
          ?.translateVideo === "function"
      ) {
        triggeredTranslationWarmup = true;
        try {
          const reqData = await getRequestData();
          if (current()) {
            await handler.votClient.translateVideo({
              videoData: {
                host: reqData.host as any,
                url: reqData.url,
                videoId: reqData.videoId,
                duration: reqData.duration,
              },
              requestLang: reqData.detectedLanguage as RequestLang,
              responseLang: "ru",
            });
            pollMeta = { waiting: true, count: 0 };
          }
        } catch {
          // Warmup is best-effort; continue checking fallback sources.
        }
      }

      if (!pollMeta.waiting || attempt + 1 >= maxAttempts) {
        break;
      }

      const okToContinue = await abortableSummaryWait(pollDelayMs, signal);
      if (!okToContinue || !current()) break;
    }
  }

  const mergedAll = mergeUniqueSubtitleDescriptors(
    siteSubtitles,
    domTrackSubtitles,
    perfSubtitles,
    sniffedSubtitles,
    activeSubtitles,
    cachedPrimary,
    cachedRu,
    apiSubtitles,
  );

  // Opportunistically populate handler.subtitles if it was empty without altering active track.
  if (
    current() &&
    Array.isArray(handler.subtitles) &&
    handler.subtitles.length === 0 &&
    mergedAll.length > 0
  ) {
    handler.subtitles = mergedAll;
  }

  return mergedAll.map((descriptor) => ({
    ...descriptor,
    url: proxifyYandexSubtitlesUrl(descriptor.url, {
      translateProxyEnabled: handler.data?.translateProxyEnabled,
      proxyWorkerHost: handler.data?.proxyWorkerHost,
      umpBaseUrl: handler.data?.umpBaseUrl,
      proxyServerPreset: handler.data?.proxyServerPreset,
    }),
  }));
}

async function fetchDescriptorWithDirectFallback(
  track: SubtitleDescriptor,
): Promise<ProcessedSubtitles> {
  const primary = await SubtitlesProcessor.fetchSubtitles(track);
  if (primary.subtitles.length > 0) {
    return primary;
  }
  const unproxiedUrl = unproxifyYandexSubtitlesUrl(track.url);
  if (unproxiedUrl && unproxiedUrl !== track.url) {
    return SubtitlesProcessor.fetchSubtitles({
      ...track,
      url: unproxiedUrl,
    });
  }
  return primary;
}

// Read subtitle content for a summary without selecting or displaying a track.
export async function fetchSubtitlesForSummary(
  handler: VideoHandler,
  mode: "original" | "ru" | "any" = "original",
  signal?: AbortSignal,
  discoveredTracks?: SubtitleDescriptor[],
) {
  const video = handler.videoData;
  if (!video?.videoId) return;
  const current = () =>
    !signal?.aborted && handler.videoData?.videoId === video.videoId;

  const detected = getCacheDetectedLanguage(handler);
  const preferredLang = getPreferredSubtitlesLanguage(handler);
  const isOriginal = (s: SubtitleDescriptor) =>
    !s.translatedFromLanguage && !/[?&]tlang=/i.test(s.url);

  const scoreOriginal = (s: SubtitleDescriptor) =>
    (isOriginal(s) ? 8 : 0) +
    (detected && detected !== "auto" && langMatches(s.language, detected)
      ? 4
      : 0) +
    (!s.isAutoGenerated ? 2 : 0) +
    (s.source !== "yandex" ? 1 : 0);

  const scoreRussian = (s: SubtitleDescriptor) =>
    (langMatches(s.language, "ru") ? 10 : -100) +
    (isOriginal(s) ? 4 : 0) +
    (!s.isAutoGenerated ? 2 : 0) +
    (s.source === "yandex" ? 1 : 0);

  const scoreAny = (s: SubtitleDescriptor) =>
    (preferredLang && langMatches(s.language, preferredLang) ? 6 : 0) +
    (detected && detected !== "auto" && langMatches(s.language, detected)
      ? 5
      : 0) +
    (langMatches(s.language, "ru") || langMatches(s.language, "en") ? 3 : 0) +
    (isOriginal(s) ? 2 : 0) +
    (!s.isAutoGenerated ? 1 : 0);

  const discovered =
    discoveredTracks ??
    (await discoverSubtitlesForSummary(handler, {
      signal,
      waitForPending: mode !== "ru",
    }));
  if (!current()) return;

  const tracks = discovered
    .filter((s) => (mode === "ru" ? langMatches(s.language, "ru") : true))
    .sort((a, b) =>
      mode === "ru"
        ? scoreRussian(b) - scoreRussian(a)
        : mode === "any"
          ? scoreAny(b) - scoreAny(a)
          : scoreOriginal(b) - scoreOriginal(a),
    );

  const maxToTry = mode === "any" ? 8 : 4;
  for (const track of tracks.slice(0, maxToTry)) {
    if (!current()) return;
    try {
      const result = await fetchDescriptorWithDirectFallback(track);
      if (!current()) return;
      const chars = result.subtitles.reduce(
        (n, cue) => n + (cue.text?.trim().length ?? 0),
        0,
      );
      if (chars > 0) {
        console.info("[VOT Summary] Background subtitles ready", {
          mode,
          language: track.language,
          source: track.source,
          cues: result.subtitles.length,
          chars,
        });
        return {
          cues: result.subtitles,
          language: track.language,
          isTranslated: !isOriginal(track),
        };
      }
    } catch {
      /* Try the next available track. */
    }
  }

  // Tier 3 final rescue: if `mode === "any"` and network tracks failed, return
  // already-rendered VOT cues in memory if present.
  if (
    mode === "any" &&
    Array.isArray(handler.yandexSubtitles?.subtitles) &&
    handler.yandexSubtitles.subtitles.length > 0
  ) {
    const chars = handler.yandexSubtitles.subtitles.reduce(
      (n, cue) => n + (cue.text?.trim().length ?? 0),
      0,
    );
    if (chars > 0) {
      return {
        cues: handler.yandexSubtitles.subtitles,
        language: preferredLang || detected || "vot",
        isTranslated: true,
      };
    }
  }

  console.warn("[VOT Summary] Background subtitle text unavailable", {
    mode,
    tracks: tracks.length,
  });
}
