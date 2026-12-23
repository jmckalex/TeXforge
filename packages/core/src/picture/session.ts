/**
 * A picture session (docs/22 §3.3, §6.2): one TikZ picture of a paper, typeset in the paper by an
 * engine instance of its own, for the picture window. A region session (region/session.ts) whose
 * kind is a picture: what every region has (the world, opening, checkpoints, the main window, the
 * pages) is there; what a picture adds is here.
 *
 * - **The world** is its parent's, the TeX session of the same project window (`Session.derivedWorld`):
 *   the buffers at their versions, the folder as the parent has read it, the files outside it, the
 *   trees, the cache tree as the parent's runs see it, the generation, the engine and format, shell
 *   escape at the parent's level and grant (figure requests refused). One range differs, the
 *   picture's: it holds the candidate, marked with `\tfthis` on its first line, and the session's
 *   copy of the project has one buffer more, the capture macros (macros.ts). Nothing is written
 *   outside the instance's own overlay; the capture file is read from there.
 * - **The job** is the paper's main file, `\tfthis` defined just before the picture (macros.ts
 *   `defineHere`) so that up to there it is the paper's own job, under the paper's job name. It
 *   runs to the picture's page and stops: the page shipped first once the capture file exists,
 *   after the checkpoint before the picture. The libraries, packages, layers, pgfplots settings,
 *   named styles and colours the picture needs that the preamble lacks go on the main file's first
 *   line (at `\begin{document}`).
 * - **Opening** (fork.ts, docs/22 §8 "Stage 7, as built"): from the paper's latest checkpoint before
 *   the picture, copied into the session's instance, when the paper's session is at rest; else by
 *   booting and typesetting the paper up to the picture. Why not is told to the debug log
 *   (`TEXFORGE_DEBUG_PICTURE=1`, or the `log` option) and kept in `opening`.
 * - **Checkpoints**: boot (or the paper's, copied); the preamble's end; pages on the way, by engine
 *   time (a few); and the line boundary before the picture's first line. A candidate restores the
 *   last of them, so an edit costs the restore and the picture.
 * - **The main window** (docs/22 §2.5): the parent's changes are taken as they come (`Session.follow`)
 *   and the link is mapped through them. A change before the picture invalidates the checkpoints
 *   after it and is typeset again after a pause, or at once while the window is looked at; one in
 *   the picture's range is typeset at once when the session follows the paper's text (no
 *   candidate), and is told to the client (`picture-link`) either way; a change after it costs
 *   nothing. A new generation of the parent's (a settled pass) is taken before the next run.
 * - **Results**: `page` (index 0) with its `resources`, then `picture` with the capture as bytes, the
 *   box, the diagnostics placed in the candidate or the paper, and the times. A run with an error in
 *   the picture sends `invalidated` instead of a page: the client keeps the last good one, stale.
 * - **Beamer** (docs/22 §8 "Stage 8"): the frame's slide asked for is typeset; when the frame's
 *   slide count is not known for the candidate's overlay specifications, the run reads on to the
 *   frame's end, where the macros write it, and `picture-slides` follows the result.
 *
 * It runs on the parent's thread, in slices, with an actor of its own: neither starves the other.
 */
import type { Diagnostic, PictureDiagnostic, PictureResult, PictureSessionMessage, PictureSlides, SessionContext } from '@texforge/protocol';
import type { EngineHost } from '../host/engine-host.ts';
import { RegionSession, concat, type RegionKind, type RegionLink, type RegionMarker, type RegionRequest, type RegionRun, type RegionSessionOptions } from '../region/session.ts';
import type { Session } from '../session/session.ts';
import { itemSlides, overlaySignature, parsePicture, readCapture, readSlides } from '@texforge/tikz';
import type { Capture } from '@texforge/tikz';
import { pictureAround, pictureIn } from './link.ts';
import { CAPTURE_MACROS_NAME, captureFile, captureMacros, captureState, firstLine, librariesLine, markedPicture, packagesLine, slidesFile } from './macros.ts';
import { checkPictureMessage } from './messages.ts';
import { contextLineText, framesIn, isVrbOf, lineOf, placeInFrame, vrbSourceLine, type FrameSpan } from '../conductor/frame-lines.ts';
import { coloursLine, layersLine, librariesNeeded, packagesNeeded, pgfplotsJobLine, preambleLibraries, stylesLine } from '@texforge/tikz';
import type { NewColour, PreambleStyleIntent } from '@texforge/tikz';

