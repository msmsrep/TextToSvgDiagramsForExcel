// ONNX Runtime Web's files, as build.js puts them in dist/ (ort/<version>/,
// the WASM in parts) and defines __ORT_ASSETS__ for both bundles.

declare const __ORT_ASSETS__: { dir: string; loader: string; wasm: { name: string; size: number } };

export const ORT_ASSETS =
  typeof __ORT_ASSETS__ === "undefined"
    ? // Unbundled (the tests): nothing to download.
      { dir: "ort/", loader: "", wasm: { name: "", size: 0 } }
    : __ORT_ASSETS__;
