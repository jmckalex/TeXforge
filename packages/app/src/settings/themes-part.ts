/**
 * The Settings window's Themes part (settings-page.ts puts it after Window, where Appearance is):
 * VS Code colour themes. One field narrows the installed ones and searches the VS Code
 * Marketplace; TeXforge's own colours and each installed theme have Use, each theme Remove; and
 * Install from File…. themes-model.ts decides what is shown, and this draws it. The Marketplace's
 * words are shown as text (`h` makes text nodes), never as HTML; main alone touches the network.
 */

import { THEME_TEXT_MAX, type SettingsWindowApi } from '../shared/settings-window-api.ts';
import { h } from './form.ts';
import { ThemesModel, type FoundRow, type InstalledRow, type ThemesView } from './themes-model.ts';

export interface ThemesPart {
  element: HTMLElement;
  /** Put the keyboard in the search field. */
  focus(): void;
}

/** A button that stays focusable while it is off, so that the keyboard is not lost. */
function button(text: string, label: string, key: string, off: boolean, run: () => void): HTMLButtonElement {
  return h('button', { type: 'button', 'aria-label': label, 'data-key': key, 'aria-disabled': off ? 'true' : undefined, onclick: () => (off ? undefined : run()) }, text);
}

function row(name: string, detail: string, data: Record<string, string>, ...controls: Array<Node | null>): HTMLElement {
  return h('div', { class: 'row theme', ...data }, h('div', { class: 'text' }, h('span', { class: 'label' }, name), h('p', { class: 'help' }, detail)), h('div', { class: 'control' }, ...controls));
}

const inUse = (on: boolean): HTMLElement | null => (on ? h('span', { class: 'in-use' }, 'In use') : null);

/** Say `text` in `node`, written only when it changes: VoiceOver reads each writing of a status again. */
const say = (node: HTMLElement, text: string): void => {
  if (node.textContent !== text) node.textContent = text;
};

export function themesPart(api: SettingsWindowApi): ThemesPart {
  const model = new ThemesModel(api, () => draw());

  const search: HTMLInputElement = h('input', {
    type: 'search',
    class: 'theme-search',
    'data-testid': 'theme-search',
    'aria-label': 'Search your themes or the VS Code Marketplace',
    placeholder: 'Search your themes or the VS Code Marketplace…',
    maxlength: THEME_TEXT_MAX,
    autocomplete: 'off',
    spellcheck: 'false',
    oninput: () => model.type(search.value),
    onkeydown: (e: Event) => {
      const key = (e as KeyboardEvent).key;
      if (key === 'Enter') model.searchNow();
      else if (key === 'Escape' && search.value) {
        e.preventDefault();
        search.value = '';
        model.type('');
      }
    },
  });
  const unavailable = h('p', { class: 'banner', role: 'alert', hidden: true });
  const installed = h('div', { class: 'group', 'data-testid': 'themes-installed' });
  const noInstalled = h('p', { class: 'theme-status', hidden: true });
  const fromFile = h('button', { type: 'button', 'data-testid': 'theme-install-file', onclick: () => void model.installFile() }, 'Install from File…');
  const marketStatus = h('p', { class: 'theme-status', role: 'status', 'data-testid': 'theme-search-status' });
  const found = h('div', { class: 'group', 'data-testid': 'themes-found' });
  const market = h('div', { class: 'theme-market', hidden: true }, h('h3', {}, 'From the VS Code Marketplace'), marketStatus, found);
  // what came of the last thing done: kept in sight at the foot of the part
  const report = h('p', { class: 'theme-report', role: 'status', 'data-testid': 'theme-report' });
  const usable = h(
    'div',
    {},
    search,
    h('h3', {}, 'Installed'),
    installed,
    noInstalled,
    h('div', { class: 'theme-file' }, fromFile, h('span', { class: 'help' }, 'A VS Code extension (.vsix), or a theme’s .json or .jsonc file.')),
    market,
    report,
  );
  const element = h(
    'div',
    { class: 'themes', 'data-testid': 'settings-themes' },
    h(
      'p',
      { class: 'intro' },
      'VS Code colour themes for the windows and the source editor. The typeset pages keep Paper and Night. ',
      h(
        'a',
        {
          href: '#colour-themes',
          class: 'link',
          onclick: (e: Event) => {
            e.preventDefault();
            api.openHelp('colour-themes');
          },
        },
        'About colour themes',
      ),
    ),
    unavailable,
    usable,
  );

  const installedRow = (t: InstalledRow): HTMLElement =>
    row(
      t.name,
      t.detail,
      { 'data-theme-id': t.id },
      inUse(t.inUse),
      button('Use', `Use ${t.name}`, `use:${t.id}`, t.inUse, () => void model.use(t.id)),
      button('Remove', `Remove ${t.name}`, `remove:${t.id}`, false, () => void model.remove(t.id)),
    );

  const foundRow = (f: FoundRow, busy: ThemesView['busy']): HTMLElement => {
    const text = { install: 'Install', installing: 'Installing…', installed: 'Installed', 'in-use': 'In use' }[f.action];
    // an installed one is used, and there is nothing to do for the one in use; one install runs at a time
    const off = f.action === 'installing' || f.action === 'in-use' || (f.action === 'install' && busy !== null);
    const label = f.action === 'installed' ? `Installed: use ${f.name}` : f.action === 'in-use' ? `In use: ${f.name}` : `${text} ${f.name}`;
    return row(f.name, f.detail, { 'data-extension': f.extensionId }, button(text, label, `install:${f.extensionId}`, off, () => void model.install(f.extensionId)));
  };

  function draw(): void {
    const v = model.view();
    // the rows are made again: the keyboard goes to the button that stands for the one it was on
    const active = document.activeElement;
    const key = active instanceof HTMLElement && element.contains(active) ? active.dataset['key'] : undefined;
    say(unavailable, v.unavailable ?? '');
    unavailable.hidden = v.unavailable === null;
    usable.hidden = v.unavailable !== null;
    installed.replaceChildren(
      row(
        'TeXforge’s own colours',
        'Light, dark or the system’s, as Appearance says.',
        { 'data-theme-id': '' },
        inUse(v.ownInUse),
        button('Use', 'Use TeXforge’s own colours', 'use:', v.ownInUse, () => void model.use('')),
      ),
      ...v.installed.map(installedRow),
    );
    noInstalled.textContent = v.noInstalled ?? '';
    noInstalled.hidden = v.noInstalled === null;
    fromFile.textContent = v.busy === 'file' ? 'Installing…' : 'Install from File…';
    fromFile.setAttribute('aria-disabled', String(v.busy !== null));
    market.hidden = v.market === null;
    say(marketStatus, v.market?.message ?? '');
    marketStatus.classList.toggle('error', v.market?.error === true);
    found.replaceChildren(...(v.market?.found ?? []).map((f) => foundRow(f, v.busy)));
    found.hidden = !v.market?.found.length;
    say(report, v.report?.text ?? '');
    report.classList.toggle('error', v.report?.error === true);
    // without scrolling: what the user has scrolled to stays in view
    if (key !== undefined) (element.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) ?? search).focus({ preventScroll: true });
  }

  api.onThemes((state) => model.setState(state));
  api.onThemeFileChosen(() => model.fileChosen());
  void api.themes().then((state) => model.setState(state));
  draw();

  return { element, focus: () => search.focus() };
}
