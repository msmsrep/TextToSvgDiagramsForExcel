// Runs the text-to-Mermaid model in a Web Worker with ONNX Runtime Web on
// WebGPU (desktop design §14.8), so the task pane stays responsive. The model's
// files come from the add-in's own site and are kept in Cache Storage, so they
// are downloaded once and work offline afterwards. Nothing is sent anywhere:
// the text never leaves this worker.
//
// textModelClient.ts sends it the messages of textModelProtocol.ts, one at a time.

import { Tokenizer } from "@huggingface/tokenizers";
import * as ort from "onnxruntime-web/webgpu";
import { isComplete } from "../core/textModel";
import { ORT_ASSETS } from "./textModelAssets";
import type { DownloadState, ModelEntry, WorkerRequest, WorkerResponse } from "./textModelProtocol";


const CACHE_NAME = "text-to-mermaid-model";
const TOP_P = 0.9;

type GenAiConfig = {
  model: {
    context_length: number;
    eos_token_id: number | number[];
    vocab_size: number;
    decoder: {
      head_size: number;
      num_key_value_heads: number;
      num_hidden_layers: number;
      outputs: Record<"present_key_names" | "present_value_names" | "present_conv_names" | "present_recurrent_names", string>;
    };
  };
};

type Loaded = { session: ort.InferenceSession; tokenizer: Tokenizer; config: GenAiConfig };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (message: WorkerResponse) => scope.postMessage(message);
const fileUrl = (baseUrl: string, model: ModelEntry, file: string) => new URL(`models/${model.name}/${file}`, baseUrl).href;

let loaded: Loaded | undefined;

/** The text and the answer do not fit the model's context. */
class TooLongError extends Error {}

/** A file to download and keep: one of the model's, or ONNX Runtime Web's WASM. */
type Item = { url: string; size: number; name: string; sha256?: string };

function items(model: ModelEntry, baseUrl: string): Item[] {
  const files = model.files.map((f) => ({ url: fileUrl(baseUrl, model, f.name), size: f.size, name: f.name, sha256: f.sha256 }));
  const { dir, wasm } = ORT_ASSETS;
  // build.js puts ONNX Runtime Web beside this worker's script.
  return [...files, { url: new URL(dir + wasm.name, location.href).href, size: wasm.size, name: wasm.name }];
}

/**
 * The URLs an item is served and cached under: itself, or <file>.partN for a
 * file over webPartSize (scripts/model-parts.js). The site serves files of at
 * most 25 MiB, and Chromium's Cache Storage refuses an entry of about 290 MB.
 */
function partUrls(model: ModelEntry, item: Item): string[] {
  const parts = Math.ceil(item.size / model.webPartSize);
  return parts <= 1 ? [item.url] : Array.from({ length: parts }, (_, k) => `${item.url}.part${k}`);
}

const partSize = (model: ModelEntry, item: Item, k: number) => Math.min(model.webPartSize, item.size - k * model.webPartSize);

/**
 * Whether the cache has a part at its right size. The URL alone does not tell:
 * a changed file or webPartSize is served under the same names.
 */
async function hasPart(cache: Cache, url: string, size: number): Promise<boolean> {
  const response = await cache.match(url);
  return response !== undefined && (await response.blob()).size === size;
}

async function downloadState(model: ModelEntry, baseUrl: string): Promise<DownloadState> {
  const cache = await caches.open(CACHE_NAME);
  for (const item of items(model, baseUrl)) {
    for (const [k, url] of partUrls(model, item).entries()) {
      if (!(await hasPart(cache, url, partSize(model, item, k)))) {
        return (await hasOtherModel(cache, model, baseUrl)) ? "outdated" : "missing";
      }
    }
  }
  return "downloaded";
}

/** Whether the cache has files of another model, which download() replaces. */
async function hasOtherModel(cache: Cache, model: ModelEntry, baseUrl: string): Promise<boolean> {
  const models = new URL("models/", baseUrl).href;
  const current = fileUrl(baseUrl, model, "");
  return (await cache.keys()).some(({ url }) => url.startsWith(models) && !url.startsWith(current));
}

/**
 * Puts every item in the cache, part by part, reporting the bytes as they
 * come, and drops what no longer belongs (another model, another version of
 * ONNX Runtime Web). A part is stored only once complete and of the right
 * size, so an interrupted download leaves only whole parts.
 */
