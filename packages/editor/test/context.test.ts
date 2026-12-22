/**
 * ConTeXt's editor mode (src/context.ts, docs/20 §6): its tokens, the MetaPost and Lua regions,
 * folding from \startX to its \stopX.
 */
import { EditorState } from '@codemirror/state';
import { StringStream } from '@codemirror/language';
import { describe, expect, it } from 'vitest';
import { codeOf, contextFoldRange, contextParser } from '../src/context.ts';

/** Each line's tokens as `text:style`, through the stream parser as CodeMirror runs it. */
function tokens(src: string): string[][] {
  const state = contextParser.startState!(2);
  return src.split('\n').map((line) => {
    const s = new StringStream(line, 4, 2);
    const out: string[] = [];
    if (line === '') contextParser.blankLine?.(state, 2);
    while (!s.eol()) {
      const style = contextParser.token(s, state);
      out.push(`${s.current()}:${style ?? ''}`);
      s.start = s.pos;
    }
    return out;
  });
}

const fold = (src: string, line: number): string | null => {
  const state = EditorState.create({ doc: src });
  const l = state.doc.line(line);
  const r = contextFoldRange(state, l.from, l.to);
  return r ? state.sliceDoc(r.from, r.to) : null;
};

describe('the ConTeXt mode', () => {
  it('\\start and \\stop are keywords with their names; other commands are commands; comments', () => {
    const t = tokens('\\startsection[title={One}] % a note\n\\stopsection');
    expect(t[0]![0]).toMatch(/^\\start:keyword/);
    expect(t[0]!.some((x) => x.startsWith('section:'))).toBe(true);
    expect(t[0]!.at(-1)).toMatch(/% a note:comment/);
    expect(t[1]![0]).toMatch(/^\\stop:keyword/);
    expect(tokens('\\setuppapersize[A5]')[0]![0]).toMatch(/^\\setuppapersize:/);
  });

  it('MetaPost inside \\startMPcode: its strings and numbers; back to ConTeXt at \\stopMPcode', () => {
    const t = tokens('\\startMPcode\ndraw fullcircle scaled 2cm withcolor "red" ;\n\\stopMPcode\n\\stoptext');
    const mp = t[1]!.join(' ');
    expect(mp).toMatch(/"red":string/);
    expect(mp).toMatch(/2:number/);
    expect(t[2]![0]).toMatch(/^\\stop:keyword/);
    expect(t[3]![0]).toMatch(/^\\stop:keyword/);
  });

  it('Lua inside \\startluacode; a string never runs past \\stopluacode', () => {
    const t = tokens('\\startluacode\nlocal s = "x" -- c\n\\stopluacode');
    expect(t[1]!.join(' ')).toMatch(/"x":string/);
    expect(t[1]!.join(' ')).toMatch(/-- c:comment/);
    expect(t[2]![0]).toMatch(/^\\stop:keyword/);
  });

  it('which environments hold code', () => {
    expect(codeOf('MPcode')).toBe('mp');
    expect(codeOf('useMPgraphic')).toBe('mp');
    expect(codeOf('MPtext')).toBeNull();
    expect(codeOf('luacode')).toBe('lua');
    expect(codeOf('typing')).toBe('verbatim');
    expect(codeOf('section')).toBeNull();
  });

  it('folds \\startX to its \\stopX, nested ones counted; not \\starttext; comment blocks', () => {
    const src = ['\\starttext', '\\startitemize', '\\item a', '\\startitemize', '\\item b', '\\stopitemize', '\\stopitemize', '% one', '% two', '\\stoptext'].join('\n');
    expect(fold(src, 2)).toBe('\n\\item a\n\\startitemize\n\\item b\n\\stopitemize\n');
    expect(fold(src, 4)).toBe('\n\\item b\n');
    expect(fold(src, 1)).toBeNull();
    expect(fold(src, 8)).toBe('\n% two');
    // a \stop in a comment is not the end; one on the same line is no fold
    expect(fold('\\startframed\n% \\stopframed\nx\n\\stopframed', 1)).toBe('\n% \\stopframed\nx\n');
    expect(fold('\\startframed x \\stopframed', 1)).toBeNull();
  });
});
