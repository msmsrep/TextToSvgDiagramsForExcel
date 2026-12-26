import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiagramItem } from "../src/taskpane/excelShapes";
import { TEMPLATES } from "../src/core/templates";
import { textToMermaid } from "../src/core/textToMermaid";
import { MESSAGES } from "../src/core/messages";

const m = vi.hoisted(() => ({
  listDiagrams: vi.fn(),
  onSheetActivated: vi.fn(),
  watchDiagramSelection: vi.fn(),
  isSvgInsertSupported: vi.fn(),
  insertImageShape: vi.fn(),
  insertSvgShape: vi.fn(),
  insertNativeShapes: vi.fn(),
  getDiagramWidth: vi.fn(),
  initMermaid: vi.fn(),
  renderMermaid: vi.fn(),
  getFlowchartData: vi.fn(),
  svgToRaster: vi.fn(),
  toOfficeSvg: vi.fn(),
  extractFlowchart: vi.fn(),
  readSelection: vi.fn(),
  parseMermaid: vi.fn(),
  isTextModelSupported: vi.fn(),
  modelDownloadState: vi.fn(),
  modelLoad: vi.fn(),
  modelComplete: vi.fn(),
  modelCancel: vi.fn(),
}));

vi.mock("../src/taskpane/excelShapes", () => ({
  listDiagrams: m.listDiagrams,
  onSheetActivated: m.onSheetActivated,
  watchDiagramSelection: m.watchDiagramSelection,
  isSvgInsertSupported: m.isSvgInsertSupported,
  insertImageShape: m.insertImageShape,
  insertSvgShape: m.insertSvgShape,
  insertNativeShapes: m.insertNativeShapes,
  getDiagramWidth: m.getDiagramWidth,
}));
vi.mock("../src/taskpane/excelTable", () => ({ readSelection: m.readSelection }));
vi.mock("../src/core/render", () => ({
  initMermaid: m.initMermaid,
  renderMermaid: m.renderMermaid,
  getFlowchartData: m.getFlowchartData,
  parseMermaid: m.parseMermaid,
}));
vi.mock("../src/taskpane/textModelClient", async (importOriginal) => {
  const { CanceledError, TextTooLongError } = await importOriginal<typeof import("../src/taskpane/textModelClient")>();
  return {
    CanceledError,
    TextTooLongError,
    isTextModelSupported: m.isTextModelSupported,
    textModelSize: () => 297_000_000,
    BrowserTextModel: class {
      downloadState = m.modelDownloadState;
      load = m.modelLoad;
      complete = m.modelComplete;
      cancel = m.modelCancel;
    },
  };
});
vi.mock("../src/core/officeSvg", () => ({ toOfficeSvg: m.toOfficeSvg }));
vi.mock("../src/core/flowchartModel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/core/flowchartModel")>()),
  extractFlowchart: m.extractFlowchart,
}));
vi.mock("../src/core/image", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/core/image")>()),
  svgToRaster: m.svgToRaster,
}));

const HTML = readFileSync(join(__dirname, "../src/taskpane/taskpane.html"), "utf8");
const INITIAL_CODE = `graph LR
    A[Start] --> B{Condition}
    B -->|Yes| C[Process A]
    B -->|No| D[Process B]
    C --> E[End]
    D --> E`;
const SVG = '<svg id="mermaid-graph" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><text>A</text></svg>';
const RASTER = { base64: "B64", width: 10, height: 10 };
const OFFICE_SVG = '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>';
const FLOW_DATA = { nodes: [{ id: "A", isGroup: false }], edges: [] };
const SHAPE_MODEL = { nodes: [], edges: [], labels: [] };
const DIAGRAMS: DiagramItem[] = [
  { id: "id-1", name: "Diagram 1", altTextDescription: "graph TD\nX-->Y" },
  { id: "id-2", name: "Diagram 2", altTextDescription: "pie\n\"a\": 1" },
];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const input = () => $<HTMLTextAreaElement>("mermaid-input");
const preview = () => $<HTMLDivElement>("preview");
const errorText = () => $<HTMLDivElement>("error").textContent;
const insertBtn = () => $<HTMLButtonElement>("insert-btn");
const downloadBtn = () => $<HTMLButtonElement>("download-btn");
const diagramSelect = () => $<HTMLSelectElement>("sheet-diagram-select");
const formatSelect = () => $<HTMLSelectElement>("format-select");
const loadConfirm = () => $<HTMLDivElement>("load-confirm");
const loadConfirmText = () => $<HTMLSpanElement>("load-confirm-text").textContent;
const replaceBtn = () => $<HTMLButtonElement>("load-confirm-replace");
const keepBtn = () => $<HTMLButtonElement>("load-confirm-keep");
const errorHighlightLine = () =>
  $<HTMLDivElement>("input-backdrop").querySelector(".error-line")?.textContent;
const optionLabels = () => Array.from(diagramSelect().options, (o) => [o.value, o.textContent]);

/** Lets pending promise chains (mocked async calls) settle. */
async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

function type(code: string) {
  input().value = code;
  input().dispatchEvent(new Event("input"));
}

function selectDiagram(id: string) {
  diagramSelect().value = id;
  diagramSelect().dispatchEvent(new Event("change"));
}

/** Selects a shape on the sheet through the handler last given to watchDiagramSelection. */
async function selectShape(id: string) {
  const handler = m.watchDiagramSelection.mock.lastCall![1] as (id: string) => void;
  handler(id);
  await flush();
}

/** Ribbon command handlers registered through Office.actions.associate, by name. */
let commands: Map<string, (event: { completed: () => void }) => Promise<void>>;
let showAsTaskpane: ReturnType<typeof vi.fn>;

/** Runs a ribbon command as Excel would and returns its event. */
async function runCommand(name: string) {
  const handler = commands.get(name);
  if (!handler) throw new Error(`No command ${name}`);
  const event = { completed: vi.fn() };
  await handler(event);
  await flush();
  return event;
}

function activateSheet() {
  (m.onSheetActivated.mock.calls[0][0] as () => void)();
}

function setFormat(format: "png" | "jpeg" | "svg" | "svg-office" | "shapes") {
  formatSelect().value = format;
  formatSelect().dispatchEvent(new Event("change"));
}

async function click(button: HTMLButtonElement) {
  button.click();
  await flush();
}

/** Loads taskpane.html and runs taskpane.ts as if Office had just become ready. */
async function start(displayLanguage = "en-US") {
  document.documentElement.innerHTML = HTML.replace(/^[\s\S]*?<html[^>]*>|<\/html>[\s\S]*$/g, "");
  vi.stubGlobal("Office", {
    onReady: (cb: () => void) => cb(),
    context: { displayLanguage },
    actions: { associate: (name: string, handler: never) => commands.set(name, handler) },
    addin: { showAsTaskpane },
  });
  vi.resetModules();
  await import("../src/taskpane/taskpane");
  await flush();
}

let downloads: Array<{ href: string; download: string }>;

