/**
 * Metafont's words, for colouring and completion: the primitives and plain.mf's macros (The
 * METAFONTbook, appendices B and I; plain.mf), in MetaPost's kinds (metapost/words.ts): `keyword`
 * (structure and control), `type`, `command` (drawing, operators, functions, the font's tables),
 * `constant` (plain's values, internal quantities, modes), `unit`.
 */
import type { MpWordKind } from '../metapost/words.ts';

const KEYWORDS = `beginchar endchar def vardef primarydef secondarydef tertiarydef enddef for forsuffixes forever endfor
upto downto step until if elseif else fi exitif exitunless begingroup endgroup input endinput end bye dump let save interim
newinternal expr suffix text primary secondary tertiary inner outer delimiters showtoken showvariable showdependencies
showstats show message errmessage errhelp batchmode nonstopmode scrollmode errorstopmode special numspecial everyjob
expandafter quote randomseed tracingall loggingall tracingnone extra_beginchar extra_endchar extra_setup mode_setup
mode_def font_setup beginlogochar stop shipout openwindow display inwindow from to at`;

const TYPES = `numeric pair path pen picture string boolean transform known unknown`;

const COMMANDS = `draw fill filldraw unfill undraw unfilldraw drawdot undrawdot erase cutdraw cutoff pickup penpos penstroke
labels penlabels makelabel proofrule makegrid proofoffset proofrulethickness titlefont labelfont grayfont slantfont
screenchars screenstrokes imagerules gfcorners nodisplays notransforms showit shipit cullit openit clearit clearxy
clearpen savepen addto also contour doublepath withpen withweight cull keeping dropping totalweight define_pixels
define_whole_pixels define_whole_vertical_pixels define_good_x_pixels define_good_y_pixels define_blacker_pixels
define_whole_blacker_pixels define_whole_vertical_blacker_pixels define_corrected_pixels
define_horizontal_corrected_pixels lowres_fix good lft rt top bot font_size font_slant font_normal_space
font_normal_stretch font_normal_shrink font_x_height font_quad font_extra_space font_identifier font_coding_scheme
ligtable charlist extensible fontdimen headerbyte kern skipto scaled shifted rotated xscaled yscaled slanted zscaled
transformed reflectedabout rotatedaround rotatedabout reverse subpath point of direction directiontime precontrol
postcontrol intersectionpoint intersectiontimes length makepath makepen penoffset abs round floor ceiling mod div dir
angle sind cosd sqrt mexp mlog uniformdeviate normaldeviate decimal hex oct char substring str ASCII max min incr decr
whatever dotprod unitvector inverse xpart ypart xxpart xypart yxpart yypart cycle tension controls curl and or not odd
softjoin thru counterclockwise tensepath interpath takepower flex superellipse hide range numtok gobble killtext
change_width center image hround vround byte`;

const CONSTANTS = `origin up down left right fullcircle halfcircle quartercircle unitsquare pencircle pensquare penrazor nullpen
nullpicture currentpicture currentpen currentwindow currenttransform true false epsilon infinity eps ditto EOF
identity blacker o_correction fillin w h d mode mag aspect_ratio pixels_per_inch displaying proofing fontmaking
tracingtitles tracingequations tracingcapsules tracingchoices tracingspecs tracingpens tracingcommands tracingrestores
tracingmacros tracingedges tracingoutput tracingonline tracingstats pausing showstopping turningcheck warningcheck
smoothing autorounding granularity year month day time charcode charext charwd charht chardp charic chardx chardy
designsize hppp vppp xoffset yoffset boundarychar proof smoke lowres localfont base_name base_version screen_rows
screen_cols rulepen pen_lft pen_rt pen_top pen_bot currentbreadth`;

const UNITS = `pt pc in cm mm bp dd cc`;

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

/** Every word Metafont and plain.mf give a meaning, by kind. */
export const MF_WORDS: ReadonlyMap<string, MpWordKind> = table();

/** Words that open a block another word closes, for folding and indentation: opener → closer. */
export const MF_BLOCKS: ReadonlyMap<string, string> = new Map([
  ['beginchar', 'endchar'],
  ['beginlogochar', 'endchar'],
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
