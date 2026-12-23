/**
 * The Inspector's Labels section, its logic (pure; labels-section.ts draws it): for a path statement,
 * its segments and the labels on each (packages/tikz pathnodes.ts), the choices each list offers and
 * which is chosen, what cannot be chosen and why, the key the Inspector is drawn again by, and the
 * label a node on the canvas is.
 */

import { PATH_LABEL_PLACES, pathLabels, labelSegments, type LabelSide, type NodeSpec, type PathLabel, type LabelSegment, type Picture, type Statement } from '@texforge/tikz';

/** The place list's words, in order along the segment. */
export const PLACE_WORDS: readonly string[] = Object.keys(PATH_LABEL_PLACES).sort((a, b) => PATH_LABEL_PLACES[a]! - PATH_LABEL_PLACES[b]!);

export const SIDE_WORDS: Readonly<Record<LabelSide, string>> = {
  auto: 'auto (left)',
  swap: 'auto, swapped',
  above: 'above',
  below: 'below',
  left: 'left',
  right: 'right',
  on: 'on the line',
};

/** The value of the place list that stands for an after-node at its own point. */
export const AT_POINT = '';
/** The value of the place list that stands for a `pos=` number. */
export const AT_POS = 'pos';

export interface SegmentView {
  segment: LabelSegment;
  index: number;
  /** As the structure list writes an edge: "(a) → (b)". */
  words: string;
  labels: PathLabel[];
}

/** A statement's segments, each with its labels, in the text's order. */
/** A segment's end as the structure list and the Segments section write it: a node's name bare, `(search)` as search; a coordinate in its parentheses. */
export const endWords = (end: string): string => /^\(([^(),\s]+)\)$/.exec(end)?.[1] ?? end;

export function segmentsView(text: string, pic: Picture, st: Statement): SegmentView[] {
  const labels = pathLabels(text, pic, st);
  return labelSegments(text, st).map((segment, index) => ({ segment, index, words: `${endWords(segment.from) || '…'} → ${endWords(segment.to)}`, labels: labels.filter((l) => l.segment === index) }));
}

/** The place list: its choices and the one chosen. */
export function placeChoices(l: PathLabel): { value: string; options: Array<[string, string]> } {
  const options: Array<[string, string]> = [];
  if (!l.inside) options.push([AT_POINT, 'at its point']);
  for (const w of PLACE_WORDS) options.push([w, w]);
  let value: string;
  if (l.pos === null) value = l.placeKey ? AT_POS : AT_POINT;
  else value = PLACE_WORDS.find((w) => Math.abs(PATH_LABEL_PLACES[w]! - l.pos!) < 1e-9) ?? AT_POS;
  // a written pos= is shown as it is, even at a word's place
  if (l.placeKey?.startsWith('pos')) value = AT_POS;
  if (value === AT_POS) options.push([AT_POS, l.placeKey ?? `pos=${l.pos}`]);
  return { value, options };
}

/** The side list: its choices and the one chosen (another side, `above left`, shown as it is written). */
export function sideChoices(l: PathLabel): { value: string; options: Array<[string, string]> } {
  const options: Array<[string, string]> = (Object.keys(SIDE_WORDS) as LabelSide[]).map((s) => [s, SIDE_WORDS[s]]);
  if (l.side === null) options.push(['', l.sideText]);
  return { value: l.side ?? '', options };
}

/**
 * Why `auto` and `sloped` would do nothing for a label, or null: TikZ turns a node to its segment,
 * or puts it to a side of it, only when it is placed along the segment.
 */
export function placeNeeded(l: PathLabel): string | null {
  return l.pos === null && !l.placeKey ? 'At its point: auto and sloped act on a label placed along the segment; choose a place first' : null;
}

/** What the section shows, for the Inspector's key: segments, labels and their settings. */
export function labelsKey(text: string, pic: Picture, st: Statement): string {
  return JSON.stringify(segmentsView(text, pic, st).map((s) => [s.words, s.labels.map((l) => [l.text, l.placeKey, l.pos, l.side, l.sideText, l.sloped, l.textColour, l.fill, l.inside])]));
}

/** The label a node of the statement is (a node the canvas hit), or null. */
export function labelOfSpec(text: string, pic: Picture, st: Statement, spec: NodeSpec): number | null {
  return pathLabels(text, pic, st).find((l) => l.spec.span.from === spec.span.from)?.index ?? null;
}

/** A number typed for `pos`: from 0 to 1, or why not. */
export function posProblem(v: number): string | null {
  return Number.isFinite(v) && v >= 0 && v <= 1 ? null : 'a place along the segment is a number from 0 (its start) to 1 (its end)';
}
