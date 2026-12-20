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
import type { ModelEntry, ModelFile, WorkerRequest, WorkerResponse } from "./textModelProtocol";


const CACHE_NAME = "text-to-mermaid-model";
const TOP_P = 0.9;

type GenAiConfig = {
  model: {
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

// Chromium's Cache Storage refuses an entry of about 290 MB ("Unexpected
// internal error"; 260 MB is fine), so a large file is kept in parts.
const PART_SIZE = 64 * 1024 * 1024;

/** The cache keys of a file: itself, or ?part=N for each part of a large one. */
function partUrls(baseUrl: string, model: ModelEntry, file: ModelFile): string[] {
  const url = fileUrl(baseUrl, model, file.name);
  const parts = Math.ceil(file.size / PART_SIZE);
  return parts <= 1 ? [url] : Array.from({ length: parts }, (_, k) => `${url}?part=${k}`);
}

async function isDownloaded(model: ModelEntry, baseUrl: string): Promise<boolean> {
  const cache = await caches.open(CACHE_NAME);
  for (const file of model.files) {
    for (const url of partUrls(baseUrl, model, file)) {
      if (!(await cache.match(url))) return false;
    }
  }
  return true;
}

/** Puts every file in the cache, reporting the bytes as they come, and drops other models' files. */
async function download(model: ModelEntry, baseUrl: string) {
  const cache = await caches.open(CACHE_NAME);
  const keep = new Set(model.files.flatMap((f) => partUrls(baseUrl, model, f)));
  for (const request of await cache.keys()) {
    if (!keep.has(request.url)) await cache.delete(request);
  }
  const total = model.files.reduce((sum, f) => sum + f.size, 0);
  let done = 0;
  for (const file of model.files) {
    const urls = partUrls(baseUrl, model, file);
    const missing = [];
    for (const url of urls) {
      if (!(await cache.match(url))) missing.push(url);
    }
    if (missing.length === 0) {
      done += file.size;
      post({ type: "progress", loaded: done, total });
      continue;
    }
    const response = await fetch(fileUrl(baseUrl, model, file.name));
    if (!response.ok || !response.body) {
      throw new Error(`${file.name}: HTTP ${response.status}`);
    }
    // Each part is stored once it is complete, so an interrupted download
    // leaves only whole parts, and the file is checked by its size.
    const reader = response.body.getReader();
    let received = 0;
    let lastPercent = -1;
    // Bytes of the last chunk read that belong to the next part.
    let rest = new Uint8Array(0);
    const tooLong = async () => {
      await reader.cancel();
      for (const url of urls) await cache.delete(url);
      return new Error(`${file.name}: more than the expected ${file.size} bytes`);
    };
    for (const [k, url] of urls.entries()) {
      const part = new Uint8Array(Math.min(PART_SIZE, file.size - k * PART_SIZE));
      let filled = 0;
      while (filled < part.length) {
        let chunk = rest;
        if (chunk.length === 0) {
          const { done: end, value } = await reader.read();
          if (end) {
            throw new Error(`${file.name}: expected ${file.size} bytes, got ${received}`);
          }
          chunk = value;
        }
        const take = Math.min(chunk.length, part.length - filled);
        part.set(chunk.subarray(0, take), filled);
        rest = chunk.subarray(take);
        filled += take;
        received += take;
        const percent = Math.floor(((done + received) / total) * 100);
        if (percent !== lastPercent) {
          lastPercent = percent;
          post({ type: "progress", loaded: done + received, total });
        }
      }
      if (k === urls.length - 1 && rest.length > 0) throw await tooLong();
      await cache.put(url, new Response(part));
    }
    if (!(await reader.read()).done) throw await tooLong();
    done += file.size;
  }
}

/** A file from the cache, put back together from its parts. */
async function cachedBytes(model: ModelEntry, baseUrl: string, name: string): Promise<Uint8Array> {
  const file = model.files.find((f) => f.name === name);
  if (!file) throw new Error(`models.json lists no ${name}.`);
  const cache = await caches.open(CACHE_NAME);
  const bytes = new Uint8Array(file.size);
  let offset = 0;
  for (const url of partUrls(baseUrl, model, file)) {
    const response = await cache.match(url);
    if (!response) throw new Error(`${name} is not downloaded.`);
    const part = new Uint8Array(await response.arrayBuffer());
    bytes.set(part, offset);
    offset += part.length;
  }
  if (offset !== file.size) throw new Error(`${name} is damaged; download it again.`);
  return bytes;
}

const cachedJson = async (model: ModelEntry, baseUrl: string, name: string) =>
  JSON.parse(new TextDecoder().decode(await cachedBytes(model, baseUrl, name)));

async function load(model: ModelEntry, baseUrl: string): Promise<Loaded> {
  await download(model, baseUrl);
  const [graph, data, tokenizerJson, tokenizerConfig, config] = await Promise.all([
    cachedBytes(model, baseUrl, "model.onnx"),
    cachedBytes(model, baseUrl, "model.onnx.data"),
    cachedJson(model, baseUrl, "tokenizer.json"),
    cachedJson(model, baseUrl, "tokenizer_config.json"),
    cachedJson(model, baseUrl, "genai_config.json") as Promise<GenAiConfig>,
  ]);
  // The WASM files sit next to this worker's script (build.js copies them).
  ort.env.wasm.wasmPaths = new URL("./", location.href).href;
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

  let ids = tokenizer.encode(prompt, { add_special_tokens: false }).ids.map(BigInt);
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
      post({ type: "status", downloaded: await isDownloaded(request.model, request.baseUrl) });
    } else if (request.type === "load") {
      loaded ??= await load(request.model, request.baseUrl);
      post({ type: "loaded" });
    } else {
      if (!loaded) throw new Error("The model is not loaded.");
      post({ type: "answer", text: await complete(loaded, request.prompt, request.maxTokens, request.temperature) });
    }
  } catch (err) {
    post({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
