import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';

import { editorExtensions, readOnlyExtensions } from '../../editor/src/setup.ts';
import { snippetFileEditing } from '../../editor/src/snippets/file-editor.ts';
import { BIB_SEARCH_STYLES } from '../src/bib-panel/bib-search-styles.ts';
import { colorThemeCss, convertVsCodeTheme, mergeThemes, parseThemeFile, type ColorTheme, type VsCodeTheme } from '../src/shared/color-theme.ts';

const convert = (theme: VsCodeTheme, uiTheme?: string): ColorTheme => convertVsCodeTheme(theme, { id: 'file/x', name: 'X', ...(uiTheme ? { uiTheme } : {}) });

/** `#rrggbb` or `#rrggbbaa` as red, green and blue (0–255) and alpha (0–1). */
function channels(hex: string): number[] {
  expect(hex).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/i);
  return [1, 3, 5, 7].map((i) => (i < hex.length ? parseInt(hex.slice(i, i + 2), 16) / (i === 7 ? 255 : 1) : 1));
}

/** WCAG's contrast ratio of two opaque colours. */
function contrast(a: string, b: string): number {
  const luminance = (hex: string): number =>
    channels(hex)
      .slice(0, 3)
      .map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0);
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
}

/** `color` (`#rrggbb` or `#rrggbbaa`) laid on the opaque `under`. */
function laid(color: string, under: string): string {
  const [r, g, b, a] = channels(color) as [number, number, number, number];
  const base = channels(under);
  return `#${[r, g, b].map((c, i) => Math.round(base[i]! + (c - base[i]!) * a).toString(16).padStart(2, '0')).join('')}`;
}

/** The hue of a colour in degrees (0 red, 60 yellow, 120 green); -1 for a grey, black or white. */
function hue(hex: string): number {
  const [r, g, b] = channels(hex) as [number, number, number];
  const [most, least] = [Math.max(r, g, b), Math.min(r, g, b)];
  if (most - least < 16) return -1;
  const sixth = most === r ? (g - b) / (most - least) : most === g ? 2 + (b - r) / (most - least) : 4 + (r - g) / (most - least);
  return Math.round((sixth * 60 + 360) % 360);
}

/** A part of Dracula Theme's own file (dracula-theme.theme-dracula 2.25.1, MIT). */
const DRACULA: VsCodeTheme = {
  name: 'Dracula',
  colors: {
    'editor.background': '#282A36',
    'editor.foreground': '#F8F8F2',
    'sideBar.background': '#21222C',
    'titleBar.activeBackground': '#21222C',
    'editorGroupHeader.tabsBackground': '#191A21',
    'tab.border': '#191A21',
    'panel.border': '#BD93F9',
    'input.border': '#191A21',
    'button.background': '#44475A',
    'button.foreground': '#F8F8F2',
    'progressBar.background': '#FF79C6',
    errorForeground: '#FF5555',
    'list.warningForeground': '#FFB86C',
    'editorWarning.foreground': '#8BE9FD',
    'editorLineNumber.foreground': '#6272A4',
    'editor.selectionBackground': '#44475A',
    'editor.findMatchHighlightBackground': '#FFFFFF40',
    'editorSuggestWidget.background': '#21222C',
    'editorSuggestWidget.selectedBackground': '#44475A',
    'editorGutter.addedBackground': '#50FA7B80',
  },
};

