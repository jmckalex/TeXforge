/**
 * What a picture window's Apply changes in the paper's preamble besides its libraries and layers
 * (docs/22 §8 "Named styles UI and the window's menu, as built"): the named styles' intents
 * (named.ts `PreambleStyleIntent`: a style defined, a field, a key or a shading set) and new
 * colours (colours.ts `defineColourChange`), made against the main file's text as it is at Apply,
 * in the same change as the libraries (libraries.ts `preambleChanges`); and the picture session's
 * line that defines the new colours before Apply, beside named.ts `stylesLine`.
 *
 * The window sends intents, never preamble text: the project window makes each change again
 * against its own text, and refuses the Apply when one cannot be made.
 */
import { defineColourChange, documentColours } from './colours.ts';
import { applyReplacements } from './edit.ts';
import { preambleChanges } from './libraries.ts';
import { checkStyleIntent, preambleStyleChange, type PreambleStyleIntent } from './named.ts';

/** A colour picked in the window (not one the paper has), written `\definecolor{name}{HTML}{RRGGBB}` on Apply. */
export interface NewColour {
  /** Letters and digits, a letter first (defineColourChange's rule). */
  name: string;
  /** `#rrggbb`. */
  hex: string;
}

/** The most style intents one Apply (or one candidate) may carry. */
export const STYLE_INTENTS_MAX = 32;
/** The most new colours one Apply (or one candidate) may carry. */
export const NEW_COLOURS_MAX = 16;

const COLOUR_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;

/** A new colour from another process, checked; `hex` given back as `#rrggbb` in lower case. Null when it does not pass. */
export function checkNewColour(x: unknown): NewColour | null {
  if (typeof x !== 'object' || x === null) return null;
  const r = x as Record<string, unknown>;
  if (typeof r.name !== 'string' || !COLOUR_NAME.test(r.name) || typeof r.hex !== 'string') return null;
  const h = /^#?([0-9A-Fa-f]{6})$/.exec(r.hex);
  return h ? { name: r.name, hex: `#${h[1]!.toLowerCase()}` } : null;
}

/**
 * The styles and colours of an Apply or a candidate, checked as they cross from the picture
 * window: at most `STYLE_INTENTS_MAX` intents, each passing named.ts `checkStyleIntent`; at most
 * `NEW_COLOURS_MAX` colours, each passing `checkNewColour`, no name twice. Absent: none. Null when
 * anything does not pass (all are refused).
 */
export function checkPreambleExtra(styles: unknown, colours: unknown): { styles: PreambleStyleIntent[]; colours: NewColour[] } | null {
  const out: { styles: PreambleStyleIntent[]; colours: NewColour[] } = { styles: [], colours: [] };
  if (styles !== undefined && styles !== null) {
    if (!Array.isArray(styles) || styles.length > STYLE_INTENTS_MAX) return null;
    for (const s of styles) {
      const it = checkStyleIntent(s);
      if (!it) return null;
      out.styles.push(it);
    }
  }
  if (colours !== undefined && colours !== null) {
    if (!Array.isArray(colours) || colours.length > NEW_COLOURS_MAX) return null;
    for (const c of colours) {
      const nc = checkNewColour(c);
      if (!nc || out.colours.some((x) => x.name === nc.name)) return null;
      out.colours.push(nc);
    }
  }
  return out;
}

/**
 * What the picture session runs at `\begin{document}` so that the working copy typesets with the
 * colours it will define on Apply: `\definecolor{name}{HTML}{RRGGBB}` for each (checked again
 * here); '' for none.
 */
export function coloursLine(colours: readonly NewColour[]): string {
  const defs = colours.map(checkNewColour).filter((c): c is NewColour => c !== null);
  if (defs.length === 0) return '';
  return `\\AtBeginDocument{\\ifdefined\\definecolor${defs.map((c) => `\\definecolor{${c.name}}{HTML}{${c.hex.slice(1).toUpperCase()}}`).join('')}\\fi}`;
}

/** The one replacement that turns `a` into `b`: their common start and end left alone. Null when they are equal. */
function spanBetween(a: string, b: string): { from: number; to: number; insert: string } | null {
  if (a === b) return null;
  let p = 0;
  const n = Math.min(a.length, b.length);
  while (p < n && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let s = 0;
  while (s < n - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  return { from: p, to: a.length - s, insert: b.slice(p, b.length - s) };
}

export interface PreambleEdits {
  /** Replacements in the main file's text (not overlapping, in order): its preamble only. */
  changes: Array<{ from: number; to: number; insert: string }>;
  /** The libraries added (the preamble did not load them). */
  libraries: string[];
  /** The layers' lines added. */
  lines: string[];
  /** The styles changed or defined, by name. */
  styles: string[];
  /** The colours defined. */
  colours: string[];
  /** The package lines added (`\usepackage{tikz-cd}` for a new diagram: packages/tikz `usepackageChangeFor`). */
  packages: string[];
}

/**
 * Everything an Apply adds to a main file's preamble, as replacements in its text: the libraries
 * and the layers' lines (libraries.ts `preambleChanges`, unchanged when there is nothing else),
 * then each style intent in order (named.ts `preambleStyleChange`, against the text with the
 * changes before it), then each new colour (`defineColourChange`; one the text already defines
 * with the same value is left alone). With styles or colours, the changes are given as one
 * replacement of the preamble's changed part. An error in words when an intent cannot be made (its
 * style is not defined as the window read it, a new style's name is taken) or a colour's name is
 * the paper's with another value.
 */
export function preambleEdits(text: string, o: { libraries?: readonly string[]; lines?: readonly string[]; styles?: readonly PreambleStyleIntent[]; colours?: readonly NewColour[]; packages?: readonly string[] }): PreambleEdits | { error: string } {
  const base = preambleChanges(text, o.libraries ?? [], o.lines ?? [], o.packages ?? []);
  const styles = o.styles ?? [];
  const colours = o.colours ?? [];
  if (styles.length === 0 && colours.length === 0) return { ...base, styles: [], colours: [] };
  let t = applyReplacements(text, base.changes);
  const named: string[] = [];
  for (const it of styles) {
    const reps = preambleStyleChange(t, it);
    if (!reps) return { error: it.kind === 'define' ? `the preamble cannot take the new style “${it.name}”: the name is taken, or the preamble has no place for it` : `the preamble’s style “${it.name}” is not as the picture window read it: open the picture again` };
    t = applyReplacements(t, reps);
    if (!named.includes(it.name)) named.push(it.name);
  }
  const defined: string[] = [];
  for (const c of colours) {
    const change = defineColourChange(t, c.name, c.hex);
    if (!change) {
      const have = documentColours(t).colours.find((x) => x.name === c.name);
      if (have && have.hex === c.hex.toLowerCase()) continue;
      return { error: have ? `the paper has a colour “${c.name}” already` : `the colour “${c.name}” cannot be defined in the preamble` };
    }
    t = applyReplacements(t, [change]);
    defined.push(c.name);
  }
  const span = spanBetween(text, t);
  return { changes: span ? [span] : [], libraries: base.libraries, lines: base.lines, styles: named, colours: defined, packages: base.packages };
}
