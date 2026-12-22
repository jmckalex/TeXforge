/**
 * The Project Settings window's page (Project → Project Settings…; main/project-settings-window.ts):
 * the project's `.texforge.toml` as a form (form.ts), made by main from the keys TeXforge reads, and
 * what the project may run and read: shown, with Allow Programs… (main's own question) or Stop
 * Allowing Programs beside the permission to run programs. One section at a time, chosen in the
 * side bar; opened at a setting (Project → Wrap → Fill Column…), its section is shown.
 */

import './settings.css';

import type { ProjectSettingsApi, ProjectSettingsState } from '../shared/settings-window-api.ts';
import { closeOnCommandW, h, SettingsForm } from './form.ts';

declare global {
  interface Window {
    projectSettings: ProjectSettingsApi;
  }
}

const api = window.projectSettings;
const root = document.getElementById('root')!;
const main = h('main', { 'data-testid': 'project-settings-form' });
const sidebar = h('nav', { class: 'sidebar', 'data-testid': 'project-settings-sections' });
const form = new SettingsForm(main, { set: (id, v) => api.set(id, v), openHelp: (a) => api.openHelp(a), action: (id) => api.action(id) }, { sidebar, onSection: (id) => api.section(id) });
const title = h('h1', {}, 'Project Settings');
const banner = h('p', { class: 'banner', role: 'alert', 'data-testid': 'project-settings-problem', hidden: true });
const openFile = h('button', { type: 'button', 'data-testid': 'project-settings-open-file', onclick: () => api.openFile() }, 'Open .texforge.toml');

root.classList.add('with-sidebar');
root.append(
  sidebar,
  h(
    'div',
    { class: 'pane' },
    h(
      'header',
      {},
      title,
      h('p', { class: 'intro' }, 'Kept in the project’s .texforge.toml, for everyone who works on it. A change applies at once.'),
      banner,
    ),
    main,
    h('footer', {}, openFile, h('span', { class: 'spacer' }), h('button', { type: 'button', 'data-testid': 'project-settings-help', onclick: () => api.openHelp('the-project-file') }, 'Help')),
  ),
);

function show(s: ProjectSettingsState): void {
  title.textContent = s.name ? `Project Settings: ${s.name}` : 'Project Settings';
  document.title = s.name ? `${s.name} — Project Settings` : 'Project Settings';
  banner.textContent = s.fileProblem ?? '';
  banner.hidden = !s.fileProblem;
  openFile.disabled = !s.fileExists;
  openFile.title = s.fileExists ? '' : 'The file is made when a setting is first changed here.';
  form.render(s.model, { disabled: s.fileProblem !== undefined, section: s.section });
  if (s.focus && root.dataset.ready !== undefined) form.reveal(s.focus)?.focus();
}

closeOnCommandW(() => api.close());
api.onState(show);
void api.state().then((s) => {
  document.documentElement.dataset.platform = s.mac ? 'mac' : 'other';
  show(s);
  root.dataset.ready = '';
  ((s.focus ? form.reveal(s.focus) : null) ?? form.entry())?.focus();
});
