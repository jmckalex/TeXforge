/**
 * The Settings window's AI Side Bar part (settings-page.ts puts it after Themes): the list Who
 * answers, an entry for each backend with its switch and, unfolded, its settings (Claude Code on
 * this computer, oMLX on this Mac, an OpenAI or a Claude endpoint), with Add and Remove; the side
 * bar's tools and its APA 7th switch. ai-model.ts decides what is shown, and this draws it: each
 * entry made once and then only brought up to date, so that the keyboard and what is typed stay
 * where they are. What a server or a program says is shown as text (`h` makes text nodes), never as
 * HTML.
 */

import type { AiBackendId } from '../shared/ai-api.ts';
import { AI_NAME_MAX, type AiAddKind } from '../shared/ai-backends.ts';
import { AI_KEY_MAX, type Choice, type SettingsWindowApi } from '../shared/settings-window-api.ts';
import { AiPartModel, type AiDetails, type AiPartView, type AiReport, type AiText, type AiTextField } from './ai-model.ts';
import { h } from './form.ts';

export interface AiPart {
  element: HTMLElement;
  /** Put the keyboard on the list Who answers. */
  focus(): void;
}

const TOOLS: readonly Choice[] = [
  { value: 'own', label: 'The side bar’s own' },
  { value: 'mcp', label: 'TeXforge’s MCP server' },
];
const PRIVATE = 'https:// goes anywhere; plain http:// only to this Mac, private networks and Tailscale.';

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

/** A field typed into, as it stands: its text, and why it was refused. */
function text(input: HTMLInputElement, line: HTMLElement, shown: AiText): void {
  if (input.value !== shown.value) input.value = shown.value;
  if (shown.error === null) input.removeAttribute('aria-invalid');
  else input.setAttribute('aria-invalid', 'true');
  input.closest('.row')?.toggleAttribute('data-invalid', shown.error !== null);
  line.textContent = shown.error ?? '';
  line.hidden = shown.error === null;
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

interface MenuChoice<T> {
  value: T;
  label: string;
  disabled: boolean;
}

/**
 * A button with a menu under it: Up and Down, Home and End move through what can be chosen, Return
 * chooses, Escape or Tab closes it, and so does a click elsewhere.
 */
function menuButton<T extends string>(label: string, testid: string, choose: (value: T) => void) {
  const toggle = h('button', { type: 'button', 'data-testid': testid, 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, label);
  const menu = h('div', { class: 'ai-menu', role: 'menu', 'aria-label': label, hidden: true });
  const element = h('div', { class: 'ai-add' }, toggle, menu);
  const items = new Map<T, HTMLButtonElement>();
  const usable = (): HTMLButtonElement[] => [...items.values()].filter((b) => b.getAttribute('aria-disabled') !== 'true');

  function open(on: boolean): void {
    menu.hidden = !on;
    toggle.setAttribute('aria-expanded', String(on));
    if (!on) return;
    menu.scrollIntoView({ block: 'nearest' });
    usable()[0]?.focus();
  }

  toggle.addEventListener('click', () => open(menu.hidden === true));
  toggle.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown') return;
    e.preventDefault();
    open(true);
  });
  menu.addEventListener('keydown', (e) => {
    const list = usable();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      list[(to + list.length) % list.length]?.focus();
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault();
      open(false);
      toggle.focus(); // (Tab then goes on from the button)
    }
  });
  element.addEventListener('focusout', (e) => {
    if (!element.contains((e as FocusEvent).relatedTarget as Node | null)) open(false);
  });

  /** The items are made once; what each says and whether it can be chosen follow. */
  function set(choices: ReadonlyArray<MenuChoice<T>>): void {
    for (const c of choices) {
      let item = items.get(c.value);
      if (!item) {
        const made: HTMLButtonElement = h('button', { type: 'button', role: 'menuitem', tabindex: '-1', 'data-testid': `${testid}-${c.value}` });
        made.addEventListener('click', () => {
          if (made.getAttribute('aria-disabled') === 'true') return;
          open(false);
          toggle.focus();
          choose(c.value);
        });
        items.set(c.value, (item = made));
        menu.append(made);
      }
      item.textContent = c.label;
      off(item, c.disabled);
    }
  }

  return { element, button: toggle, set };
}

