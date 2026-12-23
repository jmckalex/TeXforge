/**
 * The colours of the graphics files' modes (docs/21: metapost/, postscript/), light and dark, in
 * the TeX colours' family (latex.ts): comments grey and italic, keywords purple, drawing commands
 * blue, values teal, numbers and strings warm, TeX material inside MetaPost on a faint ground.
 */
import { HighlightStyle } from '@codemirror/language';
import { Tag, tags as t } from '@lezer/highlight';

import { syn } from './theme-colors.ts';

export const graphicsTags = {
  /** A drawing command or operator a language gives (MetaPost's `draw`, PostScript's `lineto`). */
  command: Tag.define(t.variableName),
  /** Another language's text inside the file (TeX between `btex` and `etex`). */
  embedded: Tag.define(t.monospace),
};

export const graphicsHighlightStyle = HighlightStyle.define([
  { tag: t.lineComment, ...syn('comment', '#6a737d', { style: 'italic' }) },
  { tag: t.meta, ...syn('meta', '#6a737d', { weight: '600' }) },
  { tag: t.keyword, ...syn('keyword', '#7b30d0', { weight: '600' }) },
  { tag: t.typeName, ...syn('type', '#7b30d0') },
  { tag: graphicsTags.command, ...syn('command', '#1f5fbf') },
  { tag: [t.atom, t.bool], ...syn('constant', '#0b7a75') },
  { tag: t.labelName, ...syn('label', '#0b7a75') },
  { tag: [t.number, t.unit], ...syn('number', '#9a4d00') },
  { tag: t.string, ...syn('string', '#a31515') },
  { tag: t.special(t.string), ...syn('string-special', '#8a3b12') },
  { tag: t.operator, ...syn('operator', '#a8329f') },
  { tag: [t.brace, t.bracket, t.squareBracket, t.punctuation], ...syn('punctuation', '#57606a') },
  { tag: graphicsTags.embedded, ...syn('embedded', '#4b5563'), backgroundColor: 'var(--ed-verbatim-background, rgba(127,127,127,0.07))' },
], { themeType: 'light' });

export const graphicsHighlightStyleDark = HighlightStyle.define([
  { tag: t.lineComment, ...syn('comment', '#8b949e', { style: 'italic' }) },
  { tag: t.meta, ...syn('meta', '#8b949e', { weight: '600' }) },
  { tag: t.keyword, ...syn('keyword', '#c49bff', { weight: '600' }) },
  { tag: t.typeName, ...syn('type', '#c49bff') },
  { tag: graphicsTags.command, ...syn('command', '#79b8ff') },
  { tag: [t.atom, t.bool], ...syn('constant', '#56d4bc') },
  { tag: t.labelName, ...syn('label', '#56d4bc') },
  { tag: [t.number, t.unit], ...syn('number', '#ffab70') },
  { tag: t.string, ...syn('string', '#f0a8a0') },
  { tag: t.special(t.string), ...syn('string-special', '#e3b18d') },
  { tag: t.operator, ...syn('operator', '#f692ce') },
  { tag: [t.brace, t.bracket, t.squareBracket, t.punctuation], ...syn('punctuation', '#8b949e') },
  { tag: graphicsTags.embedded, ...syn('embedded', '#c9d1d9'), backgroundColor: 'var(--ed-verbatim-background, rgba(127,127,127,0.12))' },
], { themeType: 'dark' });
