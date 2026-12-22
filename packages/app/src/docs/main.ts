/**
 * A documentation window's page (main/package-docs.ts; shared/docs-api.ts): a package field with
 * completion, a choice of the files found, and the manual in the preview's own viewer
 * (`@texforge/preview/pane`, read-only: no session behind it), a README as text, or why there is
 * no documentation with the package's CTAN page a click away.
 *
 * The viewer is given the whole PDF as `pdf-file` pages that share one bytes object, so its
 * workers hold one copy (the preview's `file` messages). A new manual gets a new viewer.
 */

import './docs.css';

import { createPreviewPane, type PreviewCommand, type PreviewPaneLike } from '@texforge/preview/pane';

import type { DocsAnswer, DocsCommand, DocsContent, DocsWindowApi } from '../shared/docs-api.ts';

declare global {
  interface Window {
    docs: DocsWindowApi;
  }
}

const api = window.docs;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...children);
  return el;
}

const field = h('input', { type: 'search', id: 'dz-name', list: 'dz-names', placeholder: 'Package name', 'aria-label': 'Package', spellcheck: 'false', autocomplete: 'off', 'data-testid': 'docs-name' });
const names = h('datalist', { id: 'dz-names' });
const files = h('select', { 'aria-label': 'Document', 'data-testid': 'docs-files', hidden: '' });
const where = h('span', { class: 'dz-where', 'data-testid': 'docs-where' });
const viewerBox = h('div', { class: 'dz-viewer', 'data-testid': 'docs-viewer', hidden: '' });
const text = h('pre', { class: 'dz-text', 'data-testid': 'docs-text', hidden: '' });
const heading = h('h2', { 'data-testid': 'docs-message-title' });
const detail = h('p', { 'data-testid': 'docs-message-detail' });
const ctan = h('button', { type: 'button', 'data-testid': 'docs-ctan' }, 'Open the Package’s Page on CTAN');
const message = h('div', { class: 'dz-message', 'data-testid': 'docs-message', hidden: '' }, heading, detail, ctan);
const root = document.getElementById('root')!;
root.append(h('header', { class: 'dz-bar' }, h('label', { for: 'dz-name' }, 'Package'), field, names, files, where), h('main', { class: 'dz-body' }, viewerBox, text, message));

let pane: PreviewPaneLike | null = null;
let shown: DocsAnswer | null = null;
/** Each show is numbered: an answer for an older one is dropped. */
let generation = 0;

function setTitle(name: string | null): void {
  document.title = name ? `${name} — Documentation` : 'Package Documentation';
}

function showOnly(which: 'viewer' | 'text' | 'message' | 'none'): void {
  viewerBox.hidden = which !== 'viewer';
  text.hidden = which !== 'text';
  message.hidden = which !== 'message';
}

function dropPane(): void {
  pane?.dispose();
  pane = null;
  delete root.dataset.drawn;
  viewerBox.replaceChildren();
}

async function show(raw: string): Promise<void> {
  const name = raw.trim();
  if (!name) return;
  const g = ++generation;
  field.value = name;
  setTitle(name);
  const answer = await api.lookup(name);
  if (g !== generation) return;
  shown = answer;
  if (answer.status === 'missing') {
    dropPane();
    files.hidden = true;
    where.textContent = '';
    heading.textContent = answer.message;
    detail.textContent = answer.detail;
    showOnly('message');
    root.dataset.state = 'missing';
    return;
  }
  files.replaceChildren(...answer.files.map((f) => h('option', { value: String(f.index), title: f.shown }, f.details ? `${f.name} — ${f.details}` : f.name)));
  files.hidden = answer.files.length < 2;
  files.value = '0';
  await load(answer, 0, g);
}

