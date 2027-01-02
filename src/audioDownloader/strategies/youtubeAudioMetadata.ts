/** YouTube audio metadata only. Transport-specific code belongs to its strategy. */
import YoutubeHelper from "../../core/youtubeHelper";
import { getYoutubeAudioFormatLanguage } from "../utils";

export type AudioFormat = {
  itag?: number;
  bitrate?: number;
  mimeType?: string;
  languageCode?: string;
  language?: string;
  audioTrackId?: string;
  audioTrack?: {
    id?: string;
    audioIsDefault?: boolean;
    languageCode?: string;
    language?: string;
  };
};

type PlayerResponse = {
  videoDetails?: { videoId?: string };
  microformat?: {
    playerMicroformatRenderer?: { defaultAudioLanguage?: string };
  };
  captions?: {
    playerCaptionsTracklistRenderer?: {
      audioTracks?: Array<{ audioTrackId?: string }>;
      defaultAudioTrackIndex?: number;
      captionTracks?: Array<{ kind?: string; languageCode?: string }>;
    };
  };
  streamingData?: { adaptiveFormats?: AudioFormat[]; formats?: AudioFormat[] };
};

/** Source languages accepted by the VOT translation backend. Shared by detection and downloaders. */
export const YOUTUBE_VOT_SOURCE_LANGUAGES = new Set([
  "ru",
  "en",
  "zh",
  "ko",
  "fr",
  "it",
  "es",
  "de",
  "ja",
]);

export const isSupportedYouTubeSourceLanguage = (value?: string): boolean => {
  const language = youtubeLanguage(value);
  return !!language && YOUTUBE_VOT_SOURCE_LANGUAGES.has(language);
};

export const youtubeLanguage = (id?: string): string | undefined =>
  id
    ?.replace(/\.\d+$/, "")
    .split(/[-_]/)[0]
    ?.toLowerCase() || undefined;

export const isYouTubeTranslationRequestLanguage = (value?: string): boolean =>
  youtubeLanguage(value) === "auto" || isSupportedYouTubeSourceLanguage(value);

const getTrackId = (format: AudioFormat) =>
  format.audioTrackId ?? format.audioTrack?.id;

function audioFormatLanguage(format: AudioFormat): string | undefined {
  return youtubeLanguage(
    getYoutubeAudioFormatLanguage(format, (tag) => {
      const language = youtubeLanguage(tag);
      return !!language && /^[a-z]{2,3}$/u.test(language) && language !== "und";
    }),
  );
}

type AudioPlayer = HTMLElement & {
  wrappedJSObject?: AudioPlayer;
  getPlayerResponse?: () => PlayerResponse;
  getVideoData?: () => { videoId?: string; video_id?: string };
  getAudioTrack?: () => { getLanguageInfo?: () => { id?: string } };
};

function getPlayerForVideo(
  videoId: string,
): { player?: AudioPlayer; response: PlayerResponse } | undefined {
  if (!videoId || typeof document === "undefined") return undefined;
  const players = document.querySelectorAll<AudioPlayer>(
    ".html5-video-player, #movie_player, #shorts-player, ytm-player, ytmusic-player",
  );
  let matchedPlayer: AudioPlayer | undefined;
  for (const element of players) {
    try {
      const player = element.wrappedJSObject ?? element;
      const response = player.getPlayerResponse?.();
      const responseId = response?.videoDetails?.videoId;
      if (responseId) {
        if (responseId === videoId) return { player, response };
        continue;
      }
      const data = player.getVideoData?.();
      if ((data?.videoId ?? data?.video_id) === videoId)
        matchedPlayer ??= player;
    } catch {
      // Another player can still be available while this one is being replaced.
    }
  }
  try {
    const response = YoutubeHelper.getPlayerResponse();
    if (response?.videoDetails?.videoId === videoId) {
      return { player: matchedPlayer, response };
    }
  } catch {
    // The local runtime helper may also be unavailable during navigation.
  }
  if (matchedPlayer) {
    return { player: matchedPlayer, response: { videoDetails: { videoId } } };
  }
}

export function getYouTubePlayerResponse(
  videoId: string,
): PlayerResponse | undefined {
  return getPlayerForVideo(videoId)?.response;
}

