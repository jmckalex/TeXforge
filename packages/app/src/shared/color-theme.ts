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

/** Remove JSONC comments without touching comment-like text inside strings. */
function withoutComments(text: string): string {
  let out = '';
  let string = false;
  let escaped = false;
  let line = false;
  let block = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const n = text[i + 1];
    if (line) {
      if (c === '\n' || c === '\r') {
        line = false;
        out += c;
      } else out += ' ';
      continue;
    }
    if (block) {
      if (c === '*' && n === '/') {
        block = false;
        out += '  ';
        i++;
      } else out += c === '\n' || c === '\r' ? c : ' ';
      continue;
    }
    if (string) {
      out += c;
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') string = false;
      continue;
    }
    if (c === '"') {
      string = true;
      out += c;
    } else if (c === '/' && n === '/') {
      line = true;
      out += '  ';
      i++;
    } else if (c === '/' && n === '*') {
      block = true;
      out += '  ';
      i++;
    } else out += c;
  }
  return out;
}

/** Remove commas before a closing bracket, again only outside strings. */
function withoutTrailingCommas(text: string): string {
  let out = '';
  let string = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (string) {
      out += c;
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') string = false;
      continue;
    }
    if (c === '"') {
      string = true;
      out += c;
      continue;
    }
    if (c === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j]!)) j++;
      if (text[j] === '}' || text[j] === ']') continue;
    }
    out += c;
  }
  return out;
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
  const { name, type, include, colors, tokenColors } = parsed;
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

