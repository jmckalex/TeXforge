/**
 * The help window's page (help.html, made by build.ts; main/help.ts opens it). No preload and
 * no API: it reads only itself. It shows one section at a time, chosen by the address's
 * fragment (`#preview`, `#zoom-and-spreads`), so the contents, the links between sections, Back
 * and Forward, and the search results are all ordinary links; and it searches the text of every
 * section, case and accents ignored, every word of the query in one paragraph.
 *
 * Keys: ⌘F (Ctrl+F) the search field, Esc out of it, ⌘[ ⌘] (Alt+← Alt+→) back and forward,
 * ⌘W (Ctrl+W) closes the window.
 */

const mac = /Mac/.test(navigator.userAgent);
const content = document.getElementById('help-content') as HTMLElement;
const search = document.getElementById('help-search') as HTMLInputElement;
const contents = document.querySelector('.contents') as HTMLElement;
const results = document.querySelector('.results') as HTMLElement;
const sections = [...document.querySelectorAll<HTMLElement>('section.topic')];

// ------------------------------------------------------------------ keys and version

document.documentElement.dataset.platform = mac ? 'mac' : 'other';
for (const k of document.querySelectorAll<HTMLElement>('kbd[data-mac]')) {
  const text = (mac ? k.dataset.mac : k.dataset.other) ?? '';
  if (text) k.textContent = text;
  else {
    // no key on this platform: leave out "(key)" after a menu path, "—" in a table
    const wrapper = k.closest('.key');
    if (wrapper) wrapper.remove();
    else k.replaceWith(Object.assign(document.createElement('span'), { className: 'none', textContent: '—' }));
  }
}
const version = new URLSearchParams(location.search).get('v');
for (const el of document.querySelectorAll<HTMLElement>('[data-version]')) if (version) el.textContent = version;

// ------------------------------------------------------------------ showing a section

let current: HTMLElement | null = null;

function show(hash: string, focusContent = false): void {
  const id = decodeURIComponent(hash.replace(/^#/, ''));
  const target = (id && document.getElementById(id)) || sections[0]!;
  const section = target.closest<HTMLElement>('section.topic') ?? sections[0]!;
  if (section !== current) {
    for (const s of sections) s.hidden = s !== section;
    current = section;
    document.title = `${section.dataset.title} — TeXforge Help`;
    for (const li of contents.querySelectorAll<HTMLElement>('li[data-section]')) {
      const on = li.dataset.section === section.id;
      li.classList.toggle('current', on);
      const a = li.querySelector('a.topic-link');
      if (on) a?.setAttribute('aria-current', 'page');
      else a?.removeAttribute('aria-current');
    }
  }
  if (query()) highlight(section, terms());
  if (target === section) content.scrollTop = 0;
  else {
    target.scrollIntoView({ block: 'start' });
    flash(target);
  }
  if (focusContent) content.focus({ preventScroll: true });
}

function flash(el: HTMLElement): void {
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
}

window.addEventListener('hashchange', () => show(location.hash));
// a click on the link of the place already shown does not change the address: show it again
document.addEventListener('click', (e) => {
  const a = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[href^="#"]');
  if (a && a.getAttribute('href') === location.hash) {
    e.preventDefault();
    show(location.hash);
  }
});

// ------------------------------------------------------------------ search

/**
 * Lower case, accents ignored, one character for one: positions in the result are positions in
 * the text, so the marks fall on the words found (NFKD would make "…" three characters).
 */
const fold = (s: string): string =>
  Array.from(s, (ch) => {
    const f = (ch.normalize('NFD')[0] ?? ch).toLowerCase();
    return f.length === ch.length ? f : ch;
  }).join('');

interface Block {
  el: HTMLElement;
  section: HTMLElement;
  where: string;
  text: string;
  folded: string;
}

const blocks: Block[] = [];
let n = 0;
for (const section of sections) {
  let where = section.dataset.title ?? '';
  for (const el of section.querySelectorAll<HTMLElement>('h1, h2, h3, p, li, tr, pre, aside')) {
    if (el.closest('nav.pager')) continue;
    // a paragraph inside a note is the note's
    if (el.tagName === 'P' && el.parentElement?.tagName === 'ASIDE') continue;
    if (el.tagName === 'H2' || el.tagName === 'H3') where = `${section.dataset.title} › ${el.textContent}`;
    if (!el.id) el.id = `b${++n}`;
    // a table's row: its cells apart, not run together
    const raw = el.tagName === 'TR' ? [...el.children].map((c) => c.textContent?.trim() ?? '').join(' · ') : (el.textContent ?? '');
    const text = raw.replace(/\s+/g, ' ').trim();
    if (text) blocks.push({ el, section, where, text, folded: fold(text) });
  }
}

const query = (): string => search.value.trim();
const terms = (): string[] => fold(query()).split(/\s+/).filter(Boolean);

let timer: ReturnType<typeof setTimeout> | null = null;
search.addEventListener('input', () => {
  if (timer) clearTimeout(timer);
  timer = setTimeout(runSearch, 120);
});
search.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    if (timer) {
      clearTimeout(timer);
      runSearch();
    }
    results.querySelector<HTMLAnchorElement>('a')?.click();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    search.value = '';
    runSearch();
    content.focus({ preventScroll: true });
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    results.querySelector<HTMLAnchorElement>('a')?.focus();
  }
});
results.addEventListener('keydown', (e) => {
  const links = [...results.querySelectorAll<HTMLAnchorElement>('a')];
  const i = links.indexOf(document.activeElement as HTMLAnchorElement);
  if (e.key === 'ArrowDown' && i >= 0) {
    e.preventDefault();
    links[Math.min(i + 1, links.length - 1)]?.focus();
  } else if (e.key === 'ArrowUp' && i >= 0) {
    e.preventDefault();
    if (i === 0) search.focus();
    else links[i - 1]?.focus();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    search.focus();
  }
});

