/**
 * When the core prepares XeTeX's font list by itself: some time after it starts, so that the first
 * XeLaTeX document need not wait for fontconfig's scan of the TeX installation's fonts and the
 * computer's (core's `prepareXeTeXFonts`, in a worker thread of its own; a session opened meanwhile
 * waits for the same run). Nothing is scanned when the list is already made for this installation
 * and these fonts, so after the first launch this costs a few file checks.
 *
 *   TEXFORGE_PREPARE_FONTS=0     never
 *   TEXFORGE_PREPARE_FONTS=1     also under TEXFORGE_HEADLESS (the tests leave it off otherwise)
 *   TEXFORGE_PREPARE_FONTS_MS    the delay after the core starts, in ms (default 30 s)
 */

export const PREPARE_FONTS_DELAY_MS = 30_000;

export function fontPreparation(env: Readonly<Record<string, string | undefined>>): { delayMs: number } | null {
  const on = env.TEXFORGE_PREPARE_FONTS;
  if (on === '0') return null;
  if (env.TEXFORGE_HEADLESS === '1' && on !== '1') return null;
  const raw = env.TEXFORGE_PREPARE_FONTS_MS;
  const ms = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  return { delayMs: Number.isFinite(ms) && ms >= 0 ? ms : PREPARE_FONTS_DELAY_MS };
}
