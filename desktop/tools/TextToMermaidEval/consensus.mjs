// Tries choosing one of several answers without a reference: the one most like the others.
//   dotnet run --project desktop/tools/TextToMermaidEval -c Release -- --model <folder> --samples 4 [--cases <file>]
//   node desktop/tools/TextToMermaidEval/consensus.mjs <saved .json> desktop/tools/TextToMermaidEval/references.ja.txt
// Prints the mean content score of the first (greedy) answer, of a sample on average, of the
// answer chosen among the first 3, 4, ... and of the best one (what a perfect choice would give).

import { readFileSync } from "node:fs";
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

const read = async (code) => {
  try {
    return extract(await mermaid.mermaidAPI.getDiagramFromText(code));
  } catch {
    return undefined; // a diagram that cannot be read or dated
  }
};
const score = (a, b) => (a && b ? compare(a, b).score : 0);
const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;

/** The index of the answer most like the others; the earliest (the greedy one first) on a tie. */
function choose(diagrams) {
  const votes = diagrams.map((d, i) => diagrams.reduce((sum, other, j) => sum + (i === j ? 0 : score(other, d)), 0));
  return votes.indexOf(Math.max(...votes));
}

/** A 95% interval of the mean difference, drawing the cases again (as Bootstrap in Program.cs). */
function interval(differences) {
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const means = Array.from({ length: 4000 }, () => mean(differences.map(() => differences[Math.floor(random() * differences.length)])));
  means.sort((a, b) => a - b);
  return [means[100], means[3899]];
}

const [saved, referencesPath] = process.argv.slice(2);
const results = JSON.parse(readFileSync(saved, "utf8")).at(-1).results;
const references = new Map(readFileSync(referencesPath, "utf8").replace(/\r\n/g, "\n").split(/^=== /m).slice(1)
  .map((block) => [block.slice(0, block.indexOf("\n")).trim(), block.slice(block.indexOf("\n")).trim()]));

const rows = [];
for (const r of results) {
  const reference = await read(references.get(r.id));
  const diagrams = [];
  for (const code of [r.code, ...(r.samples ?? [])]) diagrams.push(await read(code));
  rows.push({ id: r.id, scores: diagrams.map((d) => score(reference, d)), diagrams });
}
const count = rows[0].scores.length;
const show = (name, values) => {
  const differences = values.map((v, i) => v - rows[i].scores[0]);
  const [low, high] = interval(differences);
  console.log(`${name.padEnd(16)} ${mean(values).toFixed(3)}  ${mean(differences).toFixed(3)} (${low.toFixed(3)} to ${high.toFixed(3)})`);
};
console.log(`${rows.length} cases, ${count} answers each`);
show("greedy", rows.map((r) => r.scores[0]));
if (count > 1) {
  show("a sample", rows.map((r) => mean(r.scores.slice(1))));
  for (let n = 3; n <= count; n++) {
    show(`chosen of ${n}`, rows.map((r) => r.scores[choose(r.diagrams.slice(0, n))]));
  }
  show("best", rows.map((r) => Math.max(...r.scores)));
}
