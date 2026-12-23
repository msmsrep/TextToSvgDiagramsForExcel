// @ts-check
"use strict";

// Lays the text-to-Mermaid model out for the add-in's site (desktop design
// §14.8): a file larger than models.json's webPartSize becomes
// <file>.part0, <file>.part1, ... Cloudflare Workers serves a static asset
// of at most 25 MiB, and the task pane's worker fetches and caches the parts
// one by one (src/taskpane/textModelWorker.ts).
//
//   node scripts/model-parts.js [--from <dir>] --out <dir>
//     --from  the model as fetch-model.js gets it (default: desktop/models/<name>)
//
// Messages are in English, as in fetch-model.js.

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");

/** @typedef {{ name: string, size: number }} ModelFile */

/**
 * The names a file is served under: itself, or its parts.
 * @param {ModelFile} file
 * @param {number} partSize
 */
function partNames(file, partSize) {
  const parts = Math.ceil(file.size / partSize);
  return parts <= 1 ? [file.name] : Array.from({ length: parts }, (_, k) => `${file.name}.part${k}`);
}

/**
 * Writes the model's files into outDir for the site, skipping those already
 * there with the right size. Small files are hard-linked where possible.
 * @param {string} fromDir
 * @param {string} outDir
 * @param {{ webPartSize: number, files: ModelFile[] }} model
 */
function writeParts(fromDir, outDir, model) {
  fs.mkdirSync(outDir, { recursive: true });
  for (const file of model.files) {
    const src = path.join(fromDir, file.name);
    if (!fs.existsSync(src) || fs.statSync(src).size !== file.size) {
      throw new Error(`${src} is missing or not the size models.json gives`);
    }
    const names = partNames(file, model.webPartSize);
    if (names.length === 1) {
      const dst = path.join(outDir, file.name);
      if (fs.existsSync(dst) && fs.statSync(dst).size === file.size) continue;
      fs.rmSync(dst, { force: true });
      try {
        fs.linkSync(src, dst);
      } catch {
        fs.copyFileSync(src, dst);
      }
      continue;
    }
    const fd = fs.openSync(src, "r");
    try {
      for (const [k, name] of names.entries()) {
        const size = Math.min(model.webPartSize, file.size - k * model.webPartSize);
        const dst = path.join(outDir, name);
        if (fs.existsSync(dst) && fs.statSync(dst).size === size) continue;
        const buf = Buffer.alloc(size);
        fs.readSync(fd, buf, 0, size, k * model.webPartSize);
        fs.writeFileSync(dst, buf);
      }
    } finally {
      fs.closeSync(fd);
    }
  }
}

/**
 * Puts the model's license and notice (licenses/model) next to it.
 * @param {string} outDir
 */
function writeLicense(outDir) {
  fs.cpSync(path.join(ROOT, "licenses", "model"), outDir, { recursive: true });
}

module.exports = { partNames, writeLicense, writeParts };

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    /** @param {string} name */
    const option = (name) => {
      const i = args.indexOf(name);
      return i >= 0 ? args[i + 1] : undefined;
    };
    const model = JSON.parse(fs.readFileSync(path.join(ROOT, "models.json"), "utf8")).textModel;
    const outDir = option("--out");
    if (!outDir) throw new Error("--out <dir> is required");
    writeParts(path.resolve(option("--from") ?? path.join(ROOT, "desktop", "models", model.name)), path.resolve(outDir), model);
    writeLicense(path.resolve(outDir));
    console.log(`  Model ${model.name} for the site -> ${path.relative(ROOT, path.resolve(outDir))}`);
  } catch (e) {
    console.error(`  [Error] ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}
