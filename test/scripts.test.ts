// @vitest-environment node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const REPO = path.join(__dirname, "..");
const DEV_URL = "https://localhost:3000";
const PROD_URL = "https://text-to-svg-diagrams-for-excel.msmsrep.workers.dev/dist";

const fixtures: string[] = [];

/** Copies the given repo paths into a fresh temp directory, which the scripts treat as the project root. */
function fixture(paths: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "text-to-svg-diagrams-for-excel-"));
  fixtures.push(dir);
  for (const p of paths) {
    fs.cpSync(path.join(REPO, p), path.join(dir, p), { recursive: true });
  }
  return dir;
}

function run(dir: string, script: string, ...args: string[]) {
  return spawnSync(process.execPath, [path.join(dir, script), ...args], {
    cwd: dir,
    encoding: "utf8",
  });
}

const read = (dir: string, p: string) => fs.readFileSync(path.join(dir, p), "utf8");
const count = (s: string, sub: string) => s.split(sub).length - 1;

afterEach(() => {
  for (const dir of fixtures.splice(0)) {
    // Remove the node_modules link itself first so the repo's packages are never touched.
    const link = path.join(dir, "node_modules");
    if (fs.existsSync(link)) fs.unlinkSync(link);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const CSPROJ = "desktop/src/TextToSvgDiagramsForExcel.Desktop/TextToSvgDiagramsForExcel.Desktop.csproj";
const APPX = "desktop/package/Package.appxmanifest";

describe("scripts/sync-version.js", () => {
  function versionFixture(version: string) {
    const dir = fixture(["scripts/sync-version.js", "manifest.xml", "Installer/TextToSvgDiagramsForExcel.iss", CSPROJ, APPX]);
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version }));
    return dir;
  }

  it("writes the package.json version as four parts to the manifest and installer", () => {
    const dir = versionFixture("2.3.4");
    const before = { manifest: read(dir, "manifest.xml"), iss: read(dir, "Installer/TextToSvgDiagramsForExcel.iss") };

    const result = run(dir, "scripts/sync-version.js");
    expect(result.status, result.stderr).toBe(0);

    const manifest = read(dir, "manifest.xml");
    const iss = read(dir, "Installer/TextToSvgDiagramsForExcel.iss");
    expect(manifest).toContain("<Version>2.3.4.0</Version>");
    expect(iss).toContain('#define MyAppVersion "2.3.4.0"');
    // Nothing else changes.
    expect(manifest).toBe(before.manifest.replace(/<Version>[^<]*<\/Version>/, "<Version>2.3.4.0</Version>"));
    expect(iss).toBe(before.iss.replace(/#define MyAppVersion "[^"]*"/, '#define MyAppVersion "2.3.4.0"'));
  });

  it("writes the version to the desktop app's project and MSIX manifest", () => {
    const dir = versionFixture("2.3.4");
    const before = { csproj: read(dir, CSPROJ), appx: read(dir, APPX) };

    const result = run(dir, "scripts/sync-version.js");
    expect(result.status, result.stderr).toBe(0);

    // The project uses three parts; MSIX needs four with the last one 0.
    expect(read(dir, CSPROJ)).toBe(before.csproj.replace(/<Version>[^<]*<\/Version>/, "<Version>2.3.4</Version>"));
    const appx = read(dir, APPX);
    expect(appx).toMatch(/<Identity\s[^>]*Version="2\.3\.4\.0"/);
    expect(appx.replace('Version="2.3.4.0"', "")).toBe(before.appx.replace(/(<Identity\s[^>]*)Version="[^"]*"/, "$1"));
  });

  it("fails when the version is not found in a target file", () => {
    const dir = versionFixture("2.3.4");
    fs.writeFileSync(path.join(dir, "Installer/TextToSvgDiagramsForExcel.iss"), "; no version here\n");

    const result = run(dir, "scripts/sync-version.js");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Version pattern not found in Installer/TextToSvgDiagramsForExcel.iss");
  });
});

describe("scripts/fetch-model.js", () => {
  /** A project with a two-file model in `source/m1`, recorded in models.json. */
  function modelFixture() {
    const dir = fixture(["scripts/fetch-model.js"]);
    fs.writeFileSync(path.join(dir, "models.json"), "{}\n");
    const source = path.join(dir, "source", "m1");
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(path.join(source, "genai_config.json"), '{"model":{}}');
    fs.writeFileSync(path.join(source, "model.onnx"), "weights");
    expect(run(dir, "scripts/fetch-model.js", "--write-manifest", source).status).toBe(0);
    return { dir, source };
  }

  it("records the model's files with their size and SHA-256", () => {
    const { dir } = modelFixture();
    expect(JSON.parse(read(dir, "models.json")).textModel).toEqual({
      name: "m1",
      release: "model-m1",
      webPartSize: 24 * 1024 * 1024,
      files: [
        { name: "genai_config.json", size: 12, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
        { name: "model.onnx", size: 7, sha256: createHash("sha256").update("weights").digest("hex") },
      ],
    });
  });

  it("puts the files in desktop/models/<name> and skips them once they are there", () => {
    const { dir, source } = modelFixture();

    const first = run(dir, "scripts/fetch-model.js", "--from", source);
    expect(first.status, first.stderr).toBe(0);
    expect(read(dir, "desktop/models/m1/model.onnx")).toBe("weights");
    expect(first.stdout).toContain("model.onnx: ok");

    const second = run(dir, "scripts/fetch-model.js", "--from", source);
    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout).toContain("model.onnx: up to date");
  });

  it("replaces a file that does not match models.json", () => {
    const { dir, source } = modelFixture();
    fs.mkdirSync(path.join(dir, "desktop/models/m1"), { recursive: true });
    fs.writeFileSync(path.join(dir, "desktop/models/m1/model.onnx"), "old weights");

    expect(run(dir, "scripts/fetch-model.js", "--from", source).status).toBe(0);
    expect(read(dir, "desktop/models/m1/model.onnx")).toBe("weights");
  });

  it("fails on a file that does not match, leaving nothing under its name", () => {
    const { dir, source } = modelFixture();
    fs.writeFileSync(path.join(source, "model.onnx"), "changed");

    const result = run(dir, "scripts/fetch-model.js", "--from", source, "--out", "out");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("model.onnx: size or SHA-256 does not match models.json");
    expect(fs.readdirSync(path.join(dir, "out"))).toEqual(["genai_config.json"]);
  });
});

describe("scripts/model-parts.js", () => {
  it("serves a file over the part size in parts and the others as they are, once", () => {
    const dir = fixture(["models.json", "scripts/model-parts.js", "licenses/model"]);
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src", "big"), "0123456789");
    fs.writeFileSync(path.join(dir, "src", "small"), "abc");
    const json = JSON.parse(read(dir, "models.json"));
    json.textModel = { name: "m", release: "r", webPartSize: 4, files: [{ name: "big", size: 10 }, { name: "small", size: 3 }] };
    fs.writeFileSync(path.join(dir, "models.json"), JSON.stringify(json));

    expect(run(dir, "scripts/model-parts.js", "--from", "src", "--out", "out").status).toBe(0);
    expect(fs.readdirSync(path.join(dir, "out")).sort()).toEqual(["LICENSE", "NOTICE", "big.part0", "big.part1", "big.part2", "small"]);
    expect(["big.part0", "big.part1", "big.part2"].map((f) => read(dir, `out/${f}`))).toEqual(["0123", "4567", "89"]);
    expect(read(dir, "out/small")).toBe("abc");

    // A part already there with the right size is left alone.
    fs.writeFileSync(path.join(dir, "out", "big.part1"), "xxxx");
    expect(run(dir, "scripts/model-parts.js", "--from", "src", "--out", "out").status).toBe(0);
    expect(read(dir, "out/big.part1")).toBe("xxxx");
  });

  it("fails on a file that is not the size models.json gives", () => {
    const dir = fixture(["models.json", "scripts/model-parts.js", "licenses/model"]);
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src", "big"), "short");
    const json = JSON.parse(read(dir, "models.json"));
    json.textModel = { name: "m", release: "r", webPartSize: 4, files: [{ name: "big", size: 10 }] };
    fs.writeFileSync(path.join(dir, "models.json"), JSON.stringify(json));

    const result = run(dir, "scripts/model-parts.js", "--from", "src", "--out", "out");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("not the size models.json gives");
  });
});

describe("build.js", () => {
  const BUILD_TIMEOUT = 120_000;

  function buildFixture() {
    const dir = fixture(["build.js", "manifest.xml", "models.json", "scripts/model-parts.js", "scripts/third-party-notices.js", "licenses", "assets", "src/taskpane", "src/core", "src/engine"]);
    // Resolve esbuild and the bundled packages from the repo.
    fs.symlinkSync(path.join(REPO, "node_modules"), path.join(dir, "node_modules"), "junction");
    return dir;
  }

  function expectDistFiles(dir: string) {
    const dist = path.join(dir, "dist");
    const ort = `ort/${JSON.parse(read(REPO, "node_modules/onnxruntime-web/package.json")).version}`;
    const files = ["taskpane.html", "taskpane.css", "taskpane.js", "taskpane.js.map", "manifest.xml", "THIRD-PARTY-NOTICES.txt",
      // The text model's worker, and ONNX Runtime Web's loader and WASM in
      // parts: the site serves files of at most 25 MiB.
      "textModelWorker.js", `${ort}/ort-wasm-simd-threaded.asyncify.mjs`,
      `${ort}/ort-wasm-simd-threaded.asyncify.wasm.part0`, `${ort}/ort-wasm-simd-threaded.asyncify.wasm.part1`];
    for (const f of files) {
      expect(fs.existsSync(path.join(dist, f)), f).toBe(true);
    }
    expect(fs.readdirSync(path.join(dist, "assets")).sort()).toEqual(
      fs.readdirSync(path.join(REPO, "assets")).sort(),
    );
    expect(read(dir, "dist/taskpane.html")).toBe(read(REPO, "src/taskpane/taskpane.html"));
    for (const f of fs.readdirSync(dist, { recursive: true }) as string[]) {
      expect(fs.statSync(path.join(dist, f)).size, f).toBeLessThanOrEqual(25 * 1024 * 1024);
    }
  }

  it("builds for production with the GitHub Pages URL in the manifest", { timeout: BUILD_TIMEOUT }, () => {
    const dir = buildFixture();
    const result = run(dir, "build.js");
    expect(result.status, result.stderr).toBe(0);

    expectDistFiles(dir);
    const src = read(dir, "manifest.xml");
    const out = read(dir, "dist/manifest.xml");
    expect(out).not.toContain(DEV_URL);
    expect(count(out, PROD_URL)).toBe(count(src, DEV_URL));
    expect(out).toBe(src.replaceAll(DEV_URL, PROD_URL));
  });

  it("builds for development with the localhost URL in the manifest", { timeout: BUILD_TIMEOUT }, () => {
    const dir = buildFixture();
    const result = run(dir, "build.js", "dev");
    expect(result.status, result.stderr).toBe(0);

    expectDistFiles(dir);
    expect(read(dir, "dist/manifest.xml")).toBe(read(dir, "manifest.xml"));
  });

  it("bundles the task pane as an IIFE including mermaid", { timeout: BUILD_TIMEOUT }, () => {
    const dir = buildFixture();
    expect(run(dir, "build.js", "dev").status).toBe(0);

    const js = read(dir, "dist/taskpane.js");
    expect(js.trimStart()).toMatch(/^"use strict";\s*\(\(\) => \{|^\(\(\) => \{/);
    expect(js).toContain("mermaid-graph");
    expect(js).not.toMatch(/^\s*import\s/m);
    expect(js).toMatch(/\/\/# sourceMappingURL=taskpane\.js\.map\s*$/);
  });

  it("writes the licenses of the bundled packages", { timeout: BUILD_TIMEOUT }, () => {
    const dir = buildFixture();
    expect(run(dir, "build.js").status).toBe(0);
    const addin = read(dir, "dist/THIRD-PARTY-NOTICES.txt");
    for (const name of ["mermaid", "d3", "dompurify", "@huggingface/tokenizers", "onnxruntime-web"]) {
      expect(addin, name).toMatch(new RegExp(`^${name} \\d`, "m"));
    }
    expect(addin).toContain("js-yaml (in mermaid)");
    expect(addin).toContain("THIRD PARTY SOFTWARE NOTICES AND INFORMATION");
    // Build tools are not distributed.
    expect(addin).not.toMatch(/^esbuild \d/m);

    // The desktop app's engine has mermaid but not the add-in's worker.
    expect(run(dir, "build.js", "engine").status).toBe(0);
    const engine = read(dir, "desktop/src/TextToSvgDiagramsForExcel.Desktop/web/THIRD-PARTY-NOTICES.txt");
    expect(engine).toMatch(/^mermaid \d/m);
    expect(engine).not.toMatch(/^onnxruntime-web \d/m);
  });

  it("fails when a bundled package has no license text", { timeout: BUILD_TIMEOUT }, () => {
    const dir = buildFixture();
    fs.rmSync(path.join(dir, "licenses/npm/onnxruntime-web"), { recursive: true });
    const result = run(dir, "build.js");
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/No license text for onnxruntime-web \d/);
  });

  it("fails on an unknown mode", { timeout: BUILD_TIMEOUT }, () => {
    const dir = buildFixture();
    const result = run(dir, "build.js", "nope");

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Unknown mode: nope (build|dev|watch|serve|engine)");
    expect(fs.existsSync(path.join(dir, "dist"))).toBe(false);
  });
});
