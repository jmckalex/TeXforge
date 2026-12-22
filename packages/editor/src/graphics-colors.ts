/**
 * The colours of the graphics files' modes (docs/21: metapost/, postscript/), light and dark, in
 * the TeX colours' family (latex.ts): comments grey and italic, keywords purple, drawing commands
 * blue, values teal, numbers and strings warm, TeX material inside MetaPost on a faint ground.
 */
import { HighlightStyle } from '@codemirror/language';
import { Tag, tags as t } from '@lezer/highlight';

export const graphicsTags = {
  /** A drawing command or operator a language gives (MetaPost's `draw`, PostScript's `lineto`). */
  command: Tag.define(t.variableName),
  /** Another language's text inside the file (TeX between `btex` and `etex`). */
  embedded: Tag.define(t.monospace),
};

export const graphicsHighlightStyle = HighlightStyle.define([
  { tag: t.lineComment, color: '#6a737d', fontStyle: 'italic' },
  { tag: t.meta, color: '#6a737d', fontWeight: '600' },
  { tag: t.keyword, color: '#7b30d0', fontWeight: '600' },
  { tag: t.typeName, color: '#7b30d0' },
  { tag: graphicsTags.command, color: '#1f5fbf' },
  { tag: [t.atom, t.bool], color: '#0b7a75' },
  { tag: t.labelName, color: '#0b7a75' },
  { tag: [t.number, t.unit], color: '#9a4d00' },
  { tag: t.string, color: '#a31515' },
  { tag: t.special(t.string), color: '#8a3b12' },
  { tag: t.operator, color: '#a8329f' },
  { tag: [t.brace, t.bracket, t.squareBracket, t.punctuation], color: '#57606a' },
  { tag: graphicsTags.embedded, color: '#4b5563', backgroundColor: 'rgba(127,127,127,0.07)' },
], { themeType: 'light' });

export const graphicsHighlightStyleDark = HighlightStyle.define([
  { tag: t.lineComment, color: '#8b949e', fontStyle: 'italic' },
  { tag: t.meta, color: '#8b949e', fontWeight: '600' },
  { tag: t.keyword, color: '#c49bff', fontWeight: '600' },
  { tag: t.typeName, color: '#c49bff' },
  { tag: graphicsTags.command, color: '#79b8ff' },
  { tag: [t.atom, t.bool], color: '#56d4bc' },
  { tag: t.labelName, color: '#56d4bc' },
  { tag: [t.number, t.unit], color: '#ffab70' },
  { tag: t.string, color: '#f0a8a0' },
  { tag: t.special(t.string), color: '#e3b18d' },
  { tag: t.operator, color: '#f692ce' },
  { tag: [t.brace, t.bracket, t.squareBracket, t.punctuation], color: '#8b949e' },
  { tag: graphicsTags.embedded, color: '#c9d1d9', backgroundColor: 'rgba(127,127,127,0.12)' },
], { themeType: 'dark' });
