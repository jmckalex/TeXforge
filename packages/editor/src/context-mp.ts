/**
 * MetaPost's tokens inside ConTeXt's `\startMPcode`, `\startuseMPgraphic` and their siblings
 * (context.ts), kept small on purpose: comments, strings, numbers, the common keywords and
 * operators. It is the ConTeXt mode's only dependency on MetaPost, so that a full MetaPost
 * language in the editor can take its place behind this one function.
 *
 * Contract: called with the stream at a token's start (the text past the environment's `\stop…`
 * already cut off), it consumes one token and returns a token name of the ConTeXt mode's
 * tokenTable (`comment`, `string`, `number`, `keyword`, `special`) or null.
 */
import type { StringStream } from '@codemirror/language';

const MP_KEYWORDS = new Set(
  ('beginfig endfig def vardef enddef primarydef secondarydef tertiarydef for forsuffixes forever endfor exitif exitunless if elseif else fi ' +
    'begingroup endgroup save interim let newinternal input endinput expr suffix text primary secondary tertiary step until upto downto within of ' +
    'numeric pair path color cmykcolor rgbcolor string boolean picture pen transform true false nullpicture nullpen withcolor withpen withprescript ' +
    'withpostscript dashed draw fill filldraw drawarrow drawdblarrow unfill undraw label dotlabel image addto also contour doublepath clip setbounds to ' +
    'shifted scaled xscaled yscaled zscaled rotated rotatedaround slanted reflectedabout transformed and or not cycle controls tension atleast curl ' +
    'withshade withtransparency enhanced fullcircle unitsquare fullsquare halfcircle quartercircle origin up down left right currentpicture OverlayBox')
    .split(' '),
);

/** One MetaPost token (the contract above). */
export function metapostToken(stream: StringStream): string | null {
  if (stream.eatSpace()) return null;
  if (stream.match('%')) {
    stream.skipToEnd();
    return 'comment';
  }
  if (stream.match(/^"[^"]*"?/)) return 'string';
  if (stream.match(/^(\d+\.?\d*|\.\d+)/)) return 'number';
  const w = stream.match(/^[A-Za-z_]+/) as RegExpMatchArray | null;
  if (w) return MP_KEYWORDS.has(w[0]) ? 'keyword' : null;
  if (stream.match(/^[-+*/=<>:&|.]+|^[;,()\[\]{}]/)) return 'special';
  stream.next();
  return null;
}
