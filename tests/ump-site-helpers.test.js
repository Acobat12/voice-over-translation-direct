import { afterEach, expect, test } from "bun:test";
import AnthropicSkilljarHelper from "../node_modules/@vot.js/ext/dist/helpers/AnthropicSkilljarHelper.js";
import BilibiliHelper from "../node_modules/@vot.js/ext/dist/helpers/bilibili.js";
import DeepLearningAIAlias from "../node_modules/@vot.js/ext/dist/helpers/DeepLearningAIHelper.js";
import DeepLearningAIHelper from "../node_modules/@vot.js/ext/dist/helpers/deeplearningai.js";
import DouyinHelper from "../node_modules/@vot.js/ext/dist/helpers/douyin.js";
import NHKHelper from "../node_modules/@vot.js/ext/dist/helpers/NHKHelper.js";
import NHKJapanHelper from "../node_modules/@vot.js/ext/dist/helpers/NHKJapanHelper.js";
import TikTokHelper from "../node_modules/@vot.js/ext/dist/helpers/tiktok.js";
import { clearHelperUmpCaches } from "../node_modules/@vot.js/ext/dist/helpers/ump.js";
import { getService } from "../node_modules/@vot.js/ext/dist/utils/videoData.js";

const origin = "https://ump.example";
const savedGlobals = new Map();