const MAX_RESULTS = 80;

function runSearch(): void {
  timer = null;
  const ts = terms();
  results.textContent = '';
  if (ts.length === 0) {
    results.hidden = true;
    contents.hidden = false;
    for (const s of sections) unhighlight(s);
    return;
  }
  const found = blocks.filter((b) => ts.every((t) => b.folded.includes(t)));
  // headings and their own text first within a section, then in page order
  results.hidden = false;
  contents.hidden = true;
  const count = document.createElement('p');
  count.className = 'count';
  count.dataset.testid = 'help-result-count';
  count.textContent = found.length === 0 ? 'Nothing found.' : found.length === 1 ? 'One place.' : `${found.length > MAX_RESULTS ? `The first ${MAX_RESULTS} of ${found.length}` : found.length} places.`;
  results.append(count);
  const list = document.createElement('ol');
  for (const b of found.slice(0, MAX_RESULTS)) {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = `#${b.el.id}`;
    a.dataset.testid = 'help-result';
    const where = document.createElement('span');
    where.className = 'where';
    where.textContent = b.where;
    const snip = document.createElement('span');
    snip.className = 'snippet';
    snippet(snip, b, ts);
    a.append(where, snip);
    li.append(a);
    list.append(li);
  }
  results.append(list);
  if (current) highlight(current, ts);
}

/** The text around the first term, with the terms marked. */
function snippet(into: HTMLElement, b: Block, ts: string[]): void {
  const at = Math.max(0, b.folded.indexOf(ts[0]!));
  const start = Math.max(0, at - 40);
  const end = Math.min(b.text.length, at + 100);
  const text = `${start > 0 ? '…' : ''}${b.text.slice(start, end)}${end < b.text.length ? '…' : ''}`;
  markInto(into, text, ts);
}

function markInto(into: HTMLElement, text: string, ts: string[]): void {
  const folded = fold(text);
  const ranges: Array<[number, number]> = [];
  for (const t of ts) {
    let i = folded.indexOf(t);
    while (i >= 0) {
      ranges.push([i, i + t.length]);
      i = folded.indexOf(t, i + t.length);
    }
  }
  ranges.sort((x, y) => x[0] - y[0]);
  let pos = 0;
  for (const [s, e] of ranges) {
    if (s < pos) continue;
    into.append(text.slice(pos, s));
    const m = document.createElement('mark');
    m.textContent = text.slice(s, e);
    into.append(m);
    pos = e;
  }
  into.append(text.slice(pos));
}

function unhighlight(root: HTMLElement): void {
  for (const m of root.querySelectorAll('mark.hit')) m.replaceWith(document.createTextNode(m.textContent ?? ''));
  root.normalize();
}

/** Mark the terms in a section's text. */
function highlight(root: HTMLElement, ts: string[]): void {
  unhighlight(root);
  if (ts.length === 0) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const t = walker.currentNode as Text;
    if (t.parentElement?.closest('nav.pager')) continue;
    if (ts.some((x) => fold(t.data).includes(x))) nodes.push(t);
  }
  for (const t of nodes) {
    const span = document.createElement('span');
    markInto(span, t.data, ts);
    for (const m of span.querySelectorAll('mark')) m.classList.add('hit');
    t.replaceWith(...span.childNodes);
  }
}

// ------------------------------------------------------------------ keys

document.addEventListener('keydown', (e) => {
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyF') {
    e.preventDefault();
    search.focus();
    search.select();
  } else if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyW') {
    e.preventDefault();
    window.close();
  } else if ((mac && mod && !e.altKey && e.code === 'BracketLeft') || (!mac && e.altKey && !e.ctrlKey && e.key === 'ArrowLeft')) {
    e.preventDefault();
    history.back();
  } else if ((mac && mod && !e.altKey && e.code === 'BracketRight') || (!mac && e.altKey && !e.ctrlKey && e.key === 'ArrowRight')) {
    e.preventDefault();
    history.forward();
  }
});

show(location.hash);
