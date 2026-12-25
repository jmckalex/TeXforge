/**
 * VS Code colour themes for TeXforge.
 *
 * @license Adapted from Hermes Agent's desktop theme converter
 * (apps/desktop/src/themes/vscode.ts and color.ts), under the MIT License:
 * Copyright (c) 2025 Nous Research. Permission is hereby granted, free of
 * charge, to any person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the Software without
 * restriction, including without limitation the rights to use, copy, modify,
 * merge, publish, distribute, sublicense, and/or sell copies of the Software,
 * and to permit persons to whom the Software is furnished to do so, subject
 * to the following conditions: The above copyright notice and this permission
 * notice shall be included in all copies or substantial portions of the
 * Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
 * EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
 * MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
 * IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
 * DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 * OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
 * USE OR OTHER DEALINGS IN THE SOFTWARE.
 */

export type ThemeKind = 'light' | 'dark';

export interface TokenColorRule {
  name?: string;
  scope?: string | string[];
  settings: {
    foreground?: string;
    background?: string;
    fontStyle?: string;
  };
}

export interface VsCodeTheme {
  name?: string;
  type?: string;
  include?: string;
  colors?: Record<string, string>;
  tokenColors?: TokenColorRule[];
}

export interface ColorTheme {
  id: string;
  name: string;
  kind: ThemeKind;
  background: string;
  vars: Record<string, string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Where the comment starting at `at` ends: the end of its line or its closing mark, else the text's. */
function commentEnd(text: string, at: number): number {
  if (text[at + 1] === '*') {
    const close = text.indexOf('*/', at + 2);
    return close < 0 ? text.length : close + 2;
  }
  let end = at + 2;
  while (end < text.length && text[end] !== '\n' && text[end] !== '\r') end++;
  return end;
}

/** Whether there is only JSON's white space between `from` and `to`. */
function blank(text: string, from: number, to: number): boolean {
  for (let i = from; i < to; i++) if (text[i] !== ' ' && text[i] !== '\n' && text[i] !== '\r' && text[i] !== '\t') return false;
  return true;
}

// Both of these copy the text in pieces, not character by character, which took hundreds of
// megabytes for a file of a few.

/** Remove JSONC comments without touching comment-like text inside strings. */
function withoutComments(text: string): string {
  const pieces: string[] = [];
  let from = 0;
  let string = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (string) {
      if (c === '\\') i++;
      else if (c === '"') string = false;
    } else if (c === '"') string = true;
    else if (c === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
      const end = commentEnd(text, i);
      // one space stands for a comment, and for those that follow it
      if (pieces.length === 0 || !blank(text, from, i)) pieces.push(text.slice(from, i), ' ');
      from = end;
      i = end - 1;
    }
  }
  pieces.push(text.slice(from));
  return pieces.join('');
}

/** Remove commas before a closing bracket, again only outside strings. */
function withoutTrailingCommas(text: string): string {
  const pieces: string[] = [];
  let from = 0;
  let string = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (string) {
      if (c === '\\') i++;
      else if (c === '"') string = false;
    } else if (c === '"') string = true;
    else if (c === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j]!)) j++;
      if (text[j] === '}' || text[j] === ']') {
        pieces.push(text.slice(from, i));
        from = i + 1;
      }
    }
  }
  pieces.push(text.slice(from));
  return pieces.join('');
}

const NOT_A_THEME = 'The theme file is not a VS Code colour theme because it has no colours, token colours or include.';

export function parseThemeFile(text: string): VsCodeTheme {
  let parsed: unknown;
  try {
    parsed = JSON.parse(withoutTrailingCommas(withoutComments(text.replace(/^\uFEFF/, ''))));
  } catch {
    throw new Error('The theme file is not valid JSON with comments.');
  }
  if (!isRecord(parsed)) throw new Error(NOT_A_THEME);
  // an older theme file has its token colours in `settings`, as a .tmTheme does
  const { name, type, include, colors, settings } = parsed;
  const tokenColors = parsed['tokenColors'] ?? (Array.isArray(settings) ? settings : undefined);
  // VS Code reads a file's name here as a grammar in the old XML format
  if (typeof tokenColors === 'string') {
    throw new Error(
      /\.tmTheme\s*$/i.test(tokenColors)
        ? 'The theme uses an old XML .tmTheme file, which TeXforge does not support.'
        : 'The theme tokenColors value must be an array, not a file path.',
    );
  }
  // a part of the wrong type is left out; the entries of `colors` and `tokenColors` are checked where they are read
  const theme: VsCodeTheme = {
    ...(typeof name === 'string' ? { name } : {}),
    ...(typeof type === 'string' ? { type } : {}),
    ...(typeof include === 'string' ? { include } : {}),
    ...(isRecord(colors) ? { colors: colors as Record<string, string> } : {}),
    ...(Array.isArray(tokenColors) ? { tokenColors: tokenColors as TokenColorRule[] } : {}),
  };
  if (theme.colors === undefined && theme.tokenColors === undefined && theme.include === undefined) throw new Error(NOT_A_THEME);
  return theme;
}

// ---------------------------------------------------------------- colours

/** A colour, and the value a property gets: the theme's own text where the theme states it. */
interface Color {
  r: number;
  g: number;
  b: number;
  /** 0 (clear) to 1 (opaque). */
  a: number;
  css: string;
}

/** A derived colour, written `#rrggbb`, or `#rrggbbaa` when it is see-through. */
function rgb(r: number, g: number, b: number, a = 1): Color {
  const [red, green, blue] = [Math.round(r), Math.round(g), Math.round(b)];
  const byte = (v: number): string => Math.round(v).toString(16).padStart(2, '0');
  return { r: red, g: green, b: blue, a, css: `#${byte(red)}${byte(green)}${byte(blue)}${a < 1 ? byte(a * 255) : ''}` };
}

