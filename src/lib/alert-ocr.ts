// OCR of a bank e-mail alert screenshot, entirely on this server: tesseract.js with its
// WebAssembly engine and the language models vendored in ocr/traineddata (spa + eng).
// No cloud service and no runtime download — the container has neither internet access
// nor a writable filesystem, which is why every path below points at files that ship
// with the app (see next.config.ts outputFileTracingIncludes and the Dockerfile).
//
// tesseract.js runs its engine in a Node worker thread; the worker script is loaded by
// path at runtime, and in a Next standalone build that path is not traced, so the route
// names it explicitly (workerPath) — in dev the same path exists in node_modules. The
// wasm core is a plain require inside the worker, so it rides along with the traced
// node_modules. cacheMethod "none" keeps the worker from reading or writing a
// traineddata cache — the language models come straight from ocr/traineddata.
import path from "node:path";
import { createWorker } from "tesseract.js";

const LANG_PATH = path.join(process.cwd(), "ocr", "traineddata");
const WORKER_PATH = path.join(process.cwd(), "node_modules", "tesseract.js", "src", "worker-script", "node", "index.js");

/** OCR one image, Spanish and English both loaded (alerts name banks and shops in either). */
export async function ocrAlertImage(image: Buffer): Promise<string> {
  const worker = await createWorker(["spa", "eng"], 1, {
    langPath: LANG_PATH,
    workerPath: WORKER_PATH,
    cacheMethod: "none",
  });
  try {
    const { data } = await worker.recognize(image);
    return data.text;
  } finally {
    await worker.terminate();
  }
}
