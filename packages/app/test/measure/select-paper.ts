/**
 * Drags over the pages of a whole project, each compared with the text it highlighted (docs/08 §6,
 * "From a drag on the pages"): in the real app, headless, with real mouse events. Places are spread
 * over the pages by a seeded choice (a word, a phrase, some lines, over a page break; from a word's
 * edge or from inside it; forwards and back), and the reference list is tried too.
 *
 * The check is its own, apart from the matcher: the highlighted page text (letters and digits, a
 * hyphen at a line's end joined) against the selected source with its commands taken out, where
 * what a command may print (a citation, a formula, a number) matches anything. It prints counts,
 * kinds of places and times, never the text, so that it can be run on work that is not to be
 * quoted; the places that do not agree are written to the file named second, to be looked up.
 * The project is opened as it is and allowed to run programs (biber), so give it a copy.
 *
 *   node bin/build.ts && node test/measure/select-paper.ts <project folder> <report file> [drags]
 */

import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { Page } from 'playwright-core';
import { App, sleep, waitUntil } from '../smoke/harness.ts';

const [folder, report, wanted = '40'] = process.argv.slice(2);
if (!folder || !report) throw new Error('usage: node test/measure/select-paper.ts <project folder> <report file> [drags]');

let p: Page;
const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const viewer = <T>(body: string, arg?: unknown): Promise<T> =>
  p.getByTestId('viewer').evaluate(compose(`const v = el.texforgeViewer; return (async () => { ${body} })();`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const editor = <T>(body: string, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`const ed = el.texforgeEditor; ${body}`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

interface Line {
  text: string;
  /** The source line SyncTeX gives its middle: 0 none (a running head, a page number). */
  source: number;
  file: string;
}
interface Spot {
  page: number;
  line: number;
  char: number;
}

const point = (s: Spot, across: number): Promise<{ x: number; y: number }> =>
  viewer(
    `const l = (await v.controller.textOf(x.page))[x.line]; const q = l.quads; const o = 8 * x.char;
     const left = Math.min(q[o], q[o + 4]), right = Math.max(q[o + 2], q[o + 6]), top = Math.min(q[o + 1], q[o + 3]), bottom = Math.max(q[o + 5], q[o + 7]);
     const b = v.controller.layout.box(x.page), z = v.controller.layout.zoom, r = v.view.content.getBoundingClientRect();
     return { x: r.left + b.x + (left + (right - left) * x.across) * z, y: r.top + b.y + ((top + bottom) / 2) * z };`,
    { ...s, across },
  );

async function show(s: Spot, above: number): Promise<void> {
  await viewer(
    `const l = (await v.controller.textOf(x.page))[x.line]; const z = v.controller.layout.zoom;
     v.view.scroller.scrollTop = Math.max(0, v.controller.layout.box(x.page).y + l.quads[8 * x.char + 1] * z - x.above);`,
    { ...s, above },
  );
  await sleep(200);
}

/** A drag with the modifier held, the pages scrolled past the lower or upper edge to reach its end; the time from release to selection. */
async function drag(from: Spot, to: Spot, backward: boolean): Promise<number> {
  const start = await point(from, backward ? 0.7 : 0.3);
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await p.keyboard.down(modifier);
  await p.mouse.move(start.x, start.y);
  await p.mouse.down();
  const box = (await p.getByTestId('viewer-scroll').boundingBox())!;
  let end = await point(to, backward ? 0.3 : 0.7);
  if (end.y > box.y + box.height - 20 || end.y < box.y + 20) {
    const below = end.y > box.y + box.height - 20;
    await p.mouse.move(start.x, below ? box.y + box.height + 30 : box.y - 30, { steps: 3 });
    await waitUntil('scrolled to the end', async () => {
      const y = (await point(to, 0.5)).y;
      return y > box.y + 40 && y < box.y + box.height - 40;
    }, 20_000);
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 2 });
    await sleep(100);
    end = await point(to, backward ? 0.3 : 0.7);
  }
  // (a lone sign is narrower than the few pixels that make a drag of a press)
  if (Math.hypot(end.x - start.x, end.y - start.y) < 6) end = { x: start.x + (backward ? -6 : 6), y: start.y };
  await p.mouse.move(end.x, end.y, { steps: 4 });
  await p.getByTestId('editor-text').evaluate((el) => {
    const ed = (el as unknown as { texforgeEditor: { selection(): { anchor: number; head: number } } }).texforgeEditor;
    (window as unknown as { __took: Promise<number> }).__took = new Promise((resolve) => {
      addEventListener(
        'pointerup',
        () => {
          const t0 = performance.now();
          const check = (): void => {
            const s = ed.selection();
            if (s.anchor !== s.head) resolve(performance.now() - t0);
            else if (performance.now() - t0 > 4000) resolve(-1);
            else setTimeout(check, 0);
          };
          check();
        },
        { once: true, capture: true },
      );
    });
  });
  await p.mouse.up();
  await p.keyboard.up(modifier);
  return p.evaluate(() => (window as unknown as { __took: Promise<number> }).__took);
}

async function still(): Promise<void> {
  let top = await viewer<number>('return v.view.scroller.scrollTop;');
  for (let same = 0; same < 4; ) {
    await sleep(100);
    const now = await viewer<number>('return v.view.scroller.scrollTop;');
    same = now === top ? same + 1 : 0;
    top = now;
  }
}

// ---------------------------------------------------------------- the check

const letters = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\u0001]/gu, '');

