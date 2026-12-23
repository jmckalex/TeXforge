/**
 * Long lines on screen (docs/09 §7, "Wrapping"). Wrapping is one choice, hard or soft (the
 * `wrapSettings` mode: `fill` and `sentence` are hard, `soft` is soft), and in every mode a line
 * longer than the pane is drawn on as many rows as it needs, so that nothing scrolls sideways:
 *
 * - hard wrap (wrap.ts) puts real line breaks into the file; a line it cannot break (a long URL,
 *   verbatim, a table row, a file it leaves alone) is drawn wrapped at the pane's edge;
 * - soft wrap puts none in, and the rows of a long line break at the fill column, or at the pane's
 *   edge when the pane is narrower ("bounded", as VS Code's `wordWrap: "bounded"`); with Wrap to
 *   Window Width (`wrapToWindow`) at the pane's edge only, as VS Code's `wordWrap: "on"`.
 *
 * `screenWrap()` is CodeMirror's `EditorView.lineWrapping`, the hanging indent below, and the
 * bound: in soft mode the editor gets the class `cm-tf-bounded` and the column as `--tf-column`,
 * and each line a right padding that leaves its text `--tf-column` wide (a percentage of the
 * content's width, so that the line's box, and the active line's colour with it, still spans the
 * pane).
 *
 * The hanging indent: the rows after a wrapped line's first start under its text, not at the
 * margin, as VS Code's "same" wrapping indent does, so that an indented `\item` or an
 * environment's body stays indented all the way down. An `\item` line's later rows go one
 * indentation step further (the wrap settings' `indent`), where hard wrap puts an item's
 * continuation lines, as AUCTeX does. Each visible line with a hanging indent gets a line decoration: a
 * left padding as wide as the hang and a text indent as negative, which leaves its first row where
 * it was and moves the others right. The width is in `ch` (a tab to the next multiple of the tab
 * size), so a change of font or size needs nothing recomputed. CodeMirror's selection drawing
 * reads the padding and the text indent of a line together (`rectanglesForRange`), and their sum
 * stays CodeMirror's own 6px. With the bound, every row stays within the column: the line's text
 * box is `--tf-column` less the hang wide, and its first row starts the hang further left.
 *
 * Tabs: Chromium puts a line's tab stops at multiples of the tab size from the edge of its
 * padding, not from where the first row starts. So on a line that holds a tab (other than one
 * ending it, which only the end of the line follows) the padding is kept to whole tab stops,
 * rounded down; otherwise `\t␣␣x` would show its `x` two columns early. Such a line's later rows
 * then start a little left of its text.
 */

import { RangeSetBuilder, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { wrapSettings, wrapToWindow } from './wrap.ts';

/**
 * The width of a line's leading spaces and tabs, in columns (a tab to the next multiple of
 * `tabSize`); null when the line has none, or nothing else (a blank line needs no hanging indent).
 */
export function indentColumns(text: string, tabSize: number): number | null {
  let col = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 32) col++;
    else if (c === 9) col += tabSize - (col % tabSize);
    else return col > 0 ? col : null;
  }
  return null;
}

/** `\item` (or `\item[…]`) as the line's first token, after its indentation. */
const ITEM_START = /^[ \t]*\\item(?![A-Za-z@])/;

/**
 * The hanging indent of a line, in columns: its indentation, and for an `\item` line `itemStep`
 * more, so that its later rows start where its continuation lines would; kept to whole tab stops
 * on a line that holds a tab before its last character (see above); null for none.
 */
export function hangColumns(text: string, tabSize: number, itemStep = 0): number | null {
  const item = itemStep > 0 && ITEM_START.test(text);
  let cols = indentColumns(text, tabSize);
  if (item) cols = (cols ?? 0) + itemStep;
  if (cols === null) return null;
  const tab = text.indexOf('\t');
  if (tab < 0 || tab === text.length - 1) return cols;
  const whole = cols - (cols % tabSize);
  return whole > 0 ? whole : null;
}

/** The columns of one indentation step of the wrap settings in force (a tab, or `indent` spaces; 2 where `indent` is 0). */
export function itemStepOf(state: EditorState): number {
  const s = state.facet(wrapSettings);
  if (s.indentStyle === 'tab') return state.tabSize;
  return s.indent > 0 ? s.indent : 2;
}

const hangs = new Map<number, Decoration>();

/** The line decoration for an indentation of `cols` columns (one per width, so that equal ones compare equal). */
function hang(cols: number): Decoration {
  let d = hangs.get(cols);
  if (!d) hangs.set(cols, (d = Decoration.line({ class: 'cm-tf-hang', attributes: { style: `--tf-hang: ${cols}ch` } })));
  return d;
}

/** The hanging indents of the visible lines (a line hidden in a fold, or begun inside one, gets none). */
export function hangingIndents(state: EditorState, ranges: readonly { from: number; to: number }[]): DecorationSet {
  const b = new RangeSetBuilder<Decoration>();
  const doc = state.doc;
  const tab = state.tabSize;
  const step = itemStepOf(state);
  for (const { from, to } of ranges) {
    for (let pos = from; pos <= to;) {
      const line = doc.lineAt(pos);
      if (line.from >= from) {
        const cols = hangColumns(line.text, tab, step);
        if (cols !== null) b.add(line.from, line.from, hang(cols));
      }
      pos = line.to + 1;
    }
  }
  return b.finish();
}

const hangingIndent = ViewPlugin.fromClass(class {
  decorations: DecorationSet;

  constructor(view: EditorView) {
    this.decorations = hangingIndents(view.state, view.visibleRanges);
  }

  update(u: ViewUpdate): void {
    if (u.docChanged || u.viewportChanged || u.startState.tabSize !== u.state.tabSize || itemStepOf(u.startState) !== itemStepOf(u.state)) {
      this.decorations = hangingIndents(u.state, u.view.visibleRanges);
    }
  }
}, { decorations: (v) => v.decorations });

const hangTheme = EditorView.baseTheme({
  // 6px: CodeMirror's own left padding of a line (its base theme), kept for the first row
  '.cm-line.cm-tf-hang': { paddingLeft: 'calc(6px + var(--tf-hang))', textIndent: 'calc(-1 * var(--tf-hang))' },
  // text-indent is inherited: an inline-block inside the line (a widget) must not take it
  '.cm-line.cm-tf-hang *': { textIndent: '0' },
});

/**
 * Soft mode's bound: the editor's class and the column, from the wrap settings in force (the
 * session's choice, the project's, the user's), so that a change of mode or column needs nothing
 * else reconfigured.
 */
const bound = EditorView.editorAttributes.compute([wrapSettings, wrapToWindow], (state): Record<string, string> => {
  const s = state.facet(wrapSettings);
  return s.mode === 'soft' && !state.facet(wrapToWindow) ? { class: 'cm-tf-bounded', style: `--tf-column: ${s.column}ch` } : {};
});

const boundTheme = EditorView.baseTheme({
  // 6px: the line's own left padding; 1px of slack, so that a row exactly the column wide fits.
  // A proportional font's column is not `ch`: column-width.ts measures it
  '&.cm-tf-bounded .cm-line': { paddingRight: 'max(2px, calc(100% - 7px - var(--tf-column-width, var(--tf-column))))' },
});

/** Long lines drawn on several rows, with the hanging indent, in every mode; bounded by the fill column in soft mode. */
export function screenWrap(): Extension {
  return [EditorView.lineWrapping, hangingIndent, hangTheme, bound, boundTheme];
}
