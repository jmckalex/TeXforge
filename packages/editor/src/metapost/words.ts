/**
 * MetaPost's words, for colouring and completion: the primitives and plain.mp's macros (The
 * MetaPost manual, appendix "Reference manual"; plain.mp). Kinds: `keyword` (structure and
 * control), `type`, `command` (drawing, operators, functions), `constant` (plain's values and
 * internal quantities), `unit`.
 */

export type MpWordKind = 'keyword' | 'type' | 'command' | 'constant' | 'unit';

const KEYWORDS = `beginfig endfig def vardef primarydef secondarydef tertiarydef enddef for forsuffixes forever endfor
upto downto step until if elseif else fi exitif exitunless begingroup endgroup input endinput end dump let save interim
newinternal expr suffix text primary secondary tertiary inner outer delimiters showtoken showvariable showdependencies
showstats show message errmessage errhelp batchmode nonstopmode scrollmode errorstopmode special fontmapfile fontmapline
btex verbatimtex etex scantokens readfrom write to within maketext tracingall loggingall tracingnone stop
extra_beginfig extra_endfig expandafter quote randomseed`;

const TYPES = `numeric pair path pen picture color cmykcolor rgbcolor string boolean transform known unknown`;

const COMMANDS = `draw fill filldraw unfill undraw unfilldraw drawdot drawarrow drawdblarrow drawoptions label dotlabel dotlabels
labels thelabel withcolor withrgbcolor withcmykcolor withgreyscale withpen withprescript withpostscript dashed scaled
shifted rotated xscaled yscaled slanted zscaled transformed reflectedabout rotatedaround rotatedabout cutbefore cutafter
cutdraw clip setbounds addto also contour doublepath buildcycle reverse subpath point of direction directionpoint
directiontime precontrol postcontrol arclength arctime intersectionpoint intersectiontimes length llcorner lrcorner
ulcorner urcorner center bbox xpart ypart xxpart xypart yxpart yypart redpart greenpart bluepart cyanpart magentapart
yellowpart blackpart greypart colormodel fontpart textpart pathpart penpart dashpart stroked filled textual clipped
bounded cycle makepath makepen abs round floor ceiling mod div dir angle sind cosd sqrt mexp mlog uniformdeviate
normaldeviate decimal hex oct char substring str ASCII max min incr decr whatever dotprod unitvector inverse
penoffset image hide pickup penpos penstroke dashpattern on off tension controls curl and or not odd infont fontsize
interpath counterclockwise tensepath takepower softjoin thru boxit boxjoin drawboxed drawunboxed drawboxes circleit
bpath pic fixsize fixpos cuttings stop range numtok`;

const CONSTANTS = `origin up down left right fullcircle halfcircle quartercircle unitsquare pencircle pensquare penrazor nullpen
nullpicture currentpicture currentpen black white red green blue background true false epsilon infinity ahlength
ahangle labeloffset dotlabeldiam bboxmargin linejoin linecap miterlimit defaultpen defaultscale defaultfont labelfont
identity eps ditto EOF evenly withdots beveled mitered rounded squared butt tracingonline tracingequations
tracingcapsules tracingchoices tracingspecs tracingcommands tracingrestores tracingmacros tracingoutput tracingstats
tracinglostchars tracingtitles prologues outputformat outputtemplate outputfilename outputformatoptions charcode
charext charwd charht chardp charic day month year time hour minute truecorners mpprocset warningcheck boundarychar
showstopping pausing glyph jobname mpversion hppp vppp xoffset yoffset designsize fontmaking`;

const UNITS = `bp pt mm cm in pc dd cc`;

function table(): Map<string, MpWordKind> {
  const m = new Map<string, MpWordKind>();
  const put = (words: string, kind: MpWordKind) => {
    for (const w of words.split(/\s+/)) if (w && !m.has(w)) m.set(w, kind);
  };
  put(KEYWORDS, 'keyword');
  put(TYPES, 'type');
  put(UNITS, 'unit');
  put(CONSTANTS, 'constant');
  put(COMMANDS, 'command');
  return m;
}

/** Every word MetaPost and plain.mp give a meaning, by kind. */
export const MP_WORDS: ReadonlyMap<string, MpWordKind> = table();

/** Words that open a block another word closes, for folding and indentation: opener → closer. */
export const MP_BLOCKS: ReadonlyMap<string, string> = new Map([
  ['beginfig', 'endfig'],
  ['def', 'enddef'],
  ['vardef', 'enddef'],
  ['primarydef', 'enddef'],
  ['secondarydef', 'enddef'],
  ['tertiarydef', 'enddef'],
  ['for', 'endfor'],
  ['forsuffixes', 'endfor'],
  ['forever', 'endfor'],
  ['if', 'fi'],
  ['begingroup', 'endgroup'],
]);

export const MP_CLOSERS: ReadonlySet<string> = new Set(MP_BLOCKS.values());
