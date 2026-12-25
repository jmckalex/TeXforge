/**
 * The help (Help → TeXforge Help, main/help.ts) is one page, out/renderer/help.html, made here at
 * build time from the sections in src/help/content/ (one Markdown file each, in the order of
 * their numbers: `03-editor.md` is the section `#editor`). bin/build.ts calls `writeHelp`; the
 * page's script (page.ts) shows one section at a time and searches them all.
 *
 * Runs in Node (the build, and vitest): no DOM, no Electron.
 */

import { readFileSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { escapeHtml, HELP_IMAGES, inline, markdownToHtml, type Heading, type MarkdownContext } from './markdown.ts';
import { generated, menuKeys } from './tables.ts';
import { TABLE_EDITOR, TIKZ_EDITOR } from '../shared/features.ts';

export const HELP_DIR = path.dirname(fileURLToPath(import.meta.url));
export const CONTENT_DIR = path.join(HELP_DIR, 'content');
/**
 * The screenshots, `<name>-light.png` and `<name>-dark.png`, taken at twice their size by
 * test/smoke/help-screenshots.ts (`npm run help:screenshots -w @texforge/app`).
 */
export const IMAGES_DIR = path.join(HELP_DIR, 'images');

/** The TikZ picture editor's chapter (0601-tikz-pictures to 0616-tikz-troubleshooting). */
const TIKZ_PAGES = [
  '0601-tikz-pictures.md',
  '0602-tikz-tutorial.md',
  '0603-tikz-window.md',
  '0604-tikz-tools.md',
  '0605-tikz-handles.md',
  '0606-tikz-inspector.md',
  '0607-tikz-arrange.md',
  '0608-tikz-loops.md',
  '06085-tikz-pgfplots.md',
  '06086-tikz-cd.md',
  '0609-tikz-inline.md',
  '0610-tikz-beamer.md',
  '0611-tikz-libraries.md',
  '0612-tikz-code.md',
  '0613-tikz-editable.md',
  '0614-tikz-speed.md',
  '0615-tikz-keys.md',
  '0616-tikz-troubleshooting.md',
];

/** The pages of a feature held back from this release (shared/features.ts): left out of the help. */
export const HELD_BACK_PAGES: readonly string[] = [...(TABLE_EDITOR ? [] : ['05-tables.md', '0501-table-window.md']), ...(TIKZ_EDITOR ? [] : TIKZ_PAGES)];

/** The help's markers of a feature's passages (`forRelease`), each with its switch in shared/features.ts. */
export const RELEASE_MARKERS = { 'table-editor': TABLE_EDITOR, 'tikz-editor': TIKZ_EDITOR } as const;
export type ReleaseMarker = keyof typeof RELEASE_MARKERS;

/**
 * A page's text as this release has it. Where a feature held back changes the words of a page
 * that stays, both versions are written, each marker on a line of its own, the feature named by
 * its marker (`RELEASE_MARKERS`: table-editor, tikz-editor):
 *
 *     <!-- tikz-editor -->
 *     the words with the feature
 *     <!-- else -->
 *     the words without it (optional)
 *     <!-- /tikz-editor -->
 *
 * A block is closed by its own name, and blocks do not nest.
 */
export function forRelease(src: string, file: string, on: Readonly<Record<ReleaseMarker, boolean>> = RELEASE_MARKERS): string {
  const out: string[] = [];
  let open: ReleaseMarker | null = null;
  let part: 'with' | 'without' | null = null;
  const names = Object.keys(RELEASE_MARKERS) as ReleaseMarker[];
  src.split('\n').forEach((line, i) => {
    const marker = line.trim();
    const opens = names.find((n) => marker === `<!-- ${n} -->`);
    const closes = names.find((n) => marker === `<!-- /${n} -->`);
    if (opens || closes || marker === '<!-- else -->') {
      const fits = opens ? part === null : closes ? part !== null && closes === open : part === 'with';
      if (!fits) throw new Error(`help: ${file}:${i + 1}: ${marker} out of place`);
      part = opens ? 'with' : closes ? null : 'without';
      open = opens ?? (closes ? null : open);
      return;
    }
    if (part === null || (part === 'with') === on[open!]) out.push(line);
  });
  if (open !== null) throw new Error(`help: ${file}: <!-- ${open} --> not closed`);
  return out.join('\n');
}

/** A PNG's width and height in pixels, from its IHDR chunk; null if it is not a PNG. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || sig.some((b, i) => bytes[i] !== b)) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

/** A screenshot's size in CSS pixels, if both its images are there. */
function screenshotSize(dir: string, name: string): { width: number; height: number } | null {
  try {
    const light = pngSize(readFileSync(path.join(dir, `${name}-light.png`)));
    const dark = pngSize(readFileSync(path.join(dir, `${name}-dark.png`)));
    if (!light || !dark) return null;
    return { width: Math.round(light.width / 2), height: Math.round(light.height / 2) };
  } catch {
    return null;
  }
}

/** The same policy main sends as a header (main/app-protocol.ts), for a page with no workers. */
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

export interface HelpSection {
  id: string;
  title: string;
  file: string;
  headings: Heading[];
  html: string;
}

export interface HelpBuild {
  html: string;
  sections: HelpSection[];
  /** Every `[[…]]` menu path the text names (the tests check them against the menus). */
  menuPaths: string[];
  /** Every screenshot the text shows, by name. */
  screenshots: string[];
}

/** Build the page from the sections in `dir`. */
export async function buildHelp(dir: string = CONTENT_DIR, images: string = IMAGES_DIR): Promise<HelpBuild> {
  const files = (await readdir(dir)).filter((f) => /^\d+-[a-z0-9-]+\.md$/.test(f) && !HELD_BACK_PAGES.includes(f)).sort();
  const keys = menuKeys();
  const used = new Set<string>();
  const menuPaths: string[] = [];
  const screenshots: string[] = [];
  const sections: HelpSection[] = [];
  for (const file of files) {
    const id = file.replace(/^\d+-/, '').replace(/\.md$/, '');
    const src = forRelease(await readFile(path.join(dir, file), 'utf8'), file);
    const ctx: MarkdownContext = { menuKey: (p) => keys.get(p) ?? null, menuPaths, usedIds: used, idPrefix: id, screenshots, screenshot: (n) => screenshotSize(images, n) };
    ctx.generated = (name) => generated(name, ctx);
    if (used.has(id)) throw new Error(`help: two sections are called ${id}`);
    used.add(id);
    const { html, headings } = markdownToHtml(src, ctx);
    const title = headings[0];
    if (!title || title.level !== 1) throw new Error(`help: ${file} must begin with a # title`);
    if (headings.filter((h) => h.level === 1).length !== 1) throw new Error(`help: ${file} has more than one # title`);
    sections.push({ id, title: title.text, file, headings: headings.slice(1), html });
  }
  if (sections.length === 0) throw new Error(`help: no sections in ${dir}`);
  const html = page(sections, { menuKey: (p) => keys.get(p) ?? null });
  // a link to a page or a heading that is not there (one held back from this release, say) stops the build
  const ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]!));
  const broken = [...new Set([...html.matchAll(/href="#([^"]*)"/g)].map((m) => m[1]!).filter((t) => !ids.has(t)))];
  if (broken.length > 0) throw new Error(`help: links to nothing: ${broken.map((t) => `#${t}`).join(', ')}`);
  return { html, sections, menuPaths, screenshots };
}

function page(sections: HelpSection[], ctx: MarkdownContext): string {
  const toc = sections
    .map((s) => {
      const subs = s.headings
        .filter((h) => h.level === 2)
        .map((h) => `<li><a href="#${h.id}">${inline(h.text, ctx)}</a></li>`)
        .join('');
      return `<li data-section="${s.id}"><a href="#${s.id}" class="topic-link">${inline(s.title, ctx)}</a>${subs ? `<ol class="subs">${subs}</ol>` : ''}</li>`;
    })
    .join('\n');
  const body = sections
    .map((s, i) => {
      const prev = sections[i - 1];
      const next = sections[i + 1];
      const pager = [
        prev ? `<a class="prev" href="#${prev.id}">← ${inline(prev.title, ctx)}</a>` : '<span></span>',
        next ? `<a class="next" href="#${next.id}">${inline(next.title, ctx)} →</a>` : '<span></span>',
      ].join('');
      // the first heading's id is the section's: the h1 keeps it, the section gets the file's
      const html = s.html.replace(/^<h1 id="[^"]*">/, '<h1>');
      return `<section class="topic" id="${s.id}" data-title="${escapeHtml(s.title)}" hidden>\n${html}\n<nav class="pager" aria-label="Sections">${pager}</nav>\n</section>`;
    })
    .join('\n');
  return `<!doctype html>
<html lang="en-GB">
  <head>
    <meta charset="utf-8" />
    <!-- Made by src/help/build.ts from src/help/content/*.md: edit those, not this. -->
    <meta http-equiv="Content-Security-Policy" content="${CSP}" />
    <meta name="color-scheme" content="light dark" />
    <title>TeXforge Help</title>
    <link rel="stylesheet" href="help.css" />
    <script type="module" src="help.js"></script>
  </head>
  <body>
    <div class="help">
      <nav class="side" aria-label="Contents">
        <div class="search">
          <input type="search" id="help-search" data-testid="help-search" placeholder="Search the help" aria-label="Search the help" autocomplete="off" spellcheck="false" />
        </div>
        <ol class="contents" data-testid="help-contents">
${toc}
        </ol>
        <div class="results" data-testid="help-results" hidden></div>
      </nav>
      <main class="content" id="help-content" tabindex="-1">
${body}
      </main>
    </div>
  </body>
</html>
`;
}

/** Write help.html, help.css and the screenshots the text shows into the renderer's output folder (bin/build.ts). */
export async function writeHelp(rendererOut: string): Promise<void> {
  const { html, screenshots } = await buildHelp();
  await writeFile(path.join(rendererOut, 'help.html'), html);
  await copyFile(path.join(HELP_DIR, 'help.css'), path.join(rendererOut, 'help.css'));
  await mkdir(path.join(rendererOut, HELP_IMAGES), { recursive: true });
  for (const name of new Set(screenshots)) {
    for (const scheme of ['light', 'dark']) await copyFile(path.join(IMAGES_DIR, `${name}-${scheme}.png`), path.join(rendererOut, HELP_IMAGES, `${name}-${scheme}.png`));
  }
}
