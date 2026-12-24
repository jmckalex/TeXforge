// Named styles against TeX (pdfLaTeX, the built-in tree): a style put on an item changes the stroke
// and fill the page draws, as its keys say, and taking it off gives the page back; a style edited in
// the preamble changes the picture as the edited keys say, and the session's line for a preamble
// style not applied yet draws the same; a style made from the items of every corpus picture leaves
// every page of the paper as it was. And the golden files of the papers with styles and colours:
// what is read (`<paper>.styles`; TIKZ_GOLDEN=write rewrites them).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyReplacements, applyStyle, colourHex, documentColours, dropCoveredKeys, flatItems, makeStyle, namedStyles, parsePicture, picturesIn, preambleStyleChange, removeStyle, setStyleField, styleKeysOf, stylesLine,
} from '../src/index.ts';
import type { FoundPicture, Item, NamedStyle, Picture } from '../src/index.ts';
import { available, CORPUS, pageContents, typesetPicture } from './typeset.ts';

const fonts = (c: string): string => c.replace(/\/F\d+ /g, '/F ');

/** The paper's page contents with the picture at `f` replaced by `text` (the paper as it is without). */
async function pages(paper: string, f: { from: number; to: number }, text?: string): Promise<string[]> {
  const run = await typesetPicture(paper, f, { plain: true, toEnd: true, uncompressed: true, ...(text !== undefined ? { replace: text } : {}) });
  if (run.errors.length) throw new Error(`${run.errors.join('\n')}\n${text ?? ''}`);
  return pageContents(run.pdf!).map(fonts);
}

/** The operands of the last `op` operator in a page's content (`RG`: the stroke colour, `w`: the line width). */
const last = (content: string | undefined, op: string): string | undefined => [...(content ?? "").matchAll(new RegExp(`(?:^|\\n)([-\\d. ]+?) ${op} ?(?=\\n)`, 'g'))].pop()?.[1];
const item = (pic: Picture, start: string): Item => flatItems(pic.items).find((x) => pic.text.slice(x.item.span.from).startsWith(start))!.item;
const style = (styles: readonly NamedStyle[], name: string): NamedStyle => styles.find((s) => s.name === name)!;

