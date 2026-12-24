/**
 * The Settings window's AI Side Bar part (settings-page.ts puts it after Themes): who answers; a
 * model server, oMLX on this Mac or another by its address and key, with Check; or Claude Code on
 * this computer; and where the text goes. ai-model.ts decides what is shown, and this draws it,
 * made once and then only brought up to date, so that the keyboard and what is typed stay where
 * they are. What a server or a program says is shown as text (`h` makes text nodes), never as HTML.
 */

import { AI_KEY_MAX, type Choice, type SettingsWindowApi } from '../shared/settings-window-api.ts';
import { AiPartModel, WHO_ANSWERS, type AiReport, type AiTextField } from './ai-model.ts';
import { h } from './form.ts';

export interface AiPart {
  element: HTMLElement;
  /** Put the keyboard on Who answers. */
  focus(): void;
}

/** A button that stays focusable while it is off, so that the keyboard is not lost. */
function button(text: string, label: string, testid: string, run: () => void): HTMLButtonElement {
  const b: HTMLButtonElement = h('button', { type: 'button', 'aria-label': label, 'data-testid': testid, onclick: () => (b.getAttribute('aria-disabled') === 'true' ? undefined : run()) }, text);
  return b;
}

const off = (b: HTMLButtonElement, on: boolean): void => b.setAttribute('aria-disabled', String(on));

/** A row as the form's: the label and its help, what else is said under them, and the controls. */
function row(id: string | null, label: string, help: string, under: Node[], ...controls: Node[]): HTMLElement {
  const name = id === null ? h('span', { class: 'label' }, label) : h('label', { for: id }, label);
  const about = h('p', { class: 'help', ...(id === null ? {} : { id: `${id}-help` }) }, help);
  return h('div', { class: 'row' }, h('div', { class: 'text' }, name, about, ...under), h('div', { class: 'control' }, ...controls));
}

const status = (testid: string, id?: string): HTMLElement => h('p', { class: 'ai-status', role: 'status', 'data-testid': testid, ...(id ? { id } : {}) });
const errorLine = (field: AiTextField, id: string): HTMLElement => h('p', { class: 'error', role: 'alert', id: `${id}-error`, 'data-testid': `error-ai.${field}`, hidden: true });

function say(line: HTMLElement, report: AiReport | null): void {
  line.textContent = report?.text ?? '';
  line.classList.toggle('error', report?.error === true);
}

/** The choices of a popup, set only when they change, and the one chosen. */
function fill(select: HTMLSelectElement, choices: readonly Choice[], value: string): void {
  const made = JSON.stringify(choices);
  if (select.dataset['made'] !== made) {
    select.dataset['made'] = made;
    // the options there are stay and get their new words, so that an open popup does not jump
    // when Claude Code's versions come in; they are added and taken away at the end
    while (select.options.length > choices.length) select.remove(select.options.length - 1);
    choices.forEach((c, i) => {
      const option = select.options[i] ?? select.appendChild(h('option', {}));
      option.value = c.value;
      option.textContent = c.label;
    });
  }
  select.value = value;
}

