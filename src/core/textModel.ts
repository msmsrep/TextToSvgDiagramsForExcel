// Turning text into Mermaid code with the local model tuned for it (desktop
// design §14.5, §14.8): the add-in's port of the desktop app's
// TextToSvgDiagramsForExcel.Generation (MermaidPrompt, MermaidTidy and
// MermaidGenerator for a tuned model). Both read test/fixtures/textModel.json
// in their tests, so they stay the same. The model itself runs elsewhere
// (textModelWorker.ts in the add-in, ONNX Runtime GenAI in the desktop app).

import { fixSpelling } from "./spelling";

/** The kinds the model makes: auto picks one of the other three. */
export const AI_TEXT_KINDS = ["auto", "flowchart", "sequence", "gantt"] as const;
export type AiTextKind = (typeof AI_TEXT_KINDS)[number];
type DiagramKind = Exclude<AiTextKind, "auto">;

/** The request as in training: the text, and the type when one is asked for (MermaidPrompt.TunedMessages). */
export function tunedRequest(text: string, kind: AiTextKind): string {
  const suffix: Record<AiTextKind, string> = {
    auto: "",
    flowchart: "\n\n(Use a flowchart.)",
    sequence: "\n\n(Use a sequenceDiagram.)",
    gantt: "\n\n(Use a gantt chart.)",
  };
  return text + suffix[kind];
}

/** The conversation as ChatML with thinking turned off (Qwen3 and later; ChatFormat.ChatMlNoThinking). */
export function chatPrompt(request: string): string {
  return `<|im_start|>user\n${request}<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n`;
}

/** True once the answer has a closed code block, so generation can stop. */
export function isComplete(answer: string): boolean {
  const start = answer.indexOf("```");
  return start >= 0 && answer.indexOf("```", start + 3) > start;
}

const CODE_BLOCK = /```[a-zA-Z]*[^\S\n]*\n([\s\S]*?)```/;
const DIAGRAM_HEADER = /^(?:flowchart|graph|sequenceDiagram|gantt|classDiagram|stateDiagram|erDiagram|pie|mindmap|timeline)\b/m;

/** The Mermaid code in the answer: the first code block, or the text from a diagram keyword on. */
export function extractCode(answer: string): string {
  const block = CODE_BLOCK.exec(answer);
  if (block) {
    return block[1].trim();
  }
  // An unclosed block, as when generation hit the token limit.
  const open = answer.indexOf("```");
  if (open >= 0) {
    const newline = answer.indexOf("\n", open);
    return newline < 0 ? "" : answer.slice(newline + 1).trim();
  }
  const header = DIAGRAM_HEADER.exec(answer);
  return header ? answer.slice(header.index).trim() : answer.trim();
}

/** Whether mermaid's diagram type (from mermaid.parse) is the requested kind. */
export function matchesKind(kind: AiTextKind, diagramType: string | undefined): boolean {
  switch (kind) {
    case "flowchart":
      return diagramType === "flowchart" || diagramType === "flowchart-v2" || diagramType === "flowchart-elk";
    case "sequence":
      return diagramType === "sequence";
    case "gantt":
      return diagramType === "gantt";
    default:
      return true;
  }
}

/** The kind the code's first line names, or undefined. */
export function kindOf(code: string): DiagramKind | undefined {
  const first = code.replace(/^\s+/, "").split("\n")[0].trim();
  return first.startsWith("flowchart") || first.startsWith("graph")
    ? "flowchart"
    : first.startsWith("sequenceDiagram")
      ? "sequence"
      : first.startsWith("gantt")
        ? "gantt"
        : undefined;
}

