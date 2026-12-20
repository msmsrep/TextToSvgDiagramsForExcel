// @ts-check
"use strict";

const esbuild = require("esbuild");
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const DIST = path.join(ROOT, "dist");
// The desktop app (WPF) loads the engine from its web/ folder.
const ENGINE_OUT = path.join(ROOT, "desktop/src/TextToSvgDiagramsForExcel.Desktop/web");
const PORT = 3000;
// Console output is in English: MSBuild (build:engine) reads it in the
// system code page, which garbles UTF-8 Japanese.

const DEV_BASE_URL = "https://localhost:3000";
const PROD_BASE_URL = "https://msmsrep.github.io/TextToSvgDiagramsForExcel/dist";
// The WASM build that onnxruntime-web/webgpu loads, and its loader.
const ORT_FILES = ["ort-wasm-simd-threaded.asyncify.wasm", "ort-wasm-simd-threaded.asyncify.mjs"];

// ── 静的ファイルのコピー ───────────────────────────────────────────────────────
function copyStatics() {
  fs.mkdirSync(DIST, { recursive: true });

  // HTML / CSS
  for (const f of ["taskpane.html", "taskpane.css"]) {
    fs.copyFileSync(path.join(ROOT, "src/taskpane", f), path.join(DIST, f));
  }

  // assets/
  const srcAssets = path.join(ROOT, "assets");
  const dstAssets = path.join(DIST, "assets");
  fs.mkdirSync(dstAssets, { recursive: true });
  for (const f of fs.readdirSync(srcAssets)) {
    fs.copyFileSync(path.join(srcAssets, f), path.join(dstAssets, f));
  }

  // ONNX Runtime Web's WASM for the text model's worker (textModelWorker.ts
  // looks for it next to its script).
  const ortDist = path.join(ROOT, "node_modules", "onnxruntime-web", "dist");
  for (const f of ORT_FILES) {
    fs.copyFileSync(path.join(ortDist, f), path.join(DIST, f));
  }
}

// ── 文章から図を作るモデル（開発用） ──────────────────────────────────────────
/**
 * Links the local model (npm run fetch-model) into dist/models/<name> for the
 * development server. The production site gets it from the GitHub Release
 * (.github/workflows/pages.yml), so `build` leaves it out.
 */
function linkModel() {
  const { name, files } = JSON.parse(fs.readFileSync(path.join(ROOT, "models.json"), "utf8")).textModel;
  const src = path.join(ROOT, "desktop", "models", name);
  if (!fs.existsSync(src)) {
    console.log(`  (No local model ${name}: From text has no AI. Run "npm run fetch-model".)`);
    return;
  }
  const dst = path.join(DIST, "models", name);
  fs.mkdirSync(dst, { recursive: true });
  for (const { name: file } of files) {
    const to = path.join(dst, file);
    if (fs.existsSync(to)) continue;
    try {
      fs.linkSync(path.join(src, file), to);
    } catch {
      fs.copyFileSync(path.join(src, file), to);
    }
  }
}

// ── manifest.xml の URL を書き換えて dist/ へ出力 ────────────────────────────
/**
 * @param {string} baseUrl
 */
function copyManifest(baseUrl) {
  const src = fs.readFileSync(path.join(ROOT, "manifest.xml"), "utf8");
  const out = src.replaceAll(DEV_BASE_URL, baseUrl);
  fs.writeFileSync(path.join(DIST, "manifest.xml"), out, "utf8");
}

// ── esbuild 共通オプション ────────────────────────────────────────────────────
/** @type {import('esbuild').BuildOptions} */
const BUNDLE = {
  entryPoints: [path.join(ROOT, "src/taskpane/taskpane.ts")],
  bundle: true,
  outfile: path.join(DIST, "taskpane.js"),
  format: "iife",
  target: "es2017",
  sourcemap: true,
};

/**
 * The text model's worker: an ES module (it is started with type "module"),
 * and it runs only where WebGPU is, so newer syntax is fine.
 * @type {import('esbuild').BuildOptions}
 */
