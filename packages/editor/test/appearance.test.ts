// The editor in the window's appearance (src/appearance.ts): what the page says, and the state
// that starts from it. Following a change live is held by the app's e2e (beta, Appearance).

import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';

import { followAppearance, pageIsDark } from '../src/appearance.ts';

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