export function mergeThemes(base: VsCodeTheme, over: VsCodeTheme): VsCodeTheme {
  const rules = (theme: VsCodeTheme): TokenColorRule[] => (Array.isArray(theme.tokenColors) ? theme.tokenColors : []);
  const merged: VsCodeTheme = {
    ...base,
    ...over,
    colors: { ...(isRecord(base.colors) ? base.colors : {}), ...(isRecord(over.colors) ? over.colors : {}) } as Record<string, string>,
    ...(base.tokenColors !== undefined || over.tokenColors !== undefined ? { tokenColors: [...rules(base), ...rules(over)] } : {}),
  };
  // `over`'s include is what `base` was read from: what is left to follow is the base's
  if (base.include === undefined) delete merged.include;
  else merged.include = base.include;
  return merged;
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

/** `color` if it reads on every one of `on`, else the first step from it toward white or black that does. */
function legible(color: Color, on: readonly Color[], min = 4.5): Color {
  const reads = (c: Color): boolean => on.every((background) => contrast(over(c, background), background) >= min);
  if (reads(color)) return color;
  const from = over(color, on[0]!);
  const pole = isLight(on[0]!) ? BLACK : WHITE;
  for (let step = 1; step < 20; step++) {
    const stepped = mix(from, pole, step / 20);
    if (reads(stepped)) return stepped;
  }
  return pole;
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

/** One selector of a `tokenColors` rule: its scope, the scopes around it (nearest first), and what it sets. */
interface Selector {
  scope: string;
  parents: string[];
  foreground: Color | null;
  fontStyle: string | null;
}

/** Whether `selector` covers `scope`: itself and everything below it, so `comment` covers `comment.line.percentage.tex`. */
const covers = (selector: string, scope: string): boolean => scope === selector || scope.startsWith(`${selector}.`);
const depth = (scope: string): number => scope.split('.').length;

/** The selectors of `tokenColors`, the less specific before the more, and what its rules without a scope set. */
function tokenRules(tokenColors: unknown): { selectors: Selector[]; foreground: Color | null; background: Color | null } {
  const selectors: Selector[] = [];
  let foreground: Color | null = null;
  let background: Color | null = null;
  for (const rule of Array.isArray(tokenColors) ? (tokenColors as unknown[]) : []) {
    if (!isRecord(rule) || !isRecord(rule['settings'])) continue;
    const { settings, scope } = rule;
    const color = parseColor(settings['foreground']);
    if (scope === undefined || scope === '') {
      foreground = color ?? foreground;
      background = parseColor(settings['background']) ?? background;
      continue;
    }
    const fontStyle = typeof settings['fontStyle'] === 'string' ? settings['fontStyle'] : null;
    for (const one of typeof scope === 'string' ? scope.split(',') : Array.isArray(scope) ? (scope as unknown[]) : []) {
      if (typeof one !== 'string') continue;
      const parts = one.split(/\s+/).filter((part) => part !== '' && part !== '>');
      const own = parts.pop();
      if (own !== undefined) selectors.push({ scope: own, parents: parts.reverse(), foreground: color, fontStyle });
    }
  }
  // VS Code's order: the deeper scope wins, then the deeper chain of parents, then the later rule (the sort keeps it)
  const around = (s: Selector): number => s.parents.reduce((sum, parent) => sum + depth(parent), 0);
  selectors.sort((a, b) => depth(a.scope) - depth(b.scope) || around(a) - around(b));
  return { selectors, foreground, background };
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
  'math-command': { in: TEX, scopes: [`${MATH} constant.other.general.math.tex`], like: 'math' },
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
  if (found) return { color: found.foreground, fontStyle: found.fontStyle ?? '' };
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

  const rules = tokenRules(theme.tokenColors);

  const editorBackground = stated('editor.background') ?? rules.background;
  const editorForeground = stated('editor.foreground') ?? rules.foreground ?? stated('foreground');
  const kind = themeKind(meta.uiTheme, theme.type, editorBackground, editorForeground);
  const dark = kind === 'dark';
  /** A colour of TeXforge's or VS Code's own, for the theme's kind. */
  const byKind = (forDark: string, forLight: string): Color => parseColor(dark ? forDark : forLight)!;

  // the surfaces: each opaque, a see-through one laid on what it sits on
  const pane = over(editorBackground ?? byKind('#1e1e1e', '#ffffff'), dark ? BLACK : WHITE);
  const fg = editorForeground ?? legible(byKind('#d4d4d4', '#000000'), [pane]);
  /** A theme's surface where TeXforge writes in `--fg`: null when that text would not show on it. */
  const behindText = (color: Color | null, base: Color): Color | null => {
    const solid = color && over(color, base);
    return solid && contrast(over(fg, solid), solid) >= 3 ? solid : null;
  };
  const bg = behindText(stated('titleBar.activeBackground'), pane) ?? behindText(stated('editorGroupHeader.tabsBackground'), pane) ?? pane;
  const side = over(stated('sideBar.background') ?? mix(pane, fg, 0.04), pane);
  const field = behindText(stated('input.background'), bg);
  const surfaces = [pane, side, bg];
  const muted = stated('descriptionForeground') ?? dim(fg, pane, surfaces);
  const line = edge('contrastBorder', 'sideBar.border', 'editorGroupHeader.tabsBorder', 'tab.border', 'widget.border', 'input.border', 'panel.border', 'editorGroup.border') ?? mix(pane, fg, 0.14);

  // the accent: the first of the theme's that stands out from the editor; else one made readable as text, as links are
  const accents = ACCENTS.flatMap(([key, textKey]) => {
    const color = stated(key);
    return color ? [{ color: over(color, pane), textKey }] : [];
  });
  const found = accents.find((a) => contrast(a.color, pane) >= 3);
  const accent = found?.color ?? legible(accents[0]?.color ?? stated('terminal.ansiBlue') ?? byKind('#6ea0ff', '#2f6fde'), [pane]);
  const accentFg = (found?.textKey ? stated(found.textKey) : null) ?? ink(accent, pane);
  const button = stated('button.background');
  const accentButton = over(button ?? accent, bg);
  const accentButtonFg = (button ? stated('button.foreground') : null) ?? ink(accentButton, pane);

  const error = over(stated('errorForeground', 'editorError.foreground', 'list.errorForeground') ?? legible(byKind('#f85149', '#c62828'), surfaces), pane);
  const warning = over(stated('list.warningForeground', 'notificationsWarningIcon.foreground', 'editorWarning.foreground') ?? legible(byKind('#cca700', '#bf8803'), surfaces), pane);
  const info = stated('editorInfo.foreground') ?? legible(accent, [pane]);
  const added = stated('editorGutter.addedBackground', 'gitDecoration.addedResourceForeground', 'gitDecoration.untrackedResourceForeground', 'terminal.ansiGreen') ?? byKind('#4cc263', '#2e9e44');
  const changed = stated('editorGutter.modifiedBackground', 'gitDecoration.modifiedResourceForeground', 'terminal.ansiBlue') ?? accent;
  const deleted = stated('editorGutter.deletedBackground', 'gitDecoration.deletedResourceForeground', 'terminal.ansiRed') ?? error;
  const shadow = stated('widget.shadow') ?? faded(BLACK, dark ? 0.36 : 0.16);

  // the editor's parts
  const selection = stated('editor.selectionBackground') ?? faded(accent, 0.3);
  const cursor = stated('editorCursor.foreground') ?? fg;
  const highlight = stated('editor.lineHighlightBackground');
  const highlightBorder = stated('editor.lineHighlightBorder');
  // CodeMirror paints the line over the selection: an opaque highlight would hide it
  const activeLine = highlight ? (highlight.a < 1 ? highlight : seeThrough(highlight, pane)) : highlightBorder ? CLEAR : faded(fg, 0.06);
  const lineNumber = stated('editorLineNumber.foreground') ?? muted;
  const tooltip = over(stated('editorHoverWidget.background', 'editorWidget.background') ?? pane, pane);
  const tooltipFg = stated('editorHoverWidget.foreground', 'editorWidget.foreground') ?? legible(fg, [tooltip]);
  const tooltipBorder = stated('editorHoverWidget.border', 'editorWidget.border', 'widget.border') ?? line;
  const completion = over(stated('editorSuggestWidget.background') ?? tooltip, pane);
  const completionFg = stated('editorSuggestWidget.foreground') ?? legible(tooltipFg, [completion]);
  const listSelection = over(stated('editorSuggestWidget.selectedBackground', 'list.activeSelectionBackground') ?? accent, completion);
  const panel = over(stated('editorWidget.background') ?? bg, pane);
  const input = over(stated('input.background') ?? pane, panel);
  const secondary = over(stated('button.secondaryBackground') ?? pane, panel);
  const action = over(button ?? accent, tooltip);
  const tabStop = stated('editor.snippetTabstopHighlightBackground');
  const tabStopBorder = stated('editor.snippetTabstopHighlightBorder');
  const findMatch = stated('editor.findMatchBackground');
  const findOthers = stated('editor.findMatchHighlightBackground');
  const codeBlock = stated('textCodeBlock.background', 'textPreformat.background');

  const properties: Record<string, Color> = {
    // the windows (app renderer/styles.css and the other windows' style sheets)
    '--bg': bg,
    '--bg-pane': pane,
    '--bg-side': side,
    '--bg-cell': field ?? pane,
    '--bg-field': field ?? pane,
    '--fg': fg,
    '--fg-side': stated('sideBar.foreground') ?? legible(fg, [side]),
    '--muted': muted,
    '--line': line,
    '--accent': accent,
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
    '--mark': over(findOthers ?? findMatch ?? faded(warning, 0.35), pane),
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
    // the Settings windows (src/settings/settings.css)
    '--group': pane,
    '--field': behindText(stated('input.background'), pane) ?? bg,
    '--field-line': edge('input.border', 'dropdown.border', 'checkbox.border') ?? mix(pane, fg, 0.25),
    '--switch-off': mix(pane, fg, dark ? 0.3 : 0.2),
    '--sidebar': behindText(side, pane) ?? mix(pane, fg, 0.04),
    '--selection': over(stated('list.activeSelectionBackground', 'list.inactiveSelectionBackground') ?? accent, side),
    // the source editor (packages/editor)
    '--ed-cursor': cursor,
    '--ed-block-cursor': faded(cursor, 0.5),
    '--ed-selection': selection,
    '--ed-selection-inactive': stated('editor.inactiveSelectionBackground') ?? faded(selection, 0.5),
    '--ed-selection-match': stated('editor.selectionHighlightBackground', 'editor.wordHighlightBackground') ?? faded(selection, 0.6),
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
    '--ed-list-selection-fg': stated('editorSuggestWidget.selectedForeground', 'list.activeSelectionForeground') ?? legible(completionFg, [listSelection]),
    '--ed-panel': panel,
    '--ed-panel-fg': stated('editorWidget.foreground') ?? legible(fg, [panel]),
    '--ed-input': input,
    '--ed-input-fg': stated('input.foreground') ?? legible(fg, [input]),
    '--ed-input-border': edge('input.border') ?? line,
    '--ed-button': secondary,
    '--ed-button-fg': stated('button.secondaryForeground') ?? legible(fg, [secondary]),
    '--ed-button-active': over(stated('button.secondaryHoverBackground') ?? mix(secondary, accent, 0.18), panel),
    '--ed-action': action,
    '--ed-action-fg': (button ? stated('button.foreground') : null) ?? ink(action, pane),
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