// Only before a non-ASCII letter, so English names such as "assistant" are left alone.
const GLUED_AS = /^(\s*(?:participant|actor)\s+\S+)\s+as(?=[^\x00-\x7F])(.+)$/;
const DAY_ALONE = /^([^:]+:\s*(?:(?:crit|milestone|done|active),\s*)*[A-Za-z][A-Za-z0-9_]*,\s*\d{4}-\d{2}-\d{2})$/;
const SELF_MESSAGE = /^\s*([^\s:>-]+)\s*(?:-->>|->>|--x|-x|--\)|-\)|-->|->)\s*([^\s:]+)\s*:/;

/**
 * Fixed repairs of the model's code before it is checked: slips that have one
 * right reading and that mermaid rejects or reads into a wrong diagram (MermaidTidy).
 */
export function tidy(code: string): string {
  if (code.trim() === "") {
    return code;
  }
  let lines = code
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .filter((l) => l.length > 0);
  if (kindOf(code) === "sequence") {
    // `participant P asプリントサーバー`: mermaid reads the whole as a name, without the label.
    lines = lines.map((l) => l.replace(GLUED_AS, "$1 as $2"));
    // A message to oneself draws a loop that reads as noise in the app's diagrams.
    lines = lines.filter((l) => {
      const m = SELF_MESSAGE.exec(l);
      return !m || m[1] !== m[2];
    });
  }
  if (kindOf(code) === "gantt") {
    // `開業日 :d2, 2027-08-15`: a day without a length, which mermaid cannot draw.
    lines = lines.map((l) => l.replace(DAY_ALONE, "$1, 1d"));
  }
  return lines.join("\n");
}

/** mermaid.parse's verdict on code: the diagram type, or the error. */
export type CodeCheck = { valid: boolean; type?: string; message?: string };

/** One answer of the model and how it was judged. */
export type Attempt = { answer: string; code: string; check: CodeCheck };

export type GenerationResult = { code: string; valid: boolean; attempts: Attempt[] };

/** Runs the model on a prompt; temperature 0 is greedy. Stops at a closed code block. */
export type CompleteFn = (prompt: string, options: { maxTokens: number; temperature: number }) => Promise<string>;

export type GenerateOptions = {
  /** Answers longer than this are cut off (a diagram of about 40 nodes fits). */
  maxTokens?: number;
  /** How many times the model is asked again after an invalid answer. */
  maxRepairs?: number;
  /** The temperature of retries: without chance the model would repeat its answer. */
  retryTemperature?: number;
};

/**
 * Turns text into Mermaid code, checks it and on an error asks again
 * (MermaidGenerator with a tuned model): a model that chose the type itself is
 * asked once more for that type, without chance; otherwise it gets the same
 * request with some chance in its choice of words.
 */
export async function generateMermaid(
  complete: CompleteFn,
  check: (code: string) => Promise<CodeCheck>,
  text: string,
  kind: AiTextKind,
  { maxTokens = 768, maxRepairs = 2, retryTemperature = 0.7 }: GenerateOptions = {},
): Promise<GenerationResult> {
  const attempts: Attempt[] = [];
  let request = tunedRequest(text.trim(), kind);
  let temperature = 0;
  let typeAdded = false;
  for (;;) {
    const answer = await complete(chatPrompt(request), { maxTokens, temperature });
    const code = fixSpelling(text, tidy(extractCode(answer)));
    let result: CodeCheck = code.trim() === "" ? { valid: false, message: "The answer has no Mermaid code." } : await check(code);
    if (result.valid && !matchesKind(kind, result.type)) {
      result = { valid: false, type: result.type, message: `The diagram is a ${result.type}, not a ${kind}.` };
    }
    attempts.push({ answer, code, check: result });

    if (result.valid || attempts.length > maxRepairs) {
      return { code, valid: result.valid, attempts };
    }
    const chosen = kindOf(code);
    if (kind === "auto" && !typeAdded && chosen) {
      // The model picked a type and then slipped. Asked for that type, it is steadier.
      request = tunedRequest(text.trim(), chosen);
      typeAdded = true;
      temperature = 0;
    } else {
      temperature = retryTemperature;
    }
  }
}
