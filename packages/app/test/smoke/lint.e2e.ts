/**
 * The lint in the real application (docs/09 §7 "Lint"): typing `see \cite{x}` in a made-up paper
 * brings ChkTeX's hint, marked in the text and listed in Problems under ChkTeX; its fix from the
 * Problems row puts the `~` in one undo step; `% chktex 2` on the line hides it; `lint.chktex` off
 * takes the marks away. And the timing: keystroke to frame in a long made-up document with the
 * lint on, while its checks run, against the lint off.
 *
 * ChkTeX comes from TEXFORGE_CHKTEX_DIR, else engines/dist (where gate-chktex.sh installs it).
 * Hidden window, scratch user data.
 *
 *   npm run e2e:lint -w @texforge/app
 */

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, sleep, waitUntil } from './harness.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const chktexDir = process.env.TEXFORGE_CHKTEX_DIR || path.resolve(here, '..', '..', '..', '..', 'engines', 'dist');
if (!existsSync(path.join(chktexDir, 'chktex.wasm'))) throw new Error(`no ChkTeX in ${chktexDir}: set TEXFORGE_CHKTEX_DIR to a built module (engines/scripts/build-chktex.sh)`);

let tmp = '';
let proj = '';
let a: App;

const MAIN = String.raw`\documentclass{article}
\begin{document}
A made-up paper about tilings.

The first result is old.
\end{document}
`;

/** A long made-up document: paragraphs with a few of the mistakes ChkTeX finds in each. */
function longDocument(paragraphs: number): string {
  const out = ['\\documentclass{article}', '\\begin{document}'];
  for (let i = 1; i <= paragraphs; i++) {
    out.push(`\\section{Part ${i}}`, `Paragraph ${i} of plain running text, long enough to be a line of a paragraph,`, `with a citation \\cite{key${i}} and pages ${i}-${i + 3} of the survey... as in`, `Table \\ref{tab:${i}}, which is long enough to wrap onto a third line of text.`, '');
  }
  out.push('\\end{document}', '');
  return out.join('\n');
}

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

const lintRows = (p: Page): Promise<string[]> => p.locator('[data-testid=lint-problems] [data-testid=problem-message]').allInnerTexts();
const setSettings = (p: Page, patch: unknown): Promise<unknown> => p.evaluate((x) => (window as unknown as { texforge: { settings: { set(x: unknown): Promise<unknown> } } }).texforge.settings.set(x), patch);

async function cursorAt(p: Page, text: string, after = true): Promise<void> {
  const at = await probe(p, (ed, t: string) => ed.text().indexOf(t) + (0 as number), text);
  assert.ok(at >= 0, `“${text}” is in the text`);
  await probe(p, (ed, x: number) => ed.select(x), after ? at + text.length : at);
  await p.getByTestId('editor-text').focus();
}

async function openFile(file: string): Promise<void> {
  const p = a.page;
  if (!(await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).isVisible())) await a.clickMenu('show-files');
  await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).click();
  await waitUntil(`${file} in the editor`, async () => (await probe(p, (ed) => ed.file()).catch(() => null)) === file, 30_000);
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-lint-')));
  proj = path.join(tmp, 'paper');
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), MAIN);
  await writeFile(path.join(proj, 'long.tex'), longDocument(600));
  a = await App.launch({ userData: path.join(tmp, 'user-data'), warmFormats: true, settings: { editor: { autosave: 'off', wrap: { mode: 'soft' } } }, env: { TEXFORGE_CHKTEX_DIR: chktexDir } });
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('typing see \\cite{x} brings the hint, marked and listed apart; its fix is one undo step', async () => {
  const p = a.page;
  await cursorAt(p, 'The first result is old.');
  await p.keyboard.type(' We see \\cite{x}');
  const mark = p.locator('.cm-lintRange-hint.tf-lint');
  await waitUntil('the hint', async () => (await mark.count()) > 0, 15_000);
  await a.clickMenu('show-problems');
  await waitUntil('the ChkTeX row', async () => (await lintRows(p)).some((r) => /Non-breaking space .*\(ChkTeX 2\)/.test(r)), 10_000);
  assert.match(await p.getByTestId('lint-group').innerText(), /ChkTeX \(1\)/);
  // TeX's own problems are counted on the tab; ChkTeX's hints are not
  assert.doesNotMatch(await p.locator('[data-testid=lint-problems] .problem').first().getAttribute('class') ?? '', /error|warning/);
  const before = await probe(p, (ed) => ed.text());
  await p.locator('[data-testid=lint-problems] [data-testid=problem]', { hasText: 'ChkTeX 2' }).getByTestId('problem-fix').click();
  await waitUntil('the ~ put in', async () => (await probe(p, (ed) => ed.text())).includes('We see~\\cite{x}'));
  await waitUntil('the hint gone', async () => (await mark.count()) === 0 && (await lintRows(p)).length === 0, 10_000);
  await p.getByTestId('editor-text').focus();
  await p.keyboard.press('Meta+z');
  await waitUntil('undone in one step', async () => (await probe(p, (ed) => ed.text())) === before);
  await waitUntil('the hint back', async () => (await mark.count()) > 0, 15_000);
});