export interface PictureSessionOptions extends RegionSessionOptions {
  /** The capture macros' bytes. Default: the file in the parent's resources (`tikzDir`). */
  macros?: Uint8Array;
  /**
   * The job's first line defines `\tfthis`, as stage 2 had it, instead of the picture's range
   * (macros.ts `defineHere`): the paper's checkpoints then never serve (the job differs from its
   * first line), so the session always boots. For the test that both give the same picture.
   */
  defineAtTop?: boolean;
  /** The debug log: how each opening went. Default: stderr when `TEXFORGE_DEBUG_PICTURE` is set. */
  log?: (line: string) => void;
}

/** What a picture candidate keeps besides its bytes: the named styles' intents and new colours its Apply will put in the preamble (typeset at `\begin{document}` before then). */
export interface PictureExtra {
  styles?: readonly PreambleStyleIntent[];
  colours?: readonly NewColour[];
}

/**
 * Formats (docs/22 §3.3, §8 "Stage 8b"): pdfLaTeX, LuaLaTeX, XeLaTeX; plain pdfTeX and LuaTeX; and the
 * latex route (`dvilatex`: pdfTeX writing DVI, its picture's page made PDF by dvips and Ghostscript).
 */
const FORMATS = new Set(['latex', 'lualatex', 'xelatex', 'plain', 'luatex', 'dvilatex']);

const enc = new TextEncoder();
const dec = new TextDecoder();