const WHITE = rgb(255, 255, 255);
const BLACK = rgb(0, 0, 0);
const CLEAR = rgb(0, 0, 0, 0);

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** A theme's colour, kept as written; null for anything but `#rgb`, `#rgba`, `#rrggbb` and `#rrggbbaa`. */
function parseColor(value: unknown): Color | null {
  if (typeof value !== 'string' || !HEX_COLOR.test(value)) return null;
  const long = value.length < 7 ? value.replace(/[0-9a-f]/gi, '$&$&') : value;
  const at = (i: number): number => parseInt(long.slice(i, i + 2), 16);
  return { r: at(1), g: at(3), b: at(5), a: long.length === 9 ? at(7) / 255 : 1, css: value };
}

/** `a` toward `b` by `t` (0 to 1), opaque. */
function mix(a: Color, b: Color, t: number): Color {
  return rgb(a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t);
}

/** `color` laid on the opaque `under`: itself when it is opaque. */
function over(color: Color, under: Color): Color {
  return color.a < 1 ? mix(under, color, color.a) : color;
}

/** `color` with `share` of its own alpha. */
function faded(color: Color, share: number): Color {
  return rgb(color.r, color.g, color.b, color.a * share);
}

/** The see-through colour that looks like `target` on `under`, so that what lies between shows through. */
function seeThrough(target: Color, under: Color): Color {
  const share = (t: number, u: number): number => (t > u ? (t - u) / (255 - u) : t < u ? (u - t) / u : 0);
  // the least alpha that keeps every channel in range, on one of hex's steps
  const a = Math.ceil(Math.max(share(target.r, under.r), share(target.g, under.g), share(target.b, under.b), 1 / 255) * 255) / 255;
  const channel = (t: number, u: number): number => Math.min(255, Math.max(0, u + (t - u) / a));
  return rgb(channel(target.r, under.r), channel(target.g, under.g), channel(target.b, under.b), a);
}

/** WCAG's relative luminance, 0 to 1. */
function luminance(color: Color): number {
  const linear = (v: number): number => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
}

/** WCAG's contrast ratio of two opaque colours, 1 to 21. */
function contrast(a: Color, b: Color): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
}

/** Whether black reads better on `color` than white does. */
const isLight = (color: Color): boolean => contrast(color, BLACK) > contrast(color, WHITE);

/**
 * `color` if it reads on every one of `on`, else the first step from it toward white or black that
 * does: toward the side of the surface it is on already first, so that light text stays light.
 * Surfaces too far apart for any one colour to read on all of them (a light theme with a dark side
 * bar, or the reverse) get the shade of it, toward either, that reads best where it reads worst: a
 * warning stays amber there, it does not turn black.
 */
function legible(color: Color, on: readonly Color[], min = 4.5): Color {
  const reads = (c: Color): boolean => on.every((background) => contrast(over(c, background), background) >= min);
  if (reads(color)) return color;
  const from = over(color, on[0]!);
  const poles = luminance(from) > luminance(on[0]!) ? [WHITE, BLACK] : [BLACK, WHITE];
  for (const pole of poles) {
    for (let step = 1; step <= 20; step++) {
      const stepped = mix(from, pole, step / 20);
      if (reads(stepped)) return stepped;
    }
  }
  const worst = (c: Color): number => Math.min(...on.map((background) => contrast(c, background)));
  // every shade but white and black themselves, which have no hue left
  return [BLACK, WHITE]
    .flatMap((toward) => Array.from({ length: 40 }, (_, i) => mix(from, toward, i / 40)))
    .reduce((best, shade) => (worst(shade) > worst(best) ? shade : best));
}

/**
 * What is drawn behind the editor's text, which keeps its own colours (CodeMirror paints its
 * selection behind the text): `color`, made more see-through when `text` would not read on it, laid
 * on `under`. It is never lowered until it can no longer be seen (1.2 : 1 against `under`): a text
 * too faint for 4.5 : 1 beside any visible selection keeps one.
 */
function behindWords(color: Color, text: Color, under: Color): Color {
  const laid = (a: number): Color => mix(under, color, a);
  const reads = (a: number): boolean => contrast(over(text, laid(a)), laid(a)) >= 4.5;
  let a = color.a;
  // a step of hex's alpha at a time
  for (let byte = Math.ceil(color.a * 255) - 1; byte >= 0 && !reads(a) && contrast(laid(byte / 255), under) >= 1.2; byte--) a = byte / 255;
  return a === color.a ? color : rgb(color.r, color.g, color.b, a);
}

/** The text on a surface: the editor's background, white or black, the first of them that reads there. */
function ink(on: Color, pane: Color): Color {
  return [pane, WHITE, BLACK].find((c) => contrast(c, on) >= 4.5) ?? (isLight(on) ? BLACK : WHITE);
}

/** Quieter text: `fg` as far toward the editor's background as still reads on every one of `on`. */
function dim(fg: Color, pane: Color, on: readonly Color[]): Color {
  const solid = over(fg, pane);
  /** The contrast of `color` on the surface where it has least. */
  const worst = (color: Color): number => Math.min(...on.map((background) => contrast(color, background)));
  const shades = Array.from({ length: 21 }, (_, i) => mix(solid, pane, i / 20));
  const quiet = shades.slice(1, 9).reverse().find((shade) => worst(shade) >= 4.5);
  if (quiet) return quiet;
  const full = legible(fg, on);
  // surfaces too far apart for one colour (a light theme with a dark side bar): the best shade there is for all
  return worst(full) >= 4.5 ? full : shades.reduce((best, shade) => (worst(shade) > worst(best) ? shade : best));
}

