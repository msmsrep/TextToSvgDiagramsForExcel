// Checks Mermaid code with mermaid.parse in Node (jsdom stands in for the browser),
// for the text-to-Mermaid evaluation tool (desktop/tools/TextToMermaidEval).
// Talks over stdin/stdout, one JSON value per line (no server, no network):
//   "graph TD\n A-->B"               → {"valid":true,"type":"flowchart-v2"} or {"valid":false,"message":"..."}
//   {"fromText":"...","kind":"auto"} → {"code":"..."} or {"error":"..."} (the rule-based textToMermaid.ts)
//   {"compare":{"reference":"...","code":"..."}} → {"score":0.8,"precision":...,"recall":...} or {"error":"..."}
//     (how well the code's content matches a reference diagram; see mermaid-graph.mjs)
import { createInterface } from "node:readline";
import { compare, extract } from "./mermaid-graph.mjs";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const { window } = new JSDOM("");
for (const key of ["window", "document", "DOMParser", "Element", "HTMLElement", "SVGElement", "navigator"]) {
  if (!(key in globalThis)) {
    Object.defineProperty(globalThis, key, { value: key === "window" ? window : window[key], configurable: true });
  }
}
const { default: mermaid } = await import("mermaid");
mermaid.initialize({ startOnLoad: false });

let textToMermaid;
/** Bundles src/core/textToMermaid.ts with esbuild the first time it is needed. */
async function loadTextToMermaid() {
  if (!textToMermaid) {
    const esbuild = await import("esbuild");
    const entry = fileURLToPath(new URL("../src/core/textToMermaid.ts", import.meta.url));
    const out = await esbuild.build({ entryPoints: [entry], bundle: true, format: "esm", write: false });
    const source = Buffer.from(out.outputFiles[0].contents).toString("base64");
    ({ textToMermaid } = await import(`data:text/javascript;base64,${source}`));
  }
  return textToMermaid;
}

async function handle(request) {
  if (typeof request === "object" && request !== null && "fromText" in request) {
    try {
      return { code: (await loadTextToMermaid())(String(request.fromText), request.kind ?? "auto") };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }
  if (typeof request === "object" && request !== null && "compare" in request) {
    try {
      // One after the other: some diagram types keep what they parsed in one shared place.
      const reference = extract(await mermaid.mermaidAPI.getDiagramFromText(String(request.compare.reference)));
      const got = extract(await mermaid.mermaidAPI.getDiagramFromText(String(request.compare.code)));
      return compare(reference, got);
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }
  try {
    const { diagramType } = await mermaid.parse(String(request));
    if (diagramType === "gantt") {
      // As parseMermaid (src/core/render.ts): dates that only drawing would trip over.
      const { db } = await mermaid.mermaidAPI.getDiagramFromText(String(request));
      const isDate = (date) => date !== undefined && !Number.isNaN(date.getTime());
      const undated = db.getTasks().find((t) => !isDate(t.startTime) || !isDate(t.endTime));
      if (undated) {
        throw new Error(`The task "${undated.task.trim()}" has no start or end date.`);
      }
    }
    return { valid: true, type: diagramType };
  } catch (e) {
    return { valid: false, message: e instanceof Error ? e.message : String(e) };
  }
}

const rl = createInterface({ input: process.stdin });
for await (const line of rl) {
  if (line.trim()) {
    process.stdout.write(JSON.stringify(await handle(JSON.parse(line))) + "\n");
  }
}
