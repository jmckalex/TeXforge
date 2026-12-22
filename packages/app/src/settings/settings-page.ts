/**
 * The Settings window's page (TeXforge → Settings…; main/settings-window.ts): the user's settings
 * as a form (form.ts), which main makes from the settings themselves, one section at a time, chosen
 * in the side bar. A change applies at once; Open settings.json opens the file itself.
 */

import './settings.css';

import type { SettingsWindowApi } from '../shared/settings-window-api.ts';
import { closeOnCommandW, h, SettingsForm } from './form.ts';

declare global {
  interface Window {
    settingsWindow: SettingsWindowApi;
  }
}

const api = window.settingsWindow;
const root = document.getElementById('root')!;
const main = h('main', { 'data-testid': 'settings-form' });
const sidebar = h('nav', { class: 'sidebar', 'data-testid': 'settings-sections' });
const form = new SettingsForm(main, { set: (id, v) => api.set(id, v), openHelp: (a) => api.openHelp(a), action: (id) => api.action(id) }, { sidebar, onSection: (id) => api.section(id) });

root.classList.add('with-sidebar');
root.append(
  sidebar,
  h(
    'div',
    { class: 'pane' },
    h(
      'header',
      {},
      h('h1', {}, 'Settings'),
      h('p', { class: 'intro' }, 'Your own preferences, for every project. A change applies at once, in every window.'),
    ),
    main,
    h(
      'footer',
      {},
      h('button', { type: 'button', 'data-testid': 'settings-open-file', onclick: () => api.openFile() }, 'Open settings.json'),
      h('span', { class: 'spacer' }),
      h('button', { type: 'button', 'data-testid': 'settings-help', onclick: () => api.openHelp('settings') }, 'Help'),
    ),
  ),
);

closeOnCommandW(() => api.close());
api.onModel((m) => form.render(m));
void api.state().then((s) => {
  document.documentElement.dataset.platform = s.mac ? 'mac' : 'other';
  form.render(s.model, { section: s.section });
  root.dataset.ready = '';
  form.entry()?.focus();
});
