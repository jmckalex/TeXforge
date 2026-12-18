/**
 * The small Markdown the help is written in (src/help/content/*.md), turned into HTML at build
 * time (bin/build.ts → src/help/build.ts). Only what the help uses:
 *
 *   # Title {#id}  ## Heading {#id}  ### Heading        headings (an id is made from the text if none is given)
 *   paragraphs, `- ` and `1. ` lists (continuation lines indented), > notes, ``` code ```
 *   | tables | with | a separator row |
 *   `code` (``` `` a`b `` ``` holds a backtick)  **strong**  *emphasis*  [text](#anchor)  [text](https://…)
 *   [[View → Zoom In]]                               a menu path, followed by its key if it has one
 *   {{version}}                                      the running version (main gives it to the page)
 *   @generated(name)                                 on a line of its own: a table made from the code (tables.ts)
 *   ![Caption](name)                                 on a line of its own: a screenshot, light and dark
 *                                                    (src/help/images/name-light.png, name-dark.png), with its caption
 *
 * Everything else is text: all HTML is escaped, so the help can carry no markup, script or
 * style of its own beyond what this file writes (the page's CSP allows no inline style anyway).
 */

export interface Heading {
  level: 1 | 2 | 3;
  id: string;
  text: string;
}

/** What a menu path's key is, on each platform, or null if it has none (tables.ts `menuKeys`). */
export type MenuKeyLookup = (path: string) => { mac?: string; other?: string } | null;

export interface MarkdownContext {
  menuKey: MenuKeyLookup;
  /** Every `[[…]]` menu path met, for the tests. */
  menuPaths?: string[];
  /** Ids already used in the page (headings of other sections): a made id avoids them. */
  usedIds?: Set<string>;
  /** Prefix for made ids that would collide. */
  idPrefix?: string;
  /** HTML for a line `@generated(name)` (tables.ts): put in as it is. */
  generated?: (name: string) => string;
  /**
   * A screenshot's size in CSS pixels (half its light image's pixels: they are taken at twice the
   * size), or null when it has no images; the build throws on null.
   */
  screenshot?: (name: string) => { width: number; height: number } | null;
  /** Every screenshot named, for the tests. */
  screenshots?: string[];
}

/** Where the build puts the screenshots, beside help.html. */
export const HELP_IMAGES = 'help-images';