async function load(answer: Extract<DocsAnswer, { status: 'found' }>, index: number, g: number): Promise<void> {
  const content = await api.load(answer.name, index);
  if (g !== generation) return;
  dropPane();
  const info = answer.files[index];
  where.textContent = info ? info.shown : '';
  where.title = info?.shown ?? '';
  if (content.kind === 'error') {
    heading.textContent = content.message;
    detail.textContent = '';
    ctan.hidden = true;
    showOnly('message');
    root.dataset.state = 'error';
    return;
  }
  ctan.hidden = false;
  if (content.kind === 'text') {
    text.textContent = content.text;
    text.scrollTop = 0;
    showOnly('text');
    root.dataset.state = 'text';
    return;
  }
  showPdf(content);
  root.dataset.state = 'pdf';
}

function showPdf(content: Extract<DocsContent, { kind: 'pdf' }>): void {
  showOnly('viewer');
  const p = createPreviewPane({
    send: () => undefined,
    reveal: () => undefined,
    openExternal: (url) => void api.link(url),
    // for the tests and the pictures: a page is on screen
    pagesShown: (s) => {
      if (pane === p) root.dataset.drawn = s;
    },
  });
  pane = p;
  p.mount(viewerBox);
  const n = content.pages.length;
  // one bytes object for every page: the workers hold the PDF once
  const bytes = content.bytes;
  p.receive({ type: 'invalidated', epoch: 1, from: 0, total: n });
  content.pages.forEach((page, index) => p.receive({ type: 'page', index, epoch: 1, label: page.label, box: page.box, output: { kind: 'pdf-file', bytes, pageInFile: index }, versions: {} }));
  p.receive({ type: 'status', phase: 'settled', epoch: 1, current: n, total: n });
  p.command('zoom-fit-width');
  p.focus();
}

/** The menu's and the keys' commands, for the viewer. */
function command(c: DocsCommand | PreviewCommand): void {
  if (!pane) {
    if (c === 'find-editor' || c === 'find-preview' || c === 'find') field.focus();
    return;
  }
  const map: Record<string, PreviewCommand> = { 'find-editor': 'find', 'find-preview': 'find' };
  pane.command(map[c] ?? (c as PreviewCommand));
}

field.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    void show(field.value);
  }
});
// a name chosen from the completion list
field.addEventListener('input', (e) => {
  const ev = e as InputEvent;
  if (ev.inputType === 'insertReplacementText' || ev.inputType === undefined) {
    if ([...names.options].some((o) => o.value === field.value)) void show(field.value);
  }
});
files.addEventListener('change', () => {
  if (shown?.status !== 'found') return;
  const g = ++generation;
  void load(shown, Number(files.value), g);
});
ctan.addEventListener('click', () => {
  if (shown) void api.ctan(shown.name);
});
// ⌘0, ⌘8, ⌘9 (and the viewer's own ⌘=, ⌘−, ⌘F where it does not have the focus)
window.addEventListener('keydown', (e) => {
  if (e.defaultPrevented) return;
  const mod = navigator.platform.startsWith('Mac') ? e.metaKey : e.ctrlKey;
  if (!mod || e.altKey) return;
  const keys: Record<string, DocsCommand> = { '0': 'zoom-actual', '9': 'zoom-fit-width', '8': 'zoom-fit-page', '=': 'zoom-in', '+': 'zoom-in', '-': 'zoom-out', f: 'find-preview' };
  const c = keys[e.key.toLowerCase()];
  if (!c || (e.target === field && c !== 'find-preview')) return;
  e.preventDefault();
  command(c);
});

api.onShow((name) => void show(name));
api.onCommand((c) => command(c));
api.onFocusField(() => {
  field.focus();
  field.select();
});

void (async () => {
  const [state, list] = await Promise.all([api.state(), api.names()]);
  names.replaceChildren(...list.map((n) => h('option', { value: n })));
  if (state.name) await show(state.name);
  else {
    setTitle(null);
    showOnly('none');
    field.focus();
  }
  root.dataset.ready = 'true';
})();