/** The page text as read: a hyphen at a line's end joined, soft hyphens gone. */
const readingOf = (lines: readonly string[]): string => letters(lines.join('\n').replace(/\u00ad/g, '').replace(/[-‐]\n(?=\p{Ll})/gu, ''));

/** Selected source as it might read, `\u0001` where a command may print anything. */
function sourceAsRead(source: string): string {
  const braces = String.raw`\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}`;
  const rules: Array<[RegExp, string]> = [
    [/(?<!\\)%.*$/gm, ''],
    [new RegExp(String.raw`\\(?:label|index|vspace|hspace)\*?${braces}`, 'g'), ''],
    [new RegExp(String.raw`\\(?:[A-Za-z]*cite[A-Za-z]*|[A-Za-z]*ref|url|href)\*?(?:\[[^\]]*\])*${braces}`, 'g'), '\u0001'],
    [new RegExp(String.raw`\\footnote${braces}`, 'g'), '\u0001'],
    [/(?<!\\)\$[^$]*(?<!\\)\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]/g, '\u0001'],
    [new RegExp(String.raw`\\(?:begin|end)${braces}(?:\[[^\]]*\])?`, 'g'), '\u0001'],
    [/\\(?:item|(?:sub)*section\*?|(?:sub)?paragraph\*?|caption)(?:\[[^\]]*\])?/g, '\u0001'],
    [/\\(?:['"`^~=.]|[cvubdHkr](?![A-Za-z]))\s*\{?([A-Za-z])\}?/g, '$1'],
    [/\\(?:textit|textbf|emph|textsc|enquote|mbox|text|underline|textsuperscript|textsubscript|textup|textrm|textsf|texttt|centering|noindent|par|newline|linebreak|ldots|dots)(?![A-Za-z])\*?/g, ''],
    [/\\([%&#_$])/g, '$1'],
    [/\\\\/g, ' '],
    [/\\[A-Za-z@]+\*?/g, '\u0001'],
  ];
  return letters(rules.reduce((s, [re, to]) => s.replace(re, to), source));
}

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function agrees(page: string, source: string): 'agrees' | 'edges agree' | 'first edge differs' | 'last edge differs' | 'both edges differ' {
  const parts = source.split('\u0001').map(escaped);
  if (new RegExp(`^${parts.join('[\\s\\S]{0,400}?')}$`).test(page)) return 'agrees';
  const plain = source.replace(/\u0001/g, '');
  const first = plain.startsWith(page.slice(0, 5)) || source.startsWith('\u0001');
  const last = plain.endsWith(page.slice(-5)) || source.endsWith('\u0001');
  return first && last ? 'edges agree' : last ? 'first edge differs' : first ? 'last edge differs' : 'both edges differ';
}

/** What kind of place a source line is in. */
function kindOf(source: string[], line: number): string {
  if (line < 1) return 'no source';
  // (a line that prints nothing: TeX had read on to it, past the line that did)
  while (line > 1 && /^\s*(%.*)?$/.test(source[line - 1] ?? '')) line--;
  const open: string[] = [];
  let preamble = true;
  for (let i = 0; i < line; i++) {
    const s = source[i]!.replace(/(?<!\\)%.*$/, '');
    if (/\\begin\{document\}/.test(s)) preamble = false;
    for (const m of s.matchAll(/\\(begin|end)\{([A-Za-z*]+)\}/g)) {
      if (m[2] === 'document') continue;
      if (m[1] === 'begin') open.push(m[2]!);
      else open.splice(open.lastIndexOf(m[2]!), 1);
    }
  }
  const s = source[line - 1] ?? '';
  if (preamble || /\\maketitle/.test(s)) return 'title page or abstract';
  if (/\\printbibliography|\\bibliography\{/.test(s)) return 'reference list';
  if (/^\s*\\(?:sub)*section|^\s*\\(?:sub)?paragraph/.test(s)) return 'heading';
  if (open.some((e) => /tabular|table/.test(e))) return 'table';
  if (open.some((e) => /figure/.test(e)) || /\\caption/.test(s)) return 'figure or caption';
  if (open.some((e) => /itemize|enumerate|description|APAenumerate|APAitemize|seriate/.test(e))) return 'list';
  return 'body';
}

// ---------------------------------------------------------------- the run

/** A seeded generator (the runs can be repeated). */
let seed = 20261223;
const random = (): number => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
const below = (n: number): number => Math.floor(random() * n);

const tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-select-paper-')));
await mkdir(path.join(tmp, 'home'));
let a: App | null = null;
try {
  a = await App.launch({
    userData: path.join(tmp, 'user-data'),
    warmFormats: true,
    env: { HOME: path.join(tmp, 'home') },
    args: ['--use-mock-keychain'],
    settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } }, ui: { theme: 'light' }, savedTypesetting: { enabled: false } },
  });
  p = a.page;
  await a.answer('trust-programs', 0);
  await a.path('open-folder', path.resolve(folder));
  await a.clickMenu('open-folder');

  // typeset: every page in, none stale, nothing new for a while
  const pages = (): Promise<string> => viewer<string>('const m = v.controller.model; const all = [...Array(m.count).keys()]; return `${m.count} ${all.filter((i) => m.page(i) && !m.isStale(i)).length} ${m.epoch}`;');
  let last = '';
  let since = Date.now();
  const started = Date.now();
  for (;;) {
    const allow = p.locator('[data-testid="notice"] button', { hasText: /Allow/ });
    if (await allow.count()) await allow.first().click().catch(() => undefined);
    const phase = await p.getByTestId('status-phase').getAttribute('data-phase').catch(() => null);
    const now = `${await pages().catch(() => '0 0 0')} ${phase}`;
    if (now !== last) [last, since] = [now, Date.now()];
    const [count, held] = now.split(' ').map(Number);
    if (count! > 0 && held === count && phase === 'settled' && Date.now() - since > 15_000) break;
    if (Date.now() - started > 600_000) throw new Error(`not typeset after 10 minutes: ${now}`);
    await sleep(500);
  }
  const count = await viewer<number>('return v.controller.model.count;');
  const text = await editor<string>('return ed.text();');
  const main = await editor<string>('return ed.file();');
  const source = text.split('\n');
  await editor('ed.select(0);');
  await still();

  // every page's lines with the source line of each
  const all: Line[][] = [];
  for (let i = 0; i < count; i++) {
    all.push(
      await viewer<Line[]>(
        `const lines = (await v.controller.textOf(x)) ?? [];
         return lines.map((l) => { const s = v.controller.sourceAt(x, (l.bbox[0] + l.bbox[2]) / 2, (l.bbox[1] + l.bbox[3]) / 2); return { text: l.text, source: s ? s.line : 0, file: s ? s.file : '' }; });`,
        i,
      ),
    );
  }
  const unresolved = all.flat().filter((l) => /\[\?|\?\]|\(\?\)|\?\?/.test(l.text)).length;
  console.log(`${path.basename(main)}: ${count} pages, ${source.length} source lines, ${all.flat().length} page lines, ${unresolved} of them with an unresolved reference`);

  const flat: Spot[] = all.flatMap((lines, page) => lines.map((_, line) => ({ page, line, char: 0 })));
  const at = (s: Spot): Line => all[s.page]![s.line]!;
  const listed = (s: Spot): boolean => kindOf(source, at(s).source) === 'reference list';
  const usable = (s: Spot): boolean => at(s).source > 0 && at(s).file === main && !listed(s) && /\p{L}{2,}.*\s.*\p{L}{2,}/u.test(at(s).text);
  const words = (t: string): Array<[number, number]> => [...t.matchAll(/\S+/g)].map((m) => [m.index, m.index + m[0].length - 1]);

  const body = flat.filter(usable);
  const total = Number(wanted);
  const results: Array<{ kind: string; size: string; outcome: string; took: number; note: string }> = [];
  const detail: string[] = [];
  for (let k = 0; k < total && body.length; k++) {
    // spread over the document: the k-th share of its lines
    const slot = body.slice(Math.floor((k * body.length) / total), Math.floor(((k + 1) * body.length) / total));
    const line = slot[below(slot.length)] ?? body[below(body.length)]!;
    const ws = words(at(line).text);
    const w = below(ws.length);
    const from: Spot = { ...line, char: random() < 0.7 ? ws[w]![0] : ws[w]![0] + below(ws[w]![1] - ws[w]![0] + 1) };
    const size = ['word', 'phrase', 'lines', 'lines'][below(4)]!;
    let to: Spot | null = null;
    const index = flat.findIndex((s) => s.page === line.page && s.line === line.line);
    if (size === 'word') to = { ...line, char: ws[w]![1] };
    else {
      const ahead = size === 'phrase' ? below(2) : k % 9 === 4 ? 40 : 1 + below(4);
      let j = index;
      // (the lines after, those without a source passed; far ahead reaches over a page break)
      for (let n = 0; n < ahead && j + 1 < flat.length; ) {
        j++;
        if (usable(flat[j]!)) n++;
        else if (listed(flat[j]!)) break;
        if (k % 9 === 4 && flat[j]!.page > line.page && usable(flat[j]!)) break;
      }
      while (j > index && !usable(flat[j]!)) j--;
      const there = flat[j]!;
      const tw = words(at(there).text);
      let e = tw[size === 'phrase' && j === index ? Math.min(tw.length - 1, w + 2 + below(6)) : below(tw.length)]!;
      if (j === index && e[1] <= from.char) e = tw[tw.length - 1]!;
      to = { ...there, char: random() < 0.7 ? e[1] : e[0] + below(e[1] - e[0] + 1) };
    }
    // (a drag, not a click: the pointer has to move)
    if (to.page === from.page && to.line === from.line && to.char - from.char < 2) to = { ...to, char: Math.min(at(to).text.length - 1, from.char + 2) };
    const backward = random() < 0.25;
    const [a0, a1] = [from, to];

    await p.getByTestId('editor-text').click();
    await editor('ed.select(0);');
    await still();
    await show(backward ? a1 : a0, 160);
    await editor('window.__said = document.querySelector(\'[data-testid="status-message"]\')?.textContent ?? \'\';');
    const took = await drag(backward ? a1 : a0, backward ? a0 : a1, backward).catch((e: unknown) => {
      detail.push(`#${k} drag failed: ${String(e)}`);
      return -2;
    });
    await sleep(120);
    const got = await editor<{ text: string; anchor: number; head: number }>('const s = ed.selection(); return { text: ed.text().slice(Math.min(s.anchor, s.head), Math.max(s.anchor, s.head)), ...s };');
    const said = await p.evaluate(() => document.querySelector('[data-testid="status-message"]')?.textContent ?? '');

    // the highlighted page text: the lines from one end to the other that have a source
    const span: string[] = [];
    const i0 = flat.findIndex((s) => s.page === a0.page && s.line === a0.line);
    const i1 = flat.findIndex((s) => s.page === a1.page && s.line === a1.line);
    for (let i = i0; i <= i1; i++) {
      const l = at(flat[i]!);
      if (l.source === 0 && i !== i0 && i !== i1) continue;
      span.push(l.text.slice(i === i0 ? a0.char : 0, i === i1 ? a1.char + 1 : undefined));
    }
    const page = readingOf(span);
    const kinds = [...new Set([kindOf(source, at(a0).source), kindOf(source, at(a1).source)])].join(' to ');
    const over = a0.page !== a1.page ? ', over a page break' : '';
    let outcome: string;
    if (got.anchor === got.head) outcome = 'nothing selected';
    else if (/Whole lines/.test(said)) outcome = 'whole lines';
    else outcome = agrees(page, sourceAsRead(got.text));
    if (got.anchor !== got.head && backward !== got.head < got.anchor) outcome += ', cursor at the wrong end';
    results.push({ kind: kinds + over, size, outcome, took, note: said });
    if (outcome !== 'agrees') detail.push(`#${k} ${outcome} [${kinds}${over}, ${size}${backward ? ', backwards' : ''}] page ${a0.page + 1}, source line ${at(a0).source}: ${span.join('').length} characters highlighted, ${got.text.length} selected`);
    console.log(`#${k} page ${a0.page + 1} ${size}${backward ? ' back' : ''} [${kinds}${over}]: ${outcome}, ${span.join('').length} characters highlighted, ${got.text.length} selected, ${took.toFixed(0)} ms${said ? `, status: ${said}` : ''}`);
  }

  // the reference list: what a Command-click there does (the line, or the link followed), and nothing selected
  const refs = flat.filter((s) => listed(s) && /\p{L}{3,}/u.test(at(s).text));
  const app = a;
  const there = async (start: Spot, act: () => Promise<unknown>): Promise<string> => {
    await p.getByTestId('editor-text').click();
    await editor('ed.select(0);');
    await still();
    await show(start, 160);
    const [mark, asked] = [await app.logLength(), (await app.prompts()).length];
    await act();
    await sleep(700);
    const got = await editor<{ anchor: number; head: number; line: number }>('const s = ed.selection(); return { ...s, line: ed.line() };');
    const inverse = (await app.log(mark)).filter((r) => r.dir === 'out' && r.type === 'inverse').length;
    const links = (await app.prompts()).slice(asked).filter((q) => q.purpose === 'link').length;
    return `${got.anchor === got.head ? 'nothing selected' : 'SOMETHING SELECTED'}, cursor on line ${got.line} (${kindOf(source, got.line)}), ${inverse} inverse request, ${links} link question`;
  };
  for (let k = 0; k < 3 && refs.length; k++) {
    const line = refs[Math.floor(((k + 0.5) * refs.length) / 3)]!;
    const ws = words(at(line).text);
    const start = { ...line, char: ws[0]![0] };
    const clicked = await there(start, async () => {
      const xy = await point(start, 0.3);
      await p.keyboard.down(process.platform === 'darwin' ? 'Meta' : 'Control');
      await p.mouse.click(xy.x, xy.y);
      await p.keyboard.up(process.platform === 'darwin' ? 'Meta' : 'Control');
    });
    const dragged = await there(start, () => drag(start, { ...line, char: ws[Math.min(2, ws.length - 1)]![1] }, false));
    console.log(`reference list, page ${line.page + 1}: a drag does ${dragged === clicked ? 'what a click does' : `OTHERWISE than a click (${clicked})`}: ${dragged}`);
  }

  const by = new Map<string, number>();
  for (const r of results) by.set(r.outcome, (by.get(r.outcome) ?? 0) + 1);
  const times = results.map((r) => r.took).filter((t) => t >= 0).sort((x, y) => x - y);
  console.log(`\n${results.length} drags: ${[...by].map(([o, n]) => `${n} ${o}`).join(', ')}`);
  console.log(`release to selection: median ${times[times.length >> 1]?.toFixed(0)} ms, 90th ${times[Math.floor(times.length * 0.9)]?.toFixed(0)} ms, longest ${times.at(-1)?.toFixed(0)} ms (first ${results[0]?.took.toFixed(0)} ms)`);
  await writeFile(report, `${detail.join('\n\n')}\n`);
} finally {
  await a?.close();
  await rm(tmp, { recursive: true, force: true });
}
