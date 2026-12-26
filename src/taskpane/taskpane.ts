import {
  type DiagramItem,
  getDiagramWidth,
  insertImageShape,
  insertNativeShapes,
  insertSvgShape,
  isSvgInsertSupported,
  listDiagrams,
  onSheetActivated,
  watchDiagramSelection,
} from "./excelShapes";
import { errorSourceLine } from "../core/errorLine";
import { readSelection } from "./excelTable";
import { extractFlowchart, scaleModel } from "../core/flowchartModel";
import { type ImageFormat, serializeSvg, svgSize, svgToDataUrl, svgToRaster } from "../core/image";
import { initLineHighlight } from "./lineHighlight";
import { setLocale, t, toLocale } from "../core/messages";
import { toOfficeSvg } from "../core/officeSvg";
import { getFlowchartData, initMermaid, parseMermaid, renderMermaid } from "../core/render";
import { registerRibbonCommands } from "./ribbon";
import { initSplitter } from "./splitter";
import { type TableKind, tableToMermaid } from "../core/tableToMermaid";
import { TEMPLATES } from "../core/templates";
import { type TextKind, textToMermaid } from "../core/textToMermaid";
import { type AiTextKind, type CodeCheck, generateMermaid } from "../core/textModel";
import { BrowserTextModel, CanceledError, isTextModelSupported, textModelSize, TextTooLongError } from "./textModelClient";
import { errorMessage, PX_TO_PT } from "../core/util";
import { byId, localize } from "./dom";

const RENDER_DEBOUNCE_MS = 250;
// Whether From text uses the AI, remembered in this browser (on by default).
const USE_AI_KEY = "fromText.useAi";
// Reading or writing localStorage throws where the browser blocks this site's storage.
function readUseAi(): boolean {
  try {
    return localStorage.getItem(USE_AI_KEY) !== "false";
  } catch {
    return true;
  }
}
function saveUseAi(useAi: boolean) {
  try {
    localStorage.setItem(USE_AI_KEY, String(useAi));
  } catch {
    // The choice holds until the pane is closed.
  }
}
const FILE_EXTENSIONS: Record<ImageFormat, string> = {
  png: "png",
  jpeg: "jpg",
  svg: "svg",
};

/**
 * Image formats, plus "svg-office" (SVG simplified for Excel's Convert to
 * Shape) and "shapes" (native Excel shapes; flowcharts only, no download).
 */
type OutputFormat = ImageFormat | "svg-office" | "shapes";