/** The settings of the unfolded entry: what is in them, and what brings them up to date. */
interface Details {
  kind: AiDetails['kind'];
  omlx: boolean;
  nodes: HTMLElement[];
  update(d: AiDetails, title: string): void;
}

/** An entry's row in the list, and its settings while it is unfolded. */
interface Entry {
  li: HTMLElement;
  title: HTMLElement;
  inUse: HTMLElement;
  where: HTMLElement;
  report: HTMLElement;
  on: HTMLInputElement;
  unfold: HTMLButtonElement;
  host: HTMLElement;
  details: Details | null;
}

export function aiPart(api: SettingsWindowApi): AiPart {
  const model = new AiPartModel(api, () => draw());
  const entries = new Map<AiBackendId, Entry>();

  /** A field typed into: written when it is left, or at Return; Escape gives back what is set. */
  function field(id: AiBackendId, name: AiTextField, attrs: Record<string, string>, typed?: () => void): HTMLInputElement {
    const at = `ai-${id}-${name}`;
    const input: HTMLInputElement = h('input', {
      type: 'text',
      class: 'wide',
      id: at,
      'data-testid': `setting-ai.${name}`,
      'aria-describedby': `${at}-help ${at}-error`,
      autocomplete: 'off',
      spellcheck: 'false',
      ...attrs,
      oninput: () => {
        typed?.();
        model.type(id, name, input.value);
      },
      onchange: () => void model.commit(id, name),
      onkeydown: (e: Event) => {
        const { key, isComposing } = e as KeyboardEvent;
        if (isComposing) return;
        if (key === 'Enter') void model.commit(id, name);
        else if (key === 'Escape') model.revert(id, name);
      },
    });
    return input;
  }

  /** The settings of one entry, as its kind has them. */
  function detailsOf(first: AiDetails): Details {
    const { id, kind, omlx } = first;
    const at = (name: string): string => `ai-${id}-${name}`;
    const claudeCode = kind === 'claude-code';
    const nodes: HTMLElement[] = [];
    const updates: Array<(d: AiDetails, title: string) => void> = [];
    const note = (words: string): void => void nodes.push(h('p', { class: 'ai-note' }, words));

    /** A field's row: its name, what to type, and why it was refused. */
    const typed = (name: 'name' | 'address' | 'path', label: string, help: string, attrs: Record<string, string>, input?: () => void): HTMLInputElement => {
      const control = field(id, name, attrs, input);
      const error = errorLine(name, at(name));
      nodes.push(row(at(name), label, help, [error], control));
      updates.push((d) => text(control, error, d[name]!));
      return control;
    };
    /** A popup's row: written as soon as something is chosen. */
    const popup = (name: 'model' | 'effort', label: string, help: string): HTMLSelectElement => {
      const select: HTMLSelectElement = h('select', { id: at(name), 'data-testid': `setting-ai.${name}`, 'aria-describedby': `${at(name)}-help`, onchange: () => void model.setEntry(id, name, select.value) });
      nodes.push(row(at(name), label, help, [], select));
      return select;
    };
    const effort = (help: string): void => {
      const select = popup('effort', 'Effort', help);
      updates.push((d) => fill(select, d.effort!.list, d.effort!.value));
    };
    const check = (): void => {
      const run = button('Check', claudeCode ? 'Check the program' : 'Check the server', 'ai-check', () => void model.check(id));
      const report = status('ai-check-status');
      const command = h('code', { class: 'ai-command', 'data-testid': 'ai-claude-command' });
      const copy = button('Copy Command', 'Copy Command', 'ai-claude-copy', () => void model.copyCommand());
      const toRun = h('div', { class: 'ai-to-run' }, command, copy);
      nodes.push(
        claudeCode
          ? row(null, 'Check the program', 'Looks for the program, and asks it whether you are signed in and which models it has.', [report], run, toRun)
          : row(null, 'Check the server', 'Asks it for its list of models. Nothing of your documents is sent.', [report], run),
      );
      let drawn = false;
      updates.push((d) => {
        off(run, d.check.running);
        const said = report.textContent;
        say(report, d.check.report);
        // the result can lie below the window's edge
        if (drawn && report.textContent && report.textContent !== said) report.scrollIntoView({ block: 'nearest' });
        drawn = true;
        toRun.hidden = d.check.command === null;
        command.textContent = d.check.command ?? '';
        copy.textContent = d.check.copied ? 'Copied' : 'Copy Command';
      });
    };
    /** An endpoint's address, and the key that goes to it. */
    const server = (): void => {
      const claude = kind === 'claude';
      const key: HTMLInputElement = h('input', {
        type: 'password',
        class: 'wide',
        id: at('key'),
        'data-testid': 'ai-key',
        'aria-describedby': `${at('key')}-help ${at('key')}-status`,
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
      const saveKey = async (): Promise<void> => {
        const given = key.value;
        if ((await model.saveKey(id, given)) && key.value === given) key.value = '';
        draw();
      };
      const address: HTMLInputElement = typed(
        'address',
        'Address',
        claude ? `A server that speaks Anthropic’s Messages API. Empty: Anthropic’s own. ${PRIVATE}` : `A server that speaks OpenAI’s API. ${PRIVATE}`,
        { maxlength: '500', placeholder: claude ? 'https://api.anthropic.com' : 'http://127.0.0.1:1234/v1' },
        () => {
          // a key typed for one server is not kept for the next; the Key field is open as soon as
          // there is an address, so that Tab goes on into it
          key.value = '';
          if (!claude) key.disabled = !address.value.trim();
        },
      );
      const save = button('Save', 'Save the key', 'ai-key-save', () => void saveKey());
      const remove = button('Remove', 'Remove the saved key', 'ai-key-remove', () => void model.removeKey(id));
      const keyStatus = status('ai-key-status', `${at('key')}-status`);
      const keyReport = status('ai-key-report');
      nodes.push(row(at('key'), 'Key', claude ? 'An API key. TeXforge keeps it encrypted and never shows it again.' : 'Only for a server that asks for one. TeXforge keeps it encrypted and never shows it again.', [keyStatus, keyReport], key, h('div', { class: 'ai-buttons' }, save, remove)));
      updates.push((d) => {
        key.disabled = !claude && !d.address!.value.trim();
        off(save, !d.key!.usable || !key.value.trim());
        off(remove, !d.key!.saved || d.address!.error !== null);
        keyStatus.textContent = d.key!.status;
        say(keyReport, d.key!.report);
      });
    };
    /** A server's model: typed, or chosen from the list Check brought. */
    const serverModel = (): void => {
      const name = field(id, 'model', { maxlength: '200' });
      const error = errorLine('model', at('model'));
      const names: HTMLSelectElement = h('select', { 'data-testid': 'ai-model-list', 'aria-label': 'Choose a model from the server’s list', onchange: () => void (names.value && model.pick(id, names.value)) });
      nodes.push(row(at('model'), 'Model', 'Type its name, or press Check and choose it from the list.', [error], name, names));
      updates.push((d) => {
        text(name, error, d.model);
        names.hidden = d.model.list.length === 0;
        fill(names, [{ value: '', label: 'Choose a model…' }, ...d.model.list], d.model.list.some((c) => c.value === d.model.value) ? d.model.value : '');
      });
    };

    if (claudeCode) {
      note('TeXforge runs the Claude Code program installed on this computer. It runs on your Claude plan, never on an API key. You sign in in Terminal, with Claude Code’s own sign-in, and TeXforge never sees your login.');
      check();
      const models = popup('model', 'Model', 'The model Claude Code is asked for.');
      updates.push((d) => fill(models, d.model.list, d.model.value));
      effort('How much the model thinks before it answers. More takes longer and uses more of your plan.');
      typed('path', 'Program’s path', 'Only if TeXforge does not find the program: its full path.', { maxlength: '1024', placeholder: '/opt/homebrew/bin/claude' });
    } else {
      if (kind === 'claude') note('What it answers is billed as API use, to the account of the key you give it, and not to your Claude plan.');
      if (first.name) typed('name', 'Name', 'Optional: what the model menu calls it. Empty: the server’s host.', { maxlength: String(AI_NAME_MAX) });
      if (first.address) server();
      if (first.found) {
        const found = status('ai-omlx-found', at('found'));
        nodes.push(row(null, 'oMLX’s settings', 'TeXforge reads its address and key from them each time it needs them, and keeps no copy.', [found]));
        updates.push((d) => {
          found.textContent = d.found!.text;
          found.classList.toggle('warning', d.found!.warning);
        });
      }
      serverModel();
      if (first.effort) effort('How much the model thinks before it answers. More takes longer and costs more.');
      check();
    }

    const goes = button('Remove…', 'Remove from the list', 'ai-remove', () => void removeEntry(id));
    nodes.push(row(null, 'Remove from the list', 'Asks first. To keep its settings, switch it off instead.', [], goes));
    updates.push((_d, title) => goes.setAttribute('aria-label', `Remove ${title} from the list…`));
    return { kind, omlx, nodes, update: (d, title) => updates.forEach((u) => u(d, title)) };
  }

  /** A new entry's row. */
  function entryOf(id: AiBackendId): Entry {
    const details = `ai-details-${id}`;
    const title = h('span', { class: 'label' });
    const inUse = h('span', { class: 'in-use', 'data-testid': 'ai-in-use' }, 'In use');
    const where = h('p', { class: 'help', 'data-testid': 'ai-where' });
    const report = status('ai-status');
    const on: HTMLInputElement = h('input', { type: 'checkbox', role: 'switch', class: 'switch', 'data-testid': 'ai-on', onchange: () => void model.setEntry(id, 'on', on.checked) });
    const unfold = h('button', { type: 'button', class: 'ai-unfold', 'data-testid': 'ai-settings', 'aria-controls': details, onclick: () => model.unfold(id) }, 'Settings');
    const host = h('div', { class: 'ai-details', id: details, 'data-testid': 'ai-details', hidden: true });
    const li = h(
      'li',
      { class: 'ai-entry', 'data-testid': `ai-entry-${id}` },
      h('div', { class: 'row' }, h('div', { class: 'text' }, h('div', {}, title, inUse), where, report), h('div', { class: 'control' }, unfold, on)),
      host,
    );
    return { li, title, inUse, where, report, on, unfold, host, details: null };
  }

  const list = h('ul', { class: 'group ai-list', 'data-testid': 'ai-list', 'aria-label': 'Who answers' });
  const addMenu = menuButton<AiAddKind>('Add', 'ai-add', (kind) => void add(kind));
  const addReport = status('ai-report');
  const tools: HTMLSelectElement = h('select', { id: 'ai-tools', 'data-testid': 'setting-ai.tools', 'aria-describedby': 'ai-tools-help', onchange: () => void model.set('tools', tools.value) });
  const apa: HTMLInputElement = h('input', { type: 'checkbox', role: 'switch', class: 'switch', id: 'ai-apa7Switch', 'data-testid': 'setting-ai.apa7Switch', 'aria-describedby': 'ai-apa7Switch-help', onchange: () => void model.set('apa7Switch', apa.checked) });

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
      'The AI side bar (View → AI Side Bar) answers questions about the open file and edits it. Nothing of your documents is sent until you send a message. While Claude Code is the one that answers, showing the side bar or this part starts the program, to name its models with their versions. ',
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
    h('h3', {}, 'Who answers'),
    list,
    addMenu.element,
    addReport,
    h(
      'div',
      { class: 'group ai-more' },
      row(
        'ai-tools',
        'Tools',
        'The tools are the same. The side bar’s own rules come on top: it leaves linked and hidden files and commands that run programs alone, and takes care of the cursor and the spaces around an edit. With TeXforge’s MCP server it works exactly as another assistant that connects to TeXforge.',
        [],
        tools,
      ),
      row('ai-apa7Switch', 'Show the APA 7th Switch', 'Above the side bar’s input, for each project. Hidden, no APA 7th rules are sent.', [], apa),
    ),
  );

  /** Add: the new entry is unfolded, with the keyboard in its first empty field. */
  async function add(kind: AiAddKind): Promise<void> {
    const id = await model.add(kind);
    const entry = id === null ? undefined : entries.get(id);
    if (!entry) return;
    entry.li.scrollIntoView({ block: 'nearest' });
    const empty = [...entry.host.querySelectorAll<HTMLInputElement>('input[type="text"], input[type="password"]')].find((f) => !f.disabled && f.value === '');
    (empty ?? entry.unfold).focus();
  }

  /** Remove, after main's question: the keyboard goes to the entry now in its place. */
  async function removeEntry(id: AiBackendId): Promise<void> {
    const at = model.view().entries.findIndex((e) => e.id === id);
    await model.remove(id);
    const left = model.view().entries;
    if (left.some((e) => e.id === id)) return; // cancelled, or it failed
    (entries.get(left[Math.min(at, left.length - 1)]?.id ?? '')?.unfold ?? addMenu.button).focus();
  }

  function drawList(v: AiPartView): void {
    for (const [id, entry] of entries) {
      if (v.entries.some((e) => e.id === id)) continue;
      entry.li.remove();
      entries.delete(id);
    }
    v.entries.forEach((e, i) => {
      let entry = entries.get(e.id);
      if (!entry) entries.set(e.id, (entry = entryOf(e.id)));
      // moved only when it is out of its place: moving would take the keyboard from it
      if (list.children[i] !== entry.li) list.insertBefore(entry.li, list.children[i] ?? null);
      entry.title.textContent = e.title;
      entry.inUse.hidden = !e.inUse;
      entry.where.textContent = e.where;
      // while its settings are open, the result is by the Check button
      say(entry.report, e.open ? null : e.report);
      entry.on.checked = e.on;
      entry.on.setAttribute('aria-label', e.title);
      entry.unfold.setAttribute('aria-expanded', String(e.open));
      entry.unfold.setAttribute('aria-label', `Settings of ${e.title}`);
      const d = e.open ? v.details : null;
      if (entry.details && (!d || entry.details.kind !== d.kind || entry.details.omlx !== d.omlx)) {
        entry.host.replaceChildren();
        entry.details = null;
      }
      if (d && !entry.details) {
        entry.details = detailsOf(d);
        entry.host.append(...entry.details.nodes);
      }
      entry.host.hidden = !d;
      if (d) entry.details!.update(d, e.title);
    });
  }

  function draw(): void {
    const v = model.view();
    element.inert = !v.known; // nothing to change until main has said what is set
    drawList(v);
    addMenu.set(v.add.map(({ kind, label, disabled }) => ({ value: kind, label, disabled })));
    say(addReport, v.report);
    fill(tools, TOOLS, v.tools);
    apa.checked = v.apa7Switch;
  }

  api.onAi((state) => model.setState(state));
  void api.ai().then((state) => model.setState(state));
  draw();
  // the window closed (its red button, or quitting): what is being typed is written, as when the field is left
  window.addEventListener('pagehide', () => (document.activeElement as HTMLElement | null)?.blur());

  return { element, focus: () => (list.querySelector<HTMLElement>('button') ?? addMenu.button).focus() };
}