test('a fix from the mark’s tooltip', async () => {
  const p = a.page;
  const before = await probe(p, (ed) => ed.text());
  const mark = p.locator('.cm-lintRange-hint.tf-lint').first();
  await mark.scrollIntoViewIfNeeded();
  await mark.hover();
  const button = p.locator('.cm-tooltip-lint .cm-diagnosticAction', { hasText: 'Replace the space with ~' });
  await waitUntil('the tooltip', async () => (await button.count()) > 0, 10_000);
  await button.first().click();
  await waitUntil('the ~ put in', async () => (await probe(p, (ed) => ed.text())).includes('We see~\\cite{x}'));
  await p.getByTestId('editor-text').focus();
  await p.keyboard.press('Meta+z');
  await waitUntil('undone in one step', async () => (await probe(p, (ed) => ed.text())) === before);
});

test('% chktex 2 on the line hides the hint; lint.chktex off takes every mark away', async () => {
  const p = a.page;
  const mark = p.locator('.cm-lintRange-hint.tf-lint');
  await waitUntil('the hint', async () => (await mark.count()) > 0, 15_000);
  await cursorAt(p, 'We see \\cite{x}');
  await p.keyboard.type(' % chktex 2');
  await waitUntil('the hint hidden', async () => (await mark.count()) === 0 && (await lintRows(p)).length === 0, 15_000);
  assert.equal(await p.getByTestId('lint-group').count(), 0);
  // another one on a line of its own, then the setting
  await cursorAt(p, 'A made-up paper about tilings.');
  await p.keyboard.type(' Pages 3-5.');
  await waitUntil('the dash hint', async () => (await lintRows(p)).some((r) => /\(ChkTeX 8\)/.test(r)), 15_000);
  await setSettings(p, { lint: { chktex: false } });
  await waitUntil('no marks, no rows', async () => (await mark.count()) === 0 && (await lintRows(p)).length === 0, 10_000);
  await setSettings(p, { lint: { chktex: true, warnings: '-8' } });
  await sleep(1500);
  assert.equal((await lintRows(p)).filter((r) => /\(ChkTeX 8\)/.test(r)).length, 0, 'warning 8 left out by the settings');
  await setSettings(p, { lint: { chktex: true, warnings: '' } });
  await waitUntil('the dash hint again', async () => (await lintRows(p)).some((r) => /\(ChkTeX 8\)/.test(r)), 15_000);
});

test('timing: keystroke to frame in a long document, the lint on (checks running) and off', async () => {
  const p = a.page;
  await openFile('long.tex');
  await waitUntil('the long document checked', async () => (await probe(p, (ed) => ed.lint().current)) && (await p.locator('.cm-lintRange-hint.tf-lint').count()) > 0, 30_000);
  await p.getByTestId('editor-text').evaluate((el) => {
    const w = window as unknown as { __k: number[] };
    w.__k = [];
    el.addEventListener('keydown', (e) => {
      const t0 = e.timeStamp;
      requestAnimationFrame(() => w.__k.push(performance.now() - t0));
    }, { capture: true });
  });
  // bursts of typing with pauses long enough for a check to start and its marks to come back
  // while the next burst is typed
  const measure = async (line: string): Promise<number[]> => {
    await cursorAt(p, line);
    await p.evaluate(() => void ((window as unknown as { __k: number[] }).__k.length = 0));
    for (let burst = 0; burst < 8; burst++) {
      for (const k of ' and more') {
        await p.keyboard.type(k);
        await sleep(60);
      }
      await sleep(burst % 2 === 0 ? 560 : 700);
    }
    await sleep(300);
    return p.evaluate(() => (window as unknown as { __k: number[] }).__k.slice());
  };
  const stats = (xs: number[]): string => {
    const s = [...xs].sort((x, y) => x - y);
    const q = (f: number): number => s[Math.min(s.length - 1, Math.floor(f * s.length))]!;
    return `median ${q(0.5).toFixed(1)} ms, p95 ${q(0.95).toFixed(1)} ms, worst ${s[s.length - 1]!.toFixed(1)} ms (${s.length} keys)`;
  };
  const before = (await probe(p, (ed) => ed.lint().timings)).length;
  const on = await measure('Paragraph 300 of plain running text, long enough to be a line of a paragraph,');
  const checks = (await probe(p, (ed) => ed.lint().timings)).slice(before);
  await setSettings(p, { lint: { chktex: false } });
  await waitUntil('the lint off', async () => (await p.locator('.cm-lintRange-hint.tf-lint').count()) === 0, 10_000);
  const off = await measure('Paragraph 302 of plain running text, long enough to be a line of a paragraph,');
  await setSettings(p, { lint: { chktex: true } });
  const ms = checks.map((c) => c.ms).sort((x, y) => x - y);
  const total = checks.map((c) => c.total).sort((x, y) => x - y);
  console.log(`[timing] long.tex: ${(await probe(p, (ed) => ed.text())).split('\n').length} lines`);
  console.log(`[timing] keystroke to frame, lint on: ${stats(on)}`);
  console.log(`[timing] keystroke to frame, lint off: ${stats(off)}`);
  console.log(`[timing] checks while typing: ${checks.length}, ChkTeX in main ${ms[Math.floor(ms.length / 2)] ?? 0} ms (median), round trip ${Math.round(total[Math.floor(total.length / 2)] ?? 0)} ms (median)`);
  assert.ok(checks.length >= 4, `the lint checked while typing (${checks.length} checks)`);
  assert.ok(on.length >= 60 && off.length >= 60);
});
