// @ts-check
"use strict";

const esbuild = require("esbuild");
const fs = require("fs");
const path = require("path");
const { thirdPartyNotices } = require("./scripts/third-party-notices");

const ROOT = __dirname;
const DIST = path.join(ROOT, "dist");
// The desktop app (WPF) loads the engine from its web/ folder.
const ENGINE_OUT = path.join(ROOT, "desktop/src/TextToSvgDiagramsForExcel.Desktop/web");
const PORT = 3000;
// Console output is in English: MSBuild (build:engine) reads it in the
// system code page, which garbles UTF-8 Japanese.

const DEV_BASE_URL = "https://localhost:3000";
// The site on Cloudflare Workers (wrangler.jsonc): the add-in is under /dist/.
const PROD_BASE_URL = "https://text-to-svg-diagrams-for-excel.msmsrep.workers.dev/dist";
// The WASM build that onnxruntime-web/webgpu loads, and its loader. They go
// in dist/ort/<version>/, so a cached WASM never meets another version's
// loader, and the WASM (28 MB) in parts like the model's large files: the
// site serves files of at most 25 MiB (scripts/model-parts.js).
const ORT_DIST = path.join(ROOT, "node_modules", "onnxruntime-web", "dist");
const ORT_WASM = "ort-wasm-simd-threaded.asyncify.wasm";
const ORT_LOADER = "ort-wasm-simd-threaded.asyncify.mjs";
const ORT_DIR = `ort/${JSON.parse(fs.readFileSync(path.join(ORT_DIST, "..", "package.json"), "utf8")).version}/`;
/** What the task pane and the worker need to know of it (textModelAssets.ts). */
const ORT_ASSETS = {
  dir: ORT_DIR,
  loader: ORT_LOADER,
  wasm: { name: ORT_WASM, size: fs.statSync(path.join(ORT_DIST, ORT_WASM)).size },
};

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

  // ONNX Runtime Web for the text model's worker.
  const ortOut = path.join(DIST, ORT_DIR);
  fs.mkdirSync(ortOut, { recursive: true });
  fs.copyFileSync(path.join(ORT_DIST, ORT_LOADER), path.join(ortOut, ORT_LOADER));
  const { webPartSize } = JSON.parse(fs.readFileSync(path.join(ROOT, "models.json"), "utf8")).textModel;
  require("./scripts/model-parts").writeParts(ORT_DIST, ortOut, { webPartSize, files: [ORT_ASSETS.wasm] });
}

// ── 文章から図を作るモデル（開発用） ──────────────────────────────────────────
/**
 * Lays the local model (npm run fetch-model) out in dist/models/<name> as the
 * site serves it, large files in parts (scripts/model-parts.js), for the
 * development server. The production site gets it in the deploy workflow
 * (.github/workflows/deploy.yml), so `build` leaves it out.
 */
function linkModel() {
  const model = JSON.parse(fs.readFileSync(path.join(ROOT, "models.json"), "utf8")).textModel;
  const src = path.join(ROOT, "desktop", "models", model.name);
  if (!fs.existsSync(src)) {
    console.log(`  (No local model ${model.name}: From text has no AI. Run "npm run fetch-model".)`);
    return;
  }
  const { writeLicense, writeParts } = require("./scripts/model-parts");
  const out = path.join(DIST, "models", model.name);
  writeParts(src, out, model);
  writeLicense(out);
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
  define: { __ORT_ASSETS__: JSON.stringify(ORT_ASSETS) },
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

/**
 * Builds the bundles and writes the licenses of the packages in them to
 * THIRD-PARTY-NOTICES.txt in outDir.
 * @param {string} outDir
 * @param {import('esbuild').BuildOptions[]} bundles
 */
async function buildBundles(outDir, bundles) {
  const results = await Promise.all(
    bundles.map((options) => esbuild.build({ ...options, absWorkingDir: ROOT, metafile: true })),
  );
  const notices = thirdPartyNotices(ROOT, results.map((r) => /** @type {import('esbuild').Metafile} */ (r.metafile)));
  fs.writeFileSync(path.join(outDir, "THIRD-PARTY-NOTICES.txt"), notices, "utf8");
}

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
  await buildBundles(DIST, [BUNDLE, WORKER_BUNDLE]);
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
    `\n  In Excel for the web, choose manifest.xml from Home > Add-ins > More Settings > Upload My Add-in\n`,
  );
}

/** デスクトップ版の描画エンジン（WebView2 で読むページ）をビルドする */
async function buildEngine() {
  fs.mkdirSync(ENGINE_OUT, { recursive: true });
  for (const f of ["engine.html", "engine.css"]) {
    fs.copyFileSync(path.join(ROOT, "src/engine", f), path.join(ENGINE_OUT, f));
  }
  await buildBundles(ENGINE_OUT, [ENGINE_BUNDLE]);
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
