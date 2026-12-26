// Serves page.ts, which makes the evaluation cases' answers with the add-in's model
// in a browser (WebGPU), and saves them for `TextToMermaidEval --answers`.
//   npm run build:dev                                      (dist/ with the worker and the local model)
//   node desktop/tools/TextToMermaidEval/web/serve.mjs     (then open the address it prints)
// Only this PC can reach it. Answers go to desktop/out/eval/web/<cases>.json.

import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const PORT = 8768;
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..", "..");
const dist = join(root, "dist");
const out = join(root, "desktop", "out", "eval", "web");
const TYPES = { ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json" };
const PAGE = '<!doctype html><meta charset="utf-8"><title>eval</title><pre id="log"></pre><script type="module" src="/page.js"></script>';

const model = JSON.parse(readFileSync(join(root, "models.json"), "utf8")).textModel.name;
if (!existsSync(join(dist, "textModelWorker.js")) || !existsSync(join(dist, "models", model))) {
  console.error(`dist/ has no worker or no ${model}. Run "npm run fetch-model" and "npm run build:dev" first.`);
  process.exit(1);
}
const built = await esbuild.build({
  entryPoints: [join(here, "page.ts")], bundle: true, format: "esm", target: "es2022", write: false,
});
const page = built.outputFiles[0].contents;

/** "ja", "long.en", ... of /cases/<name> and /answers/<name>; nothing that could leave the folder. */
const caseName = (path, prefix) => new RegExp(`^/${prefix}/([a-z]+(?:\\.[a-z]+)*)$`).exec(path)?.[1];

createServer(async (request, response) => {
  const send = (status, type, body) => response.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }).end(body);
  const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  if (request.method === "POST") {
    const name = caseName(path, "answers");
    if (!name) return send(404, "text/plain", "not found");
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const answers = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    mkdirSync(out, { recursive: true });
    const file = join(out, `${name}.json`);
    writeFileSync(file, JSON.stringify(answers, null, 2), "utf8");
    console.log(`saved ${file}`);
    return send(200, "text/plain", file);
  }
  if (path === "/") return send(200, "text/html", PAGE);
  if (path === "/page.js") return send(200, "text/javascript", page);
  const name = caseName(path, "cases");
  const file = name ? join(here, "..", `cases.${name}.json`) : normalize(join(dist, path));
  if ((!name && !file.startsWith(dist + sep)) || !existsSync(file) || !statSync(file).isFile()) {
    return send(404, "text/plain", "not found");
  }
  response.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Content-Length": statSync(file).size });
  createReadStream(file).pipe(response);
}).listen(PORT, "127.0.0.1", () => console.log(`http://localhost:${PORT}/?cases=ja,en,long.ja,long.en,names.ja,names.en`));
