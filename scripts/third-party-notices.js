// @ts-check
"use strict";

// Writes THIRD-PARTY-NOTICES.txt: the license texts of the npm packages whose
// code esbuild put in a bundle, taken from esbuild's metafile. build.js puts
// it next to the bundles, so the add-in's site and the desktop app carry it.
// A package without a license text of its own needs one in
// licenses/npm/<name>/; without either, the build fails.

const fs = require("fs");
const path = require("path");

const LICENSE_FILE = /^(licen[cs]e|copying|notice|third-?party-?notices)(\.(txt|md))?$/i;

/** Packages whose published files contain other packages, which the metafile cannot show. */
/** @type {Record<string, string[]>} */
const PREBUNDLED = { mermaid: ["js-yaml"] };

/** @typedef {{ outputs: Record<string, { inputs: Record<string, { bytesInOutput: number }> }> }} Metafile */

/**
 * The folders (relative to the project root) of the packages with code in the bundles.
 * @param {Metafile[]} metafiles
 */
function bundledPackages(metafiles) {
  /** @type {Set<string>} */
  const folders = new Set();
  for (const { outputs } of metafiles) {
    for (const { inputs } of Object.values(outputs)) {
      for (const [file, { bytesInOutput }] of Object.entries(inputs)) {
        const folder = file.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/)?.[0];
        if (folder && bytesInOutput > 0) folders.add(folder);
      }
    }
  }
  return [...folders];
}

/** @param {string} dir */
function licenseTexts(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => LICENSE_FILE.test(f))
    .sort()
    .map((f) => fs.readFileSync(path.join(dir, f), "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim());
}

/**
 * @param {string} root the project root, which the metafiles' paths are relative to
 * @param {Metafile[]} metafiles
 */
function thirdPartyNotices(root, metafiles) {
  /** @type {Map<string, string>} */
  const sections = new Map();
  /** @type {string[]} */
  const missing = [];
  /**
   * @param {string} title
   * @param {string} detail
   * @param {string[]} texts
   */
  const add = (title, detail, texts) => {
    if (texts.length === 0) missing.push(title);
    sections.set(title, [title, detail, "", texts.join("\n\n")].join("\n"));
  };

  for (const folder of bundledPackages(metafiles)) {
    const dir = path.resolve(root, folder);
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    const own = licenseTexts(dir);
    add(
      `${pkg.name} ${pkg.version}`,
      `https://www.npmjs.com/package/${pkg.name}`,
      own.length > 0 ? own : licenseTexts(path.join(root, "licenses", "npm", pkg.name)),
    );
    for (const name of PREBUNDLED[pkg.name] ?? []) {
      add(`${name} (in ${pkg.name})`, `https://www.npmjs.com/package/${name}`, licenseTexts(path.join(root, "licenses", "npm", name)));
    }
  }
  if (missing.length > 0) {
    throw new Error(`No license text for ${missing.join(", ")}: add it to licenses/npm/<name>/`);
  }

  const line = "=".repeat(80);
  return [
    "Text-to-SVG Diagrams for Excel includes the third-party software below.",
    ...[...sections.keys()].sort().map((title) => `${line}\n${sections.get(title)}`),
    "",
  ].join("\n\n");
}

module.exports = { thirdPartyNotices };