function themeKind(uiTheme: string | undefined, type: unknown, background: Color | null, text: Color | null): ThemeKind {
  if (uiTheme === 'vs' || uiTheme === 'hc-light') return 'light';
  if (uiTheme === 'vs-dark' || uiTheme === 'hc-black') return 'dark';
  const said = typeof type === 'string' ? type.toLowerCase() : '';
  if (said.includes('light')) return 'light';
  if (said.includes('dark') || said.startsWith('hc')) return 'dark';
  if (background) return isLight(background) ? 'light' : 'dark';
  return text && !isLight(text) ? 'light' : 'dark';
}

// ---------------------------------------------------------------- token colours

// What one theme may bring; the rest is left out. Far above what themes have: the largest of those
// in VS Code and its popular extensions have some hundreds of colours and of selectors, and a few
// tens of selectors in one scope text.
const MAX_SCOPE_SELECTORS = 5000;
const MAX_THEME_SELECTORS = 20_000;
const MAX_THEME_COLORS = 10_000;
const MAX_NAME_LENGTH = 100;
/** For `type` and `fontStyle`, which are words. */
const MAX_WORD_LENGTH = 64;

/** The selectors of a rule's `scope`, a text with commas or a list, at most `max`. */
function selectorsOf(scope: unknown, max: number): string[] {
  const list: unknown[] = typeof scope === 'string' ? scope.split(',', max) : Array.isArray(scope) ? (scope as unknown[]).slice(0, max) : [];
  const selectors: string[] = [];
  for (const one of list) {
    const selector = typeof one === 'string' ? one.trim() : '';
    if (selector !== '') selectors.push(selector);
  }
  return selectors;
}

/** What the rules without a scope set: the last colour each gives. */
function globalColors(tokenColors: unknown): { foreground?: string; background?: string } {
  const found: { foreground?: string; background?: string } = {};
  for (const rule of Array.isArray(tokenColors) ? (tokenColors as unknown[]) : []) {
    if (!isRecord(rule) || !isRecord(rule['settings']) || !(rule['scope'] === undefined || rule['scope'] === '')) continue;
    for (const part of ['foreground', 'background'] as const) {
      const value = rule['settings'][part];
      if (parseColor(value)) found[part] = value as string;
    }
  }
  return found;
}

/** The rules that have an effect, with what of them is read: those without a scope as one, first. */
function trimRules(tokenColors: readonly unknown[]): TokenColorRule[] {
  const settings = globalColors(tokenColors);
  const rules: TokenColorRule[] = Object.keys(settings).length > 0 ? [{ settings }] : [];
  let left = MAX_THEME_SELECTORS;
  for (const rule of tokenColors) {
    if (left === 0) break;
    if (!isRecord(rule) || !isRecord(rule['settings']) || rule['scope'] === undefined || rule['scope'] === '') continue;
    const { foreground, fontStyle } = rule['settings'];
    const own = {
      ...(parseColor(foreground) ? { foreground: foreground as string } : {}),
      ...(typeof fontStyle === 'string' ? { fontStyle: fontStyle.slice(0, MAX_WORD_LENGTH) } : {}),
    };
    if (Object.keys(own).length === 0) continue;
    const scope = selectorsOf(rule['scope'], Math.min(MAX_SCOPE_SELECTORS, left));
    if (scope.length === 0) continue;
    left -= scope.length;
    // one text takes far less room than a list of its parts (a comma in a listed one would split it)
    rules.push({ scope: scope.some((one) => one.includes(',')) ? scope : scope.join(','), settings: own });
  }
  return rules;
}

/**
 * A theme with only what the conversion reads, within the limits above: a package's themes are held
 * in memory and saved, and a small package can hold millions of rules that say nothing. A colour
 * that is none becomes '', so that it still takes the place of an included one.
 */
export function trimTheme(theme: VsCodeTheme): VsCodeTheme {
  const { name, type, include, colors, tokenColors } = theme;
  return {
    ...(name !== undefined ? { name: name.slice(0, MAX_NAME_LENGTH) } : {}),
    ...(type !== undefined ? { type: type.slice(0, MAX_WORD_LENGTH) } : {}),
    ...(include !== undefined ? { include } : {}),
    ...(colors !== undefined
      ? { colors: Object.fromEntries(Object.keys(colors).slice(0, MAX_THEME_COLORS).map((key) => [key, parseColor(colors[key]) ? colors[key]! : ''])) }
      : {}),
    ...(tokenColors !== undefined ? { tokenColors: trimRules(tokenColors) } : {}),
  };
}

/**
 * The themes of a chain of includes as one, given the innermost base first and the including theme
 * last, whose values go over what it includes and whose token rules come after. All at once: merged
 * link by link, everything would be copied again at every link. The limits above hold for the whole,
 * the including theme's colours first.
 */
export function mergeThemes(...themes: readonly VsCodeTheme[]): VsCodeTheme {
  const colors = new Map<string, string>();
  // from the including theme down: the first to state a colour has it
  for (let i = themes.length - 1; i >= 0 && colors.size < MAX_THEME_COLORS; i--) {
    const own = themes[i]!.colors;
    if (!isRecord(own)) continue;
    for (const key of Object.keys(own)) {
      if (!colors.has(key)) colors.set(key, own[key] as string);
      if (colors.size === MAX_THEME_COLORS) break;
    }
  }
  const rules = themes.flatMap((theme) => (Array.isArray(theme.tokenColors) ? theme.tokenColors : []));
  const merged: VsCodeTheme = {
    ...(Object.assign({}, ...themes) as VsCodeTheme),
    colors: Object.fromEntries(colors),
    ...(themes.some((theme) => theme.tokenColors !== undefined) ? { tokenColors: trimRules(rules) } : {}),
  };
  // what is left to follow is what the innermost includes
  const include = themes[0]?.include;
  if (include === undefined) delete merged.include;
  else merged.include = include;
  return merged;
}

