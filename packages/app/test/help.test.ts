/**
 * The help (src/help/): its Markdown, the page build.ts makes, and the agreement between what the
 * help says and what the code does: menu paths, keys, settings.json, .texforge.toml. The e2e test
 * (test/smoke/help.e2e.ts) checks the menu paths against the real menu and the page in its window.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { DEFAULT_SETTINGS, settingsFromWrapTable } from '@texforge/wrap';
import { buildHelp, CONTENT_DIR, forRelease, HELD_BACK_PAGES, IMAGES_DIR, pngSize, RELEASE_MARKERS, writeHelp } from '../src/help/build.ts';
import { TABLE_EDITOR, TIKZ_EDITOR } from '../src/shared/features.ts';
import { escapeHtml, HELP_IMAGES, markdownToHtml, slug, type MarkdownContext } from '../src/help/markdown.ts';
import { SETTINGS_DOC } from '../src/help/settings-doc.ts';
import { menuKeys, shortcutsHtml, valueAt } from '../src/help/tables.ts';
import { defaultUserSettings, sanitizeUserSettings } from '../src/main/settings.ts';
import { defaultProjectSettings, ENGINES, parseProjectToml } from '../src/main/project-settings.ts';
import { COMMANDS, resolveKeys, titleOf } from '../src/shared/commands/index.ts';
import { MENU_KEYS } from '../src/shared/keys.ts';

const ctx = (extra: Partial<MarkdownContext> = {}): MarkdownContext => ({ menuKey: () => null, ...extra });
const md = (src: string, extra: Partial<MarkdownContext> = {}): string => markdownToHtml(src, ctx(extra)).html;

describe('the help’s Markdown', () => {
  test('headings get ids, from the text or given', () => {
    const r = markdownToHtml('# Title\n\n## The Preview’s Toolbar\n\n### Zoom {#zoom-here}\n', ctx());
    expect(r.headings).toEqual([
      { level: 1, id: 'title', text: 'Title' },
      { level: 2, id: 'the-preview-s-toolbar', text: 'The Preview’s Toolbar' },
      { level: 3, id: 'zoom-here', text: 'Zoom' },
    ]);
    expect(r.html).toContain('<h3 id="zoom-here">Zoom</h3>');
    expect(slug('Résumé and \\cite')).toBe('resume-and-cite');
  });

  test('a made id avoids one used before; a given id used twice is an error', () => {
    const used = new Set(['zoom']);
    expect(markdownToHtml('## Zoom', ctx({ usedIds: used, idPrefix: 'preview' })).headings[0]!.id).toBe('preview-zoom');
    expect(() => markdownToHtml('## A {#x}\n\n## B {#x}', ctx())).toThrow(/used twice/);
  });

  test('paragraphs, lists with continuation lines, notes, code', () => {
    const html = md('One\ntwo.\n\n- a\n  more\n- b\n\n1. x\n2. y\n\n> A note\n> here.\n\n```\n<b>&\n```');
    expect(html).toBe(
      '<p>One two.</p>\n<ul><li>a more</li><li>b</li></ul>\n<ol><li>x</li><li>y</li></ol>\n<aside class="note"><p>A note here.</p></aside>\n<pre><code>&lt;b&gt;&amp;</code></pre>',
    );
  });

  test('tables, with escaped bars', () => {
    expect(md('| A | B |\n| --- | --- |\n| `a\\|b` | **c** |')).toBe(
      '<div class="table"><table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td><code>a|b</code></td><td><strong>c</strong></td></tr></tbody></table></div>',
    );
  });

  test('inline: code is literal, HTML is escaped, emphasis needs word edges', () => {
    expect(md('`**not** <b>` and <i>x</i> and *em* and \\section* here')).toBe(
      '<p><code>**not** &lt;b&gt;</code> and &lt;i&gt;x&lt;/i&gt; and <em>em</em> and \\section* here</p>',
    );
  });

  test('code may hold backticks, between longer runs of them', () => {
    expect(md("A quote: `` `' ``, two: ``` `` ``` and `x`")).toBe("<p>A quote: <code>`'</code>, two: <code>``</code> and <code>x</code></p>");
    expect(md('| `` `a `` | `x` |\n| --- | --- |\n| `` `ve `` | y |')).toContain('<td><code>`ve</code></td>');
    expect(md('A lone ` stays')).toBe('<p>A lone ` stays</p>');
  });

  test('strong and emphasis may hold code', () => {
    expect(md('**After `\\ref{`** and *a `b` c*')).toBe('<p><strong>After <code>\\ref{</code></strong> and <em>a <code>b</code> c</em></p>');
    expect(md('**It says *this*.** Then')).toBe('<p><strong>It says <em>this</em>.</strong> Then</p>');
  });

  test('links go to anchors or the web, nowhere else', () => {
    expect(md('[a](#zoom) [b](https://example.org/x)')).toBe(
      '<p><a href="#zoom">a</a> <a href="https://example.org/x" class="external" target="_blank" rel="noopener noreferrer">b</a></p>',
    );
    expect(() => md('[a](file:///etc/passwd)')).toThrow(/#anchor or http/);
    expect(() => md('[a](javascript:alert(1))')).toThrow(/#anchor or http/);
  });

  test('a menu path is recorded and followed by its key on each platform', () => {
    const paths: string[] = [];
    const html = md('Choose [[View → Zoom In]] or [[View → Night Preview]].', {
      menuPaths: paths,
      menuKey: (p) => (p === 'View → Zoom In' ? { mac: '⌘=', other: 'Ctrl+=' } : null),
    });
    expect(paths).toEqual(['View → Zoom In', 'View → Night Preview']);
    expect(html).toBe(
      '<p>Choose <span class="menu" data-path="View → Zoom In">View → Zoom In</span><span class="key"> (<kbd data-mac="⌘=" data-other="Ctrl+=">⌘=</kbd>)</span> or <span class="menu" data-path="View → Night Preview">View → Night Preview</span>.</p>',
    );
  });

  test('generated parts and the version', () => {
    expect(md('Before\n@generated(x)\nafter {{version}}', { generated: (n) => `<div>${n}</div>` })).toBe(
      '<p>Before</p>\n<div>x</div>\n<p>after <span data-version="">(unknown)</span></p>',
    );
    expect(() => md('@generated(x)')).toThrow(/nothing to generate/);
  });

  test('escapeHtml', () => {
    expect(escapeHtml('<a href="x">&</a>')).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;');
  });
});

describe('the help page', async () => {
  const help = await buildHelp();
  const ids = [...help.html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]!);

  test('one section per file, in order, each with a title', async () => {
    const { readdir } = await import('node:fs/promises');
    // the pages of a feature held back from this release are left out (shared/features.ts)
    const files = (await readdir(CONTENT_DIR)).filter((f) => f.endsWith('.md') && !HELD_BACK_PAGES.includes(f)).sort();
    expect(help.sections.map((s) => s.file)).toEqual(files);
    expect(help.sections[0]!.id).toBe('getting-started');
    for (const s of help.sections) expect(s.title.length).toBeGreaterThan(3);
    expect(help.sections.length).toBeGreaterThanOrEqual(12);
  });

  test('ids are unique, and every link inside the help goes somewhere', () => {
    expect(new Set(ids).size).toBe(ids.length);
    const targets = new Set(ids);
    const broken = [...help.html.matchAll(/href="#([^"]*)"/g)].map((m) => m[1]!).filter((t) => !targets.has(t));
    expect(broken).toEqual([]);
  });

  test('the page carries its policy, and no script or style of its own', () => {
    expect(help.html).toContain('http-equiv="Content-Security-Policy"');
    expect(help.html).toContain("script-src 'self'");
    expect(help.html.match(/<script\b/g)).toHaveLength(1);
    expect(help.html).toContain('<script type="module" src="help.js"></script>');
    expect(help.html).not.toMatch(/\sstyle=|\son[a-z]+=|javascript:/i);
    for (const m of help.html.matchAll(/<a href="([^"#][^"]*)"/g)) expect(m[1]).toMatch(/^https:\/\//);
  });

  test('every menu path the help names is an item of the menus', () => {
    const known = new Set<string>();
    for (const c of COMMANDS) {
      if (!c.menu || c.menuItem) continue;
      for (const t of c.toggleTitles ?? [c.title]) known.add([c.menu.menu, c.menu.submenu, t].filter(Boolean).join(' → '));
      if (c.menu.submenu) known.add(`${c.menu.menu} → ${c.menu.submenu}`);
    }
    for (const r of MENU_KEYS) known.add(r.what.replace(/\s*\(.*\)$/, ''));
    // menu.ts's own labels (items without a key, submenus, radio items), and Electron's roles
    return readFile(path.join(import.meta.dirname, '../src/main/menu.ts'), 'utf8').then((src) => {
      const labels = new Set(['About TeXforge', 'Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Select All']);
      for (const m of src.matchAll(/(?:label: |command\('[a-z-]+', |radio\('[a-z-]+', )'([^']+)'/g)) labels.add(m[1]!);
      const menus = new Set(['TeXforge', 'File', 'Edit', 'Insert', 'View', 'Typeset', 'Project', 'Scripts', 'Window', 'Help']);
      const unknown = [...new Set(help.menuPaths)].filter((p) => {
        if (known.has(p)) return false;
        const [menu, ...rest] = p.split(' → ');
        return !menus.has(menu!) || rest.length === 0 || !rest.every((l) => labels.has(l));
      });
      expect(unknown).toEqual([]);
    });
  });
});

describe('the help and the code agree', () => {
  test('the shortcut tables list every command of the registry, with its key', () => {
    const html = shortcutsHtml();
    const mac = resolveKeys(undefined, 'mac');
    for (const c of COMMANDS) {
      if (!c.menu || c.menuItem) continue;
      expect(html).toContain(`<td>${escapeHtml([c.menu.submenu, titleOf(c)].filter(Boolean).join(' → '))}</td>`);
      const k = mac.byId.get(c.id);
      if (k) expect(html).toContain(`data-mac="${escapeHtml(k.display)}`);
    }
    // menu.ts's own keys, not changeable
    expect(html).toMatch(/<tr data-fixed=""><td>Save<\/td><td><kbd data-mac="⌘S" data-other="Ctrl\+S">⌘S<\/kbd><\/td><td>no<\/td><\/tr>/);
    expect(html).not.toContain('Developer');
  });

  test('a menu path’s key is the one the menus show', () => {
    const keys = menuKeys();
    expect(keys.get('File → Save')).toEqual({ mac: '⌘S', other: 'Ctrl+S' });
    expect(keys.get('Help → TeXforge Help')).toEqual({ other: 'F1' });
    expect(keys.get('View → Next Tab')).toEqual({ mac: '⇧⌘]', other: 'Ctrl+PageDown' });
    expect(keys.get('Help → Keyboard Shortcuts')).toBeUndefined();
  });

  test('every setting is documented, and every documented setting exists', () => {
    const defaults = defaultUserSettings();
    const documented = new Map(SETTINGS_DOC.map((d) => [d.path, d]));
    const undocumented: string[] = [];
    const walk = (obj: Record<string, unknown>, prefix: string): void => {
      for (const [k, v] of Object.entries(obj)) {
        const p = prefix ? `${prefix}.${k}` : k;
        if (documented.has(p)) continue;
        if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0) walk(v as Record<string, unknown>, p);
        else undocumented.push(p);
      }
    };
    walk(defaults as unknown as Record<string, unknown>, '');
    expect(undocumented).toEqual([]);
    for (const d of SETTINGS_DOC) if (!d.optional) expect(valueAt(defaults, d.path), d.path).not.toBeUndefined();
  });

  test('the values the help gives are the values settings.json accepts', () => {
    const set = (p: string, v: unknown): Record<string, unknown> => {
      const out: Record<string, unknown> = {};
      let o = out;
      const parts = p.split('.');
      parts.slice(0, -1).forEach((k) => (o = o[k] = {} as Record<string, unknown>));
      o[parts.at(-1)!] = v;
      return out;
    };
    const accepted = (p: string, v: unknown): boolean => {
      const r = sanitizeUserSettings(set(p, v));
      return !r.problems.includes(p) && JSON.stringify(valueAt(r.settings, p)) === JSON.stringify(typeof v === 'number' ? Math.round(v * 100) / 100 : typeof v === 'string' ? v.trim() : v);
    };
    for (const d of SETTINGS_DOC) {
      const c = d.check;
      if (!c) continue;
      if ('range' in c) {
        const [lo, hi] = c.range;
        const step = Number.isInteger(lo) && Number.isInteger(hi) ? 1 : 0.01;
        expect(accepted(d.path, lo), `${d.path} = ${lo}`).toBe(true);
        expect(accepted(d.path, hi), `${d.path} = ${hi}`).toBe(true);
        expect(accepted(d.path, lo - step), `${d.path} = ${lo - step}`).toBe(false);
        expect(accepted(d.path, hi + step), `${d.path} = ${hi + step}`).toBe(false);
        expect(d.values).toContain(String(lo));
        expect(d.values.replace(/(\d)(?=(\d{3})+\b)/g, '$1')).toContain(String(hi));
      } else if ('oneOf' in c) {
        for (const v of c.oneOf) {
          expect(accepted(d.path, v), `${d.path} = ${v}`).toBe(true);
          expect(d.values).toContain(`"${v}"`);
        }
        expect(accepted(d.path, 'no-such-value'), `${d.path} refuses other values`).toBe(false);
      } else if ('text' in c) {
        const unit = c.sample ?? 'x';
        const fill = (n: number): string => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
        expect(accepted(d.path, c.sample ?? 'Menlo'), `${d.path} = ${c.sample ?? 'Menlo'}`).toBe(true);
        expect(accepted(d.path, fill(c.maxLength)), `${d.path}: ${c.maxLength} characters`).toBe(true);
        expect(accepted(d.path, fill(c.maxLength + 1)), `${d.path}: ${c.maxLength + 1} characters`).toBe(false);
        for (const ch of c.refuses) expect(accepted(d.path, `a${ch}b`), `${d.path} refuses ${ch}`).toBe(false);
        expect(accepted(d.path, 42), `${d.path} refuses a number`).toBe(false);
      } else {
        expect(accepted(d.path, true) && accepted(d.path, false), d.path).toBe(true);
        expect(accepted(d.path, 'yes'), `${d.path} refuses a string`).toBe(false);
      }
    }
  });

  test('the table of .texforge.toml keys is the keys TeXforge reads, with their values and defaults', async () => {
    const src = await readFile(path.join(CONTENT_DIR, '11-projects.md'), 'utf8');
    const rows = [...src.matchAll(/^\| `\[(project|wrap|build)\] ([a-z-]+)` \| ([^|]*) \| ([^|]*) \|/gm)].map((m) => ({ table: m[1]!, key: m[2]!, values: m[3]!, def: m[4]! }));
    expect(rows.map((r) => `${r.table}.${r.key}`).sort()).toEqual(
      ['build.bibliography', 'build.biber', 'build.index-style', 'build.shell-escape', 'project.engine', 'project.main', 'wrap.abbreviations', 'wrap.brace-indent', 'wrap.column', 'wrap.indent', 'wrap.item-indent', 'wrap.mode', 'wrap.overflow', 'wrap.protect'].sort(),
    );
    const sample = (r: (typeof rows)[number]): unknown[] => {
      const quoted = [...r.values.matchAll(/`"([^"]+)"`/g)].map((m) => m[1]!);
      if (/list/.test(r.values)) return [quoted.length > 0 ? quoted : ['x']];
      if (quoted.length > 0) return quoted;
      if (r.values === '`true`, `false`') return [true, false];
      if (/whole number/.test(r.values)) return [3];
      return ['main.tex'];
    };
    for (const r of rows) {
      for (const v of sample(r)) {
        if (r.table === 'wrap') expect(settingsFromWrapTable({ [r.key]: v }).warnings, `${r.key} = ${JSON.stringify(v)}`).toEqual([]);
        else expect(parseProjectToml(`[${r.table}]\n${r.key} = ${JSON.stringify(v)}\n`).warnings, `${r.table}.${r.key} = ${JSON.stringify(v)}`).toEqual([]);
      }
    }
    const engine = rows.find((r) => r.key === 'engine')!;
    for (const e of ENGINES) expect(engine.values).toContain(`"${e}"`);
    // defaults
    const def = (key: string): string => rows.find((r) => r.key === key)!.def;
    expect(def('mode')).toBe(`\`${JSON.stringify(DEFAULT_SETTINGS.mode)}\``);
    expect(def('column')).toBe(`\`${DEFAULT_SETTINGS.column}\``);
    expect(def('indent')).toBe(`\`${DEFAULT_SETTINGS.indent}\``);
    expect(def('overflow')).toBe(`\`${JSON.stringify(DEFAULT_SETTINGS.overflow)}\``);
    expect(def('brace-indent')).toBe(`\`${DEFAULT_SETTINGS.braceIndent}\``);
    expect(def('item-indent')).toBe(`\`${JSON.stringify(DEFAULT_SETTINGS.itemIndent)}\``);
    expect(def('bibliography')).toBe(`\`${JSON.stringify(defaultProjectSettings().build.bibliography)}\``);
    expect(def('shell-escape')).toBe(`\`${JSON.stringify(defaultProjectSettings().build.shellEscape)}\``);
    expect(def('biber')).toBe(`\`${JSON.stringify(defaultProjectSettings().build.biber)}\``);
    expect(def('index-style')).toBe('none');
    expect(defaultProjectSettings().build.indexStyle).toBeUndefined();
  });
});

describe('the screenshots', async () => {
  const help = await buildHelp();
  // the pictures only the held-back pages and passages show are left out with them (shared/features.ts):
  // named in a page's text, but not in the help this release builds
  const heldBack = new Set<string>();
  for (const page of readdirSync(CONTENT_DIR).filter((f) => f.endsWith('.md')))
    for (const m of readFileSync(path.join(CONTENT_DIR, page), 'utf8').matchAll(/!\[[^\]]*\]\(([a-z0-9-]+)\)/g)) heldBack.add(m[1]!);
  for (const name of help.screenshots) heldBack.delete(name);
  const files = (await readdir(IMAGES_DIR)).filter((f) => f.endsWith('.png') && !heldBack.has(f.replace(/-(light|dark)\.png$/, '')));

  test('a line ![Caption](name) is a figure: light and dark, its size, the caption as text', () => {
    const shots: string[] = [];
    const html = md('Before.\n![The **panel** <b>open</b>](panel)\nAfter.', { screenshot: () => ({ width: 320, height: 200 }), screenshots: shots });
    expect(html).toBe(
      '<p>Before.</p>\n<figure class="shot" data-shot="panel"><picture>' +
        `<source srcset="${HELP_IMAGES}/panel-dark.png" media="(prefers-color-scheme: dark)" />` +
        `<img src="${HELP_IMAGES}/panel-light.png" alt="The panel &lt;b&gt;open&lt;/b&gt;" width="320" height="200" loading="lazy" />` +
        '</picture><figcaption>The <strong>panel</strong> &lt;b&gt;open&lt;/b&gt;</figcaption></figure>\n<p>After.</p>',
    );
    expect(shots).toEqual(['panel']);
    expect(() => md('![Missing](nothing)', { screenshot: () => null })).toThrow(/no screenshot nothing/);
    expect(() => md('![Missing](nothing)')).toThrow(/no screenshot nothing/);
    // only on a line of its own and by a plain name: anything else is a link, and refused
    expect(() => md('See ![this](x) here.')).toThrow(/a link may go/);
    expect(() => md('![Up](../x)')).toThrow(/a link may go/);
  });

  test('pngSize reads a PNG’s header, and nothing else', () => {
    const png = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
    png.writeUInt32BE(1300, 16);
    png.writeUInt32BE(812, 20);
    expect(pngSize(png)).toEqual({ width: 1300, height: 812 });
    expect(pngSize(Buffer.from('GIF89a, not a PNG at all'))).toBeNull();
    expect(pngSize(png.subarray(0, 20))).toBeNull();
  });

  test('the help shows pictures, each in both appearances at the same size, and every picture is shown', async () => {
    expect(help.screenshots.length).toBeGreaterThanOrEqual(8);
    expect(help.html.match(/<figure class="shot"/g)?.length).toBe(help.screenshots.length);
    for (const name of help.screenshots) {
      const light = pngSize(await readFile(path.join(IMAGES_DIR, `${name}-light.png`)));
      const dark = pngSize(await readFile(path.join(IMAGES_DIR, `${name}-dark.png`)));
      expect(light, name).not.toBeNull();
      expect(dark, name).toEqual(light);
      // taken at twice the size, at most twice the column's width
      expect(light!.width, name).toBeLessThanOrEqual(1300);
    }
    const shown = new Set(help.screenshots.flatMap((n) => [`${n}-light.png`, `${n}-dark.png`]));
    expect(files.filter((f) => !shown.has(f))).toEqual([]);
  });

  test('writeHelp puts the pictures beside the page', async () => {
    const out = await mkdtemp(path.join(os.tmpdir(), 'texforge-help-'));
    try {
      await writeHelp(out);
      const copied = (await readdir(path.join(out, HELP_IMAGES))).sort();
      expect(copied).toEqual([...files].sort());
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  });
});

describe('a feature held back from the release', () => {
  test('a page keeps the words for the switch as it is, and a marker out of place is refused', () => {
    const src = 'a\n<!-- table-editor -->\nwith\n<!-- else -->\nwithout\n<!-- /table-editor -->\nb';
    expect(forRelease(src, 'x.md', { 'table-editor': true, 'tikz-editor': false })).toBe('a\nwith\nb');
    expect(forRelease(src, 'x.md', { 'table-editor': false, 'tikz-editor': true })).toBe('a\nwithout\nb');
    expect(forRelease('<!-- table-editor -->\nonly\n<!-- /table-editor -->', 'x.md', { 'table-editor': false, 'tikz-editor': true })).toBe('');
    expect(() => forRelease('<!-- else -->', 'x.md')).toThrow(/out of place/);
    expect(() => forRelease('<!-- table-editor -->\nopen', 'x.md')).toThrow(/not closed/);
  });

  test('each feature’s passages follow its own switch; a block closes by its own name and does not nest', () => {
    const src = 'a\n<!-- tikz-editor -->\npicture\n<!-- else -->\nno picture\n<!-- /tikz-editor -->\n<!-- table-editor -->\ntable\n<!-- /table-editor -->\nb';
    expect(forRelease(src, 'x.md', { 'table-editor': false, 'tikz-editor': false })).toBe('a\nno picture\nb');
    expect(forRelease(src, 'x.md', { 'table-editor': true, 'tikz-editor': false })).toBe('a\nno picture\ntable\nb');
    expect(forRelease(src, 'x.md', { 'table-editor': false, 'tikz-editor': true })).toBe('a\npicture\nb');
    expect(forRelease(src, 'x.md', { 'table-editor': true, 'tikz-editor': true })).toBe('a\npicture\ntable\nb');
    expect(() => forRelease('<!-- tikz-editor -->\nx\n<!-- /table-editor -->', 'x.md')).toThrow(/x\.md:3: <!-- \/table-editor --> out of place/);
    expect(() => forRelease('<!-- tikz-editor -->\n<!-- table-editor -->\n<!-- /table-editor -->\n<!-- /tikz-editor -->', 'x.md')).toThrow(/out of place/);
    expect(() => forRelease('<!-- tikz-editor -->\nopen', 'x.md')).toThrow(/<!-- tikz-editor --> not closed/);
    // the build's own switches
    expect(RELEASE_MARKERS).toEqual({ 'table-editor': TABLE_EDITOR, 'tikz-editor': TIKZ_EDITOR });
  });

  test('the TikZ editor’s chapter is in the help only while the editor is on, and so is every picture of it', async () => {
    const files = (await readdir(CONTENT_DIR)).filter((f) => /^\d+-tikz-[a-z0-9-]+\.md$/.test(f));
    expect(files.length).toBe(18);
    for (const f of files) expect(HELD_BACK_PAGES.includes(f), f).toBe(!TIKZ_EDITOR);
    const help = await buildHelp();
    expect(help.sections.some((s) => s.id.startsWith('tikz-'))).toBe(TIKZ_EDITOR);
    expect(help.screenshots.some((n) => n.startsWith('tikz-') || n === 'picture-window')).toBe(TIKZ_EDITOR);
    expect(/Edit Picture/.test(help.html)).toBe(TIKZ_EDITOR);
  });

  test('a link to a page or a heading the help does not have stops the build', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'texforge-help-links-'));
    try {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(path.join(dir, '01-one.md'), '# One\n\nSee [the picture window](#tikz-opening).\n');
      await expect(buildHelp(dir)).rejects.toThrow(/links to nothing: #tikz-opening/);
      await writeFile(path.join(dir, '01-one.md'), '# One\n\n<!-- tikz-editor -->\nSee [the picture window](#tikz-opening).\n<!-- else -->\nNo window.\n<!-- /tikz-editor -->\n');
      if (TIKZ_EDITOR) await expect(buildHelp(dir)).rejects.toThrow(/links to nothing/);
      else expect((await buildHelp(dir)).html).toContain('No window.');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
