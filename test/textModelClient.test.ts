import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserTextModel, CanceledError, isTextModelSupported, TextTooLongError } from "../src/taskpane/textModelClient";
import type { WorkerRequest, WorkerResponse } from "../src/taskpane/textModelProtocol";

class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage: ((e: { data: WorkerResponse }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  requests: WorkerRequest[] = [];
  terminated = false;
  constructor() { FakeWorker.all.push(this); }
  postMessage(request: WorkerRequest) { this.requests.push(request); }
  terminate() { this.terminated = true; }
  answer(data: WorkerResponse) { this.onmessage!({ data }); }
}

const newModel = () => new BrowserTextModel("w.js", "https://example.test/dist/");
const options = { maxTokens: 10, temperature: 0 };
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

beforeEach(() => {
  FakeWorker.all = [];
  vi.stubGlobal("Worker", FakeWorker);
});
afterEach(() => vi.unstubAllGlobals());

async function loadedModel() {
  const model = newModel();
  const loading = model.load();
  FakeWorker.all[0].answer({ type: "loaded" });
  await loading;
  return model;
}

describe("BrowserTextModel", () => {
  it("starts a new worker and loads again after a failure", async () => {
    const model = await loadedModel();
    const failed = model.complete("p", options);
    await flush();
    FakeWorker.all[0].answer({ type: "error", message: "device lost" });
    await expect(failed).rejects.toThrow("device lost");
    expect(FakeWorker.all[0].terminated).toBe(true);

    const next = model.complete("p", options);
    await flush();
    FakeWorker.all[1].answer({ type: "loaded" });
    await flush();
    FakeWorker.all[1].answer({ type: "answer", text: "ok" });
    expect(await next).toBe("ok");
    expect(FakeWorker.all[1].requests.map((r) => r.type)).toEqual(["load", "complete"]);
  });

  it("starts a new worker after the script failed to load", async () => {
    const model = newModel();
    const failed = model.downloadState();
    FakeWorker.all[0].onerror!({ message: "" });
    await expect(failed).rejects.toThrow("The text model failed to start.");

    const next = model.downloadState();
    FakeWorker.all[1].answer({ type: "status", state: "downloaded" });
    expect(await next).toBe("downloaded");
  });

  it("keeps the loaded model when only the text is too long", async () => {
    const model = await loadedModel();
    const failed = model.complete("p", options);
    await flush();
    FakeWorker.all[0].answer({ type: "error", message: "long", tooLong: true });
    await expect(failed).rejects.toBeInstanceOf(TextTooLongError);
    expect(FakeWorker.all[0].terminated).toBe(false);
  });

  it("rejects the request in progress on cancel", async () => {
    const model = newModel();
    const loading = model.load();
    model.cancel();
    await expect(loading).rejects.toBeInstanceOf(CanceledError);
    expect(FakeWorker.all[0].terminated).toBe(true);
  });
});

describe("isTextModelSupported", () => {
  const stub = (keys: () => Promise<string[]>) => {
    vi.stubGlobal("navigator", { gpu: { requestAdapter: async () => ({}) } });
    vi.stubGlobal("caches", { keys });
  };

  it("needs storage the browser lets the site use", async () => {
    stub(async () => []);
    expect(await isTextModelSupported()).toBe(true);
    stub(async () => { throw new DOMException("denied", "SecurityError"); });
    expect(await isTextModelSupported()).toBe(false);
  });
});
