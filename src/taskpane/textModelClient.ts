// The task pane's side of the text model (textModelWorker.ts): one request at
// a time, and Cancel stops the worker, which is started again when needed.

import models from "../../models.json";
import type { CompleteFn } from "../core/textModel";
import { ORT_ASSETS } from "./textModelAssets";
import type { DownloadState, ModelEntry, WorkerRequest, WorkerResponse } from "./textModelProtocol";

/** The model the add-in uses: models.json, as for the desktop app. */
export const TEXT_MODEL: ModelEntry = models.textModel;

/** The download size in bytes: the model and ONNX Runtime Web's WASM. */
export const textModelSize = (model: ModelEntry = TEXT_MODEL) =>
  model.files.reduce((sum, f) => sum + f.size, ORT_ASSETS.wasm.size);

type NavigatorGpu = { gpu?: { requestAdapter(): Promise<unknown | null> } };

/**
 * Whether this browser can run the model: WebGPU with an adapter, Web Workers
 * and Cache Storage. Without WebGPU the model is far too slow (§14.8).
 */
export async function isTextModelSupported(): Promise<boolean> {
  const gpu = (navigator as Navigator & NavigatorGpu).gpu;
  try {
    if (!gpu || typeof Worker === "undefined" || typeof caches === "undefined") {
      return false;
    }
    // Fails where the browser blocks this site's storage, as for a frame with third-party cookies off.
    await caches.keys();
    return (await gpu.requestAdapter()) !== null;
  } catch {
    return false;
  }
}

/** The request was stopped with cancel(). */
export class CanceledError extends Error {
  constructor() {
    super("Canceled");
    this.name = "CanceledError";
  }
}

/** The text does not fit the model. */
export class TextTooLongError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TextTooLongError";
  }
}

export class BrowserTextModel {
  private worker: Worker | undefined;
  private pending: { reject(e: Error): void } | undefined;
  private loaded = false;

  /**
   * @param workerUrl the worker script (textModelWorker.js, next to taskpane.js)
   * @param baseUrl where models/<name>/ is (the add-in's own folder)
   */
  constructor(
    private readonly workerUrl: string,
    private readonly baseUrl: string,
    private readonly model: ModelEntry = TEXT_MODEL,
  ) {}

  /** Whether every file of the model is already in this browser, or only an earlier model. */
  async downloadState(): Promise<DownloadState> {
    const response = await this.send({ type: "status", model: this.model, baseUrl: this.baseUrl });
    return response.type === "status" ? response.state : "missing";
  }

  /** Downloads what is missing and loads the model on the GPU. */
  async load(onProgress: (loaded: number, total: number) => void = () => {}): Promise<void> {
    if (this.loaded) return;
    await this.send({ type: "load", model: this.model, baseUrl: this.baseUrl }, onProgress);
    this.loaded = true;
  }

  /** Runs the model on a prompt (load() first). */
  readonly complete: CompleteFn = async (prompt, { maxTokens, temperature }) => {
    await this.load();
    const response = await this.send({ type: "complete", prompt, maxTokens, temperature });
    return response.type === "answer" ? response.text : "";
  };

  /** Stops the download or generation in progress; its promise rejects with CanceledError. */
  cancel() {
    this.stopWorker();
    this.pending?.reject(new CanceledError());
    this.pending = undefined;
  }

  private stopWorker() {
    this.worker?.terminate();
    this.worker = undefined;
    this.loaded = false;
  }

  private send(request: WorkerRequest, onProgress?: (loaded: number, total: number) => void): Promise<WorkerResponse> {
    if (this.pending) {
      return Promise.reject(new Error("The text model is busy."));
    }
    const worker = (this.worker ??= new Worker(this.workerUrl, { type: "module" }));
    return new Promise<WorkerResponse>((resolve, reject) => {
      this.pending = { reject };
      const done = () => {
        this.pending = undefined;
        worker.onmessage = null;
        worker.onerror = null;
      };
      worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
        const response = e.data;
        if (response.type === "progress") {
          onProgress?.(response.loaded, response.total);
          return;
        }
        done();
        if (response.type === "error" && response.tooLong) {
          reject(new TextTooLongError(response.message));
        } else if (response.type === "error") {
          // The worker may be beyond repair (a lost GPU device, a failed WASM start): the next request starts a new one.
          this.stopWorker();
          reject(new Error(response.message));
        } else {
          resolve(response);
        }
      };
      worker.onerror = (e) => {
        done();
        this.stopWorker();
        reject(new Error(e.message || "The text model failed to start."));
      };
      worker.postMessage(request);
    });
  }
}