describe.runIf(available())('named styles typeset (pdfLaTeX)', () => {
  const paper = [
    '\\documentclass{article}',
    '\\usepackage{tikz}',
    '\\tikzset{cool/.style={fill=blue!50, draw=blue}}',
    '\\begin{document}',
    '\\begin{tikzpicture}[hot/.style={draw=red, line width=2pt}]',
    '  \\draw (0,0) rectangle (1,1);',
    '  \\filldraw (2,0) rectangle (3,1);',
    '  \\draw[draw=green, thick] (4,0) rectangle (5,1);',
    '\\end{tikzpicture}',
    '\\end{document}',
    '',
  ].join('\n');
  const f = picturesIn(paper)[0]!;
  const pic = parsePicture(paper.slice(f.from, f.to));
  const pre = paper.slice(0, paper.indexOf('\\begin{document}'));
  const styles = namedStyles(pic, pre);

  it('a style put on an item: its stroke colour and width, its fill, on the page; taken off, the page as it was', { timeout: 300_000 }, async () => {
    const [base] = await pages(paper, f);
    expect(base).not.toMatch(/1 0 0 RG/);
    const hot = applyReplacements(pic.text, applyStyle(pic, item(pic, '\\draw (0,0)'), style(styles, 'hot'))!);
    expect(hot).toContain('\\draw[hot] (0,0)');
    const [withHot] = await pages(paper, f, hot);
    // draw=red: the stroke colour; line width=2pt is 1.9925 bp
    expect(withHot).toMatch(/1 0 0 RG/);
    expect(withHot).toMatch(/1\.9925\d w/);
    const hotPic = parsePicture(hot);
    const cool = applyReplacements(hot, applyStyle(hotPic, item(hotPic, '\\filldraw'), style(styles, 'cool'))!);
    const [withCool] = await pages(paper, f, cool);
    expect(withCool).toMatch(/0\.5 0\.5 1 rg/);
    expect(withCool).toMatch(/0 0 1 RG/);
    const coolPic = parsePicture(cool);
    const off = applyReplacements(cool, removeStyle(coolPic, item(coolPic, '\\filldraw'), 'cool'));
    const offPic = parsePicture(off);
    const back = applyReplacements(off, removeStyle(offPic, item(offPic, '\\draw[hot]'), 'hot'));
    expect(back).toBe(pic.text);
    expect((await pages(paper, f, back))[0]).toBe(base);
  });

  it('the keys a style covers dropped: the item drawn as the style says', { timeout: 300_000 }, async () => {
    const on = applyReplacements(pic.text, applyStyle(pic, item(pic, '\\draw[draw=green'), style(styles, 'hot'))!);
    const onPic = parsePicture(on);
    expect(on).toContain('\\draw[hot, draw=green, thick] (4,0)');
    const [kept] = await pages(paper, f, on);
    // the item's own stroke colour and width, after the style's, are the ones it is stroked with
    expect(last(kept, 'RG')).toBe('0 1 0');
    expect(last(kept, 'w')).toBe('0.79701');
    const dropped = applyReplacements(on, dropCoveredKeys(onPic, item(onPic, '\\draw[hot'), style(styles, 'hot')));
    expect(dropped).toContain('\\draw[hot] (4,0)');
    const [now] = await pages(paper, f, dropped);
    expect(last(now, 'RG')).toBe('1 0 0');
    expect(last(now, 'w')).toBe('1.99255');
    expect(now).not.toMatch(/0 1 0 RG/);
  });

  it('a preamble style edited: the picture as the new keys say; the session\'s line for it draws the same', { timeout: 300_000 }, async () => {
    const applied = applyReplacements(pic.text, applyStyle(pic, item(pic, '\\filldraw'), style(styles, 'cool'))!);
    const e = setStyleField(pic, pre, 'cool', 'fill', 'green!50')!;
    expect(e.picture).toEqual([]);
    expect(preambleStyleChange(paper, e.intent!)).toEqual(e.preamble);
    const edited = applyReplacements(paper, e.preamble);
    expect(edited).toContain('\\tikzset{cool/.style={fill=green!50, draw=blue}}');
    const g = picturesIn(edited)[0]!;
    const [after] = await pages(edited, g, applied);
    expect(after).toMatch(/0\.5 1 0\.5 rg/);
    // before Apply: the paper as it is, with the line the session runs at \begin{document}
    const line = stylesLine(pre, [e.intent!]);
    expect(line).toBe('\\AtBeginDocument{\\tikzset{cool/.style={fill=green!50, draw=blue}}}');
    const [session] = await pages(line + paper, { from: f.from + line.length, to: f.to + line.length }, applied);
    expect(session).toBe(after);
  });

  it('a new style in the preamble: the picture drawn as before', { timeout: 300_000 }, async () => {
    const made = makeStyle(pic, [item(pic, '\\draw[draw=green')], 'leafy', { where: 'preamble', preamble: pre });
    if ('error' in made) throw new Error(made.error);
    const paper2 = applyReplacements(paper, made.preamble);
    const g = picturesIn(paper2)[0]!;
    const text = applyReplacements(pic.text, made.picture);
    expect(text).toContain('\\draw[leafy] (4,0)');
    expect(await pages(paper2, g, text)).toEqual(await pages(paper, f));
  });
});

/** The environment pictures of a paper the corpus test typesets (not in a definition). */
const pictures = (src: string): FoundPicture[] => picturesIn(src).filter((f) => f.kind === 'environment' && !f.inDefinition);

