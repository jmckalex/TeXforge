/**
 * Graphics files (docs/21): MetaPost, Metafont and PostScript files, which the window draws in the preview
 * (core's graphics/ session) when their tab is shown, and edits in their own modes. A graphics
 * file is never a project's TeX document: it is shown while its tab is, and the TeX document comes
 * back with a tab that is not one.
 */
export type GraphicsFileKind = 'metapost' | 'metafont' | 'postscript';

/** What draws a graphics file, as the status bar names it. */
export const GRAPHICS_DRAWN_BY: Record<GraphicsFileKind, string> = { metapost: 'MetaPost', metafont: 'Metafont', postscript: 'Ghostscript' };

/** The kind of a graphics file by its name (as core's graphics/kind.ts), else null. */
export function graphicsFileKind(file: string | null | undefined): GraphicsFileKind | null {
  if (!file) return null;
  if (/\.mp$/i.test(file)) return 'metapost';
  if (/\.mf$/i.test(file)) return 'metafont';
  if (/\.(?:ps|eps|epsf|epsi)$/i.test(file)) return 'postscript';
  return null;
}