Office.onReady(() => {
  // Office's display language, not the browser's, so the pane matches the ribbon.
  const locale = toLocale(Office.context?.displayLanguage);
  setLocale(locale);
  document.documentElement.lang = locale;
  localize(document);
  initMermaid();

  const input = byId<HTMLTextAreaElement>("mermaid-input");
  const inputBackdrop = byId<HTMLDivElement>("input-backdrop");
  const splitter = byId<HTMLDivElement>("splitter");
  const preview = byId<HTMLDivElement>("preview");
  const errDiv = byId<HTMLDivElement>("error");
  const insertBtn = byId<HTMLButtonElement>("insert-btn");
  const downloadBtn = byId<HTMLButtonElement>("download-btn");
  const diagramSelect = byId<HTMLSelectElement>("sheet-diagram-select");
  const formatSelect = byId<HTMLSelectElement>("format-select");
  const sizeSelect = byId<HTMLSelectElement>("size-select");
  const sizeWidth = byId<HTMLInputElement>("size-width");
  const keepSize = byId<HTMLInputElement>("keep-size");
  const loadConfirm = byId<HTMLDivElement>("load-confirm");
  const loadConfirmText = byId<HTMLSpanElement>("load-confirm-text");
  const loadConfirmReplace = byId<HTMLButtonElement>("load-confirm-replace");
  const loadConfirmKeep = byId<HTMLButtonElement>("load-confirm-keep");
  const fromTextPanel = byId<HTMLElement>("from-text");
  const fromTextInput = byId<HTMLTextAreaElement>("from-text-input");
  const fromTextKind = byId<HTMLSelectElement>("from-text-kind");
  const fromTextCreate = byId<HTMLButtonElement>("from-text-create");
  const fromTextClose = byId<HTMLButtonElement>("from-text-close");
  const fromTextHint = byId<HTMLParagraphElement>("from-text-hint");
  const fromTextAiOption = byId<HTMLLabelElement>("from-text-ai-option");
  const fromTextAi = byId<HTMLInputElement>("from-text-ai");
  const fromTextGantt = fromTextKind.querySelector<HTMLOptionElement>('option[value="gantt"]')!;
  const fromTextStatus = byId<HTMLDivElement>("from-text-status");
  const fromTextStatusText = byId<HTMLSpanElement>("from-text-status-text");
  const fromTextDownload = byId<HTMLButtonElement>("from-text-download");
  const fromTextReplace = byId<HTMLButtonElement>("from-text-replace");
  const fromTextCancel = byId<HTMLButtonElement>("from-text-cancel");

  let renderDebounceTimer: number | undefined;
  let renderRequestId = 0;
  let diagramItems: DiagramItem[] = [];
  let actionsEnabled = false;
  // The diagram the editor holds; the dropdown shows it and Insert replaces it.
  let currentDiagramId = "";
  // Code last loaded from or inserted into a diagram (or the initial sample).
  // Anything else in the editor is unsaved and asks before being replaced.
  let savedCode = input.value.trim();
  let pendingLoad: DiagramItem | undefined;
  // An insert or download in progress; pressing again (or a ribbon command)
  // meanwhile would insert twice or replace a diagram already replaced.
  let busy = false;

  const selectedFormat = () => formatSelect.value as OutputFormat;

  function setActionsEnabled(enabled: boolean) {
    actionsEnabled = enabled;
    insertBtn.disabled = !enabled;
    downloadBtn.disabled = !enabled || selectedFormat() === "shapes";
  }

  formatSelect.addEventListener("change", () => {
    setActionsEnabled(actionsEnabled);
    updateSizeControls();
  });

  // ── Output size ────────────────────────────────────────────────────────────
  // "SVG (for shape conversion)" stays at the actual size: Convert to Shape
  // scales the shapes with the picture but keeps the font sizes.
  const isFixedSize = () => selectedFormat() === "svg-office";

  function updateSizeControls() {
    const fixed = isFixedSize();
    sizeSelect.disabled = fixed;
    sizeWidth.hidden = sizeSelect.value !== "width";
    sizeWidth.disabled = fixed;
    keepSize.disabled = fixed || currentDiagramId === "";
  }

  /** The diagram's actual width in points, from the preview SVG's viewBox. */
  function actualWidthPt(svgEl: SVGSVGElement): number {
    const { width } = svgSize(svgEl);
    if (width === 0) {
      throw new Error(t("sizeUnknown"));
    }
    return width * PX_TO_PT;
  }

  /** The scale chosen in Size, relative to the diagram's actual size. */
  function chosenScale(svgEl: SVGSVGElement): number {
    if (isFixedSize()) {
      return 1;
    }
    if (sizeSelect.value !== "width") {
      return Number(sizeSelect.value);
    }
    const width = Number(sizeWidth.value);
    if (!(width > 0)) {
      throw new Error(t("enterWidth"));
    }
    return width / actualWidthPt(svgEl);
  }

  /** The scale for inserting; Keep current size matches the replaced diagram's width. */
  async function insertScale(svgEl: SVGSVGElement, replaceId?: string): Promise<number> {
    if (replaceId && !keepSize.disabled && keepSize.checked) {
      return (await getDiagramWidth(replaceId)) / actualWidthPt(svgEl);
    }
    return chosenScale(svgEl);
  }

  sizeSelect.addEventListener("change", () => {
    // Start the width at the diagram's actual width.
    const svgEl = preview.querySelector<SVGSVGElement>("svg");
    if (sizeSelect.value === "width" && sizeWidth.value === "" && svgEl) {
      const width = svgSize(svgEl).width;
      if (width > 0) {
        sizeWidth.value = String(Math.round(width * PX_TO_PT));
      }
    }
    updateSizeControls();
  });

  // ── Sheet diagram dropdown ─────────────────────────────────────────────────
  function setCurrentDiagram(id: string) {
    currentDiagramId = diagramItems.some((item) => item.id === id) ? id : "";
    diagramSelect.value = currentDiagramId;
    updateSizeControls();
  }

  function updateDiagramOptions(items: DiagramItem[], selectedId = "") {
    diagramItems = items;
    diagramSelect.innerHTML = "";

    const defaultOption = document.createElement("option");
    defaultOption.value = "";
    defaultOption.textContent = t("noDiagramSelected");
    diagramSelect.appendChild(defaultOption);

    for (const item of items) {
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = item.name;
      diagramSelect.appendChild(option);
    }

    setCurrentDiagram(selectedId);
  }

  async function refreshDiagramOptions(selectedId = currentDiagramId) {
    try {
      updateDiagramOptions(await listDiagrams(), selectedId);
    } catch {
      // Excel may only be busy (a cell being edited): keep the list, or Insert
      // would add a second diagram instead of replacing the current one.
      // On another sheet (no selection to keep) the old list is wrong.
      if (selectedId !== "" && selectedId === currentDiagramId) {
        return;
      }
      updateDiagramOptions([], "");
    }
    try {
      await watchDiagramSelection(diagramItems.map((item) => item.id), onDiagramSelected);
    } catch {
      // Without the events, the dropdown still loads diagrams.
    }
  }

  function loadDiagram(item: DiagramItem) {
    hideLoadConfirm();
    setCurrentDiagram(item.id);
    input.value = item.altTextDescription;
    savedCode = item.altTextDescription.trim();
    window.clearTimeout(renderDebounceTimer);
    void renderPreview();
  }

  /** Loads a diagram, first asking when that would discard unsaved code. */
  function requestLoad(item: DiagramItem) {
    const code = input.value.trim();
    if (code === "" || code === savedCode || code === item.altTextDescription.trim()) {
      loadDiagram(item);
      return;
    }
    pendingLoad = item;
    loadConfirmText.textContent = t("loadConfirm", { name: item.name });
    loadConfirm.hidden = false;
  }

  function hideLoadConfirm() {
    pendingLoad = undefined;
    loadConfirm.hidden = true;
  }

  function onDiagramSelected(id: string) {
    // Selecting the diagram being edited (e.g. to see it) keeps the edits.
    if (id === currentDiagramId) {
      hideLoadConfirm();
      return;
    }
    const item = diagramItems.find((d) => d.id === id);
    if (item) {
      requestLoad(item);
    }
  }

  loadConfirmReplace.addEventListener("click", () => {
    if (pendingLoad) {
      loadDiagram(pendingLoad);
    }
  });
  loadConfirmKeep.addEventListener("click", hideLoadConfirm);

  diagramSelect.addEventListener("focus", () => {
    void refreshDiagramOptions();
  });

  diagramSelect.addEventListener("change", () => {
    const selected = diagramItems.find((item) => item.id === diagramSelect.value);
    if (!selected) {
      // "(No diagram selected)": insert as a new diagram, keeping the code.
      hideLoadConfirm();
      setCurrentDiagram("");
      return;
    }
    // Stay on the current diagram until the load actually happens.
    diagramSelect.value = currentDiagramId;
    requestLoad(selected);
  });

  // Reload the list (and the selection events) for the newly active sheet.
  onSheetActivated(() => {
    hideLoadConfirm();
    void refreshDiagramOptions("");
  }).catch(() => {/* ignore */});

  // ── Preview ────────────────────────────────────────────────────────────────
  const errorHighlight = initLineHighlight(input, inputBackdrop);

  /** Shows a render error, highlighting the line it points at when there is one. */
  function showRenderError(source: string, message: string) {
    errDiv.textContent = t("renderError", { message });
    const line = errorSourceLine(source, message);
    if (line === undefined) {
      errorHighlight.clear();
      return;
    }
    errorHighlight.show(line);
    const goTo = document.createElement("button");
    goTo.className = "link-btn";
    goTo.textContent = t("goToLine", { line: line + 1 });
    goTo.addEventListener("click", () => errorHighlight.goTo(line));
    errDiv.append(" ", goTo);
  }

  function showHint() {
    const hint = document.createElement("span");
    hint.className = "hint";
    hint.textContent = t("previewHint", { menu: t("ribbonTemplateMenu") });
    preview.replaceChildren(hint);
  }

  async function renderPreview() {
    const requestId = ++renderRequestId;
    errDiv.textContent = "";
    setActionsEnabled(false);

    const source = input.value;
    const code = source.trim();
    if (!code) {
      errorHighlight.clear();
      showHint();
      return;
    }

    try {
      const svg = await renderMermaid(code);
      if (requestId !== renderRequestId) return;
      errorHighlight.clear();
      preview.innerHTML = svg;
      setActionsEnabled(true);
    } catch (e) {
      if (requestId !== renderRequestId) return;
      preview.innerHTML = "";
      showRenderError(source, errorMessage(e));
    }
  }

  input.addEventListener("input", () => {
    // The preview no longer matches the code: block insert/download until the
    // next render, and discard any render already in progress.
    renderRequestId++;
    setActionsEnabled(false);
    window.clearTimeout(renderDebounceTimer);
    renderDebounceTimer = window.setTimeout(() => {
      void renderPreview();
    }, RENDER_DEBOUNCE_MS);
  });

  initSplitter(splitter, input, preview);

  // ── New code (template / selected cells) ───────────────────────────────────
  /** Puts new code in the editor and renders it right away. */
  async function startNewDiagram(code: string) {
    input.value = code;
    // The new code is a new diagram, so don't replace the selected one.
    hideLoadConfirm();
    setCurrentDiagram("");
    window.clearTimeout(renderDebounceTimer);
    await renderPreview();
  }

  async function useTemplate(id: string) {
    const template = TEMPLATES.find((t) => t.id === id);
    if (template) {
      errDiv.textContent = "";
      await startNewDiagram(template.code);
    }
  }

  async function generateFromCells(kind: TableKind) {
    errDiv.textContent = "";
    let code: string;
    try {
      code = tableToMermaid(await readSelection(), kind);
    } catch (e) {
      errDiv.textContent = t("generateError", { message: errorMessage(e) });
      return;
    }
    await startNewDiagram(code);
  }

  // ── Diagram from text ──────────────────────────────────────────────────────
  // By the rules of textToMermaid, or with the local AI model where this
  // browser can run it (WebGPU; desktop design §14.8). The text is kept for
  // the next time, as the desktop app's From text dialog does.
  const textModel = new BrowserTextModel(new URL("textModelWorker.js", location.href).href, location.href);
  let aiAvailable = false;
  // Downloading or generating; the panel's controls wait meanwhile.
  let aiWorking = false;
  // The run in progress. Canceling the model alone would miss a cancel while
  // mermaid checks an answer, when the model has nothing to do.
  let aiRun: AbortController | undefined;
  // Code the AI made while the editor was changed, waiting for Replace.
  let aiPendingCode: string | undefined;

  const useAi = () => aiAvailable && fromTextAi.checked;

  /** The kinds and hint follow the AI choice: only the AI makes Gantt charts. */
  function updateFromTextMode() {
    const ai = useAi();
    fromTextGantt.hidden = !ai;
    if (!ai && fromTextKind.value === "gantt") {
      fromTextKind.value = "auto";
    }
    fromTextHint.textContent = t(ai ? "fromTextHintAi" : "fromTextHint");
    hideFromTextStatus();
  }

  function updateFromTextControls() {
    fromTextInput.readOnly = aiWorking;
    fromTextKind.disabled = aiWorking;
    fromTextAi.disabled = aiWorking;
    fromTextCreate.disabled = aiWorking || fromTextInput.value.trim() === "";
    fromTextDownload.disabled = fromTextCreate.disabled;
  }

  function showFromTextStatus(text: string, options: { error?: boolean; download?: boolean; replace?: boolean; cancel?: boolean } = {}) {
    fromTextStatus.hidden = false;
    fromTextStatus.classList.toggle("error", !!options.error);
    fromTextStatusText.textContent = text;
    fromTextDownload.hidden = !options.download;
    fromTextReplace.hidden = !options.replace;
    fromTextCancel.hidden = !options.cancel;
  }

  function hideFromTextStatus() {
    fromTextStatus.hidden = true;
    aiPendingCode = undefined;
  }

  function cancelAi() {
    aiRun?.abort();
    textModel.cancel();
  }

  async function fromText() {
    fromTextPanel.hidden = false;
    fromTextInput.focus();
    fromTextInput.select();
  }

  function closeFromText() {
    if (aiWorking) {
      cancelAi();
    }
    fromTextPanel.hidden = true;
  }

  async function createFromText() {
    if (fromTextCreate.disabled) {
      return;
    }
    errDiv.textContent = "";
    if (useAi()) {
      await createWithAi(false);
      return;
    }
    let code: string;
    try {
      code = textToMermaid(fromTextInput.value, fromTextKind.value as TextKind);
    } catch (e) {
      errDiv.textContent = t("generateError", { message: errorMessage(e) });
      return;
    }
    closeFromText();
    await startNewDiagram(code);
  }

  /** mermaid.parse's verdict, for the model's answers. */
  async function checkCode(code: string): Promise<CodeCheck> {
    try {
      return { valid: true, type: await parseMermaid(code) };
    } catch (e) {
      return { valid: false, message: errorMessage(e) };
    }
  }

  /**
   * Makes the code with the model. The first time, and when the
   * add-in has a new model, it asks before downloading it; `confirmed` is the answer.
   */
  async function createWithAi(confirmed: boolean) {
    hideFromTextStatus();
    const run = new AbortController();
    const throwIfCanceled = () => {
      if (run.signal.aborted) throw new CanceledError();
    };
    const codeBefore = input.value;
    const diagramBefore = currentDiagramId;
    aiRun = run;
    aiWorking = true;
    updateFromTextControls();
    try {
      const state = confirmed ? "downloaded" : await textModel.downloadState();
      if (state !== "downloaded") {
        const size = Math.round(textModelSize() / 1e6);
        showFromTextStatus(t(state === "outdated" ? "aiUpdateConfirm" : "aiDownloadConfirm", { size }), { download: true });
        return;
      }
      showFromTextStatus(t("aiDownloading", { percent: 0 }), { cancel: true });
      await textModel.load((loaded, total) => {
        showFromTextStatus(t("aiDownloading", { percent: Math.floor((loaded / total) * 100) }), { cancel: true });
      });
      showFromTextStatus(t("aiGenerating"), { cancel: true });
      const result = await generateMermaid(
        textModel.complete,
        async (code) => {
          const check = await checkCode(code);
          throwIfCanceled();
          return check;
        },
        fromTextInput.value,
        fromTextKind.value as AiTextKind,
      );
      throwIfCanceled();
      if (result.code.trim() === "") {
        throw new Error(t("aiNoCode"));
      }
      // The user may have written code or loaded a diagram during the wait.
      const codeChanged = input.value !== codeBefore && input.value.trim() !== "";
      const diagramLoaded = currentDiagramId !== "" && currentDiagramId !== diagramBefore;
      if (codeChanged || diagramLoaded) {
        showFromTextStatus(t("aiEditorChanged"), { replace: true });
        aiPendingCode = result.code;
        return;
      }
      await useAiCode(result.code);
    } catch (e) {
      if (e instanceof CanceledError) {
        hideFromTextStatus();
      } else if (e instanceof TextTooLongError) {
        showFromTextStatus(t("aiTextTooLong"), { error: true });
      } else {
        showFromTextStatus(t("aiError", { message: errorMessage(e) }), { error: true });
      }
    } finally {
      aiRun = undefined;
      aiWorking = false;
      updateFromTextControls();
    }
  }

  /** Puts the AI's code in the editor. Code mermaid cannot read goes in too: the editor shows its error. */
  async function useAiCode(code: string) {
    hideFromTextStatus();
    fromTextPanel.hidden = true;
    await startNewDiagram(code);
  }

  void isTextModelSupported().then((supported) => {
    aiAvailable = supported;
    fromTextAiOption.hidden = !supported;
    fromTextAi.checked = supported && readUseAi();
    updateFromTextMode();
  });

  fromTextAi.addEventListener("change", () => {
    saveUseAi(fromTextAi.checked);
    updateFromTextMode();
  });
  fromTextInput.addEventListener("input", updateFromTextControls);
  fromTextInput.addEventListener("keydown", (e) => {
    // Ctrl+Enter creates, as Enter adds a line; Escape closes.
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void createFromText();
    } else if (e.key === "Escape") {
      closeFromText();
    }
  });
  fromTextCreate.addEventListener("click", () => void createFromText());
  fromTextClose.addEventListener("click", closeFromText);
  fromTextDownload.addEventListener("click", () => void createWithAi(true));
  fromTextReplace.addEventListener("click", () => {
    if (aiPendingCode !== undefined) {
      void useAiCode(aiPendingCode);
    }
  });
  fromTextCancel.addEventListener("click", cancelAi);

  // ── Insert / Download ──────────────────────────────────────────────────────
  /**
   * Runs an action on the rendered SVG and reports any failure. Code typed
   * since the last render (or still rendering) is rendered first. A second
   * action while one runs (including its render) is ignored.
   */
  async function withRenderedSvg(
    errorId: "insertError" | "downloadError",
    action: (svgEl: SVGSVGElement) => Promise<void>,
  ) {
    if (busy) {
      return;
    }
    busy = true;
    try {
      if (actionsEnabled) {
        errDiv.textContent = "";
      } else {
        window.clearTimeout(renderDebounceTimer);
        await renderPreview();
        if (!actionsEnabled && preview.querySelector("svg")) {
          // Typed during the render, which was discarded: the preview still
          // shows the previous code's diagram, which must not go out with the new code.
          errDiv.textContent = t("diagramChanged");
          return;
        }
      }
      const svgEl = preview.querySelector<SVGSVGElement>("svg");
      if (!svgEl) {
        // Keep a render error, which tells more than this.
        errDiv.textContent ||= t("pleaseRenderFirst");
        return;
      }
      try {
        await action(svgEl);
      } catch (e) {
        errDiv.textContent = t(errorId, { message: errorMessage(e) });
      }
    } finally {
      busy = false;
    }
  }

  /** Shows the format used from the ribbon, so Size and the buttons follow it. */
  function setFormat(format: OutputFormat) {
    formatSelect.value = format;
    setActionsEnabled(actionsEnabled);
    updateSizeControls();
  }

  function download(format: OutputFormat) {
    setFormat(format);
    return withRenderedSvg("downloadError", async (svgEl) => {
      if (format === "shapes") {
        throw new Error(t("shapesCannotBeDownloaded"));
      }
      const scale = chosenScale(svgEl);
      let dataUrl: string;
      if (format === "svg") {
        dataUrl = svgToDataUrl(serializeSvg(svgEl, scale));
      } else if (format === "svg-office") {
        dataUrl = svgToDataUrl(toOfficeSvg(svgEl));
      } else {
        dataUrl = `data:image/${format};base64,` + (await svgToRaster(svgEl, format, scale)).base64;
      }

      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = `diagram.${FILE_EXTENSIONS[format === "svg-office" ? "svg" : format]}`;
      a.click();
    });
  }

  function insert(format: OutputFormat) {
    setFormat(format);
    return withRenderedSvg("insertError", async (svgEl) => {
      const mermaidCode = input.value.trim();
      const replaceId = currentDiagramId || undefined;
      let insertedShapeId: string;

      if (format === "shapes") {
        const data = await getFlowchartData(mermaidCode);
        if (!data) {
          throw new Error(t("shapesFlowchartOnly"));
        }
        const scale = await insertScale(svgEl, replaceId);
        insertedShapeId = await insertNativeShapes(
          scaleModel(extractFlowchart(svgEl, data), scale),
          mermaidCode,
          replaceId,
        );
      } else if (format === "svg" || format === "svg-office") {
        if (!isSvgInsertSupported()) {
          throw new Error(t("svgNotSupported"));
        }
        const scale = await insertScale(svgEl, replaceId);
        const svg = format === "svg" ? serializeSvg(svgEl) : toOfficeSvg(svgEl);
        const { width, height } = svgSize(svgEl);
        insertedShapeId = await insertSvgShape(
          { svg, width: width * scale, height: height * scale },
          mermaidCode,
          replaceId,
        );
      } else {
        const image = await svgToRaster(svgEl, format, await insertScale(svgEl, replaceId));
        insertedShapeId = await insertImageShape(image, mermaidCode, replaceId);
      }

      savedCode = mermaidCode;
      // Known without asking Excel, in case listing fails.
      const name = diagramItems.find((item) => item.id === replaceId)?.name ?? t("insertedDiagram");
      updateDiagramOptions(
        [
          ...diagramItems.filter((item) => item.id !== replaceId),
          { id: insertedShapeId, name, altTextDescription: mermaidCode },
        ],
        insertedShapeId,
      );
      await refreshDiagramOptions(insertedShapeId);
    });
  }

  downloadBtn.addEventListener("click", () => void download(selectedFormat()));
  insertBtn.addEventListener("click", () => void insert(selectedFormat()));

  registerRibbonCommands({ useTemplate, generateFromCells, fromText, insert, download });

  // Render initial Mermaid code when the task pane opens.
  updateSizeControls();
  void renderPreview();
  void refreshDiagramOptions();
});
