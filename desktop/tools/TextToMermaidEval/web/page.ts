// Runs the evaluation cases through the add-in's own code in this browser:
// the worker (textModelWorker.js in dist/), the retries (src/core/textModel.ts)
// and mermaid.parse. serve.mjs serves it and saves the answers.
//   ?cases=ja            cases.ja.json (also en, long.ja, names.en, holdout.ja, ...); several with commas
//   &repairs=2           how many times an invalid answer is asked again

import mermaid from "mermaid";
import { generateMermaid, type CodeCheck } from "../../../../src/core/textModel";
import { BrowserTextModel, isTextModelSupported, TEXT_MODEL } from "../../../../src/taskpane/textModelClient";

type Case = { id: string; text: string };

const log = (text: string) => {
  document.getElementById("log")!.textContent += text + "\n";
};

async function check(code: string): Promise<CodeCheck> {
  try {
    return { valid: true, type: (await mermaid.parse(code)).diagramType };
  } catch (e) {
    return { valid: false, message: e instanceof Error ? e.message : String(e) };
  }
}

async function main() {
  const params = new URLSearchParams(location.search);
  const names = (params.get("cases") ?? "ja").split(",");
  const maxRepairs = Number(params.get("repairs") ?? 2);
  if (!(await isTextModelSupported())) {
    throw new Error("This browser has no WebGPU.");
  }
  mermaid.initialize({ startOnLoad: false });
  const model = new BrowserTextModel("/textModelWorker.js", new URL("/", location.href).href);
  await model.load((loaded, total) => {
    document.title = `loading ${Math.floor((loaded / total) * 100)}%`;
  });
  for (const name of names) {
    const response = await fetch(`/cases/${name}`);
    if (!response.ok) throw new Error(`No cases ${name}.`);
    const cases: Case[] = await response.json();
    const results = [];
    for (const [i, c] of cases.entries()) {
      document.title = `${name} ${i + 1}/${cases.length}`;
      const started = performance.now();
      const result = await generateMermaid(model.complete, check, c.text, "auto", { maxRepairs });
      const seconds = Math.round((performance.now() - started) / 10) / 100;
      results.push({
        id: c.id,
        code: result.code,
        answers: result.attempts.map((a) => a.answer),
        firstTryValid: result.attempts[0].check.valid,
        seconds,
      });
      log(`${c.id}: ${result.valid ? "valid" : "INVALID"} attempts=${result.attempts.length} ${seconds}s`);
    }
    const saved = await fetch(`/answers/${name}`, {
      method: "POST",
      body: JSON.stringify({ name: `${TEXT_MODEL.name} (add-in, WebGPU)`, results }),
    });
    if (!saved.ok) throw new Error(`Could not save the answers: ${await saved.text()}`);
    log(`saved ${await saved.text()}`);
  }
  document.title = "done";
  log("done");
}

main().catch((e) => {
  document.title = "failed";
  log(`failed: ${e instanceof Error ? e.message : e}`);
});
