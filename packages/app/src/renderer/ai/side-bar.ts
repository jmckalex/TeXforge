/**
 * The AI side bar, on the right of the window (docs/27-ai-side-bar.md): the model's button and its
 * menu, with the favorite models on top and a star on every model, New Conversation, the
 * conversation, the line about access, the APA 7th switch and the input. What it shows and what a
 * key does are decided in conversation.ts; here it is drawn, and clicks and keys are passed on.
 * What a model writes is untrusted: it goes into text nodes only (markdown.ts reads it, and makes
 * no HTML and no links).
 */

import type { AiApi, AiBackendId, AiBackendView, AiContext, AiEvent } from '../../shared/ai-api.ts';
import type { AiEffort } from '../../shared/ai-effort.ts';
import { toggleFavorite, type AiFavorite } from '../../shared/ai-favorites.ts';
import type { SideBarAccess } from '../../shared/assistant-api.ts';
import { append, clear, h } from '../dom.ts';
import { Popover } from '../popover.ts';
import { icon } from '../toolbar-icons.ts';
import { accessLine, atEnd, Conversation, effortButton, effortRows, emptyText, endNote, favoriteRows, favoritesOf, hasModel, keyAction, limitChanges, limitText, lineRange, menuGroup, modelButton, ModelMenu, placeText, thinkingSeconds, toggleRow, toolLine, type AccessLine, type Choice, type Exchange, type FavoriteRow, type MenuGroup, type ToolPart } from './conversation.ts';
import { parseMarkdown, type Block, type Inline, type ListItem } from './markdown.ts';
import './ai.css';

export interface AiSideBarDeps {
  ai: AiApi;
  onEvent(fn: (e: AiEvent) => void): () => void;
  /** Whether the model may work in this window's project, as main says whenever that changes. */
  onAccess(fn: (access: SideBarAccess) => void): () => void;
  /** Where the cursor is, for the line above the input. Cheap. */
  place(): { file: string | null; line: number; selection: { fromLine: number; toLine: number; words: number } | null };
  /** Everything the model is told, read at the moment a message is sent. */
  context(): AiContext;
  /** Remember the selection, or the cursor, for this turn, for the model's edits there. Called just before a message is sent. */
  hold(turn: string): void;
  /** Take away an edit of the side bar's that waits for the user: at a Stop or an error of its answer (`turn`), and with a new conversation. */
  withdraw(turn?: string): void;
  reveal(file: string, fromLine: number, toLine: number, version?: number): void;
  /**
   * The model in use: the entry that answers and its kind ('' and null while nobody does), its name
   * for the user, the effort, and where the text goes ('On this Mac', a host name, 'Anthropic,
   * through Claude Code'). An empty model of a server or an endpoint: none chosen yet.
   */
  choice(): Choice & { where: string };
  /** The entries of Settings' list that are on and set up, in its order: a group of the menu each. */
  backends(): readonly AiBackendView[];
  /** The model that Settings name for an entry; '': none. */
  modelOf(backend: AiBackendId): string;
  choose(c: { backend: AiBackendId; model: string }): void;
  /** The favorite models, in the order they were added (shared/ai-favorites.ts). */
  favorites(): readonly AiFavorite[];
  setFavorites(favorites: AiFavorite[]): void;
  /** The effort of the entry that answers; '': the model's own. */
  chooseEffort(effort: AiEffort | ''): void;
  apa7(): boolean;
  setApa7(on: boolean): void;
  /** Whether Settings show the APA 7th switch. */
  apa7Shown(): boolean;
  copy(text: string): void;
  openSettings(part?: 'assistant'): void;
  focusEditor(): void;
  /** Show a file of the project, the keyboard staying where it is; nothing if there is no such file any more. */
  showFile(file: string): void;
  /** Undo or redo in the editor, as with the keyboard there. */
  history(step: 'undo' | 'redo'): void;
}

/** ⌘ or Ctrl. */
const mac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);

/** How long a Copy button says Copied. */
const COPIED_MS = 1500;

const sizeOf = (el: Element): string => `${el.clientWidth} × ${el.clientHeight}`;

/** An exchange on screen. */
interface Drawn {
  pieces: Piece[];
  parts: HTMLElement;
  thinking: HTMLElement;
  /** The seconds behind Thinking…, and the timer that counts them. */
  seconds: HTMLElement;
  tick?: ReturnType<typeof setTimeout>;
  end: HTMLElement;
  endKey: string;
}

/** A piece of an answer on screen, and what it was drawn from. */
interface Piece {
  element: HTMLElement;
  /** The answer's text, or the tool call's line. */
  key: string;
  blocks: Block[];
}

/** A button that, as on the toolbar, takes the focus from nothing when it is pressed. */
function button(attrs: Parameters<typeof h>[1], ...children: Array<Node | string>): HTMLButtonElement {
  const el = h('button', { type: 'button', ...attrs }, ...children);
  el.addEventListener('pointerdown', (e) => e.preventDefault());
  return el;
}

/** A row of the model menu: as the toolbar's (popover.ts), but choosing it need not close the menu. */
function menuRow(testid: string, run: () => void, ...children: Array<Node | string | null>): HTMLElement {
  const row = h('div', { class: 'tb-menu-row ai-menu-row', role: 'menuitem', tabindex: -1, 'data-testid': testid, onclick: run }, ...children);
  row.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    run();
  });
  return row;
}

/** What a model's row shows, and which model choosing it takes (`data-model`). */
function fillModelRow(row: HTMLElement, m: MenuGroup['models'][number]): void {
  row.dataset['model'] = m.id;
  const [check, label] = row.children;
  check!.textContent = m.current ? '✓' : '';
  if (label!.textContent !== m.label) label!.textContent = m.label;
  row.querySelector('.ai-menu-loaded')?.remove();
  if (m.loaded) row.append(h('span', { class: 'ai-menu-loaded' }, 'loaded'));
  if (m.current) row.setAttribute('aria-current', 'true');
  else row.removeAttribute('aria-current');
}