describe.runIf(available())('a style made from every item of the corpus (pdfLaTeX)', () => {
  for (const name of fs.readdirSync(CORPUS).filter((f) => f.endsWith('.tex')).sort())
    it(`${name}: every page as it was`, { timeout: 900_000 }, async () => {
      const src = fs.readFileSync(path.join(CORPUS, name), 'utf8');
      const pre = src.slice(0, Math.max(0, src.indexOf('\\begin{document}')));
      const base = await pages(src, { from: 0, to: 0 });
      for (const [i, f] of pictures(src).entries()) {
        let pic = parsePicture(src.slice(f.from, f.to));
        let made = 0;
        const count = flatItems(pic.items).length;
        for (let k = 0; k < count; k++) {
          const it = flatItems(pic.items)[k]!.item;
          if (styleKeysOf(pic, it).length === 0) continue;
          const r = makeStyle(pic, [it], `tfmade${k}`, { preamble: pre });
          if ('error' in r) throw new Error(`${name} picture ${i + 1} item ${k + 1}: ${r.error}`);
          pic = parsePicture(applyReplacements(pic.text, r.picture));
          made++;
        }
        if (made === 0) continue;
        const got = await pages(src, f, pic.text);
        expect(got.length, `${name} picture ${i + 1}`).toBe(base.length);
        got.forEach((c, p) => expect(c === base[p], `${name} picture ${i + 1} (${made} styles made), page ${p + 1}\n${pic.text}`).toBe(true));
      }
    });
});

// ---------------------------------------------------------------- golden files

const GOLDEN = ['styles.tex', 'named-styles.tex', 'colours.tex'];

function describeStyles(src: string): string {
  const pre = src.slice(0, Math.max(0, src.indexOf('\\begin{document}')));
  const out: string[] = [];
  const own = (palette: ReturnType<typeof documentColours>, source: string): string[] =>
    palette.colours.filter((c) => c.source === source).map((c) => `  colour ${c.name}: ${c.command} ${c.definition} ${c.hex ?? `(${c.why})`}`);
  const prePalette = documentColours(pre, null);
  out.push(`preamble: colour sets ${prePalette.sets.join(', ') || 'none'}; target ${prePalette.target ?? 'natural'}`);
  out.push(...own(prePalette, 'preamble'));
  for (const [i, f] of picturesIn(src).entries()) {
    const pic = parsePicture(src.slice(f.from, f.to));
    const palette = documentColours(pre, pic);
    out.push(`picture ${i + 1}, line ${src.slice(0, f.from).split('\n').length}`);
    out.push(...own(palette, 'picture'));
    for (const s of namedStyles(pic, pre)) {
      if (s.where === 'preamble' && i > 0 && !s.defs.some((d) => d.text === 'picture')) continue;
      const flags = [s.where, s.automatic ? 'automatic' : '', s.scoped ? 'scoped' : '', s.args ? `${s.args} arg${s.args > 1 ? 's' : ''}${s.pattern ? ` "${s.pattern}"` : ''}${s.default !== null ? ` default ${s.default}` : ''}` : '', s.uses.length ? `uses ${s.uses.join(' ')}` : ''].filter(Boolean).join(', ');
      out.push(`  style ${s.name} (${flags}): {${s.keys}}${s.why ? `  [${s.why}]` : ''}`);
      out.push(`    from ${s.defs.map((d) => `${d.form} ${d.written}`).join('; ')}`);
      if (s.sets.length) out.push(`    sets ${s.sets.map((x) => `${x.field} ${x.value}`).join('; ')}`);
      const sw = [s.swatch.stroke ? `stroke ${s.swatch.stroke} ${colourHex(s.swatch.stroke, palette) ?? '?'}` : '', s.swatch.fill ? `fill ${s.swatch.fill} ${colourHex(s.swatch.fill, palette) ?? '?'}` : ''].filter(Boolean);
      if (sw.length) out.push(`    swatch ${sw.join('; ')}`);
    }
  }
  return out.join('\n') + '\n';
}

describe('golden: the styles and colours read from the corpus papers that have them', () => {
  for (const name of GOLDEN)
    it(name, () => {
      const text = describeStyles(fs.readFileSync(path.join(CORPUS, name), 'utf8'));
      const golden = path.join(CORPUS, name.replace(/\.tex$/, '.styles'));
      if (process.env.TIKZ_GOLDEN === 'write') fs.writeFileSync(golden, text);
      expect(text).toBe(fs.readFileSync(golden, 'utf8'));
    });
});