describe('VS Code colour themes', () => {
  it('reads JSON with comments and trailing commas', () => {
    const theme = parseThemeFile(`{
      // a comment
      "name": "Example", /* another comment */
      "type": "dark",
      "colors": { "editor.background": "#112233", },
      "tokenColors": [{ "scope": "comment", "settings": { "foreground": "#ffffff", }, },],
    }`);

    expect(theme.name).toBe('Example');
    expect(theme.colors?.['editor.background']).toBe('#112233');
    expect(theme.tokenColors).toHaveLength(1);
  });

  it('reads a file that only colours tokens, or only includes another', () => {
    expect(parseThemeFile('{ "tokenColors": [{ "scope": "comment", "settings": {} }] }').tokenColors).toHaveLength(1);
    expect(parseThemeFile('{ "include": "./base.json" }').include).toBe('./base.json');
    expect(parseThemeFile('\uFEFF{ "colors": {} }').colors).toEqual({});
  });

  it('refuses in one sentence a file that is no colour theme', () => {
    for (const text of ['{}', '[]', '"x"', 'null', '{ "name": "x" }', '{ "colors": "red", "tokenColors": null, "include": 5 }'])
      expect(() => parseThemeFile(text), text).toThrow(/^[^.]*has no colours[^.]*\.$/);
    expect(() => parseThemeFile('{ "tokenColors": "./theme.tmTheme" }')).toThrow(/old XML \.tmTheme file/);
    expect(() => parseThemeFile('{ "colors": {}, "tokenColors": "./theme.tmTheme" }')).toThrow(/old XML \.tmTheme file/);
    expect(() => parseThemeFile('no')).toThrow('The theme file is not valid JSON with comments.');
  });

  it('keeps the rest of a file of which a part is malformed', () => {
    const theme = parseThemeFile('{ "colors": { "editor.background": "#000000" }, "tokenColors": {}, "include": 5 }');
    expect(theme.tokenColors).toBeUndefined();
    expect(theme.include).toBeUndefined();
  });

  it('merges a base that itself includes a file, leaving that include to be followed', () => {
    const merged = mergeThemes({ include: './base.json', colors: { a: '#000000' } }, { include: './middle.json', colors: {} });
    expect(merged.include).toBe('./base.json');
    expect(mergeThemes({ colors: {} }, { include: './base.json' }).include).toBeUndefined();
  });

  it('lets the including file override colours and appends token rules', () => {
    const base = {
      name: 'Base',
      type: 'dark',
      colors: { 'editor.background': '#111111', 'editor.foreground': '#eeeeee' },
      tokenColors: [{ scope: 'comment', settings: { foreground: '#777777' } }],
    };
    const over = {
      name: 'Over',
      colors: { 'editor.background': '#222222' },
      tokenColors: [{ scope: 'keyword', settings: { foreground: '#ff79c6' } }],
    };
    const merged = mergeThemes(base, over);

    expect(merged.colors).toEqual({ 'editor.background': '#222222', 'editor.foreground': '#eeeeee' });
    expect(merged.tokenColors?.map((rule) => rule.scope)).toEqual(['comment', 'keyword']);
    expect(base.colors?.['editor.background']).toBe('#111111');
  });

  it('converts a light theme and keeps its stated editor colours', () => {
    const converted = convertVsCodeTheme({
      type: 'light',
      colors: {
        'editor.background': '#ffffff',
        'editor.foreground': '#111111',
        'editorLineNumber.foreground': '#666666',
      },
    }, { id: 'file/example', name: 'Example' });

    expect(converted.kind).toBe('light');
    expect(converted.background).toBe('#ffffff');
    expect(converted.vars['--bg']).toBe('#ffffff');
    expect(converted.vars['--fg']).toBe('#111111');
    expect(converted.vars['--ed-line-number']).toBe('#666666');
  });

  it('takes light or dark from uiTheme, else type, else the editor background', () => {
    const kind = (theme: VsCodeTheme, uiTheme?: string): string => convert(theme, uiTheme).kind;
    expect(kind({ type: 'light' }, 'vs-dark')).toBe('dark');
    expect(kind({ type: 'dark' }, 'vs')).toBe('light');
    expect(kind({}, 'hc-light')).toBe('light');
    expect(kind({}, 'hc-black')).toBe('dark');
    expect(kind({ type: 'light', colors: { 'editor.background': '#000000' } })).toBe('light');
    expect(kind({ type: 'hcLight' })).toBe('light');
    expect(kind({ type: 'hc' })).toBe('dark');
    expect(kind({ colors: { 'editor.background': '#fdf6e3' } })).toBe('light');
    expect(kind({ colors: { 'editor.background': '#002b36' } })).toBe('dark');
    expect(kind({ tokenColors: [{ settings: { background: '#fafafa' } }] })).toBe('light');
  });

  it('keeps the colours a theme states exactly, on the window, the editor and the side bar', () => {
    const theme = convertVsCodeTheme(DRACULA, { id: 'dracula-theme.theme-dracula/dracula-theme', name: 'Dracula Theme', uiTheme: 'vs-dark' });

    expect(theme).toMatchObject({ id: 'dracula-theme.theme-dracula/dracula-theme', name: 'Dracula Theme', kind: 'dark', background: '#21222c' });
    expect(theme.vars).toMatchObject({
      '--bg': '#21222C',
      '--bg-pane': '#282A36',
      '--bg-side': '#21222C',
      '--fg': '#F8F8F2',
      '--line': '#191A21',
      // the button's grey does not stand out from the editor: the next accent the theme states does
      '--accent': '#FF79C6',
      '--accent-button': '#44475A',
      '--accent-button-fg': '#F8F8F2',
      '--error': '#FF5555',
      '--warning': '#FFB86C',
      '--ed-line-number': '#6272A4',
      '--ed-selection': '#44475A',
      '--ed-search-match': '#FFFFFF40',
      '--ed-completion': '#21222C',
      '--ed-list-selection': '#44475A',
      '--ed-lint-warning': '#8BE9FD',
      '--tf-git-added': '#50FA7B80',
    });
  });

  it('takes the text on an accent from the theme’s own pair', () => {
    const { vars } = convert({ colors: { 'editor.background': '#1e1e1e', 'button.background': '#3b8eea', 'button.foreground': '#ffffff' } });
    expect(vars['--accent']).toBe('#3b8eea');
    expect(vars['--accent-fg']).toBe('#ffffff');
  });

  it('makes an accent it has to adjust readable as text', () => {
    // no accent of the theme stands out from the editor, and links and marks are written in --accent
    for (const [background, button] of [['#282a36', '#44475a'], ['#ffffff', '#dddddd']] as const) {
      const { vars } = convert({ colors: { 'editor.background': background, 'button.background': button } });
      expect(contrast(vars['--accent']!, background), background).toBeGreaterThanOrEqual(4.5);
      expect(vars['--accent-button']).toBe(button);
    }
  });

  it.each([
    ['dark', '#101418', '#d4d4d4'],
    ['light', '#ffffff', '#000000'],
  ])('derives what a %s theme leaves out, readable on its background', (type, background, foreground) => {
    const { vars } = convert({ type, colors: { 'editor.background': background } });

    expect(vars['--fg']).toBe(foreground);
    for (const text of ['--fg', '--muted', '--error', '--warning'])
      for (const on of ['--bg', '--bg-pane', '--bg-side']) expect(contrast(vars[text]!, vars[on]!), `${text} on ${on}`).toBeGreaterThanOrEqual(4.5);
    for (const [text, on] of [['--accent-fg', '--accent'], ['--error-fg', '--error'], ['--fg-side', '--bg-side'], ['--ed-list-selection-fg', '--ed-list-selection'], ['--accent-button-fg', '--accent-button']])
      expect(contrast(vars[text!]!, vars[on!]!), `${text} on ${on}`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(vars['--accent']!, vars['--bg-pane']!)).toBeGreaterThanOrEqual(3);
  });

  it('skips a value that is no hex colour', () => {
    const { vars } = convert({ type: 'dark', colors: { 'editor.background': 'red', 'editor.foreground': 5, 'titleBar.activeBackground': null, 'sideBar.background': 'url(x)' } as never });
    expect(vars).toMatchObject({ '--bg-pane': '#1e1e1e', '--fg': '#d4d4d4', '--bg': '#1e1e1e' });
    expect(Object.values(vars).join(' ')).not.toMatch(/red|url|null|undefined|NaN/);
    expect(() => convert({ colors: 'red', tokenColors: 7 } as never)).not.toThrow();
  });

  it('lays a see-through surface on the background it sits on, and keeps see-through highlights', () => {
    const theme = convert({
      type: 'dark',
      colors: { 'editor.background': '#000000', 'sideBar.background': '#ffffff80', 'editorSuggestWidget.background': '#00ff0040', 'editor.selectionBackground': '#ff000080' },
    });
    expect(theme.vars['--bg-side']).toBe('#808080');
    expect(theme.vars['--ed-completion']).toBe('#004000');
    expect(theme.vars['--ed-selection']).toBe('#ff000080');
    expect(convert({ type: 'dark', colors: { 'editor.background': '#ffffff80' } }).background).toBe('#808080');
    expect(convert({ type: 'light', colors: { 'editor.background': '#00000080' } }).background).toBe('#7f7f7f');
  });

  it('draws an opaque line highlight see-through, so that the selection under it shows', () => {
    const { vars } = convert({ colors: { 'editor.background': '#282c34', 'editor.lineHighlightBackground': '#2c313c' } });
    const [r, g, b, a] = channels(vars['--ed-active-line']!);
    expect(a).toBeLessThan(0.2);
    [[r, 0x28, 0x2c], [g, 0x2c, 0x31], [b, 0x34, 0x3c]].forEach(([over, under, stated]) => expect(Math.abs(under! + (over! - under!) * a! - stated!)).toBeLessThanOrEqual(1));
  });

  it('draws a line highlight that is only a border as the theme does', () => {
    const { vars } = convert({ colors: { 'editor.background': '#282a36', 'editor.lineHighlightBorder': '#44475a' } });
    expect(vars).toMatchObject({ '--ed-active-line': '#00000000', '--ed-active-line-border': '#44475a' });
  });

  it('keeps a light theme’s dark side bar, with its own text, and leaves dark surfaces out where the text is dark', () => {
    const { vars } = convert({
      type: 'light',
      colors: {
        'editor.background': '#ffffff',
        'editor.foreground': '#222222',
        'sideBar.background': '#101020',
        'sideBar.foreground': '#d0d0e0',
        'titleBar.activeBackground': '#101020',
        'input.background': '#101020',
        'terminal.ansiGreen': '#2e7d32',
      },
    });
    expect(vars).toMatchObject({ '--bg-side': '#101020', '--fg-side': '#d0d0e0', '--bg': '#ffffff' });
    for (const surface of ['--sidebar', '--bg-field', '--bg-cell', '--field']) expect(contrast(vars['--fg']!, vars[surface]!), surface).toBeGreaterThanOrEqual(4.5);
    // no one quiet grey reads 4.5 : 1 on both white and near black: the best there is for both
    for (const surface of ['--bg-pane', '--bg-side']) expect(contrast(vars['--muted']!, vars[surface]!), surface).toBeGreaterThanOrEqual(3);
    // nor does any one error, warning or "cited": each keeps its hue, at the shade that reads best on both
    for (const [property, own] of [['--error', '#c62828'], ['--warning', '#bf8803'], ['--cited', '#2e7d32']] as const) {
      for (const surface of ['--bg-pane', '--bg-side']) expect(contrast(vars[property]!, vars[surface]!), `${property} on ${surface}`).toBeGreaterThanOrEqual(4);
      expect(Math.abs(hue(vars[property]!) - hue(own)), `${property} ${vars[property]}`).toBeLessThanOrEqual(3);
    }
    // and the reverse, a dark theme with a light side bar
    const { vars: night } = convert({
      type: 'dark',
      colors: { 'editor.background': '#181818', 'editor.foreground': '#d4d4d4', 'sideBar.background': '#ffffff', 'sideBar.foreground': '#333333' },
    });
    for (const [property, own] of [['--error', '#f85149'], ['--warning', '#cca700'], ['--cited', '#4cc263']] as const) {
      for (const surface of ['--bg-pane', '--bg-side']) expect(contrast(night[property]!, night[surface]!), `${property} on ${surface}`).toBeGreaterThanOrEqual(4);
      expect(Math.abs(hue(night[property]!) - hue(own)), `${property} ${night[property]}`).toBeLessThanOrEqual(3);
    }
  });

  it('makes a selection that would hide the text more see-through, and the other places of the word with it', () => {
    // VS Code's Dark High Contrast (hc_black.json, MIT): a white selection under white text
    const { vars } = convert({ colors: { 'editor.background': '#000000', 'editor.foreground': '#FFFFFF', 'editor.selectionBackground': '#FFFFFF' } }, 'hc-black');
    for (const property of ['--ed-selection', '--ed-selection-inactive', '--ed-selection-match'])
      expect(contrast(vars['--fg']!, laid(vars[property]!, vars['--bg-pane']!)), property).toBeGreaterThanOrEqual(4.5);
    // the theme's white, no more see-through than the text needs; the other places quieter than the selection
    expect(vars['--ed-selection']).toMatch(/^#ffffff[0-9a-f]{2}$/i);
    expect(contrast(laid(vars['--ed-selection']!, '#000000'), '#000000')).toBeGreaterThan(4);
    expect(channels(vars['--ed-selection-match']!)[3]).toBeLessThan(channels(vars['--ed-selection']!)[3]!);
  });

  it('leaves a selection the text reads on exactly as the theme states it', () => {
    // VS Code's Dark+ and Dark Modern
    const stated = { 'editor.selectionBackground': '#264F78', 'editor.inactiveSelectionBackground': '#3A3D41', 'editor.selectionHighlightBackground': '#ADD6FF26' };
    const { vars } = convert({ colors: { 'editor.background': '#1F1F1F', 'editor.foreground': '#CCCCCC', ...stated } });
    expect(vars).toMatchObject({ '--ed-selection': '#264F78', '--ed-selection-inactive': '#3A3D41', '--ed-selection-match': '#ADD6FF26' });
  });

  it('keeps a selection that can be seen where the text is too faint to read 4.5 : 1 beside one', () => {
    // VS Code's Solarized Dark: its text reads 4.75 : 1 on its own background, so only a selection
    // nobody could see would leave 4.5 : 1
    const { vars } = convert({ colors: { 'editor.background': '#002B36', 'editor.foreground': '#839496', 'editor.selectionBackground': '#274642' } });
    const [stated, shown] = ['#274642', laid(vars['--ed-selection']!, '#002B36')];
    expect(contrast(shown, '#002B36')).toBeGreaterThanOrEqual(1.2);
    expect(contrast(shown, '#002B36')).toBeLessThan(1.25);
    expect(contrast('#839496', shown)).toBeGreaterThan(contrast('#839496', stated) + 0.5);
    // Solarized Light: the text reads 4.1 : 1 without any selection, and this one is faint already
    expect(convert({ colors: { 'editor.background': '#FDF6E3', 'editor.foreground': '#657B83', 'editor.selectionBackground': '#EEE8D5' } }).vars['--ed-selection']).toBe('#EEE8D5');
  });

  it('takes the first accent that reads as text on the editor, else the first that stands out from it', () => {
    // Dark Modern's button blue reaches 3.6 : 1, its link blue 6.6 : 1
    const { vars } = convert({ colors: { 'editor.background': '#1f1f1f', 'button.background': '#0078d4', 'button.foreground': '#ffffff', 'textLink.foreground': '#4daafc' } });
    expect(vars).toMatchObject({ '--accent': '#4daafc', '--accent-button': '#0078d4', '--accent-button-fg': '#ffffff' });
    expect(contrast(vars['--accent-fg']!, '#4daafc')).toBeGreaterThanOrEqual(4.5);
    // none reaches 4.5 : 1: the first that reaches 3 : 1
    expect(convert({ colors: { 'editor.background': '#1f1f1f', 'button.background': '#0078d4', 'textLink.foreground': '#3b82c4' } }).vars['--accent']).toBe('#0078d4');
  });

  it('takes no wholly clear colour for an accent: it draws nothing', () => {
    // VS Code's Dark High Contrast states no accent, only a clear status bar item
    const { vars } = convert({ colors: { 'editor.background': '#000000', 'editor.foreground': '#FFFFFF', 'statusBarItem.remoteBackground': '#00000000' } }, 'hc-black');
    expect(vars['--accent']).toBe('#6ea0ff');
  });

  it('colours the chosen completion as VS Code’s suggest widget, else as its quick pick, else as its lists', () => {
    const colours = (colors: Record<string, string>): string[] => {
      const { vars } = convert({ colors: { 'editor.background': '#ffffff', 'editorSuggestWidget.background': '#f8f8f8', ...colors } });
      return [vars['--ed-list-selection']!, vars['--ed-list-selection-fg']!];
    };
    // Light Modern states no colours for the suggest widget's row, and a pale grey for its lists'
    const modern = {
      'quickInputList.focusBackground': '#005fb8',
      'quickInputList.focusForeground': '#ffffff',
      'list.activeSelectionBackground': '#e8e8e8',
      'list.activeSelectionForeground': '#000000',
    };
    expect(colours(modern)).toEqual(['#005fb8', '#ffffff']);
    expect(colours({ ...modern, 'editorSuggestWidget.selectedBackground': '#04395e', 'editorSuggestWidget.selectedForeground': '#eeeeee' })).toEqual(['#04395e', '#eeeeee']);
    expect(colours({ 'list.activeSelectionBackground': '#c4d9f5', 'list.activeSelectionForeground': '#000000' })).toEqual(['#c4d9f5', '#000000']);
  });

  it('colours the chosen completion as the accent button where the theme’s row would hardly show', () => {
    const { vars } = convert({ colors: { 'editor.background': '#ffffff', 'button.background': '#005fb8', 'button.foreground': '#ffffff', 'list.activeSelectionBackground': '#f0f0f0', 'list.activeSelectionForeground': '#000000' } });
    expect(vars).toMatchObject({ '--ed-list-selection': '#005fb8', '--ed-list-selection-fg': '#ffffff' });
  });
});

/** A role's colour, style and weight. */
const look = (theme: ColorTheme, role: string): string[] => ['', '-style', '-weight'].map((part) => theme.vars[`--syn-${role}${part}`]!);

/** Rules of Dracula Theme's own file, in its order. */
const DRACULA_TOKENS: VsCodeTheme['tokenColors'] = [
  { scope: ['markup.heading'], settings: { foreground: '#BD93F9', fontStyle: 'bold' } },
  { scope: ['markup.inline.raw', 'markup.raw.restructuredtext'], settings: { foreground: '#50FA7B' } },
  { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: '#6272A4' } },
  { scope: ['constant', 'variable.other.constant'], settings: { foreground: '#BD93F9' } },
  { scope: ['constant.character.escape', 'constant.regexp'], settings: { foreground: '#FF79C6' } },
  { scope: ['variable.parameter'], settings: { foreground: '#FFB86C', fontStyle: 'italic' } },
  { scope: ['keyword', 'punctuation.definition.keyword'], settings: { foreground: '#FF79C6' } },
  { scope: ['support'], settings: { foreground: '#8BE9FD', fontStyle: 'italic' } },
  { scope: ['support.function', 'support.type.property-name'], settings: { fontStyle: 'regular' } },
  { scope: ['punctuation.definition.arguments.begin'], settings: { foreground: '#F8F8F2' } },
  { scope: ['entity.name.type'], settings: { foreground: '#8BE9FD', fontStyle: 'italic' } },
  { scope: ['string'], settings: { foreground: '#F1FA8C' } },
  { scope: ['punctuation.definition.string.begin', 'punctuation.definition.string.end'], settings: { foreground: '#E9F284' } },
  { scope: ['variable'], settings: { foreground: '#F8F8F2' } },
];

