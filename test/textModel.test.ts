import { describe, expect, it, vi } from "vitest";
import {
  type AiTextKind,
  chatPrompt,
  type CodeCheck,
  extractCode,
  generateMermaid,
  isComplete,
  kindOf,
  matchesKind,
  tidy,
  tunedRequest,
} from "../src/core/textModel";
import { fixSpelling } from "../src/core/spelling";
import fixture from "./fixtures/textModel.json";

// The same cases run against the desktop app's C# (TextModelFixtureTests.cs).
describe("the shared cases (test/fixtures/textModel.json)", () => {
  it.each(fixture.extractCode)("extracts the code from %j", (answer, code) => {
    expect(extractCode(answer)).toBe(code);
  });

  it.each(fixture.isComplete)("tells whether %j has a closed block", (answer, complete) => {
    expect(isComplete(answer as string)).toBe(complete);
  });

  it.each(fixture.kindOf)("tells the kind of %j", (code, kind) => {
    expect(kindOf(code as string)).toBe(kind ?? undefined);
  });

  it.each(fixture.matchesKind)("matches %s with %s", (kind, type, matches) => {
    expect(matchesKind(kind as AiTextKind, type as string)).toBe(matches);
  });

  it.each(fixture.tidy)("tidies %j", (code, tidied) => {
    expect(tidy(code)).toBe(tidied);
  });

  it.each(fixture.spelling)("corrects the spelling from %j in %j", (text, code, fixed) => {
    expect(fixSpelling(text, code)).toBe(fixed);
  });

  it.each(fixture.tunedRequest)("asks for %s (%s) as in training", (text, kind, request) => {
    expect(tunedRequest(text, kind as AiTextKind)).toBe(request);
  });

  it.each(fixture.chatPrompt)("writes %j as ChatML without thinking", (request, prompt) => {
    expect(chatPrompt(request)).toBe(prompt);
  });
});

describe("generateMermaid", () => {
  const block = (code: string) => "```mermaid\n" + code + "\n```";
  const FLOW = "flowchart TD\n    A --> B";
  const SEQ = "sequenceDiagram\n    A->>B: hi";

  /** A model that gives the answers in turn, and a check that accepts flowcharts and sequences. */
  function setup(...answers: string[]) {
    const complete = vi.fn(async (_prompt: string, _options: { maxTokens: number; temperature: number }) => answers.shift()!);
    const check = vi.fn(async (code: string): Promise<CodeCheck> =>
      code.startsWith("flowchart") ? { valid: true, type: "flowchart-v2" }
        : code.startsWith("sequenceDiagram") ? { valid: true, type: "sequence" }
          : { valid: false, message: "Parse error" });
    return { complete, check };
  }

  it("returns the first valid answer, asked greedily", async () => {
    const { complete, check } = setup(block(FLOW));
    const result = await generateMermaid(complete, check, "  手順  ", "auto");

    expect(result).toEqual({ code: FLOW, valid: true, attempts: [{ answer: block(FLOW), code: FLOW, check: { valid: true, type: "flowchart-v2" } }] });
    expect(complete).toHaveBeenCalledWith(chatPrompt("手順"), { maxTokens: 768, temperature: 0 });
  });

  it("asks a model that chose a type and slipped for that type, then with chance", async () => {
    const { complete } = setup(block("flowchart TD\n    A -->"), block("flowchart TD\n    B -->"), block(FLOW));
    const check = vi.fn(async (code: string): Promise<CodeCheck> => (code === FLOW ? { valid: true, type: "flowchart" } : { valid: false, message: "x" }));

    const result = await generateMermaid(complete, check, "手順", "auto");
    expect(result.valid).toBe(true);
    expect(complete.mock.calls.map(([prompt, o]) => [prompt, o.temperature])).toEqual([
      [chatPrompt("手順"), 0],
      [chatPrompt("手順\n\n(Use a flowchart.)"), 0],
      [chatPrompt("手順\n\n(Use a flowchart.)"), 0.7],
    ]);
  });

  it("asks again with chance when the answer names no type", async () => {
    const { complete, check } = setup("no code here", block(FLOW));
    await generateMermaid(complete, check, "手順", "flowchart");

    expect(complete.mock.calls.map(([prompt, o]) => [prompt, o.temperature])).toEqual([
      [chatPrompt("手順\n\n(Use a flowchart.)"), 0],
      [chatPrompt("手順\n\n(Use a flowchart.)"), 0.7],
    ]);
  });

  it("treats a diagram of another type as an error", async () => {
    const { complete, check } = setup(block(SEQ), block(FLOW));
    const result = await generateMermaid(complete, check, "手順", "flowchart");

    expect(result.attempts[0].check).toEqual({ valid: false, type: "sequence", message: "The diagram is a sequence, not a flowchart." });
    expect(result.code).toBe(FLOW);
  });

  it("gives up after the repairs with the last code", async () => {
    const { complete, check } = setup(block("pie"), block("pie 2"), block("pie 3"), block(FLOW));
    const result = await generateMermaid(complete, check, "手順", "flowchart", { maxRepairs: 2 });

    expect(result).toMatchObject({ code: "pie 3", valid: false });
    expect(complete).toHaveBeenCalledTimes(3);
  });

  it("tidies the code before checking it", async () => {
    const { complete, check } = setup(block("sequenceDiagram\n    participant P asサーバー\n    P->>P: 記録\n    U->>P: hi"));
    const result = await generateMermaid(complete, check, "x", "sequence");

    expect(check).toHaveBeenCalledWith("sequenceDiagram\n    participant P as サーバー\n    U->>P: hi");
    expect(result.valid).toBe(true);
  });
});
