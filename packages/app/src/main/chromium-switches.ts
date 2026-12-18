/**
 * Chromium switches the app sets before it is ready, for memory (handover/app-memory.md).
 *
 * `disable-gpu-rasterization`: the window's tiles (the editor's text, the side bar, the toolbars)
 * are drawn by the renderer's raster threads on the CPU instead of by the GPU process; compositing
 * stays on the GPU, and the preview's pages are canvases composited as they are, never rastered
 * (preview `layer2d`). With GPU rasterisation (Skia Graphite on Metal) the GPU process held about
 * 410 MB more whenever anything was drawn (at launch, while typing, while a document opened),
 * released only after 2–3 s of quiet: 500–600 MB instead of 100–200. Measured without it: typing
 * latency and scrolling unchanged (120 frames a second in the preview and the editor).
 *
 *   TEXFORGE_GPU_RASTER=1   leaves Chromium's default (GPU rasterisation), for comparison
 */

export function memorySwitches(env: Readonly<Record<string, string | undefined>>): Array<[string, string?]> {
  const out: Array<[string, string?]> = [];
  if (env.TEXFORGE_GPU_RASTER !== '1') out.push(['disable-gpu-rasterization']);
  return out;
}
