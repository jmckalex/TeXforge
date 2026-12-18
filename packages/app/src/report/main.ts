/**
 * The report window's page (Help → Report a Problem…; main/report.ts): a title, the user's own
 * account of what happened, and the details TeXforge gathered, all editable; a box that puts the
 * project folder's and files' names in; Copy, Open in GitHub and Cancel. The details are made here
 * from main's facts (shared/report.ts), again whenever the box changes. Nothing is sent: Open in
 * GitHub asks main to open a new issue's page in the browser, filled in, for the user to submit.
 */

import './report.css';

import type { ReportApi, ReportState } from '../shared/report-api.ts';
import { reportDetails, reportText } from '../shared/report.ts';

declare global {
  interface Window {
    report: ReportApi;
  }
}

type Attrs = Record<string, string | number | boolean | undefined | ((ev: Event) => void)>;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Array<Node | string | null | false>): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, '').toLowerCase(), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== null && c !== false) el.append(c);
  return el;
}

const api = window.report;
let state: ReportState | null = null;

const title = h('input', { type: 'text', id: 'report-title', 'data-testid': 'report-title', autocomplete: 'off' });
const words = h('textarea', {
  id: 'report-words',
  'data-testid': 'report-words',
  rows: 6,
  placeholder: 'What you did, what you expected, and what happened instead. A small made-up document that shows the problem helps most.',
});
const details = h('textarea', { id: 'report-details', class: 'details', 'data-testid': 'report-details', rows: 10, spellcheck: 'false', autocomplete: 'off' });
const names = h('input', { type: 'checkbox', id: 'report-names', 'data-testid': 'report-names' });
const status = h('p', { class: 'status', role: 'status', 'aria-live': 'polite', 'data-testid': 'report-status' });
const say = (text: string, tone: 'ok' | 'warning' = 'ok'): void => {
  status.textContent = text;
  status.dataset.tone = tone;
};

function fillDetails(): void {
  if (state) details.value = reportDetails(state.facts, { names: names.checked });
}

async function copy(): Promise<void> {
  const ok = await api.copy(reportText(title.value, words.value, details.value));
  say(ok ? 'Copied. Paste it into a new issue on GitHub, or wherever you were asked to send it.' : 'Could not copy: the text is too long.', ok ? 'ok' : 'warning');
}

async function openIssue(): Promise<void> {
  const r = await api.openIssue(title.value, words.value, details.value);
  if (!r.ok) say('Too long for a link. Use Copy, then paste the report into a new issue on GitHub.', 'warning');
  else if (r.shortened) say('Opened in your browser, with the details shortened to fit in a link (your own words are whole). Copy gives the whole report. Nothing is sent until you submit the issue there.', 'warning');
  else say('Opened in your browser. Nothing is sent until you submit the issue there.');
}

const root = document.getElementById('root')!;
root.append(
  h(
    'header',
    {},
    h('h1', {}, 'Report a Problem'),
    h(
      'p',
      { class: 'intro' },
      'TeXforge sends nothing. This is what a report would say: change anything you like, then copy it, or open a new issue on GitHub with it filled in and submit it there yourself.',
    ),
  ),
  h(
    'main',
    {},
    h('label', { for: 'report-title' }, 'Title'),
    title,
    h('label', { for: 'report-words' }, 'What happened'),
    words,
    h('label', { for: 'report-details' }, 'Details from TeXforge'),
    details,
    h(
      'p',
      { class: 'note' },
      'The version, the system, the TeX installation, the engine and the messages of the errors shown now. Not your document’s text, and not the log, which quotes it.',
    ),
    h('div', { class: 'check' }, names, h('label', { for: 'report-names' }, 'Include the project’s folder and file names')),
  ),
  h(
    'footer',
    {},
    status,
    h(
      'div',
      { class: 'buttons' },
      h('button', { type: 'button', 'data-testid': 'report-cancel', onclick: () => api.close() }, 'Cancel'),
      h('button', { type: 'button', 'data-testid': 'report-copy', onclick: () => void copy() }, 'Copy'),
      h('button', { type: 'button', class: 'primary', 'data-testid': 'report-github', onclick: () => void openIssue() }, 'Open in GitHub'),
    ),
  ),
);

names.addEventListener('change', () => {
  fillDetails();
  say(names.checked ? 'The details now name the project’s folder and files.' : 'The details leave out the project’s folder and file names.');
});

document.addEventListener('keydown', (e) => {
  const mac = state?.mac ?? true;
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  // ⌘W closes this window, not a tab of the project window behind it
  if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyW') {
    e.preventDefault();
    api.close();
  }
});

void api.state().then((s) => {
  state = s;
  title.placeholder = `Problem report (TeXforge ${s.facts.version})`;
  names.disabled = s.facts.project === null;
  fillDetails();
  root.dataset.ready = '';
  words.focus();
});