/** Light or dark, as the conversion will have it: for the list of themes, which converts none. */
export function vsCodeThemeKind(theme: VsCodeTheme, uiTheme?: string): ThemeKind {
  const colors: Record<string, unknown> = isRecord(theme.colors) ? theme.colors : {};
  const global = globalColors(theme.tokenColors);
  const background = parseColor(colors['editor.background']) ?? parseColor(global.background);
  const text = parseColor(colors['editor.foreground']) ?? parseColor(global.foreground) ?? parseColor(colors['foreground']);
  return themeKind(uiTheme, theme.type, background, text);
}

/** One selector of a `tokenColors` rule: its scope, the scopes around it (nearest first), and what it sets. */
interface Selector {
  scope: string;
  parents: string[];
  foreground: Color | null;
  fontStyle: string | null;
  /** How deep its scope is, and how deep its parents are together: VS Code's ranking. */
  depth: number;
  around: number;
}

/** Whether `selector` covers `scope`: itself and everything below it, so `comment` covers `comment.line.percentage.tex`. */
const covers = (selector: string, scope: string): boolean => scope === selector || (scope[selector.length] === '.' && scope.startsWith(selector));
const depth = (scope: string): number => {
  let parts = 1;
  for (let dot = scope.indexOf('.'); dot >= 0; dot = scope.indexOf('.', dot + 1)) parts++;
  return parts;
};

/** The selectors of `tokenColors`, the less specific before the more, and what its rules without a scope set. */
function tokenRules(tokenColors: unknown): { selectors: Selector[]; foreground: Color | null; background: Color | null } {
  const selectors: Selector[] = [];
  let left = MAX_THEME_SELECTORS;
  for (const rule of Array.isArray(tokenColors) ? (tokenColors as unknown[]) : []) {
    if (!isRecord(rule) || !isRecord(rule['settings']) || rule['scope'] === undefined || rule['scope'] === '') continue;
    const { settings, scope } = rule;
    const color = parseColor(settings['foreground']);
    const fontStyle = typeof settings['fontStyle'] === 'string' ? settings['fontStyle'] : null;
    const texts = selectorsOf(scope, Math.min(MAX_SCOPE_SELECTORS, left));
    left -= texts.length;
    for (const one of texts) {
      const parts = one.split(/\s+/).filter((part) => part !== '>');
      const own = parts.pop();
      if (own === undefined) continue;
      const parents = parts.reverse();
      selectors.push({ scope: own, parents, foreground: color, fontStyle, depth: depth(own), around: parents.reduce((sum, parent) => sum + depth(parent), 0) });
    }
  }
  // VS Code's order: the deeper scope wins, then the deeper chain of parents, then the later rule (the sort keeps it)
  selectors.sort((a, b) => a.depth - b.depth || a.around - b.around);
  const global = globalColors(tokenColors);
  return { selectors, foreground: parseColor(global.foreground), background: parseColor(global.background) };
}

/** Whether `parents` (nearest first) are found, in order, among the scopes around `scopes[at]`. */
function within(parents: readonly string[], scopes: readonly string[], at: number): boolean {
  let i = at - 1;
  return parents.every((parent) => {
    while (i >= 0 && !covers(parent, scopes[i]!)) i--;
    return i-- >= 0;
  });
}

/** What the rules give text in `scopes` (outermost first): each scope's over what the ones around it gave. */
function tokenStyle(selectors: readonly Selector[], scopes: readonly string[]): { foreground: Color | null; fontStyle: string | null; inner: boolean } {
  let foreground: Color | null = null;
  let fontStyle: string | null = null;
  /** A rule for a scope below the language's own gave the colour. */
  let inner = false;
  scopes.forEach((scope, i) => {
    for (const s of selectors) {
      if (!covers(s.scope, scope) || !within(s.parents, scopes, i)) continue;
      if (s.foreground) {
        foreground = s.foreground;
        inner ||= i > 0;
      }
      fontStyle = s.fontStyle ?? fontStyle;
    }
  });
  return { foreground, fontStyle, inner };
}

const TEX = 'text.tex.latex';
const BIB = 'text.bibtex';
const MATH = 'meta.math.block.tex support.class.math.block.tex';

/**
 * The syntax colours (`--syn-<role>`): the language whose text a role mostly colours, the scopes
 * VS Code's grammar gives that text there (outer first), tried in turn until a rule colours one,
 * and the role whose look it takes when none does (the text's colour otherwise).
 */
