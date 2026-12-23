/**
 * Go to Line (Edit → Go to Line…, ⌘L; CodeMirror's ⌥⌘G runs it too, setup.ts): a small window
 * floating over the top of the editor, centred, with one large field and a line under it that
 * says where Return will go. `120` is line 120, `120:8` its eighth column, `+10` and `-10` count
 * from the cursor's line, `50%` is halfway down; past the end is the last line. Return goes,
 * Escape or a click elsewhere leaves the cursor where it was.
 *
 * It is an element of the editor (inside its shadow root, styled by the theme below from the
 * app's colours), not of the window: it goes when the view's state is replaced (another tab).
 * The keyboard goes back to the text in the same event that closes it, so that a key pressed at
 * once reaches the editor.
 */

import { EditorSelection } from '@codemirror/state';
import { EditorView, ViewPlugin, type PluginValue } from '@codemirror/view';

/** Where the field's text asks to go: a 1-based line within the document and a 1-based column, or null. */
export function parseGoTo(input: string, lines: number, current: number): { line: number; column: number | null } | null {
  const m = /^(?:([+\-−])?(\d+)(%)?)?(?::(\d+))?$/.exec(input.replace(/\s+/g, ''));
  if (!m || (m[2] === undefined && m[4] === undefined)) return null;
  const [, sign, ln, percent, col] = m;
  if (sign && percent) return null;
  let line = current;
  if (ln !== undefined) {
    const n = Number(ln);
    if (percent) line = Math.round((lines * Math.min(n, 100)) / 100);
    else if (sign) line = current + (sign === '+' ? n : -n);
    else line = n;
  }
  return { line: Math.max(1, Math.min(lines, line)), column: col === undefined ? null : Math.max(1, Number(col)) };
}

const open = new WeakMap<EditorView, { close: (focusText: boolean) => void; field: HTMLInputElement }>();

export function goToLine(view: EditorView): boolean {
  const already = open.get(view);
  if (already) {
    already.field.focus();
    already.field.select();
    return true;
  }
  const doc = view.dom.ownerDocument;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] => {
    const e = doc.createElement(tag);
    e.className = cls;
    if (text) e.textContent = text;
    return e;
  };
  const lines = view.state.doc.lines;
  const current = view.state.doc.lineAt(view.state.selection.main.head).number;

  const box = el('div', 'cm-tf-goto');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', 'Go to line');
  box.dataset['testid'] = 'go-to-line';
  const row = el('div', 'cm-tf-goto-row');
  const field = el('input', 'cm-tf-goto-input');
  field.type = 'text';
  field.placeholder = 'Go to line';
  field.spellcheck = false;
  field.autocomplete = 'off';
  field.inputMode = 'numeric';
  field.dataset['testid'] = 'go-to-line-input';
  const hint = el('div', 'cm-tf-goto-hint');
  hint.id = `cm-tf-goto-hint-${Math.random().toString(36).slice(2)}`;
  hint.setAttribute('aria-live', 'polite');
  hint.dataset['testid'] = 'go-to-line-hint';
  field.setAttribute('aria-describedby', hint.id);
  row.append(icon(doc), field);
  box.append(row, hint);

  const intro = `On line ${current} of ${lines}. Type a line (“120”) or a line and column (“120:8”); +10 and −10 count from here, 50% is halfway.`;
  const say = (): void => {
    const text = field.value.trim();
    const to = text ? parseGoTo(text, lines, current) : null;
    hint.classList.toggle('cm-tf-goto-bad', text !== '' && !to);
    if (!text) hint.textContent = intro;
    else if (!to) hint.textContent = 'Not a line: try 120, 120:8, +10, −10 or 50%.';
    else hint.textContent = `Return goes to line ${to.line}${to.column ? `, column ${to.column}` : ''}${to.line === lines && lines > 1 ? ' (the last)' : ''}.`;
  };
  say();

  let closed = false;
  const close = (focusText: boolean): void => {
    if (closed) return;
    closed = true;
    open.delete(view);
    if (focusText) view.focus();
    box.remove();
  };
  const go = (): void => {
    const text = field.value.trim();
    if (!text) return close(true);
    const to = parseGoTo(text, lines, current);
    if (!to) {
      field.select();
      return;
    }
    // the document may have changed while the field was open: read it again
    const d = view.state.doc;
    const line = d.line(Math.min(to.line, d.lines));
    const pos = line.from + Math.min(Math.max(0, (to.column ?? 1) - 1), line.length);
    view.dispatch({ selection: EditorSelection.cursor(pos), effects: EditorView.scrollIntoView(pos, { y: 'center' }), userEvent: 'select' });
    close(true);
  };

  field.addEventListener('input', say);
  field.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      go();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'Tab') {
      e.preventDefault();
    }
  });
  // a click elsewhere (the text, another pane) closes it and leaves the focus where it went
  field.addEventListener('blur', () => close(false));
  // a click inside it is its own (not a click in the text under it)
  box.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    if (e.target !== field) e.preventDefault();
  });

  open.set(view, { close, field });
  view.dom.appendChild(box);
  field.focus();
  return true;
}

/** Lines of text with an arrow at one of them. */
function icon(doc: Document): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'cm-tf-goto-icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ['M10 5.5h10', 'M10 12h10', 'M10 18.5h10', 'M3.5 8.5 7 12l-3.5 3.5']) {
    const p = doc.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

/** The dialog's look, and its end when the view's state is replaced (another tab). */
export function goToLineSupport(): readonly [ReturnType<typeof EditorView.baseTheme>, ViewPlugin<PluginValue>] {
  return [
    EditorView.baseTheme({
      '.cm-tf-goto': {
        position: 'absolute',
        zIndex: '300',
        top: 'max(24px, 10%)',
        left: '50%',
        transform: 'translateX(-50%)',
        width: 'min(34em, calc(100% - 48px))',
        backgroundColor: 'var(--bg-pane, #fff)',
        color: 'var(--fg, #1c1c1e)',
        border: '1px solid var(--line, #d4d4d1)',
        borderRadius: '10px',
        boxShadow: '0 16px 48px var(--shadow, rgb(0 0 0 / 28%))',
        fontFamily: 'var(--ui, system-ui, sans-serif)',
        overflow: 'hidden',
      },
      '.cm-tf-goto-row': { display: 'flex', alignItems: 'center', gap: '12px', padding: '12px 16px' },
      '.cm-tf-goto-icon': { flex: '0 0 auto', width: '28px', height: '28px', fill: 'none', stroke: 'var(--accent, #2f6fde)', strokeWidth: '1.8', strokeLinecap: 'round', strokeLinejoin: 'round' },
      '.cm-tf-goto-input': {
        flex: '1 1 auto',
        minWidth: '0',
        border: 'none',
        outline: 'none',
        padding: '2px 0',
        background: 'transparent',
        color: 'var(--fg, #1c1c1e)',
        caretColor: 'var(--accent, #2f6fde)',
        font: '26px var(--ui, system-ui, sans-serif)',
      },
      '.cm-tf-goto-input::placeholder': { color: 'var(--muted, #6b6b70)', opacity: '0.8' },
      '.cm-tf-goto-hint': { padding: '8px 16px 10px', borderTop: '1px solid var(--line, #d4d4d1)', backgroundColor: 'var(--bg, #f5f5f4)', color: 'var(--muted, #6b6b70)', fontSize: '12.5px', lineHeight: '1.45' },
      '.cm-tf-goto-hint.cm-tf-goto-bad': { color: 'var(--error, #c62828)' },
    }),
    ViewPlugin.define((view) => ({ destroy: () => open.get(view)?.close(false) })),
  ];
}
