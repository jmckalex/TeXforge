/**
 * Graphics files: MetaPost (`.mp`), Metafont (`.mf`) and PostScript (`.ps`, `.eps`, `.epsf`,
 * `.epsi`) are drawn, not typeset (docs/21). A session whose main file is one draws it
 * (graphics/session.ts).
 */

export type GraphicsKind = 'metapost' | 'metafont' | 'postscript';

const METAPOST = /\.mp$/i;
const METAFONT = /\.mf$/i;
const POSTSCRIPT = /\.(?:ps|eps|epsf|epsi)$/i;
const EPS = /\.(?:eps|epsf|epsi)$/i;

/** What a file is drawn with, from its name; null for a file that is not a graphics file. */
export function graphicsKind(file: string): GraphicsKind | null {
  if (METAPOST.test(file)) return 'metapost';
  if (METAFONT.test(file)) return 'metafont';
  if (POSTSCRIPT.test(file)) return 'postscript';
  return null;
}

/** Encapsulated PostScript: drawn cropped to its bounding box. */
export function isEps(file: string): boolean {
  return EPS.test(file);
}