const SYNTAX: Record<string, { in: string; scopes: readonly string[]; like?: string }> = {
  comment: { in: TEX, scopes: ['comment.line.percentage.tex'] },
  keyword: { in: TEX, scopes: ['keyword.control.preamble.latex', 'keyword.control.tex', 'storage.type.function.latex'] },
  command: { in: TEX, scopes: ['support.function.general.latex', 'entity.name.function'] },
  env: { in: TEX, scopes: ['variable.parameter.function.latex', 'support.class.latex', 'entity.name.type'] },
  heading: { in: TEX, scopes: ['meta.function.section.latex entity.name.section.latex', 'markup.heading.latex'] },
  math: { in: TEX, scopes: [MATH, 'string.other.math', 'markup.math', 'constant.numeric.math.tex'] },
  'math-delim': { in: TEX, scopes: [`${MATH} punctuation.definition.string.begin.tex`], like: 'math' },
  'math-command': { in: TEX, scopes: [`${MATH} constant.character.math.tex`, `${MATH} constant.other.general.math.tex`], like: 'math' },
  verbatim: { in: TEX, scopes: ['markup.raw.verbatim.latex', 'markup.inline.raw', 'string'] },
  escape: { in: TEX, scopes: ['constant.character.escape.tex'] },
  operator: { in: TEX, scopes: ['keyword.control.table.cell.latex', 'keyword.operator'] },
  punctuation: { in: TEX, scopes: ['punctuation.definition.arguments.begin.latex', 'punctuation.group.begin.tex'] },
  // the graphics files' modes, .bib files, snippet files and listings
  meta: { in: 'source.metapost', scopes: ['meta.preprocessor', 'keyword.control.directive'], like: 'comment' },
  type: { in: 'source.metapost', scopes: ['storage.type', 'entity.name.type', 'support.type'] },
  constant: { in: 'source.metapost', scopes: ['constant.language'] },
  number: { in: 'source.metapost', scopes: ['constant.numeric'] },
  string: { in: 'source.metapost', scopes: ['string.quoted', 'string'] },
  'string-special': { in: 'source.metapost', scopes: ['constant.character.escape', 'string.regexp'], like: 'string' },
  embedded: { in: 'source.metapost', scopes: ['meta.embedded', 'source.embedded', 'markup.raw'] },
  label: { in: BIB, scopes: ['entity.name.type.entry-key.bibtex', 'entity.name.label'], like: 'constant' },
  property: { in: BIB, scopes: ['support.function.key.bibtex', 'support.type.property-name'], like: 'variable' },
  variable: { in: BIB, scopes: ['variable.other.bibtex'] },
  inserted: { in: 'source.diff', scopes: ['markup.inserted'] },
  deleted: { in: 'source.diff', scopes: ['markup.deleted'] },
  invalid: { in: 'source', scopes: ['invalid.illegal'] },
};

/** A role's colour, or null when no rule gives one, and its `fontStyle`. */
function roleStyle(selectors: readonly Selector[], role: string): { color: Color | null; fontStyle: string } {
  const { in: language, scopes, like } = SYNTAX[role]!;
  const styles = scopes.map((path) => tokenStyle(selectors, [language, ...path.split(' ')]));
  const found = styles.find((s) => s.inner) ?? styles.find((s) => s.foreground);
  if (found) {
    const fontStyle = found.fontStyle ?? '';
    // a heading that takes its colour from its second scope keeps the bold of its first (Quiet Light)
    const bold = role === 'heading' && /\bbold\b/.test(styles[0]!.fontStyle ?? '');
    return { color: found.foreground, fontStyle: bold ? `${fontStyle} bold` : fontStyle };
  }
  const own = styles.find((s) => s.fontStyle !== null)?.fontStyle;
  const other = like ? roleStyle(selectors, like) : null;
  return { color: other?.color ?? null, fontStyle: own ?? other?.fontStyle ?? '' };
}

// ---------------------------------------------------------------- the conversion

/** VS Code's colours a theme may mean as its accent, in the order they are tried, each with the key of the text on it. */
const ACCENTS: ReadonlyArray<readonly [string, string?]> = [
  ['button.background', 'button.foreground'],
  ['textLink.foreground'],
  ['textLink.activeForeground'],
  ['progressBar.background'],
  ['activityBarBadge.background', 'activityBarBadge.foreground'],
  ['badge.background', 'badge.foreground'],
  ['pickerGroup.foreground'],
  ['list.highlightForeground'],
  ['editorLink.activeForeground'],
  ['focusBorder'],
  ['tab.activeBorderTop'],
  ['tab.activeBorder'],
  ['panelTitle.activeBorder'],
  ['statusBarItem.remoteBackground', 'statusBarItem.remoteForeground'],
];

