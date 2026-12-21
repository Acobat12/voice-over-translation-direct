import type { SubtitleDescriptor } from "../../subtitles/types";

export type CacheTranslationSuccess = {
  videoId: string;
  from: string;
  to: string;
  url: string;
  useLivelyVoice: boolean;
};

export type CacheSubtitle = SubtitleDescriptor;

export type CacheVideoById = {
  translation?: CacheTranslationSuccess;
  subtitles?: CacheSubtitle[];

  /** Internal: expiration timestamps (ms since epoch). */
  translationExpiresAt?: number;
  subtitlesExpiresAt?: number;
};
