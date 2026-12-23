/**
 * Layers (docs/22 §5, "Layers: `pgfonlayer`, with `\pgfdeclarelayer` and `\pgfsetlayers`"; §8 stage
 * 6): the layers a paper declares and their order read from its preamble (and the picture), the
 * layer an item is on, and edits that move a statement to a layer, send it to the back or bring it
 * to the front across layers. Source order stays: an item goes on a layer where it is, in a
 * `pgfonlayer` round it (a block it was in is closed before it and opened again after it), so a
 * node is still named before what refers to it.
 *
 * A layer the paper does not have is asked for as data, the preamble lines to add (stage 5's
 * library mechanism adds them on Apply, as it adds `\usetikzlibrary`): `\pgfdeclarelayer{…}` and
 * the whole order again in `\pgfsetlayers{…}` (the last one in the preamble is the one TeX uses).
 */
import type { Replacement } from './edit.ts';
import { containerOf, indentAt, indentUnit, lineEnd, lineStart, startsLine, endsLine, tidy } from './layout.ts';
import type { Item, Picture, Scope } from './parse.ts';
import { flatItems } from './parse.ts';
import { unwrapScope, wrapItems } from './scope.ts';

export interface Layers {
  /** Declared layers (by `\pgfdeclarelayer`, or the backgrounds library's `background`), and main. */
  declared: string[];
  /** The order TeX draws them in, back to front (`\pgfsetlayers`; only main when never set). */
  order: string[];
  /** The backgrounds library is loaded (its `background` layer, `on background layer`). */
  backgrounds: boolean;
}

/** What a layer needs in the preamble: lines to add (data for the library mechanism). */
export interface PreambleNeed {
  lines: string[];
}

/** Text with its comments blanked (a `%` not after a backslash, to the end of its line). */
function uncommented(s: string): string {
  return s.replace(/(^|[^\\])%.*$/gm, '$1');
}

/**
 * The layers of a paper, from its preamble (and a picture, which may declare its own), in the
 * order TeX reads them: `\usetikzlibrary{…backgrounds…}` declares `background` and sets
 * background, main; `\pgfdeclarelayer{x}` declares x; `\pgfsetlayers{…}` sets the order.
 */
export function layersOf(preamble: string, pic?: Picture): Layers {
  const s = uncommented(preamble + '\n' + (pic?.text ?? ''));
  const out: Layers = { declared: ['main'], order: ['main'], backgrounds: false };
  const re = /\\(usetikzlibrary|pgfdeclarelayer|pgfsetlayers)\s*\{([^{}]*)\}/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const names = m[2]!.split(',').map((x) => x.trim()).filter(Boolean);
    if (m[1] === 'usetikzlibrary') {
      if (names.includes('backgrounds')) {
        out.backgrounds = true;
        if (!out.declared.includes('background')) out.declared.push('background');
        out.order = ['background', 'main'];
      }
    } else if (m[1] === 'pgfdeclarelayer') {
      for (const n of names) if (!out.declared.includes(n)) out.declared.push(n);
    } else out.order = names;
  }
  return out;
}

/**
 * A layer's name as the preamble lines that cross a process boundary may have it (checked again by
 * main: app shared/picture-api.ts `checkPreambleLines`, which must agree): trimmed, a letter, then
 * up to 39 letters, digits, spaces, `_` and `-`.
 */
export const LAYER_NAME = /^[A-Za-z][A-Za-z0-9 _-]{0,39}$/;

/**
 * A preamble line an Apply may add, in its canonical form (names trimmed, no spaces round the
 * commas): exactly `\pgfdeclarelayer{NAME}` or `\pgfsetlayers{NAME,…}` naming main (at most 32
 * layers), each NAME a `LAYER_NAME`; null for anything else.
 */
export function preambleLine(line: string): string | null {
  const d = /^\\pgfdeclarelayer\{([^{}]*)\}$/.exec(line);
  if (d) {
    const n = d[1]!.trim();
    return LAYER_NAME.test(n) ? `\\pgfdeclarelayer{${n}}` : null;
  }
  const s = /^\\pgfsetlayers\{([^{}]*)\}$/.exec(line);
  if (!s) return null;
  const names = s[1]!.split(',').map((x) => x.trim());
  if (names.length > 32 || !names.every((n) => LAYER_NAME.test(n)) || !names.includes('main')) return null;
  return `\\pgfsetlayers{${names.join(',')}}`;
}

