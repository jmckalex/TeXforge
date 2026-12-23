/**
 * The preamble changes a picture window holds until Apply (docs/22 §8, "Named styles UI and the
 * window's menu, as built"): named styles' intents (packages/tikz named.ts `PreambleStyleIntent`:
 * a new style, a field, a key or a shading set in a preamble style) and new colours (a custom pick,
 * `\definecolor{name}{HTML}{…}`). They live in the source pane's state, beside its text, so that
 * one Undo there takes back a style edit's picture part and its preamble part together
 * (`invertedEffects`). The window reads the paper's preamble with them made (`effectivePreamble`),
 * sends them with each candidate (the session defines them at `\begin{document}`), and sends them
 * with Apply, which the project window makes in the main file's preamble in the same Undo step.
 */

import { invertedEffects } from '@codemirror/commands';
import { StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { applyReplacements, defineColourChange, documentColours, NEW_COLOURS_MAX, preambleStyleChange, STYLE_INTENTS_MAX, type NewColour, type PreambleStyleIntent } from '@texforge/tikz';

export interface PreambleWork {
  styles: readonly PreambleStyleIntent[];
  colours: readonly NewColour[];
}

export const NO_WORK: PreambleWork = { styles: [], colours: [] };

/** Set the window's preamble changes (in a transaction of the source pane: one Undo with its text change). */
export const setWork = StateEffect.define<PreambleWork>();

export const workField = StateField.define<PreambleWork>({
  create: () => NO_WORK,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setWork)) v = e.value;
    return v;
  },
});

/** The field, and its Undo: the value before, set again. */
export const preambleWork: Extension = [workField, invertedEffects.of((tr) => (tr.effects.some((e) => e.is(setWork)) ? [setWork.of(tr.startState.field(workField))] : []))];

export const workOf = (s: EditorState): PreambleWork => s.field(workField, false) ?? NO_WORK;

/** Two intents change the same thing (a later one makes an earlier one moot). */
function sameTarget(a: PreambleStyleIntent, b: PreambleStyleIntent): boolean {
  if (a.kind !== b.kind || a.name !== b.name) return false;
  if (a.kind === 'set' && b.kind === 'set') return a.field === b.field;
  if (a.kind === 'key' && b.kind === 'key') return a.key === b.key;
  return true;
}

/**
 * The work with one more intent: an earlier one for the same thing (the same style's field, key or
 * shading, or a new style of the same name) is dropped and this one put last. Null when it would
 * hold more than `STYLE_INTENTS_MAX`.
 */
export function withIntent(w: PreambleWork, intent: PreambleStyleIntent): PreambleWork | null {
  const styles = [...w.styles.filter((x) => !sameTarget(x, intent)), intent];
  return styles.length > STYLE_INTENTS_MAX ? null : { styles, colours: w.colours };
}

/** The work with a new colour (one of the same name replaced); null past `NEW_COLOURS_MAX`. */
export function withColour(w: PreambleWork, c: NewColour): PreambleWork | null {
  const colours = [...w.colours.filter((x) => x.name !== c.name), c];
  return colours.length > NEW_COLOURS_MAX ? null : { styles: w.styles, colours };
}

export interface Effective {
  /** The paper's preamble with the work made. */
  preamble: string;
  /** What Apply sends: the intents and colours that change the preamble (made already, or not makeable here, they are left out). */
  pending: PreambleWork;
  /** Intents that cannot be made against this preamble (their style changed in the paper): what they are, in words. */
  failed: string[];
}

const cache = new WeakMap<PreambleWork, { preamble: string; out: Effective }>();

/**
 * The paper's preamble (the window's copy, `snapshot`) with the work made, in Apply's order: the
 * intents, then the colours. An intent that changes nothing (already so: after an Apply the paper
 * has it) is not pending; nor is a colour the preamble defines with the same value.
 */
export function effectivePreamble(snapshot: string, w: PreambleWork): Effective {
  const hit = cache.get(w);
  if (hit && hit.preamble === snapshot) return hit.out;
  let t = snapshot;
  const styles: PreambleStyleIntent[] = [];
  const colours: NewColour[] = [];
  const failed: string[] = [];
  for (const it of w.styles) {
    const reps = preambleStyleChange(t, it);
    if (reps === null) {
      failed.push(it.kind === 'define' ? `the new style “${it.name}”` : `the preamble’s style “${it.name}”`);
      continue;
    }
    if (reps.length === 0) continue;
    const next = applyReplacements(t, reps);
    if (next === t) continue;
    t = next;
    styles.push(it);
  }
  for (const c of w.colours) {
    const change = defineColourChange(t, c.name, c.hex);
    if (!change) {
      const have = documentColours(t).colours.find((x) => x.name === c.name);
      if (!have || have.hex !== c.hex.toLowerCase()) failed.push(`the colour “${c.name}”`);
      continue;
    }
    t = applyReplacements(t, [change]);
    colours.push(c);
  }
  const out: Effective = { preamble: t, pending: styles.length === 0 && colours.length === 0 ? NO_WORK : { styles, colours }, failed };
  cache.set(w, { preamble: snapshot, out });
  return out;
}

/** A name for a new colour not taken in a palette's names: `colour1`, `colour2`, … */
export function freeColourName(taken: ReadonlySet<string>, stem = 'colour'): string {
  for (let n = 1; ; n++) if (!taken.has(`${stem}${n}`)) return `${stem}${n}`;
}

/** Whether a name may be a new colour's: letters and digits, a letter first (colours.ts `defineColourChange`), and not taken. */
export function colourNameProblem(name: string, taken: ReadonlySet<string>): string | null {
  if (!/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(name)) return 'a colour’s name is letters and digits, a letter first';
  if (taken.has(name)) return `the document has a colour “${name}” already`;
  return null;
}