export interface MarkdownResult {
  html: string;
  headings: Heading[];
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
export const escapeHtml = (s: string): string => s.replace(/[&<>"]/g, (c) => ESC[c]!);

/** A heading's text as an id: lower case, letters and digits, hyphens between words. */
export function slug(text: string): string {
  return (
    text
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/\\/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'section'
  );
}

/** Inline Markdown of one line or paragraph. */
export function inline(src: string, ctx: MarkdownContext): string {
  // code spans first: nothing inside them is markup, but markup may hold them (**After `\ref{`**)
  const codes: string[] = [];
  const masked = codeSpans(src.replace(/\u0000/g, ''), (c) => {
    codes.push(`<code>${escapeHtml(c)}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  return inlineText(masked, ctx).replace(/\u0000(\d+)\u0000/g, (_m, i: string) => codes[Number(i)]!);
}

/**
 * Code spans as CommonMark has them: a run of backticks to the next run of as many, so that two
 * hold a backtick (`` `` `' `` `` is the code `` `' ``); one space at each end is taken off.
 */
function codeSpans(src: string, code: (text: string) => string): string {
  let out = '';
  let i = 0;
  const run = (at: number): number => {
    let n = 0;
    while (src[at + n] === '`') n++;
    return n;
  };
  while (i < src.length) {
    if (src[i] !== '`') {
      out += src[i++];
      continue;
    }
    const n = run(i);
    let close = -1;
    for (let j = i + n; j < src.length; ) {
      const m = run(j);
      if (m === 0) j++;
      else if (m === n) {
        close = j;
        break;
      } else j += m;
    }
    if (close < 0) {
      out += src.slice(i, i + n);
      i += n;
      continue;
    }
    let c = src.slice(i + n, close);
    if (c.length > 2 && c.startsWith(' ') && c.endsWith(' ') && c.trim() !== '') c = c.slice(1, -1);
    out += code(c);
    i = close + n;
  }
  return out;
}

function inlineText(src: string, ctx: MarkdownContext): string {
  let s = escapeHtml(src);
  // the running version, which main gives the page (page.ts fills it in)
  s = s.replace(/\{\{version\}\}/g, '<span data-version="">(unknown)</span>');
  s = s.replace(/\[\[([^\]]+)\]\]/g, (_m, raw: string) => menuPath(raw.trim(), ctx));
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, text: string, href: string) => {
    if (/^https?:\/\//.test(href)) return `<a href="${href}" class="external" target="_blank" rel="noopener noreferrer">${text}</a>`;
    if (href.startsWith('#')) return `<a href="${href}">${text}</a>`;
    throw new Error(`help: a link may go to #anchor or http(s) only: ${href}`);
  });
  s = s.replace(/\*\*((?:[^*]|\*(?!\*))+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s(“‘"])\*(\S(?:[^*]*?\S)?)\*(?=$|[\s).,;:!?’”"])/g, '$1<em>$2</em>');
  return s;
}

function menuPath(path: string, ctx: MarkdownContext): string {
  // stored as written (escaped text is what the page shows and the e2e test compares)
  const plain = path.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
  ctx.menuPaths?.push(plain);
  const key = ctx.menuKey(plain);
  const span = `<span class="menu" data-path="${escapeHtml(plain)}">${escapeHtml(plain)}</span>`;
  if (!key || (!key.mac && !key.other)) return span;
  return `${span}<span class="key"> (${kbd(key)})</span>`;
}

/** A key for both platforms; the page shows the one it runs on (page.ts). */
export function kbd(key: { mac?: string; other?: string }): string {
  const mac = key.mac ?? '';
  const other = key.other ?? '';
  return `<kbd data-mac="${escapeHtml(mac)}" data-other="${escapeHtml(other)}">${escapeHtml(mac || other)}</kbd>`;
}

/** A whole document. */
export function markdownToHtml(src: string, ctx: MarkdownContext): MarkdownResult {
  const lines = src.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '').split('\n');
  const out: string[] = [];
  const headings: Heading[] = [];
  const used = ctx.usedIds ?? new Set<string>();
  let i = 0;

  const makeId = (text: string, explicit: string | undefined): string => {
    let id = explicit ?? slug(text);
    if (explicit === undefined && used.has(id) && ctx.idPrefix) id = `${ctx.idPrefix}-${id}`;
    if (used.has(id)) {
      if (explicit !== undefined) throw new Error(`help: the id #${id} is used twice`);
      let n = 2;
      while (used.has(`${id}-${n}`)) n++;
      id = `${id}-${n}`;
    }
    used.add(id);
    return id;
  };

  const isBlank = (l: string | undefined): boolean => l === undefined || l.trim() === '';
  const startsBlock = (l: string): boolean => /^(#{1,3}\s|```|>\s?|\||@generated\(|!\[)/.test(l) || /^(\s*)(-|\d+\.)\s/.test(l);

  while (i < lines.length) {
    const line = lines[i]!;
    if (isBlank(line)) {
      i++;
      continue;
    }

    const gen = /^@generated\(([a-z-]+)\)\s*$/.exec(line);
    if (gen) {
      if (!ctx.generated) throw new Error(`help: @generated(${gen[1]}) with nothing to generate it`);
      out.push(ctx.generated(gen[1]!));
      i++;
      continue;
    }

    const shot = /^!\[([^\]]+)\]\(([a-z0-9-]+)\)\s*$/.exec(line);
    if (shot) {
      const [, caption, name] = shot as unknown as [string, string, string];
      const size = ctx.screenshot?.(name) ?? null;
      if (!size) throw new Error(`help: no screenshot ${name} (src/help/images/${name}-light.png and -dark.png)`);
      ctx.screenshots?.push(name);
      const alt = escapeHtml(caption.replace(/[`*[\]]/g, ''));
      out.push(
        `<figure class="shot" data-shot="${name}"><picture>` +
          `<source srcset="${HELP_IMAGES}/${name}-dark.png" media="(prefers-color-scheme: dark)" />` +
          `<img src="${HELP_IMAGES}/${name}-light.png" alt="${alt}" width="${size.width}" height="${size.height}" loading="lazy" />` +
          `</picture><figcaption>${inline(caption, ctx)}</figcaption></figure>`,
      );
      i++;
      continue;
    }

    const h = /^(#{1,3})\s+(.*?)(?:\s+\{#([a-z0-9-]+)\})?\s*$/.exec(line);
    if (h) {
      const level = h[1]!.length as 1 | 2 | 3;
      const text = h[2]!;
      const id = makeId(text, h[3]);
      headings.push({ level, id, text });
      out.push(`<h${level} id="${id}">${inline(text, ctx)}</h${level}>`);
      i++;
      continue;
    }

    if (line.startsWith('```')) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith('```')) body.push(lines[i++]!);
      i++;
      out.push(`<pre><code>${escapeHtml(body.join('\n'))}</code></pre>`);
      continue;
    }

    if (/^>\s?/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i]!)) body.push(lines[i++]!.replace(/^>\s?/, ''));
      const paras = body
        .join('\n')
        .split(/\n\s*\n/)
        .map((p) => `<p>${inline(p.replace(/\n/g, ' ').trim(), ctx)}</p>`);
      out.push(`<aside class="note">${paras.join('')}</aside>`);
      continue;
    }

    if (line.startsWith('|') && /^\|?\s*:?-{3,}/.test(lines[i + 1] ?? '')) {
      const cells = (l: string): string[] =>
        l
          .trim()
          .replace(/^\||\|$/g, '')
          .split(/(?<!\\)\|/)
          .map((c) => c.trim().replace(/\\\|/g, '|'));
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.startsWith('|')) rows.push(cells(lines[i++]!));
      const th = head.map((c) => `<th>${inline(c, ctx)}</th>`).join('');
      const tb = rows.map((r) => `<tr>${head.map((_c, k) => `<td>${inline(r[k] ?? '', ctx)}</td>`).join('')}</tr>`).join('');
      out.push(`<div class="table"><table><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table></div>`);
      continue;
    }

    const li = /^(\s*)(-|\d+\.)\s+(.*)$/.exec(line);
    if (li) {
      const ordered = li[2] !== '-';
      const items: string[] = [];
      while (i < lines.length) {
        const m = /^(\s*)(-|\d+\.)\s+(.*)$/.exec(lines[i]!);
        if (!m || (m[2] !== '-') === !ordered) break;
        let text = m[3]!;
        i++;
        // continuation lines: indented, not a new item
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]!) && !/^\s*(-|\d+\.)\s/.test(lines[i]!)) text += ` ${lines[i++]!.trim()}`;
        items.push(`<li>${inline(text, ctx)}</li>`);
        if (isBlank(lines[i]) && /^(\s*)(-|\d+\.)\s/.test(lines[i + 1] ?? '')) i++;
      }
      out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
      continue;
    }

    const para: string[] = [];
    while (i < lines.length && !isBlank(lines[i]) && (para.length === 0 || !startsBlock(lines[i]!))) para.push(lines[i++]!.trim());
    out.push(`<p>${inline(para.join(' '), ctx)}</p>`);
  }
  return { html: out.join('\n'), headings };
}