export function getYouTubeAudioMetadata(videoId: string) {
  const active = getPlayerForVideo(videoId);
  if (!active) return undefined;
  const { player, response } = active;
  let currentTrackId: string | undefined;
  try {
    currentTrackId = player?.getAudioTrack?.()?.getLanguageInfo?.()?.id;
  } catch {
    // Audio formats can still identify the track before this API is ready.
  }
  const captions = response.captions?.playerCaptionsTracklistRenderer;
  const tracks = captions?.audioTracks ?? [];
  const formats = [
    ...(response.streamingData?.adaptiveFormats ?? []),
    ...(response.streamingData?.formats ?? []),
  ].filter((format) => format.mimeType?.startsWith("audio/"));
  const original =
    tracks.find((t) => t.audioTrackId?.endsWith(".4")) ??
    tracks[captions?.defaultAudioTrackIndex ?? -1];
  const asr = new Set(
    (captions?.captionTracks ?? [])
      .filter((track) => track.kind === "asr")
      .map((track) => youtubeLanguage(track.languageCode))
      .filter((language) => language && language !== "und"),
  );
  const defaultFormat = formats.find(
    (format) =>
      (format.audioTrack?.audioIsDefault ||
        getTrackId(format)?.endsWith(".4")) &&
      audioFormatLanguage(format),
  );
  const originalLanguage = [
    youtubeLanguage(
      response.microformat?.playerMicroformatRenderer?.defaultAudioLanguage,
    ),
    youtubeLanguage(original?.audioTrackId),
    defaultFormat && audioFormatLanguage(defaultFormat),
    currentTrackId?.endsWith(".4")
      ? youtubeLanguage(currentTrackId)
      : undefined,
    asr.size === 1 ? asr.values().next().value : undefined,
  ].find((language) => language && language !== "und" && language !== "auto");
  // The original language and the media language are different concepts.
  // When the original is unsupported, select a concrete supported alternate.
  const selected = isSupportedYouTubeSourceLanguage(originalLanguage)
    ? (tracks.find(
        (t) =>
          youtubeLanguage(t.audioTrackId) === originalLanguage &&
          t.audioTrackId?.endsWith(".4"),
      ) ??
      tracks.find(
        (t) => youtubeLanguage(t.audioTrackId) === originalLanguage,
      ) ??
      original)
    : tracks.find((t) => isSupportedYouTubeSourceLanguage(t.audioTrackId));
  const preferredTrackId = isSupportedYouTubeSourceLanguage(currentTrackId)
    ? currentTrackId
    : selected?.audioTrackId;
  const fromFormats = selectYouTubeAudioTrack(formats, {
    preferredTrackId,
    originalLanguage,
  });
  const trackId = fromFormats?.trackId ?? preferredTrackId;
  const language =
    fromFormats?.language ??
    youtubeLanguage(trackId) ??
    (isSupportedYouTubeSourceLanguage(originalLanguage)
      ? originalLanguage
      : undefined);
  const languages = [
    ...new Set(
      [
        ...tracks.map((t) => youtubeLanguage(t.audioTrackId)),
        ...formats.map(audioFormatLanguage),
      ].filter((v): v is string => !!v),
    ),
  ];
  return {
    response,
    originalLanguage,
    language,
    trackId,
    originalTrackId: original?.audioTrackId,
    tracks,
    languages,
    usingAlternative:
      !!trackId && !!originalLanguage && language !== originalLanguage,
  };
}

/** Bind the language to formats from the same player response before choosing a bitrate. */
export function selectYouTubeAudioTrack<T extends AudioFormat>(
  formats: T[],
  options: {
    requestedLanguage?: string;
    preferredTrackId?: string;
    originalLanguage?: string;
  } = {},
) {
  const requested = youtubeLanguage(options.requestedLanguage);
  const auto = !requested || requested === "auto";
  const tracks = new Map<
    string,
    { formats: T[]; trackId?: string; language?: string; preferred: boolean }
  >();
  for (const format of formats) {
    if (
      !format.mimeType?.startsWith("audio/") ||
      typeof format.itag !== "number" ||
      !(Number(format.bitrate) > 0)
    )
      continue;
    const trackId = getTrackId(format);
    const language = audioFormatLanguage(format);
    const key = trackId ? `id:${trackId}` : `lang:${language ?? "unknown"}`;
    const preferred =
      format.audioTrack?.audioIsDefault === true ||
      trackId?.endsWith(".4") === true;
    const track = tracks.get(key);
    if (track) {
      track.formats.push(format);
      track.preferred ||= preferred;
      track.language ??= language;
    } else tracks.set(key, { formats: [format], trackId, language, preferred });
  }

  const candidates = [...tracks.values()];
  if (candidates.length === 1 && !candidates[0].language) {
    const original = youtubeLanguage(options.originalLanguage);
    if (original && /^[a-z]{2,3}$/u.test(original) && original !== "und")
      candidates[0].language = original;
  }
  const supported = candidates.filter(
    (track) =>
      isSupportedYouTubeSourceLanguage(track.language) &&
      (auto || track.language === requested),
  );
  const { preferredTrackId } = options;
  const preferredLanguage =
    preferredTrackId && !/\.\d+$/u.test(preferredTrackId)
      ? youtubeLanguage(preferredTrackId)
      : undefined;
  const chosen =
    supported.find(
      (track) => track.trackId && track.trackId === preferredTrackId,
    ) ??
    (preferredLanguage
      ? (supported.find(
          (track) => track.language === preferredLanguage && track.preferred,
        ) ?? supported.find((track) => track.language === preferredLanguage))
      : undefined) ??
    supported.find(
      (track) => track.language === options.originalLanguage && track.preferred,
    ) ??
    supported.find((track) => track.language === options.originalLanguage) ??
    supported.find((track) => track.preferred) ??
    supported[0] ??
    (auto && candidates.every((track) => !track.language)
      ? (candidates.find((track) => track.preferred) ??
        (candidates.length === 1 ? candidates[0] : undefined))
      : undefined);
  if (!chosen) return undefined;
  const format = selectSmallestYouTubeAudio(chosen.formats);
  if (!format) return undefined;
  return {
    format,
    formats: chosen.formats,
    trackId: chosen.trackId,
    language: chosen.language,
  };
}

/** Never substitute an unrelated dubbed track when multiple languages exist. */
export function selectSmallestYouTubeAudio<T extends AudioFormat>(
  formats: T[],
  trackId?: string,
  multilingual = false,
): T | undefined {
  const audio = formats.filter(
    (f) =>
      f.mimeType?.startsWith("audio/") &&
      typeof f.itag === "number" &&
      Number.isFinite(f.bitrate) &&
      (f.bitrate ?? 0) > 0,
  );
  const matching = trackId
    ? audio.filter((f) => (f.audioTrackId ?? f.audioTrack?.id) === trackId)
    : [];
  const candidates = matching.length ? matching : multilingual ? [] : audio;
  return candidates.reduce<T | undefined>(
    (min, f) =>
      !min || (f.bitrate ?? Infinity) < (min.bitrate ?? Infinity) ? f : min,
    undefined,
  );
}