/** The picture kind, for one session: it keeps the frame's slide and slide count, and what the run reads on for. */
function pictureKind(parent: Session, o: PictureSessionOptions): RegionKind<PictureExtra, PictureSessionMessage> {
  const macros = o.macros ?? captureMacros(parent.resources) ?? new Uint8Array(0);
  const prelude = o.defineAtTop ? enc.encode(firstLine()) : new Uint8Array(0);
  /** A beamer frame's slide asked for (`picture-open`, `picture-text`); null: the first the picture is typeset on. */
  let slide: number | null = null;
  /**
   * The frame's slide count as TeX last found it, for candidates whose overlay specifications are
   * `sig` (packages/tikz `overlaySignature`), standing while nothing the run read before `journal`
   * (the frame's end) changes.
   */
  let count: { count: number; sig: string; journal: number } | null = null;
  /** The run reads on past the picture's page to the frame's end, for its slide count; its result is sent. */
  let tail: { id: number; epoch: number; sig: string; slides: PictureSlides; text: string } | null = null;
  /** The beamer frames of the paper's text, kept for that text. */
  let frames: { paper: Uint8Array; frames: FrameSpan[] } | null = null;

  /** The beamer frame the picture is in, in the paper's text (frame-lines.ts), or undefined. */
  const frameOf = (l: RegionLink): FrameSpan | undefined => {
    if (frames?.paper !== l.paper) frames = { paper: l.paper, frames: framesIn(binary(l.paper)) };
    return frames.frames.find((f) => f.from <= l.from && l.to <= f.endAt);
  };

  /** The slides of a capture of a picture in a beamer frame, with the count and the items' slides when the count is known. */
  const slidesWith = (base: PictureSlides, text: string, n: number | null): PictureSlides => {
    if (n === null) return { ...base, count: null };
    let items: PictureSlides['items'];
    try {
      items = itemSlides(parsePicture(text), { count: n, pauses: base.pauses }).map((x) => ({ slides: x.slides, spec: x.spec, ...(x.why ? { why: x.why } : {}) }));
    } catch {
      items = undefined;
    }
    return { ...base, count: n, ...(items ? { items } : {}) };
  };

  /**
   * What a capture says of a beamer frame's slides (SLIDE, SLIDES), with the count when known: from
   * the capture (the slide asked for had no picture), or from an earlier run of a text with the same
   * overlay specifications, nothing before the frame's end changed since. Null outside a frame.
   */
  const slidesOf = (cap: Capture | null, text: string, h: EngineHost): PictureSlides | null => {
    if (!cap || (!cap.slide && cap.slides === undefined)) return null;
    const sig = overlaySignature(text);
    if (cap.slides !== undefined) count = { count: cap.slides, sig, journal: h.journalLength };
    const known = count && count.sig === sig ? count.count : null;
    const s = cap.slide;
    const base: PictureSlides = { slide: s?.slide ?? slide ?? 1, count: null, pauses: s?.pauses ?? 0 };
    // no SLIDE: the picture was not typeset on the slide asked for, and the items' pauses are unknown
    return s ? slidesWith(base, text, known) : { ...base, count: known };
  };

  /**
   * The named styles and colours the candidate's Apply will put in the preamble, defined at
   * `\begin{document}` (packages/tikz `stylesLine`, `coloursLine`; checked by messages.ts), on the
   * job's first line: line breaks inside a style's keys become spaces (the keys are read with
   * comments blanked, so none is cut short). '' for none.
   */
  const preambleLine = (main: Uint8Array, extra: PictureExtra | null): string => {
    const styles = extra?.styles;
    const colours = extra?.colours;
    if (!styles?.length && !colours?.length) return '';
    const styled = styles?.length ? stylesLine(dec.decode(main), styles) : '';
    return (styled + coloursLine(colours ?? [])).replace(/[\r\n]+/g, ' ');
  };

  return {
    noun: 'picture',
    envNoun: 'tikzpicture',
    formats: FORMATS,
    formatWords: 'pictures are edited with pdfLaTeX, LuaLaTeX, XeLaTeX, plain pdfTeX and LuaTeX, and LaTeX by dvips in this version',
    paperFirst: true,
    unready: () => (macros.length === 0 ? 'the capture macros are not installed (SessionResources.tikzDir)' : null),
    forkRefusal: () => (o.defineAtTop ? "the job's first line defines \\tfthis" : null),
    files: () => [{ file: CAPTURE_MACROS_NAME, version: 1, text: macros }],
    mark(body, _extra, l) {
      // as bytes, one character each, so that text that is not UTF-8 goes through unchanged
      const frame = frameOf(l);
      return unbinary(markedPicture(binary(body), { define: !o.defineAtTop, slide, contextLines: frame !== undefined && !frame.fragile }));
    },
    main(main, body, extra) {
      // the libraries the picture needs that the preamble does not load, at \begin{document}: the job
      // then differs from its first line (a run from the start, and no opening from the paper's checkpoint)
      const have = preambleLibraries(binary(main));
      const libraries = librariesNeeded(binary(body)).filter((x) => !have.has(x));
      // a new diagram in a paper without tikz-cd: the package too, first (docs/24 §5);
      // pgfplots, when the picture has an axis the paper does not load it for (Insert → Plot…, before Apply adds it);
      // then the named styles and colours its Apply will put in the preamble
      const packages = packagesNeeded(binary(main), binary(body));
      return concat(prelude, enc.encode(packagesLine(packages) + librariesLine(libraries) + layersLine(binary(main), binary(body)) + pgfplotsJobLine(binary(main), binary(body)) + preambleLine(main, extra)), main);
    },
    around: (paper, at) => pictureAround(paper, at),
    placeIn: (paper, from, to) => pictureIn(paper, from, to),
    marker(h): RegionMarker {
      // the capture file's last record: PAGE, the next page shipped is the picture's; END, none will be
      const cap = h.vfs.overlayFile(captureFile(h.jobname));
      const state = cap ? captureState(cap) : null;
      return state === 'end' ? { kind: 'end' } : state === 'page' ? { kind: 'page', shipped: null } : null;
    },
    check(data): RegionRequest<PictureExtra> | string {
      const m = checkPictureMessage(data);
      if (typeof m === 'string') return m;
      switch (m.type) {
        case 'picture-open':
          return {
            type: 'open',
            file: m.file,
            version: m.version,
            ...(m.at !== undefined ? { at: m.at } : { from: m.from!, to: m.to! }),
            then: () => {
              slide = m.slide ?? null;
            },
          };
        case 'picture-text':
          return {
            type: 'text',
            id: m.id,
            bytes: m.text === null ? null : enc.encode(m.text),
            extra: m.preamble ? { styles: m.preamble.styles as PreambleStyleIntent[], colours: m.preamble.colours } : {},
            ...(m.files ? { files: m.files.map((f) => ({ file: f.file, bytes: enc.encode(f.text) })) } : {}),
            then: () => {
              if (m.slide !== undefined) slide = m.slide;
            },
          };
        case 'picture-view':
          return { type: 'view', visible: m.visible };
        case 'resource':
          return { type: 'resource', objects: m.objects };
      }
    },
    link: (state, l) => ({ type: 'picture-link', state, file: l.file, version: l.version, from: l.from, to: l.to, text: l.gone ? '' : dec.decode(l.paper.subarray(l.from, l.to)) }),
    result(run: RegionRun<PictureExtra>) {
      const h = run.host;
      const capture = h.vfs.overlayFile(captureFile(h.jobname))?.slice() ?? null;
      const text = binary(run.body);
      const slides = slidesOf(capture ? readCapture(capture) : null, text, h);
      const message: PictureResult = {
        type: 'picture',
        id: run.id,
        epoch: run.epoch,
        outcome: run.outcome,
        capture: run.outcome === 'error' ? null : capture,
        box: run.boxes[0] ?? null,
        diagnostics: run.diagnostics.map((d): PictureDiagnostic => ({ ...d, at: d.at === 'region' ? 'picture' : 'paper' })),
        ms: run.ms,
        ...(slides ? { slides } : {}),
      };
      // reading on to the frame's end, for its slide count (the engine stands just after the picture's page)
      const readOn = slides !== null && slides.count === null && run.outcome !== 'missing';
      tail = readOn ? { id: run.id, epoch: run.epoch, sig: overlaySignature(text), slides, text } : null;
      // the capture's bytes are transferred: what the session still needs of them is read already
      return { message, ...(message.capture ? { transfer: [message.capture.buffer as ArrayBuffer] } : {}), readOn };
    },
    readOn(h, last) {
      // on to the frame's end, where the macros write the count (`<jobname>.tfslides`); then
      // `picture-slides` for the result already sent
      const f = h.vfs.overlayFile(slidesFile(h.jobname));
      const n = f ? readSlides(f) : null;
      if (n === null || !tail) return 'more';
      const t = tail;
      tail = null;
      count = { count: n, sig: t.sig, journal: h.journalLength };
      const slides = slidesWith(t.slides, t.text, n);
      return {
        emit: { type: 'picture-slides', id: t.id, epoch: t.epoch, slides },
        ...(last && last.type === 'picture' && last.id === t.id ? { last: { ...last, slides } } : {}),
      };
    },
    again(m, id, total) {
      // in a beamer frame whose count is not known: typeset again, reading on for it
      if (m.type !== 'picture' || (m.slides && !count)) return null;
      return { ...m, id, ms: { ...m.ms, total, restore: 0, run: 0, from: 'none' } };
    },
    invalidated(j) {
      // in a beamer frame: a change before the frame's end, other than the candidate's own text, may change its slide count
      const lost = count !== null && j < count.journal;
      if (lost) count = null;
      return lost;
    },
    placed(start, end, copy, l, jobname) {
      return frameLine(start, end, copy, l, jobname, frameOf(l));
    },
    reset() {
      tail = null;
      count = null;
    },
  };
}