/**
 * The star beside a model's row: an item of the menu of its own (popover.ts: Right goes to it, Left
 * back). Its tooltip is on the mark inside: on the item itself VoiceOver would say the name twice.
 */
function star(run: () => void): HTMLElement {
  const el = menuRow('ai-menu-star', run, h('span', { class: 'ai-menu-mark', 'aria-hidden': 'true' }, icon('star', 14)));
  el.className = 'ai-menu-star';
  el.setAttribute('role', 'menuitemcheckbox');
  el.dataset['beside'] = '';
  return el;
}

function fillStar(el: Element, model: string, on: boolean): void {
  const name = on ? `Remove ${model} from Favorites` : `Add ${model} to Favorites`;
  el.setAttribute('aria-checked', String(on));
  el.setAttribute('aria-label', name);
  (el.firstElementChild as HTMLElement).title = name;
}

/** A row and its star, side by side; the line itself is nothing to VoiceOver. */
const menuLine = (row: HTMLElement, beside: HTMLElement): HTMLElement => h('div', { class: 'ai-menu-line', role: 'none' }, row, beside);

/** What a favorite's line shows now: its row, dim where it cannot be chosen, and its filled star. */
function fillFavorite(line: HTMLElement, f: FavoriteRow): void {
  const row = line.firstElementChild as HTMLElement;
  fillModelRow(row, f);
  row.children[2]!.textContent = f.where;
  if (f.why === null) {
    row.removeAttribute('aria-disabled');
    row.removeAttribute('title');
  } else {
    row.setAttribute('aria-disabled', 'true');
    row.title = f.why;
  }
  fillStar(line.lastElementChild!, f.label, true);
}

const inlineNodes = (nodes: Inline[]): Array<Node | string> =>
  nodes.map((n) => {
    if (n.kind === 'text') return n.text;
    if (n.kind === 'code') return h('code', { class: 'ai-code-span' }, n.text);
    return h(n.kind, {}, ...inlineNodes(n.children));
  });

/** A code block's language and code, also while they are still arriving: its button stays. */
function fillCode(element: Element, { language, text }: { language: string; text: string }): void {
  element.querySelector('.ai-code-language')!.textContent = language;
  element.querySelector('code')!.textContent = text;
}

type Table = Extract<Block, { kind: 'table' }>;

const cell = (tag: 'td' | 'th', nodes: Inline[], align: Table['align'][number]): HTMLElement =>
  h(tag, { class: align && `ai-${align}`, scope: tag === 'th' ? 'col' : undefined }, ...inlineNodes(nodes));

const tableRow = (cells: Inline[][], align: Table['align']): HTMLElement => h('tr', {}, ...cells.map((nodes, i) => cell('td', nodes, align[i]!)));

/**
 * A table, in a box of its own that scrolls sideways if it is wider than the bar. The box takes
 * the keyboard, for the arrow keys, and is named by the columns, for VoiceOver.
 */
function table({ align, header, rows }: Table): HTMLElement {
  const head = h('tr', {}, ...header.map((nodes, i) => cell('th', nodes, align[i]!)));
  const name = `Table: ${[...head.children].map((th) => th.textContent).join(', ')}`;
  const body = h('tbody', {}, ...rows.map((row) => tableRow(row, align)));
  return h('div', { class: 'ai-table', role: 'region', 'aria-label': name, tabindex: 0, 'data-testid': 'ai-table' }, h('table', {}, h('thead', {}, head), body));
}

/** The rows of a table as they arrive: only those that changed are drawn, so that many stay quick. */
function drawRows(element: Element, { align, rows }: Table, was: Table['rows']): void {
  const body = element.querySelector('tbody')!;
  rows.forEach((row, i) => {
    const shown = body.rows[i];
    if (!shown) body.append(tableRow(row, align));
    else if (JSON.stringify(row) !== JSON.stringify(was[i])) shown.replaceWith(tableRow(row, align));
  });
  while (body.rows.length > rows.length) body.lastElementChild!.remove();
}

/** A table whose columns are as they were: it can be drawn on. */
const sameColumns = (a: Table, b: Table): boolean => JSON.stringify([a.align, a.header]) === JSON.stringify([b.align, b.header]);

export class AiSideBar {
  readonly element: HTMLElement;
  readonly #deps: AiSideBarDeps;
  readonly #conversation: Conversation;
  readonly #models: ModelMenu;
  // its rows arrive after it opens, and its button may stand at the bottom of the window
  readonly #popover = new Popover({ fillsLater: true });
  readonly #modelName = h('span', { class: 'ai-model-name' });
  readonly #modelButton: HTMLButtonElement;
  readonly #effortName = h('span');
  readonly #effortButton: HTMLButtonElement;
  readonly #where = h('span');
  readonly #whereLine: HTMLElement;
  readonly #transcript: HTMLElement;
  readonly #empty: HTMLElement;
  readonly #emptyText = h('p');
  readonly #emptySettings: HTMLButtonElement;
  readonly #list = h('div');
  readonly #place = h('span', { class: 'ai-place', 'data-testid': 'ai-place' });
  readonly #apa7: HTMLButtonElement;
  readonly #input: HTMLTextAreaElement;
  readonly #send: HTMLButtonElement;
  readonly #announcer = h('div', { class: 'ai-hidden', 'aria-live': 'polite', 'data-testid': 'ai-announcer' });
  /** The line above the input about a limit of the plan; hidden without one. */
  readonly #limit = h('div', { class: 'ai-limit', 'data-testid': 'ai-limit' });
  #limitTimer: ReturnType<typeof setTimeout> | undefined;
  /** The line above the input while the model may not work in the project; hidden while it may. */
  readonly #accessLine = h('div', { class: 'ai-access', 'data-testid': 'ai-access' });
  /** Whether it may, as main says; null until main has said. */
  #access: SideBarAccess | null = null;
  /** The line as it is drawn, and what was last announced of it. */
  #accessDrawn = 'null';
  #accessSaid: HTMLElement | null = null;
  /** What was last announced about an answer. */
  #said: HTMLElement | null = null;
  readonly #drawn = new Map<Exchange, Drawn>();
  /** The exchanges to be drawn again at the next frame. */
  readonly #changed = new Set<Exchange>();
  readonly #resized: ResizeObserver;
  readonly #unsubscribe: () => void;
  readonly #unsubscribeAccess: () => void;
  #frame = 0;
  /** The conversation is at its end, and stays there as it grows. */
  #follow = true;
  /** The transcript's size when the observer last saw it. */
  #size = '';
  /** The model menu, while it is open; `favorites` is in it only while there is a favorite. */
  #menu: { element: HTMLElement; favorites: HTMLElement; groups: Map<AiBackendId, HTMLElement> } | null = null;
  /** What each model's row shows, for its star. */
  readonly #shownIn = new WeakMap<HTMLElement, MenuGroup['models'][number]>();
  /** The effort menu, while it is open. */
  #efforts: HTMLElement | null = null;

