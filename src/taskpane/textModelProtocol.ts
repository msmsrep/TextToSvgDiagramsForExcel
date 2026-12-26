// The messages between the task pane (textModelClient.ts) and the text
// model's worker (textModelWorker.ts), one request at a time:
//   status   -> status (whether the model is in this browser)
//   load     -> progress* then loaded (downloads what is missing, loads it on the GPU)
//   complete -> answer (the model's text for the prompt)
//   any failure -> error (tooLong when the text does not fit the model)

/** A model file, as models.json lists it. */
export type ModelFile = { name: string; size: number; sha256: string };
/** models.json's textModel; files over webPartSize are served in parts (scripts/model-parts.js). */
export type ModelEntry = { name: string; release: string; webPartSize: number; files: ModelFile[] };

/** Whether the model is in this browser; "outdated" when only another model (an earlier one) is. */
export type DownloadState = "downloaded" | "outdated" | "missing";

export type WorkerRequest =
  | { type: "status"; model: ModelEntry; baseUrl: string }
  | { type: "load"; model: ModelEntry; baseUrl: string }
  | { type: "complete"; prompt: string; maxTokens: number; temperature: number };

export type WorkerResponse =
  | { type: "status"; state: DownloadState }
  | { type: "progress"; loaded: number; total: number }
  | { type: "loaded" }
  | { type: "answer"; text: string }
  | { type: "error"; message: string; tooLong?: boolean };