beforeEach(() => {
  vi.useFakeTimers();
  for (const fn of Object.values(m)) fn.mockReset();
  m.listDiagrams.mockResolvedValue([]);
  m.onSheetActivated.mockResolvedValue(undefined);
  m.watchDiagramSelection.mockResolvedValue(undefined);
  m.isSvgInsertSupported.mockReturnValue(true);
  m.renderMermaid.mockResolvedValue(SVG);
  m.svgToRaster.mockResolvedValue(RASTER);
  m.insertImageShape.mockResolvedValue("new-id");
  m.insertSvgShape.mockResolvedValue("new-svg-id");
  m.insertNativeShapes.mockResolvedValue("new-group-id");
  // The 10px-wide test SVG is 7.5pt, so keeping the size means a scale of 1.
  m.getDiagramWidth.mockResolvedValue(7.5);
  m.toOfficeSvg.mockReturnValue(OFFICE_SVG);
  m.getFlowchartData.mockResolvedValue(FLOW_DATA);
  m.extractFlowchart.mockReturnValue(SHAPE_MODEL);
  // Without WebGPU, as in most tests: From text uses the rules.
  m.isTextModelSupported.mockResolvedValue(false);
  localStorage.clear();

  downloads = [];
  commands = new Map();
  showAsTaskpane = vi.fn().mockResolvedValue(undefined);
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push({ href: this.href, download: this.download });
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("startup", () => {
  it("initializes mermaid and renders the sample code", async () => {
    await start();

    expect(m.initMermaid).toHaveBeenCalledOnce();
    expect(m.initMermaid.mock.invocationCallOrder[0]).toBeLessThan(
      m.renderMermaid.mock.invocationCallOrder[0],
    );
    expect(m.renderMermaid).toHaveBeenCalledWith(INITIAL_CODE);
    expect(preview().querySelector("svg")).not.toBeNull();
    expect(insertBtn().disabled).toBe(false);
    expect(downloadBtn().disabled).toBe(false);
    expect(errorText()).toBe("");
  });

  it("loads the sheet diagram list and listens for sheet activation", async () => {
    m.listDiagrams.mockResolvedValue(DIAGRAMS);
    await start();

    expect(optionLabels()).toEqual([
      ["", "(No diagram selected)"],
      ["id-1", "Diagram 1"],
      ["id-2", "Diagram 2"],
    ]);
    expect(diagramSelect().value).toBe("");
    expect(m.onSheetActivated).toHaveBeenCalledOnce();
  });

  it("keeps working when registering the sheet activation handler fails", async () => {
    m.onSheetActivated.mockRejectedValue(new Error("no events"));
    await start();
    expect(errorText()).toBe("");
    expect(insertBtn().disabled).toBe(false);
  });
});

describe("preview", () => {
  beforeEach(start);

  it("renders 250ms after the last input", async () => {
    m.renderMermaid.mockClear();
    type("graph TD\nA");
    await vi.advanceTimersByTimeAsync(200);
    type("graph TD\nA-->B");
    await vi.advanceTimersByTimeAsync(249);
    expect(m.renderMermaid).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(m.renderMermaid).toHaveBeenCalledOnce();
    expect(m.renderMermaid).toHaveBeenCalledWith("graph TD\nA-->B");
  });

  it("trims the code before rendering", async () => {
    type("\n  pie  \n");
    await vi.advanceTimersByTimeAsync(250);
    expect(m.renderMermaid).toHaveBeenLastCalledWith("pie");
  });

  it("shows the hint and disables the actions when the input is empty", async () => {
    m.renderMermaid.mockClear();
    type("   \n ");
    await vi.advanceTimersByTimeAsync(250);

    expect(m.renderMermaid).not.toHaveBeenCalled();
    expect(preview().textContent).toBe("Type Mermaid code, or start from Diagrams > Template on the ribbon");
    expect(insertBtn().disabled).toBe(true);
    expect(downloadBtn().disabled).toBe(true);
  });

  it("shows render errors, clears the preview and keeps the actions disabled", async () => {
    m.renderMermaid.mockRejectedValue(new Error("Parse error"));
    type("bad");
    await vi.advanceTimersByTimeAsync(250);

    expect(errorText()).toBe("Render error: Parse error");
    expect(preview().innerHTML).toBe("");
    expect(insertBtn().disabled).toBe(true);
    expect(downloadBtn().disabled).toBe(true);
  });

  it("highlights the error line and offers to go to it", async () => {
    m.renderMermaid.mockRejectedValue(new Error("Parse error on line 2:\n...\nExpecting 'ID'"));
    type("\ngraph TD\n%% note\nA--> -->");
    await vi.advanceTimersByTimeAsync(250);

    expect(errorHighlightLine()).toBe("A--> -->");
    const goTo = $<HTMLDivElement>("error").querySelector("button")!;
    expect(goTo.textContent).toBe("Go to line 4");
    goTo.click();
    expect(input().selectionStart).toBe(18);
  });

  it("does not highlight errors without a line", async () => {
    m.renderMermaid.mockRejectedValue(new Error("No diagram type detected"));
    type("bad");
    await vi.advanceTimersByTimeAsync(250);
    expect(errorHighlightLine()).toBeUndefined();
    expect($<HTMLDivElement>("error").querySelector("button")).toBeNull();
  });

  it.each([
    ["a successful render", "graph TD\nA-->B"],
    ["emptying the input", ""],
  ])("clears the error highlight on %s", async (_, code) => {
    m.renderMermaid.mockRejectedValueOnce(new Error("Parse error on line 1:"));
    type("bad");
    await vi.advanceTimersByTimeAsync(250);
    expect(errorHighlightLine()).toBe("bad");

    type(code);
    await vi.advanceTimersByTimeAsync(250);
    expect(errorHighlightLine()).toBeUndefined();
  });

  it("clears the previous error on the next render", async () => {
    m.renderMermaid.mockRejectedValueOnce("oops");
    type("bad");
    await vi.advanceTimersByTimeAsync(250);
    expect(errorText()).toBe("Render error: oops");

    type("good");
    await vi.advanceTimersByTimeAsync(250);
    expect(errorText()).toBe("");
    expect(insertBtn().disabled).toBe(false);
  });

  it("disables the actions while a render is in progress", async () => {
    const pending = deferred<string>();
    m.renderMermaid.mockReturnValue(pending.promise);
    type("graph TD\nA-->B");
    await vi.advanceTimersByTimeAsync(250);
    expect(insertBtn().disabled).toBe(true);

    pending.resolve(SVG);
    await flush();
    expect(insertBtn().disabled).toBe(false);
  });

  it("disables the actions as soon as the input changes", async () => {
    expect(insertBtn().disabled).toBe(false);
    type("graph TD\nA-->B");
    expect(insertBtn().disabled).toBe(true);
    expect(downloadBtn().disabled).toBe(true);

    await vi.advanceTimersByTimeAsync(250);
    expect(insertBtn().disabled).toBe(false);
  });

  it("discards a render in progress when the input changes", async () => {
    const pending = deferred<string>();
    m.renderMermaid.mockReturnValueOnce(pending.promise);
    type("old");
    await vi.advanceTimersByTimeAsync(250);
    type("newer");
    pending.resolve("<svg><text>old</text></svg>");
    await flush();

    expect(preview().textContent).not.toBe("old");
    expect(insertBtn().disabled).toBe(true);
  });

  it("discards a stale render result that finishes after a newer one", async () => {
    const first = deferred<string>();
    m.renderMermaid.mockReturnValueOnce(first.promise).mockResolvedValueOnce("<svg><text>new</text></svg>");

    type("old");
    await vi.advanceTimersByTimeAsync(250);
    type("new");
    await vi.advanceTimersByTimeAsync(250);
    first.resolve("<svg><text>old</text></svg>");
    await flush();

    expect(preview().textContent).toBe("new");
  });

  it("discards a stale render error", async () => {
    const first = deferred<string>();
    m.renderMermaid.mockReturnValueOnce(first.promise).mockResolvedValueOnce(SVG);

    type("old");
    await vi.advanceTimersByTimeAsync(250);
    type("new");
    await vi.advanceTimersByTimeAsync(250);
    first.reject(new Error("late failure"));
    await flush();

    expect(errorText()).toBe("");
    expect(preview().querySelector("svg")).not.toBeNull();
  });

  it("discards a pending render when the input is cleared", async () => {
    const first = deferred<string>();
    m.renderMermaid.mockReturnValueOnce(first.promise);

    type("old");
    await vi.advanceTimersByTimeAsync(250);
    type("");
    await vi.advanceTimersByTimeAsync(250);
    first.resolve(SVG);
    await flush();

    expect(preview().textContent).toBe("Type Mermaid code, or start from Diagrams > Template on the ribbon");
    expect(insertBtn().disabled).toBe(true);
  });
});

describe("sheet diagram dropdown", () => {
  beforeEach(async () => {
    m.listDiagrams.mockResolvedValue(DIAGRAMS);
    await start();
  });

  it("loads the selected diagram's code into the input and renders it immediately", async () => {
    m.renderMermaid.mockClear();
    selectDiagram("id-2");
    await flush();

    expect(input().value).toBe("pie\n\"a\": 1");
    expect(m.renderMermaid).toHaveBeenCalledWith("pie\n\"a\": 1");
  });

  it("leaves the input alone when '(No diagram selected)' is chosen", async () => {
    selectDiagram("id-1");
    await flush();
    m.renderMermaid.mockClear();
    input().value = "edited";

    selectDiagram("");
    await flush();
    expect(input().value).toBe("edited");
    expect(m.renderMermaid).not.toHaveBeenCalled();
  });

  it("reloads the list on focus, keeping the selection when it still exists", async () => {
    selectDiagram("id-2");
    await flush();
    m.listDiagrams.mockResolvedValue([
      DIAGRAMS[1],
      { id: "id-3", name: "Diagram 3", altTextDescription: "" },
    ]);

    diagramSelect().dispatchEvent(new Event("focus"));
    await flush();

    expect(optionLabels()).toEqual([
      ["", "(No diagram selected)"],
      ["id-2", "Diagram 2"],
      ["id-3", "Diagram 3"],
    ]);
    expect(diagramSelect().value).toBe("id-2");
  });

  it("falls back to '(No diagram selected)' when the selected diagram is gone", async () => {
    selectDiagram("id-1");
    await flush();
    m.listDiagrams.mockResolvedValue([DIAGRAMS[1]]);

    diagramSelect().dispatchEvent(new Event("focus"));
    await flush();
    expect(diagramSelect().value).toBe("");
  });

  it("empties the list without showing an error when loading fails", async () => {
    m.listDiagrams.mockRejectedValue(new Error("Excel busy"));

    diagramSelect().dispatchEvent(new Event("focus"));
    await flush();
    expect(optionLabels()).toEqual([["", "(No diagram selected)"]]);
    expect(errorText()).toBe("");
  });

  it("keeps the current diagram when loading the list fails", async () => {
    selectDiagram("id-1");
    await flush();
    m.listDiagrams.mockRejectedValue(new Error("Excel busy"));

    diagramSelect().dispatchEvent(new Event("focus"));
    await flush();
    expect(diagramSelect().value).toBe("id-1");

    activateSheet();
    await flush();
    expect(optionLabels()).toEqual([["", "(No diagram selected)"]]);
  });

  it("reloads the list without a selection when another sheet is activated", async () => {
    selectDiagram("id-1");
    await flush();
    m.listDiagrams.mockResolvedValue([{ id: "id-9", name: "Other sheet", altTextDescription: "pie" }]);

    activateSheet();
    await flush();
    expect(optionLabels()).toEqual([["", "(No diagram selected)"], ["id-9", "Other sheet"]]);
    expect(diagramSelect().value).toBe("");
    expect(m.watchDiagramSelection).toHaveBeenLastCalledWith(["id-9"], expect.any(Function));
  });

  it("asks before replacing unsaved code and keeps the current diagram until confirmed", async () => {
    selectDiagram("id-1");
    await flush();
    type("graph TD\nX-->Z");
    selectDiagram("id-2");
    await flush();

    expect(loadConfirm().hidden).toBe(false);
    expect(diagramSelect().value).toBe("id-1");
    expect(input().value).toBe("graph TD\nX-->Z");

    await click(replaceBtn());
    expect(loadConfirm().hidden).toBe(true);
    expect(diagramSelect().value).toBe("id-2");
    expect(input().value).toBe("pie\n\"a\": 1");
  });
});

describe("selecting a diagram on the sheet", () => {
  beforeEach(async () => {
    m.listDiagrams.mockResolvedValue(DIAGRAMS);
    await start();
  });

  it("watches the listed diagrams", () => {
    expect(m.watchDiagramSelection).toHaveBeenCalledWith(["id-1", "id-2"], expect.any(Function));
  });

  it("re-watches the diagrams whenever the list is reloaded", async () => {
    m.listDiagrams.mockResolvedValue([DIAGRAMS[1]]);
    diagramSelect().dispatchEvent(new Event("focus"));
    await flush();
    expect(m.watchDiagramSelection).toHaveBeenLastCalledWith(["id-2"], expect.any(Function));
  });

  it("loads the selected diagram when the editor has no unsaved code", async () => {
    m.renderMermaid.mockClear();
    await selectShape("id-2");

    expect(loadConfirm().hidden).toBe(true);
    expect(diagramSelect().value).toBe("id-2");
    expect(input().value).toBe("pie\n\"a\": 1");
    expect(m.renderMermaid).toHaveBeenCalledWith("pie\n\"a\": 1");
  });

  it("loads another diagram without asking after loading one", async () => {
    await selectShape("id-1");
    await selectShape("id-2");
    expect(loadConfirm().hidden).toBe(true);
    expect(input().value).toBe("pie\n\"a\": 1");
  });

  it("loads without asking when the editor is empty", async () => {
    type("");
    await selectShape("id-1");
    expect(loadConfirm().hidden).toBe(true);
    expect(input().value).toBe("graph TD\nX-->Y");
  });

  it("asks before replacing unsaved code", async () => {
    type("edited");
    await selectShape("id-1");

    expect(loadConfirm().hidden).toBe(false);
    expect(loadConfirmText()).toContain('"Diagram 1"');
    expect(input().value).toBe("edited");
    expect(diagramSelect().value).toBe("");
  });

  it("loads the diagram when Replace is clicked", async () => {
    type("edited");
    await selectShape("id-1");
    await click(replaceBtn());

    expect(loadConfirm().hidden).toBe(true);
    expect(input().value).toBe("graph TD\nX-->Y");
    expect(diagramSelect().value).toBe("id-1");
    await click(insertBtn());
    expect(m.insertImageShape).toHaveBeenCalledWith(RASTER, "graph TD\nX-->Y", "id-1");
  });

  it("keeps the code and the current diagram when Keep is clicked", async () => {
    type("edited");
    await vi.advanceTimersByTimeAsync(250);
    await selectShape("id-1");
    await click(keepBtn());

    expect(loadConfirm().hidden).toBe(true);
    expect(input().value).toBe("edited");
    expect(diagramSelect().value).toBe("");
    await click(insertBtn());
    expect(m.insertImageShape).toHaveBeenCalledWith(RASTER, "edited", undefined);
  });

  it("asks about the last selected diagram when several are selected", async () => {
    type("edited");
    await selectShape("id-1");
    await selectShape("id-2");
    await click(replaceBtn());
    expect(input().value).toBe("pie\n\"a\": 1");
  });

  it("keeps edits when the diagram being edited is selected", async () => {
    await selectShape("id-1");
    type("graph TD\nX-->Z");
    await selectShape("id-1");

    expect(loadConfirm().hidden).toBe(true);
    expect(input().value).toBe("graph TD\nX-->Z");
  });

  it("cancels the question when the diagram being edited is selected again", async () => {
    await selectShape("id-1");
    type("graph TD\nX-->Z");
    await selectShape("id-2");
    await selectShape("id-1");
    expect(loadConfirm().hidden).toBe(true);
    expect(input().value).toBe("graph TD\nX-->Z");
  });

  it("does not ask when the editor already holds the diagram's code", async () => {
    type("graph TD\nX-->Y");
    await selectShape("id-1");
    expect(loadConfirm().hidden).toBe(true);
    expect(diagramSelect().value).toBe("id-1");
  });

  it("does not ask after the code was inserted", async () => {
    type("graph TD\nA-->B");
    await vi.advanceTimersByTimeAsync(250);
    await click(insertBtn());
    await selectShape("id-1");
    expect(loadConfirm().hidden).toBe(true);
    expect(input().value).toBe("graph TD\nX-->Y");
  });

  it("asks before replacing generated code", async () => {
    m.readSelection.mockResolvedValue({
      values: [["A", "B"]], text: [["A", "B"]], numberFormat: [["General", "General"]], firstRow: 1,
    });
    await runCommand("cellsAuto");
    await selectShape("id-1");
    expect(loadConfirm().hidden).toBe(false);
  });

  it("cancels a pending render of typed code when loading", async () => {
    type("typed");
    await selectShape("id-1");
    await click(replaceBtn());
    m.renderMermaid.mockClear();
    await vi.advanceTimersByTimeAsync(250);
    expect(m.renderMermaid).not.toHaveBeenCalled();
  });

  it("hides the question when another sheet is activated", async () => {
    type("edited");
    await selectShape("id-1");
    activateSheet();
    expect(loadConfirm().hidden).toBe(true);
  });

  it("ignores shapes that are not in the list", async () => {
    await selectShape("unknown");
    expect(diagramSelect().value).toBe("");
    expect(loadConfirm().hidden).toBe(true);
  });

  it("keeps working when watching the diagrams fails", async () => {
    m.watchDiagramSelection.mockRejectedValue(new Error("no events"));
    await start();
    expect(optionLabels()).toHaveLength(3);
    expect(errorText()).toBe("");
  });
});

describe("template (ribbon)", () => {
  const SEQUENCE = TEMPLATES.find((t) => t.id === "sequence")!;

  beforeEach(async () => {
    m.listDiagrams.mockResolvedValue(DIAGRAMS);
    await start();
  });

  it("puts the chosen template in the input and renders it immediately", async () => {
    m.renderMermaid.mockClear();
    await runCommand("templateSequence");

    expect(input().value).toBe(SEQUENCE.code);
    expect(m.renderMermaid).toHaveBeenCalledOnce();
    expect(m.renderMermaid).toHaveBeenCalledWith(SEQUENCE.code);
    expect(insertBtn().disabled).toBe(false);
  });

  it("clears the sheet diagram selection so the code is inserted as a new diagram", async () => {
    selectDiagram("id-1");
    await flush();
    await runCommand("templateSequence");

    expect(diagramSelect().value).toBe("");
    await click(insertBtn());
    expect(m.insertImageShape).toHaveBeenCalledWith(RASTER, SEQUENCE.code, undefined);
  });

  it("asks before replacing the template code", async () => {
    await runCommand("templateFlowchart");
    await selectShape("id-1");
    expect(loadConfirm().hidden).toBe(false);
  });

  it("cancels a pending render of typed code", async () => {
    type("typed");
    await runCommand("templateFlowchart");
    m.renderMermaid.mockClear();
    await vi.advanceTimersByTimeAsync(250);
    expect(m.renderMermaid).not.toHaveBeenCalled();
  });
});

describe("code from selected cells (ribbon)", () => {
  const TABLE = { values: [["A", "B"]], text: [["A", "B"]], numberFormat: [["General", "General"]], firstRow: 1 };
  const CODE = 'graph TD\n    n1["A"] --> n2["B"]';

  beforeEach(async () => {
    m.listDiagrams.mockResolvedValue(DIAGRAMS);
    m.readSelection.mockResolvedValue(TABLE);
    await start();
  });

  it("puts the generated code in the input and renders it immediately", async () => {
    m.renderMermaid.mockClear();
    await runCommand("cellsAuto");

    expect(input().value).toBe(CODE);
    expect(m.renderMermaid).toHaveBeenCalledOnce();
    expect(m.renderMermaid).toHaveBeenCalledWith(CODE);
    expect(insertBtn().disabled).toBe(false);
  });

  it("generates the chosen diagram type", async () => {
    m.readSelection.mockResolvedValue({ ...TABLE, values: [["Item", "Value"], ["A", 3]] });
    await runCommand("cellsPie");
    expect(input().value).toBe('pie\n    "A" : 3');
  });

  it("clears the sheet diagram selection so the code is inserted as a new diagram", async () => {
    selectDiagram("id-1");
    await flush();
    await runCommand("cellsAuto");

    expect(diagramSelect().value).toBe("");
    await click(insertBtn());
    expect(m.insertImageShape).toHaveBeenCalledWith(RASTER, CODE, undefined);
  });

  it("cancels a pending render of typed code", async () => {
    type("typed");
    await runCommand("cellsAuto");
    m.renderMermaid.mockClear();
    await vi.advanceTimersByTimeAsync(250);
    expect(m.renderMermaid).not.toHaveBeenCalled();
  });

  it("reports read failures and leaves the input alone", async () => {
    m.readSelection.mockRejectedValue(new Error("Select a cell range on the sheet."));
    type("mine");
    await runCommand("cellsAuto");

    expect(errorText()).toBe("Generate error: Select a cell range on the sheet.");
    expect(input().value).toBe("mine");
  });
});

describe("diagram from text (ribbon)", () => {
  const panel = () => $<HTMLElement>("from-text");
  const textInput = () => $<HTMLTextAreaElement>("from-text-input");
  const kindSelect = () => $<HTMLSelectElement>("from-text-kind");
  const createBtn = () => $<HTMLButtonElement>("from-text-create");

  function typeText(text: string) {
    textInput().value = text;
    textInput().dispatchEvent(new Event("input"));
  }

  function pressKey(key: string, init: KeyboardEventInit = {}) {
    textInput().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  }

  beforeEach(async () => {
    m.listDiagrams.mockResolvedValue(DIAGRAMS);
    await start();
  });

  it("is hidden until the ribbon command shows it, with the text box focused", async () => {
    expect(panel().hidden).toBe(true);
    await runCommand("fromText");

    expect(panel().hidden).toBe(false);
    expect(document.activeElement).toBe(textInput());
    expect(showAsTaskpane).toHaveBeenCalled();
  });

  it("enables Create only when there is text", async () => {
    await runCommand("fromText");
    expect(createBtn().disabled).toBe(true);
    typeText("  ");
    expect(createBtn().disabled).toBe(true);
    typeText("A -> B");
    expect(createBtn().disabled).toBe(false);
  });

  it("puts the code for the text in the input as a new diagram, renders it and closes", async () => {
    selectDiagram("id-1");
    await flush();
    await runCommand("fromText");
    typeText("Order -> Pay -> Ship");
    m.renderMermaid.mockClear();
    await click(createBtn());

    const code = textToMermaid("Order -> Pay -> Ship");
    expect(input().value).toBe(code);
    expect(m.renderMermaid).toHaveBeenCalledWith(code);
    expect(diagramSelect().value).toBe("");
    expect(panel().hidden).toBe(true);
  });

  it("makes the chosen diagram type", async () => {
    await runCommand("fromText");
    typeText("Client -> Server: request");
    kindSelect().value = "sequence";
    await click(createBtn());

    expect(input().value).toBe(textToMermaid("Client -> Server: request", "sequence"));
  });

  it("creates with Ctrl+Enter and closes with Escape", async () => {
    await runCommand("fromText");
    typeText("A -> B");
    pressKey("Enter", { ctrlKey: true });
    await flush();
    expect(input().value).toBe(textToMermaid("A -> B"));
    expect(panel().hidden).toBe(true);

    await runCommand("fromText");
    pressKey("Escape");
    expect(panel().hidden).toBe(true);
  });

  it("keeps the text for the next time", async () => {
    await runCommand("fromText");
    typeText("A -> B");
    await click(createBtn());
    await runCommand("fromText");

    expect(textInput().value).toBe("A -> B");
  });

  it("reports text it cannot turn into the chosen type and leaves the code alone", async () => {
    type("mine");
    await runCommand("fromText");
    typeText("just a sentence");
    kindSelect().value = "sequence";
    await click(createBtn());

    expect(errorText()).toMatch(/^Generate error: Line 1: /);
    expect(input().value).toBe("mine");
    expect(panel().hidden).toBe(false);
  });
});

describe("diagram from text with AI", () => {
  const panel = () => $<HTMLElement>("from-text");
  const textInput = () => $<HTMLTextAreaElement>("from-text-input");
  const kindSelect = () => $<HTMLSelectElement>("from-text-kind");
  const createBtn = () => $<HTMLButtonElement>("from-text-create");
  const aiOption = () => $<HTMLElement>("from-text-ai-option");
  const aiBox = () => $<HTMLInputElement>("from-text-ai");
  const status = () => $<HTMLElement>("from-text-status");
  const statusText = () => $<HTMLElement>("from-text-status-text").textContent;
  const downloadBtn = () => $<HTMLButtonElement>("from-text-download");
  const cancelBtn = () => $<HTMLButtonElement>("from-text-cancel");
  const ganttOption = () => kindSelect().querySelector<HTMLOptionElement>('option[value="gantt"]')!;
  const FLOW = "flowchart TD\n    A --> B";
  const block = (code: string) => "```mermaid\n" + code + "\n```";

  function typeText(text: string) {
    textInput().value = text;
    textInput().dispatchEvent(new Event("input"));
  }

  beforeEach(() => {
    m.isTextModelSupported.mockResolvedValue(true);
    m.modelDownloadState.mockResolvedValue("downloaded");
    m.modelLoad.mockResolvedValue(undefined);
    m.modelComplete.mockResolvedValue(block(FLOW));
    m.parseMermaid.mockResolvedValue("flowchart-v2");
  });

  it("is offered, on by default, only where the model can run", async () => {
    m.isTextModelSupported.mockResolvedValue(false);
    await start();
    expect(aiOption().hidden).toBe(true);
    expect(ganttOption().hidden).toBe(true);

    m.isTextModelSupported.mockResolvedValue(true);
    await start();
    expect(aiOption().hidden).toBe(false);
    expect(aiBox().checked).toBe(true);
    expect(ganttOption().hidden).toBe(false);
    expect($("from-text-hint").textContent).toBe(MESSAGES.en.fromTextHintAi);
  });

  it("remembers turning it off, which brings back the rules and their kinds", async () => {
    await start();
    await runCommand("fromText");
    kindSelect().value = "gantt";
    aiBox().checked = false;
    aiBox().dispatchEvent(new Event("change"));

    expect(ganttOption().hidden).toBe(true);
    expect(kindSelect().value).toBe("auto");
    expect($("from-text-hint").textContent).toBe(MESSAGES.en.fromTextHint);

    await start();
    expect(aiBox().checked).toBe(false);
    typeText("A -> B");
    await click(createBtn());
    expect(m.modelComplete).not.toHaveBeenCalled();
    expect(input().value).toBe(textToMermaid("A -> B"));
  });

  it("puts the model's code in the input as a new diagram and closes", async () => {
    await start();
    await runCommand("fromText");
    typeText("注文を受けて発送する");
    kindSelect().value = "gantt";
    m.parseMermaid.mockResolvedValue("gantt");
    m.modelComplete.mockResolvedValue(block("gantt\n    a :2026-01-01, 1d"));
    await click(createBtn());

    expect(m.modelComplete).toHaveBeenCalledWith(
      expect.stringContaining("注文を受けて発送する\n\n(Use a gantt chart.)"),
      { maxTokens: 768, temperature: 0 },
    );
    expect(input().value).toBe("gantt\n    a :2026-01-01, 1d");
    expect(m.renderMermaid).toHaveBeenLastCalledWith("gantt\n    a :2026-01-01, 1d");
    expect(panel().hidden).toBe(true);
    expect(status().hidden).toBe(true);
  });

  it("asks before the first download and downloads only when told to", async () => {
    m.modelDownloadState.mockResolvedValue("missing");
    await start();
    await runCommand("fromText");
    typeText("A then B");
    await click(createBtn());

    expect(statusText()).toBe(MESSAGES.en.aiDownloadConfirm.replace("{size}", "297"));
    expect(downloadBtn().hidden).toBe(false);
    expect(m.modelLoad).not.toHaveBeenCalled();

    m.modelLoad.mockImplementation(async (onProgress: (l: number, t: number) => void) => onProgress(50, 200));
    await click(downloadBtn());
    expect(m.modelLoad).toHaveBeenCalled();
    expect(input().value).toBe(FLOW);
  });

  it("says that a new model replaces the old one before downloading it", async () => {
    m.modelDownloadState.mockResolvedValue("outdated");
    await start();
    await runCommand("fromText");
    typeText("A then B");
    await click(createBtn());

    expect(statusText()).toBe(MESSAGES.en.aiUpdateConfirm.replace("{size}", "297"));
    expect(downloadBtn().hidden).toBe(false);
    expect(m.modelLoad).not.toHaveBeenCalled();

    await click(downloadBtn());
    expect(m.modelLoad).toHaveBeenCalled();
    expect(input().value).toBe(FLOW);
  });

  it("shows the progress, keeps the text as it is meanwhile and can be canceled", async () => {
    await start();
    await runCommand("fromText");
    typeText("A then B");
    let reject!: (e: Error) => void;
    m.modelLoad.mockImplementation((onProgress: (l: number, t: number) => void) => {
      onProgress(1, 4);
      return new Promise((_, r) => (reject = r));
    });
    m.modelCancel.mockImplementation(async () => {
      const { CanceledError } = await import("../src/taskpane/textModelClient");
      reject(new CanceledError());
    });
    type("mine");
    void click(createBtn());
    await flush();

    expect(statusText()).toBe(MESSAGES.en.aiDownloading.replace("{percent}", "25"));
    expect(cancelBtn().hidden).toBe(false);
    expect(textInput().readOnly).toBe(true);
    expect(createBtn().disabled).toBe(true);

    await click(cancelBtn());
    await flush();
    expect(status().hidden).toBe(true);
    expect(textInput().readOnly).toBe(false);
    expect(createBtn().disabled).toBe(false);
    expect(input().value).toBe("mine");
    expect(panel().hidden).toBe(false);
  });

  it("puts in code mermaid cannot read, so the editor shows the error", async () => {
    await start();
    await runCommand("fromText");
    typeText("A then B");
    m.parseMermaid.mockRejectedValue(new Error("Parse error"));
    m.modelComplete.mockResolvedValue(block("flowchart TD\n    A -->"));
    await click(createBtn());

    expect(m.modelComplete).toHaveBeenCalledTimes(3);
    expect(input().value).toBe("flowchart TD\n    A -->");
    expect(panel().hidden).toBe(true);
  });

  it("reports a failure of the model and keeps the panel", async () => {
    await start();
    await runCommand("fromText");
    typeText("A then B");
    m.modelLoad.mockRejectedValue(new Error("no available backend"));
    type("mine");
    await click(createBtn());

    expect(statusText()).toBe(MESSAGES.en.aiError.replace("{message}", "no available backend"));
    expect(status().classList.contains("error")).toBe(true);
    expect(input().value).toBe("mine");
    expect(panel().hidden).toBe(false);
  });

  it.each(["from-text-cancel", "from-text-close"])("keeps the editor when %s is pressed while the answer is checked", async (button) => {
    await start();
    await runCommand("fromText");
    typeText("A then B");
    type("mine");
    const check = deferred<string>();
    m.parseMermaid.mockReturnValue(check.promise);
    await click(createBtn());
    await click($<HTMLButtonElement>(button));
    check.resolve("flowchart-v2");
    await flush();

    expect(input().value).toBe("mine");
    expect(m.modelComplete).toHaveBeenCalledTimes(1);
    expect(status().hidden).toBe(true);
    expect(createBtn().disabled).toBe(false);
  });

  it("asks before replacing code written while the AI worked", async () => {
    await start();
    await runCommand("fromText");
    typeText("A then B");
    const answer = deferred<string>();
    m.modelComplete.mockReturnValue(answer.promise);
    await click(createBtn());
    type("mine");
    answer.resolve(block(FLOW));
    await flush();

    expect(input().value).toBe("mine");
    expect(statusText()).toBe(MESSAGES.en.aiEditorChanged);
    await click($<HTMLButtonElement>("from-text-replace"));
    expect(input().value).toBe(FLOW);
    expect(panel().hidden).toBe(true);
    expect(status().hidden).toBe(true);
  });

  it("does not download for a text emptied after the question", async () => {
    m.modelDownloadState.mockResolvedValue("missing");
    await start();
    await runCommand("fromText");
    typeText("A then B");
    await click(createBtn());
    expect(downloadBtn().disabled).toBe(false);
    typeText(" ");
    expect(downloadBtn().disabled).toBe(true);
  });

  it("tells when the text is too long", async () => {
    const { TextTooLongError } = await import("../src/taskpane/textModelClient");
    await start();
    await runCommand("fromText");
    typeText("A then B");
    m.modelComplete.mockRejectedValue(new TextTooLongError("5000 tokens"));
    await click(createBtn());
    expect(statusText()).toBe(MESSAGES.en.aiTextTooLong);
  });

  it("works where the browser blocks local storage", async () => {
    const blocked = () => { throw new DOMException("denied", "SecurityError"); };
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked });
    try {
      await start();
      expect(aiBox().checked).toBe(true);
      aiBox().checked = false;
      aiBox().dispatchEvent(new Event("change"));
      expect($("from-text-hint").textContent).toBe(MESSAGES.en.fromTextHint);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("stops the model when the panel is closed", async () => {
    await start();
    await runCommand("fromText");
    typeText("A then B");
    m.modelLoad.mockReturnValue(new Promise(() => {}));
    void click(createBtn());
    await flush();
    $<HTMLButtonElement>("from-text-close").click();

    expect(m.modelCancel).toHaveBeenCalled();
    expect(panel().hidden).toBe(true);
  });
});

describe("insert", () => {
  beforeEach(async () => {
    m.listDiagrams.mockResolvedValue(DIAGRAMS);
    await start();
  });

  it.each(["png", "jpeg"] as const)("inserts a %s image of the preview with the trimmed code", async (format) => {
    setFormat(format);
    input().value = "  graph TD\nA-->B \n";
    await click(insertBtn());

    expect(m.svgToRaster).toHaveBeenCalledWith(preview().querySelector("svg"), format, 1);
    expect(m.insertImageShape).toHaveBeenCalledWith(RASTER, "graph TD\nA-->B", undefined);
    expect(m.insertSvgShape).not.toHaveBeenCalled();
    expect(errorText()).toBe("");
  });

  it("replaces the selected sheet diagram", async () => {
    selectDiagram("id-1");
    await flush();
    await click(insertBtn());

    expect(m.insertImageShape).toHaveBeenCalledWith(RASTER, "graph TD\nX-->Y", "id-1");
  });

  it("reloads the list and selects the inserted shape", async () => {
    m.listDiagrams.mockResolvedValue([...DIAGRAMS, { id: "new-id", name: "New", altTextDescription: "" }]);
    await click(insertBtn());

    expect(diagramSelect().value).toBe("new-id");
  });

  it("replaces the inserted shape next even when the list cannot be reloaded", async () => {
    selectDiagram("id-1");
    await flush();
    m.listDiagrams.mockRejectedValue(new Error("Excel busy"));
    await click(insertBtn());
    const inserted = diagramSelect().value;
    expect(inserted).not.toBe("");
    expect(inserted).not.toBe("id-1");

    await click(insertBtn());
    expect(m.insertImageShape).toHaveBeenLastCalledWith(RASTER, "graph TD\nX-->Y", inserted);
  });

  it("inserts the serialized SVG when SVG is selected and supported", async () => {
    setFormat("svg");
    selectDiagram("id-2");
    await flush();
    await click(insertBtn());

    const svg = new XMLSerializer().serializeToString(preview().querySelector("svg")!);
    expect(m.insertSvgShape).toHaveBeenCalledWith({ svg, width: 10, height: 10 }, "pie\n\"a\": 1", "id-2");
    expect(m.svgToRaster).not.toHaveBeenCalled();
  });

  it("refuses SVG insertion when ImageCoercion 1.2 is unsupported", async () => {
    setFormat("svg");
    m.isSvgInsertSupported.mockReturnValue(false);
    await click(insertBtn());

    expect(m.insertSvgShape).not.toHaveBeenCalled();
    expect(errorText()).toBe(
      "Insert error: SVG insertion is not supported in this version of Excel. Use PNG or JPEG.",
    );
  });

  it("inserts the shape-conversion SVG through the SVG path", async () => {
    setFormat("svg-office");
    selectDiagram("id-2");
    await flush();
    await click(insertBtn());

    expect(m.toOfficeSvg).toHaveBeenCalledWith(preview().querySelector("svg"));
    expect(m.insertSvgShape).toHaveBeenCalledWith(
      { svg: OFFICE_SVG, width: 10, height: 10 },
      "pie\n\"a\": 1",
      "id-2",
    );
  });

  it("refuses shape-conversion SVG insertion when ImageCoercion 1.2 is unsupported", async () => {
    setFormat("svg-office");
    m.isSvgInsertSupported.mockReturnValue(false);
    await click(insertBtn());

    expect(m.insertSvgShape).not.toHaveBeenCalled();
    expect(errorText()).toContain("SVG insertion is not supported");
  });

  it("inserts native shapes built from the flowchart data and the preview", async () => {
    setFormat("shapes");
    selectDiagram("id-1");
    await flush();
    await click(insertBtn());

    expect(m.getFlowchartData).toHaveBeenCalledWith("graph TD\nX-->Y");
    expect(m.extractFlowchart).toHaveBeenCalledWith(preview().querySelector("svg"), FLOW_DATA);
    expect(m.insertNativeShapes).toHaveBeenCalledWith(SHAPE_MODEL, "graph TD\nX-->Y", "id-1");
    expect(m.insertSvgShape).not.toHaveBeenCalled();
    expect(m.insertImageShape).not.toHaveBeenCalled();
  });

  it("refuses native shapes for diagrams other than flowcharts", async () => {
    setFormat("shapes");
    m.getFlowchartData.mockResolvedValue(null);
    await click(insertBtn());

    expect(m.insertNativeShapes).not.toHaveBeenCalled();
    expect(errorText()).toBe("Insert error: Shapes format supports flowcharts only.");
  });

  it("reports insertion failures", async () => {
    m.insertImageShape.mockRejectedValue(new Error("Selected diagram no longer exists."));
    await click(insertBtn());

    expect(errorText()).toBe("Insert error: Selected diagram no longer exists.");
    expect(m.listDiagrams).toHaveBeenCalledTimes(1);
  });

  it("clears the previous error when clicked again", async () => {
    m.insertImageShape.mockRejectedValueOnce(new Error("fail"));
    await click(insertBtn());
    expect(errorText()).toBe("Insert error: fail");

    await click(insertBtn());
    expect(errorText()).toBe("");
  });

  it("asks to render first when the preview has no SVG", async () => {
    m.renderMermaid.mockResolvedValue("<p>no svg</p>");
    type("graph TD");
    await vi.advanceTimersByTimeAsync(250);
    await click(insertBtn());

    expect(errorText()).toBe("Please render first");
    expect(m.insertImageShape).not.toHaveBeenCalled();
  });

  it("ignores a second insert while the first is in progress", async () => {
    const first = deferred<string>();
    m.insertImageShape.mockReturnValueOnce(first.promise);
    await click(insertBtn());
    await click(insertBtn());
    await runCommand("insertPng");
    expect(m.insertImageShape).toHaveBeenCalledOnce();

    first.resolve("new-id");
    await flush();
    await click(insertBtn());
    expect(m.insertImageShape).toHaveBeenCalledTimes(2);
  });

  it("ignores a second insert while the code is still rendering", async () => {
    const render = deferred<string>();
    m.renderMermaid.mockReturnValueOnce(render.promise);
    type("graph TD\nA-->B");
    // The button is disabled until the render finishes, but the ribbon is not.
    const insertFromRibbon = () => void commands.get("insertPng")!({ completed: vi.fn() });
    insertFromRibbon();
    await flush();
    insertFromRibbon();
    await flush();

    render.resolve(SVG);
    await flush();
    expect(m.insertImageShape).toHaveBeenCalledOnce();
    expect(errorText()).toBe("");
  });

  it("accepts another insert after one fails", async () => {
    m.insertImageShape.mockRejectedValueOnce(new Error("fail"));
    await click(insertBtn());
    await click(insertBtn());
    expect(m.insertImageShape).toHaveBeenCalledTimes(2);
  });
});

describe("download", () => {
  beforeEach(start);

  it("downloads PNG as diagram.png", async () => {
    await click(downloadBtn());

    expect(m.svgToRaster).toHaveBeenCalledWith(preview().querySelector("svg"), "png", 1);
    expect(downloads).toEqual([{ href: "data:image/png;base64,B64", download: "diagram.png" }]);
  });

  it("downloads JPEG as diagram.jpg", async () => {
    setFormat("jpeg");
    await click(downloadBtn());

    expect(m.svgToRaster).toHaveBeenCalledWith(preview().querySelector("svg"), "jpeg", 1);
    expect(downloads).toEqual([{ href: "data:image/jpeg;base64,B64", download: "diagram.jpg" }]);
  });

  it("downloads SVG as diagram.svg without rasterizing", async () => {
    setFormat("svg");
    await click(downloadBtn());

    const svg = new XMLSerializer().serializeToString(preview().querySelector("svg")!);
    expect(downloads).toEqual([
      { href: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg), download: "diagram.svg" },
    ]);
    expect(m.svgToRaster).not.toHaveBeenCalled();
  });

  it("downloads the shape-conversion SVG as diagram.svg", async () => {
    setFormat("svg-office");
    await click(downloadBtn());

    expect(m.toOfficeSvg).toHaveBeenCalledWith(preview().querySelector("svg"));
    expect(downloads).toEqual([
      { href: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(OFFICE_SVG), download: "diagram.svg" },
    ]);
  });

  it("disables download for the Shapes format and re-enables it for other formats", async () => {
    setFormat("shapes");
    expect(downloadBtn().disabled).toBe(true);
    expect(insertBtn().disabled).toBe(false);

    setFormat("png");
    expect(downloadBtn().disabled).toBe(false);
  });

  it("keeps download disabled for the Shapes format after rendering", async () => {
    setFormat("shapes");
    type("graph TD\nA-->B");
    await vi.advanceTimersByTimeAsync(250);

    expect(insertBtn().disabled).toBe(false);
    expect(downloadBtn().disabled).toBe(true);
  });

  it("keeps the actions disabled when switching formats without a rendered preview", async () => {
    type("");
    await vi.advanceTimersByTimeAsync(250);
    setFormat("svg");

    expect(insertBtn().disabled).toBe(true);
    expect(downloadBtn().disabled).toBe(true);
  });

  it("does not touch Excel", async () => {
    await click(downloadBtn());
    expect(m.insertImageShape).not.toHaveBeenCalled();
    expect(m.insertSvgShape).not.toHaveBeenCalled();
  });

  it("reports conversion failures", async () => {
    m.svgToRaster.mockRejectedValue(new Error("Failed to load SVG image."));
    await click(downloadBtn());

    expect(errorText()).toBe("Download error: Failed to load SVG image.");
    expect(downloads).toEqual([]);
  });

  it("asks to render first when the preview has no SVG", async () => {
    m.renderMermaid.mockResolvedValue("<p>no svg</p>");
    type("graph TD");
    await vi.advanceTimersByTimeAsync(250);
    await click(downloadBtn());

    expect(errorText()).toBe("Please render first");
    expect(downloads).toEqual([]);
  });
});

describe("output size", () => {
  const sizeSelect = () => $<HTMLSelectElement>("size-select");
  const sizeWidth = () => $<HTMLInputElement>("size-width");
  const keepSize = () => $<HTMLInputElement>("keep-size");

  function setSize(value: string) {
    sizeSelect().value = value;
    sizeSelect().dispatchEvent(new Event("change"));
  }

  beforeEach(async () => {
    m.listDiagrams.mockResolvedValue(DIAGRAMS);
    await start();
  });

  it("starts at 100% with Keep current size checked but disabled without a diagram", () => {
    expect(sizeSelect().value).toBe("1");
    expect(sizeWidth().hidden).toBe(true);
    expect(keepSize().checked).toBe(true);
    expect(keepSize().disabled).toBe(true);
  });

  it("enables Keep current size while a diagram is being replaced", async () => {
    selectDiagram("id-1");
    await flush();
    expect(keepSize().disabled).toBe(false);

    selectDiagram("");
    expect(keepSize().disabled).toBe(true);
  });

  it("fixes the size of SVG (for shape conversion)", async () => {
    selectDiagram("id-1");
    await flush();
    setFormat("svg-office");
    expect(sizeSelect().disabled).toBe(true);
    expect(keepSize().disabled).toBe(true);

    setFormat("png");
    expect(sizeSelect().disabled).toBe(false);
    expect(keepSize().disabled).toBe(false);
  });

  it("shows the width box, starting at the diagram's actual width", () => {
    setSize("width");
    expect(sizeWidth().hidden).toBe(false);
    expect(sizeWidth().value).toBe("8");

    sizeWidth().value = "30";
    setSize("2");
    setSize("width");
    expect(sizeWidth().value).toBe("30");
  });

  it.each(["png", "jpeg"] as const)("inserts and downloads %s at the chosen scale", async (format) => {
    setFormat(format);
    setSize("1.5");
    await click(insertBtn());
    await click(downloadBtn());

    expect(m.svgToRaster).toHaveBeenNthCalledWith(1, preview().querySelector("svg"), format, 1.5);
    expect(m.svgToRaster).toHaveBeenNthCalledWith(2, preview().querySelector("svg"), format, 1.5);
  });

  it("inserts at the entered width", async () => {
    setSize("width");
    sizeWidth().value = "15";
    await click(insertBtn());
    expect(m.svgToRaster).toHaveBeenCalledWith(preview().querySelector("svg"), "png", 2);
  });

  it("reports an invalid width", async () => {
    setSize("width");
    sizeWidth().value = "0";
    await click(insertBtn());
    expect(errorText()).toBe("Insert error: Enter a width greater than 0.");
    expect(m.insertImageShape).not.toHaveBeenCalled();
  });

  it("scales the SVG shape and the downloaded SVG", async () => {
    setFormat("svg");
    setSize("2");
    await click(insertBtn());
    await click(downloadBtn());

    expect(m.insertSvgShape.mock.calls[0][0]).toMatchObject({ width: 20, height: 20 });
    const svg = decodeURIComponent(downloads[0].href.split(",")[1]);
    expect(svg).toContain('width="20"');
    expect(svg).toContain('height="20"');
  });

  it("scales the native shapes", async () => {
    m.extractFlowchart.mockReturnValue({
      nodes: [], labels: [],
      edges: [{
        from: "A", to: "B", begin: { x: 1, y: 2 }, end: { x: 3, y: 4 },
        beginArrow: "None", endArrow: "Triangle",
        line: { color: "#333333", weight: 1, dashStyle: "Solid" }, connectorType: "Straight",
      }],
    });
    setFormat("shapes");
    setSize("0.5");
    await click(insertBtn());

    expect(m.insertNativeShapes.mock.calls[0][0].edges[0]).toMatchObject({
      begin: { x: 0.5, y: 1 }, end: { x: 1.5, y: 2 }, line: { weight: 0.5 },
    });
  });

  it("keeps the replaced diagram's width, ignoring Size", async () => {
    m.getDiagramWidth.mockResolvedValue(30);
    selectDiagram("id-1");
    await flush();
    setSize("0.5");
    await click(insertBtn());

    expect(m.getDiagramWidth).toHaveBeenCalledWith("id-1");
    expect(m.svgToRaster).toHaveBeenCalledWith(preview().querySelector("svg"), "png", 4);
  });

  it("uses Size when replacing with Keep current size unchecked", async () => {
    selectDiagram("id-1");
    await flush();
    keepSize().checked = false;
    setSize("0.5");
    await click(insertBtn());

    expect(m.getDiagramWidth).not.toHaveBeenCalled();
    expect(m.svgToRaster).toHaveBeenCalledWith(preview().querySelector("svg"), "png", 0.5);
  });

  it("downloads at the chosen size even while replacing", async () => {
    m.getDiagramWidth.mockResolvedValue(30);
    selectDiagram("id-1");
    await flush();
    setSize("0.5");
    await click(downloadBtn());

    expect(m.getDiagramWidth).not.toHaveBeenCalled();
    expect(m.svgToRaster).toHaveBeenCalledWith(preview().querySelector("svg"), "png", 0.5);
  });

  it("inserts SVG (for shape conversion) at the actual size", async () => {
    selectDiagram("id-1");
    await flush();
    setSize("2");
    setFormat("svg-office");
    await click(insertBtn());

    expect(m.getDiagramWidth).not.toHaveBeenCalled();
    expect(m.insertSvgShape.mock.calls[0][0]).toMatchObject({ width: 10, height: 10 });
  });

  it("reports when the diagram's size is unknown", async () => {
    m.renderMermaid.mockResolvedValue('<svg id="mermaid-graph" xmlns="http://www.w3.org/2000/svg"></svg>');
    type("graph TD");
    await vi.advanceTimersByTimeAsync(250);
    setSize("width");
    sizeWidth().value = "100";
    await click(insertBtn());
    expect(errorText()).toBe("Insert error: The diagram's size is unknown.");
  });
});
describe("ribbon commands", () => {
  beforeEach(async () => {
    m.listDiagrams.mockResolvedValue(DIAGRAMS);
    await start();
  });

  it("shows the task pane before running and then completes", async () => {
    const event = await runCommand("templateSequence");

    expect(showAsTaskpane).toHaveBeenCalledOnce();
    expect(showAsTaskpane.mock.invocationCallOrder[0]).toBeLessThan(
      m.renderMermaid.mock.invocationCallOrder.at(-1)!,
    );
    expect(event.completed).toHaveBeenCalledOnce();
  });

  it("still runs when the task pane cannot be shown", async () => {
    showAsTaskpane.mockRejectedValue(new Error("no pane"));
    const event = await runCommand("templateSequence");

    expect(input().value).toBe(TEMPLATES.find((t) => t.id === "sequence")!.code);
    expect(event.completed).toHaveBeenCalledOnce();
  });

  it("inserts in the chosen format and shows it in the format select", async () => {
    await runCommand("insertSvg");

    expect(formatSelect().value).toBe("svg");
    expect(m.insertSvgShape).toHaveBeenCalledOnce();
    expect(m.insertImageShape).not.toHaveBeenCalled();
  });

  it("replaces the diagram being edited", async () => {
    selectDiagram("id-1");
    await flush();
    await runCommand("insertPng");
    expect(m.insertImageShape).toHaveBeenCalledWith(RASTER, "graph TD\nX-->Y", "id-1");
  });

  it("renders typed code before inserting it", async () => {
    type("graph TD\nnew");
    await runCommand("insertPng");

    expect(m.renderMermaid).toHaveBeenLastCalledWith("graph TD\nnew");
    expect(m.insertImageShape).toHaveBeenCalledWith(RASTER, "graph TD\nnew", undefined);
  });

  it("does not insert the previous diagram with code typed during its render", async () => {
    const pending = deferred<string>();
    m.renderMermaid.mockReturnValueOnce(pending.promise);
    type("graph TD\nnew");
    const run = runCommand("insertPng");
    await flush();
    // Typed while the render for the insert is in progress.
    type("graph TD\nnewer");
    pending.resolve("<svg><text>new</text></svg>");
    await run;

    expect(m.insertImageShape).not.toHaveBeenCalled();
    expect(errorText()).toBe("Diagram changed. Try again.");
  });

  it("keeps the render error instead of inserting", async () => {
    m.renderMermaid.mockRejectedValue(new Error("Parse error"));
    type("bad");
    await runCommand("insertPng");

    expect(errorText()).toBe("Render error: Parse error");
    expect(m.insertImageShape).not.toHaveBeenCalled();
  });

  it("downloads in the chosen format", async () => {
    await runCommand("downloadJpeg");

    expect(formatSelect().value).toBe("jpeg");
    expect(downloads).toEqual([{ href: "data:image/jpeg;base64,B64", download: "diagram.jpg" }]);
  });
});

describe("without a shared runtime", () => {
  it("starts without registering ribbon commands", async () => {
    document.documentElement.innerHTML = HTML.replace(/^[\s\S]*?<html[^>]*>|<\/html>[\s\S]*$/g, "");
    vi.stubGlobal("Office", { onReady: (cb: () => void) => cb() });
    vi.resetModules();
    await import("../src/taskpane/taskpane");
    await flush();

    expect(preview().querySelector("svg")).not.toBeNull();
    expect(commands.size).toBe(0);
  });
});

describe("Japanese", () => {
  beforeEach(() => start("ja-JP"));

  it("shows the pane in Office's display language", () => {
    expect(document.documentElement.lang).toBe("ja");
    expect(insertBtn().textContent).toBe("Excel に挿入");
    expect(downloadBtn().title).toBe("ダウンロード");
    expect(diagramSelect().getAttribute("aria-label")).toBe("アクティブ シートの Mermaid の図を選択");
    expect(optionLabels()).toEqual([["", "(新しい図)"]]);
    expect(formatSelect().selectedOptions[0].textContent).toBe("PNG");
    expect(Array.from(formatSelect().options, (o) => o.textContent)).toContain("Excel の図形（編集可能）");
    expect(Array.from(document.querySelectorAll("#from-text-kind option"), (o) => o.textContent)).toEqual([
      "自動", "フローチャート", "シーケンス図", "ガントチャート",
    ]);
  });

  it("shows the hint and errors in Japanese", async () => {
    type("");
    await vi.advanceTimersByTimeAsync(250);
    expect(preview().textContent).toBe("Mermaid のコードを入力するか、リボンの [ダイアグラム] > [テンプレート] から始めてください");

    m.renderMermaid.mockRejectedValueOnce(new Error("Parse error"));
    type("x");
    await vi.advanceTimersByTimeAsync(250);
    expect(errorText()).toBe("描画エラー: Parse error");

    m.insertImageShape.mockRejectedValueOnce(new Error("fail"));
    type("graph TD");
    await vi.advanceTimersByTimeAsync(250);
    await click(insertBtn());
    expect(errorText()).toBe("挿入エラー: fail");
  });

  it("names only existing messages in the page", () => {
    const ids = Array.from(HTML.matchAll(/data-i18n(?:-label|-title)?="([^"]+)"/g), ([, id]) => id);
    expect(ids.length).toBeGreaterThan(10);
    expect(ids.filter((id) => !(id in MESSAGES.en))).toEqual([]);
  });
});
