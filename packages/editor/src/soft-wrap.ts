/**
 * Soft wrap (docs/09 §7, "Soft wrap"): a line longer than the pane is shown on as many rows as it
 * needs, broken at the pane's edge, and the text is not changed. Hard wrap (wrap.ts) is the other
 * thing: it puts real line breaks into the file. The two are independent and may both be on.
 *
 * The user setting `editor.softWrap` (default on) switches it through `softWrapCompartment`
 * (setup.ts, which the pane reconfigures in every open file): `softWrap(true)` is CodeMirror's
 * `EditorView.lineWrapping` with the hanging indent below, `softWrap(false)` nothing.
 *
 * The hanging indent: the rows after a wrapped line's first start under its text, not at the
 * margin, as VS Code's "same" wrapping indent does, so that an indented `\item` or an
 * environment's body stays indented all the way down. Each visible line that starts with spaces
 * or tabs gets a line decoration: a left padding as wide as that indentation and a text indent as
 * negative, which leaves its first row where it was and moves the others right. The width is in
 * `ch` (a tab to the next multiple of the tab size), so a change of font or size needs nothing
 * recomputed. CodeMirror's selection drawing reads the padding and the text indent of a line
 * together (`rectanglesForRange`), and their sum stays CodeMirror's own 6px.
 *
 * Tabs: Chromium puts a line's tab stops at multiples of the tab size from the edge of its
 * padding, not from where the first row starts. So on a line that holds a tab (other than one
 * ending it, which only the end of the line follows) the padding is kept to whole tab stops,
 * rounded down; otherwise `\t␣␣x` would show its `x` two columns early. Such a line's later rows
 * then start a little left of its text.
 */

import { RangeSetBuilder, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';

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

/**
 * The hanging indent of a line, in columns: its indentation, kept to whole tab stops on a line
 * that holds a tab before its last character (see above); null for none.
 */
export function hangColumns(text: string, tabSize: number): number | null {
  const cols = indentColumns(text, tabSize);
  if (cols === null) return null;
  const tab = text.indexOf('\t');
  if (tab < 0 || tab === text.length - 1) return cols;
  const whole = cols - (cols % tabSize);
  return whole > 0 ? whole : null;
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
  for (const { from, to } of ranges) {
    for (let pos = from; pos <= to;) {
      const line = doc.lineAt(pos);
      if (line.from >= from) {
        const cols = hangColumns(line.text, tab);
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
    if (u.docChanged || u.viewportChanged || u.startState.tabSize !== u.state.tabSize) this.decorations = hangingIndents(u.state, u.view.visibleRanges);
  }
}, { decorations: (v) => v.decorations });

const hangTheme = EditorView.baseTheme({
  // 6px: CodeMirror's own left padding of a line (its base theme), kept for the first row
  '.cm-line.cm-tf-hang': { paddingLeft: 'calc(6px + var(--tf-hang))', textIndent: 'calc(-1 * var(--tf-hang))' },
  // text-indent is inherited: an inline-block inside the line (a widget) must not take it
  '.cm-line.cm-tf-hang *': { textIndent: '0' },
});

/** The soft-wrap compartment's content: long lines wrapped at the pane's edge, with the hanging indent; or nothing. */
export function softWrap(on: boolean): Extension {
  return on ? [EditorView.lineWrapping, hangingIndent, hangTheme] : [];
}
