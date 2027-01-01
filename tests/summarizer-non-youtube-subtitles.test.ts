import { afterEach, describe, expect, test } from "bun:test";
import CloudMailRuHelper, {
  parseCloudMailRuManifest,
  resolveCloudMailRuPublicManifest,
} from "../node_modules/@vot.js/ext/dist/helpers/CloudMailRuHelper.js";
import { clearHelperUmpCaches } from "../node_modules/@vot.js/ext/dist/helpers/ump.js";
import { defaultUmpBaseUrl } from "../src/config/config";
import { SummaryCache } from "../src/summarizer/cache";
import { VideoSummarizer } from "../src/summarizer/client";
import { mapReduceVideo } from "../src/summarizer/geminiMapReduce";
import {
  buildTranscriptFromLoadedCues,
  extractHtmlVideoTextTracksTranscript,
  getAnyAvailableVideoTranscript,
  parseTimedSubtitlePayload,
} from "../src/summarizer/transcript";
import {
  proxifyYandexSubtitlesUrl,
  unproxifyYandexSubtitlesUrl,
} from "../src/videoHandler/modules/proxyShared";
import {
  collectLiveDomTrackDescriptors,
  discoverSubtitlesForSummary,
} from "../src/videoHandler/modules/subtitles";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("Non-YouTube & cloud.mail.ru Summarizer 3-Tier Subtitle Retrieval", () => {
  test("parseTimedSubtitlePayload and buildTranscriptFromLoadedCues support token-only Yandex VOT JSON cues", () => {
    const rawPayload = JSON.stringify({
      subtitles: [
        {
          text: "",
          startMs: 1200,
          durationMs: 2500,
          tokens: [
            { text: "Представьте, " },
            { text: "какой ущерб это может нанести, " },
            { text: "если они добьются своего." },
          ],
        },
      ],
    });

    const parsed = parseTimedSubtitlePayload(rawPayload);
    expect(parsed.text).toBe(
      "Представьте, какой ущерб это может нанести, если они добьются своего.",
    );
    expect(parsed.cues).toEqual([
      {
        startSec: 1.2,
        text: "Представьте, какой ущерб это может нанести, если они добьются своего.",
      },
    ]);

    const fromLoaded = buildTranscriptFromLoadedCues(
      [
        {
          text: "",
          startMs: 1200,
          tokens: [
            { text: "Представьте, какой ущерб это может нанести, " },
            { text: "если они добьются своего." },
          ],
        },
      ],
      "ru",
    );
    expect(fromLoaded?.language).toBe("ru");
    expect(fromLoaded?.text).toContain("Представьте, какой ущерб");
    expect(fromLoaded?.cues?.[0]?.startSec).toBe(1.2);
  });

  test("proxifyYandexSubtitlesUrl and unproxifyYandexSubtitlesUrl round-trip both worker and UMP /vot routes", () => {
    const s3Url =
      "https://brosubs.s3-private.mds.yandex.net/vtrans/abc123/subs_ru.json?X-Amz-Signature=deadbeef";
    const umpProxied = proxifyYandexSubtitlesUrl(s3Url, {
      translateProxyEnabled: 2,
      umpBaseUrl: "https://ump.example.com",
      proxyServerPreset: "ump-protobuf",
    });

    expect(umpProxied).toBe(
      "https://ump.example.com/vot/video-subtitles/subtitles-proxy/abc123/subs_ru.json?X-Amz-Signature=deadbeef",
    );
    expect(unproxifyYandexSubtitlesUrl(umpProxied)).toBe(s3Url);

    const mediaProxied = proxifyYandexSubtitlesUrl(s3Url, {
      translateProxyEnabled: 2,
      umpBaseUrl: "https://ump.example.com",
      proxyServerPreset: "ump-media",
    });
    expect(mediaProxied).toBe(s3Url);
    expect(unproxifyYandexSubtitlesUrl(mediaProxied)).toBe(s3Url);
  });

  test("Tier 3 (getAnyAvailableVideoTranscript) falls back from broken proxy URL to direct S3 URL or active translated cues", async () => {
    const s3Url =
      "https://brosubs.s3-private.mds.yandex.net/vtrans/cloudmail/subs_de.json";
    const brokenProxiedUrl =
      "https://ump.example.com/vot/video-subtitles/subtitles-proxy/cloudmail/subs_de.json";

    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      requestedUrls.push(url);
      if (url === brokenProxiedUrl) {
        return new Response(null, { status: 204 });
      }
      if (url === s3Url) {
        return new Response(
          JSON.stringify({
            subtitles: [
              {
                text: "Stellen Sie sich vor, welchen Schaden das anrichten kann, wenn sie Erfolg haben.",
                startMs: 3000,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const fromDirectFallback = await getAnyAvailableVideoTranscript({
      votSubtitles: [
        {
          source: "yandex",
          format: "json",
          language: "de",
          translatedFromLanguage: "en",
          url: brokenProxiedUrl,
        },
      ],
      preferredLanguage: "de",
    });

    expect(requestedUrls).toEqual([brokenProxiedUrl, s3Url]);
    expect(fromDirectFallback?.language).toBe("de");
    expect(fromDirectFallback?.text).toContain(
      "Stellen Sie sich vor, welchen Schaden",
    );

    // Also verify already-loaded translated cues in non-Russian languages are accepted immediately
    const fromLoadedTranslated = await getAnyAvailableVideoTranscript({
      loadedSubtitleCues: [
        {
          text: "Уявіть, якої шкоди це може завдати, якщо вони досягнуть свого.",
          startMs: 4500,
        },
      ],
      loadedSubtitleLanguage: "uk",
    });
    expect(fromLoadedTranslated?.language).toBe("uk");
    expect(fromLoadedTranslated?.text).toContain("Уявіть, якої шкоди");
  });

  test("Tier 3 extracts live HTML5 <video>.textTracks cues when no VOT or external tracks exist", () => {
    const fakeVideo = {
      textTracks: {
        length: 2,
        0: {
          kind: "metadata",
          language: "en",
          mode: "hidden",
          cues: {
            length: 1,
            0: { startTime: 0, text: '{"chapter":1}' },
          },
        },
        1: {
          kind: "subtitles",
          language: "en-US",
          mode: "showing",
          cues: {
            length: 2,
            0: {
              startTime: 1.5,
              text: "<b>Imagine</b> how much damage this could cause",
            },
            1: {
              startTime: 4.0,
              text: "if they actually get their way.",
            },
          },
        },
      },
    } as unknown as HTMLVideoElement;

    const extracted = extractHtmlVideoTextTracksTranscript(fakeVideo, "en");
    expect(extracted).not.toBeNull();
    expect(extracted?.language).toBe("en-US");
    expect(extracted?.text).toBe(
      "Imagine how much damage this could cause if they actually get their way.",
    );
    expect(extracted?.cues).toEqual([
      { startSec: 1.5, text: "Imagine how much damage this could cause" },
      { startSec: 4, text: "if they actually get their way." },
    ]);
  });

  test("VideoSummarizer.readTranscript uses Tier 3 available subtitles when original and Russian tracks are unavailable", async () => {
    const summarizer = new VideoSummarizer(new SummaryCache());
    const fakeVideo = {
      textTracks: {
        length: 1,
        0: {
          kind: "captions",
          language: "fr",
          mode: "hidden",
          cues: {
            length: 1,
            0: {
              startTime: 2,
              text: "Imaginez les dégâts considérables que cela pourrait causer dans le monde numérique.",
            },
          },
        },
      },
    } as unknown as HTMLVideoElement;

    const transcript = await (
      summarizer as unknown as {
        readTranscript(
          target: Record<string, unknown>,
          signal: AbortSignal,
        ): Promise<{ text: string; language: string } | null>;
      }
    ).readTranscript(
      {
        videoKey: "cloudmailru:7opQ_4pGjBQbuk",
        videoUrl: "https://cloud.mail.ru/public/7opQ/4pGjBQbuk",
        targetLanguage: "ru",
        loadedSubtitleIsTranslated: true,
        loadedSubtitleLanguage: undefined,
        loadedSubtitleCues: undefined,
        videoElement: fakeVideo,
        fetchOnDemandSubtitles: async () => [],
        fetchOnDemandSubtitleContent: async () => undefined,
      },
      new AbortController().signal,
    );

    expect(transcript).not.toBeNull();
    expect(transcript?.language).toBe("fr");
    expect(transcript?.text).toContain("Imaginez les dégâts considérables");
  });

  test("a disabled Russian native track can be read before registering the Cloud Mail.ru video", async () => {
    const url = "https://cloud.mail.ru/subtitles/captions.vtt";
    const video = {
      textTracks: [],
      querySelectorAll: () => [{ kind: "subtitles", src: url, srclang: "ru" }],
    } as unknown as HTMLVideoElement;
    const subtitles = collectLiveDomTrackDescriptors({
      site: { host: "cloudmailru" },
      video,
    } as Parameters<typeof collectLiveDomTrackDescriptors>[0]);
    let remoteMetadataCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toBe(url);
      return new Response(
        "WEBVTT\n\n00:00:03.250 --> 00:00:05.000\nВывод дня.\n",
      );
    }) as typeof fetch;

    const summarizer = new VideoSummarizer(new SummaryCache());
    const transcript = await (
      summarizer as unknown as {
        readTranscript(
          target: Record<string, unknown>,
          signal: AbortSignal,
        ): ReturnType<typeof getAnyAvailableVideoTranscript>;
      }
    ).readTranscript(
      {
        videoKey: "cloudmailru:fixture",
        videoElement: video,
        votSubtitles: subtitles,
        fetchOnDemandSubtitles: async () => {
          remoteMetadataCalls++;
        },
      },
      new AbortController().signal,
    );
    expect(remoteMetadataCalls).toBe(0);
    expect(transcript?.language).toBe("ru");
    expect(transcript?.cues).toEqual([{ startSec: 3.25, text: "Вывод дня." }]);
  });

  test("discoverSubtitlesForSummary triggers warm-up and polls Yandex when initial getSubtitles is empty/waiting on cloud.mail.ru", async () => {
    let getSubtitlesCalls = 0;
    let translateWarmupCalls = 0;

    const fakeHandler = {
      site: { host: "cloudmailru" },
      data: {
        translateProxyEnabled: 2,
        umpBaseUrl: "https://ump.example.com",
        proxyServerPreset: "ump-protobuf",
      },
      video: null,
      videoData: {
        host: "cloudmailru",
        videoId: "7opQ_4pGjBQbuk",
        url: "https://ump.example.com/media/cloudmailru/u/abc/audio.m4a",
        duration: 180,
        detectedLanguage: "en",
        responseLanguage: "ru",
        subtitles: [],
      },
      subtitles: [],
      translateFromLang: "en",
      translateToLang: "ru",
      getPreferredSubtitlesLanguage: () => "ru",
      getSubtitlesCacheKey: (id: string, from: string, to: string) =>
        `${id}_${from}_${to}`,
      getRequestLangForTranslation: () => "en",
      cacheManager: {
        getSubtitles: () => undefined,
        setSubtitles: () => {},
      },
      translationHandler: {
        subtitleTranslationSource: undefined,
        prepareSubtitlesSource: async (vd: { url: string }) => vd.url,
      },
      votClient: {
        isCustomLink: () => false,
        getSubtitlesYAImpl: async () => {
          getSubtitlesCalls += 1;
          if (getSubtitlesCalls === 1) {
            return { waiting: false, subtitles: [] };
          }
          return {
            waiting: false,
            subtitles: [
              {
                language: "en",
                url: "https://brosubs.s3-private.mds.yandex.net/vtrans/7opQ/en.json?sig=1",
                translatedLanguage: "ru",
                translatedUrl:
                  "https://brosubs.s3-private.mds.yandex.net/vtrans/7opQ/ru.json?sig=2",
              },
            ],
          };
        },
        getSubtitles: async () => ({ waiting: false, subtitles: [] }),
        translateVideo: async () => {
          translateWarmupCalls += 1;
          return { translated: false, remainingTime: 5 };
        },
      },
    } as any;

    const discovered = await discoverSubtitlesForSummary(fakeHandler, {
      waitForPending: true,
      pollDelayMs: 10,
    });

    expect(translateWarmupCalls).toBe(1);
    expect(getSubtitlesCalls).toBe(2);
    expect(discovered.length).toBe(2);
    expect(discovered[0].url).toContain(
      "https://ump.example.com/vot/video-subtitles/subtitles-proxy/7opQ/",
    );
  });

  test("mapReduceVideo parses conversational Gemini/Alice responses with fenced JSON, string cue IDs, and duplicate cue chapters", async () => {
    const result = await mapReduceVideo(
      {
        language: "ru",
        isAsr: true,
        text: "Представьте, какой ущерб это может нанести. Если они добьются своего, цифровая приватность исчезнет.",
        cues: [
          {
            startSec: 5,
            text: "Представьте, какой ущерб это может нанести.",
          },
          {
            startSec: 18,
            text: "Если они добьются своего, цифровая приватность исчезнет.",
          },
        ],
      },
      {
        provider: "gemini",
        maxBriefChars: 600,
        videoDurationSec: 60,
        signal: new AbortController().signal,
        send: async (prompt) => {
          if (prompt.includes("[1] 00:05")) {
            return [
              "Вот структурированный разбор субтитров:",
              "```json",
              JSON.stringify({
                chapters: [
                  {
                    cue: "[1]",
                    title: "Масштаб угрозы",
                    theses: ["Описан потенциальный ущерб от вмешательства."],
                  },
                  {
                    cue: "1",
                    title: "Масштаб угрозы (дополнение)",
                    theses: ["Подчёркнуты системные риски."],
                  },
                  {
                    cue: "2",
                    title: "Угроза цифровой приватности",
                    theses: ["Приватность пользователей окажется под угрозой."],
                  },
                ],
              }),
              "```",
              "Надеюсь, это поможет!",
            ].join("\n");
          }
          return 'Ответ в формате JSON:\n{"brief":"В выступлении разбираются риски уничтожения цифровой приватности и возможный масштаб ущерба.","overview":["Описан потенциальный ущерб","Приватность пользователей под угрозой"]}';
        },
      },
    );

    expect(result.brief).toContain("риски уничтожения цифровой приватности");
    expect(result.chapters).toHaveLength(2);
    expect(result.chapters[0].timecode).toBe("00:05");
    expect(result.chapters[0].theses).toHaveLength(2);
    expect(result.chapters[1].timecode).toBe("00:18");
  });

  test("defaultUmpBaseUrl is configured and CloudMailRuHelper avoids publicUrl HTML scraping on legacy v1 UMP when manifestUrl is captured", async () => {
    expect(defaultUmpBaseUrl).toBe("https://media-proxy.mooo.com");
    clearHelperUmpCaches();

    const prevLocation = (globalThis as Record<string, unknown>).location;
    (globalThis as Record<string, unknown>).location = new URL(
      "https://cloud.mail.ru/public/7opQ/4pGjBQbuk",
    );

    const manifestB64 = btoa("video-file-id-999");
    const manifestId = manifestB64
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const publicId = btoa("7opQ/4pGjBQbuk")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const manifestUrl = `https://cloclo17.cloud.mail.ru/videowl/view/tok1/g/user@mail.ru/0p/${manifestB64}.m3u8`;
    let legacyBody: Record<string, unknown> | null = null;

    try {
      const helper = new CloudMailRuHelper({
        origin: "https://cloud.mail.ru",
        referer: "https://cloud.mail.ru/",
        umpBaseUrl: defaultUmpBaseUrl,
        manifestUrl,
        umpTransportFetch: (async (
          input: RequestInfo | URL,
          init?: RequestInit,
        ) => {
          const url = String(input);
          if (url.endsWith("/api/media/register")) {
            return new Response(JSON.stringify({ error: "Not found" }), {
              status: 404,
            });
          }
          if (url.endsWith("/api/cloudmailru/register")) {
            legacyBody = JSON.parse(String(init?.body || "{}"));
            return new Response(
              JSON.stringify({
                mediaUrl: `${defaultUmpBaseUrl}/media/cloudmailru/${manifestId}/audio.m4a`,
                prefetchReady: true,
              }),
              { status: 200 },
            );
          }
          return new Response("Not found", { status: 404 });
        }) as typeof fetch,
      });

      const vd = await helper.getVideoData(publicId);
      expect(vd?.url).toBe(
        `${defaultUmpBaseUrl}/media/cloudmailru/${manifestId}/audio.m4a`,
      );
      expect(vd?.videoId).toBe(publicId);
      expect(legacyBody?.publicUrl).toBeUndefined();
      expect(legacyBody?.manifestUrl).toBe(manifestUrl);
      expect(legacyBody?.videoId).toBe(manifestId);
    } finally {
      (globalThis as Record<string, unknown>).location = prevLocation;
    }
  });

  test("Cloud Mail.ru registers a captured videowl manifest under its CDN ID and uses the public link if that fails", async () => {
    clearHelperUmpCaches();
    const previousLocation = globalThis.location;
    const publicUrl = "https://cloud.mail.ru/public/Test/Example";
    const publicId = btoa("Test/Example").replace(/=+$/u, "");
    const manifestId = "active_123";
    const manifestUrl = `https://cloclo17.cloud.mail.ru/videowl/view/token/g/fixture/0p/${manifestId}.m3u8?double_encode=1`;
    const origin = "https://ump.fixture.test";
    const received = [];
    try {
      globalThis.location = new URL(publicUrl);
      const helper = new CloudMailRuHelper({
        umpBaseUrl: origin,
        manifestUrl,
        fetchFn: async (_url, init) => {
          const body = JSON.parse(String(init?.body));
          received.push(body);
          if (body.manifestUrl) return new Response("", { status: 422 });
          return Response.json({
            mediaUrl: `${origin}/media/cloudmailru/${body.videoId}/audio.m4a`,
          });
        },
      } as ConstructorParameters<typeof CloudMailRuHelper>[0] & {
        manifestUrl: string;
      });
      expect(parseCloudMailRuManifest(manifestUrl)).toEqual({
        url: manifestUrl,
        id: manifestId,
      });
      expect(
        parseCloudMailRuManifest(manifestUrl.replace("cloclo17", "other")),
      ).toBeUndefined();
      expect(
        parseCloudMailRuManifest(
          manifestUrl.replace("double_encode=1", "unknown=1"),
        ),
      ).toBeUndefined();
      expect((await helper.getVideoData(publicId))?.videoId).toBe(publicId);
      expect(received[0]).toMatchObject({
        site: "cloudmailru",
        videoId: manifestId,
        manifestUrl,
      });
      expect(received[0].publicUrl).toBeUndefined();
      expect(received[1]).toMatchObject({ videoId: manifestId, manifestUrl });
      expect(received[2]).toMatchObject({ videoId: publicId, publicUrl });
    } finally {
      globalThis.location = previousLocation;
    }
  });

  test("a generic UMP registration URL falls back to the Cloud Mail.ru adapter", async () => {
    clearHelperUmpCaches();
    const previousLocation = globalThis.location;
    const share = "https://cloud.mail.ru/public/Demo/Fixture";
    const origin = "https://ump.fixture.test";
    const html =
      '<script>const data = {"videowl_view":{"count":"1","url":"https://cloclo61.cloud.mail.ru/videowl/view/token/g/01"}};</script>';
    const manifest = resolveCloudMailRuPublicManifest(html, share);
    const id = parseCloudMailRuManifest(manifest)?.id;
    const calls: string[] = [];
    expect(manifest).toBe(
      `https://cloclo61.cloud.mail.ru/videowl/view/token/g/01/0p/${btoa("Demo/Fixture")}.m3u8?double_encode=1`,
    );
    try {
      globalThis.location = new URL(share);
      const helper = new CloudMailRuHelper({
        umpBaseUrl: origin,
        fetchFn: async (target, options) => {
          const url = new URL(String(target));
          calls.push(url.pathname);
          if (url.href === share) return new Response(html);
          const payload = JSON.parse(String(options?.body));
          expect(payload.manifestUrl).toBe(manifest);
          expect(payload.videoId).toBe(id);
          return Response.json({
            mediaUrl:
              url.pathname === "/api/media/register"
                ? `${origin}/media/cloudmailru/u/${id}/audio.m4a`
                : `${origin}/media/cloudmailru/${id}/video.mp4`,
          });
        },
      });
      expect((await helper.getVideoData(id))?.url).toBe(
        `${origin}/media/cloudmailru/${id}/video.mp4`,
      );
      expect(calls).toEqual([
        "/public/Demo/Fixture",
        "/api/media/register",
        "/api/cloudmailru/register",
      ]);
    } finally {
      globalThis.location = previousLocation;
    }
  });
});