describe('syntax colours, by VS Code’s rules', () => {
  it('colours each role as VS Code colours the same text of a LaTeX or BibTeX file', () => {
    const theme = convert({ ...DRACULA, tokenColors: DRACULA_TOKENS });

    expect(Object.fromEntries(['comment', 'keyword', 'command', 'env', 'heading', 'math', 'math-delim', 'math-command', 'verbatim', 'escape', 'operator', 'punctuation', 'string', 'number', 'label', 'property', 'variable', 'code'].map((role) => [role, look(theme, role)]))).toEqual({
      comment: ['#6272A4', 'normal', 'normal'],
      keyword: ['#FF79C6', 'normal', 'normal'],
      // support.function's "regular" takes back the italics of `support`
      command: ['#8BE9FD', 'normal', 'normal'],
      env: ['#FFB86C', 'italic', 'normal'],
      heading: ['#BD93F9', 'normal', 'bold'],
      math: ['#8BE9FD', 'italic', 'normal'],
      'math-delim': ['#E9F284', 'italic', 'normal'],
      'math-command': ['#BD93F9', 'italic', 'normal'],
      verbatim: ['#50FA7B', 'normal', 'normal'],
      escape: ['#FF79C6', 'normal', 'normal'],
      operator: ['#FF79C6', 'normal', 'normal'],
      punctuation: ['#F8F8F2', 'normal', 'normal'],
      string: ['#F1FA8C', 'normal', 'normal'],
      number: ['#BD93F9', 'normal', 'normal'],
      label: ['#8BE9FD', 'italic', 'normal'],
      property: ['#8BE9FD', 'normal', 'normal'],
      variable: ['#F8F8F2', 'normal', 'normal'],
      code: ['#F8F8F2', 'normal', 'normal'],
    });
  });

  it('matches a selector to its scope and all below it, the more specific first, then the later', () => {
    const theme = convert({
      tokenColors: [
        { scope: 'keyword.control', settings: { foreground: '#000001' } },
        { scope: 'keyword, constant.numeric', settings: { foreground: '#000002' } },
        { scope: 'comment', settings: { foreground: '#000003' } },
        { scope: 'comment', settings: { foreground: '#000004' } },
        { scope: 'stri', settings: { foreground: '#000005' } },
      ],
    });
    expect(look(theme, 'keyword')[0]).toBe('#000001');
    expect(look(theme, 'number')[0]).toBe('#000002');
    expect(look(theme, 'comment')[0]).toBe('#000004');
    expect(look(theme, 'string')[0]).toBe(theme.vars['--fg']);
  });

  it('reads the scopes around a selector', () => {
    const theme = convert({
      tokenColors: [
        { scope: 'text.tex support.function', settings: { foreground: '#000001' } },
        { scope: 'support.function', settings: { foreground: '#000002' } },
        { scope: 'comment', settings: { foreground: '#000003' } },
        { scope: 'source.js comment', settings: { foreground: '#000004' } },
      ],
    });
    expect(look(theme, 'command')[0]).toBe('#000001');
    expect(look(theme, 'comment')[0]).toBe('#000003');
  });

  it('takes italics and bold from fontStyle, with or without a colour', () => {
    const theme = convert({
      tokenColors: [
        { scope: 'keyword', settings: { foreground: '#000001', fontStyle: 'bold italic underline' } },
        { scope: 'support', settings: { foreground: '#000002', fontStyle: 'italic' } },
        { scope: 'support.function', settings: { fontStyle: '' } },
        { scope: 'comment', settings: { fontStyle: 'italic' } },
      ],
    });
    expect(look(theme, 'keyword')).toEqual(['#000001', 'italic', 'bold']);
    expect(look(theme, 'command')).toEqual(['#000002', 'normal', 'normal']);
    expect(look(theme, 'comment')).toEqual([theme.vars['--muted'], 'italic', 'normal']);
  });

  it('reads a theme that only colours tokens, its rules without a scope as the defaults', () => {
    const theme = convert(parseThemeFile('{ "tokenColors": [{ "settings": { "foreground": "#eeeeee", "background": "#111111" } }, { "scope": "comment", "settings": { "foreground": "#777777" } }] }'));
    expect(theme).toMatchObject({ kind: 'dark', background: '#111111' });
    expect(theme.vars).toMatchObject({ '--bg-pane': '#111111', '--fg': '#eeeeee', '--syn-command': '#eeeeee', '--syn-comment': '#777777' });
  });

  it('skips malformed rules', () => {
    const theme = convert({
      tokenColors: [
        null,
        'x',
        { scope: 'comment' },
        { scope: 'comment', settings: null },
        { scope: 5, settings: { foreground: '#000001' } },
        { scope: ['comment', 7, ''], settings: { foreground: 'red' } },
        { scope: 'string', settings: { foreground: '#000002', fontStyle: 5 } },
      ] as never,
    });
    expect(look(theme, 'comment')[0]).toBe(theme.vars['--muted']);
    expect(look(theme, 'keyword')[0]).toBe(theme.vars['--fg']);
    expect(look(theme, 'string')).toEqual(['#000002', 'normal', 'normal']);
  });
});