/**
 * An error in the beamer frame the picture is in at its line of the copy (frame-lines.ts), not
 * the frame's `\end{frame}` (a frame that is not fragile: found from what TeX showed, the whole
 * context, macros.ts CONTEXT_LINES) or a line of `<jobname>.vrb` (a fragile frame). An error at
 * the frame's end not found: at the picture's first line (`start`), with a note. Any other as it is.
 */
function frameLine(start: number, end: number, copy: Uint8Array | undefined, l: RegionLink, jobname: string, inPaper: FrameSpan | undefined): ((x: Diagnostic) => Diagnostic) | null {
  if (!copy || inPaper === undefined) return null;
  const text = binary(copy);
  const frame = framesIn(text).find((f) => f.beginLine <= start && end <= f.endLine);
  if (!frame) return null;
  return (x) => {
    if (!x.line || !x.file) return x;
    const { lineTo: _, ...rest } = x;
    if (frame.fragile && isVrbOf(x.file, jobname)) {
      const line = vrbSourceLine(text, frame, x.line, contextLineText(x.context));
      return line === null ? x : { ...rest, file: l.file, version: l.version, line };
    }
    if (frame.fragile || x.file !== l.file || x.line !== frame.endLine) return x;
    const at = placeInFrame(text, frame, x);
    if (at !== null) return { ...rest, line: lineOf(text, at) };
    return { ...rest, line: start, message: `${x.message}\n(beamer reads a frame before typesetting it, and TeX reported the frame's end, line ${x.line}: where in the frame the error is could not be found.)` };
  };
}

/** Bytes as a string of one character each (0–255), and back. */
function binary(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
}
function unbinary(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

export class PictureSession extends RegionSession<PictureExtra, PictureSessionMessage> {
  constructor(context: SessionContext, parent: Session, o: PictureSessionOptions = {}) {
    super(context, parent, pictureKind(parent, o), { ...o, log: o.log ?? (process.env.TEXFORGE_DEBUG_PICTURE ? (line) => console.error(line) : () => {}) });
  }

  /** The last result sent (tests, the measure). */
  override get lastResult(): PictureResult | null {
    const m = super.lastResult;
    return m?.type === 'picture' ? m : null;
  }
}

/** A picture session derived from `parent` (the host names the parent, never the client). */
export function createPictureSession(context: SessionContext, parent: Session, o: PictureSessionOptions = {}): PictureSession {
  return new PictureSession(context, parent, o);
}