async function download(model: ModelEntry, baseUrl: string) {
  const all = items(model, baseUrl);
  const cache = await caches.open(CACHE_NAME);
  const keep = new Set(all.flatMap((item) => partUrls(model, item)));
  for (const request of await cache.keys()) {
    if (!keep.has(request.url)) await cache.delete(request);
  }
  const total = all.reduce((sum, item) => sum + item.size, 0);
  let done = 0;
  let lastPercent = -1;
  const progress = (loaded: number) => {
    const percent = Math.floor((loaded / total) * 100);
    if (percent !== lastPercent) {
      lastPercent = percent;
      post({ type: "progress", loaded, total });
    }
  };
  for (const item of all) {
    for (const [k, url] of partUrls(model, item).entries()) {
      const size = partSize(model, item, k);
      if (await hasPart(cache, url, size)) {
        done += size;
        progress(done);
        continue;
      }
      // Not through the HTTP cache: the model would be kept twice.
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok || !response.body) {
        throw new Error(`${item.name}: HTTP ${response.status}`);
      }
      const part = new Uint8Array(size);
      let filled = 0;
      const reader = response.body.getReader();
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        if (filled + value.length > size) {
          await reader.cancel();
          throw new Error(`${item.name}: more than the expected ${item.size} bytes`);
        }
        part.set(value, filled);
        filled += value.length;
        progress(done + filled);
      }
      if (filled !== size) {
        throw new Error(`${item.name}: expected ${item.size} bytes, got less`);
      }
      await cache.put(url, new Response(part));
      done += size;
    }
  }
}

/** An item from the cache, put back together from its parts, or undefined when it is not the file models.json names. */
async function cachedBytes(model: ModelEntry, item: Item): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const cache = await caches.open(CACHE_NAME);
  const bytes = new Uint8Array(item.size);
  let offset = 0;
  for (const url of partUrls(model, item)) {
    const response = await cache.match(url);
    if (!response) return undefined;
    const part = new Uint8Array(await response.arrayBuffer());
    if (offset + part.length > item.size) return undefined;
    bytes.set(part, offset);
    offset += part.length;
  }
  if (offset !== item.size) return undefined;
  if (item.sha256) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const hex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
    if (hex !== item.sha256) return undefined;
  }
  return bytes;
}

/** An item's bytes; one that is damaged or out of date is dropped and downloaded once more. */
async function itemBytes(model: ModelEntry, baseUrl: string, item: Item): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = await cachedBytes(model, item);
  if (bytes) return bytes;
  const cache = await caches.open(CACHE_NAME);
  const drop = () => Promise.all(partUrls(model, item).map((url) => cache.delete(url)));
  await drop();
  await download(model, baseUrl);
  const again = await cachedBytes(model, item);
  if (again) return again;
  await drop();
  throw new Error(`${item.name} does not match models.json.`);
}

async function load(model: ModelEntry, baseUrl: string): Promise<Loaded> {
  await download(model, baseUrl);
  const all = items(model, baseUrl);
  const bytes = (name: string) => itemBytes(model, baseUrl, all.find((item) => item.name === name)!);
  const json = async (name: string) => JSON.parse(new TextDecoder().decode(await bytes(name)));
  // One at a time: a damaged one is downloaded again, with its own progress.
  const graph = await bytes("model.onnx");
  const data = await bytes("model.onnx.data");
  const wasm = await bytes(ORT_ASSETS.wasm.name);
  const tokenizerJson = await json("tokenizer.json");
  const tokenizerConfig = await json("tokenizer_config.json");
  const config: GenAiConfig = await json("genai_config.json");
  // The WASM comes from the cache (the site serves it in parts); its small
  // loader is fetched from beside this worker's script.
  ort.env.wasm.wasmBinary = wasm;
  ort.env.wasm.wasmPaths = { mjs: new URL(ORT_ASSETS.dir + ORT_ASSETS.loader, location.href).href };
  // Outputs that become the next step's inputs (KV cache, conv and recurrent
  // states) stay on the GPU: copying them back is 6 times slower (§14.8).
  const session = await ort.InferenceSession.create(graph, {
    executionProviders: ["webgpu"],
    externalData: [{ path: "model.onnx.data", data }],
    preferredOutputLocation: Object.fromEntries(stateOutputs(config).map((name) => [name, "gpu-buffer"])),
  });
  const missing = stateOutputs(config).filter((name) => !session.outputNames.includes(name));
  if (missing.length > 0) {
    throw new Error(`The model has no output ${missing[0]}.`);
  }
  return { session, tokenizer: new Tokenizer(tokenizerJson, tokenizerConfig), config };
}

/**
 * The outputs carried to the next step, named as in genai_config.json:
 * present.N.key and .value for attention layers, present.N.conv and
 * .recurrent for linear attention layers (every 4th layer is attention).
 */
function stateOutputs(config: GenAiConfig): string[] {
  const { num_hidden_layers: layers, outputs } = config.model.decoder;
  const names: string[] = [];
  for (let i = 0; i < layers; i++) {
    const attention = (i + 1) % 4 === 0;
    const patterns = attention
      ? [outputs.present_key_names, outputs.present_value_names]
      : [outputs.present_conv_names, outputs.present_recurrent_names];
    names.push(...patterns.map((p) => p.replace("%d", String(i))));
  }
  return names;
}

