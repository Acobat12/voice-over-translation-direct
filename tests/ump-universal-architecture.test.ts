import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { YandexVOTProtobuf } from "@vot.js/core";
import CloudMailRuHelper from "../node_modules/@vot.js/ext/dist/helpers/CloudMailRuHelper.js";
import ModDBHelper from "../node_modules/@vot.js/ext/dist/helpers/moddb.js";
import {
  clearHelperUmpCaches,
  registerUmpMedia,
  UmpHelper,
} from "../node_modules/@vot.js/ext/dist/helpers/ump.js";
import { resolveProxyRouting } from "../src/config/proxyRouting";
import {
  buildUmpEndpoints,
  deriveUmpOriginFromStorage,
  isCanonicalUmpMediaUrl,
  normalizeUmpOrigin,
  syncRuntimeUmpConfig,
  UMP_RUNTIME_GLOBAL_KEY,
} from "../src/config/umpConfig";
import {
  clearUmpCapabilitiesCache,
  discoverUmpServerCapabilities,
  registerMediaWithUmp,
} from "../src/ump/umpClient";
import VOTProtobufEnvelopeClient, {
  encodeVotEnvelope,
} from "../src/videoHandler/modules/protobufEnvelopeProvider";

function decodeSimpleEnvelope(bytes: Uint8Array) {
  const headers: Record<string, string> = {};
  let body: Uint8Array | null = null;
  let path = "";
  let sourceUrl = "";
  let offset = 0;

  const readVarint = () => {
    let result = 0;
    let shift = 0;
    while (offset < bytes.length) {
      const byte = bytes[offset++];
      result += (byte & 0x7f) * 2 ** shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7;
    }
    throw new Error("Truncated varint");
  };

  while (offset < bytes.length) {
    const tag = bytes[offset++];
    const len = readVarint();
    const slice = bytes.subarray(offset, offset + len);
    offset += len;

    if (tag === 10) {
      // header entry
      let inner = 0;
      let k = "";
      let v = "";
      while (inner < slice.length) {
        const hTag = slice[inner++];
        const hLen = slice[inner++];
        const val = new TextDecoder().decode(
          slice.subarray(inner, inner + hLen),
        );
        inner += hLen;
        if (hTag === 10) k = val;
        if (hTag === 18) v = val;
      }
      headers[k] = v;
    } else if (tag === 18) {
      body = slice;
    } else if (tag === 26) {
      path = new TextDecoder().decode(slice);
    } else if (tag === 34) {
      sourceUrl = new TextDecoder().decode(slice);
    }
  }

  return { headers, body, path, sourceUrl };
}

