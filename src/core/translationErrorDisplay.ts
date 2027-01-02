import type { Phrase, Phrases } from "../types/localization";

type ShortError = keyof Phrases["translationErrors"];

const localizedErrors: ReadonlyArray<readonly [Phrase, ShortError]> = [
  ["requestTranslationFailed", "failed"],
  ["audioNotReceived", "audioMissing"],
  ["audioFormatNotSupported", "audioFormat"],
  ["VOTFailedDownloadAudio", "audioDownload"],
  ["VOTStartVideoForTranslation", "startVideo"],
  ["VOTAudioNotDetected", "noAudio"],
  ["VOTAudioNotYetAvailable", "audioPending"],
  ["VOTDisableFromYourLang", "languageDisabled"],
  ["VOTVideoIsTooLong", "videoTooLong"],
  ["VOTNoVideoIDFound", "videoMissing"],
  ["VOTStreamNotAvailable", "streamUnavailable"],
  ["VOTYouTubeSignInSuggested", "signIn"],
];

const errorPatterns: ReadonlyArray<readonly [RegExp, ShortError]> = [
  [
    /нет речи|речь не обнаружена|не удалось распознать речь|\bno (?:detectable )?speech\b|\bspeech (?:was )?not detected\b/iu,
    "noSpeech",
  ],
  [
    /\bunsupported (?:(?:youtube source|source|requested audio|audio) )?language\b|\blanguage (?:is )?not supported\b|язык не поддерживается/iu,
    "languageUnsupported",
  ],
  [/\bno audio\b|аудио не обнаружено|нет аудио/iu, "noAudio"],
  [
    /\b(?:unsupported audio format|audio format is not supported)\b/iu,
    "audioFormat",
  ],
  [/\baudio link\b|\bempty translation mp3\b/iu, "audioMissing"],
  [
    /\btranslated audio did not start\b|\b(?:mp3|audio) playback\b|\bmedia_err_decode\b/iu,
    "playback",
  ],
  [
    /\b(?:video unavailable|video is private|private video|video not found)\b|видео недоступно|видео удалено/iu,
    "videoUnavailable",
  ],
  [
    /\b(?:(?:http(?: error)?\s+|status[:=]?\s*)429|too many requests|rate limit(?:ed)?)\b|слишком много запросов/iu,
    "rateLimited",
  ],
  [
    /\b(?:time[ -]?out|timed out|etimedout)\b|время ожидания истекло/iu,
    "timeout",
  ],
  [
    /\b(?:audio downloader|failed to download audio|failed to fetch media)\b|сбой загрузки аудио/iu,
    "audioDownload",
  ],
  [
    /\b(?:network\s?error|failed to fetch|load failed|econnreset)\b|ошибка сети|ошибка подключения/iu,
    "network",
  ],
  [
    /\b(?:http(?: error)?\s+5\d{2}|internal server error|service unavailable|bad gateway)\b|сервис недоступен/iu,
    "serverUnavailable",
  ],
];

export function getShortTranslationError(
  details: string,
  getLabel: (key: Phrase) => string,
): string {
  const text = details.trim();
  const localized = localizedErrors.find(([key]) => text === getLabel(key));
  const matched =
    localized ?? errorPatterns.find(([pattern]) => pattern.test(text));
  return getLabel(`translationErrors.${matched?.[1] ?? "failed"}`);
}
