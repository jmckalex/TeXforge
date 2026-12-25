import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';

import { editorExtensions, readOnlyExtensions } from '../../editor/src/setup.ts';
import { snippetFileEditing } from '../../editor/src/snippets/file-editor.ts';
import { BIB_SEARCH_STYLES } from '../src/bib-panel/bib-search-styles.ts';
import { colorThemeCss, convertVsCodeTheme, mergeThemes, parseThemeFile, type ColorTheme, type TokenColorRule, type VsCodeTheme } from '../src/shared/color-theme.ts';
import { TABLE_EDITOR, TIKZ_EDITOR } from '../src/shared/features.ts';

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

  it('merges a chain of any length at once, the innermost base first', () => {
    const merged = mergeThemes(
      { name: 'Base', colors: { a: '#000000', b: '#000000' }, tokenColors: [{ scope: 'comment', settings: { foreground: '#111111' } }] },
      { colors: { b: '#222222' } },
      { name: 'Over', include: './middle.json', colors: { c: '#333333' }, tokenColors: [{ scope: 'keyword', settings: { foreground: '#222222' } }] },
    );
    expect(merged).toEqual({
      name: 'Over',
      colors: { a: '#000000', b: '#222222', c: '#333333' },
      tokenColors: [
        { scope: 'comment', settings: { foreground: '#111111' } },
        { scope: 'keyword', settings: { foreground: '#222222' } },
      ],
    });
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
      '--warning': '#8BE9FD',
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

  it('reads at most 5000 selectors of one scope text and 20 000 of one theme', () => {
    const junk = (n: number): string => Array.from({ length: n }, (_, i) => `x${i}`).join(',');
    const rule = (scope: string, foreground = '#111111'): TokenColorRule => ({ scope, settings: { foreground } });
    const comment = (tokenColors: TokenColorRule[]): string => convert({ tokenColors }).vars['--syn-comment']!;
    // the 5000th selector of a scope text counts, the 5001st does not
    expect(comment([rule(`${junk(4999)},comment`, '#ff0000')])).toBe('#ff0000');
    expect(comment([rule(`${junk(5000)},comment`, '#ff0000')])).not.toBe('#ff0000');
    // and of a whole theme the first 20 000
    const full = [rule(junk(5000)), rule(junk(5000)), rule(junk(5000)), rule(junk(4999))];
    expect(comment([...full, rule('comment', '#ff0000')])).toBe('#ff0000');
    expect(comment([...full, rule(junk(1)), rule('comment', '#ff0000')])).not.toBe('#ff0000');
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

describe('what a theme states that would not show', () => {
  const light = (colors: Record<string, string>): Record<string, string> =>
    convert({ colors: { 'editor.background': '#ffffff', 'sideBar.background': '#f3f3f3', 'button.background': '#005fb8', ...colors } }).vars;

  it('makes the editor’s, the side bar’s and the button’s text readable, and keeps what reads at 3 : 1', () => {
    const faint = light({ 'editor.foreground': '#fefefe', 'sideBar.foreground': '#f0f0f0', 'button.foreground': '#0a60b8' });
    for (const [text, on] of [['--fg', '--bg-pane'], ['--fg-side', '--bg-side'], ['--accent-button-fg', '--accent-button'], ['--ed-action-fg', '--ed-action']] as const) {
      expect(contrast(faint[text]!, faint[on]!), text).toBeGreaterThanOrEqual(3);
    }
    expect(light({ 'editor.foreground': '#949494', 'sideBar.foreground': '#8b8b8b', 'button.foreground': '#9ecbff' })).toMatchObject({
      '--fg': '#949494',
      '--fg-side': '#8b8b8b',
      '--accent-button-fg': '#9ecbff',
    });
  });

  it('writes quiet text in the theme’s description colour only if it reads on every surface', () => {
    // Tokyo Night's: 2.5 : 1 on its own background
    const tokyo = { 'editor.background': '#1a1b26', 'editor.foreground': '#a9b1d6', 'sideBar.background': '#16161e', 'titleBar.activeBackground': '#16161e' };
    const { vars } = convert({ colors: { ...tokyo, descriptionForeground: '#515670' } });
    expect(vars['--muted']).not.toBe('#515670');
    for (const on of ['--bg', '--bg-pane', '--bg-side']) expect(contrast(vars['--muted']!, vars[on]!), on).toBeGreaterThanOrEqual(4.5);
    expect(convert({ colors: { ...tokyo, descriptionForeground: '#787c99' } }).vars['--muted']).toBe('#787c99');
  });

  it('takes errors and warnings from the editor’s own colours first', () => {
    const colors = { 'editor.background': '#1a1b26', errorForeground: '#515670', 'list.errorForeground': '#bb616b', 'editorError.foreground': '#db4b4b', 'list.warningForeground': '#c49a5a', 'notificationsWarningIcon.foreground': '#c49a5b', 'editorWarning.foreground': '#e0af68' };
    expect(convert({ colors }).vars).toMatchObject({ '--error': '#db4b4b', '--warning': '#e0af68' });
    expect(convert({ colors: { 'editor.background': '#ffffff', errorForeground: '#b00000', 'list.errorForeground': '#aa0000' } }).vars['--error']).toBe('#b00000');
  });

  it('takes the first of them that reads on the editor, the side bar and the windows, a see-through one as it is drawn', () => {
    // the editor's own are wholly clear, or all but clear: the Settings window wrote its warnings in them
    const seen = light({ 'editorError.foreground': '#ff000000', errorForeground: '#b00000', 'editorWarning.foreground': '#89550310', 'list.warningForeground': '#895503' });
    expect(seen).toMatchObject({ '--error': '#b00000', '--warning': '#895503' });
    // see-through, but it reads once it is drawn
    expect(light({ 'editorError.foreground': '#b00000e6' })['--error']).toBe(laid('#b00000e6', '#ffffff'));
    // wholly clear is as good as not stated
    expect(light({ 'editorWarning.foreground': '#00000000' })['--warning']).toBe(light({})['--warning']);

    // One Monokai: its editorError.foreground is 2.72 : 1 on its editor
    const monokai = convert({ colors: { 'editor.background': '#282c34', 'sideBar.background': '#21252b', 'titleBar.activeBackground': '#282c34', 'editorError.foreground': '#c24038', errorForeground: '#e06c75', 'editorWarning.foreground': '#e5c07b' } }).vars;
    expect(monokai).toMatchObject({ '--error': '#e06c75', '--warning': '#e5c07b' });
    // Night Owl Light: both of its warnings are 1.89 : 1, so the first is made to read
    const owl = convert({ type: 'light', colors: { 'editor.background': '#FBFBFB', 'sideBar.background': '#F0F0F0', 'titleBar.activeBackground': '#F0F0F0', 'editorError.foreground': '#E64D49', errorForeground: '#403f53', 'editorWarning.foreground': '#daaa01', 'list.warningForeground': '#daaa01' } }).vars;
    expect(owl['--error']).toBe('#E64D49');
    for (const on of ['--bg', '--bg-pane', '--bg-side']) expect(contrast(owl['--warning']!, owl[on]!), on).toBeGreaterThanOrEqual(3);
    expect(Math.abs(hue(owl['--warning']!) - hue('#daaa01'))).toBeLessThanOrEqual(3);
  });

  it('takes a hover’s and the chosen row’s text as VS Code does: the first in its order that reads on what is drawn', () => {
    // Tokyo Night states no editorHoverWidget.foreground: its widgets' text reads on the hover
    const tokyo = light({ 'editorHoverWidget.background': '#16161e', 'editorWidget.background': '#16161e', 'editorWidget.foreground': '#787c99' });
    expect(tokyo['--ed-tooltip-fg']).toBe('#787c99');
    // a hover's text without a hover's background, and one passed over that would not show
    expect(light({ 'editorHoverWidget.foreground': '#112233' })['--ed-tooltip-fg']).toBe('#112233');
    expect(light({ 'editorHoverWidget.foreground': '#fefefe', 'editorWidget.foreground': '#223344' })['--ed-tooltip-fg']).toBe('#223344');
    // Night Owl: the row's background is the suggest widget's, its text the lists'
    const owl = light({ 'editorSuggestWidget.background': '#2c3043', 'editorSuggestWidget.foreground': '#d6deeb', 'editorSuggestWidget.selectedBackground': '#5f7e97', 'list.activeSelectionForeground': '#ffffff' });
    expect(owl).toMatchObject({ '--ed-list-selection': '#5f7e97', '--ed-list-selection-fg': '#ffffff' });
    const row = { 'editorSuggestWidget.selectedBackground': '#04395e', 'quickInputList.focusForeground': '#ffffff', 'list.activeSelectionForeground': '#cccccc' };
    expect(light(row)['--ed-list-selection-fg']).toBe('#ffffff');
    expect(light({ ...row, 'editorSuggestWidget.selectedForeground': '#eeeeee' })['--ed-list-selection-fg']).toBe('#eeeeee');
  });

  it('keeps light text light, and dark text dark, when it has to make it read', () => {
    const button = (background: string, foreground: string): Record<string, string> => light({ 'button.background': background, 'button.foreground': foreground });
    // Night Owl Light's near-white on teal, 2.7 : 1: toward white, not to a dark grey
    const teal = button('#2aa298', '#f0f0f0');
    for (const property of ['--accent-button-fg', '--ed-action-fg']) {
      expect(contrast(teal[property]!, '#2aa298'), property).toBeGreaterThanOrEqual(3);
      expect(contrast(teal[property]!, '#000000'), property).toBeGreaterThan(contrast('#f0f0f0', '#000000'));
    }
    const grey = button('#5a5a5a', '#444444')['--accent-button-fg']!;
    expect(contrast(grey, '#5a5a5a')).toBeGreaterThanOrEqual(3);
    expect(contrast(grey, '#000000')).toBeLessThan(contrast('#444444', '#000000'));
    // white itself is not enough on a near-white button: then the other way
    const pale = button('#f0f0f0', '#fafafa')['--accent-button-fg']!;
    expect(contrast(pale, '#f0f0f0')).toBeGreaterThanOrEqual(3);
  });

  it('writes the completion list in the editor’s text unless the theme states one, whatever its hovers are written in', () => {
    // VS Code's default for editorSuggestWidget.foreground is editor.foreground
    const vars = light({ 'editorWidget.background': '#f0f0f0', 'editorWidget.foreground': '#777777' });
    expect(vars['--ed-tooltip-fg']).toBe('#777777');
    expect(vars['--ed-completion-fg']).toBe(vars['--fg']);
  });

  it('counts the text of the completion list, a panel, a field and a button only with their backgrounds', () => {
    // each of these, taken alone, would be white on white
    const lone = {
      'editorHoverWidget.foreground': '#ffffff',
      'editorWidget.foreground': '#fefefe',
      'editorSuggestWidget.foreground': '#ffffff',
      'editorSuggestWidget.selectedForeground': '#ffffff',
      'quickInputList.focusForeground': '#fefefe',
      'input.foreground': '#ffffff',
      'button.secondaryForeground': '#ffffff',
    };
    const vars = light({ ...lone, 'list.activeSelectionBackground': '#e8e8e8', 'list.activeSelectionForeground': '#123456' });
    for (const part of ['--ed-tooltip', '--ed-completion', '--ed-panel', '--ed-input', '--ed-button']) expect(contrast(vars[`${part}-fg`]!, vars[part]!), part).toBeGreaterThanOrEqual(4.5);
    // the chosen row: the first of the three texts that reads on it
    expect(vars).toMatchObject({ '--ed-list-selection': '#e8e8e8', '--ed-list-selection-fg': '#123456' });
    // with their backgrounds they count
    const paired = light({ ...lone, 'editorHoverWidget.background': '#202020', 'editorSuggestWidget.background': '#303030', 'input.background': '#404040', 'button.secondaryBackground': '#505050' });
    expect(paired).toMatchObject({ '--ed-tooltip-fg': '#ffffff', '--ed-completion-fg': '#ffffff', '--ed-input-fg': '#ffffff', '--ed-button-fg': '#ffffff' });
    expect(light({ ...lone, 'editorWidget.background': '#101010' })).toMatchObject({ '--ed-tooltip-fg': '#ffffff', '--ed-panel-fg': '#fefefe' });
  });

  it('adjusts only an accent that stands out somewhat, and else takes the usual blue', () => {
    // VS Code's Light High Contrast states a white status bar item, and no other accent
    const hc = convert({ colors: { 'statusBarItem.remoteBackground': '#FFFFFF', 'editor.foreground': '#292929' } }, 'hc-light').vars;
    expect(hc['--accent']).toBe('#2f6fde');
    const pale = convert({ colors: { 'editor.background': '#ffffff', 'button.background': '#aad1ff' } }).vars;
    expect(contrast(pale['--accent']!, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(hue(pale['--accent']!)).toBeGreaterThan(200);
    expect(hue(pale['--accent']!)).toBeLessThan(225);
  });

  it('writes accent-coloured text on a side bar in a colour that reads there', () => {
    const { vars } = convert({ type: 'light', colors: { 'editor.background': '#ffffff', 'sideBar.background': '#1b1f27', 'button.background': '#0969da' } });
    expect(contrast(vars['--accent']!, vars['--bg-side']!)).toBeLessThan(4.5);
    expect(contrast(vars['--accent-side']!, vars['--bg-side']!)).toBeGreaterThanOrEqual(4.5);
    expect(declared('extras.css', '.problem-fix, .problem-fix-more', 'color')).toBe('var(--accent-side, var(--accent))');
    expect(declared('extras.css', '.problem-fix, .problem-fix-more', 'border')).toBe('1px solid var(--accent-side, var(--accent))');
    expect(declared('help.css', '.contents li.current > a.topic-link', 'color')).toBe('var(--accent-side, var(--accent))');
  });

  it('rings the chosen row and draws the borders of a high contrast theme as VS Code does', () => {
    const dark = convert({ colors: { 'editor.background': '#000000', 'editor.foreground': '#ffffff' } }, 'hc-black').vars;
    expect(dark).toMatchObject({ '--row-ring': '#f38518', '--line': '#6fc3df' });
    expect(convert({ type: 'hcLight', colors: { 'editor.background': '#ffffff' } }).vars).toMatchObject({ '--row-ring': '#006bbd', '--line': '#0f4a85' });
    // the theme's own come first, and the default ring is the focus border, as in VS Code
    expect(convert({ type: 'hc', colors: { contrastActiveBorder: '#ffff00', contrastBorder: '#00ff00' } }).vars).toMatchObject({ '--row-ring': '#ffff00', '--line': '#00ff00' });
    expect(convert({ type: 'hc', colors: { focusBorder: '#ff00ff', 'sideBar.border': '#111111' } }).vars).toMatchObject({ '--row-ring': '#ff00ff', '--line': '#6fc3df' });
    // no other theme has a ring
    expect(convert({ colors: { 'editor.background': '#000000', contrastActiveBorder: '#ffff00' } }).vars['--row-ring']).toBe('#00000000');
    expect(declared('extras.css', '.cp-row.active', 'outline')).toBe('1px solid var(--row-ring, transparent)');
    expect(declared('extras.css', '.cp-row.active', 'outline-offset')).toBe('-1px');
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
  it('colours each role by Dracula’s rules; titles and verbatim, which VS Code leaves plain, by its heading and raw-text rules', () => {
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

  it('colours symbols in mathematics as VS Code’s grammar names them first', () => {
    const theme = convert({
      tokenColors: [
        { scope: 'constant.other.general.math.tex', settings: { foreground: '#000001' } },
        { scope: 'constant.character.math.tex', settings: { foreground: '#000002' } },
      ],
    });
    expect(look(theme, 'math-command')[0]).toBe('#000002');
    expect(look(convert({ tokenColors: [{ scope: 'constant.other.general.math.tex', settings: { foreground: '#000001' } }] }), 'math-command')[0]).toBe('#000001');
  });

  it('keeps a heading bold when its colour comes from the second of its scopes', () => {
    // Quiet Light's
    const quiet = [
      { scope: 'entity.name.section', settings: { fontStyle: 'bold' } },
      { scope: 'markup.heading', settings: { foreground: '#aa3731' } },
    ];
    expect(look(convert({ type: 'light', tokenColors: quiet }), 'heading')).toEqual(['#aa3731', 'normal', 'bold']);
  });

  it('reads the settings list of an older theme file as its token colours', () => {
    const old = '{ "name": "Old", "settings": [{ "settings": { "background": "#111111" } }, { "scope": "comment", "settings": { "foreground": "#777777" } }] }';
    expect(look(convert(parseThemeFile(old)), 'comment')[0]).toBe('#777777');
    // tokenColors come first
    const both = '{ "tokenColors": [{ "scope": "comment", "settings": { "foreground": "#888888" } }], "settings": [{ "scope": "comment", "settings": { "foreground": "#777777" } }] }';
    expect(look(convert(parseThemeFile(both)), 'comment')[0]).toBe('#888888');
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

// The original's table and picture editors are switched off (app shared/features.ts): their windows
// are never opened and their links in the source never made, and no theme colours them yet. Once one
// is switched on, these checks read its files again.
const SWITCHED_OFF = [
  ...(TABLE_EDITOR ? [] : [/[\\/]app[\\/]src[\\/]table[\\/]/, /[\\/]editor[\\/]src[\\/]table-link\.ts$/]),
  ...(TIKZ_EDITOR ? [] : [/[\\/]app[\\/]src[\\/]picture[\\/]/, /[\\/]editor[\\/]src[\\/]picture-link\.ts$/]),
];
const shown = (file: string): boolean => !SWITCHED_OFF.some((off) => off.test(file));

const STYLE_SHEETS: Array<[string, string]> = [
  ...[...files('app/src', '.css'), ...files('preview/src', '.css')].filter(shown).map((file): [string, string] => [file, read(file)]),
  ['bib-search-styles.ts', BIB_SEARCH_STYLES],
];
const SOURCES = [...files('editor/src', '.ts'), ...files('app/src/renderer', '.ts'), ...files('app/src/bib-panel', '.ts'), ...files('preview/src', '.ts')].filter(shown);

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
const NOT_THEMED = /^--(?:ui|mono|math|ai-height|tf-mono|tf-column|tf-column-width|tf-hang|tree-pad|tree-indent|tree-depth|page-[a-z-]+)$/;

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

  it('rings and fills what stands on the AI side bar in --accent-side', () => {
    // the focus rings, the switch while it is on and the input's ring stand on --bg-side
    const accent = 'var(--accent-side, var(--accent))';
    expect(declared('ai.css', '.ai-button:focus-visible, .ai-switch:focus-visible', 'outline')).toBe(`2px solid ${accent}`);
    expect(declared('ai.css', '.ai-transcript:focus-visible', 'outline')).toBe(`2px solid ${accent}`);
    expect(declared('ai.css', ".ai-switch[aria-checked='true'] .ai-switch-track", 'background')).toBe(accent);
    expect(declared('ai.css', '.ai-input:focus-visible', 'border-color')).toBe(accent);
    expect(declared('ai.css', '.ai-input:focus-visible', 'box-shadow')).toBe(`0 0 0 1px ${accent}`);
  });

  it('writes the AI side bar’s answers in --text-side, the text that reads better on the side bar', () => {
    expect(declared('ai.css', '.ai-side-bar', 'color')).toBe('var(--text-side, var(--fg-side, var(--fg)))');
    // Tokyo Night's side bar text is made for short labels: 4.4 : 1, the editor's 8.5 : 1
    const night = convert({ colors: { 'editor.background': '#1a1b26', 'editor.foreground': '#a9b1d6', 'sideBar.background': '#16161e', 'sideBar.foreground': '#787c99' } }).vars;
    expect([night['--fg-side'], night['--text-side']]).toEqual(['#787c99', '#a9b1d6']);
    expect(contrast(night['--text-side']!, night['--bg-side']!)).toBeGreaterThanOrEqual(7);
    // a light theme with a dark side bar: the side bar's own
    const day = convert({ type: 'light', colors: { 'editor.background': '#ffffff', 'editor.foreground': '#222222', 'sideBar.background': '#101020', 'sideBar.foreground': '#d0d0e0' } }).vars;
    expect(day['--text-side']).toBe('#d0d0e0');
    // Dracula as it was: its side bar states no text of its own
    const dracula = convert(DRACULA).vars;
    expect(dracula['--text-side']).toBe(dracula['--fg-side']);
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

  it('draws an assistant’s suggested edit in the theme’s compare colours, see-through, the text readable on them', () => {
    // none stated: the theme's own green and red, faintly
    const own = convert(DRACULA).vars;
    expect(own['--ed-suggest-ins']).toMatch(/^#50fa7b[0-9a-f]{2}$/i);
    expect(own['--ed-suggest-del']).toMatch(/^#ff5555[0-9a-f]{2}$/i);
    const theirs = convert({ ...DRACULA, colors: { ...DRACULA.colors, 'diffEditor.insertedTextBackground': '#50FA7B20', 'diffEditor.removedTextBackground': '#FF555550' } }).vars;
    expect([theirs['--ed-suggest-ins'], theirs['--ed-suggest-del']]).toEqual(['#50FA7B20', '#FF555550']);
    // an opaque one would hide the selection under it: see-through, and looking the same
    const solid = convert({ colors: { 'editor.background': '#ffffff', 'editor.foreground': '#000000', 'diffEditor.insertedTextBackground': '#d0f0d0' } }).vars;
    expect(solid['--ed-suggest-ins']).toMatch(/^#[0-9a-f]{8}$/i);
    expect(laid(solid['--ed-suggest-ins']!, '#ffffff')).toBe('#d0f0d0');
    for (const vars of [own, theirs, solid])
      for (const name of ['--ed-suggest-ins', '--ed-suggest-del']) expect(contrast(vars['--fg']!, laid(vars[name]!, vars['--bg-pane']!)), name).toBeGreaterThanOrEqual(4.5);
  });

  it('writes the preview’s find field as the editor’s search field with a theme, and leaves it to the system without one', () => {
    const [, css = ''] = STYLE_SHEETS.find(([file]) => path.basename(file) === 'viewer.css') ?? [];
    expect(css).toMatch(/@container style\(--ed-themed: 1\) \{\s*\.tfv-findbar input \{/);
    expect(['color', 'background', 'border'].map((property) => declared('viewer.css', '.tfv-findbar input', property))).toEqual([
      'var(--ed-input-fg)',
      'var(--ed-input)',
      '1px solid var(--ed-input-border)',
    ]);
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