describe('the theme’s style sheet', () => {
  const sheet = (vars: Record<string, string>): string => colorThemeCss({ id: 'file/x', name: 'X', kind: 'dark', background: '#000000', vars });

  it('sets the properties on :root, each !important', () => {
    expect(sheet({ '--bg': '#000000', '--ed-selection': '#44475AcC', '--syn-comment-style': 'italic', '--syn-comment-weight': 'bold', '--w': '600', '--n': 'normal', '--c': '#FFF' })).toBe(
      ':root {\n  --bg: #000000 !important;\n  --ed-selection: #44475AcC !important;\n  --syn-comment-style: italic !important;\n  --syn-comment-weight: bold !important;\n  --w: 600 !important;\n  --n: normal !important;\n  --c: #FFF !important;\n}\n',
    );
  });

  it('lets nothing through but property names and colours, italic, normal, bold and weights', () => {
    const hostile = JSON.parse(
      String.raw`{ "--ok": "#abc", "--a;}body{display:none": "#000000", "--B": "#000000", "color": "#000000", "--": "#000000",
        "--c": "red", "--d": "#000000; } body { display: none", "--e": "url(https://example.com/x)", "--f": "var(--bg)",
        "--g": "#12345", "--h": "0", "--i": "1001", "--j": "#000000 !important", "--k": "italic\n}", "--l": "expression(alert(1))",
        "--m": "BOLD", "--n": 5, "__proto__": "#000000", "--o": "\\23 000000", "--p": "", "--q": null, "--r\n}": "#000000" }`,
    ) as Record<string, string>;
    expect(sheet(hostile)).toBe(':root {\n  --ok: #abc !important;\n}\n');
  });

  it('carries every value of a converted theme, and nothing else a theme file says', () => {
    const theme = convertVsCodeTheme(
      { ...DRACULA, name: '} body { display: none }', tokenColors: [...DRACULA_TOKENS!, { scope: '} * { x', settings: { foreground: '#000000;}', fontStyle: '} a { b' } }] },
      { id: 'file/x', name: '</style><script>' },
    );
    const css = colorThemeCss(theme);
    expect(css.split('\n')).toHaveLength(Object.keys(theme.vars).length + 3);
    expect(css).not.toMatch(/body|script|display|[<>*]/);
    expect(css.match(/[{}]/g)).toEqual(['{', '}']);
  });
});