const WORKER_BUNDLE = {
  ...BUNDLE,
  entryPoints: [path.join(ROOT, "src/taskpane/textModelWorker.ts")],
  outfile: path.join(DIST, "textModelWorker.js"),
  format: "esm",
  target: "es2022",
};

/** @type {import('esbuild').BuildOptions} */
const ENGINE_BUNDLE = {
  ...BUNDLE,
  entryPoints: [path.join(ROOT, "src/engine/engine.ts")],
  outfile: path.join(ENGINE_OUT, "engine.js"),
  // The engine runs in WebView2 (Chromium), so newer syntax is fine.
  target: "es2020",
  sourcemap: false,
};

// ── 各モード ──────────────────────────────────────────────────────────────────
/**
 * ワンタイムビルド
 * @param {string} baseUrl manifest.xml に埋め込む URL
 */
async function buildOnce(baseUrl) {
  copyManifest(baseUrl);
  if (baseUrl === DEV_BASE_URL) {
    linkModel();
  }
  await Promise.all([esbuild.build(BUNDLE), esbuild.build(WORKER_BUNDLE)]);
  console.log("  Build done -> dist/");
}

/** ファイル監視モード */
async function watch() {
  copyManifest(DEV_BASE_URL);
  linkModel();
  for (const options of [BUNDLE, WORKER_BUNDLE]) {
    await (await esbuild.context({ ...options, sourcemap: "inline" })).watch();
  }
  console.log("  Watching for changes (Ctrl+C to stop)");
}

/** esbuild の HTTPS 開発サーバ */
async function serve() {
  copyManifest(DEV_BASE_URL);

  /** @type {{ localhostCertificatePath: string, localhostKeyPath: string }} */
  let certs;
  try {
    // 証明書がインストール済みで有効なことを確認する
    await require("office-addin-dev-certs").getHttpsServerOptions();
    certs = require("office-addin-dev-certs/lib/defaults");
  } catch {
    console.error(
      "\n  [Error] No HTTPS certificate found. Run this first:",
    );
    console.error("  npx office-addin-dev-certs install\n");
    process.exit(1);
  }

  linkModel();
  // The worker is rebuilt into dist/, which the server serves.
  await (await esbuild.context(WORKER_BUNDLE)).watch();
  const ctx = await esbuild.context(BUNDLE);
  await ctx.serve({
    servedir: DIST,
    port: PORT,
    certfile: certs.localhostCertificatePath,
    keyfile: certs.localhostKeyPath,
  });
  console.log(`\n  Text-to-SVG Diagrams for Excel:`);
  console.log(`  ${DEV_BASE_URL}/taskpane.html`);
  console.log(
    `\n  In Excel, choose manifest.xml from Insert > Add-ins > Upload My Add-in\n`,
  );
}

/** デスクトップ版の描画エンジン（WebView2 で読むページ）をビルドする */
async function buildEngine() {
  fs.mkdirSync(ENGINE_OUT, { recursive: true });
  for (const f of ["engine.html", "engine.css"]) {
    fs.copyFileSync(path.join(ROOT, "src/engine", f), path.join(ENGINE_OUT, f));
  }
  await esbuild.build(ENGINE_BUNDLE);
  console.log("  Engine build done -> desktop/src/TextToSvgDiagramsForExcel.Desktop/web/");
}

/** @type {Record<string, () => Promise<void>>} */
const MODES = {
  build: () => buildOnce(PROD_BASE_URL),
  dev: () => buildOnce(DEV_BASE_URL),
  watch,
  serve,
  engine: buildEngine,
};

// ── エントリポイント ───────────────────────────────────────────────────────────
const [, , mode = "build"] = process.argv; // node build.js [build|dev|watch|serve|engine]

(async () => {
  const run = MODES[mode];
  if (!run) {
    throw new Error(`Unknown mode: ${mode} (${Object.keys(MODES).join("|")})`);
  }
  // The engine does not use the add-in's dist/.
  if (mode !== "engine") {
    copyStatics();
  }
  await run();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