export function aiPart(api: SettingsWindowApi): AiPart {
  const model = new AiPartModel(api, () => draw());

  /** A field typed into: written when it is left, or at Return; Escape gives back what is set. */
  function field(name: AiTextField, id: string, attrs: Record<string, string>, typed?: () => void): HTMLInputElement {
    const input: HTMLInputElement = h('input', {
      type: 'text',
      class: 'wide',
      id,
      'data-testid': `setting-ai.${name}`,
      'aria-describedby': `${id}-help ${id}-error`,
      autocomplete: 'off',
      spellcheck: 'false',
      ...attrs,
      oninput: () => {
        typed?.();
        model.type(name, input.value);
      },
      onchange: () => void model.commit(name),
      onkeydown: (e: Event) => {
        const { key, isComposing } = e as KeyboardEvent;
        if (isComposing) return;
        if (key === 'Enter') void model.commit(name);
        else if (key === 'Escape') model.revert(name);
      },
    });
    return input;
  }

  const backend: HTMLSelectElement = h('select', { id: 'ai-backend', 'data-testid': 'setting-ai.backend', 'aria-describedby': 'ai-backend-help', onchange: () => void model.set('backend', backend.value) });

  // a model server
  const omlx: HTMLInputElement = h('input', { type: 'checkbox', role: 'switch', class: 'switch', id: 'ai-omlx', 'data-testid': 'setting-ai.omlx', 'aria-describedby': 'ai-omlx-help ai-omlx-found', onchange: () => void model.set('omlx', omlx.checked) });
  const found = status('ai-omlx-found', 'ai-omlx-found');
  // a key typed for one server is not kept for the next; the Key field is open as soon as there
  // is an address in this one, so that Tab goes on into it
  const address = field('address', 'ai-address', { maxlength: '500', placeholder: 'http://127.0.0.1:1234/v1' }, () => {
    key.value = '';
    key.disabled = !address.value.trim();
  });
  const addressError = errorLine('address', 'ai-address');
  const key: HTMLInputElement = h('input', {
    type: 'password',
    class: 'wide',
    id: 'ai-key',
    'data-testid': 'ai-key',
    'aria-describedby': 'ai-key-help ai-key-status',
    maxlength: AI_KEY_MAX,
    autocomplete: 'off',
    spellcheck: 'false',
    oninput: () => draw(),
    onkeydown: (e: Event) => {
      const pressed = (e as KeyboardEvent).key;
      if (pressed === 'Enter') void saveKey();
      else if (pressed === 'Escape') {
        key.value = '';
        draw();
      }
    },
  });
  const save = button('Save', 'Save the key', 'ai-key-save', () => void saveKey());
  const remove = button('Remove', 'Remove the saved key', 'ai-key-remove', () => void model.removeKey());
  const keyStatus = status('ai-key-status', 'ai-key-status');
  const keyReport = status('ai-key-report');
  const name = field('model', 'ai-model', { maxlength: '200' });
  const nameError = errorLine('model', 'ai-model');
  const names: HTMLSelectElement = h('select', { 'data-testid': 'ai-model-list', 'aria-label': 'Choose a model from the server’s list', onchange: () => void (names.value && model.pick(names.value)) });
  const checkServer = button('Check', 'Check the server', 'ai-check-server', () => void model.check('openai'));
  const serverReport = status('ai-check-server-status');
  const addressRow = row('ai-address', 'Address', 'A server that speaks OpenAI’s API. https:// goes anywhere; plain http:// only to this Mac, private networks and Tailscale.', [addressError], address);
  const keyRow = row('ai-key', 'Key', 'Only for a server that asks for one. TeXforge keeps it encrypted and never shows it again.', [keyStatus, keyReport], key, h('div', { class: 'ai-buttons' }, save, remove));
  const server = h(
    'div',
    { class: 'group', 'data-testid': 'ai-server' },
    row('ai-omlx', 'Use oMLX on This Mac', 'TeXforge reads its address and key from oMLX’s own settings each time it needs them, and keeps no copy.', [found], omlx),
    addressRow,
    keyRow,
    row('ai-model', 'Model', 'Type its name, or press Check and choose it from the list.', [nameError], name, names),
    row(null, 'Check the server', 'Asks it for its list of models. Nothing of your documents is sent.', [serverReport], checkServer),
  );

  // Claude Code
  const checkClaude = button('Check', 'Check the program', 'ai-check-claude', () => void model.check('claude-code'));
  const claudeReport = status('ai-check-claude-status');
  const command = h('code', { class: 'ai-command', 'data-testid': 'ai-claude-command' });
  const copy = button('Copy Command', 'Copy Command', 'ai-claude-copy', () => void model.copyCommand());
  const toRun = h('div', { class: 'ai-to-run' }, command, copy);
  const claudeModel: HTMLSelectElement = h('select', { id: 'ai-claude-model', 'data-testid': 'setting-ai.claudeModel', 'aria-describedby': 'ai-claude-model-help', onchange: () => void model.set('claudeModel', claudeModel.value) });
  const claudeEffort: HTMLSelectElement = h('select', { id: 'ai-claude-effort', 'data-testid': 'setting-ai.claudeEffort', 'aria-describedby': 'ai-claude-effort-help', onchange: () => void model.set('claudeEffort', claudeEffort.value) });
  const program = field('claudePath', 'ai-claude-path', { maxlength: '1024', placeholder: '/opt/homebrew/bin/claude' });
  const programError = errorLine('claudePath', 'ai-claude-path');
  const claude = h(
    'div',
    { class: 'ai-claude', 'data-testid': 'ai-claude' },
    h('p', { class: 'intro' }, 'TeXforge runs the Claude Code program installed on this computer. You sign in in Terminal, with Claude Code’s own sign-in, and TeXforge never sees your login.'),
    h(
      'div',
      { class: 'group' },
      row(null, 'Check the program', 'Looks for the program, and asks it whether you are signed in and which models it has.', [claudeReport], checkClaude, toRun),
      row('ai-claude-model', 'Model', 'The model Claude Code is asked for.', [], claudeModel),
      row('ai-claude-effort', 'Effort', 'How much the model thinks before it answers. More takes longer and uses more of your plan.', [], claudeEffort),
      row('ai-claude-path', 'Program’s path', 'Only if TeXforge does not find the program: its full path.', [programError], program),
    ),
  );

  const where = h('span', { 'data-testid': 'ai-where-goes' });
  const element = h(
    'div',
    {
      class: 'ai-part',
      'data-testid': 'settings-ai',
      // ⌘W leaves the field first, so that what is typed in it is written
      onkeydown: (e: Event) => {
        const { metaKey, ctrlKey, code } = e as KeyboardEvent;
        if ((metaKey || ctrlKey) && code === 'KeyW') (document.activeElement as HTMLElement | null)?.blur();
      },
    },
    h(
      'p',
      { class: 'intro' },
      'The AI side bar (View → AI Side Bar) answers questions about the open file and edits it. Nothing of your documents is sent until you send a message. With Claude Code, showing the side bar or this part starts the program, to name its models with their versions. ',
      h(
        'a',
        {
          href: '#ai-side-bar',
          class: 'link',
          onclick: (e: Event) => {
            e.preventDefault();
            api.openHelp('ai-side-bar');
          },
        },
        'About the AI side bar',
      ),
    ),
    h('div', { class: 'group' }, row('ai-backend', 'Who answers', 'The side bar’s model menu can change this too.', [], backend)),
    server,
    claude,
    h('p', { class: 'ai-where' }, 'Where your text goes: ', where),
  );

  async function saveKey(): Promise<void> {
    const typed = key.value;
    if ((await model.saveKey(typed)) && key.value === typed) key.value = '';
    draw();
  }

  function text(input: HTMLInputElement, line: HTMLElement, shown: { value: string; error: string | null }): void {
    if (input.value !== shown.value) input.value = shown.value;
    if (shown.error === null) input.removeAttribute('aria-invalid');
    else input.setAttribute('aria-invalid', 'true');
    input.closest('.row')?.toggleAttribute('data-invalid', shown.error !== null);
    line.textContent = shown.error ?? '';
    line.hidden = shown.error === null;
  }

  function draw(): void {
    const v = model.view();
    element.inert = !v.known; // nothing to change until main has said what is set
    fill(backend, WHO_ANSWERS, v.backend);
    server.hidden = v.backend !== 'openai';
    claude.hidden = v.backend !== 'claude-code';

    omlx.checked = v.omlx;
    found.textContent = v.found.text;
    found.classList.toggle('warning', v.found.warning);
    addressRow.hidden = v.omlx;
    keyRow.hidden = v.omlx;
    text(address, addressError, v.address);
    key.disabled = !v.address.value.trim();
    off(save, !v.key.usable || !key.value.trim());
    off(remove, !v.key.saved || v.address.error !== null);
    keyStatus.textContent = v.key.status;
    say(keyReport, v.key.report);
    text(name, nameError, v.model);
    names.hidden = v.model.list.length === 0;
    fill(names, [{ value: '', label: 'Choose a model…' }, ...v.model.list], v.model.list.some((c) => c.value === v.model.value) ? v.model.value : '');
    off(checkServer, v.server.running);
    const said = serverReport.textContent;
    say(serverReport, v.server.report);
    // the result can lie below the window's edge
    if (serverReport.textContent && serverReport.textContent !== said) serverReport.scrollIntoView({ block: 'nearest' });

    off(checkClaude, v.claude.running);
    say(claudeReport, v.claude.report);
    toRun.hidden = v.claude.command === null;
    command.textContent = v.claude.command ?? '';
    copy.textContent = v.claude.copied ? 'Copied' : 'Copy Command';
    fill(claudeModel, v.claudeModel.list, v.claudeModel.value);
    fill(claudeEffort, v.claudeEffort.list, v.claudeEffort.value);
    text(program, programError, v.claudePath);

    where.textContent = v.where;
  }

  api.onAi((state) => model.setState(state));
  void api.ai().then((state) => model.setState(state));
  draw();
  // the window closed (its red button, or quitting): what is being typed is written, as when the field is left
  window.addEventListener('pagehide', () => (document.activeElement as HTMLElement | null)?.blur());

  return { element, focus: () => backend.focus() };
}