/**
 * What the picture session puts before the main file (core picture/session.ts `#copyText`, beside
 * macros.ts `librariesLine`) for the layers a picture's body uses (`\begin{pgfonlayer}{X}`, names
 * of `LAYER_NAME`; others are left to TeX) that the paper's preamble (its text before
 * `\begin{document}`; a whole main file may be given) and the body do not have in their order: the
 * lines the window would add on Apply (`declareLayer`), `background` at the back and any other at
 * the front (as `sendToBack` and `bringToFront` choose), run at `\begin{document}` so that the
 * working copy typesets before Apply has put them in the preamble. '' when nothing is missing.
 * (`on background layer` needs the backgrounds library, which this does not load.)
 */
export function layersLine(preamble: string, body: string): string {
  const cut = preamble.search(/\\begin\s*\{document\}/);
  const layers = layersOf((cut >= 0 ? preamble.slice(0, cut) : preamble) + '\n' + body);
  const used: string[] = [];
  const re = /\\(?:begin\s*\{pgfonlayer\}|pgfonlayer)\s*\{([^{}]*)\}/g;
  const s = uncommented(body);
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const n = m[1]!.trim();
    if (LAYER_NAME.test(n) && !layers.order.includes(n) && !used.includes(n)) used.push(n);
  }
  if (used.length === 0) return '';
  const order = [...layers.order];
  if (!order.includes('main')) order.push('main');
  for (const n of used) {
    if (n === 'background') order.unshift(n);
    else order.push(n);
  }
  const declare = used.filter((n) => !layers.declared.includes(n)).map((n) => `\\pgfdeclarelayer{${n}}`);
  return `\\AtBeginDocument{\\ifdefined\\pgfdeclarelayer${declare.join('')}\\pgfsetlayers{${order.join(',')}}\\fi}`;
}

/** The layer a scope puts its items on, or null when it does not. */
function scopeLayer(pic: Picture, s: Scope): string | null {
  if (s.env === 'pgfonlayer' && s.arg) return pic.text.slice(s.arg.from + 1, s.arg.to - 1).trim();
  if (s.options?.list.some((o) => o.key === 'on background layer')) return 'background';
  return null;
}

/** The layer an item is drawn on: its innermost `pgfonlayer` (or `on background layer` scope), else main. */
export function layerOf(pic: Picture, item: Item): string {
  const entry = flatItems(pic.items).find((x) => x.item === item || (x.item.kind === item.kind && x.item.span.from === item.span.from && x.item.span.to === item.span.to));
  for (const s of [...(entry?.scopes ?? [])].reverse()) {
    const l = scopeLayer(pic, s);
    if (l) return l;
  }
  return 'main';
}

/**
 * The preamble lines that make `layer` usable, put at the back or the front of the order; null
 * when it already is in the order.
 */
export function declareLayer(layers: Layers, layer: string, where: 'back' | 'front'): PreambleNeed | null {
  if (layers.order.includes(layer)) return null;
  const lines: string[] = [];
  if (!layers.declared.includes(layer)) lines.push(`\\pgfdeclarelayer{${layer}}`);
  const order = where === 'back' ? [layer, ...layers.order] : [...layers.order, layer];
  if (!order.includes('main')) order.push('main');
  lines.push(`\\pgfsetlayers{${order.join(',')}}`);
  return { lines };
}

export interface LayerEdit {
  reps: Replacement[];
  /** Preamble lines the layer needs, when the paper does not have it yet. */
  preamble: PreambleNeed | null;
}

/**
 * Move an item to a layer (`main` takes it off every layer): the `pgfonlayer` it is alone in gets
 * the new name (or goes, for main); one it shares is closed before it and opened again after it;
 * elsewhere a `pgfonlayer` is put round it. A layer not in the order is put at the back
 * (`where`) and asked for in `preamble`. Null when the item is not in the picture, or shares a
 * line with the items next to it inside a layer.
 */