/** present.N.key -> past_key_values.N.key, present.N.conv -> past.N.conv. */
const pastName = (present: string) =>
  present.replace(/^present\.(\d+)\.(key|value)$/, "past_key_values.$1.$2").replace(/^present\./, "past.");

/** The next token: the most likely one, or with temperature a draw from the top-p tokens. */
function nextToken(logits: Float32Array, temperature: number): number {
  if (temperature <= 0) {
    let best = 0;
    for (let i = 1; i < logits.length; i++) if (logits[i] > logits[best]) best = i;
    return best;
  }
  const ids = Array.from(logits.keys()).sort((a, b) => logits[b] - logits[a]);
  const max = logits[ids[0]];
  const weights = ids.map((i) => Math.exp((logits[i] - max) / temperature));
  const sum = weights.reduce((a, b) => a + b, 0);
  let kept = 0;
  let mass = 0;
  while (kept < ids.length && mass < TOP_P * sum) mass += weights[kept++];
  let r = Math.random() * mass;
  for (let k = 0; k < kept; k++) {
    r -= weights[k];
    if (r <= 0) return ids[k];
  }
  return ids[kept - 1];
}

async function complete({ session, tokenizer, config }: Loaded, prompt: string, maxTokens: number, temperature: number) {
  const { vocab_size: vocab, eos_token_id } = config.model;
  let ids = tokenizer.encode(prompt, { add_special_tokens: false }).ids.map(BigInt);
  // Every token of the prompt costs GPU memory, and past the context the answer falls apart.
  if (ids.length + maxTokens > config.model.context_length) {
    throw new TooLongError(`The text is too long: ${ids.length} tokens.`);
  }
  const eos = new Set(Array.isArray(eos_token_id) ? eos_token_id : [eos_token_id]);
  const { num_key_value_heads: kvHeads, head_size: headSize } = config.model.decoder;

  const state: Record<string, ort.Tensor> = {};
  for (const name of session.inputNames) {
    if (!name.startsWith("past")) continue;
    const meta = session.inputMetadata.find((m) => m.name === name);
    const shape = meta && meta.isTensor ? meta.shape : [];
    // Empty KV cache; conv and recurrent states start at zero.
    const dims = /key|value/.test(name)
      ? [1, kvHeads, 0, headSize]
      : shape.map((d) => (typeof d === "number" ? d : 1));
    state[name] = new ort.Tensor("float32", new Float32Array(dims.reduce((a, b) => a * b, 1)), dims);
  }

  const answer: number[] = [];
  let past = 0;
  try {
    for (let step = 0; step < maxTokens; step++) {
      const n = ids.length;
      const result = await session.run({
        ...state,
        input_ids: new ort.Tensor("int64", BigInt64Array.from(ids), [1, n]),
        attention_mask: new ort.Tensor("int64", new BigInt64Array(past + n).fill(1n), [1, past + n]),
        // Text only: the three rotary sections share the positions.
        position_ids: new ort.Tensor("int64", BigInt64Array.from({ length: 3 * n }, (_, i) => BigInt(past + (i % n))), [3, 1, n]),
      });
      for (const [name, tensor] of Object.entries(result)) {
        if (name === "logits") continue;
        const key = pastName(name);
        if (step > 0) state[key].dispose();
        state[key] = tensor;
      }
      const logits = (await result.logits.getData()) as Float32Array;
      result.logits.dispose();
      const token = nextToken(logits.subarray((n - 1) * vocab, n * vocab), temperature);
      if (eos.has(token)) break;
      answer.push(token);
      past += n;
      ids = [BigInt(token)];
      if (isComplete(tokenizer.decode(answer, { skip_special_tokens: true }))) break;
    }
  } finally {
    for (const tensor of Object.values(state)) {
      if (tensor.location === "gpu-buffer") tensor.dispose();
    }
  }
  return tokenizer.decode(answer, { skip_special_tokens: true }).trim();
}

scope.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const request = e.data;
  try {
    if (request.type === "status") {
      post({ type: "status", state: await downloadState(request.model, request.baseUrl) });
    } else if (request.type === "load") {
      loaded ??= await load(request.model, request.baseUrl);
      post({ type: "loaded" });
    } else {
      if (!loaded) throw new Error("The model is not loaded.");
      post({ type: "answer", text: await complete(loaded, request.prompt, request.maxTokens, request.temperature) });
    }
  } catch (err) {
    post({ type: "error", message: err instanceof Error ? err.message : String(err), tooLong: err instanceof TooLongError });
  }
};
