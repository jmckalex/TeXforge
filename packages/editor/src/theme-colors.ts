/**
 * The editor in a colour theme's colours. A theme is a set of custom properties on the window's
 * root (app shared/color-theme.ts), so every colour of the editor reads one, with what it is
 * without a theme as the fall-back: `--syn-<role>` for the syntax (`syn`), `--ed-<part>` for the
 * rest. Here: the parts CodeMirror and its packages colour themselves, their defaults kept.
 */

import { EditorView } from '@codemirror/view';

/** The syntax colours a theme gives (app shared/color-theme.ts `SYNTAX`, and `code`: a listing's own text). */
export type SyntaxRole =
  | 'comment' | 'meta' | 'keyword' | 'command' | 'env' | 'heading' | 'math' | 'math-delim' | 'math-command'
  | 'verbatim' | 'escape' | 'operator' | 'punctuation' | 'type' | 'constant' | 'number' | 'string' | 'string-special'
  | 'embedded' | 'label' | 'property' | 'variable' | 'inserted' | 'deleted' | 'invalid' | 'code';

/**
 * A role's look: the theme's colour, italics and weight, else what is given here; what is not
 * given is inherited, as it is where nothing is declared.
 */
export function syn(role: SyntaxRole, color?: string, font: { style?: 'italic'; weight?: '600' } = {}): { color: string; fontStyle: string; fontWeight: string } {
  const read = (name: string, otherwise?: string): string => (otherwise === undefined ? `var(${name})` : `var(${name}, ${otherwise})`);
  return {
    color: read(`--syn-${role}`, color),
    fontStyle: read(`--syn-${role}-style`, font.style),
    fontWeight: read(`--syn-${role}-weight`, font.weight),
  };
}

/**
 * CodeMirror's own parts, each falling back to CodeMirror's default. The selectors are
 * CodeMirror's, so `followAppearance` comes first in a state's extensions: then these rules win
 * over the packages' own of the same weight. The dark selection and search matches: appearance.ts.
 */
export const themeColors = EditorView.baseTheme({
  // the drawn cursor; the dark rule after the general one, so that dark keeps CodeMirror's
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--ed-cursor, black)' },
  '&dark .cm-cursor': { borderLeftColor: 'var(--ed-cursor, #ddd)' },
  // Vim's and Emacs's block cursor, whose own rules have the highest precedence: a class more
  '&.cm-editor .cm-fat-cursor': { background: 'var(--ed-block-cursor, #ff9696)' },
  '&.cm-editor:not(.cm-focused) .cm-fat-cursor': { background: 'none', outline: 'solid 1px var(--ed-block-cursor, #ff9696)' },
  '&light .cm-selectionBackground': { background: 'var(--ed-selection-inactive, #d9d9d9)' },
  '&light.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { background: 'var(--ed-selection, #d7d4f0)' },
  '.cm-selectionMatch': { backgroundColor: 'var(--ed-selection-match, #99ff7780)' },
  // a class more than the search's and Vim's rules
  '&light .cm-line .cm-searchMatch': { backgroundColor: 'var(--ed-search-match, #ffff0054)' },
  '&light .cm-line .cm-searchMatch-selected': { backgroundColor: 'var(--ed-search-match-selected, #ff6a0054)' },
  '&.cm-focused .cm-matchingBracket': { backgroundColor: 'var(--ed-bracket-match, #328c8252)', outline: '1px solid var(--ed-bracket-match-border, transparent)' },
  '&.cm-focused .cm-nonmatchingBracket': { backgroundColor: 'var(--ed-bracket-mismatch, #bb555544)' },
  '.cm-foldPlaceholder': { backgroundColor: 'var(--ed-fold-background, #eee)', borderColor: 'var(--ed-fold-border, #ddd)', color: 'var(--ed-fold-foreground, #888)' },
  '&light .cm-specialChar': { color: 'var(--ed-special-char, red)' },
  '&dark .cm-specialChar': { color: 'var(--ed-special-char, #f78)' },
  '&light .cm-tooltip-section:not(:first-child)': { borderTopColor: 'var(--ed-tooltip-border, #bbb)' },
  '&light .cm-snippetField': { backgroundColor: 'var(--ed-snippet-field, #00000022)' },
  '&dark .cm-snippetField': { backgroundColor: 'var(--ed-snippet-field, #ffffff22)' },
  '.cm-snippetFieldPosition': { borderLeftColor: 'var(--ed-snippet-field-border, #888)' },
  // the line under a completion list's section names (.bib fields, the kinds of label)
  '.cm-tooltip.cm-tooltip-autocomplete > ul > completion-section': { borderBottomColor: 'var(--ed-completion-border, silver)' },

  // problems: the tooltip's bars and buttons, the marks of a point
  '.cm-diagnostic-error': { borderLeftColor: 'var(--ed-lint-error, #d11)' },
  '.cm-diagnostic-warning': { borderLeftColor: 'var(--ed-lint-warning, orange)' },
  '.cm-diagnostic-info': { borderLeftColor: 'var(--ed-lint-info, #999)' },
  '.cm-diagnostic-hint': { borderLeftColor: 'var(--ed-lint-hint, #66d)' },
  '.cm-diagnosticAction': { backgroundColor: 'var(--ed-action, #444)', color: 'var(--ed-action-fg, white)' },
  '.cm-lintPoint:after': { borderBottomColor: 'var(--ed-lint-error, #d11)' },
  '.cm-lintPoint-warning:after': { borderBottomColor: 'var(--ed-lint-warning, orange)' },
  '.cm-lintPoint-info:after': { borderBottomColor: 'var(--ed-lint-info, #999)' },
  '.cm-lintPoint-hint:after': { borderBottomColor: 'var(--ed-lint-hint, #66d)' },
  '.cm-lintRange-active': { backgroundColor: 'var(--ed-lint-active, #ffdd9980)' },
  '&dark .cm-lintRange-active': { backgroundColor: 'var(--ed-lint-active, #86714a80)' },
  // CodeMirror draws the squiggles and the gutter's marks as pictures, colours and all, which a
  // property cannot change: with a theme in use (`--ed-themed`) they are drawn here instead
  '@container style(--ed-themed: 1)': {
    '.cm-lintRange-error': { backgroundImage: 'none', textDecoration: 'underline wavy var(--ed-lint-error)' },
    '.cm-lintRange-warning': { backgroundImage: 'none', textDecoration: 'underline wavy var(--ed-lint-warning)' },
    '.cm-lintRange-info': { backgroundImage: 'none', textDecoration: 'underline wavy var(--ed-lint-info)' },
    '.cm-lintRange-hint': { backgroundImage: 'none', textDecoration: 'underline wavy var(--ed-lint-hint)' },
    '.cm-lint-marker-error': { content: 'normal', backgroundColor: 'var(--ed-lint-error)', clipPath: 'circle(45%)' },
    '.cm-lint-marker-warning': { content: 'normal', backgroundColor: 'var(--ed-lint-warning)', clipPath: 'polygon(50% 5%, 98% 92%, 2% 92%)' },
    '.cm-lint-marker-info': { content: 'normal', backgroundColor: 'var(--ed-lint-info)', clipPath: 'inset(8% round 2px)' },
  },
});
