// @ts-check
"use strict";

// Gets the text-to-Mermaid model named in models.json (desktop design §14.5,
// §14.8). The model is not in git: its files are attached to a GitHub Release,
// and each is checked against the size and SHA-256 in models.json.
//
//   node scripts/fetch-model.js [--out <dir>] [--from <dir>]
//     --out   where to put the files (default: desktop/models/<name>)
//     --from  copy from a local folder instead of downloading
//   node scripts/fetch-model.js --write-manifest <dir>
//     records the files of a model folder in models.json (after training a new
//     model; then attach them to the Release named there, with the LICENSE
//     and NOTICE of licenses/model, which are not recorded)
//
// Messages are in English: MSBuild reads them in the system code page.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const MANIFEST = path.join(ROOT, "models.json");
const RELEASE_URL = "https://github.com/msmsrep/TextToSvgDiagramsForExcel/releases/download";

/** @typedef {{ name: string, size: number, sha256: string }} ModelFile */
/** @typedef {{ name: string, release: string, webPartSize: number, files: ModelFile[] }} ModelEntry */

/** @returns {ModelEntry} */
function readManifest() {
  return JSON.parse(fs.readFileSync(MANIFEST, "utf8")).textModel;
}

/** @param {string} file */
function sha256(file) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(1 << 20);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

/**
 * @param {string} file
 * @param {ModelFile} expected
 */
function matches(file, expected) {
  return fs.existsSync(file) && fs.statSync(file).size === expected.size && sha256(file) === expected.sha256;
}

/**
 * Downloads a URL to a file.
 * @param {string} url
 * @param {string} file
 */
async function download(url, file) {
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`${url}: HTTP ${response.status}`);
  }
  const out = fs.createWriteStream(file);
  for await (const chunk of /** @type {AsyncIterable<Uint8Array>} */ (/** @type {unknown} */ (response.body))) {
    if (!out.write(chunk)) {
      await new Promise((resolve) => out.once("drain", resolve));
    }
  }
  await new Promise((resolve, reject) => out.end((/** @type {Error | undefined} */ e) => (e ? reject(e) : resolve(undefined))));
}

/**
 * @param {string} outDir
 * @param {string | undefined} fromDir
 */
async function fetchModel(outDir, fromDir) {
  const model = readManifest();
  fs.mkdirSync(outDir, { recursive: true });
  for (const file of model.files) {
    const target = path.join(outDir, file.name);
    if (matches(target, file)) {
      console.log(`  ${file.name}: up to date`);
      continue;
    }
    // Written beside the target and renamed once checked, so a failed or
    // interrupted run never leaves a wrong file under the right name.
    const partial = `${target}.partial`;
    if (fromDir) {
      fs.copyFileSync(path.join(fromDir, file.name), partial);
    } else {
      console.log(`  ${file.name}: downloading ${(file.size / 1e6).toFixed(1)} MB`);
      await download(`${RELEASE_URL}/${model.release}/${file.name}`, partial);
    }
    if (!matches(partial, file)) {
      fs.rmSync(partial, { force: true });
      throw new Error(`${file.name}: size or SHA-256 does not match models.json`);
    }
    fs.renameSync(partial, target);
    console.log(`  ${file.name}: ok`);
  }
  console.log(`  Model ${model.name} -> ${path.relative(ROOT, outDir) || "."}`);
}

/** @param {string} dir */
function writeManifest(dir) {
  const json = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
  const name = path.basename(path.resolve(dir));
  json.textModel = {
    name,
    release: `model-${name}`,
    // The site serves larger files in parts (scripts/model-parts.js).
    webPartSize: json.textModel?.webPartSize ?? 24 * 1024 * 1024,
    files: fs
      .readdirSync(dir)
      .filter((f) => fs.statSync(path.join(dir, f)).isFile())
      .sort()
      .map((f) => ({ name: f, size: fs.statSync(path.join(dir, f)).size, sha256: sha256(path.join(dir, f)) })),
  };
  fs.writeFileSync(MANIFEST, JSON.stringify(json, null, 2) + "\n");
  console.log(`  models.json: ${name}, ${json.textModel.files.length} files`);
}

/** @param {string[]} args */
function option(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

(async () => {
  const args = process.argv.slice(2);
  const manifestDir = option(args, "--write-manifest");
  if (manifestDir) {
    writeManifest(manifestDir);
    return;
  }
  const outDir = option(args, "--out") ?? path.join(ROOT, "desktop", "models", readManifest().name);
  await fetchModel(path.resolve(outDir), option(args, "--from"));
})().catch((e) => {
  console.error(`  [Error] ${e.message ?? e}`);
  process.exit(1);
});
