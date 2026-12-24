/**
 * The Inspector's Styles and Make Style from Selection… (docs/22 §8, "Named styles UI and the
 * window's menu, as built"), the logic without the page: which named styles the selection can
 * take and which it has, what applying one writes and the keys it then covers, a style's
 * definition edited wherever it is (the picture's part as text, the preamble's as an intent the
 * window holds until Apply), and a new style from the selection. styles-panel.ts draws them;
 * main.ts makes the edits, one transaction each.
 */

import {
  applyStyleToItems,
  appliedStyles,
  colourHex,
  coveredKeys,
  dropCoveredKeys,
  makeStyle,
  namedStyles,
  parsePicture,
  removeStyleFromItems,
  setStyleField,
  setStyleShading,
  shadingOf,
  styleKeysOf,
  styleNameProblem,
  type Item,
  type NamedStyle,
  type Palette,
  type Picture,
  type Replacement,
  type Shading,
  type StyleEdit,
  type StyleField,
} from '@texforge/tikz';

import { withIntent, type PreambleWork } from './preamble-work.ts';

/** The fields a style's editor shows (the style panel's, without a polygon's sides). */
export const STYLE_FIELDS: readonly StyleField[] = ['color', 'width', 'dash', 'arrows', 'fill', 'pattern', 'patternColor', 'opacity', 'corners', 'shape', 'innerSep', 'minSize', 'textWidth', 'align'];

/**
 * The named styles to list: those in force where the first selected item is (packages/tikz
 * `namedStyles` with `at`), or every one the picture can use when nothing is selected.
 */
export function stylesFor(pic: Picture, preamble: string, items: readonly Item[], colours: ReadonlySet<string>): NamedStyle[] {
  const first = items[0];
  return namedStyles(pic, preamble, { ...(first ? { at: first.span.from } : {}), colours });
}

export type Applied = 'on' | 'off' | 'some';

/** Whether each style is on every selected item, on some, or on none (their own option lists). */
export function appliedStates(pic: Picture, items: readonly Item[], styles: readonly NamedStyle[]): Map<string, Applied> {
  const names = new Set(styles.map((s) => s.name));
  const count = new Map<string, number>();
  for (const it of items) for (const n of new Set(appliedStyles(pic, it, names).map((x) => x.name))) count.set(n, (count.get(n) ?? 0) + 1);
  return new Map(styles.map((s) => {
    const n = count.get(s.name) ?? 0;
    return [s.name, n === 0 ? 'off' : n === items.length ? 'on' : 'some'] as const;
  }));
}

/** How many arguments must be asked for before a style can go on an item (0: none; it takes none, or has a default). */
export const argsToAsk = (s: NamedStyle): number => (s.args > 0 && s.default === null ? s.args : 0);

/** Where a style's definition in effect is, in words. */
export const whereWords = (s: NamedStyle): string => (s.where === 'preamble' ? 'preamble' : s.where === 'scope' ? 'a scope' : 'picture');

/** A style's swatch: its stroke and fill as CSS colours (null: it sets none, or one that cannot be resolved). */
export function swatchOf(s: NamedStyle, palette: Palette): { stroke: string | null; fill: string | null } {
  return { stroke: s.swatch.stroke ? colourHex(s.swatch.stroke, palette) : null, fill: s.swatch.fill ? colourHex(s.swatch.fill, palette) : null };
}

/** A style's value for each field of its editor (the last key for each wins, as TeX reads them). */
export function styleValues(s: NamedStyle): Map<StyleField, string> {
  return new Map(s.sets.map((x) => [x.field, x.value]));
}

/** A style's shading, read from its keys as style.ts reads a statement's (null: none, or one of its own). */
export function styleShading(s: NamedStyle): Shading | null {
  if (s.shading.length === 0) return null;
  const pic = parsePicture(`\\begin{tikzpicture}\\path[${s.shading.join(', ')}];\\end{tikzpicture}`);
  const st = pic.items[0];
  return st && st.kind === 'statement' ? shadingOf(pic.text, st).shading : null;
}

/** An edit of the source pane, and the window's preamble work after it (null: unchanged). */
export interface WindowEdit {
  reps: Replacement[];
  work: PreambleWork | null;
}

