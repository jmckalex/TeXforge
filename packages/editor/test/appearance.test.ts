// The editor in the window's appearance (src/appearance.ts): what the page says, and the state
// that starts from it. Following a change live is held by the app's e2e (beta, Appearance).

import { setDiagnostics } from '@codemirror/lint';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';

import { followAppearance, pageIsDark } from '../src/appearance.ts';
import { editorExtensions } from '../src/setup.ts';

const page = (theme: string | undefined, systemDark: boolean): Document =>
  ({
    documentElement: { dataset: theme === undefined ? {} : { theme } },
    defaultView: { matchMedia: (q: string) => ({ matches: q === '(prefers-color-scheme: dark)' && systemDark }) },
  }) as unknown as Document;

describe('the page’s appearance', () => {
  it('the app’s choice on the root element, else the system’s', () => {
    expect(pageIsDark(page('dark', false))).toBe(true);
    expect(pageIsDark(page('light', true))).toBe(false);
    expect(pageIsDark(page('system', true))).toBe(true);
    expect(pageIsDark(page('system', false))).toBe(false);
    expect(pageIsDark(page(undefined, true))).toBe(true);
  });

  it('light when there is no page', () => {
    expect(pageIsDark(null)).toBe(false);
    expect(EditorState.create({ extensions: followAppearance() }).facet(EditorView.darkTheme)).toBe(false);
  });
});

describe('a colour theme’s rules in the editor', () => {
  /** The style sheets of a buffer's state with every package in it, in CodeMirror's order: the last is mounted first. */
  const made = EditorState.create({ extensions: editorExtensions({ wrap: {}, keymap: 'vim', fontSize: 13, completion: { labels: [], citations: [], files: [] } as never }) });
  // the lint package adds its style sheet with the first diagnostic
  const sheets = made
    .update(setDiagnostics(made, [{ from: 0, to: 0, severity: 'error', message: 'x' }]))
    .state.facet(EditorView.styleModule)
    .map((module) => module.getRules());
  const place = (rule: RegExp): number => sheets.findIndex((rules) => rule.test(rules));

  it('win over CodeMirror’s packages’ of the same weight: the sheet comes before theirs', () => {
    const ours = place(/var\(--ed-bracket-match,/);
    expect(ours).toBeGreaterThanOrEqual(0);
    for (const theirs of [
      /\.cm-matchingBracket \{background-color: #328c8252;/,
      /\.cm-selectionMatch \{background-color: #99ff7780;/,
      /\.cm-foldPlaceholder \{background-color: #eee;/,
      /\.cm-lint-marker-error \{content: url/,
      /\.cm-lintRange-error \{background-image: url/,
      /> completion-section \{[^}]*border-bottom: 1px solid silver/,
    ]) expect(place(theirs), String(theirs)).toBeGreaterThan(ours);
    // the line under a completion list's section names is silver in CodeMirror's own rules
    expect(sheets[ours]).toMatch(/> completion-section \{border-bottom-color: var\(--ed-completion-border, silver\);\}/);
  });

  it('redraw the marks CodeMirror draws as pictures, only while a theme is in use and with the weight of its own', () => {
    expect(sheets.join('\n')).toMatch(/@container style\(--ed-themed: 1\) \{\.\S+ \.cm-lintRange-error \{background-image: none; text-decoration: underline wavy var\(--ed-lint-error\);\}/);
  });
});
