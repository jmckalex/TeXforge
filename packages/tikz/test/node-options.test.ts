// A new option list on a node that has none (edit.ts optionsOf, used by setOption and style.ts
// setStyle): right after the command, as the picture's manner writes one, `\node[red] (a)`; the
// author's own spacing round the name kept.
import { describe, expect, it } from 'vitest';
import { applyReplacements, parsePicture, setOption, setStyle, type Statement } from '../src/index.ts';

const pic = (line: string): string => `\\begin{tikzpicture}\n  ${line}\n\\end{tikzpicture}`;
const lineOf = (t: string): string => t.split('\n')[1]!.trim();
const first = (t: string): Statement => parsePicture(t).items[0] as Statement;

describe('a node’s first option list', () => {
  it('goes right after the command, not before the name', () => {
    for (const [line, out] of [
      ['\\node (a) at (0,0) {A};', '\\node[red] (a) at (0,0) {A};'],
      ['\\node at (0,0) {A};', '\\node[red] at (0,0) {A};'],
      ['\\node(a) at (0,0) {A};', '\\node[red](a) at (0,0) {A};'],
      ['\\node<2-> (a) at (0,0) {A};', '\\node<2->[red] (a) at (0,0) {A};'],
      ['\\node[draw] (a) at (0,0) {A};', '\\node[draw, red] (a) at (0,0) {A};'],
      ['\\coordinate (c) at (1,1);', '\\coordinate[red] (c) at (1,1);'],
    ] as const) {
      const t = pic(line);
      const reps = setStyle(t, first(t), 'color', 'red') ?? setOption(t, first(t), 'red', true);
      const after = applyReplacements(t, reps);
      expect(lineOf(after)).toBe(out);
      // and it reads back as the node's own list
      const st = first(after);
      expect(st.ops[0]?.kind).toBe('nodespec');
    }
  });
});