/** The files under `folder` (from packages/) whose names end in `ending`. */
function files(folder: string, ending: string): string[] {
  const root = fileURLToPath(new URL(`../../${folder}/`, import.meta.url));
  return readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith(ending)).map((f) => path.join(root, f));
}
const read = (file: string): string => readFileSync(file, 'utf8');

const STYLE_SHEETS: Array<[string, string]> = [
  ...[...files('app/src', '.css'), ...files('preview/src', '.css')].map((file): [string, string] => [file, read(file)]),
  ['bib-search-styles.ts', BIB_SEARCH_STYLES],
];
const SOURCES = [...files('editor/src', '.ts'), ...files('app/src/renderer', '.ts'), ...files('app/src/bib-panel', '.ts'), ...files('preview/src', '.ts')];

/** The style rules of every state the editor makes: its own, and those of the packages it uses. */
function editorRules(): string[] {
  const options = { wrap: {}, keymap: 'default' as const, fontSize: 13, completion: { labels: [], citations: [], files: [] } as never };
  const states = [
    ...(['latex', 'bibtex', 'context', 'metapost', 'metafont', 'postscript'] as const).map((language) => editorExtensions({ ...options, language })),
    readOnlyExtensions({ language: 'latex', keymap: 'default', fontSize: 13 }),
    snippetFileEditing(() => 'user.snippets', () => 'user'),
  ];
  return states.flatMap((extensions) => EditorState.create({ extensions }).facet(EditorView.styleModule).map((module) => module.getRules()));
}

