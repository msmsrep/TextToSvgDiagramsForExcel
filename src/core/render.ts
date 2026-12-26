import mermaid from "mermaid";

const GRAPH_ID = "mermaid-graph";

export function initMermaid() {
  // htmlLabels is disabled so labels are plain SVG text, which survives
  // rasterization and SVG insertion into Excel.
  // https://github.com/mermaid-js/mermaid-cli/issues/112
  mermaid.initialize({
    startOnLoad: false,
    theme: "default",
    htmlLabels: false,
    // Without this, mermaid leaves its own error picture at the end of the
    // page; the caller shows the error message instead.
    suppressErrorRendering: true,
    flowchart: {
      useMaxWidth: false,
      htmlLabels: false,
    },
  });
}

export type FlowNode = {
  id: string;
  shape?: string;
  isGroup: boolean;
  domId?: string;
};
export type FlowEdge = {
  id: string;
  start: string;
  end: string;
  arrowTypeStart?: string;
  arrowTypeEnd?: string;
  pattern?: string;
};
export type FlowchartData = { nodes: FlowNode[]; edges: FlowEdge[] };

const FLOWCHART_TYPES = ["flowchart", "flowchart-v2", "flowchart-elk"];

/**
 * Parses the code and returns the flowchart's node and edge definitions
 * (shape types, arrow types), or null when it is not a flowchart.
 */
export async function getFlowchartData(code: string): Promise<FlowchartData | null> {
  const diagram = await mermaid.mermaidAPI.getDiagramFromText(code);
  if (!FLOWCHART_TYPES.includes(diagram.type)) {
    return null;
  }
  const db = diagram.db as { getData(): FlowchartData };
  const { nodes, edges } = db.getData();
  return { nodes, edges };
}

/**
 * Checks the code without rendering and returns its type; throws mermaid's error when it is
 * invalid. A gantt chart's dates are worked out too: mermaid.parse accepts a task without a
 * length, or tasks that wait for each other, and only drawing fails (an error, or bars at NaN).
 */
export async function parseMermaid(code: string): Promise<string> {
  const { diagramType } = await mermaid.parse(code);
  if (diagramType === "gantt") {
    const diagram = await mermaid.mermaidAPI.getDiagramFromText(code);
    const db = diagram.db as unknown as { getTasks(): { task: string; startTime?: Date; endTime?: Date }[] };
    // Reading the tasks throws on a date it cannot read.
    const undated = db.getTasks().find((t) => !isDate(t.startTime) || !isDate(t.endTime));
    if (undated) {
      throw new Error(`The task "${undated.task.trim()}" has no start or end date.`);
    }
  }
  return diagramType;
}

const isDate = (date: Date | undefined) => date !== undefined && !Number.isNaN(date.getTime());

/** Renders Mermaid code to an SVG string. */
export async function renderMermaid(code: string): Promise<string> {
  // Remove element with the same ID to avoid errors
  document.getElementById(GRAPH_ID)?.remove();
  const { svg } = await mermaid.render(GRAPH_ID, code);
  return svg;
}