/** A style put on the selected items: the edit, and those that cannot take it. An error when it needs arguments not given. */
export function applyNamed(pic: Picture, items: readonly Item[], style: NamedStyle, value?: string | readonly string[]): { reps: Replacement[]; skipped: Item[] } | { error: string } {
  if (!style.applicable) return { error: style.why ?? `“${style.name}” cannot be put on an item` };
  if (argsToAsk(style) > 0 && (value === undefined || (Array.isArray(value) ? value.some((v) => v.trim() === '') : (value as string).trim() === ''))) return { error: `“${style.name}” takes ${style.args === 1 ? 'an argument' : `${style.args} arguments`}` };
  return applyStyleToItems(pic, items, style, value);
}

/** A style taken off the selected items. */
export const removeNamed = (pic: Picture, items: readonly Item[], name: string): Replacement[] => removeStyleFromItems(pic, items, name);

/** The selected items' own keys a style on them now covers, as written (the offer after applying it). */
export function coveredTexts(pic: Picture, items: readonly Item[], style: NamedStyle, colours: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const it of items) for (const o of coveredKeys(pic, it, style, colours)) out.push(pic.text.slice(o.span.from, o.span.to));
  return out;
}

/** Those keys dropped: one edit. */
export function dropCovered(pic: Picture, items: readonly Item[], style: NamedStyle, colours: ReadonlySet<string>): Replacement[] {
  return items.flatMap((it) => dropCoveredKeys(pic, it, style, colours));
}

/** A style edit as the window makes it: the picture's part as text, the preamble's as an intent added to the work. */
function asWindowEdit(edit: StyleEdit | null, work: PreambleWork): WindowEdit | { error: string } {
  if (!edit) return { error: 'not one this style takes here: change it in the source' };
  if (!edit.intent) return { reps: edit.picture, work: null };
  const next = withIntent(work, edit.intent);
  if (!next) return { error: 'too many changes to the preamble’s styles at once: Apply first' };
  return { reps: edit.picture, work: next };
}

/** A field of a style set in its definition, wherever it is (`preamble`: the window's, with its work made). */
export function editStyleField(pic: Picture, preamble: string, work: PreambleWork, style: NamedStyle, field: StyleField, value: string | null, colours: ReadonlySet<string>): WindowEdit | { error: string } {
  return asWindowEdit(setStyleField(pic, preamble, style, field, value, { colours }), work);
}

/** A style's shading set in its definition. */
export function editStyleShading(pic: Picture, preamble: string, work: PreambleWork, style: NamedStyle, shading: Shading | null, replaceFill: boolean): WindowEdit | { error: string } {
  return asWindowEdit(setStyleShading(pic, preamble, style, shading, replaceFill), work);
}

/** What Make Style from Selection… offers: the first item's style keys, each ticked when every selected item has it. */
export function makeKeys(pic: Picture, items: readonly Item[]): Array<{ key: string; ticked: boolean }> {
  const lists = items.map((it) => styleKeysOf(pic, it).map((k) => k.replace(/\s+/g, ' ').trim()));
  const first = lists.find((l) => l.length > 0);
  if (!first) return [];
  const own = lists.filter((l) => l.length > 0);
  return [...new Set(first)].map((key) => ({ key, ticked: own.every((l) => l.includes(key)) }));
}

/** Why a new style's name will not do (packages/tikz `styleNameProblem`, against the styles the picture can use), or null. */
export function makeNameProblem(pic: Picture, preamble: string, name: string, colours: ReadonlySet<string>): string | null {
  return styleNameProblem(name, namedStyles(pic, preamble, { colours }), colours);
}

/** A new style from the selection (packages/tikz `makeStyle`): the edit (its preamble part as an intent), and the items left as they were. */
export function makeFromSelection(
  pic: Picture,
  items: readonly Item[],
  o: { name: string; keys: readonly string[]; where: 'picture' | 'preamble'; preamble: string; colours: ReadonlySet<string>; work: PreambleWork },
): (WindowEdit & { skipped: number; definition: string }) | { error: string } {
  if (o.keys.length === 0) return { error: 'tick at least one key' };
  const made = makeStyle(pic, items, o.name, { where: o.where, preamble: o.preamble, keys: o.keys, colours: o.colours });
  if ('error' in made) return made;
  let work: PreambleWork | null = null;
  if (made.intent) {
    work = withIntent(o.work, made.intent);
    if (!work) return { error: 'too many changes to the preamble’s styles at once: Apply first' };
  }
  return { reps: made.picture, work, skipped: made.skipped.length, definition: made.definition };
}
