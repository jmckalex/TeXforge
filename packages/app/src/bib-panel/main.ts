/**
 * The bibliography panel's page (docs/11 §5b; main/bib-panel.ts): <bib-search> over the entries
 * of the bibliographies the project window's document names, the files they came from, and a
 * hint line. Insert cites the ticked entries (or the highlighted one) at the project window's
 * cursor; main checks the keys and gives the keyboard back to the editor.
 */

import './bib-panel.css';

import { CITE_CHOICES, type BibPanelApi, type BibPanelData, type BibPanelState } from '../shared/bib-panel-api.ts';
import { BibSearch } from './bib-search.ts';
import { itemsOf } from './entries.ts';

declare global {
  interface Window {
    bibPanel: BibPanelApi;
  }
}

if (!customElements.get('bib-search')) customElements.define('bib-search', BibSearch);

const api = window.bibPanel;
let state: BibPanelState = { dark: false, canInsert: true, mac: true, command: 'cite', packages: [] };
let generation = 0;
let lastSignature = '';
let lastDisplays: string[] = [];
let hintTimer: ReturnType<typeof setTimeout> | null = null;

const root = document.getElementById('root')!;
const search = document.createElement('bib-search') as BibSearch;
search.dataset['testid'] = 'bib-search';
const sources = document.createElement('footer');
sources.className = 'sources';
sources.dataset['testid'] = 'bib-sources';
const hint = document.createElement('footer');
hint.className = 'hint';
hint.setAttribute('role', 'status');
hint.setAttribute('aria-live', 'polite');
hint.dataset['testid'] = 'bib-hint';
root.append(search, sources, hint);

function showHint(text: string, ms = 2500): void {
  hint.textContent = text;
  hint.classList.add('shown');
  if (hintTimer) clearTimeout(hintTimer);
  hintTimer = setTimeout(() => hint.classList.remove('shown'), ms);
}

const baseName = (p: string): string => p.split(/[\\/]/).pop() ?? p;

function renderSources(data: BibPanelData): void {
  sources.replaceChildren(
    ...data.files.map((f) => {
      const row = document.createElement('div');
      row.className = `source ${f.status}`;
      row.title = f.path ?? f.name;
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = f.path ? baseName(f.path) : f.name;
      const what = document.createElement('span');
      what.className = 'what';
      what.textContent = f.status === 'ok' ? `${(f.count ?? 0).toLocaleString()} ${f.count === 1 ? 'entry' : 'entries'}` : (f.message ?? f.status);
      row.append(name, what);
      return row;
    }),
  );
  sources.hidden = data.files.length === 0;
}

function messageFor(data: BibPanelData): string {
  if (!state.canInsert) return 'Open a project to cite from its bibliographies.';
  if (!data.known) return 'Reading the bibliographies the document names…';
  if (data.files.length === 0) {
    return 'The document names no bibliography and the project has no .bib file. Name one with \\bibliography{…} (BibTeX) or \\addbibresource{…} (biblatex).';
  }
  if (data.bibs.length === 0) return 'No bibliography could be read: the files are listed below.';
  return 'The bibliographies have no entries.';
}

async function load(): Promise<void> {
  const gen = ++generation;
  let data: BibPanelData;
  try {
    data = await api.data();
  } catch (err) {
    if (gen === generation) search.setMessage(`The bibliographies could not be read: ${(err as Error).message}`);
    return;
  }
  if (gen !== generation) return;
  // the same files as last time: nothing to draw again (the list keeps its place)
  const sig = `${state.canInsert} ${data.known} ${data.files.map((f) => `${f.path ?? f.name}|${f.status}|${f.count ?? ''}`).join('\n')}`;
  const displays = data.bibs.map((b) => b.display);
  if (sig === lastSignature && displays.length === lastDisplays.length && displays.every((d, i) => d === lastDisplays[i])) return;
  lastSignature = sig;
  lastDisplays = displays;
  renderSources(data);
  search.setMessage(messageFor(data));
  search.setEntries(itemsOf(data.bibs));
}

search.addEventListener('bib-action', (e) => {
  const { keys, command } = (e as CustomEvent<{ keys: string[]; command: string }>).detail;
  if (!state.canInsert) {
    showHint('Open a project to cite into it.');
    return;
  }
  api.insert(keys, command);
  search.selectNone();
  const what = keys.length === 1 ? keys[0]! : `${keys.length} entries`;
  showHint(command ? `Cited ${what} with \\${command}` : `Inserted ${keys.length === 1 ? 'the key' : 'the keys'} of ${what}`);
});
search.addEventListener('command-change', (e) => api.setCommand((e as CustomEvent<{ command: string }>).detail.command));
search.addEventListener('search-focus', (e) => api.searchFocus((e as CustomEvent<{ on: boolean }>).detail.on));
search.addEventListener('search-escape', () => api.searchFocus(false));

function apply(s: BibPanelState): void {
  const was = state.canInsert;
  state = s;
  document.documentElement.dataset['theme'] = s.dark ? 'dark' : 'light';
  search.setCommands(CITE_CHOICES, s.command, s.packages);
  search.setCanInsert(s.canInsert);
  if (was !== s.canInsert) void load();
}

api.onState(apply);
api.onChanged(() => void load());
api.onFocusSearch(() => search.focusSearch());
// taking the keyboard: ask again (main asks the project window for the names the document gives now)
window.addEventListener('focus', () => void load());
void api.state().then(apply);
void load();
