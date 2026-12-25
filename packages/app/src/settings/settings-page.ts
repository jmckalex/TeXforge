/**
 * The Settings window's page (TeXforge → Settings…; main/settings-window.ts): the user's settings
 * as a form (form.ts), which main makes from the settings themselves, one section at a time, chosen
 * in the side bar, with the Themes part (themes-part.ts) and the AI Side Bar part (ai-part.ts)
 * among them. A change applies at once; Open settings.json opens the file itself.
 */

import './settings.css';

import { AI_SECTION, THEMES_SECTION, type SettingsWindowApi } from '../shared/settings-window-api.ts';
import { aiPart } from './ai-part.ts';
import { closeOnCommandW, h, SettingsForm } from './form.ts';
import { themesPart } from './themes-part.ts';

declare global {
  interface Window {
    settingsWindow: SettingsWindowApi;
  }
}

const api = window.settingsWindow;
const root = document.getElementById('root')!;
const main = h('main', { 'data-testid': 'settings-form' });
const sidebar = h('nav', { class: 'sidebar', 'data-testid': 'settings-sections' });
const themes = themesPart(api);
const ai = aiPart(api);
const form = new SettingsForm(
  main,
  { set: (id, v) => api.set(id, v), openHelp: (a) => api.openHelp(a), action: (id) => api.action(id) },
  {
    sidebar,
    onSection: (id) => api.section(id),
    extra: [
      { id: THEMES_SECTION, title: 'Themes', after: 'window', content: themes.element },
      { id: AI_SECTION, title: 'AI Side Bar', after: THEMES_SECTION, content: ai.element },
    ],
  },
);

/** Show the section the window was asked for, the keyboard in it. */
function asked(section: string): void {
  form.show(section);
  if (section === THEMES_SECTION) themes.focus();
  else if (section === AI_SECTION) ai.focus();
}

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
api.onShow(asked);
void api.state().then((s) => {
  document.documentElement.dataset.platform = s.mac ? 'mac' : 'other';
  form.render(s.model, { section: s.section });
  root.dataset.ready = '';
  if (s.asked) asked(s.asked);
  else form.entry()?.focus();
});