/** Every custom property the style sheets and the editor define or read. */
function propertiesInUse(): Set<string> {
  const used = new Set<string>();
  // (?=…): not the start of a name a template finishes, as in `var(--syn-${role})`
  for (const text of [...STYLE_SHEETS.map(([, css]) => css), ...SOURCES.map(read), ...editorRules()])
    for (const [, name] of text.matchAll(/var\(\s*(--[a-z0-9-]+)(?=\s*[,)])/g)) used.add(name!);
  for (const [, css] of STYLE_SHEETS) for (const [, name] of css.matchAll(/(?<![\w-])(--[a-z0-9-]+)\s*:/g)) used.add(name!);
  // the editor's `@container style(--ed-themed: 1)` reads a property too
  for (const rules of editorRules()) for (const [, name] of rules.matchAll(/style\(\s*(--[a-z0-9-]+)/g)) used.add(name!);
  return used;
}

/** Properties that hold no colour, and the typeset pages' own (`--page-…`), which a theme leaves alone. */
const NOT_THEMED = /^--(?:ui|mono|math|tf-mono|tf-column|tf-hang|tree-pad|tree-indent|tree-depth|page-[a-z-]+)$/;

/** A colour written out. */
const LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\((?!\s*from\b)|(?<![\w-])(?:white|black|silver|gray|grey|red|orange|yellow|green|cyan|blue|purple|magenta)(?![\w-])/i;

/** `value` without its var() calls and their fallbacks. */
function bare(value: string): string {
  for (let at = value.indexOf('var('); at >= 0; at = value.indexOf('var(')) {
    let open = 0;
    let end = at + 3;
    do open += value[end] === '(' ? 1 : value[end] === ')' ? -1 : 0;
    while (open > 0 && ++end < value.length);
    value = value.slice(0, at) + value.slice(end + 1);
  }
  return value;
}

/** What the rules for exactly `selector` in the style sheet `name` set `property` to, the last of them. */
function declared(name: string, selector: string, property: string): string | undefined {
  const [, css = ''] = STYLE_SHEETS.find(([file]) => path.basename(file) === name) ?? [];
  let value: string | undefined;
  for (const [, at, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]*)\{([^{}]*)\}/g))
    if (at!.replace(/\s+/g, ' ').trim() === selector)
      for (const [, set] of body!.matchAll(new RegExp(`(?<![\\w-])${property}\\s*:([^;]*)`, 'g'))) value = set!.trim();
  return value;
}

