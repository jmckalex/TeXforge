/**
 * Before MuPDF loads (render.ts imports this first): in the application's bundle (out/mcp.mjs,
 * bin/build.ts) MuPDF's wasm is copied beside it, and is handed to MuPDF as bytes, read through
 * Electron's file system (which reads inside app.asar), rather than leaving MuPDF to find it by
 * URL. From source nothing is beside this file, and MuPDF finds its own.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const g = globalThis as { $libmupdf_wasm_Module?: { wasmBinary?: Uint8Array } };
try {
  const beside = fileURLToPath(new URL('mupdf-wasm.wasm', import.meta.url));
  if (!g.$libmupdf_wasm_Module && fs.existsSync(beside)) g.$libmupdf_wasm_Module = { wasmBinary: fs.readFileSync(beside) };
} catch {
  // not a file URL: MuPDF finds its wasm itself
}