describe("Unified UMP configuration & universal VOTProtobufEnvelopeClient", () => {
  beforeEach(() => {
    (globalThis as Record<string, unknown>)[UMP_RUNTIME_GLOBAL_KEY] = null;
    clearUmpCapabilitiesCache();
    clearHelperUmpCaches();
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>)[UMP_RUNTIME_GLOBAL_KEY] = null;
    clearUmpCapabilitiesCache();
    clearHelperUmpCaches();
  });

  test("has zero hardcoded domains and derives endpoints from a single UMP address", () => {
    expect(deriveUmpOriginFromStorage({})).toBeUndefined();
    expect(normalizeUmpOrigin("https://ump.my-node.example/vot/")).toBe(
      "https://ump.my-node.example",
    );
    expect(
      normalizeUmpOrigin("https://user:pass@ump.my-node.example"),
    ).toBeUndefined();
    expect(
      normalizeUmpOrigin("https://ump.my-node.example\\@127.0.0.1"),
    ).toBeUndefined();
    expect(
      normalizeUmpOrigin("http://remote-insecure.example"),
    ).toBeUndefined();
    expect(normalizeUmpOrigin("http://127.0.0.1:3000")).toBe(
      "http://127.0.0.1:3000",
    );

    const endpoints = buildUmpEndpoints("ump.my-node.example/vot");
    expect(endpoints).not.toBeNull();
    expect(endpoints?.origin).toBe("https://ump.my-node.example");
    expect(endpoints?.votHost).toBe("ump.my-node.example/vot");
    expect(endpoints?.capabilitiesUrl).toBe(
      "https://ump.my-node.example/api/capabilities",
    );
    expect(endpoints?.registerUrl).toBe(
      "https://ump.my-node.example/api/media/register",
    );

    const routing = resolveProxyRouting(
      2,
      "ump-protobuf",
      undefined,
      "https://ump.my-node.example",
    );
    expect(routing.client).toBe("envelope");
    expect(routing.host).toBe("ump.my-node.example/vot");
    expect(routing.umpOrigin).toBe("https://ump.my-node.example");
  });

  test("VOTProtobufEnvelopeClient.isCustomLink is site-agnostic and rejects spoofed origins", () => {
    const client = new VOTProtobufEnvelopeClient({
      host: "ump.my-node.example/vot",
    });

    // Any existing or brand-new site under the configured UMP origin is accepted as canonical media
    expect(
      client.isCustomLink(
        "https://ump.my-node.example/media/bilibili/BV18b411q7Fb/p1/audio.m4a",
      ),
    ).toBe(false);
    expect(
      client.isCustomLink(
        "https://ump.my-node.example/media/cloudmailru/abc_123/audio.m4a",
      ),
    ).toBe(false);
    expect(
      client.isCustomLink(
        "https://ump.my-node.example/media/new-academy-site/u/lesson-7/audio.m4a",
      ),
    ).toBe(false);

    // Spoofed origin, query parameters, or path traversal are NOT trusted UMP media links
    expect(
      client.isCustomLink(
        "https://spoofed.evil.example/media/bilibili/BV18b411q7Fb/p1/audio.m4a",
      ),
    ).toBe(true);
    expect(
      client.isCustomLink(
        "https://ump.my-node.example/media/newsite/audio.m4a?redirect=evil",
      ),
    ).toBe(true);
    expect(
      isCanonicalUmpMediaUrl(
        "https://ump.my-node.example/media/../secret/audio.m4a",
        "https://ump.my-node.example",
      ),
    ).toBe(false);
  });

  test("VOTProtobufEnvelopeClient preserves Yandex vtrans-signature, inner path without /vot, and retries transient 503", async () => {
    let calls = 0;
    let capturedUrl = "";
    let capturedContentType = "";
    let capturedEnvelopeBytes: Uint8Array | null = null;

    const fakeSessionResponse = new Uint8Array([
      0x0a, 0x04, 1, 2, 3, 4, 0x10, 0x3c,
    ]);
    const client = new VOTProtobufEnvelopeClient({
      host: "ump.my-node.example/vot",
      maxRetries: 2,
      retryDelayMs: 10,
      fetchFn: (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls++;
        capturedUrl = String(input);
        const hdrs = init?.headers as Record<string, string>;
        capturedContentType = hdrs?.["Content-Type"] || "";
        const blob = init?.body as Blob;
        capturedEnvelopeBytes = new Uint8Array(await blob.arrayBuffer());
        if (calls === 1) {
          return new Response("Temporary upstream overload", { status: 503 });
        }
        return new Response(fakeSessionResponse, { status: 200 });
      }) as typeof fetch,
    });

    const mediaUrl =
      "https://ump.my-node.example/media/new-site/u/video-99/audio.m4a";
    const yandexBody = YandexVOTProtobuf.encodeTranslationRequest(
      mediaUrl,
      120,
      "en",
      "ru",
      null,
    );

    const res = await client.request(
      "/video-translation/translate",
      yandexBody,
      {
        "Vtrans-Signature": "sig-1234567890abcdef",
        "Sec-Vtrans-Token": "tok-abcdef",
        "X-Disallowed-Header": "must-be-dropped",
      },
    );

    expect(res.success).toBe(true);
    expect(calls).toBe(2);
    expect(capturedUrl).toBe(
      "https://ump.my-node.example/vot/video-translation/translate",
    );
    expect(capturedContentType).toBe("application/x-vot-envelope+protobuf");
    expect(capturedEnvelopeBytes).not.toBeNull();

    const decoded = decodeSimpleEnvelope(
      capturedEnvelopeBytes ?? new Uint8Array(),
    );
    // Path inside envelope MUST NOT contain /vot
    expect(decoded.path).toBe("/video-translation/translate");
    expect(decoded.headers["vtrans-signature"]).toBe("sig-1234567890abcdef");
    expect(decoded.headers["sec-vtrans-token"]).toBe("tok-abcdef");
    expect(decoded.headers["x-disallowed-header"]).toBeUndefined();
    // Exact signed Protobuf payload bytes are untouched
    expect(Array.from(decoded.body ?? [])).toEqual(Array.from(yandexBody));

    const withSource = encodeVotEnvelope(
      { "vtrans-signature": "abc" },
      yandexBody,
      "/video-translation/translate",
      "https://new-site.example/watch/99",
    );
    expect(decodeSimpleEnvelope(withSource).sourceUrl).toBe(
      "https://new-site.example/watch/99",
    );
  });

  test("Capability discovery, universal media registration, and declarative new site UmpHelper work without core changes", async () => {
    syncRuntimeUmpConfig({ umpBaseUrl: "https://ump.my-node.example" });

    let capabilitiesCalls = 0;
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://ump.my-node.example/api/capabilities") {
        capabilitiesCalls++;
        return new Response(
          JSON.stringify({
            ok: true,
            protocolVersion: "2.0",
            origin: "https://ump.my-node.example",
            publicBaseUrl: "https://ump.my-node.example",
            endpoints: {
              health: "/health",
              capabilities: "/api/capabilities",
              resolve: "/api/resolve",
              register: "/api/media/register",
              mediaPrefix: "/media/",
              votPrefix: "/vot",
            },
            features: {
              formats: ["mp4", "m4a", "hls", "dash"],
              range: true,
              votEnvelope: true,
              universalRegistration: true,
            },
            adapters: [
              {
                id: "skillcast",
                domains: ["skillcast.example"],
                mediaHosts: ["cdn.skillcast.example"],
                formats: ["hls", "dash", "m4a"],
                range: true,
                stableMedia: false,
                mediaTranslation: true,
                registration: {
                  universal: true,
                  requiresRegistration: true,
                  modes: ["universal"],
                  legacyEndpoints: [],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (url === "https://ump.my-node.example/api/media/register") {
        const body = JSON.parse(String(init?.body || "{}"));
        return new Response(
          JSON.stringify({
            site: body.site,
            videoId: body.videoId,
            format: body.format || "m4a",
            range: true,
            mediaUrl: `https://ump.my-node.example/media/${body.site}/u/${body.videoId}/audio.m4a`,
          }),
          { status: 200 },
        );
      }

      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const [capsA, capsB] = await Promise.all([
      discoverUmpServerCapabilities({ fetchFn: mockFetch }),
      discoverUmpServerCapabilities({ fetchFn: mockFetch }),
    ]);
    expect(capabilitiesCalls).toBe(1);
    expect(capsA.protocolVersion).toBe("2.0");
    expect(capsB.adapters[0]?.id).toBe("skillcast");

    const reg = await registerMediaWithUmp(
      {
        site: "skillcast",
        videoId: "ep-12",
        pageUrl: "https://skillcast.example/ep-12",
        manifestUrl: "https://cdn.skillcast.example/ep-12/manifest.mpd",
        format: "dash",
      },
      { fetchFn: mockFetch },
    );
    expect(reg.mediaUrl).toBe(
      "https://ump.my-node.example/media/skillcast/u/ep-12/audio.m4a",
    );

    // Brand-new site Helper written using UmpHelper contract alone
    class SkillcastHelper extends UmpHelper {
      override siteId = "skillcast";
      override async getVideoId() {
        return "ep-99";
      }
      override async resolveUmpSource(videoId: string) {
        return {
          videoId,
          pageUrl: `https://skillcast.example/${videoId}`,
          manifestUrl: `https://cdn.skillcast.example/${videoId}/master.m3u8`,
          format: "hls",
          title: "Episode 99",
          duration: 345,
        };
      }
    }

    const helper = new SkillcastHelper({
      origin: "https://skillcast.example",
      referer: "https://skillcast.example/",
      umpTransportFetch: mockFetch,
    });
    const adapterCap = await helper.getAdapterCapability();
    expect(adapterCap?.id).toBe("skillcast");

    const videoData = await helper.getVideoData("ep-99");
    expect(videoData).toEqual({
      url: "https://ump.my-node.example/media/skillcast/u/ep-99/audio.m4a",
      videoId: "ep-99",
      host: "skillcast",
      duration: 345,
      isStream: false,
      title: "Episode 99",
    });
  });

  test.each([
    400, 404, 422, 200,
  ])("tries the declared site endpoint once after incompatible universal HTTP %i", async (status) => {
    const origin = "https://ump.my-node.example";
    const pageUrl = "https://www.tiktok.com/shortdrama/episode/1234567890/3";
    const expectedPathname = "/media/tiktok/shortdrama/1234567890/3/video.mp4";
    const legacyEndpoint = "/api/tiktok/shortdrama/register";
    const mediaUrl = `${origin}${expectedPathname}`;
    const calls: Array<{ path: string; body: Record<string, unknown> }> = [];

    const helper = new UmpHelper({
      umpBaseUrl: origin,
      fetchFn: async (input, init) => {
        const path = new URL(String(input)).pathname;
        calls.push({ path, body: JSON.parse(String(init?.body)) });
        if (path === legacyEndpoint) return Response.json({ mediaUrl });
        if (status === 200) {
          return Response.json({
            mediaUrl: `${origin}/media/tiktok/u/1234567890/video.mp4`,
          });
        }
        return new Response(null, { status });
      },
    });
    helper.siteId = "tiktok";
    const request = {
      videoId: "1234567890/3",
      pageUrl,
      extraFields: { shortDrama: true },
      legacyEndpoint,
      legacyPayload: { pageUrl },
      expectedPathname,
      cacheKey: pageUrl,
    };

    expect(await helper.registerUmp(request)).toBe(mediaUrl);
    expect(await helper.registerUmp(request)).toBe(mediaUrl);
    expect(calls).toEqual([
      {
        path: "/api/media/register",
        body: {
          site: "tiktok",
          videoId: request.videoId,
          pageUrl,
          shortDrama: true,
        },
      },
      { path: legacyEndpoint, body: { pageUrl } },
    ]);
  });

  test.each([
    200, 403, 429, 503,
  ])("keeps a valid result or HTTP %i on the universal route", async (status) => {
    const origin = "https://ump.my-node.example";
    const expectedPathname = "/media/douyin/1234567890123456/audio.mp4";
    const mediaUrl = `${origin}${expectedPathname}`;
    const paths: string[] = [];
    const transportFetch = (async (input: RequestInfo | URL) => {
      paths.push(new URL(String(input)).pathname);
      return Response.json({ mediaUrl }, { status });
    }) as typeof fetch;

    const result = await registerUmpMedia(
      {
        site: "douyin",
        legacyEndpoint: "/api/douyin/register",
        expectedPathname,
      },
      { umpBaseUrl: origin, retries: 0, transportFetch },
    );

    expect(result?.mediaUrl).toBe(status === 200 ? mediaUrl : undefined);
    expect(paths).toEqual(["/api/media/register"]);
  });

  test("falls back when the response ID disagrees with a declarative source", async () => {
    const origin = "https://ump.my-node.example";
    const site = "deeplearningai";
    const videoId = "12345678-abc";
    const expectedPathname = `/media/${site}/${videoId}/audio.m4a`;
    const path = `/api/${site}/register`;
    const mediaUrl = `${origin}${expectedPathname}`;
    const paths: string[] = [];

    class LessonHelper extends UmpHelper {
      override siteId = site;

      override async resolveUmpSource(id: string) {
        return {
          videoId: id,
          legacyEndpoint: path,
          expectedPathname,
          validateResponse: (data: Record<string, unknown>) =>
            data.videoId === id,
        };
      }
    }
    const helper = new LessonHelper({
      umpBaseUrl: origin,
      fetchFn: async () => {
        throw new Error("UMP transport override was ignored");
      },
      umpTransportFetch: (async (input: RequestInfo | URL) => {
        const requestPath = new URL(String(input)).pathname;
        paths.push(requestPath);
        return Response.json({
          mediaUrl,
          videoId: requestPath === path ? videoId : "old-id",
        });
      }) as typeof fetch,
    });

    expect((await helper.getVideoData(videoId))?.url).toBe(mediaUrl);
    expect(paths).toEqual(["/api/media/register", path]);
  });

  test("ModDB selects an MP4 source that its UMP adapter accepts", () => {
    const previousLocation = globalThis.location;
    globalThis.location = new URL(
      "https://www.moddb.com/media/iframe/918273",
    ) as unknown as Location;
    const acceptedUrl =
      "https://cdn.dbolical.com/cache/videos/valid.mp4?token=fixture";
    const helper = new ModDBHelper();
    helper.getVideoElement = () =>
      ({
        currentSrc: "https://cdn.dbolical.com/cache/videos/first.webm",
        src: "https://cdn.dbolical.com/other/second.mp4",
        querySelectorAll: () => [{ src: acceptedUrl }],
      }) as unknown as HTMLVideoElement;

    try {
      expect(helper.getVideoSrc()).toBe(acceptedUrl);
    } finally {
      globalThis.location = previousLocation;
    }
  });

  test("CloudMailRuHelper uses configured UMP origin and forwards both publicUrl and manifestUrl for timeout resilience", async () => {
    const prevLocation = (globalThis as Record<string, unknown>).location;
    (globalThis as Record<string, unknown>).location = new URL(
      "https://cloud.mail.ru/public/ZXCV12/QWER5678",
    );
    let sentPayload: Record<string, unknown> | null = null;
    let requestedUrl = "";

    const weblink = "ZXCV12/QWER5678";
    const rawB64 = btoa(weblink);
    const id = rawB64
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const manifestUrl = `https://cloclo17.cloud.mail.ru/videowl/view/tok1/g/user@mail.ru/0p/${rawB64}.m3u8?double_encode=1`;

    try {
      const helper = new CloudMailRuHelper({
        origin: "https://cloud.mail.ru",
        referer: "https://cloud.mail.ru/",
        umpBaseUrl: "https://ump.custom-cloud.example",
        manifestUrl,
        umpTransportFetch: (async (
          input: RequestInfo | URL,
          init?: RequestInit,
        ) => {
          requestedUrl = String(input);
          sentPayload = JSON.parse(String(init?.body || "{}"));
          return new Response(
            JSON.stringify({
              site: "cloudmailru",
              videoId: id,
              mediaUrl: `https://ump.custom-cloud.example/media/cloudmailru/${id}/audio.m4a`,
              prefetchReady: false,
            }),
            { status: 200 },
          );
        }) as typeof fetch,
      });

      const registeredUrl = await (
        helper as unknown as {
          registerProxyVideo: (
            m: string,
            v: string,
            p: string,
          ) => Promise<string | undefined>;
        }
      ).registerProxyVideo(
        manifestUrl,
        id,
        `https://cloud.mail.ru/public/${weblink}`,
      );

      expect(requestedUrl).toBe(
        "https://ump.custom-cloud.example/api/media/register",
      );
      expect(sentPayload?.publicUrl).toBe(
        `https://cloud.mail.ru/public/${weblink}`,
      );
      expect(sentPayload?.manifestUrl).toBe(manifestUrl);
      expect(registeredUrl).toBe(
        `https://ump.custom-cloud.example/media/cloudmailru/${id}/audio.m4a`,
      );
    } finally {
      (globalThis as Record<string, unknown>).location = prevLocation;
    }
  });
});