export function convertVsCodeTheme(
  theme: VsCodeTheme,
  meta: { id: string; name: string; uiTheme?: string },
): ColorTheme {
  const colors: Record<string, unknown> = isRecord(theme.colors) ? theme.colors : {};
  /** The first of VS Code's `keys` the theme gives a colour. */
  const stated = (...keys: string[]): Color | null => {
    for (const key of keys) {
      const color = parseColor(colors[key]);
      if (color) return color;
    }
    return null;
  };
  /** The same for a border: a wholly clear one draws nothing, so the next one counts. */
  const edge = (...keys: string[]): Color | null => keys.map((key) => parseColor(colors[key])).find((c) => c !== null && c.a > 0) ?? null;
  /**
   * A text colour counts only together with the background it is stated for: on another surface it
   * may not show. (A hover's and the chosen row's texts are picked apart from their backgrounds, as
   * VS Code picks them: `readable`.)
   */
  const pair = (background: string, text: string): { background: Color | null; text: Color | null } => {
    const color = stated(background);
    return { background: color, text: color ? stated(text) : null };
  };
  /** The first of VS Code's `keys` for a text whose colour reads 3 : 1 on `on`. */
  const readable = (on: Color, ...keys: string[]): Color | null => keys.map((key) => stated(key)).find((c) => c !== null && contrast(over(c, on), on) >= 3) ?? null;

  const rules = tokenRules(theme.tokenColors);

  const editorBackground = stated('editor.background') ?? rules.background;
  const editorForeground = stated('editor.foreground') ?? rules.foreground ?? stated('foreground');
  const kind = themeKind(meta.uiTheme, theme.type, editorBackground, editorForeground);
  const dark = kind === 'dark';
  const highContrast = (meta.uiTheme ?? '').startsWith('hc') || /^hc|high.?contrast/i.test(typeof theme.type === 'string' ? theme.type : '');
  /** A colour of TeXforge's or VS Code's own, for the theme's kind. */
  const byKind = (forDark: string, forLight: string): Color => parseColor(dark ? forDark : forLight)!;

  // the surfaces: each opaque, a see-through one laid on what it sits on
  const pane = over(editorBackground ?? byKind('#1e1e1e', '#ffffff'), dark ? BLACK : WHITE);
  // what a theme states may not show at all: what reads at 3 : 1 stays as it is
  const fg = editorForeground ? legible(editorForeground, [pane], 3) : legible(byKind('#d4d4d4', '#000000'), [pane]);
  /** A theme's surface where TeXforge writes in `--fg`: null when that text would not show on it. */
  const behindText = (color: Color | null, base: Color): Color | null => {
    const solid = color && over(color, base);
    return solid && contrast(over(fg, solid), solid) >= 3 ? solid : null;
  };
  const bg = behindText(stated('titleBar.activeBackground'), pane) ?? behindText(stated('editorGroupHeader.tabsBackground'), pane) ?? pane;
  const side = over(stated('sideBar.background') ?? mix(pane, fg, 0.04), pane);
  const sideText = pair('sideBar.background', 'sideBar.foreground').text;
  const field = behindText(stated('input.background'), bg);
  const surfaces = [pane, side, bg];
  const described = stated('descriptionForeground');
  const muted = described && surfaces.every((on) => contrast(over(described, on), on) >= 3) ? described : dim(fg, pane, surfaces);
  // VS Code's defaults in high contrast (1.151.1, registerColor in workbench.desktop.main.js):
  // contrastBorder #6FC3DF (hcDark), #0F4A85 (hcLight); contrastActiveBorder is focusBorder, which
  // is #F38518 (hcDark), #006BBD (hcLight)
  const line =
    (highContrast
      ? (edge('contrastBorder') ?? byKind('#6fc3df', '#0f4a85'))
      : edge('contrastBorder', 'sideBar.border', 'editorGroupHeader.tabsBorder', 'tab.border', 'widget.border', 'input.border', 'panel.border', 'editorGroup.border')) ?? mix(pane, fg, 0.14);

  // the accent: the first of the theme's that reads as text on the editor, as links are written in it
  // (4.5 : 1), else the first that stands out from it (3 : 1), else the first that can be seen at all
  // (1.5 : 1) made readable, else the usual blue
  const accents = ACCENTS.flatMap(([key, textKey]) => {
    const color = stated(key);
    // a wholly clear one draws nothing, so it is no accent (VS Code's Dark High Contrast states one)
    return color && color.a > 0 ? [{ color: over(color, pane), textKey }] : [];
  });
  const found = accents.find((a) => contrast(a.color, pane) >= 4.5) ?? accents.find((a) => contrast(a.color, pane) >= 3);
  const faint = [...accents.map((a) => a.color), stated('terminal.ansiBlue')].find((c) => c !== null && contrast(over(c, pane), pane) >= 1.5);
  const accent = found?.color ?? legible(faint ?? byKind('#6ea0ff', '#2f6fde'), [pane]);
  const accentFg = (found?.textKey ? stated(found.textKey) : null) ?? ink(accent, pane);
  const button = stated('button.background');
  const accentButton = over(button ?? accent, bg);
  const buttonText = button ? stated('button.foreground') : null;
  /** The text of the theme's button on `on`, the button as it is laid there. */
  const onButton = (on: Color): Color => (buttonText ? legible(buttonText, [on], 3) : ink(on, pane));
  const accentButtonFg = onButton(accentButton);

  /**
   * An error's or a warning's colour, which the windows write text in: of those stated, in this
   * order, the first that reads 3 : 1 on every surface as it is drawn on the editor, else the first
   * made to read. A wholly clear one draws nothing, so it is none.
   */
  const signal = (fallback: Color, ...keys: string[]): Color => {
    const drawn = keys.map((key) => stated(key)).flatMap((c) => (c && c.a > 0 ? [over(c, pane)] : []));
    if (drawn.length === 0) return legible(fallback, surfaces);
    return drawn.find((c) => surfaces.every((on) => contrast(c, on) >= 3)) ?? legible(drawn[0]!, surfaces, 3);
  };
  const error = signal(byKind('#f85149', '#c62828'), 'editorError.foreground', 'errorForeground', 'list.errorForeground');
  const warning = signal(byKind('#cca700', '#bf8803'), 'editorWarning.foreground', 'list.warningForeground', 'notificationsWarningIcon.foreground');
  const info = stated('editorInfo.foreground') ?? legible(accent, [pane]);
  const added = stated('editorGutter.addedBackground', 'gitDecoration.addedResourceForeground', 'gitDecoration.untrackedResourceForeground', 'terminal.ansiGreen') ?? byKind('#4cc263', '#2e9e44');
  const changed = stated('editorGutter.modifiedBackground', 'gitDecoration.modifiedResourceForeground', 'terminal.ansiBlue') ?? accent;
  const deleted = stated('editorGutter.deletedBackground', 'gitDecoration.deletedResourceForeground', 'terminal.ansiRed') ?? error;
  const shadow = stated('widget.shadow') ?? faded(BLACK, dark ? 0.36 : 0.16);

  // the editor's parts
  const selection = behindWords(stated('editor.selectionBackground') ?? faded(accent, 0.3), fg, pane);
  const cursor = stated('editorCursor.foreground') ?? fg;
  const highlight = stated('editor.lineHighlightBackground');
  const highlightBorder = stated('editor.lineHighlightBorder');
  // CodeMirror paints the line over the selection: an opaque highlight would hide it
  const activeLine = highlight ? (highlight.a < 1 ? highlight : seeThrough(highlight, pane)) : highlightBorder ? CLEAR : faded(fg, 0.06);
  const lineNumber = stated('editorLineNumber.foreground') ?? muted;
  const tooltip = over(stated('editorHoverWidget.background', 'editorWidget.background') ?? pane, pane);
  const tooltipFg = readable(tooltip, 'editorHoverWidget.foreground', 'editorWidget.foreground') ?? legible(fg, [tooltip]);
  const tooltipBorder = stated('editorHoverWidget.border', 'editorWidget.border', 'widget.border') ?? line;
  const suggest = pair('editorSuggestWidget.background', 'editorSuggestWidget.foreground');
  const completion = over(suggest.background ?? tooltip, pane);
  // VS Code's default for its text is the editor's, whatever hovers are written in
  const completionFg = suggest.text ?? legible(fg, [completion]);
  // the chosen row, as VS Code resolves it: the suggest widget's own colours, else its quick pick's,
  // else its lists'
  let listSelection = over(stated('editorSuggestWidget.selectedBackground', 'quickInputList.focusBackground', 'list.activeSelectionBackground') ?? accent, completion);
  let listSelectionFg = readable(listSelection, 'editorSuggestWidget.selectedForeground', 'quickInputList.focusForeground', 'list.activeSelectionForeground') ?? legible(completionFg, [listSelection]);
  // a row hardly unlike the others would not be seen as chosen
  if (contrast(listSelection, completion) < 1.2) [listSelection, listSelectionFg] = [accentButton, accentButtonFg];
  const widget = pair('editorWidget.background', 'editorWidget.foreground');
  const panel = over(widget.background ?? bg, pane);
  const typed = pair('input.background', 'input.foreground');
  const input = over(typed.background ?? pane, panel);
  const second = pair('button.secondaryBackground', 'button.secondaryForeground');
  const secondary = over(second.background ?? pane, panel);
  const action = over(button ?? accent, tooltip);
  const tabStop = stated('editor.snippetTabstopHighlightBackground');
  const tabStopBorder = stated('editor.snippetTabstopHighlightBorder');
  const findMatch = stated('editor.findMatchBackground');
  const findOthers = stated('editor.findMatchHighlightBackground');
  const mark = over(findOthers ?? findMatch ?? faded(warning, 0.35), pane);
  const codeBlock = stated('textCodeBlock.background', 'textPreformat.background');
  const knob = dark ? fg : pane;
  /** What lies behind compared text: the theme's compare colour, else its `own` faintly; see-through, so that a selection shows. */
  const compared = (key: string, own: Color): Color => {
    const color = stated(key) ?? faded(rgb(own.r, own.g, own.b), 0.2);
    return behindWords(color.a < 1 ? color : seeThrough(color, pane), fg, pane);
  };

  const fgSide = sideText ? legible(sideText, [side], 3) : legible(fg, [side]);
  const onSide = (color: Color): number => contrast(over(color, side), side);

  const properties: Record<string, Color> = {
    // the windows (app renderer/styles.css and the other windows' style sheets)
    '--bg': bg,
    '--bg-pane': pane,
    '--bg-side': side,
    '--bg-cell': field ?? pane,
    '--bg-field': field ?? pane,
    '--fg': fg,
    '--fg-side': fgSide,
    // what is read at length on a side bar (the AI side bar): the side bar's own text is often a
    // quiet one, made for short labels, so the editor's where that reads better there
    '--text-side': onSide(fg) > onSide(fgSide) ? fg : fgSide,
    '--muted': muted,
    '--line': line,
    '--accent': accent,
    // accent-coloured text that stands on a side bar (extras.css, help.css)
    '--accent-side': legible(accent, [side]),
    // the outline of the command palette's chosen row, in high contrast only
    '--row-ring': highContrast ? (edge('contrastActiveBorder', 'focusBorder') ?? byKind('#f38518', '#006bbd')) : CLEAR,
    '--accent-fg': accentFg,
    '--accent-button': accentButton,
    '--accent-button-fg': accentButtonFg,
    '--accent-button-shade': isLight(accentButtonFg) ? BLACK : WHITE,
    '--error': error,
    '--error-fg': ink(error, pane),
    '--warning': warning,
    '--stale': warning,
    '--lint': stated('editorInfo.foreground', 'editorHint.foreground') ?? info,
    '--added': added,
    '--cited': legible(over(stated('terminal.ansiGreen', 'gitDecoration.untrackedResourceForeground') ?? added, pane), [pane, side]),
    '--mark': mark,
    // a mark is a surface of its own: a search hit in a side bar is written to read on it
    '--mark-fg': legible(fg, [mark]),
    '--code-bg': over(codeBlock ?? mix(pane, fg, 0.06), pane),
    '--shadow': shadow,
    '--backdrop': faded(BLACK, dark ? 0.32 : 0.12),
    '--spell': stated('editorError.foreground') ?? error,
    '--field-fill': tabStop ?? faded(accent, 0.2),
    '--field-fill-active': faded(accent, 0.35),
    '--field-border': tabStopBorder ?? mix(accent, pane, 0.35),
    '--field-border-active': accent,
    '--tf-git-added': added,
    '--tf-git-changed': changed,
    '--tf-git-deleted': deleted,
    // ticked checkboxes (the windows' style sheets); without a theme, the system's colour
    '--check-accent': accent,
    // the Settings windows (src/settings/settings.css)
    '--group': pane,
    '--field': behindText(stated('input.background'), pane) ?? bg,
    '--field-line': edge('input.border', 'dropdown.border', 'checkbox.border') ?? mix(pane, fg, 0.25),
    '--switch-off': mix(pane, fg, dark ? 0.3 : 0.2),
    // a switch's knob light and its shadow dark, in a light theme and in a dark one; while the switch
    // is on, an accent too pale for that knob gets a dark one
    '--switch-knob': knob,
    '--switch-knob-on': contrast(knob, accent) >= 2 ? knob : ink(accent, pane),
    '--switch-shadow': dark ? faded(bg, 0.6) : faded(fg, 0.3),
    '--sidebar': behindText(side, pane) ?? mix(pane, fg, 0.04),
    '--selection': over(stated('list.activeSelectionBackground', 'list.inactiveSelectionBackground') ?? accent, side),
    // the source editor (packages/editor)
    '--ed-cursor': cursor,
    '--ed-block-cursor': faded(cursor, 0.5),
    '--ed-selection': selection,
    '--ed-selection-inactive': behindWords(stated('editor.inactiveSelectionBackground') ?? faded(selection, 0.5), fg, pane),
    '--ed-selection-match': behindWords(stated('editor.selectionHighlightBackground', 'editor.wordHighlightBackground') ?? faded(selection, 0.6), fg, pane),
    // the ring of the editor's fields (the search panel's)
    '--ed-focus-ring': edge('focusBorder') ?? accent,
    '--ed-active-line': activeLine,
    '--ed-active-line-border': highlightBorder ?? CLEAR,
    '--ed-gutter': over(stated('editorGutter.background') ?? pane, pane),
    '--ed-line-number': lineNumber,
    '--ed-line-number-active': stated('editorLineNumber.activeForeground') ?? fg,
    '--ed-bracket-match': stated('editorBracketMatch.background') ?? faded(accent, 0.2),
    '--ed-bracket-match-border': stated('editorBracketMatch.border') ?? CLEAR,
    '--ed-bracket-mismatch': faded(stated('editorBracketHighlight.unexpectedBracket.foreground') ?? error, 0.3),
    '--ed-env-match': stated('editorBracketMatch.background', 'editor.wordHighlightBackground') ?? faded(accent, 0.18),
    '--ed-search-match': findOthers ?? faded(warning, 0.25),
    '--ed-search-match-selected': findMatch ?? faded(warning, 0.5),
    '--ed-fold-background': stated('editor.foldBackground') ?? faded(fg, 0.08),
    '--ed-fold-foreground': stated('editor.foldPlaceholderForeground') ?? muted,
    '--ed-fold-border': faded(fg, 0.2),
    '--ed-tooltip': tooltip,
    '--ed-tooltip-fg': tooltipFg,
    '--ed-tooltip-border': tooltipBorder,
    '--ed-completion': completion,
    '--ed-completion-fg': completionFg,
    '--ed-completion-border': stated('editorSuggestWidget.border') ?? tooltipBorder,
    '--ed-list-selection': listSelection,
    '--ed-list-selection-fg': listSelectionFg,
    '--ed-panel': panel,
    '--ed-panel-fg': widget.text ?? legible(fg, [panel]),
    '--ed-input': input,
    '--ed-input-fg': typed.text ?? legible(fg, [input]),
    '--ed-input-border': edge('input.border') ?? line,
    '--ed-button': secondary,
    '--ed-button-fg': second.text ?? legible(fg, [secondary]),
    '--ed-button-active': over(stated('button.secondaryHoverBackground') ?? mix(secondary, accent, 0.18), panel),
    '--ed-action': action,
    '--ed-action-fg': onButton(action),
    '--ed-snippet-field': tabStop ?? faded(fg, 0.13),
    '--ed-snippet-field-border': tabStopBorder ?? muted,
    '--ed-special-char': error,
    '--ed-lint-error': stated('editorError.foreground') ?? error,
    '--ed-lint-warning': stated('editorWarning.foreground') ?? warning,
    '--ed-lint-info': info,
    '--ed-lint-hint': stated('editorHint.foreground') ?? info,
    '--ed-lint-active': faded(warning, 0.25),
    '--ed-hover': stated('list.hoverBackground') ?? faded(fg, 0.1),
    '--ed-cited-star': muted,
    '--ed-ruler': stated('editorRuler.foreground', 'editorIndentGuide.background') ?? faded(fg, 0.2),
    '--ed-verbatim-background': codeBlock ?? faded(fg, 0.07),
    // an assistant's suggested edit (editor outside-edit.ts): what goes and what comes
    '--ed-suggest-del': compared('diffEditor.removedTextBackground', deleted),
    '--ed-suggest-ins': compared('diffEditor.insertedTextBackground', added),
  };

  const vars = Object.fromEntries(Object.entries(properties).map(([name, color]) => [name, color.css]));
  // not a colour: tells the editor's style sheet that a theme is in use (theme-colors.ts, `style(--ed-themed: 1)`)
  vars['--ed-themed'] = '1';
  // the syntax colours and, where a theme states them, italics and bold
  const fallbacks: Record<string, Color> = { comment: muted, inserted: added, deleted: error, invalid: error };
  for (const role of [...Object.keys(SYNTAX), 'code']) {
    const { color, fontStyle } = role === 'code' ? { color: fg, fontStyle: '' } : roleStyle(rules.selectors, role);
    vars[`--syn-${role}`] = (color ?? fallbacks[role] ?? fg).css;
    vars[`--syn-${role}-style`] = /\bitalic\b/.test(fontStyle) ? 'italic' : 'normal';
    vars[`--syn-${role}-weight`] = /\bbold\b/.test(fontStyle) ? 'bold' : 'normal';
  }
  return { id: meta.id, name: meta.name, kind, background: rgb(bg.r, bg.g, bg.b).css, vars };
}

// ---------------------------------------------------------------- the style sheet

/** The only names and values that reach a page: the style sheet goes into every window, and theme files are untrusted. */
const PROPERTY = /^--[a-z0-9-]+$/;
const VALUE = /^(?:italic|normal|bold|[1-9][0-9]{0,2}|1000)$/;

/** One `:root` block with every property `!important`, so that it wins wherever the sheet lands among a page's own. */
export function colorThemeCss(theme: ColorTheme): string {
  const lines = Object.entries(theme.vars)
    .filter(([name, value]) => PROPERTY.test(name) && typeof value === 'string' && (HEX_COLOR.test(value) || VALUE.test(value)))
    .map(([name, value]) => `  ${name}: ${value} !important;\n`);
  return `:root {\n${lines.join('')}}\n`;
}