  constructor(deps: AiSideBarDeps) {
    this.#deps = deps;
    this.#conversation = new Conversation(deps, {
      changed: (exchange) => this.#redraw(exchange),
      cleared: () => this.#cleared(),
      finished: (words) => this.#announce(words),
      limited: () => this.#drawLimit(),
    });
    this.#models = new ModelMenu(deps.ai, (backend) => {
      this.#drawFavorites();
      this.#drawGroup(backend);
      // an endpoint's list names the model in use and says which levels it takes
      const choice = this.#choice();
      if (choice.kind === 'claude' && choice.backend === backend) this.#drawModel(choice);
    });

    this.#modelButton = button(
      { class: 'ai-button ai-model', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'data-testid': 'ai-model', onclick: (e) => this.#openMenu((e as MouseEvent).detail === 0) },
      this.#modelName,
      h('span', { 'aria-hidden': 'true' }, '▾'),
    );
    this.#effortButton = button(
      { class: 'ai-button ai-effort', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'data-testid': 'ai-effort', onclick: (e) => this.#openEfforts((e as MouseEvent).detail === 0) },
      h('span', { class: 'ai-effort-word' }, 'Effort: '),
      this.#effortName,
      h('span', { 'aria-hidden': 'true' }, ' ▾'),
    );
    const fresh = button({ class: 'ai-button ai-new', 'data-testid': 'ai-new', onclick: () => this.#newConversation() }, 'New Conversation');
    this.#whereLine = h('div', { class: 'ai-where', 'data-testid': 'ai-where' }, h('span', { class: 'ai-hidden' }, 'Where your text goes: '), this.#where);
    const head = h('div', { class: 'ai-head' }, h('div', { class: 'ai-head-row' }, this.#modelButton, this.#effortButton, fresh), this.#whereLine);

    this.#emptySettings = button({ class: 'ai-button', 'data-testid': 'ai-empty-settings', onclick: () => deps.openSettings() }, 'Settings…');
    this.#empty = h('div', { class: 'ai-empty', 'data-testid': 'ai-empty' }, this.#emptyText, this.#emptySettings);
    this.#transcript = h('div', { class: 'ai-transcript', role: 'region', 'aria-label': 'Conversation', tabindex: 0, 'data-testid': 'ai-transcript' }, this.#empty, this.#list);
    this.#transcript.addEventListener('scroll', () => {
      // (a scroll that comes with a new size is the layout's, not the reader's: the observer sees to it)
      if (sizeOf(this.#transcript) === this.#size) this.#follow = atEnd(this.#transcript);
    });

    this.#apa7 = button(
      { class: 'ai-switch', role: 'switch', title: 'Follow APA Style, 7th edition', 'data-testid': 'ai-apa7', onclick: () => this.#toggleApa7() },
      h('span', { class: 'ai-switch-track', 'aria-hidden': 'true' }),
      'APA 7th',
    );
    this.#input = h('textarea', { class: 'ai-input', rows: 1, 'aria-label': 'Message', placeholder: 'Ask or say what to change', 'data-testid': 'ai-input', oninput: () => this.#drawSend() });
    this.#send = button({ class: 'ai-button ai-send', 'data-testid': 'ai-send', onclick: (e) => this.#sendOrStop(e as MouseEvent) });
    this.#limit.hidden = true;
    this.#accessLine.hidden = true;
    const foot = h('div', { class: 'ai-foot' }, h('div', { class: 'ai-foot-row' }, this.#place, this.#apa7), this.#accessLine, this.#limit, h('div', { class: 'ai-compose' }, this.#input, this.#send));

    this.element = h('aside', { class: 'ai-side-bar', 'aria-label': 'AI side bar', 'data-testid': 'ai-side-bar' }, head, this.#transcript, foot, this.#announcer, this.#popover.element);
    this.element.addEventListener('keydown', (e) => this.#key(e));
    this.#unsubscribe = deps.onEvent((event) => this.#conversation.receive(event));
    this.#unsubscribeAccess = deps.onAccess((access) => this.#setAccess(access));
    // (an event that came first is the newer)
    void deps.ai.access().then(
      (access) => void (this.#access ?? this.#setAccess(access)),
      () => {},
    );
    // the input grows, or the window or the side bar changes: the end stays in view
    this.#resized = new ResizeObserver(() => {
      this.#size = sizeOf(this.#transcript);
      if (this.#transcript.clientHeight > 0 && atEnd(this.#transcript)) this.#follow = true;
      this.#keepAtEnd();
    });
    this.#resized.observe(this.#transcript);
    this.settingsChanged();
    this.placeChanged();
    this.#drawSend();
  }

  /** The cursor or the selection moved, or another file is on screen. */
  placeChanged(): void {
    const text = placeText(this.#deps.place());
    if (this.#place.textContent === text) return;
    this.#place.textContent = text;
    this.#place.title = text;
  }

  /** The model in use, with what the menu's lists have said of an endpoint's: its name and levels. */
  #choice(): Choice & { where: string } {
    const choice = this.#deps.choice();
    const listed = choice.kind === 'claude' ? this.#models.listed(choice.backend, choice.model) : undefined;
    return listed ? { ...choice, label: listed.label, efforts: listed.efforts } : choice;
  }

  /** The choice of model or the APA 7th switch changed elsewhere. */
  settingsChanged(): void {
    // the menu's groups are those of the entries there were when it opened
    const entries = this.#deps.backends().map((b) => b.id);
    if (this.#menu && [...this.#menu.groups.keys()].join() !== entries.join()) this.#popover.close(false);
    const choice = this.#choice();
    this.#drawModel(choice);
    this.#where.textContent = choice.where;
    this.#whereLine.hidden = !choice.where;
    this.#apa7.setAttribute('aria-checked', String(this.#deps.apa7()));
    this.#apa7.hidden = !this.#deps.apa7Shown();
    this.#emptyText.textContent = emptyText(hasModel(choice), this.#access);
    this.#emptySettings.hidden = hasModel(choice);
    this.#drawFavorites();
    for (const backend of entries) this.#drawGroup(backend);
  }

  /** The buttons of the model and the effort. */
  #drawModel(choice: Choice): void {
    const { text, name } = modelButton(choice);
    this.#modelName.textContent = text;
    this.#modelButton.dataset['backend'] = choice.backend;
    this.#modelButton.title = name;
    this.#modelButton.setAttribute('aria-label', name);
    const effort = effortButton(choice);
    this.#effortButton.hidden = effort === null;
    if (effort) {
      this.#effortName.textContent = effort.text;
      this.#effortButton.title = effort.name;
      this.#effortButton.setAttribute('aria-label', effort.name);
    } else if (this.#efforts) this.#popover.close(false); // its button has gone
    this.#drawEfforts();
  }

  /** Another project is open: a running answer stops and a new conversation begins. */
  projectChanged(): void {
    this.#popover.close(false);
    this.#conversation.reset();
  }

  /** Whether the answer `turn` runs: once it does not, nothing is edited for it. */
  runs(turn: string): boolean {
    return this.#conversation.runs(turn);
  }

  /** An edit of the answer `turn` waits in `file` for the user to accept or reject, or no longer does (null). */
  reviewing(turn: string, file: string | null): void {
    this.#conversation.reviewing(turn, file);
  }

  focusInput(): void {
    this.#input.focus();
  }

  /** The bar is moved or no longer seen: an open model menu closes. */
  closeMenu(): void {
    this.#popover.close(false);
  }

  dispose(): void {
    this.#unsubscribe();
    this.#unsubscribeAccess();
    clearTimeout(this.#limitTimer);
    this.#popover.close(false);
    this.#conversation.dispose();
    this.#stopClocks();
    cancelAnimationFrame(this.#frame);
    this.#resized.disconnect();
    this.element.remove();
  }

  // -------------------------------------------------------------- clicks and keys

  #key(e: KeyboardEvent): void {
    // a row of the menu has taken it
    if (e.defaultPrevented) return;
    const action = keyAction(e, { input: e.target === this.#input, running: this.#conversation.running, empty: this.#input.value === '', mac });
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    if (action === 'send') this.#submit(true);
    else if (action === 'undo' || action === 'redo') this.#history(action);
    // (opened with the mouse, the menu leaves the keyboard outside it)
    else if (this.#popover.isOpen) this.#popover.close(true);
    else if (action === 'stop') this.#conversation.stop();
    else this.#deps.focusEditor();
  }

  /**
   * ⌘Z or ⇧⌘Z in the bar, for the editor. With the file of the last edit not on screen, a press
   * only shows it; if that file is not there any more (renamed, deleted), it does nothing, rather
   * than undo something else in the file on screen.
   */
  #history(step: 'undo' | 'redo'): void {
    const file = this.#conversation.lastEditedFile;
    if (file !== null && file !== this.#deps.place().file) return this.#deps.showFile(file);
    this.#deps.history(step);
  }

  #sendOrStop(e: MouseEvent): void {
    // the second click of a double click must not stop what the first one sent
    if (e.detail > 1) return;
    if (this.#conversation.running) this.#conversation.stop();
    else this.#submit(e.detail === 0);
  }

  #submit(keyboard: boolean): void {
    const sent = this.#conversation.send(this.#input.value);
    if (sent === 'sent') {
      this.#input.value = '';
      this.#follow = true;
      this.#popover.close(false);
      this.#drawSend();
    } else if (sent === 'no-model' && !this.#popover.isOpen) {
      // the menu is where one is chosen
      this.#openMenu(keyboard);
    }
  }

  #retry(keyboard: boolean): void {
    const sent = this.#conversation.retry();
    if (sent === 'no-model') return this.#openMenu(keyboard);
    this.#follow = true;
    // the button goes, and would take the keyboard with it (a click had focused it too)
    this.#input.focus();
  }

  #newConversation(): void {
    this.#conversation.reset();
    this.#input.focus();
  }

  #toggleApa7(): void {
    this.#deps.setApa7(!this.#deps.apa7());
    this.settingsChanged();
  }

  #copy(label: HTMLElement, text: string): void {
    this.#deps.copy(text);
    const was = label.textContent;
    if (was === 'Copied') return;
    // a name of its own (Copy code) changes with the text, or VoiceOver goes on reading the old one
    const name = label.getAttribute('aria-label');
    const say = (shown: string | null, named: string | null): void => {
      label.textContent = shown;
      if (named !== null) label.setAttribute('aria-label', named);
    };
    say('Copied', name === null ? null : 'Copied');
    setTimeout(() => say(was, name), COPIED_MS);
  }

  // -------------------------------------------------------------- the model menu

  #openMenu(keyboard: boolean): void {
    if (this.#popover.anchor === this.#modelButton) return this.#popover.close(true);
    const entries = this.#deps.backends().map((b) => b.id);
    const groups = new Map(entries.map((backend) => [backend, h('div', { class: 'ai-menu-group', role: 'group', 'data-testid': `ai-menu-${backend}` })]));
    const favorites = h('div', { class: 'ai-menu-group', role: 'group', 'aria-label': 'Favorites', 'data-testid': 'ai-menu-favorites' }, h('div', { class: 'ai-menu-title', 'aria-hidden': 'true' }, h('span', {}, 'Favorites')));
    const settings = menuRow('ai-menu-settings', () => {
      this.#popover.close(false);
      this.#deps.openSettings();
    }, 'Settings…');
    const element = h('div', { class: 'ai-menu', role: 'menu', 'aria-label': 'Models', tabindex: -1, 'data-testid': 'ai-menu' }, ...groups.values(), settings);
    // Tab leaves the menu, from the button that opened it
    element.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') this.#popover.close(true);
    });
    this.#menu = { element, favorites, groups };
    // the favorites are there at once, from what is saved, and do not move as the lists come in
    this.#drawFavorites();
    this.#popover.open(this.#modelButton, element, {
      label: 'Models',
      keyboard,
      keepTop: this.#deps.favorites().length > 0,
      onClose: () => {
        this.#menu = null;
        this.#models.close();
      },
    });
    if (keyboard) {
      // on the model in use, if that is a favorite (with none chosen, the menu's first); else the
      // menu holds the keyboard until there is a model to stand on
      const rows = [...favorites.querySelectorAll<HTMLElement>('[role="menuitem"]')];
      (rows.find((row) => row.hasAttribute('aria-current')) ?? (hasModel(this.#choice()) ? undefined : rows[0]) ?? element).focus();
    }
    this.#models.open(entries);
  }

  /**
   * The Favorites group at the top of the open menu; without a favorite there is none. A line stays
   * while its favorite does, so that the keyboard stays on its row or star; where that one went, it
   * goes to the row now in its place, else to the next one, else to the menu's first.
   */
  #drawFavorites(): void {
    if (!this.#menu) return;
    const { element, favorites: group } = this.#menu;
    const rows = favoriteRows(this.#deps.favorites(), (backend) => this.#models.state(backend), this.#choice(), this.#deps.backends());
    const keys = rows.map(({ favorite }) => JSON.stringify([favorite.backend, favorite.model]));
    const lines = [...group.querySelectorAll<HTMLElement>('.ai-menu-line')];
    const held = lines.findIndex((line) => line.contains(document.activeElement));
    // (first those that have gone, so that no line is moved, which would take the keyboard off it)
    for (const line of lines) if (!keys.includes(line.dataset['key']!)) line.remove();
    rows.forEach((f, i) => {
      const line = lines.find((l) => l.dataset['key'] === keys[i]) ?? this.#favoriteLine(f.favorite, keys[i]!);
      fillFavorite(line, f);
      // (after the group's title)
      if (group.children[i + 1] !== line) group.insertBefore(line, group.children[i + 1] ?? null);
    });
    if (rows.length === 0) group.remove();
    else if (group.parentElement !== element) element.prepend(group);
    // (the favorites' rows are the menu's first)
    const items = element.querySelectorAll<HTMLElement>('[role="menuitem"]');
    if (held >= 0 && !lines[held]!.contains(document.activeElement)) (items[held] ?? items[0])?.focus();
    // opened with the keyboard, it still waits for the model in use
    else if (document.activeElement === element) group.querySelector<HTMLElement>('[aria-current]')?.focus();
  }

  /** A favorite's row, with where it runs, and its star. */
  #favoriteLine(favorite: AiFavorite, key: string): HTMLElement {
    const row: HTMLElement = menuRow(
      'ai-menu-favorite',
      () => {
        if (row.getAttribute('aria-disabled') !== 'true') this.#choose(favorite.backend, row.dataset['model'] ?? '');
      },
      h('span', { class: 'ai-menu-check', 'aria-hidden': 'true' }),
      h('span', { class: 'ai-menu-label' }),
      h('span', { class: 'ai-menu-runs' }),
    );
    const beside: HTMLElement = star(() => this.#setFavorites(toggleFavorite(this.#deps.favorites(), favorite), beside));
    const line = menuLine(row, beside);
    line.dataset['key'] = key;
    return line;
  }

  /**
   * A click on a star: the favorites change, no model is chosen and the menu stays open. In a group
   * below Favorites the row stays under the pointer: the menu scrolls by as much as the group above
   * has grown or shrunk, as far as it can.
   */
  #setFavorites(favorites: AiFavorite[], beside: HTMLElement): void {
    const line = beside.parentElement!;
    const below = !this.#menu?.favorites.contains(line);
    const was = line.getBoundingClientRect().top;
    this.#deps.setFavorites(favorites);
    this.settingsChanged();
    this.#popover.placeAgain();
    if (below) this.#popover.element.scrollTop += line.getBoundingClientRect().top - was;
  }

  #drawGroup(backend: AiBackendId): void {
    const group = this.#menu?.groups.get(backend);
    const entry = this.#deps.backends().find((b) => b.id === backend);
    if (!this.#menu || !group || !entry) return;
    const menu = this.#menu.element;
    const choice = this.#choice();
    const view = menuGroup(entry, this.#models.state(backend), choice, this.#deps.modelOf(backend));
    // the same group with other names, as when Claude Code's versions come in: its rows stay and
    // are filled anew, so that nothing jumps and the keyboard stays on its row
    const shape = JSON.stringify([view.title, view.where, view.note, view.command, view.checkAgain]);
    const shown = [...group.querySelectorAll<HTMLElement>('[data-testid="ai-menu-model"]')];
    if (group.dataset['shape'] === shape && shown.length && view.models.length) return this.#refill(group, backend, shown, view.models);
    // and one without models that says what it said is as it should be: the keyboard may be on it
    if (group.dataset['shape'] === shape && !shown.length && !view.models.length) return;
    group.dataset['shape'] = shape;
    // the row with the keyboard may go: the menu holds it meanwhile
    if (group.contains(document.activeElement)) menu.focus();
    const rows = view.models.map((m) => {
      const row = this.#modelRow(backend);
      this.#fillModel(row, backend, m);
      return row;
    });
    const note = view.note ? h('div', { class: 'ai-menu-note', id: `ai-menu-note-${backend}` }, view.note) : null;
    const actions: HTMLElement[] = [];
    const { command } = view;
    if (command) {
      const label = h('span', {}, 'Copy Command');
      actions.push(menuRow('ai-menu-copy', () => this.#copy(label, command), label));
    }
    if (view.checkAgain) actions.push(menuRow('ai-menu-check', () => this.#models.check(backend), 'Check Again'));
    // VoiceOver reads why with the row that does something about it
    if (note) for (const row of actions) row.setAttribute('aria-describedby', note.id);
    group.setAttribute('aria-label', view.where ? `${view.title}, ${view.where}` : view.title);
    clear(group);
    append(
      group,
      h('div', { class: 'ai-menu-title', 'aria-hidden': 'true' }, h('span', {}, view.title), view.where ? h('span', {}, view.where) : null),
      note,
      command ? h('code', { class: 'ai-command' }, command) : null,
      ...actions,
      ...rows.map((row) => row.parentElement!),
    );
    // the keyboard goes to the model in use or, with none chosen, to the menu's first
    if (document.activeElement !== menu) return;
    const current = rows.find((row) => row.hasAttribute('aria-current'));
    (current ?? (backend === this.#menu.groups.keys().next().value && !hasModel(choice) ? rows[0] : undefined))?.focus();
  }

  /** A model's row, in a line with its star. */
  #modelRow(backend: AiBackendId): HTMLElement {
    const row: HTMLElement = menuRow('ai-menu-model', () => this.#choose(backend, row.dataset['model'] ?? ''), h('span', { class: 'ai-menu-check', 'aria-hidden': 'true' }), h('span', { class: 'ai-menu-label' }));
    const beside: HTMLElement = star(() => this.#setFavorites(toggleRow(this.#deps.favorites(), backend, this.#shownIn.get(row)!), beside));
    menuLine(row, beside);
    return row;
  }

  /** A model's row and whether its star is filled. */
  #fillModel(row: HTMLElement, backend: AiBackendId, m: MenuGroup['models'][number]): void {
    fillModelRow(row, m);
    this.#shownIn.set(row, m);
    fillStar(row.nextElementSibling!, m.label, favoritesOf(this.#deps.favorites(), backend, m).length > 0);
  }

  /** Fills the rows there with what they show now; rows come and go at the end only. */
  #refill(group: HTMLElement, backend: AiBackendId, rows: HTMLElement[], models: MenuGroup['models']): void {
    // the row with the keyboard, on itself or on its star
    const held = rows.find((row) => row.parentElement!.contains(document.activeElement));
    const onStar = held !== document.activeElement;
    const model = held?.dataset['model'];
    const at = held ? rows.indexOf(held) : -1;
    while (rows.length > models.length) rows.pop()!.parentElement!.remove();
    while (rows.length < models.length) {
      const row = this.#modelRow(backend);
      group.append(row.parentElement!);
      rows.push(row);
    }
    rows.forEach((row, i) => this.#fillModel(row, backend, models[i]!));
    // the keyboard stays on the model it was on (a saved older one has a row of its own, at the
    // end, once the versions are known), else in its place
    if (!held) return;
    const next = (rows.find((row) => row.dataset['model'] === model) ?? rows[Math.min(at, rows.length - 1)])!;
    (onStar ? (next.nextElementSibling as HTMLElement) : next).focus();
  }

  #choose(backend: AiBackendId, model: string): void {
    this.#popover.close(true);
    this.#deps.choose({ backend, model });
    this.settingsChanged();
  }

  // -------------------------------------------------------------- the effort menu

  #openEfforts(keyboard: boolean): void {
    if (this.#popover.anchor === this.#effortButton) return this.#popover.close(true);
    const menu = h('div', { class: 'ai-menu ai-efforts', role: 'menu', 'aria-label': 'Effort', tabindex: -1, 'data-testid': 'ai-effort-menu' }, ...this.#effortRows());
    menu.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') this.#popover.close(true);
    });
    this.#popover.open(this.#effortButton, menu, { label: 'Effort', keyboard, onClose: () => (this.#efforts = null) });
    this.#efforts = menu;
    if (keyboard) menu.querySelector<HTMLElement>('[aria-current]')?.focus();
  }

  #effortRows(): HTMLElement[] {
    return effortRows(this.#choice()).map(({ id, label, current }) => {
      const row = menuRow('ai-effort-level', () => this.#chooseEffort(id), h('span', { class: 'ai-menu-check', 'aria-hidden': 'true' }, current ? '✓' : ''), h('span', { class: 'ai-menu-label' }, label));
      row.dataset['effort'] = id;
      if (current) row.setAttribute('aria-current', 'true');
      return row;
    });
  }

  /** The rows of the open menu anew: the level, or the model with its levels, was changed elsewhere. */
  #drawEfforts(): void {
    const menu = this.#efforts;
    if (!menu) return;
    const held = menu.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset['effort'] : undefined;
    const rows = this.#effortRows();
    menu.replaceChildren(...rows);
    if (held !== undefined) (rows.find((row) => row.dataset['effort'] === held) ?? rows[0]!).focus();
  }

  #chooseEffort(effort: AiEffort | ''): void {
    this.#popover.close(true);
    this.#deps.chooseEffort(effort);
    this.settingsChanged();
  }

  // -------------------------------------------------------------- the line about access

  /** Whether the model may work in the project: the line above the input, and the empty conversation's words. */
  #setAccess(access: SideBarAccess): void {
    this.#access = access;
    this.#emptyText.textContent = emptyText(hasModel(this.#deps.choice()), access);
    const line = accessLine(access);
    const drawn = JSON.stringify(line);
    if (drawn === this.#accessDrawn) return;
    this.#accessDrawn = drawn;
    // its button may have the keyboard, and goes
    const held = this.#accessLine.contains(document.activeElement);
    clear(this.#accessLine);
    this.#accessSaid?.remove();
    this.#accessSaid = null;
    this.#accessLine.hidden = line === null;
    if (line) {
      append(this.#accessLine, line.words, line.button && ' ', line.button && this.#accessButton(line.button));
      // said once, as it comes
      append(this.#announcer, (this.#accessSaid = h('p', {}, line.words)));
    }
    if (held) this.#input.focus();
  }

  /** Open Settings, or have main ask the project's question. */
  #accessButton({ label, does }: NonNullable<AccessLine['button']>): HTMLElement {
    const run = (): void => {
      if (does === 'settings') this.#deps.openSettings('assistant');
      else void this.#deps.ai.allow().then((access) => this.#setAccess(access), () => {});
    };
    return button({ class: 'ai-button ai-small', 'data-testid': 'ai-access-button', onclick: run }, label);
  }

  // -------------------------------------------------------------- the conversation

  /** Text arrives in many small pieces: it is drawn once a frame. */
  #redraw(exchange: Exchange): void {
    this.#changed.add(exchange);
    this.#frame ||= requestAnimationFrame(() => {
      this.#frame = 0;
      for (const changed of this.#changed) this.#draw(changed);
      this.#changed.clear();
      this.#keepAtEnd();
    });
    this.#drawSend();
  }

  #cleared(): void {
    this.#changed.clear();
    this.#stopClocks();
    this.#drawn.clear();
    clear(this.#list);
    clear(this.#announcer);
    this.#empty.hidden = false;
    this.#follow = true;
    this.#drawSend();
  }

  #announce(words: string): void {
    // a new element each time, so that the same words are heard again; the warning about a limit
    // that was just announced stays beside it
    this.#said?.remove();
    this.#said = h('p', {}, words);
    append(this.#announcer, this.#said);
  }

  /** The line about a limit of the plan, drawn again when its words change; said once, as it appears. */
  #drawLimit(): void {
    clearTimeout(this.#limitTimer);
    const now = Date.now();
    const { limit } = this.#conversation;
    const text = limitText(limit, now);
    if (text !== null && this.#limit.hidden) append(this.#announcer, h('p', {}, text));
    this.#limit.hidden = text === null;
    this.#limit.textContent = text ?? '';
    const next = limitChanges(limit, now);
    if (next !== null) this.#limitTimer = setTimeout(() => this.#drawLimit(), next - now + 50);
  }

  #keepAtEnd(): void {
    if (this.#follow) this.#transcript.scrollTop = this.#transcript.scrollHeight;
  }

  #drawSend(): void {
    const running = this.#conversation.running;
    const label = running ? 'Stop' : 'Send';
    if (this.#send.textContent !== label) this.#send.textContent = label;
    this.#send.title = running ? 'Stop the answer (Escape)' : 'Send (Return)';
    // styles.css's look of a default button
    this.#send.classList.toggle('primary', !running);
    // not `disabled`, which would drop the focus
    this.#send.setAttribute('aria-disabled', String(!running && !this.#input.value.trim()));
  }

  #add(exchange: Exchange): Drawn {
    // Try Again is under the last answer only
    for (const [earlier, shown] of this.#drawn) this.#drawEnd(shown, earlier);
    const seconds = h('span', { 'aria-hidden': 'true', 'data-testid': 'ai-thinking-seconds' });
    const drawn: Drawn = {
      pieces: [],
      parts: h('div'),
      thinking: h('div', { class: 'ai-thinking', 'data-testid': 'ai-thinking' }, 'Thinking…', seconds),
      seconds,
      end: h('div', { 'data-testid': 'ai-end' }),
      endKey: '',
    };
    this.#list.append(
      h(
        'div',
        { class: 'ai-exchange' },
        h('div', { class: 'ai-user', 'data-testid': 'ai-user' }, h('span', { class: 'ai-hidden' }, 'You: '), exchange.words),
        h('div', { 'data-testid': 'ai-answer' }, h('span', { class: 'ai-hidden' }, 'Answer: '), drawn.parts, drawn.thinking, drawn.end),
      ),
    );
    this.#empty.hidden = true;
    this.#drawn.set(exchange, drawn);
    return drawn;
  }

  #draw(exchange: Exchange): void {
    const drawn = this.#drawn.get(exchange) ?? this.#add(exchange);
    exchange.parts.forEach((part, i) => {
      let piece = drawn.pieces[i];
      if (!piece) {
        const element =
          part.kind === 'text' ? h('div', { class: 'ai-text' }) : part.kind === 'note' ? h('p', { class: 'ai-note', 'data-testid': 'ai-note' }) : h('div', { class: 'ai-tool', 'data-testid': 'ai-tool' });
        piece = { element, key: '', blocks: [] };
        drawn.pieces.push(piece);
        drawn.parts.append(element);
      }
      if (part.kind === 'text') this.#drawText(piece, part.text);
      // a note does not change
      else if (part.kind === 'note') piece.element.textContent = part.text;
      else this.#drawTool(piece, part);
    });
    this.#drawThinking(drawn, exchange);
    this.#drawEnd(drawn, exchange);
  }

  /** Thinking…, with its seconds after a while, counted while it shows (VoiceOver does not hear them). */
  #drawThinking(drawn: Drawn, exchange: Exchange): void {
    clearTimeout(drawn.tick);
    drawn.thinking.hidden = !exchange.thinking;
    const seconds = exchange.thinking ? thinkingSeconds(Date.now() - exchange.since) : '';
    if (drawn.seconds.textContent !== seconds) drawn.seconds.textContent = seconds;
    if (exchange.thinking) drawn.tick = setTimeout(() => this.#drawThinking(drawn, exchange), 500);
  }

  #stopClocks(): void {
    for (const drawn of this.#drawn.values()) clearTimeout(drawn.tick);
  }

  /** Only what changed is drawn again: the rest keeps its place, its buttons and a selection in it. */
  #drawText(piece: Piece, text: string): void {
    if (piece.key === text) return;
    piece.key = text;
    const blocks = parseMarkdown(text);
    this.#drawBlocks(piece.element, blocks, piece.blocks);
    piece.blocks = blocks;
  }

  /** Draws `blocks` into `element`, whose children show `was`: one element for each block. */
  #drawBlocks(element: Element, blocks: Block[], was: Block[]): void {
    blocks.forEach((block, i) => {
      const shown = element.children[i];
      const before = was[i];
      if (!shown || !before) element.append(this.#block(block));
      else if (JSON.stringify(block) === JSON.stringify(before)) return;
      else if (block.kind === 'code' && before.kind === 'code') fillCode(shown, block);
      else if (block.kind === 'list' && before.kind === 'list' && block.ordered === before.ordered) this.#drawItems(shown, block.items, before.items);
      else if (block.kind === 'table' && before.kind === 'table' && sameColumns(block, before)) drawRows(shown, block, before.rows);
      else shown.replaceWith(this.#block(block));
    });
    while (element.childElementCount > blocks.length) element.lastElementChild!.remove();
  }

  #drawItems(list: Element, items: ListItem[], was: ListItem[]): void {
    items.forEach((item, i) => {
      const shown = list.children[i];
      const before = was[i];
      if (shown && before && item.number === before.number) this.#drawBlocks(shown, item.blocks, before.blocks);
      else if (shown) shown.replaceWith(this.#item(item));
      else list.append(this.#item(item));
    });
    while (list.childElementCount > items.length) list.lastElementChild!.remove();
  }

  #item(item: ListItem): HTMLElement {
    return h('li', { value: item.number }, ...item.blocks.map((block) => this.#block(block)));
  }

  #block(block: Block): HTMLElement {
    if (block.kind === 'paragraph') return h('p', {}, ...inlineNodes(block.children));
    if (block.kind === 'heading') return h('p', { class: 'ai-heading', role: 'heading', 'aria-level': 3 }, ...inlineNodes(block.children));
    if (block.kind === 'list') return h(block.ordered ? 'ol' : 'ul', {}, ...block.items.map((item) => this.#item(item)));
    if (block.kind === 'table') return table(block);
    const copy = button({ class: 'ai-button ai-small', 'aria-label': 'Copy code', 'data-testid': 'ai-copy-code' }, 'Copy');
    const code = h('code');
    const element = h('div', { class: 'ai-code', 'data-testid': 'ai-code' }, h('div', { class: 'ai-code-bar' }, h('span', { class: 'ai-code-language' }), copy), h('pre', {}, code));
    fillCode(element, block);
    copy.addEventListener('click', () => this.#copy(copy, code.textContent ?? ''));
    return element;
  }

  #drawTool(piece: Piece, part: ToolPart): void {
    const line = toolLine(part.call, part.result, part.review);
    const key = JSON.stringify(line);
    if (piece.key === key) return;
    piece.key = key;
    clear(piece.element);
    const reason = line.title === null ? null : h('span', { class: 'ai-hidden' }, `: ${line.title}`);
    append(piece.element, h('span', { class: 'ai-tool-text', title: line.title }, line.text, reason));
    const { show } = line;
    if (!show) return;
    const name = `Show ${show.file}, ${lineRange(show.fromLine, show.toLine)}`;
    append(piece.element, button({ class: 'ai-button ai-small', 'aria-label': name, title: name, 'data-testid': 'ai-show', onclick: () => this.#deps.reveal(show.file, show.fromLine, show.toLine, show.version) }, 'Show'));
  }

  #drawEnd(drawn: Drawn, exchange: Exchange): void {
    const { outcome } = exchange;
    const retry = this.#conversation.canRetry(exchange);
    const key = JSON.stringify([outcome, retry]);
    if (drawn.endKey === key) return;
    drawn.endKey = key;
    clear(drawn.end);
    const note = outcome && endNote(outcome);
    if (!note) return;
    append(drawn.end, h('p', { class: outcome.how === 'error' ? 'ai-error' : 'ai-note' }, note));
    if (outcome.how === 'error' && outcome.command) {
      const { command } = outcome;
      const copy = button({ class: 'ai-button ai-small', 'data-testid': 'ai-copy-command' }, 'Copy Command');
      copy.addEventListener('click', () => this.#copy(copy, command));
      append(drawn.end, h('code', { class: 'ai-command', 'data-testid': 'ai-command' }, command), copy);
    }
    if (retry) append(drawn.end, button({ class: 'ai-button ai-small', 'data-testid': 'ai-retry', onclick: (e) => this.#retry((e as MouseEvent).detail === 0) }, 'Try Again'));
  }
}
