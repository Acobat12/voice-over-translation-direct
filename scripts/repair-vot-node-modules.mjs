import { cp, mkdir, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const extDistDir = join(rootDir, "node_modules", "@vot.js", "ext", "dist");
const overlayDir = join(rootDir, "scripts", "vot-ext-overlay");

const MANAGED_FILES = [
  "types/service.js",
  "types/service.d.ts",
  "data/sites.js",
  "utils/videoData.js",
  "helpers/base.js",
  "helpers/ump.js",
  "helpers/ump.d.ts",
  "helpers/index.js",
  "helpers/index.d.ts",
  "helpers/AnthropicSkilljarHelper.js",
  "helpers/AnthropicSkilljarHelper.d.ts",
  "helpers/bilibili.js",
  "helpers/CloudMailRuHelper.js",
  "helpers/CloudMailRuHelper.d.ts",
  "helpers/deeplearningai.js",
  "helpers/DeepLearningAIHelper.js",
  "helpers/douyin.js",
  "helpers/moddb.js",
  "helpers/moddb.d.ts",
  "helpers/NHKHelper.js",
  "helpers/NHKHelper.d.ts",
  "helpers/NHKJapanHelper.js",
  "helpers/NHKJapanHelper.d.ts",
  "helpers/tiktok.js",
  "helpers/_coub.js",
];

async function exists(filePath) {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function copyManagedFiles(fromRoot, toRoot, label) {
  let copied = 0;
  for (const relPath of MANAGED_FILES) {
    const src = join(fromRoot, relPath);
    if (!(await exists(src))) continue;
    const dst = join(toRoot, relPath);
    await mkdir(dirname(dst), { recursive: true });
    await cp(src, dst, { force: true });
    copied++;
  }
  console.log(`[repair:vot-node-modules] ${label}: synced ${copied} files`);
}

const isSnapshot = process.argv.includes("--snapshot");
if (isSnapshot) {
  await copyManagedFiles(
    extDistDir,
    overlayDir,
    "snapshot -> scripts/vot-ext-overlay",
  );
} else {
  await copyManagedFiles(
    overlayDir,
    extDistDir,
    "restore -> node_modules/@vot.js/ext/dist",
  );
}
