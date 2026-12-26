// Chooses, for each text, the answer most like the other models' answers (answer.py).
//   node desktop/tools/MermaidTraining/vote.mjs --answers a.jsonl b.jsonl c.jsonl --out voted.jsonl [--min 0.8]
//   node desktop/tools/MermaidTraining/vote.mjs --answers a.jsonl b.jsonl c.jsonl --references references.ja.txt
// Each chosen pair has `agreement`: how like it the other answers are on average (0 to 1). Pairs
// below --min are left out. With --references, prints the content score of every model and of the
// choice instead, by agreement.

import { readFileSync, writeFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { compare, extract } from "../../../scripts/mermaid-graph.mjs";

const { window } = new JSDOM("");
for (const key of ["window", "document", "DOMParser", "Element", "HTMLElement", "SVGElement", "navigator"]) {
  if (!(key in globalThis)) {
    Object.defineProperty(globalThis, key, { value: key === "window" ? window : window[key], configurable: true });
  }
}
const { default: mermaid } = await import("mermaid");
mermaid.initialize({ startOnLoad: false });

const options = { answers: [], references: [] };
let name;
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith("--")) name = arg.slice(2);
  else if (Array.isArray(options[name])) options[name].push(arg);
  else options[name] = arg;
}
const min = Number(options.min ?? 0);

const read = async (code) => {
  try {
    return extract(await mermaid.mermaidAPI.getDiagramFromText(code));
  } catch {
    return undefined; // a diagram that cannot be read or dated
  }
};
const score = (a, b) => (a && b && a.kind === b.kind ? compare(a, b).score : 0);
const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;

const files = options.answers.map((path) =>
  new Map(readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)).map((r) => [r.id, r])));
const ids = [...files[0].keys()].filter((id) => files.every((f) => f.has(id)));
const chosen = [];
for (const id of ids) {
  const answers = files.map((f) => f.get(id));
  const diagrams = [];
  for (const a of answers) diagrams.push(await read(a.code));
  const votes = diagrams.map((d, i) => mean(diagrams.filter((_, j) => j !== i).map((other) => score(other, d))));
  const best = votes.indexOf(Math.max(...votes));
  chosen.push({ ...answers[best], type: diagrams[best]?.kind ?? answers[best].type, agreement: Math.round(votes[best] * 1000) / 1000, best, diagrams });
}

if (options.references.length > 0) {
  const references = new Map(options.references.flatMap((path) => readFileSync(path, "utf8").replace(/\r\n/g, "\n").split(/^=== /m).slice(1)
    .map((block) => [block.slice(0, block.indexOf("\n")).trim(), block.slice(block.indexOf("\n")).trim()])));
  const rows = [];
  for (const c of chosen) {
    const reference = await read(references.get(c.id));
    rows.push({ ...c, scores: c.diagrams.map((d) => score(reference, d)) });
  }
  options.answers.forEach((path, i) => console.log(`${mean(rows.map((r) => r.scores[i])).toFixed(3)}  ${path}`));
  console.log(`${mean(rows.map((r) => r.scores[r.best])).toFixed(3)}  chosen (${rows.length} texts)`);
  for (const least of [0.7, 0.8, 0.9]) {
    const kept = rows.filter((r) => r.agreement >= least);
    if (kept.length > 0) {
      console.log(`${mean(kept.map((r) => r.scores[r.best])).toFixed(3)}  chosen, agreement ${least} or more (${kept.length} texts)`);
    }
  }
} else {
  const kept = chosen.filter((c) => c.agreement >= min);
  writeFileSync(options.out, kept.map(({ diagrams, best, ...r }) => JSON.stringify(r) + "\n").join(""));
  console.log(`${kept.length} of ${chosen.length} kept`);
}
