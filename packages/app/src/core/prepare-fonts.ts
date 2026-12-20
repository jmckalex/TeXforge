/**
 * When the core prepares, by itself, what each engine needs once (core's `prepareAhead`, in worker
 * threads): the formats of pdfLaTeX, LuaLaTeX, XeLaTeX and the dvips route, LuaLaTeX's font cache
 * (its font name database and Latin Modern) and XeTeX's font list, so that the first document of
 * each engine need not wait for them. It starts once the core's warm-up is over (which builds
 * pdfLaTeX's format at once when there is none), and each item waits until no session has worked
 * for a moment and the computer is not busy, or half a minute at most. What is made already costs
 * a worker's look at a file or two, so after the first launch this is cheap.
 *
 *   TEXFORGE_PREPARE=0          never (TEXFORGE_PREPARE_FONTS=0, its earlier name, too)
 *   TEXFORGE_PREPARE=1          also under TEXFORGE_HEADLESS (the tests leave it off otherwise)
 *   TEXFORGE_PREPARE_MS         the delay after the core starts, in ms, before the first look
 *                               (default 0; TEXFORGE_PREPARE_FONTS_MS, its earlier name, too)
 *   TEXFORGE_PREPARE_WAIT_MS    the longest an item waits for a quiet computer (default 30 s)
 */

export const PREPARE_DELAY_MS = 0;

export function preparation(env: Readonly<Record<string, string | undefined>>): { delayMs: number; maxWaitMs?: number } | null {
  const on = env.TEXFORGE_PREPARE ?? env.TEXFORGE_PREPARE_FONTS;
  if (on === '0') return null;
  if (env.TEXFORGE_HEADLESS === '1' && on !== '1') return null;
  const raw = env.TEXFORGE_PREPARE_MS ?? env.TEXFORGE_PREPARE_FONTS_MS;
  const ms = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  const wait = env.TEXFORGE_PREPARE_WAIT_MS?.trim() ? Number(env.TEXFORGE_PREPARE_WAIT_MS) : NaN;
  return { delayMs: Number.isFinite(ms) && ms >= 0 ? ms : PREPARE_DELAY_MS, ...(Number.isFinite(wait) && wait >= 0 ? { maxWaitMs: wait } : {}) };
}