describe('every colour of the windows and the editor', () => {
  const themed = convert({ colors: { 'editor.background': '#101418' } }).vars;

  it('writes text that lies on a side bar’s surface in --fg-side', () => {
    // a light theme may have a dark side bar: these rules write straight on a --bg-side surface
    for (const [file, selector] of [
      ['styles.css', ".sb-tab[aria-selected='true']"],
      ['bib-outline.css', '.bo-entry'],
      ['project-tools.css', '.tf-notes-tag'],
      ['extras.css', '.tb-btn:hover:not([disabled])'],
      ['extras.css', ".tb-btn[aria-expanded='true']"],
      ['extras.css', '.log-head'],
      ['extras.css', '.problem-toggle:hover, .problem-log:hover'],
      ['help.css', '.contents a, .results a'],
      ['thumbnails.css', '.tfv-thumb.current'],
      ['docs.css', '.dz-message'],
    ] as const)
      expect(declared(file, selector, 'color'), `${file}: ${selector}`).toMatch(/^var\(--fg-side, var\(--fg/);
    // a surface of their own within the side bar, which would else inherit its text colour
    expect(declared('extras.css', '.problem-context, .problem-help', 'color')).toBe('var(--fg)');
  });

  it('is a property a theme gives a value', () => {
    const used = propertiesInUse();
    expect([...used]).toEqual(expect.arrayContaining(['--bg', '--sidebar', '--field-fill', '--syn-comment-weight', '--ed-cursor']));
    expect([...used].filter((name) => !NOT_THEMED.test(name) && !(name in themed)).sort()).toEqual([]);
  });

  it('is read somewhere: a theme sets nothing that nothing shows', () => {
    const used = propertiesInUse();
    expect(Object.keys(themed).filter((name) => !used.has(name))).toEqual([]);
  });

  it('is defined on the root alone: a definition further down would win over the theme’s', () => {
    const lower: string[] = [];
    for (const [file, css] of STYLE_SHEETS)
      for (const [, selector, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]*)\{([^{}]*)\}/g)) {
        if (selector!.split(',').every((one) => /^\s*:root[^\s>+~]*\s*$/.test(one))) continue;
        for (const [, name] of body!.matchAll(/(?<![\w-])(--[a-z0-9-]+)\s*:/g)) if (name! in themed) lower.push(`${path.basename(file)}: ${selector!.trim()} { ${name} }`);
      }
    expect(lower).toEqual([]);
  });

  it('writes a help search hit in a colour that reads on its mark, whatever the side bar is', () => {
    // the side bar is dark, the mark is laid on the white page: the side bar's text would be lost on it
    const { vars } = convert({ type: 'light', colors: { 'editor.background': '#ffffff', 'editor.foreground': '#222222', 'sideBar.background': '#101020', 'sideBar.foreground': '#d0d0e0' } });
    expect(declared('help.css', '.results mark', 'color')).toBe('var(--mark-fg, inherit)');
    expect(contrast(vars['--mark-fg']!, vars['--mark']!)).toBeGreaterThanOrEqual(4.5);
  });

  it('draws the Settings switch as before without a theme, and in the theme’s colours with one', () => {
    expect(declared('settings.css', 'input.switch::after', 'background')).toBe('var(--switch-knob, #ffffff)');
    expect(declared('settings.css', 'input.switch::after', 'box-shadow')).toBe('0 1px 2px var(--switch-shadow, rgb(0 0 0 / 0.3))');
    // a light knob and a dark shadow, light or dark
    const dark = convert(DRACULA).vars;
    expect([dark['--switch-knob'], dark['--switch-shadow']]).toEqual(['#F8F8F2', '#21222c99']);
    const light = convert({ colors: { 'editor.background': '#ffffff', 'editor.foreground': '#333333' } }).vars;
    expect([light['--switch-knob'], light['--switch-shadow']]).toEqual(['#ffffff', '#3333334d']);
  });

  it('keeps the knob of a switch that is on visible on a pale accent', () => {
    expect(declared('settings.css', 'input.switch:checked::after', 'background')).toBe('var(--switch-knob-on, var(--switch-knob, #ffffff))');
    // VS Code's Dark Modern: the accent is its pale link blue, on which the light knob would be lost
    const { vars } = convert({ colors: { 'editor.background': '#1f1f1f', 'editor.foreground': '#cccccc', 'button.background': '#0078d4', 'textLink.foreground': '#4daafc' } });
    expect(contrast(vars['--switch-knob-on']!, vars['--accent']!)).toBeGreaterThanOrEqual(4.5);
    // where the knob stands out from the accent it is the same on and off
    const dracula = convert(DRACULA).vars;
    expect(dracula['--switch-knob-on']).toBe(dracula['--switch-knob']);
  });

  it('rings the editor’s fields and ticks checkboxes in the theme’s colours, in the system’s without one', () => {
    const { vars } = convert({ colors: { 'editor.background': '#ffffff', focusBorder: '#8250df' } });
    expect(vars['--ed-focus-ring']).toBe('#8250df');
    expect(vars['--check-accent']).toBe(vars['--accent']);
    expect(editorRules().join('\n')).toMatch(/\.cm-textfield:focus-visible \{outline-color: var\(--ed-focus-ring, -webkit-focus-ring-color\)/);
    for (const sheet of ['styles.css', 'report.css']) expect(declared(sheet, ':root', 'accent-color'), sheet).toBe('var(--check-accent, auto)');
  });

  it('is written in a style sheet only as a property’s value or fallback, but for the typeset pages', () => {
    const written: string[] = [];
    for (const [file, css] of STYLE_SHEETS) {
      // innermost blocks only: `selector { declarations }`
      for (const [, selector, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]*)\{([^{}]*)\}/g)) {
        // the pages' Paper and Night looks
        if (/\.tfv-page\b|\.tfv-thumb-frame\b|\.night\b/.test(selector!)) continue;
        for (const declaration of body!.split(';')) {
          const [property, ...value] = declaration.split(':');
          // a mask's colours are never seen: only how opaque they are
          if (/^\s*(?:--|mask)/.test(property!) || !LITERAL.test(bare(value.join(':')))) continue;
          written.push(`${path.basename(file)}: ${selector!.trim()} { ${declaration.trim()} }`);
        }
      }
    }
    expect(written).toEqual([]);
  });

  it('is written in the editor’s and the window’s sources only as a fallback', () => {
    const written: string[] = [];
    const style = /\b(?:color|background\w*|border\w*|boxShadow|outline\w*|fill|stroke|caretColor|textDecoration\w*)\s*:\s*(['"`])((?:\\.|(?!\1).)*)\1/g;
    for (const file of SOURCES) for (const [match, , value] of read(file).matchAll(style)) if (LITERAL.test(bare(value!))) written.push(`${path.basename(file)}: ${match}`);
    expect(written).toEqual([]);
  });
});