export function moveToLayer(pic: Picture, item: Item, layer: string, layers: Layers, where: 'back' | 'front' = 'back'): LayerEdit | null {
  const at = containerOf(pic, item);
  if (!at) return null;
  const real = (at.scope ? at.scope.items : pic.items)[at.index]!;
  const current = layerOf(pic, real);
  const preamble = layer === 'main' ? null : declareLayer(layers, layer, where);
  if (current === layer) return { reps: [], preamble: null };
  const host = at.scope;
  const text = pic.text;
  if (host && host.env === 'pgfonlayer' && host.arg && host.end) {
    if (host.items.length === 1) {
      if (layer === 'main') {
        const r = unwrapScope(pic, host);
        return r ? { reps: r, preamble } : null;
      }
      return { reps: [{ from: host.arg.from, to: host.arg.to, insert: `{${layer}}` }], preamble };
    }
    // a block shared with others: closed before the item and opened again after it
    if (!startsLine(text, real.span.from) || !endsLine(text, real.span.to)) return null;
    const ind = indentAt(text, host.begin.from);
    const step = indentUnit(pic);
    const name = current;
    const before = host.items.slice(0, at.index);
    const after = host.items.slice(at.index + 1);
    const s = lineStart(text, real.span.from);
    const e = lineEnd(text, real.span.to);
    const reps: Replacement[] = [];
    const open = layer === 'main' ? '' : `${ind}\\begin{pgfonlayer}{${layer}}\n`;
    const close = layer === 'main' ? '' : `\n${ind}\\end{pgfonlayer}`;
    if (before.length > 0) reps.push({ from: s, to: s, insert: `${ind}\\end{pgfonlayer}\n${open}` });
    else {
      // the block's opening line goes: the item now opens it (or is outside it)
      const headEnd = host.arg.to;
      if (startsLine(text, host.begin.from) && /^[ \t]*$/.test(text.slice(headEnd, lineEnd(text, headEnd)))) reps.push({ from: lineStart(text, host.begin.from), to: Math.min(text.length, lineEnd(text, headEnd) + 1), insert: '' });
      else reps.push({ from: host.begin.from, to: headEnd, insert: '' });
      if (open) reps.push({ from: s, to: s, insert: open });
    }
    if (after.length > 0) reps.push({ from: e, to: e, insert: `${close}\n${ind}\\begin{pgfonlayer}{${name}}` });
    else {
      if (startsLine(text, host.end.from) && /^[ \t]*$/.test(text.slice(host.end.to, lineEnd(text, host.end.to)))) reps.push({ from: lineStart(text, host.end.from), to: Math.min(text.length, lineEnd(text, host.end.to) + 1), insert: '' });
      else reps.push({ from: host.end.from, to: host.end.to, insert: '' });
      if (close) reps.push({ from: e, to: e, insert: close });
    }
    // on main the item comes out one step
    if (layer === 'main') {
      for (let k = s; k <= real.span.to; ) {
        const ke = lineEnd(text, k);
        if (text.startsWith(ind + step, k)) reps.push({ from: k + ind.length, to: k + ind.length + step.length, insert: '' });
        k = ke + 1;
      }
    }
    const t = tidy(text, merge(reps));
    return t ? { reps: t, preamble } : null;
  }
  if (layer === 'main') {
    // on a layer by an `on background layer` scope or an outer pgfonlayer: not undone here
    return null;
  }
  const r = wrapItems(pic, [real], { env: 'pgfonlayer', layer });
  return r ? { reps: r, preamble } : null;
}

/** Insertions at one offset made one (in order), so that the replacements stay apart. */
function merge(reps: Replacement[]): Replacement[] {
  const out: Replacement[] = [];
  for (const r of reps) {
    const same = out.find((o) => o.from === r.from && o.to === r.from && r.to === r.from);
    if (same) same.insert += r.insert;
    else out.push({ ...r });
  }
  return out;
}

/** The back-most layer, with what the preamble needs for it (a `background` layer when there is none below main). */
function end(layers: Layers, where: 'back' | 'front'): string {
  const i = layers.order.indexOf('main');
  const ends = where === 'back' ? layers.order.slice(0, Math.max(0, i)) : layers.order.slice(i + 1);
  if (ends.length > 0) return where === 'back' ? ends[0]! : ends[ends.length - 1]!;
  return where === 'back' ? 'background' : 'foreground';
}

/**
 * Send an item to the back across layers: onto the back-most layer (declared `background` when
 * the paper has none below main), where it is in the source. Nothing when it is already there.
 */
export function sendToBack(pic: Picture, item: Item, layers: Layers): LayerEdit | null {
  return moveToLayer(pic, item, end(layers, 'back'), layers, 'back');
}

/** Bring an item to the front across layers: onto the front-most layer (`foreground` declared when there is none above main). */
export function bringToFront(pic: Picture, item: Item, layers: Layers): LayerEdit | null {
  return moveToLayer(pic, item, end(layers, 'front'), layers, 'front');
}