function setGlobal(key, value) {
  if (!savedGlobals.has(key)) {
    savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  Object.defineProperty(globalThis, key, {
    value,
    configurable: true,
    writable: true,
  });
}

function fixture(Helper, pageUrl, mediaPath, resources = []) {
  setGlobal("location", new URL(pageUrl));
  setGlobal("window", {});
  setGlobal("document", {
    title: "Test video",
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  setGlobal("performance", {
    now: () => 10_000,
    getEntriesByType: () => resources,
  });
  const calls = [];
  const helper = new Helper({
    umpBaseUrl: origin,
    fetchFn: async (target, init) => {
      calls.push({
        path: new URL(target).pathname,
        body: JSON.parse(init.body),
      });
      return Response.json({ mediaUrl: `${origin}${mediaPath}` });
    },
  });
  return { helper, calls };
}

afterEach(() => {
  for (const [key, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  savedGlobals.clear();
  clearHelperUmpCaches();
});

test("site routing retains supported domains, regional hosts and player variants", () => {
  const cases = [
    ["https://m.youtube.com/watch?v=fixture", "youtube", "mobile"],
    ["https://www.youtube.com/tv/watch", "youtube", undefined, "#container"],
    ["https://www.youtube-nocookie.com/embed/fixture", "youtube", "embed"],
    ["https://www.youtube.com/shorts/fixture", "youtube"],
    ["https://www.tiktok.com/video/42", "tiktok"],
    ["https://www.douyin.com/video/42", "douyin"],
    ["https://player.vimeo.com/video/42", "vimeo", "embed"],
    ["https://m.facebook.com/profile/videos/42", "facebook"],
    ["https://www.facebook.com/reel/42", "facebook", "reels"],
    ["https://player.bilibili.com/", "bilibili"],
    ["https://m.bilibili.com/", "bilibili", "old"],
    ["https://old.reddit.com/", "reddit", "old"],
    ["https://new.reddit.com/", "reddit"],
    ["https://www.madmaxworld.tv/watch?id=fixture", "bannedvideo"],
    ["https://developer.apple.com/", "apple_developer"],
    ["https://dev.epicgames.com/", "epicgames"],
    ["https://learning.sap.com/", "sap"],
    ["https://www.linkedin.com/learning/fixture", "linkedin"],
    ["https://customer-demo.cloudflarestream.com/fixture", "cloudflarestream"],
    ["https://www.loom.com/share/fixture", "loom"],
    ["https://www.artstation.com/learning/", "artstation"],
    ["https://www.kickstarter.com/projects/fixture", "kickstarter"],
    ["https://de.ign.com/", "ign", "regional"],
    ["https://www.ign.com/", "ign"],
    ["https://cloud.mail.ru/public/fixture", "cloudmailru"],
    ["https://learn-staging.deeplearning.ai/courses/fixture", "deeplearningai"],
    [
      "https://www.deeplearning.ai/courses/fixture/lesson/demo",
      "deeplearningai",
    ],
    ["https://business.udemy.com/", "udemy"],
    ["https://www.coursera.org/learn/fixture", "coursera"],
  ];
  for (const [url, host, additionalData, selector] of cases) {
    setGlobal("window", { location: new URL(url) });
    const matches = getService();
    expect(
      matches.some(
        (site) =>
          site.host === host &&
          site.additionalData === additionalData &&
          (selector === undefined || site.selector === selector),
      ),
      url,
    ).toBe(true);
  }
  setGlobal("window", {
    location: new URL("https://unrelated.example/videos/42"),
  });
  expect(getService()).toEqual([]);
});

test("NHK World skips unsupported playback playlists and checks the manifest ID", async () => {
  const rendition =
    "https://media-tyo.hls.nhkworld.jp/hls/w/521001220261011001/extra.m3u8";
  const master =
    "https://masterpl.hls.nhkworld.jp/hls/w/521001220261011001/master_nocc.m3u8";
  const page = new URL("https://www3.nhk.or.jp/nhkworld/en/news/sample/");
  page.searchParams.set("src", rendition);
  const { helper, calls } = fixture(
    NHKHelper,
    page,
    "/media/nhk/521001220261011001/audio.m4a",
    [{ name: master }],
  );

  expect((await helper.getVideoData()).videoId).toBe("521001220261011001");
  expect(calls[0].body.manifestUrl).toBe(master);
  expect(
    await helper.registerProxyVideo(master, "521001220261011002"),
  ).toBeUndefined();
  expect(calls).toHaveLength(1);
});

test("NHK Japan prefers the master for the current episode", async () => {
  const id = "A1234567890_12345";
  const base = `https://media.vd.st.nhk/das/episode/${id}_V_01`;
  const master = `${base}/index.m3u8?hdnts=token`;
  const resources = [
    { name: master },
    { name: `${base}/hdntl=token/index.m3u8?hdnts=token` },
    { name: `${base}/index.m3u8?hdnts=` },
    {
      name: "https://media.vd.st.nhk/das/episode/A1234567890_12346_V_01/index.m3u8?hdnts=token",
    },
  ];
  const { helper, calls } = fixture(
    NHKJapanHelper,
    `https://www.web.nhk/watch/clip?das_id=${id}`,
    `/media/nhk-japan/${id}/audio.m4a`,
    resources,
  );

  expect((await helper.getVideoData()).videoId).toBe(id);
  expect(calls[0].body.manifestUrl).toBe(master);

  resources[0].name = `${base}/index.m3u8`;
  expect(helper.manifest()).toBe(resources[0].name);
});

test("TikTok registers the canonical Short Drama URL and omits invalid dimensions", async () => {
  const url = "https://www.tiktok.com/shortdrama/episode/1234567890123456789/2";
  const path = "/media/tiktok/shortdrama/1234567890123456789/2/video.mp4";
  const { helper, calls } = fixture(TikTokHelper, url, path);
  const dimensions = { duration: 50, videoWidth: 8500, videoHeight: 720 };

  expect(
    await helper.registerShortDrama(`${url}/?share=fixture#player`, dimensions),
  ).toBe(`${origin}${path}`);
  expect(await helper.registerShortDrama(url, dimensions)).toBe(
    `${origin}${path}`,
  );
  expect(
    await helper.registerProxyVideo(
      "1234567890123456789",
      "https://www.tiktok.com/@demo/video/2234567890123456789",
    ),
  ).toBeUndefined();
  expect(calls).toEqual([
    {
      path: "/api/media/register",
      body: {
        site: "tiktok",
        pageUrl: url,
        videoId: "1234567890123456789/2",
        shortDrama: true,
      },
    },
  ]);
});

test("Bilibili registers the active episode instead of a stale BVID", async () => {
  const path = "/media/bilibili/bangumi/ep123/audio.m4a";
  const { helper, calls } = fixture(
    BilibiliHelper,
    "https://www.bilibili.com/bangumi/play/ep123",
    path,
  );
  globalThis.window.__INITIAL_STATE__ = { bvid: "BV18b411q7Fb" };
  const video = {
    currentSrc: "blob:https://www.bilibili.com/fixture",
    src: "https://sample.bilivideo.com/a/video.m4s?token=first",
  };
  helper.getVideoElement = () => video;

  expect((await helper.getVideoData()).videoId).toBe("bangumi/play/ep123");
  expect(calls[0].body.sourceUrl).toBe(video.src);
  video.src = "https://sample.bilivideo.com/a/video.m4s?token=second";
  expect((await helper.getVideoData()).url).toBe(`${origin}${path}`);
  expect(calls[1].body.sourceUrl).toBe(video.src);
});

test("Bilibili can use the episode's own BVID when the player exposes only a blob", async () => {
  const { helper, calls } = fixture(
    BilibiliHelper,
    "https://www.bilibili.com/bangumi/play/ep123",
    "/media/bilibili/BV18b411q7Fb/p1/audio.m4a",
  );
  helper.getVideoElement = () => ({
    currentSrc: "blob:https://www.bilibili.com/fixture",
  });
  globalThis.window.__INITIAL_STATE__ = {
    epInfo: { id: 122, bvid: "BV18b411q7Fb" },
  };

  expect(await helper.getVideoData()).toBeUndefined();
  globalThis.window.__INITIAL_STATE__.epInfo.id = 123;
  expect((await helper.getVideoData()).videoId).toBe("bangumi/play/ep123");
  expect(calls[0].body.bvid).toBe("BV18b411q7Fb");
  expect(calls).toHaveLength(1);
});

test("Anthropic Skilljar selects a valid manifest even when JW Player omits its type", async () => {
  const url = "https://cdn.jwplayer.com/manifests/Test0001.m3u8";
  const signedManifest = `${url}?exp=1900000000&sig=1234567890abcdef`;
  const { helper, calls } = fixture(
    AnthropicSkilljarHelper,
    "https://anthropic-partners.skilljar.com/fixture",
    "/media/anthropicskilljar/Test0001/audio.m4a",
  );
  helper.currentItem = () => ({
    id: "Test0001",
    item: {
      sources: [
        { file: `${url}?exp=`, type: "hls" },
        { file: url },
        { file: signedManifest },
      ],
    },
  });

  expect((await helper.getVideoData()).videoId).toBe("Test0001");
  expect(calls[0].body.manifestUrl).toBe(signedManifest);
});

test("DeepLearning.AI can register a manifest loaded before the helper was created", async () => {
  expect(DeepLearningAIAlias).toBe(DeepLearningAIHelper);
  const manifestUrl =
    "https://video.deeplearning.ai/upv2/fixture/L1-intro-sample/12345678-abc-master.m3u8";
  const { helper, calls } = fixture(
    DeepLearningAIHelper,
    "https://learn.deeplearning.ai/courses/fixture/lesson/one/intro-sample",
    "/media/deeplearningai/12345678-abc/audio.m4a",
    [
      { name: manifestUrl, startTime: 100 },
      {
        name: "https://video.deeplearning.ai/upv2/fixture/L7-sample/87654321-def-master.m3u8",
        startTime: 9900,
      },
    ],
  );

  expect((await helper.getVideoData()).videoId).toBe("12345678-abc");
  expect(calls[0].body).toMatchObject({
    manifestUrl,
    format: "hls",
    videoId: "12345678-abc",
  });
  expect(
    await helper.registerMedia(manifestUrl, "fixture/87654321-def"),
  ).toBeUndefined();
  expect(calls).toHaveLength(1);
});

function lessonVideoScript(videoId, source) {
  const query = { state: { data: { json: { videoId, mp4360pUrl: source } } } };
  return `self.__next_f.push(${JSON.stringify([1, `12:${JSON.stringify(query)}\n`])})`;
}

test("DeepLearning.AI registers the MP4 on the new course host", async () => {
  const lesson =
    "https://www.deeplearning.ai/courses/chatgpt-prompt-eng/lesson/dfbds/introduction";
  const mp4 =
    "https://video.deeplearning.ai/OpenAI/prompt_eng_01/prompt_eng_01_master_360p.mp4?v=fixture";
  const path = "/media/deeplearningai/u/lesson-20/video.mp4";
  const { helper, calls } = fixture(DeepLearningAIHelper, lesson, path);
  globalThis.document.scripts = [{ textContent: lessonVideoScript(20, mp4) }];
  setGlobal("performance", { getEntriesByType: () => [{ name: lesson }] });

  expect((await helper.getVideoData())?.url).toBe(origin + path);
  expect(calls).toEqual([
    {
      path: "/api/media/register",
      body: {
        site: "deeplearningai",
        videoId: "lesson-20",
        pageUrl: lesson,
        mediaUrl: mp4,
        format: "mp4",
      },
    },
  ]);
});

test("DeepLearning.AI reads the current lesson after SPA navigation", async () => {
  const course = "https://www.deeplearning.ai/courses/fixture/lesson";
  const lesson = `${course}/current/review`;
  const staleLesson = `${course}/old/introduction`;
  const mp4 = "https://video.deeplearning.ai/fixture/review.mp4";
  const path = "/media/deeplearningai/u/lesson-22/video.mp4";
  const { helper, calls } = fixture(DeepLearningAIHelper, lesson, path);
  globalThis.document.scripts = [
    {
      textContent: lessonVideoScript(
        21,
        "https://video.deeplearning.ai/fixture/intro.mp4",
      ),
    },
  ];
  setGlobal("performance", { getEntriesByType: () => [{ name: staleLesson }] });
  helper.fetch = async (target) => {
    expect(target).toBe(lesson);
    const response = new Response(
      `<SCRIPT data-description="chapter > introduction">${lessonVideoScript(22, mp4)}</SCRIPT>`,
    );
    Object.defineProperty(response, "url", { value: target });
    return response;
  };

  expect((await helper.getVideoData())?.url).toBe(origin + path);
  expect(calls[0].body).toMatchObject({ videoId: "lesson-22", mediaUrl: mp4 });
});

test("Douyin registers the current post without a browser-side CDN probe", async () => {
  const awemeId = "7333333333333333333";
  const videoId = "v1234567890ABC";
  const { helper, calls } = fixture(
    DouyinHelper,
    `https://www.douyin.com/video/${awemeId}`,
    `/media/douyin/${awemeId}/audio.mp4`,
  );
  const circular = {};
  circular.self = circular;
  globalThis.window.player = {
    config: {
      awemeInfo: {
        awemeId: Number(awemeId),
        aweme_id: awemeId,
        video: {
          playApiH265: circular,
          playApi: String.raw`https:\/\/example.test\/?v=1\u0026amp;video_id=${videoId}`,
        },
      },
    },
  };

  expect((await helper.getVideoData()).videoId).toBe(`/video/${awemeId}`);
  expect(calls[0].body).toEqual({ site: "douyin", awemeId, videoId });
  expect(calls).toHaveLength(1);
});
