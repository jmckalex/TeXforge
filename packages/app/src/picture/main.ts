/**
 * A picture window's page (docs/22 §3, §4; main/picture-window.ts, shared/picture-api.ts): one
 * TikZ picture of a paper, typeset in the paper by its picture session.
 *
 * - **The canvas** is the picture's page as the session ships it, drawn by the preview's own
 *   viewer (MuPDF in its raster workers, zoom and pan), with an overlay over it drawn from the
 *   capture: each item's outline, to point at and select.
 * - **The source pane** holds the working copy: the paper's text of the picture plus the edits not
 *   yet applied. Each change goes to the session as the candidate, and the canvas follows.
 * - **The structure list** has the picture's items, each editable or shown, and why.
 * - Selecting in any of the three selects in the others; ⇧-click adds an item, or takes it away.
 * - **Hands** (stage 4, hands.ts): a selected item's points are handles, to drag; the selected
 *   items themselves drag, or nudge with the arrow keys, when every one can move. One drag is one
 *   transaction in the source pane (one Undo there); while TeX catches up, the moved handle and
 *   the item's outline are drawn at once.
 * - **Drawing** (stage 5, draw.ts): the palette's tools write new statements in the picture's
 *   manner, after the selected item or at the end; the **style panel** (style-panel.ts) sets the
 *   selection's style in its own options (packages/tikz style.ts), or the next shape's; **Arrange**
 *   aligns, distributes, orders, groups in a scope, duplicates and deletes; a node's text is edited
 *   in place. Each is one transaction in the source pane. A new picture (Insert → Picture…) starts
 *   empty, on a surface of its own until it has something to typeset.
 * - **Apply** writes the working copy into the paper, through the project window's editor, as one
 *   Undo step there; **Revert** drops the edits; Close asks when there are edits not applied.
 *   A change of the paper's text of the picture in the main window is taken (docs/22 §2.5).
 *
 * - **Named styles** (styles-panel.ts): the Inspector's Styles put a style on the selection or take
 *   it off, edit a style's definition where it is (a preamble style's change held until Apply, in
 *   the source pane's state: preamble-work.ts), and Make Style from Selection… names the selection's
 *   keys. Colour pickers offer the document's own colours first; a custom pick is a new colour.
 * - **Its own menu** (menu.ts, main/picture-menu.ts): what it shows, said to main; its items and
 *   keys come back as commands.
 *
 * The page talks to its session over the port main hands it, and to main only through
 * `window.picture` (Apply with the libraries the picture needs, Save as Figure File…, its state, Close).
 */

import './picture.css';
import { itemOnSlide, slideAfter, slideChoices, specFrom, type SlideState } from './slides.ts';

import { defaultKeymap, history, historyKeymap, indentLess, indentMore, indentWithTab, isolateHistory, redo, redoDepth, selectAll, undo, undoDepth } from '@codemirror/commands';
import { lintGutter, setDiagnostics, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import { Annotation, ChangeSet, EditorSelection, EditorState, Text, Transaction } from '@codemirror/state';
import { drawSelection, EditorView, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view';
import { followAppearance, latex } from '@texforge/editor';
import { createPreviewPane, type PreviewPaneLike } from '@texforge/preview/pane';
import type { PictureLink, PictureResult, PictureSlidesMessage, SessionMessage } from '@texforge/protocol';
import {
  applyAffine,
  applyReplacements,
  clearDecoration,
  DECORATIONS,
  decorationOf,
  deleteItems,
  documentColours,
  namedStyles,
  proposeStyleName,
  bringToFront,
  insertInlineStatement,
  isNodeStatement,
  overlayOf,
  setOverlay,
  layerOf,
  removeInlineItem,
  toEnvironment,
  layersOf,
  libraryFor,
  sendToBack,
  deleteColumn,
  deleteRow,
  insertColumn,
  insertRow,
  makeRepeat,
  matrixOption,
  nodeSpecs,
  numericValues,
  plotsOf,
  rangeOf,
  readPlot,
  referencesTo,
  setCellText,
  setMatrixSep,
  setRepeatCount,
  setRepeatList,
  setRepeatRange,
  setRepeatStep,
  unrollRepeat,
  setPlotDomain,
  setPlotExpression,
  setPlotSamples,
  setPlotSmooth,
  setDecoration,
  frameBefore,
  moveAsBlock,
  duplicateItems,
  groupItems,
  insertNew,
  librariesNeeded,
  mannerOf,
  parsePicture,
  pathLabelTextProblem,
  clearTextWidth,
  lineBreaks,
  nodeTextKeys,
  setNodeTextBreaking,
  reorder,
  setNodeText,
  setShading,
  setStyle,
  shadingOf,
  styleOf,
  toCanvas,
  translateItem,
  ungroup,
  UNIT,
  type DrawStyle,
  type EdgeRoute,
  type Coord,
  type Guide,
  type GuideItem,
  type Frame,
  type Item,
  type ItemMatch,
  type Order,
  type Palette,
  type Picture,
  type Pt,
  type Replacement,
  type StyleField,
  pgfplotsLines,
} from '@texforge/tikz';

import { CORE_PORT_MESSAGE, type CorePortMessage } from '../shared/api.ts';
import { checkDataName, pictureTitle, type PictureWindowApi, type PictureWindowState } from '../shared/picture-api.ts';
import { dragPlaced, dragVertex, handlesOf, moveItems, moveReference, movable, movedWith, nodesByName, nudgeDelta, placedDistance, predictOutline, snapDelta, snapPoints, snapVertex, type Handle, type SnapOptions } from './hands.ts';
import { axesWith, axisShape, canvasTransform, type Box, countRows, itemCount, diffChanges, inspectorWords, itemAt, itemsOf, matchesFor, normalise, outlineOf, paperChanged, structureRows, typesetOf, type Icon, type Outline, type Row, type Typeset } from './model.ts';
import { h, s } from './dom.ts';
import { makeDividers } from './dividers.ts';
import { alignItems, constrain, distributeItems, nodeAt, nodeRefs, shapeCorners, snapDraw, statementFor, toolOfKey, TOOLS, topFrame, type AlignHow, type Drawn, type NodeHit, type Tool } from './draw.ts';
import { FIELD_LABEL, fieldControl, shadingControl, type ColourChoices, type PanelField, type ShadingChoice } from './style-panel.ts';
import { colourNameProblem, effectivePreamble, freeColourName, NO_WORK, preambleWork, setWork, withColour, workOf, type PreambleWork } from './preamble-work.ts';
import { isMaking, makePanel, startMakeStyle, stylesKey, stylesSection, type StylesHost } from './styles-panel.ts';
import { makeKeys } from './styles-model.ts';
import { commandAction, menuState, type Focus } from './menu.ts';
import type { PictureCommand, PictureMenuState } from '../shared/picture-menu-api.ts';
import { checkField, numberField, section, selectField, textField as textInput } from './fields.ts';
import { chooseMove, guideItemsOf } from './smart.ts';
import { chooseLabel, labelsKey, labelsProbe, labelsSection, type LabelsHost } from './labels-section.ts';
import { curveFields, curveHandles, dragCurve, setCurveAngle, setCurveBend, setCurveLooseness, type CurveHandle } from './curve-hands.ts';
import { segmentsKey, segmentsOf, segmentsSection, type SegmentsHost } from './segments-section.ts';
import { dragWidth, widthHandles, widthTarget, type WidthHandle, type WidthSide, type WidthTarget } from './width-hands.ts';
import { clipHandles, clipSelection, clipTarget, clipToRemove, dragClip, draggedShape, removeClip, type ClipHandle, type ClipTarget } from './clip-hands.ts';
import { paperLayers, preambleLinesFor } from './layer-lines.ts';
import { cellAtPoint, matrixView, repeatView, type CellBox, type MatrixView, type RepeatView } from './structure-hands.ts';
import { createDiagramMode, type DiagramMode } from './diagram-mode.ts';
import { isDiagramText } from './diagram-model.ts';
import { DIAGRAM_TEMPLATE_TEXT } from './diagram-templates.ts';
import { dragAngle, dragScale, outlineBox, ownTransform, previewOf, rotateTarget, scaleTarget, setOwnRotation, setOwnScale, svgMatrix, transformHandles, transformTarget, type TransformHandle, type TransformTarget } from './transform-hands.ts';
import { PlotView, type FileEdit, type PlotDrag } from './plot-view.ts';
import { dataExtension, dataField, DataFiles, textString, type SentFile } from './data-files.ts';
import { axisSelection, tableFiles } from './plot-mode.ts';
import { showInsertPlot } from './insert-plot.ts';
import { plotPicture } from './plot-templates.ts';

declare global {
  interface Window {
    picture: PictureWindowApi;
  }
}

const api = window.picture;
const mac = navigator.platform.startsWith('Mac');

// ---------------------------------------------------------------- the page

const titleEl = h('div', { class: 'tp-title', 'data-testid': 'picture-title' });
const pendingChip = h('span', { class: 'tp-chip', 'data-testid': 'picture-pending', hidden: '' }, 'not applied');
const revertBtn = h('button', { class: 'tp-btn', type: 'button', 'data-testid': 'picture-revert', title: 'Drop the changes not yet applied' }, 'Revert');
const applyBtn = h('button', { class: 'tp-btn primary', type: 'button', 'data-testid': 'picture-apply', title: 'Replace the picture in the paper with this text: one Undo step there' }, 'Apply', h('span', { class: 'tp-kbd' }, mac ? '⌘S' : 'Ctrl+S'));
const figureBtn = h('button', { class: 'tp-btn', type: 'button', 'data-testid': 'picture-save-figure', title: 'Write this picture to a file of its own in figures/, and put \\input{figures/…} in its place in the paper' }, 'Save as Figure File…');
// a new picture's place: alone, or in a figure with a caption and a label (Insert → Picture…)
const wrapBox = h('input', { type: 'checkbox', 'data-testid': 'picture-wrap-figure' });
const captionInput = h('input', { type: 'text', class: 'tp-text', placeholder: 'Caption', spellcheck: 'false', 'data-testid': 'picture-caption' });
const labelInput = h('input', { type: 'text', class: 'tp-text short', placeholder: 'label', spellcheck: 'false', 'data-testid': 'picture-label', title: 'The figure’s label, after fig:' });
const freshNote = h('span', { class: 'note' }, 'A new picture: Apply puts it at the cursor in the paper,');
const freshBar = h(
  'div',
  { class: 'tp-fresh', 'data-testid': 'picture-fresh', hidden: '' },
  freshNote,
  h('label', {}, wrapBox, 'in a figure'),
  captionInput,
  h('span', { class: 'note' }, 'fig:'),
  labelInput,
);
const noticeText = h('span', { class: 'tp-grow', 'data-testid': 'picture-notice-text' });
const notice = h('div', { class: 'tp-notice', 'data-testid': 'picture-notice', hidden: '' }, noticeText);
const hint = h('span', { class: 'tp-hint', 'data-testid': 'picture-hint' }, 'Click an item to select it (⇧-click for more), then drag its handles or the item itself; the arrow keys nudge it.');
hint.title = hint.textContent ?? '';
const snapBox = h('input', { type: 'checkbox', checked: '', 'data-testid': 'picture-snap-grid' });
const snapPointsBox = h('input', { type: 'checkbox', checked: '', 'data-testid': 'picture-snap-points' });
const gridSelect = h('select', { 'data-testid': 'picture-grid', title: 'The grid a dragged point snaps to, and an arrow key’s step, in the picture’s units' });
const snapping = h(
  'span',
  { class: 'tp-snap', title: 'Snapping while dragging: hold ⌥ to turn it off, ⇧ to keep a point level or upright' },
  h('label', {}, snapBox, 'Snap to grid'),
  gridSelect,
  h('label', {}, snapPointsBox, 'to points'),
);
const gridShow = h('input', { type: 'checkbox', 'data-testid': 'picture-show-grid' });
const gridToggle = h('label', { class: 'tp-snap', title: 'Draw the grid over the canvas' }, gridShow, 'Grid');
const zoomOut = h('button', { type: 'button', title: 'Zoom out', 'data-testid': 'picture-zoom-out' }, '−');
const zoomLabel = h('output', { 'data-testid': 'picture-zoom' }, '');
const zoomIn = h('button', { type: 'button', title: 'Zoom in', 'data-testid': 'picture-zoom-in' }, '+');
const zoomFit = h('button', { type: 'button', title: 'Fit the picture in the window', 'data-testid': 'picture-zoom-fit' }, 'Fit');
// a picture in a beamer frame (stage 8b): its slides
const slidePrev = h('button', { type: 'button', title: 'The slide before', 'aria-label': 'The slide before', 'data-testid': 'picture-slide-prev' }, '‹');
const slideSelect = h('select', { 'data-testid': 'picture-slide', title: 'The slide of the frame shown: items not on it are faint, and have no handles' });
const slideNext = h('button', { type: 'button', title: 'The slide after', 'aria-label': 'The slide after', 'data-testid': 'picture-slide-next' }, '›');
const slideBox = h('span', { class: 'tp-seg tp-slides', hidden: '', 'data-testid': 'picture-slides' }, slidePrev, slideSelect, slideNext);
const canvasBox = h('div', { class: 'tp-canvas', 'data-testid': 'picture-canvas', tabindex: '-1' });
const waiting = h('div', { class: 'tp-waiting', 'data-testid': 'picture-waiting' }, 'Typesetting the picture in the paper…');
const editorBox = h('div', { class: 'tp-editor' });
const tree = h('ul', { class: 'tp-tree', 'data-testid': 'picture-structure', role: 'listbox', 'aria-label': 'Items of the picture' });
const counts = h('span', { 'data-testid': 'picture-counts' });
const inspector = h('div', { class: 'tp-inspector', 'data-testid': 'picture-inspector' });
const tabInspector = h('button', { type: 'button', class: 'on', 'data-testid': 'picture-tab-inspector' }, 'Inspector');
const tabArrange = h('button', { type: 'button', 'data-testid': 'picture-tab-arrange' }, 'Arrange');
const foldBtn = h('button', { type: 'button', class: 'tp-fold', title: 'Fold the panel away (the canvas and the source get its room)', 'aria-label': 'Fold the panel', 'aria-expanded': 'true', 'data-testid': 'picture-inspector-fold' }, '▾');
const tabs = h('div', { class: 'tp-tabs', role: 'tablist' }, tabInspector, tabArrange, foldBtn);
foldBtn.addEventListener('click', () => {
  const folded = inspector.classList.toggle('folded');
  queueMicrotask(sendMenu);
  foldBtn.textContent = folded ? '▸' : '▾';
  foldBtn.setAttribute('aria-expanded', String(!folded));
  foldBtn.title = folded ? 'Show the panel again' : 'Fold the panel away (the canvas and the source get its room)';
});
const palette = h('nav', { class: 'tp-tools', 'data-testid': 'picture-tools', 'aria-label': 'Tools' });
const statusWords = h('span', { 'data-testid': 'picture-status' });
/** Words for the status line that outlast the run an edit starts (in place of "Typesetting…" and "Typeset in …"). */
let heldWords: string | null = null;
function holdWords(words: string): void {
  heldWords = words;
  statusWords.textContent = words;
}
const statusError = h('span', { class: 'err', 'data-testid': 'picture-error' });
const statusPending = h('span', { class: 'pending' });
canvasBox.append(waiting);

const root = document.getElementById('root')!;
const canvasBar = h('div', { class: 'tp-canvasbar' }, hint, h('span', { class: 'tp-barcontrols' }, slideBox, snapping, gridToggle, h('span', { class: 'tp-seg' }, zoomOut, zoomLabel, zoomIn, zoomFit)));
const sourcePane = h('div', { class: 'tp-source' }, h('div', { class: 'tp-phead' }, h('b', {}, 'Source'), h('span', {}, 'the working copy of this picture; Apply puts it into the paper')), editorBox);
const sideHeading = h('h3', {}, 'Structure', counts);
const sidePanel = h('aside', { class: 'tp-side' }, sideHeading, tree, tabs, inspector);
const centre = h('div', { class: 'tp-centre' }, canvasBar, canvasBox, sourcePane);
const body = h('div', { class: 'tp-body' }, palette, centre, sidePanel);
// the dividers on the source pane's top, the side panel's edge, and above the Inspector's tabs (dividers.ts)
const dividers = makeDividers({ root, body, centre, canvasBar, side: sidePanel, heading: sideHeading, tabs, inspector, source: sourcePane });
centre.insertBefore(dividers.source, sourcePane);
body.insertBefore(dividers.side, sidePanel);
sidePanel.insertBefore(dividers.inspector, tabs);
root.append(
  h('header', { class: 'tp-bar' }, titleEl, h('span', { class: 'tp-chip', title: 'Typeset in the paper itself, at its place: the paper’s preamble, macros, fonts and line width' }, 'in the paper'), pendingChip, h('span', { class: 'tp-grow' }), figureBtn, revertBtn, applyBtn),
  freshBar,
  notice,
  body,
  h('footer', { class: 'tp-status' }, statusWords, statusPending, statusError),
);

// ---------------------------------------------------------------- state

let picture: PictureWindowState | null = null;
/** The paper's text of the picture as last reported: what the edits are made against. */
let base = '';
/** The edits from `base` to the source pane's text. */
let pending = ChangeSet.empty(0);
/** Where the picture is in the paper (the session's last `picture-link`), for opening again on a new port. */
let link: { file: string; version: number; from: number; to: number } | null = null;
let gone = false;
/** After an Apply: the paper should soon hold this text; the session is not told to follow the paper before. */
let applied: string | null = null;
/** The paper's text while the user is asked what to keep. */
let conflict: string | null = null;
let parsed: Picture = parsePicture('');
let typeset: Typeset | null = null;
let rows: Row[] = [];
let selected: number | null = null;
/** Other items selected with ⇧-click: they move with the selected one. */
let also: number[] = [];
/** The typeset items by the parsed ones (when they have the same items in the same order). */
let matches = new Map<unknown, ItemMatch>();
/** The grid's step, in the picture's units. */
let grid = 0.25;
let port: MessagePort | null = null;
let textId = 0;
/** The texts sent as candidates, by id (null: the paper's own, sent as null). */
const sent = new Map<number, string | null>();
let sentNull = true;
/** The candidate being typeset (a drag sends the next only once it is back), and the newest one waiting. */
let inflight: { id: number; at: number } | null = null;
let queued: { text: string; files?: SentFile[] } | null = null;
/** The data files' texts each candidate was sent with (data-files.ts), by id. */
const sentData = new Map<number, ReadonlyMap<string, Text>>();
let pane: PreviewPaneLike | null = null;
let pinned = false;
let xeWarned = false;
/** The source pane's selection is being set from the list or the canvas. */
let selecting = false;
/** The palette's tool. */
let tool: Tool = 'select';
/** A new picture (Insert → Picture…) until its first Apply: its place in the paper is empty. */
let fresh = false;
/** A tikz-cd diagram (docs/24 §4): the window is in its diagram mode (diagram-mode.ts), which draws the canvas's overlay, the list and the Inspector. */
let cd: DiagramMode | null = null;
/** The paper's preamble as the window has it (opened with; after an Apply, with the preamble work made). */
let paperPre = '';
/** View → Smart Guides, View → Hints. */
let guidesOn = true;
let hintsOn = true;

/** A change of the source pane's text that comes from the paper, not from the user. */
const fromPaper = Annotation.define<boolean>();

// ---------------------------------------------------------------- the source pane

const sheet = new CSSStyleSheet();
sheet.replaceSync(':host { display: flex; flex-direction: column; height: 100%; }');
// CodeMirror's style sheets: in a shadow root adopted sheets, which the page's policy allows (a
// <style> element in the document it refuses), as in the Snippets page
const editorHost = h('div', { class: 'tp-editor-host' });
editorBox.append(editorHost);
const shadow = editorHost.attachShadow({ mode: 'open' });
shadow.adoptedStyleSheets = [sheet];

const theme = EditorView.theme({
  '&': { height: '100%', fontSize: '12.5px' },
  '.cm-scroller': { fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace', lineHeight: '1.5' },
});

const view = new EditorView({
  parent: shadow,
  root: shadow,
  state: EditorState.create({
    doc: '',
    extensions: [
      lineNumbers(),
      history(),
      drawSelection(),
      highlightActiveLine(),
      EditorState.tabSize.of(4),
      keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
      preambleWork,
      latex(),
      lintGutter(),
      dataExtension,
      theme,
      followAppearance(),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) {
          for (const tr of u.transactions) {
            if (!tr.docChanged || tr.annotation(fromPaper)) continue;
            try {
              pending = pending.compose(tr.changes);
            } catch {
              pending = diffChanges(base, tr.newDoc.toString());
            }
          }
          const typed = u.transactions.some((tr) => tr.docChanged && !tr.annotation(fromPaper));
          reparse();
          sendText();
          if (typed && !selecting) select(itemAt(parsed, u.state.selection.main.head), 'source');
          else render();
        } else if (u.transactions.some((tr) => tr.effects.some((e) => e.is(setWork))) || u.state.field(dataField) !== u.startState.field(dataField)) {
          // a change of the preamble's styles or colours only, or of a data file (or its Undo): typeset again with it
          sendText();
          inspectorKey = '';
          render();
        } else if (u.selectionSet && !selecting) select(itemAt(parsed, u.state.selection.main.head), 'source');
      }),
    ],
  }),
});
view.contentDOM.dataset['testid'] = 'picture-source';

/** The data files the picture's plots read (docs/26 P5; data-files.ts). */
const data = new DataFiles({
  read: (written) => api.readData(written),
  state: () => view.state,
  dispatch: (spec) => {
    const before = view.state.field(dataField);
    view.dispatch({ ...spec, annotations: Transaction.addToHistory.of(false) });
    // a file read (or read again): the typeset made with the project's text of it has its points from it now
    if (typeset && typeset.data === before && typeset.marked && typeset.capture) {
      const now = view.state.field(dataField);
      typeset = { ...typeset, axes: axesWith(typeset.pic, typeset.marked, typeset.capture, { text: data.lookup(now), why: (n) => data.why(n) }), data: now };
    }
  },
  changed: () => {
    if (typeset && typeset.data === view.state.field(dataField) && typeset.marked && typeset.capture) {
      const now = view.state.field(dataField);
      typeset = { ...typeset, axes: axesWith(typeset.pic, typeset.marked, typeset.capture, { text: data.lookup(now), why: (n) => data.why(n) }) };
    }
    updatePending();
    render();
  },
});
window.addEventListener('focus', () => data.reread());

function doc(): string {
  return view.state.doc.toString();
}

/** Replace the source pane's text with the paper's, outside the undo history. */
function takePaper(text: string): void {
  const changes = diffChanges(doc(), text);
  if (!changes.empty) view.dispatch({ changes, annotations: [fromPaper.of(true), Transaction.addToHistory.of(false)] });
}

function reparse(): void {
  parsed = parsePicture(doc());
  data.want(tableFiles(parsed));
}

/** The parse of a text: the source pane's own when it is that text. */
function parseFor(text: string): Picture {
  return text === parsed.text ? parsed : parsePicture(text);
}

// ---------------------------------------------------------------- the session

function send(m: unknown): void {
  port?.postMessage(m);
}

// ---------------------------------------------------------------- the preamble's styles and colours (preamble-work.ts)

/** The preamble work in the source pane's state. */
function work(): PreambleWork {
  return workOf(view.state);
}

/** The paper's preamble with the work made, and the work still to Apply. */
function eff(): ReturnType<typeof effectivePreamble> {
  return effectivePreamble(paperPre, work());
}

/** The paper's colours (its preamble's with the window's new ones, the picture's), for the pickers and for reading bare colour keys. */
let paletteCache: { pre: string; text: string; palette: Palette; names: ReadonlySet<string> } | null = null;
function docPalette(): Palette {
  const pre = eff().preamble;
  const text = doc();
  if (paletteCache?.pre !== pre || paletteCache.text !== text) {
    const p = documentColours(pre, text);
    paletteCache = { pre, text, palette: p, names: new Set(p.colours.map((c) => c.name)) };
  }
  return paletteCache.palette;
}
/**
 * The colour names of the paper (its preamble with the window's new colours) and of the picture
 * (colours.ts): a bare `ink` the paper defines is a stroke colour, for style.ts's `styleOf` and
 * `setStyle` and the named-style functions alike. Cached with the palette, by the preamble and the text.
 */
function docColours(): ReadonlySet<string> {
  docPalette();
  return paletteCache!.names;
}

/** The colour pickers' choices: the document's colours, and a custom pick defined as a new colour on Apply. */
function colourChoices(): ColourChoices {
  return {
    palette: docPalette(),
    proposed: freeColourName(docColours()),
    define: (name, hex) => {
      const problem = colourNameProblem(name, docColours());
      if (problem) {
        statusWords.textContent = `Not defined: ${problem}`;
        return null;
      }
      const next = withColour(work(), { name, hex: hex.toLowerCase() });
      if (!next) {
        statusWords.textContent = 'Not defined: too many new colours at once; Apply first';
        return null;
      }
      // the colour first (its own Undo step), then the field set with it
      view.dispatch({ effects: setWork.of(next), userEvent: 'input.colour' });
      statusWords.textContent = `A new colour “${name}”: Apply defines it in the main file’s preamble`;
      return name;
    },
  };
}

/** Edits not applied: the text, or the preamble's styles and colours. */
function dirty(): boolean {
  return doc() !== base || eff().pending !== NO_WORK || data.dirty();
}

/** The work as the candidate carries it ('' for none), to know when it changed. */
let sentWork = '';
const workKey = (w: PreambleWork): string => (w === NO_WORK ? '' : JSON.stringify(w));

/** The candidate: the source pane's text, or the paper's (null) when it is the same. */
function sendText(): void {
  updatePending();
  if (!port || !link || gone) return;
  const text = doc();
  const w = workKey(eff().pending);
  // a data file's text the session does not have yet goes with the candidate
  if (data.unsent().length > 0) {
    // sent below
  } else if (text === base) {
    if (applied !== null) return;
    if (sentNull && w === sentWork) return;
  } else if (!sentNull && sent.get(textId) === text && w === sentWork) {
    // sent already, as a drag's last candidate
    queued = null;
    return;
  }
  post(text);
}

/** Send a candidate (`moved`: a drag's texts of data files, in place of the working ones). */
function post(text: string, slide?: number, moved: readonly SentFile[] = []): void {
  const own = text === base ? null : text;
  sentNull = own === null;
  sent.set(++textId, own);
  for (const id of sent.keys()) if (id < textId - 32) sent.delete(id);
  const field = view.state.field(dataField);
  // the data files' texts this candidate is typeset with: the window's, or the drag's
  let snapshot: ReadonlyMap<string, Text> = field;
  if (moved.length > 0) {
    const m = new Map(field);
    for (const f of moved) m.set(f.file, Text.of(f.text.split('\n')));
    snapshot = m;
  }
  sentData.set(textId, snapshot);
  for (const id of sentData.keys()) if (id < textId - 32) sentData.delete(id);
  inflight = { id: textId, at: performance.now() };
  queued = null;
  const files = data.unsent(moved);
  data.sent(files);
  // the preamble's styles and colours not applied yet: the session defines them at \begin{document}
  const w = eff().pending;
  sentWork = workKey(w);
  const preamble = w === NO_WORK ? {} : { preamble: { styles: w.styles, colours: w.colours } };
  send({ type: 'picture-text', id: textId, text: own, ...(slide !== undefined ? { slide } : {}), ...preamble, ...(files.length > 0 ? { files } : {}) });
}

// ---------------------------------------------------------------- slides (stage 8b)

/** The slide asked for (null: the session's choice, the first the picture is on). */
let slideAsked: number | null = null;
/** The slides of the result shown, when the picture is in a beamer frame. */
let slideState: SlideState | null = null;

/** Show slide `n`: the same text, a new id, the slide (the session keeps it for the edits after). */
function goSlide(n: number): void {
  if (!port || !link || gone || n < 1) return;
  slideAsked = n;
  post(doc(), n);
  drawSlides();
}

function drawSlides(): void {
  const st = slideState?.slides;
  slideBox.hidden = !st;
  if (!st) return;
  const shown = slideAsked ?? st.slide;
  const choices = slideChoices(st);
  if (!choices.includes(shown)) choices.push(shown);
  const want = choices.map((n) => `${n}`).join(',') + (st.count === null ? '?' : '');
  if (slideSelect.dataset['choices'] !== want) {
    slideSelect.dataset['choices'] = want;
    slideSelect.replaceChildren(...choices.map((n) => h('option', { value: String(n) }, st.count === null ? `Slide ${n} of …` : `Slide ${n} of ${st.count}`)));
  }
  slideSelect.value = String(shown);
  slidePrev.disabled = shown <= 1;
  slideNext.disabled = st.count !== null && shown >= st.count;
}
slideSelect.addEventListener('change', () => goSlide(Number(slideSelect.value)));
slidePrev.addEventListener('click', () => goSlide((slideAsked ?? slideState?.slides.slide ?? 1) - 1));
slideNext.addEventListener('click', () => goSlide((slideAsked ?? slideState?.slides.slide ?? 0) + 1));

/** The item at `i` of the source pane's parse on the slide shown (null: on it, or not known). */
function onSlide(i: number): { off: boolean; words: string } | null {
  if (!slideState || !typeset || slideState.text !== typeset.text) return null;
  return itemOnSlide(slideState, i, itemsOf(parsed).length);
}

/** A text to typeset while dragging: one run at a time, the newest next (the session takes only the latest). */
function sendCandidate(text: string, files: readonly SentFile[] = []): void {
  if (!port || !link || gone) return;
  if (inflight && performance.now() - inflight.at < 4000) {
    queued = { text, files: [...files] };
    return;
  }
  if (sent.get(textId) === (text === base ? null : text) && data.unsent(files).length === 0) return;
  post(text, undefined, files);
}

function updatePending(): void {
  const d = dirty();
  pendingChip.hidden = !d;
  pendingChip.classList.toggle('pending', d);
  revertBtn.disabled = !d;
  applyBtn.disabled = gone || !d;
  figureBtn.disabled = gone;
  const pre = eff();
  statusPending.textContent = d ? (pre.pending !== NO_WORK ? 'Changes not yet applied to the paper, its preamble’s styles or colours among them' : 'Changes not yet applied to the paper') : '';
  if (pre.failed.length > 0) statusPending.textContent += ` (${pre.failed.join(', ')} cannot be made in the preamble now)`;
  api.pending(d);
  sendMenu();
}

function connect(p: MessagePort): void {
  port?.close();
  port = p;
  // a new session: its pages start again, in a new viewer
  sent.clear();
  sentData.clear();
  data.newSession();
  sentNull = true;
  newPane();
  p.onmessage = (e: MessageEvent) => receive(e.data as SessionMessage | PictureLink | PictureResult | PictureSlidesMessage);
  p.start();
  const at = link ?? (picture ? { file: picture.file, version: picture.version, from: picture.from, to: picture.to } : null);
  if (!at) return;
  slideState = null;
  drawSlides();
  send({ type: 'picture-open', file: at.file, version: Math.max(1, at.version), from: at.from, to: at.to, ...(slideAsked !== null ? { slide: slideAsked } : {}) });
  send({ type: 'picture-view', visible: true });
}

function receive(m: SessionMessage | PictureLink | PictureResult | PictureSlidesMessage): void {
  switch (m.type) {
    case 'picture-link':
      linkMessage(m);
      return;
    case 'picture-slides':
      // the count, learnt after the result went out
      if (slideState && m.id === slideState.id) {
        slideState = { ...slideState, slides: m.slides };
        drawSlides();
        render();
      }
      return;
    case 'picture':
      result(m);
      return;
    case 'page':
    case 'resources':
    case 'invalidated':
      pane?.receive(m);
      if (m.type === 'page') queueMicrotask(placeOverlay);
      return;
    case 'status':
      pane?.receive(m);
      if (m.phase === 'booting') statusWords.textContent = 'Starting: the paper is typeset up to the picture…';
      else if (m.phase === 'typesetting') statusWords.textContent = heldWords ?? 'Typesetting…';
      else if (m.phase === 'failed') {
        statusWords.textContent = 'The picture cannot be typeset';
        showNotice(`The picture cannot be typeset: ${m.detail ?? 'the session stopped'}.`, 'error');
        waiting.textContent = m.detail ?? 'The picture cannot be typeset.';
      }
      return;
    case 'diagnostics': {
      const first = m.items.find((d) => d.severity === 'error' || d.kind === 'internal');
      if (first) showNotice(first.message.replace(/^picture session: /, ''), first.severity === 'error' ? 'error' : 'warning');
      return;
    }
    default:
      return;
  }
}

// ---------------------------------------------------------------- the link (docs/22 §2.5)

function linkMessage(m: PictureLink): void {
  if (m.state === 'gone') {
    gone = true;
    link = null;
    updatePending();
    showNotice('The picture is no longer in the paper: it was deleted in the main window, or replaced with the text around it. Your text is still here to copy; Apply is off.', 'error', [
      { label: 'Close Without Applying', run: () => api.close(), id: 'picture-discard' },
    ]);
    return;
  }
  gone = false;
  link = { file: m.file, version: m.version, from: m.from, to: m.to };
  const paper = normalise(m.text);
  const mine = doc();
  if (applied !== null && paper === applied) {
    applied = null;
    base = paper;
    pending = ChangeSet.empty(paper.length);
    hideNotice();
    statusWords.textContent = 'Applied: one Undo in the main window takes it back';
    sendText();
    return;
  }
  applied = null;
  if (conflict !== null) {
    // still asked: the latest of the paper's texts is the one offered
    conflict = paper;
    return;
  }
  const outcome = paperChanged(base, mine, pending, paper);
  const before = base;
  base = paper;
  switch (outcome.kind) {
    case 'unchanged':
      break;
    case 'same':
      pending = ChangeSet.empty(paper.length);
      break;
    case 'follow':
      pending = ChangeSet.empty(paper.length);
      takePaper(paper);
      if (m.state === 'changed') statusWords.textContent = 'The picture changed in the main window; this window follows it';
      break;
    case 'merged':
      pending = outcome.pending;
      view.dispatch({ changes: outcome.changes, annotations: [fromPaper.of(true), Transaction.addToHistory.of(false)] });
      showNotice('The picture changed in the main window, away from your changes here: both are kept. Apply puts them into the paper.', 'info', [{ label: 'OK', run: hideNotice, id: 'picture-notice-ok' }]);
      break;
    case 'conflict':
      conflict = paper;
      // the base stays what the edits were made against until the user says
      base = before;
      showNotice('The picture changed in the main window where you have changes here too.', 'warning', [
        { label: 'Keep Mine', run: keepMine, id: 'picture-keep-mine' },
        { label: 'Take the Paper’s', run: takePapers, id: 'picture-take-paper' },
      ]);
      break;
  }
  sendText();
}

/** Keep Mine: the paper's text becomes the base; Apply will replace it with this window's. */
function keepMine(): void {
  if (conflict === null) return;
  base = conflict;
  conflict = null;
  pending = diffChanges(base, doc());
  hideNotice();
  sendText();
}

/** Take the Paper's: this window's text becomes the paper's (Undo in the source pane brings it back). */
function takePapers(): void {
  if (conflict === null) return;
  const paper = conflict;
  conflict = null;
  base = paper;
  pending = diffChanges(paper, doc());
  view.dispatch({ changes: diffChanges(doc(), paper), userEvent: 'input.paper' });
  hideNotice();
}

// ---------------------------------------------------------------- results

function textOf(id: number): string | undefined {
  if (id === 0) return base;
  if (!sent.has(id)) return undefined;
  return sent.get(id) ?? base;
}

/** The last result heard (the tests' probe says it when a wait for TeX fails). */
let lastResult: { id: number; outcome: string; slide: number | null } | null = null;

function result(m: PictureResult): void {
  lastResult = { id: m.id, outcome: m.outcome, slide: m.slides?.slide ?? null };
  if (inflight && m.id >= inflight.id) {
    inflight = null;
    if (queued !== null) post(queued.text, undefined, queued.files);
  }
  const text = textOf(m.id);
  if (text === undefined) return;
  if (m.slides) {
    slideState = { id: m.id, text, slides: m.slides };
    // a slide past the frame's count: its last
    const last = slideAfter(m.outcome, m.slides, slideAsked);
    if (last !== null) {
      goSlide(last);
      return;
    }
  } else if (m.outcome === 'ok') slideState = null;
  drawSlides();
  const errors = m.diagnostics.filter((d) => d.at === 'picture' && d.severity === 'error');
  if (m.outcome === 'ok' && m.capture && m.box) {
    const snapshot = sentData.get(m.id) ?? view.state.field(dataField);
    typeset = typesetOf(text, m.capture, m.box, { text: data.lookup(snapshot), why: (n) => data.why(n) }, snapshot);
    waiting.hidden = true;
    statusError.textContent = '';
    view.dispatch(setDiagnostics(view.state, []));
    statusWords.textContent = heldWords ?? `Typeset in ${Math.round(m.ms.total)} ms`;
    heldWords = null;
    if (typeset.match.capture.engine === 'xetex' && !xeWarned) {
      xeWarned = true;
      showNotice('This paper is typeset with XeLaTeX: each picture window holds about 550 MB while it is open. Close picture windows you are not using.', 'info', [{ label: 'OK', run: hideNotice, id: 'picture-notice-ok' }]);
    }
  } else if (m.outcome === 'error') {
    const first = errors[0] ?? m.diagnostics.find((d) => d.severity === 'error');
    statusError.textContent = first ? `${first.line ? `Line ${first.line}: ` : ''}${first.message.split('\n')[0]}` : 'An error in the picture';
    heldWords = null;
    statusWords.textContent = 'Not typeset: the last picture that was is shown';
    const cm: CmDiagnostic[] = [];
    const d = view.state.doc;
    for (const e of errors) {
      if (!e.line || e.line < 1 || e.line > d.lines) continue;
      const line = d.line(e.line);
      cm.push({ from: line.from, to: Math.max(line.from, line.to), severity: 'error', message: e.message });
    }
    view.dispatch(setDiagnostics(view.state, cm));
  } else {
    heldWords = null;
    statusWords.textContent = 'Not typeset';
    showNotice('The picture was not typeset: the paper does not reach it here. Is it inside \\iffalse, or in a file the paper does not read?', 'warning');
  }
  // a diagram's edit of the grid waits for this run (docs/24 §3.9)
  cd?.ran(text, m.outcome);
  render();
  if (nudging) nudge(null, false);
}

// ---------------------------------------------------------------- the canvas

/** The canvas's margin round the picture's page, px; a diagram's is wider, for its headings and the row and column beyond. */
const CANVAS_MARGIN = 56;
const DIAGRAM_MARGIN = 96;

function newPane(): void {
  pane?.dispose();
  for (const c of [...canvasBox.children]) if (c !== waiting) c.remove();
  pinned = false;
  typeset = null;
  waiting.hidden = false;
  pane = createPreviewPane(
    {
      // the viewer asks only for shared objects it lacks; nothing else goes to a picture session
      send: (m) => {
        if (m.type === 'resource') send(m);
      },
      reveal: () => undefined,
      pagesShown: (state) => {
        root.dataset['drawn'] = state;
        if (state === 'shown' && !pinned) {
          pinned = true;
          // fitted once; then a picture that grows keeps its scale
          requestAnimationFrame(() => pinZoom());
        }
      },
    },
    // a margin round the page: room to draw beside the picture without zooming out
    { zoom: 'fit-page', workers: 1, padding: cd ? DIAGRAM_MARGIN : CANVAS_MARGIN },
  );
  pane.mount(canvasBox);
}

interface Viewer {
  controller: { layout: { zoom: number }; setZoom(z: number | 'fit-page'): void };
}
function viewer(): Viewer | null {
  const el = canvasBox.querySelector('.tfv-root') as (HTMLElement & { texforgeViewer?: Viewer }) | null;
  return el?.texforgeViewer ?? null;
}
function pinZoom(): void {
  const v = viewer();
  if (!v) return;
  // a small picture fitted to the window is drawn very large: at most 400 %
  v.controller.setZoom(Math.min(4, v.controller.layout.zoom));
  showZoom();
}
function showZoom(): void {
  // an empty picture's surface: its own scale, FREE_SCALE px to the point (the page's 100% is a
  // px to the PDF point: within half a percent of it); the zoom buttons have no page to act on
  const z = free ? FREE_SCALE : viewer()?.controller.layout.zoom;
  zoomLabel.textContent = z ? `${Math.round(z * 100)}%` : '';
  for (const b of [zoomIn, zoomOut, zoomFit]) b.disabled = free;
  // handles keep their size on the screen; the grid covers what is in view
  drawHands();
  drawGrid();
}
zoomIn.addEventListener('click', () => {
  pane?.command('zoom-in');
  showZoom();
});
zoomOut.addEventListener('click', () => {
  pane?.command('zoom-out');
  showZoom();
});
zoomFit.addEventListener('click', () => {
  pane?.command('zoom-fit-page');
  requestAnimationFrame(() => pinZoom());
});
canvasBox.addEventListener('wheel', () => requestAnimationFrame(showZoom), { passive: true });
canvasBox.addEventListener('scroll', () => requestAnimationFrame(drawGrid), { passive: true, capture: true });
new ResizeObserver(() => {
  if (free) drawOverlay();
  else drawGrid();
}).observe(canvasBox);

const overlay = s('svg', { class: 'tp-overlay', 'data-testid': 'picture-overlay' });
const overlayItems = s('g');
const overlaySel = s('g');
const overlayHands = s('g', { class: 'hands', 'data-testid': 'picture-handles' });
const overlayDrag = s('g', { class: 'drag' });
const overlayGrid = s('g', { class: 'grid', 'data-testid': 'picture-grid-lines' });
const overlayRoot = s('g');
overlayRoot.append(overlayGrid, overlayItems, overlaySel, overlayHands, overlayDrag);
overlay.append(overlayRoot);
/** A drag just ended: the click that follows it selects nothing. */
let justDragged = false;
overlay.addEventListener('click', (e) => {
  if ((e.target as Element).closest('[data-handle], [data-plot], [data-width]')) e.stopPropagation();
  if (justDragged) return;
  // an item's hit area, not the viewer's page round the overlay (its data-index is the page's)
  const g = (e.target as Element).closest('[data-index]');
  if (!g || !overlay.contains(g)) return;
  e.stopPropagation();
  const i = Number(g.getAttribute('data-index'));
  labelClicked(i, e);
  if (e.shiftKey) toggle(i);
  else select(i, 'canvas');
});

/** A click on an item: the label on its path under the pointer, if any, chosen in the Inspector's Labels section. */
function labelClicked(i: number, e: MouseEvent): void {
  const item = itemsOf(parsed)[i]?.item;
  const m = item ? matches.get(item) : undefined;
  const raw = canvasAt(e);
  const hit = raw && m && typeset?.text === doc() ? nodeAt([m], raw, 2 * px()) : null;
  chooseLabel(doc(), parsed, item?.kind === 'statement' ? item : null, hit?.spec ?? null);
}
canvasBox.addEventListener('click', (e) => {
  if (justDragged || e.shiftKey) return;
  if ((e.target as Element).closest('.tfv-page')) select(null, 'canvas');
});

/** The overlay in the viewer's page element (made again by the viewer at times); on a surface of its own while the picture is empty. */
function placeOverlay(): void {
  if (free) {
    if (overlay.parentElement !== canvasBox) canvasBox.append(overlay);
    return;
  }
  const page = canvasBox.querySelector('.tfv-page[data-index="0"]');
  if (page && overlay.parentElement !== page) page.append(overlay);
}

/**
 * An empty picture (a new one, or one with nothing drawn yet) has no page to show: the overlay
 * covers the canvas, 2 px to the point, the picture's origin left of the middle and below it.
 */
let free = false;
const FREE_SCALE = 2;
function emptyPicture(t: Typeset | null): boolean {
  if (!t) return fresh;
  const b = t.match.capture.bbox;
  return !b || b[2] - b[0] < 0.5 || b[3] - b[1] < 0.5;
}
function setFree(on: boolean): void {
  if (on) {
    waiting.textContent = 'An empty picture: draw in it with the tools on the left, or type in the source pane.';
    waiting.hidden = false;
  }
  if (on === free) return;
  free = on;
  canvasBox.classList.toggle('free', on);
  overlay.classList.toggle('free', on);
  showZoom();
  if (on) overlay.removeAttribute('viewBox');
  else {
    waiting.hidden = true;
    // the first page with something on it: fitted
    pinned = false;
    requestAnimationFrame(() => {
      pane?.command('zoom-fit-page');
      requestAnimationFrame(() => pinZoom());
    });
  }
  placeOverlay();
}

/** The drawn grid: lines a grid step apart in the picture's units, the axes darker, over what is in view. */
function drawGrid(): void {
  overlayGrid.replaceChildren();
  if (cd || (!gridShow.checked && !free)) return;
  const m = overlayRoot.getScreenCTM();
  if (!m) return;
  const r = canvasBox.getBoundingClientRect();
  const inv = m.inverse();
  const corners = [new DOMPoint(r.left, r.top), new DOMPoint(r.right, r.bottom)].map((p) => p.matrixTransform(inv));
  const [x0, x1] = [Math.min(corners[0]!.x, corners[1]!.x), Math.max(corners[0]!.x, corners[1]!.x)];
  const [y0, y1] = [Math.min(corners[0]!.y, corners[1]!.y), Math.max(corners[0]!.y, corners[1]!.y)];
  const f = topFrame(parsed, matches);
  const o = toCanvas(f, [0, 0]);
  const sx = toCanvas(f, [f[6] * grid, f[7] * grid]);
  const sy = toCanvas(f, [f[8] * grid, f[9] * grid]);
  const dx = sx[0] - o[0];
  const dy = sy[1] - o[1];
  // an axis-parallel frame only, and not too many lines
  if (Math.abs(sx[1] - o[1]) > 1e-6 || Math.abs(sy[0] - o[0]) > 1e-6 || Math.abs(dx) < 0.5 || Math.abs(dy) < 0.5) return;
  if ((x1 - x0) / Math.abs(dx) + (y1 - y0) / Math.abs(dy) > 600) return;
  const major = Math.round(1 / grid);
  for (let k = Math.ceil((x0 - o[0]) / dx); o[0] + k * dx <= x1; k++) {
    const x = String(o[0] + k * dx);
    overlayGrid.append(s('line', { x1: x, x2: x, y1: String(y0), y2: String(y1), class: k === 0 ? 'axis' : major > 0 && k % major === 0 ? 'major' : '' }));
  }
  for (let k = Math.ceil((y0 - o[1]) / dy); o[1] + k * dy <= y1; k++) {
    const y = String(o[1] + k * dy);
    overlayGrid.append(s('line', { y1: y, y2: y, x1: String(x0), x2: String(x1), class: k === 0 ? 'axis' : major > 0 && k % major === 0 ? 'major' : '' }));
  }
}
gridShow.addEventListener('change', () => drawGrid());
new MutationObserver(() => placeOverlay()).observe(canvasBox, { childList: true, subtree: true });

function drawOverlay(): void {
  overlayItems.replaceChildren();
  overlaySel.replaceChildren();
  const t = typeset;
  matches = t ? matchesFor(parsed, t) : new Map();
  setFree(emptyPicture(t));
  const transform = free ? `matrix(${FREE_SCALE} 0 0 ${-FREE_SCALE} ${Math.round(canvasBox.clientWidth * 0.3)} ${Math.round(canvasBox.clientHeight * 0.65)})` : t ? canvasTransform(t) : null;
  if (!transform) {
    drawGrid();
    drawHands();
    return;
  }
  if (!free && t) {
    overlay.setAttribute('viewBox', `0 0 ${t.box[2] - t.box[0]} ${t.box[3] - t.box[1]}`);
    overlay.setAttribute('preserveAspectRatio', 'none');
  }
  overlayRoot.setAttribute('transform', transform);
  drawGrid();
  if (cd) {
    cd.drawOverlay();
    placeOverlay();
    return;
  }
  const items = itemsOf(parsed);
  const shapes = (i: number, cls: string, boxCls: string, into: SVGGElement, shown: boolean): void => {
    const m = matches.get(items[i]!.item);
    if (!m) return;
    // a filled item is hit inside too (a dot is all inside)
    const filled = cls === 'hit' && filledOf(m) ? ' filled' : '';
    const rect = (b: Box, to: SVGGElement, more = ''): void =>
      void to.append(s('rect', { x: String(b[0]), y: String(b[1]), width: String(Math.max(0.5, b[2] - b[0])), height: String(Math.max(0.5, b[3] - b[1])), class: `${boxCls}${shown ? ' shown' : ''}${more}` }));
    const draw = (o: Outline, to: SVGGElement): void => {
      for (const d of o.paths) to.append(s('path', { d, class: `${cls}${shown ? ' shown' : ''}${filled}` }));
      for (const b of o.boxes) rect(b, to);
    };
    // a pgfplots axis: what was drawn in its own picture put where pgfplots placed it, the rest as
    // it is, and its frames (model.ts axisShape)
    const ax = t ? axisShape(t, m) : null;
    if (!ax) draw(outlineOf(m), into);
    else {
      let to = into;
      if (ax.place) {
        to = s('g', { transform: `matrix(${ax.place.join(' ')})` });
        into.append(to);
      }
      if (!ax.drop) draw(ax.inner, to);
      draw(ax.outer, into);
    }
    // its frames as hit areas (plot mode draws the selected axis's own frame)
    if (cls === 'hit') for (const b of ax?.frames ?? []) rect(b, into, ' axis-frame');
  };
  items.forEach(({ item }, i) => {
    if (item.kind === 'scope' || !matches.has(item)) return;
    const g = s('g', { class: `item${onSlide(i)?.off ? ' off' : ''}`, 'data-index': String(i) });
    if (chosen().includes(i) && ((handMatch(i) && movable(doc(), handMatch(i)!)) || (chosen().length === 1 && blockOf(i)))) g.classList.add('movable');
    shapes(i, 'hit', 'hit-box', g, false);
    overlayItems.append(g);
  });
  for (const k of chosen()) {
    for (const i of within(items, k)) {
      const m = matches.get(items[i]!.item);
      shapes(i, 'sel', 'sel-box', overlaySel, m?.status !== 'editable');
    }
  }
  placeOverlay();
  drawHands();
}

/** An item's place in the list and those of the items it holds (a scope's), scopes left out. */
function within(items: ReturnType<typeof itemsOf>, i: number): number[] {
  const it = items[i]?.item;
  if (!it) return [];
  if (it.kind !== 'scope') return [i];
  return items.map((x, j) => (j !== i && x.item.span.from >= it.span.from && x.item.span.to <= it.span.to && x.item.kind !== 'scope' ? j : -1)).filter((j) => j >= 0);
}

// ---------------------------------------------------------------- hands (stage 4)

/** The selected items, the last chosen first. */
function chosen(): number[] {
  return selected === null ? [] : [selected, ...also];
}

/** An item's match when the canvas shows the source pane's text and the item is editable: its points are where TeX put them. */
function handMatch(i: number): ItemMatch | null {
  if (!typeset || typeset.text !== doc()) return null;
  const item = itemsOf(parsed)[i]?.item;
  const m = item ? matches.get(item) : undefined;
  return m && m.status === 'editable' ? m : null;
}

/** TeX filled some of what the item drew (its statements' uses). */
function filledOf(m: ItemMatch): boolean {
  const walk = (st: ItemMatch['statements'][number]): boolean => st.uses.some((u) => u.startsWith('fill')) || st.children.some(walk);
  return m.statements.some(walk);
}

/** Screen pixels to canvas points, at the zoom shown. */
function px(): number {
  const m = overlayRoot.getScreenCTM();
  const k = m ? Math.hypot(m.a, m.b) : 0;
  return k > 0 ? 1 / k : 0.5;
}

function canvasAt(e: { clientX: number; clientY: number }): Pt | null {
  const m = overlayRoot.getScreenCTM();
  if (!m) return null;
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
  return [p.x, p.y];
}

function clientAt(p: Pt): { x: number; y: number } | null {
  const m = overlayRoot.getScreenCTM();
  if (!m) return null;
  const q = new DOMPoint(p[0], p[1]).matrixTransform(m);
  return { x: q.x, y: q.y };
}

/** The length of the picture's unit (TikZ's x vector), pt. */
function unitPt(): number {
  for (const m of matches.values()) for (const v of m.vertices) return Math.hypot(v.frame[6], v.frame[7]) || 28.45274;
  return 28.45274;
}

let shownHandles: Handle[] = [];
const handleWords = (hd: Handle): string =>
  hd.why ?? (hd.kind === 'distance' ? `Drag along its direction to change its distance from ${hd.placed!.of}` : hd.kind === 'control' ? 'A control point of the curve: drag it' : hd.kind === 'at' ? 'Where the node is: drag it' : 'Drag it');

function drawHands(): void {
  if (cd) return cd.drawHands();
  overlayHands.replaceChildren();
  shownHandles = [];
  shownTransform = null;
  shownMatrix = null;
  shownRepeat = null;
  shownClip = null;
  shownWidth = null;
  if (drag || selected === null || also.length > 0 || !typeset) return;
  // not on the slide shown: no handles
  if (onSlide(selected)?.off) return;
  const u = px();
  // a pgfplots axis: plot mode's edges and data points (plot-view.ts)
  if (plots.active()) {
    plots.drawHands(overlayHands, u);
    return;
  }
  // a matrix's cells and a repeat's copies, under the handles
  const sit = typeset.text === doc() ? itemsOf(parsed)[selected]?.item : undefined;
  if (sit) {
    shownMatrix = matrixView(doc(), sit, matches.get(sit) ?? null);
    if (shownMatrix) {
      if (matrixCell && !shownMatrix.cells.some((c) => c.row === matrixCell!.row && c.column === matrixCell!.column)) matrixCell = null;
      for (const c of shownMatrix.cells) {
        const on = !!matrixCell && c.row === matrixCell.row && c.column === matrixCell.column;
        const el = s('rect', { x: String(c.box[0]), y: String(c.box[1]), width: String(Math.max(c.box[2] - c.box[0], u)), height: String(Math.max(c.box[3] - c.box[1], u)), class: `cell${on ? ' on' : ''}${c.empty ? ' empty' : ''}`, 'data-cell': `${c.row}-${c.column}`, 'data-index': String(selected) });
        const title = s('title');
        title.textContent = `Row ${c.row}, column ${c.column}: click to choose it for the Inspector's row and column edits${c.text !== null ? '; double-click to edit its text' : ''}`;
        el.append(title);
        overlayHands.append(el);
      }
    }
    shownRepeat = shownMatrix ? null : repeatView(doc(), sit, matches.get(sit) ?? null);
    if (shownRepeat)
      for (const c of shownRepeat.copies) {
        const el = s('rect', { x: String(c.box[0] - 2 * u), y: String(c.box[1] - 2 * u), width: String(c.box[2] - c.box[0] + 4 * u), height: String(c.box[3] - c.box[1] + 4 * u), class: 'copy', 'data-copy': String(c.index) });
        const title = s('title');
        title.textContent = `Copy ${c.index + 1}: ${c.words}`;
        el.append(title);
        overlayHands.append(el);
      }
  }
  // a selected item's rotation and scale handles, outside its outline
  const t = transformFor(selected);
  if (t && !('why' in t) && tool === 'select') {
    const hs = transformHandles(t, 7 * u, 16 * u);
    shownTransform = { t, hs };
    const top = hs[0]!;
    overlayHands.append(s('line', { class: 'ctl xf-stem', x1: String(top.canvas[0]), y1: String(t.box[3] + 7 * u), x2: String(top.canvas[0]), y2: String(top.canvas[1]) }));
    for (const hd of hs) overlayHands.append(transformEl(hd, hd.canvas, u, true));
  }
  // a node's side handles: its text width (width-hands.ts)
  shownWidth = tool === 'select' ? widthShown(selected) : null;
  if (shownWidth) for (const hd of shownWidth.hs) overlayHands.append(widthEl(hd, hd.canvas, u, true));
  const m = handMatch(selected);
  if (!m) return;
  // a clip's shape: its corners, or its radii
  const ct = sit && tool === 'select' ? clipTarget(parsed, typeset.match, sit, m) : null;
  shownClip = ct ? { t: ct, hs: clipHandles(ct) } : null;
  if (shownClip) {
    for (const hd of shownClip.hs) {
      const r = 3.5 * u;
      const el = s('rect', { x: String(hd.canvas[0] - r), y: String(hd.canvas[1] - r), width: String(2 * r), height: String(2 * r), class: `h clip ${hd.role}`, 'data-clip': hd.role });
      const title = s('title');
      title.textContent = ct!.shape === 'rectangle' ? 'Drag to change the clip’s rectangle' : 'Drag to change the clip’s radius (⇧: a circle)';
      el.append(title);
      overlayHands.append(el);
    }
    return;
  }
  shownHandles = handlesOf(doc(), m, nodesByName([...matches.values()]));
  for (const hd of shownHandles) if (hd.toward) overlayHands.append(s('line', { class: 'ctl', x1: String(hd.toward[0]), y1: String(hd.toward[1]), x2: String(hd.canvas[0]), y2: String(hd.canvas[1]) }));
  shownHandles.forEach((hd, i) => overlayHands.append(handleEl(hd, hd.canvas, u, i)));
  // a to-path's out, in and bend
  const it = itemsOf(parsed)[selected]?.item;
  shownCurve = it?.kind === 'statement' ? curveHandles(doc(), it, m, typeset.match) : [];
  shownCurve.forEach((hd, i) => {
    overlayHands.append(s('line', { class: 'ctl curve', x1: String(hd.anchor[0]), y1: String(hd.anchor[1]), x2: String(hd.canvas[0]), y2: String(hd.canvas[1]) }));
    overlayHands.append(curveEl(hd, hd.canvas, u, i));
  });
}

/** A to-path's curve handles shown. */
let shownCurve: CurveHandle[] = [];
/** The selected matrix and its cells shown, and the cell chosen (for the Inspector's row and column edits). */
let shownMatrix: MatrixView | null = null;
let matrixCell: { row: number; column: number } | null = null;
/** The selected `\foreach` and its copies shown. */
let shownRepeat: RepeatView | null = null;
/** The selected clip and its handles shown. */
let shownClip: { t: ClipTarget; hs: ClipHandle[] } | null = null;
const CURVE_WORDS: Record<CurveHandle['role'], string> = {
  out: 'The direction the curve leaves its start: drag it (5° steps)',
  in: 'The direction the curve comes into its target: drag it (5° steps)',
  bend: 'The bend: drag it sideways (bend left, bend right)',
};

function curveEl(hd: CurveHandle, at: Pt, u: number, i: number | null): SVGElement {
  const r = 3.6 * u;
  const [x, y] = at;
  const cls = `h curve ${hd.role}${hd.editable ? '' : ' fixed'}`;
  const el = hd.role === 'bend' ? s('rect', { x: String(x - r), y: String(y - r), width: String(2 * r), height: String(2 * r), rx: String(r), class: cls }) : s('path', { d: `M${x} ${y - 1.3 * r}L${x + 1.3 * r} ${y + r}L${x - 1.3 * r} ${y + r}Z`, class: cls });
  if (i !== null) {
    el.setAttribute('data-curve', String(i));
    const title = s('title');
    title.textContent = hd.why ? `Fixed: ${hd.why}` : CURVE_WORDS[hd.role];
    el.append(title);
  }
  return el;
}

/** The rotation and scale handles shown, with their item. */
let shownTransform: { t: TransformTarget; hs: TransformHandle[] } | null = null;

/** What the item `i` turns and scales as, when the canvas shows the source pane's text (null otherwise). */
function transformFor(i: number): TransformTarget | { why: string } | null {
  if (!typeset || typeset.text !== doc()) return null;
  const items = itemsOf(parsed);
  const it = items[i]?.item;
  if (!it) return null;
  const inner = it.kind === 'scope' ? within(items, i).map((j) => matches.get(items[j]!.item)).filter((x): x is ItemMatch => !!x) : [];
  return transformTarget(parsed, typeset.match, it, matches.get(it) ?? null, inner);
}

const XF_WORDS: Record<TransformHandle['role'], string> = {
  rotate: 'Drag to turn it about its centre (⇧: by 15°)',
  nw: 'Drag to scale it about its centre (⇧: the same across and down)',
  ne: 'Drag to scale it about its centre (⇧: the same across and down)',
  se: 'Drag to scale it about its centre (⇧: the same across and down)',
  sw: 'Drag to scale it about its centre (⇧: the same across and down)',
};

function transformEl(hd: TransformHandle, at: Pt, u: number, live: boolean): SVGElement {
  const r = 3.5 * u;
  const [x, y] = at;
  const el = hd.role === 'rotate' ? s('circle', { cx: String(x), cy: String(y), r: String(r + 0.5 * u), class: 'h xf rotate' }) : s('rect', { x: String(x - r), y: String(y - r), width: String(2 * r), height: String(2 * r), class: `h xf scale ${hd.role}` });
  if (live) {
    el.setAttribute('data-xf', hd.role);
    const title = s('title');
    title.textContent = XF_WORDS[hd.role];
    el.append(title);
  }
  return el;
}

/** The selected node's side handles shown: with its width's target, or fixed with the reason. */
let shownWidth: { t: WidthTarget | null; hs: WidthHandle[] } | null = null;

/** The named styles in force where an item is (what a node inherits through them). */
function stylesAtItem(it: Item): ReturnType<typeof namedStyles> {
  return namedStyles(parsed, eff().preamble, { at: it.span.from, colours: docColours() });
}

/** Item `i`'s width as its side handles change it, when it is a `\node` and the canvas shows the source pane's text. */
function widthFor(i: number): ReturnType<typeof widthTarget> {
  if (!typeset || typeset.text !== doc()) return null;
  const it = itemsOf(parsed)[i]?.item;
  const m = it ? matches.get(it) : undefined;
  if (!it || it.kind !== 'statement' || it.command !== 'node' || !m) return null;
  return widthTarget(doc(), it, m, nodeTextKeys(doc(), parsed, it, stylesAtItem(it)));
}

function widthShown(i: number): typeof shownWidth {
  const t = widthFor(i);
  if (!t) return null;
  if ('why' in t) return { t: null, hs: (['west', 'east'] as const).map((side) => ({ side, canvas: side === 'west' ? t.west : t.east, draggable: false, why: t.why })) };
  return { t, hs: widthHandles(t) };
}

function widthEl(hd: WidthHandle, at: Pt, u: number, live: boolean): SVGElement {
  const [x, y] = at;
  const el = s('rect', { x: String(x - 2.5 * u), y: String(y - 6 * u), width: String(5 * u), height: String(12 * u), rx: String(2 * u), class: `h width${hd.draggable ? '' : ' fixed'}` });
  if (live) {
    el.setAttribute('data-width', hd.side);
    const title = s('title');
    title.textContent = hd.why ? `Fixed: ${hd.why}` : 'Drag to set its text width (the text wraps to it); double-click to take its text width away';
    el.append(title);
  }
  return el;
}

/** A side handle dragged: the box as it will be, the text width written, at once (its height as TeX made it last). */
function widthMove(d: Drag, at: Pt, e: PointerEvent): void {
  const { t, side } = d.width!;
  const o = snapOptions(e, d);
  const r = dragWidth(d.text, t, side, at[0], { snap: o.snap, grid: o.grid, unitPt: unitPt(), unit: mannerOf(parseFor(d.text)).unit || 'cm' });
  d.reps = r.reps;
  const u = px();
  overlayDrag.replaceChildren();
  const round = t.shape === 'circle' || t.shape === 'ellipse';
  const ry = t.shape === 'circle' ? (r.east - r.west) / 2 : (t.north - t.south) / 2;
  const cx = (r.west + r.east) / 2;
  overlayDrag.append(
    round
      ? s('ellipse', { cx: String(cx), cy: String(t.y), rx: String((r.east - r.west) / 2), ry: String(ry), class: 'prov' })
      : s('rect', { x: String(r.west), y: String(t.south), width: String(r.east - r.west), height: String(t.north - t.south), class: 'prov-box' }),
  );
  const top = round ? t.y + ry : t.north;
  const label = s('text', { transform: `matrix(${u} 0 0 ${-u} ${cx} ${top + 6 * u})`, class: 'tp-dim', 'text-anchor': 'middle', 'data-testid': 'picture-width-label' });
  label.textContent = r.written;
  overlayDrag.append(label);
  const x = side === 'east' ? r.east : r.west;
  overlayDrag.append(widthEl({ side, canvas: [x, t.y], draggable: true, why: null }, [x, t.y], u, false));
  statusWords.textContent = r.words;
  d.at = [x, t.y];
  if (d.reps) sendCandidate(applyReplacements(d.text, d.reps));
}

/** The selected node's own text width taken away (a side handle double-clicked): one change. */
function takeWidthAway(): void {
  const t = selected === null ? null : widthFor(selected);
  if (!t || 'why' in t) {
    if (t) statusWords.textContent = t.why;
    return;
  }
  const r = clearTextWidth(doc(), parsed, t.st, stylesAtItem(t.st));
  if ('why' in r) {
    statusWords.textContent = r.why;
    return;
  }
  commit(r.reps, 'input.style', chosen(), true);
  holdWords(r.aligned ? `${t.label}: its text width taken away, align=left put in to keep its lines apart` : `${t.label}: its text width taken away`);
}

function handleEl(hd: Handle, at: Pt, u: number, i: number | null): SVGElement {
  const r = (hd.kind === 'control' ? 3.5 : 4) * u;
  const cls = `h ${hd.kind}${hd.draggable ? '' : ' fixed'}`;
  const [x, y] = at;
  const el =
    hd.kind === 'control'
      ? s('circle', { cx: String(x), cy: String(y), r: String(r), class: cls })
      : hd.kind === 'distance'
        ? s('path', { d: `M${x - 1.3 * r} ${y}L${x} ${y - 1.3 * r}L${x + 1.3 * r} ${y}L${x} ${y + 1.3 * r}Z`, class: cls })
        : s('rect', { x: String(x - r), y: String(y - r), width: String(2 * r), height: String(2 * r), class: cls });
  if (i !== null) {
    el.setAttribute('data-handle', String(i));
    const title = s('title');
    title.textContent = handleWords(hd);
    el.append(title);
  }
  return el;
}

interface Drag {
  kind: 'vertex' | 'placed' | 'items' | 'rotate' | 'scale' | 'curve' | 'block' | 'clip' | 'plot' | 'width';
  /** A node's side handle: its width's target and which side. */
  width?: { t: WidthTarget; side: WidthSide };
  /** Plot mode's drag: an axis's edge or a data point (plot-view.ts). */
  plot?: PlotDrag;
  /** A point of a table in a file: the file's edit (docs/26 P5). */
  files?: FileEdit[];
  /** A clip's handle: the clip and which handle. */
  clip?: { t: ClipTarget; hd: ClipHandle };
  /** A rotation or scale handle's item and which handle. */
  xf?: { t: TransformTarget; hd: TransformHandle; outlines: Outline[] };
  /** An item moved as a block (a `\foreach`, a plot, a scope): the item, the frame before it, its outlines. */
  block?: { item: Item; frame: Frame; ms: ItemMatch[] };
  /** Smart guides: the items to line up with, and the dragged items' box (or the dragged point's start). */
  guides?: { items: GuideItem[]; box?: Box; point?: Pt };
  /** A to-path's curve handle, and its statement. */
  curve?: { hd: CurveHandle; st: Extract<Item, { kind: 'statement' }> };
  /** The source pane's text when it started: the edits are made on it. */
  text: string;
  start: Pt;
  handle: Handle | null;
  ms: ItemMatch[];
  /** The items' places in the list, to select again after. */
  keep: number[];
  points: Pt[];
  reps: Replacement[] | null;
  moved: boolean;
  /** Where the dragged handle is (canvas pt). */
  at: Pt | null;
}
let drag: Drag | null = null;
/** For the tests: where the last drag put its handle. */
let lastDrop: Pt | null = null;

function snapOptions(e: { altKey: boolean; shiftKey: boolean }, d: Drag): SnapOptions {
  const on = !e.altKey;
  return { snap: on, axis: e.shiftKey, grid: on && snapBox.checked ? grid : 0, points: on && snapPointsBox.checked ? d.points : [], tolerance: 6 * px() };
}

overlay.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || drag) return;
  const t = e.target as Element;
  const at = canvasAt(e);
  if (!at) return;
  if (plots.pointerDown(e, at)) return;
  const xEl = t.closest('[data-xf]');
  if (xEl && shownTransform && selected !== null) {
    e.stopPropagation();
    e.preventDefault();
    const hd = shownTransform.hs.find((x) => x.role === xEl.getAttribute('data-xf'));
    if (!hd) return;
    const xt = shownTransform.t;
    const items = itemsOf(parsed);
    const outlines = within(items, selected)
      .map((j) => matches.get(items[j]!.item))
      .filter((x): x is ItemMatch => !!x)
      .map(outlineOf);
    startDrag(e, { kind: hd.role === 'rotate' ? 'rotate' : 'scale', handle: null, ms: [], keep: chosen(), points: [] }, at);
    drag!.xf = { t: xt, hd, outlines };
    return;
  }
  const wEl = t.closest('[data-width]');
  if (wEl && shownWidth) {
    e.stopPropagation();
    e.preventDefault();
    const hd = shownWidth.hs.find((x) => x.side === wEl.getAttribute('data-width'));
    if (!hd) return;
    if (!hd.draggable || !shownWidth.t) {
      statusWords.textContent = hd.why ?? '';
      return;
    }
    startDrag(e, { kind: 'width', handle: null, ms: [], keep: chosen(), points: [] }, at);
    drag!.width = { t: shownWidth.t, side: hd.side };
    return;
  }
  const clEl = t.closest('[data-clip]');
  if (clEl && shownClip) {
    e.stopPropagation();
    e.preventDefault();
    const hd = shownClip.hs.find((x) => x.role === clEl.getAttribute('data-clip'));
    if (!hd) return;
    startDrag(e, { kind: 'clip', handle: null, ms: [], keep: chosen(), points: [] }, at);
    drag!.clip = { t: shownClip.t, hd };
    return;
  }
  const cEl = t.closest('[data-curve]');
  if (cEl && selected !== null) {
    e.stopPropagation();
    e.preventDefault();
    const hd = shownCurve[Number(cEl.getAttribute('data-curve'))];
    const st = itemsOf(parsed)[selected]?.item;
    if (!hd || st?.kind !== 'statement') return;
    if (!hd.editable) {
      statusWords.textContent = hd.why ?? '';
      return;
    }
    startDrag(e, { kind: 'curve', handle: null, ms: [], keep: chosen(), points: [] }, at);
    drag!.curve = { hd, st };
    return;
  }
  const hEl = t.closest('[data-handle]');
  if (hEl) {
    e.stopPropagation();
    e.preventDefault();
    const hd = shownHandles[Number(hEl.getAttribute('data-handle'))];
    const m = selected === null ? null : handMatch(selected);
    if (!hd || !m) return;
    if (!hd.draggable) {
      statusWords.textContent = hd.why ?? '';
      return;
    }
    const except = (x: ItemMatch, k: number): boolean => x === m && k === hd.vertex;
    startDrag(e, { kind: hd.kind === 'distance' ? 'placed' : 'vertex', handle: hd, ms: [m], keep: chosen(), points: snapPoints([...matches.values()], except, [m]) }, at);
    return;
  }
  const cellEl = t.closest('[data-cell]');
  if (cellEl) {
    const [r, c] = (cellEl.getAttribute('data-cell') ?? '').split('-').map(Number);
    if (r && c && (matrixCell?.row !== r || matrixCell?.column !== c)) {
      matrixCell = { row: r, column: c };
      for (const x of overlayHands.querySelectorAll('.cell')) x.classList.toggle('on', x === cellEl);
      inspectorKey = '';
      drawInspector();
    }
  }
  const g = t.closest('[data-index]');
  if (!g || e.shiftKey) return;
  const i = Number(g.getAttribute('data-index'));
  const sel = chosen();
  // a click selects first; then a drag moves what is selected (an item in a selected scope: the scope)
  const items = itemsOf(parsed);
  const holder = sel.length === 1 && !sel.includes(i) && within(items, sel[0]!).includes(i) ? sel[0]! : null;
  if (!sel.includes(i) && holder === null) return;
  const ms = sel.map(handMatch);
  if (ms.some((m) => !m || !movable(doc(), m))) {
    // a shown item (a \foreach, a plot) or a scope: moved as a block, by a shift round it
    const b = sel.length === 1 ? blockOf(sel[0]!) : null;
    if (!b) return;
    e.preventDefault();
    startDrag(e, { kind: 'block', handle: null, ms: [], keep: sel, points: [] }, at);
    drag!.block = b;
    const box = unionBox(b.ms.map(outlineBox));
    if (drag!.guides && box) drag!.guides.box = box;
    return;
  }
  e.preventDefault();
  const moving = new Set(ms);
  startDrag(e, { kind: 'items', handle: null, ms: ms as ItemMatch[], keep: sel, points: snapPoints([...matches.values()], (x) => moving.has(x), ms as ItemMatch[]) }, at);
});

function startDrag(e: PointerEvent, d: Pick<Drag, 'kind' | 'handle' | 'ms' | 'keep' | 'points'>, at: Pt): void {
  drag = { ...d, text: doc(), start: at, reps: null, moved: false, at: null };
  // smart guides for moves of items and points: the other items' boxes and points
  if (d.kind === 'items' || d.kind === 'vertex' || d.kind === 'block') {
    const items = itemsOf(parsed);
    const skip = new Set(d.keep.flatMap((k) => within(items, k)));
    const entries = items.flatMap((x, i): Array<[number, ItemMatch]> => {
      const m = matches.get(x.item);
      return m && x.item.kind !== 'scope' ? [[i, m]] : [];
    });
    const box = d.kind === 'items' ? unionBox(d.ms.map(outlineBox)) : undefined;
    // a dragged point's own item guides it only by its other points (not its box, nor the point itself)
    const point = d.kind === 'vertex' && d.handle && d.keep.length === 1 ? { index: d.keep[0]!, point: d.handle.canvas } : undefined;
    drag.guides = { items: guidesOn ? guideItemsOf(entries, d.kind === 'vertex' ? new Set() : skip, point) : [], ...(box ? { box } : {}) };
    if (d.kind === 'vertex' && d.handle) drag.guides.point = d.ms[0]!.vertices[d.handle.vertex]!.canvas;
  }
  try {
    canvasBox.setPointerCapture(e.pointerId);
  } catch {
    // a pointer the page did not see go down (the tests' own events): the window's listeners do
  }
  canvasBox.focus({ preventScroll: true });
  window.addEventListener('pointermove', dragMove, true);
  window.addEventListener('pointerup', dragEnd, true);
  window.addEventListener('pointercancel', dragCancel, true);
}

function stopDrag(): Drag | null {
  const d = drag;
  drag = null;
  window.removeEventListener('pointermove', dragMove, true);
  window.removeEventListener('pointerup', dragEnd, true);
  window.removeEventListener('pointercancel', dragCancel, true);
  overlayDrag.replaceChildren();
  return d;
}

function dragMove(e: PointerEvent): void {
  const d = drag;
  if (!d) return;
  const at = canvasAt(e);
  if (!at) return;
  const raw: Pt = [at[0] - d.start[0], at[1] - d.start[1]];
  if (!d.moved && Math.hypot(raw[0], raw[1]) < 3 * px()) return;
  if (!d.moved) {
    d.moved = true;
    overlayHands.replaceChildren();
  }
  if (d.xf) {
    xfMove(d, at, e);
    return;
  }
  if (d.width) {
    widthMove(d, at, e);
    return;
  }
  if (d.plot) {
    const r = plots.move(d.plot, d.text, at, e, overlayDrag);
    d.reps = r.reps;
    d.files = r.files;
    d.at = null;
    return;
  }
  if (d.clip) {
    const { t, hd } = d.clip;
    // on the grid of the frame it is written in (⌥: free)
    const p = snapDraw(t.inside, at, { ...drawSnapOptions(e), points: [] }).at;
    d.reps = dragClip(parseFor(d.text), t, hd.role, p, e.shiftKey);
    const sh = draggedShape(t, hd.role, p, e.shiftKey);
    overlayDrag.replaceChildren(
      sh.kind === 'rectangle'
        ? s('rect', { x: String(sh.from[0]), y: String(sh.from[1]), width: String(sh.to[0] - sh.from[0]), height: String(sh.to[1] - sh.from[1]), class: 'prov' })
        : s('ellipse', { cx: String(sh.centre[0]), cy: String(sh.centre[1]), rx: String(sh.rx), ry: String(sh.ry), class: 'prov' }),
    );
    statusWords.textContent = d.reps ? 'The clip follows' : 'The clip cannot be written so in its frame';
    if (d.reps) sendCandidate(applyReplacements(d.text, d.reps));
    return;
  }
  if (d.block) {
    const o = snapOptions(e, d);
    const choice = d.guides?.box ? chooseMove(d.guides.items, { box: d.guides.box }, raw, snapBlock(raw, d.block.frame, o), { ptPerPx: px(), on: o.snap, exact: o.grid > 0 }) : { delta: snapBlock(raw, d.block.frame, o), used: [], words: '' };
    const delta = choice.delta;
    d.reps = moveAsBlock(parseFor(d.text), typeset?.text === d.text ? typeset.match : null, d.block.item, delta, d.block.frame);
    overlayDrag.replaceChildren();
    for (const m of d.block.ms) {
      const o2 = predictOutline(m, [], delta);
      for (const p of o2.paths) overlayDrag.append(s('path', { d: p, class: 'prov' }));
      for (const b of o2.boxes) overlayDrag.append(s('rect', { x: String(b[0]), y: String(b[1]), width: String(Math.max(0.5, b[2] - b[0])), height: String(Math.max(0.5, b[3] - b[1])), class: 'prov-box' }));
    }
    drawGuides(choice.used);
    statusWords.textContent = d.reps ? choice.words || 'Moved as a block: a shift round it' : 'It cannot be moved as a block here';
    if (d.reps) sendCandidate(applyReplacements(d.text, d.reps));
    return;
  }
  if (d.curve) {
    const r = dragCurve(d.text, d.curve.st, d.curve.hd, at);
    d.reps = r.reps;
    statusWords.textContent = r.reps ? r.words : 'It cannot be curved so';
    overlayDrag.replaceChildren();
    if (r.curve) {
      const [a, b, c, q] = r.curve;
      overlayDrag.append(s('path', { d: `M${a[0]} ${a[1]}C${b[0]} ${b[1]} ${c[0]} ${c[1]} ${q[0]} ${q[1]}`, class: 'prov' }));
    }
    if (r.at) {
      const anchor = d.curve.hd.anchor;
      overlayDrag.append(s('line', { class: 'ctl curve', x1: String(anchor[0]), y1: String(anchor[1]), x2: String(r.at[0]), y2: String(r.at[1]) }));
      overlayDrag.append(curveEl(d.curve.hd, r.at, px(), null));
    }
    d.at = r.at;
    if (d.reps) sendCandidate(applyReplacements(d.text, d.reps));
    return;
  }
  const o = snapOptions(e, d);
  const outlines: Outline[] = [];
  let hand: { hd: Handle; at: Pt } | null = null;
  const m = d.ms[0]!;
  let used: Guide[] = [];
  let words = '';
  if (d.kind === 'vertex' && d.handle) {
    const v = m.vertices[d.handle.vertex]!;
    const snapped = snapVertex(v, [v.canvas[0] + raw[0], v.canvas[1] + raw[1]], o);
    const onPoint = o.points.some((q) => Math.hypot(q[0] - snapped[0], q[1] - snapped[1]) < 1e-6);
    const choice = d.guides ? chooseMove(d.guides.items, { point: v.canvas }, raw, [snapped[0] - v.canvas[0], snapped[1] - v.canvas[1]], { ptPerPx: px(), on: o.snap, onPoint, exact: o.grid > 0 }) : null;
    const to: Pt = choice ? [v.canvas[0] + choice.delta[0], v.canvas[1] + choice.delta[1]] : snapped;
    used = choice?.used ?? [];
    words = choice?.words ?? '';
    d.reps = dragVertex(d.text, m, d.handle.vertex, to);
    outlines.push(predictOutline(m, movedWith(m, d.handle.vertex, to)));
    hand = { hd: d.handle, at: to };
  } else if (d.kind === 'placed' && d.handle?.placed) {
    const p = d.handle.placed;
    const dist = placedDistance(p, raw, { snap: o.snap, grid: o.grid, unitPt: unitPt() });
    d.reps = dragPlaced(d.text, p, dist);
    const shift: Pt = [p.dir[0] * (dist - p.distance), p.dir[1] * (dist - p.distance)];
    outlines.push(predictOutline(m, [], shift));
    hand = { hd: d.handle, at: [d.handle.canvas[0] + shift[0], d.handle.canvas[1] + shift[1]] };
    statusWords.textContent = `${p.spec.name?.text ?? 'The node'}: ${Number((dist / (UNIT[p.unit] ?? 1)).toFixed(2))} ${p.unit} from ${p.of}`;
  } else {
    const gridDelta = snapDelta(moveReference(m), raw, o);
    const choice = d.guides?.box ? chooseMove(d.guides.items, { box: d.guides.box }, raw, gridDelta, { ptPerPx: px(), on: o.snap, exact: o.grid > 0 }) : null;
    const delta = choice?.delta ?? gridDelta;
    used = choice?.used ?? [];
    words = choice?.words ?? '';
    d.reps = moveItems(d.text, d.ms, delta);
    for (const x of d.ms) outlines.push(predictOutline(x, [], delta));
  }
  if (words) statusWords.textContent = words;
  d.at = hand?.at ?? null;
  // drawn at once: the item's outline as it will be, and the handle where it goes
  overlayDrag.replaceChildren();
  for (const o2 of outlines) {
    for (const p of o2.paths) overlayDrag.append(s('path', { d: p, class: 'prov' }));
    for (const b of o2.boxes) overlayDrag.append(s('rect', { x: String(b[0]), y: String(b[1]), width: String(Math.max(0.5, b[2] - b[0])), height: String(Math.max(0.5, b[3] - b[1])), class: 'prov-box' }));
  }
  drawGuides(used);
  if (hand) {
    if (hand.hd.toward) overlayDrag.append(s('line', { class: 'ctl', x1: String(hand.hd.toward[0]), y1: String(hand.hd.toward[1]), x2: String(hand.at[0]), y2: String(hand.at[1]) }));
    overlayDrag.append(handleEl(hand.hd, hand.at, px(), null));
  }
  if (d.reps) sendCandidate(applyReplacements(d.text, d.reps));
}

const unionBox = (bs: ReadonlyArray<Box | readonly [number, number, number, number] | null>): Box | undefined => {
  const ok = bs.filter((b): b is Box => b !== null);
  return ok.length ? [Math.min(...ok.map((b) => b[0])), Math.min(...ok.map((b) => b[1])), Math.max(...ok.map((b) => b[2])), Math.max(...ok.map((b) => b[3]))] : undefined;
};

/** The guides a move lines up with, drawn over the canvas while dragging. */
function drawGuides(used: readonly Guide[]): void {
  for (const g of used) overlayDrag.append(s('line', { class: 'guide', x1: String(g.line[0][0]), y1: String(g.line[0][1]), x2: String(g.line[1][0]), y2: String(g.line[1][1]) }));
}

/** What moves item `i` as a block, when it can: the frame before it and the matches of what it draws. */
function blockOf(i: number): Drag['block'] | null {
  if (!typeset || typeset.text !== doc()) return null;
  const items = itemsOf(parsed);
  const item = items[i]?.item;
  if (!item) return null;
  const ms = within(items, i)
    .map((j) => matches.get(items[j]!.item))
    .filter((x): x is ItemMatch => !!x);
  if (ms.length === 0) return null;
  const frame = frameBefore(typeset.match, parsed, item);
  if (!frame || !moveAsBlock(parsed, typeset.match, item, [1, 0], frame)) return null;
  return { item, frame, ms };
}

/** A block's move snapped to the grid in the frame before it (its own units), unless snapping is off. */
function snapBlock(raw: Pt, frame: Frame, o: SnapOptions): Pt {
  if (!o.snap || o.grid <= 0) return raw;
  const a = frame[0] * frame[6] + frame[2] * frame[7];
  const b = frame[1] * frame[6] + frame[3] * frame[7];
  const c = frame[0] * frame[8] + frame[2] * frame[9];
  const d = frame[1] * frame[8] + frame[3] * frame[9];
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-9) return raw;
  // in units of the grid along TikZ's x and y vectors, rounded
  const u = Math.round(((d * raw[0] - c * raw[1]) / det) / o.grid) * o.grid;
  const v = Math.round(((-b * raw[0] + a * raw[1]) / det) / o.grid) * o.grid;
  return [a * u + c * v, b * u + d * v];
}

/** A rotation or scale handle dragged: the outline turned or scaled at once, the text made on the text as the drag began. */
function xfMove(d: Drag, at: Pt, e: PointerEvent): void {
  const { t, hd, outlines } = d.xf!;
  let a;
  if (d.kind === 'rotate') {
    const angle = dragAngle(t, d.start, at, e.shiftKey);
    d.reps = rotateTarget(d.text, t, angle);
    a = previewOf(t, { rotate: angle });
    statusWords.textContent = d.reps ? `Turned by ${angle}°` : 'It cannot be turned here: its frame does not keep angles';
  } else {
    const [sx, sy] = dragScale(t, d.start, at, e.shiftKey);
    d.reps = scaleTarget(d.text, t, sx, sy);
    a = previewOf(t, { scale: [sx, sy] });
    statusWords.textContent = d.reps ? (sx === sy ? `Scaled by ${sx}` : `Scaled by ${sx} across, ${sy} down`) : 'It cannot be scaled so';
  }
  overlayDrag.replaceChildren();
  const g = s('g', { transform: svgMatrix(a) });
  for (const o of outlines) {
    for (const p of o.paths) g.append(s('path', { d: p, class: 'prov' }));
    for (const b of o.boxes) g.append(s('rect', { x: String(b[0]), y: String(b[1]), width: String(Math.max(0.5, b[2] - b[0])), height: String(Math.max(0.5, b[3] - b[1])), class: 'prov-box' }));
  }
  overlayDrag.append(g);
  overlayDrag.append(transformEl(hd, applyAffine(a, hd.canvas), px(), false));
  d.at = null;
  if (d.reps) sendCandidate(applyReplacements(d.text, d.reps));
}

function dragEnd(e: PointerEvent): void {
  if (drag) dragMove(e);
  const d = stopDrag();
  if (!d?.moved) return;
  justDragged = true;
  setTimeout(() => (justDragged = false), 0);
  if (((!d.reps || d.reps.length === 0) && !d.files?.length) || doc() !== d.text) {
    cancelCandidate();
    render();
    return;
  }
  lastDrop = d.at;
  commit(d.reps ?? [], 'input.drag', d.keep, true, null, d.files);
  if (d.plot) plots.dropped(d.plot, true);
}

function dragCancel(): void {
  if (!stopDrag()) return;
  cancelCandidate();
  render();
}

/** The canvas back to the source pane's text after a drag that changed nothing. */
function cancelCandidate(): void {
  queued = null;
  const text = doc();
  if (port && link && !gone && (sent.get(textId) !== (text === base ? null : text) || data.unsent().length > 0)) post(text);
}

/** Replacements made on the source pane's text (and the preamble's work set, when given; data files', `files`): one transaction, the same items selected after. */
function commit(reps: Replacement[], event: string, keep: number[], alone: boolean, preamble: PreambleWork | null = null, files: readonly FileEdit[] = []): void {
  const effects = [...(preamble ? [setWork.of(preamble)] : []), ...files.flatMap((f) => data.edit(f.name, f.reps) ?? [])];
  if (reps.length === 0 && effects.length === 0) return;
  if (event !== 'input.display' && breaksInline(reps)) return;
  selecting = true;
  try {
    view.dispatch({ changes: reps.map((r) => ({ from: r.from, to: r.to, insert: r.insert })), effects, userEvent: event, annotations: alone ? isolateHistory.of('full') : [] });
  } finally {
    selecting = false;
  }
  selected = keep[0] ?? null;
  also = keep.slice(1);
  const item = selected === null ? undefined : itemsOf(parsed)[selected]?.item;
  if (item) {
    selecting = true;
    try {
      view.dispatch({ selection: EditorSelection.single(item.span.from, item.span.to) });
    } finally {
      selecting = false;
    }
  }
  render();
}

/** Replacements made on the source pane's text as one transaction; then the items `pick` finds in the new text are selected. */
function commitAt(reps: Replacement[], event: string, pick: () => number[]): void {
  if (reps.length === 0) return;
  if (breaksInline(reps)) return;
  selecting = true;
  try {
    view.dispatch({ changes: reps.map((r) => ({ from: r.from, to: r.to, insert: r.insert })), userEvent: event, annotations: isolateHistory.of('full') });
  } finally {
    selecting = false;
  }
  const keep = pick();
  selected = keep[0] ?? null;
  also = keep.slice(1);
  const item = selected === null ? undefined : itemsOf(parsed)[selected]?.item;
  if (item) {
    selecting = true;
    try {
      view.dispatch({ selection: EditorSelection.single(item.span.from, item.span.to) });
    } finally {
      selecting = false;
    }
  }
  render();
}

// ---------------------------------------------------------------- drawing (stage 5, draw.ts)

const TOOL_GLYPHS: Record<Tool, string> = {
  select: 'M3 1.5v10l2.8-2.6 1.8 3.6 1.6-.8-1.8-3.5H11z',
  line: 'M2 11L11 2M7.5 2H11v3.5',
  rect: 'M1.5 2.5h10v8h-10z',
  ellipse: 'M6.5 3c3 0 5 1.6 5 3.5S9.5 10 6.5 10s-5-1.6-5-3.5S3.5 3 6.5 3z',
  polygon: 'M6.5 1.5l4.8 3.5-1.8 5.6h-6L1.7 5z',
  star: 'M6.5 1l1.6 3.4 3.7.4-2.8 2.5.8 3.7-3.3-1.9-3.3 1.9.8-3.7L1.2 4.8l3.7-.4z',
  pen: 'M1.5 11.5c2-7 6-1 9-8M8.5 2.5l2.5 0 0 2.5',
  node: 'M1.5 3.5h10v6h-10zM4.5 5.5h4M6.5 5.5v3',
  edge: 'M1 9h3.5v-3H1zM8.5 7h3.5V4H8.5zM4.5 7.5l4-1.5',
};
for (const t of TOOLS) {
  const b = h('button', { type: 'button', class: `tp-tool${t.tool === 'select' ? ' on' : ''}`, title: `${t.name} (${t.key === '\\' ? '\\' : t.key.toUpperCase()})`, 'aria-label': t.name, 'data-tool': t.tool, 'data-testid': `picture-tool-${t.tool}` });
  const g = s('svg', { viewBox: '0 0 13 13', class: 'tp-ico', 'aria-hidden': 'true' });
  g.append(s('path', { d: TOOL_GLYPHS[t.tool] }));
  b.append(g);
  b.addEventListener('click', () => setTool(t.tool));
  palette.append(b);
}

function setTool(t: Tool): void {
  cancelSketch();
  tool = t;
  for (const b of palette.querySelectorAll<HTMLElement>('[data-tool]')) b.classList.toggle('on', b.dataset['tool'] === t);
  canvasBox.classList.toggle('drawing', t !== 'select');
  hint.textContent = TOOLS.find((x) => x.tool === t)!.hint;
  hint.title = hint.textContent;
  inspectorKey = '';
  drawInspector();
}

/** A line, rectangle, ellipse or edge being dragged out. */
interface Sketch {
  tool: 'line' | 'rect' | 'ellipse' | 'polygon' | 'star' | 'edge';
  /** A polygon or a star: its first corner where the pointer is (⇧), by 15°; else at the top. */
  rotation?: number;
  /** Smart guides: the items to line up with, and those the end lines up with now. */
  guides: GuideItem[];
  used: Guide[];
  frame: Frame;
  start: Pt;
  startOn: boolean;
  startHit: NodeHit | null;
  end: Pt;
  endOn: boolean;
  endHit: NodeHit | null;
}
let sketch: Sketch | null = null;
/** A pen path being clicked out: its points, their controls, and the pointer while it is down. */
let pen: { frame: Frame; points: Pt[]; on: boolean[]; controls: Array<{ in?: Pt; out?: Pt }>; down: Pt | null; hover: Pt | null } | null = null;

function drawSnapOptions(e: { altKey: boolean }) {
  const on = !e.altKey;
  return { snap: on, grid: on && snapBox.checked ? grid : 0, points: on && snapPointsBox.checked ? snapPoints([...matches.values()]) : [], tolerance: 6 * px() };
}

/** The frame new statements are written in: the top level's (the canvas may be a step behind the source pane; the frame is the same). */
function drawFrame(): Frame {
  return topFrame(parsed, matches);
}

/** A node's point for a line end or an edge: its anchor, or its centre. */
const hitPoint = (hit: NodeHit): Pt => (hit.anchor ? hit.cap.anchors[hit.anchor] : undefined) ?? hit.cap.anchors['center']!;

canvasBox.addEventListener(
  'pointerdown',
  (e) => {
    if (tool === 'select' || e.button !== 0 || drag) return;
    if ((e.target as Element).closest('.tp-nodefield')) return;
    e.preventDefault();
    e.stopPropagation();
    const raw = canvasAt(e);
    if (!raw) return;
    canvasBox.focus({ preventScroll: true });
    const f = drawFrame();
    const o = drawSnapOptions(e);
    if (tool === 'node') {
      const p = snapDraw(f, raw, o);
      // a line break typed (⇧Return) needs align for TikZ to break the line there
      openTextField(p.at, '', (text) => finishDrawn({ tool: 'node', points: [p.at], onPoint: [p.onPoint], text }, f, [], lineBreaks(text) > 0 ? { ...nextStyle, align: 'center' } : nextStyle), false, true);
      return;
    }
    if (tool === 'pen') {
      penDown(raw, f, o);
      listen();
      return;
    }
    const hit = tool === 'line' || tool === 'edge' ? nodeAt(matches.values(), raw, 4 * px()) : null;
    if (tool === 'edge' && !hit) {
      statusWords.textContent = 'An edge goes from a node to a node: start on one';
      return;
    }
    const p = hit ? { at: hitPoint(hit), onPoint: true } : snapDraw(f, raw, o);
    const entries = itemsOf(parsed).flatMap((x, i): Array<[number, ItemMatch]> => {
      const m = matches.get(x.item);
      return m && x.item.kind !== 'scope' ? [[i, m]] : [];
    });
    sketch = { tool, frame: f, start: p.at, startOn: p.onPoint, startHit: hit, end: p.at, endOn: p.onPoint, endHit: null, guides: guidesOn ? guideItemsOf(entries) : [], used: [] };
    try {
      canvasBox.setPointerCapture(e.pointerId);
    } catch {
      // the tests' own events
    }
    listen();
  },
  true,
);

function listen(): void {
  window.addEventListener('pointermove', sketchMove, true);
  window.addEventListener('pointerup', sketchUp, true);
  window.addEventListener('pointercancel', cancelSketch, true);
}
function unlisten(): void {
  window.removeEventListener('pointermove', sketchMove, true);
  window.removeEventListener('pointerup', sketchUp, true);
  window.removeEventListener('pointercancel', cancelSketch, true);
}

function sketchMove(e: PointerEvent): void {
  const raw = canvasAt(e);
  if (!raw) return;
  if (pen) {
    if (pen.down) {
      // dragged from a new point: a smooth point, its controls mirrored
      const k = pen.points.length - 1;
      const at = pen.points[k]!;
      if (Math.hypot(raw[0] - at[0], raw[1] - at[1]) > 3 * px()) pen.controls[k] = { out: raw, in: [2 * at[0] - raw[0], 2 * at[1] - raw[1]] };
    }
    drawSketch();
    return;
  }
  const sk = sketch;
  if (!sk) return;
  if (sk.tool === 'polygon' || sk.tool === 'star') {
    const p = guidedDraw(sk, raw, snapDraw(sk.frame, raw, drawSnapOptions(e)), e);
    sk.end = p.at;
    sk.endOn = p.onPoint;
    sk.rotation = e.shiftKey ? Math.round((Math.atan2(raw[1] - sk.start[1], raw[0] - sk.start[0]) * 180) / Math.PI / 15) * 15 : 90;
    drawSketch();
    return;
  }
  const hit = sk.tool === 'line' || sk.tool === 'edge' ? nodeAt(matches.values(), raw, 4 * px()) : null;
  const endHit = hit && hit.spec !== sk.startHit?.spec ? hit : null;
  if (endHit) {
    sk.end = hitPoint(endHit);
    sk.endOn = true;
  } else {
    const snapped = snapDraw(sk.frame, e.shiftKey && !sk.startHit ? constrain(sk.tool, sk.start, raw) : raw, drawSnapOptions(e));
    // ⇧'s constraint goes before the guides
    const p = e.shiftKey && !sk.startHit ? ((sk.used = []), snapped) : guidedDraw(sk, raw, snapped, e);
    sk.end = e.shiftKey && !sk.startHit && !p.onPoint ? constrain(sk.tool, sk.start, p.at) : p.at;
    sk.endOn = p.onPoint;
  }
  sk.endHit = endHit;
  drawSketch();
}

function sketchUp(e: PointerEvent): void {
  if (pen) {
    if (pen.down) pen.down = null;
    drawSketch();
    return;
  }
  sketchMove(e);
  const sk = sketch;
  unlisten();
  sketch = null;
  overlayDrag.replaceChildren();
  if (!sk) return;
  justDragged = true;
  setTimeout(() => (justDragged = false), 0);
  if (Math.hypot(sk.end[0] - sk.start[0], sk.end[1] - sk.start[1]) < 3 * px()) return;
  if (sk.tool === 'edge' && !sk.endHit) {
    statusWords.textContent = 'An edge goes from a node to a node: end on another';
    return;
  }
  // the nodes' places in the text are the typeset text's
  if ((sk.startHit || sk.endHit) && typeset?.text !== doc()) {
    statusWords.textContent = 'Not drawn: wait for the picture to be typeset, then draw again';
    return;
  }
  if (sk.tool === 'polygon' || sk.tool === 'star') {
    finishDrawn({ tool: sk.tool, points: [sk.start, sk.end], onPoint: [sk.startOn, sk.endOn], sides: sk.tool === 'polygon' ? polySides : starPoints, rotation: sk.rotation ?? 90 }, sk.frame);
    return;
  }
  const ends = sk.tool === 'line' || sk.tool === 'edge' ? nodeRefs(parsed, [sk.startHit, sk.endHit]) : { refs: [], reps: [] };
  finishDrawn({ tool: sk.tool, points: [sk.start, sk.end], onPoint: [sk.startOn, sk.endOn], refs: ends.refs, route, ...(sk.tool === 'edge' && edgeLabel.trim() ? { label: edgeLabel.trim() } : {}) }, sk.frame, ends.reps);
}

function penDown(raw: Pt, f: Frame, o: ReturnType<typeof drawSnapOptions>): void {
  if (pen && pen.points.length >= 2 && Math.hypot(raw[0] - pen.points[0]![0], raw[1] - pen.points[0]![1]) <= 6 * px()) {
    finishPen(true);
    return;
  }
  const p = snapDraw(f, raw, o);
  pen ??= { frame: f, points: [], on: [], controls: [], down: null, hover: null };
  pen.points.push(p.at);
  pen.on.push(p.onPoint);
  pen.controls.push({});
  pen.down = p.at;
  statusWords.textContent = pen.points.length >= 2 ? 'Return ends the path; a click on its first point closes it' : '';
  drawSketch();
}

function finishPen(closed: boolean): void {
  const p = pen;
  cancelSketch();
  if (!p || p.points.length < 2) return;
  finishDrawn({ tool: 'pen', points: p.points, onPoint: p.on, pen: { controls: p.controls, closed } }, p.frame);
}

function cancelSketch(): void {
  sketch = null;
  pen = null;
  unlisten();
  overlayDrag.replaceChildren();
  closeTextField(false);
}

/** The shape being drawn, drawn at once (TeX typesets it when it is put in). */
function drawSketch(): void {
  overlayDrag.replaceChildren();
  const add = (d: string): void => void overlayDrag.append(s('path', { d, class: 'prov' }));
  const P = (p: Pt): string => `${p[0]} ${p[1]}`;
  if (sketch) {
    const { start: a, end: b } = sketch;
    if (sketch.tool === 'rect') add(`M${P(a)}L${b[0]} ${a[1]}L${P(b)}L${a[0]} ${b[1]}Z`);
    else if (sketch.tool === 'polygon' || sketch.tool === 'star') {
      const cs = shapeCorners(sketch.tool, a, Math.hypot(b[0] - a[0], b[1] - a[1]), sketch.tool === 'polygon' ? polySides : starPoints, sketch.rotation ?? 90);
      add(`M${cs.map(P).join('L')}Z`);
    }
    else if (sketch.tool === 'ellipse') {
      const rx = Math.abs(b[0] - a[0]);
      const ry = Math.abs(b[1] - a[1]);
      add(`M${a[0] - rx} ${a[1]}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0`);
    } else add(`M${P(a)}L${P(b)}`);
    drawGuides(sketch.used);
  }
  if (pen && pen.points.length > 0) {
    const pts = pen.points;
    let d = `M${P(pts[0]!)}`;
    for (let i = 1; i < pts.length; i++) {
      const c1 = pen.controls[i - 1]!.out ?? pts[i - 1]!;
      const c2 = pen.controls[i]!.in ?? pts[i]!;
      d += `C${P(c1)} ${P(c2)} ${P(pts[i]!)}`;
    }
    add(d);
    for (const c of pen.controls) for (const q of [c.in, c.out]) if (q) overlayDrag.append(s('circle', { cx: String(q[0]), cy: String(q[1]), r: String(2.5 * px()), class: 'h control' }));
    for (const q of pts) overlayDrag.append(s('rect', { x: String(q[0] - 3 * px()), y: String(q[1] - 3 * px()), width: String(6 * px()), height: String(6 * px()), class: 'h' }));
  }
}

/** The top-level item new statements go after: the selected one, if it is at the top level. */
function insertAfter(): Item | null {
  const it = selected === null ? undefined : itemsOf(parsed)[selected]?.item;
  return it && parsed.items.includes(it) ? it : null;
}

/** A drawn point lined up with the other items by the smart guides where one is near, else the grid's (or a point's) snap. */
function guidedDraw(sk: Sketch, raw: Pt, snapped: { at: Pt; onPoint: boolean }, e: { altKey: boolean }): { at: Pt; onPoint: boolean } {
  const choice = chooseMove(sk.guides, { point: [0, 0] }, raw, snapped.at, { ptPerPx: px(), on: !e.altKey, onPoint: snapped.onPoint, exact: !e.altKey && snapBox.checked });
  sk.used = choice.used;
  if (choice.words) statusWords.textContent = choice.words;
  return choice.used.length ? { at: choice.delta, onPoint: true } : snapped;
}

/** A drawn shape put in as a statement (with `more`, the names given to nodes): one transaction, the new item selected. */
function finishDrawn(d: Drawn, f: Frame, more: Replacement[] = [], style: DrawStyle = nextStyle): void {
  const statement = statementFor(d, style, f, mannerOf(parsed), snapBox.checked ? grid : 0);
  if (!statement) {
    statusWords.textContent = 'Not drawn: a point of it cannot be written in the picture’s coordinates';
    return;
  }
  if (!parsed.begin) {
    statusWords.textContent = 'Not drawn: the source pane holds no tikzpicture environment';
    return;
  }
  // an inline \tikz: the statement in its group, on its line (a `;` form gets braces)
  const ins = parsed.inline ? insertInlineStatement(parsed, statement) : insertNew(parsed, statement, insertAfter());
  if (!ins) {
    statusWords.textContent = 'Not drawn: the inline picture has nothing to add to';
    return;
  }
  const reps = [...more, ...ins];
  commitAt(reps, 'input.draw', () => {
    const at = doc().lastIndexOf(statement);
    const i = at < 0 ? null : itemAt(parsed, at);
    return i === null ? [] : [i];
  });
  statusWords.textContent = `Drawn: ${statement}`;
}

// ---------------------------------------------------------------- a node's text, in place

let textField: { input: HTMLInputElement; done: (text: string) => void; empty: boolean } | null = null;

/**
 * A field over the canvas at `at` (canvas pt): Return or leaving it puts its text in, Esc drops it.
 * One line of the source's text; with `breaks` (a node's text), ⇧Return puts in `\\` there, a
 * line break, which the node's text shows as it is written.
 */
function openTextField(at: Pt, value: string, done: (text: string) => void, empty = false, breaks = false): void {
  closeTextField(false);
  const c = clientAt(at);
  if (!c) return;
  const r = canvasBox.getBoundingClientRect();
  const input = h('input', { type: 'text', class: 'tp-nodefield', value, spellcheck: 'false', 'data-testid': 'picture-node-text', placeholder: 'Text', 'aria-label': 'The node’s text' });
  input.style.left = `${c.x - r.left}px`;
  input.style.top = `${c.y - r.top}px`;
  canvasBox.append(input);
  textField = { input, done, empty };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && e.shiftKey && breaks) {
      e.preventDefault();
      input.setRangeText('\\\\', input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length, 'end');
    } else if (e.key === 'Enter') {
      e.preventDefault();
      closeTextField(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeTextField(false);
    }
  });
  input.addEventListener('blur', () => closeTextField(true));
  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
}

function closeTextField(take: boolean): void {
  const f = textField;
  if (!f) return;
  textField = null;
  f.input.remove();
  const text = f.input.value;
  if (take && (f.empty || text.trim() !== '')) f.done(text);
}

// double-click a node: its text in place (on the canvas box: a click after a drag's pointer capture is the box's)
canvasBox.addEventListener('dblclick', (e) => {
  if ((e.target as Element).closest('.tp-nodefield')) return;
  if (tool !== 'select' || !typeset || typeset.text !== doc()) return;
  const raw = canvasAt(e);
  // a side handle (the pointer's capture makes the box the target): the node's own text width taken away
  if (raw && shownWidth?.hs.some((hd) => Math.hypot(hd.canvas[0] - raw[0], hd.canvas[1] - raw[1]) <= 7 * px())) {
    e.preventDefault();
    takeWidthAway();
    return;
  }
  // a selected matrix's cell: its text in place (a matrix of nodes', or the one node of another's cell)
  const mv = shownMatrix;
  const cell = raw && mv ? cellAtPoint(mv.cells, raw, px()) : null;
  if (cell && mv) {
    e.preventDefault();
    if (cell.text === null) {
      statusWords.textContent = `Row ${cell.row}, column ${cell.column} holds more than one node: edit it in the source pane`;
      return;
    }
    const text = doc();
    const keep = chosen();
    matrixCell = { row: cell.row, column: cell.column };
    openTextField([(cell.box[0] + cell.box[2]) / 2, (cell.box[1] + cell.box[3]) / 2], cell.text, (value) => {
      if (doc() !== text) return;
      const reps = setCellText(text, mv.matrix, cell.row, cell.column, value);
      if (reps) commit(reps, 'input.text', keep, true);
    }, true);
    return;
  }
  const hit = raw ? nodeAt(matches.values(), raw, 2 * px()) : null;
  const spec = hit?.spec;
  if (!hit || !spec?.text) return;
  e.preventDefault();
  const text = doc();
  const keep = chosen();
  const owner = itemsOf(parsed).find(({ item }) => item.kind === 'statement' && item.span.from <= spec.span.from && spec.span.to <= item.span.to)?.item;
  chooseLabel(text, parsed, owner?.kind === 'statement' ? owner : null, spec);
  openTextField(hit.cap.anchors['center']!, text.slice(spec.text.inner.from, spec.text.inner.to), (value) => {
    if (doc() !== text) return;
    const problem = pathLabelTextProblem(value);
    if (problem) {
      statusWords.textContent = `Not changed: ${problem}`;
      return;
    }
    // a new line break, where neither align nor text width is in force: align=center in the same change
    const own = owner?.kind === 'statement' ? nodeSpecs(owner).find((x) => x.span.from === spec.span.from && x.span.to === spec.span.to) : undefined;
    const r = owner?.kind === 'statement' && own ? setNodeTextBreaking(text, parsed, owner, own, value, stylesAtItem(owner)) : { reps: setNodeText(text, spec, value), aligned: false };
    commit(r.reps, 'input.text', keep, true);
    if (r.aligned) holdWords('A line break: align=center put in too, since TikZ breaks a node’s lines at \\\\ only with align or a text width');
  }, false, true);
});

// ---------------------------------------------------------------- keys on the canvas: nudges, Escape

/** Arrow-key steps waiting for the canvas to catch up with the source pane (canvas pt). */
let nudging: Pt | null = null;

/** Move the selected items by an arrow key's step (or, with null, by the steps waiting). */
function nudge(step: Pt | null, report = true): void {
  if (step) nudging = nudging ? [nudging[0] + step[0], nudging[1] + step[1]] : step;
  if (!nudging) return;
  const sel = chosen();
  if (sel.length === 0) {
    nudging = null;
    return;
  }
  // the canvas behind the source pane: the steps wait for it
  if (!typeset || typeset.text !== doc()) return;
  const ms = sel.map(handMatch);
  const delta = nudging;
  nudging = null;
  const block = sel.length === 1 && !(ms[0] && movable(doc(), ms[0])) ? blockOf(sel[0]!) : null;
  const reps = block ? moveAsBlock(parsed, typeset.match, block.item, delta, block.frame) : ms.every((m) => m !== null) ? moveItems(doc(), ms as ItemMatch[], delta) : null;
  if (!reps) {
    if (report) statusWords.textContent = 'Not moved: a point of it follows a node or is computed by TeX, or it is shown only';
    return;
  }
  commit(reps, 'input.nudge', sel, false);
}

document.addEventListener(
  'keydown',
  (e) => {
    if (drag && e.key === 'Escape') {
      e.preventDefault();
      dragCancel();
      return;
    }
    const active = document.activeElement;
    // in a field or the source pane, keys are theirs; in a list, letters are (type to find)
    const typing = active === editorHost || !!(active && active.closest('input, textarea'));
    const listing = !!(active && active.closest('select'));
    if (cd) {
      cd.key(e, { typing, listing });
      return;
    }
    if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // plot mode: Esc leaves it (docs/26 §5.1)
      if (e.key === 'Escape' && !sketch && !pen && tool === 'select' && plots.active()) {
        e.preventDefault();
        select(null, 'canvas');
        return;
      }
      if (e.key === 'Escape' && (sketch || pen || tool !== 'select')) {
        e.preventDefault();
        if (sketch || pen) cancelSketch();
        else setTool('select');
        return;
      }
      if (e.key === 'Enter' && pen) {
        e.preventDefault();
        finishPen(false);
        return;
      }
      if (listing) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && chosen().length > 0) {
        e.preventDefault();
        arrangeDelete();
        return;
      }
      const t = e.key.length === 1 && !e.shiftKey ? toolOfKey(e.key) : null;
      if (t) {
        e.preventDefault();
        setTool(t);
        return;
      }
    }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    if (e.metaKey || e.ctrlKey || e.altKey || drag || chosen().length === 0) return;
    if (active === editorHost || (active && active.closest('input, select, textarea, button, .tp-tree'))) return;
    e.preventDefault();
    e.stopPropagation();
    // the step in the item's own units: from its points (the canvas may be a step behind; the frame is the same)
    const items = itemsOf(parsed);
    const it = items[selected!];
    const m = it ? matches.get(it.item) : undefined;
    const frame = (m && (moveReference(m) ?? m.vertices[0]))?.frame ?? null;
    nudge(nudgeDelta(e.key, frame, grid, e.shiftKey));
  },
  true,
);

// ---------------------------------------------------------------- the structure list and the inspector

/** The structure list's glyphs (as the mockup's: 13 × 13, drawn with a line). */
const GLYPHS: Record<Icon, Array<[keyof SVGElementTagNameMap, Record<string, string>]>> = {
  node: [['rect', { x: '1.5', y: '3.5', width: '10', height: '6', rx: '1.5' }]],
  coordinate: [['path', { d: 'M6.5 2.5v8M2.5 6.5h8' }]],
  edge: [['path', { d: 'M1.5 11L11 2M7 2h4v4' }]],
  line: [['path', { d: 'M1.5 11.5L11.5 1.5' }]],
  path: [['path', { d: 'M1.5 10C4 1 8 12 11.5 3' }]],
  closed: [['path', { d: 'M1.5 11h10L6.5 2z' }]],
  curve: [['path', { d: 'M1.5 11C2 3 11 10 11.5 2' }]],
  rectangle: [['rect', { x: '1.5', y: '2.5', width: '10', height: '8' }]],
  circle: [['circle', { cx: '6.5', cy: '6.5', r: '5' }]],
  ellipse: [['ellipse', { cx: '6.5', cy: '6.5', rx: '5.5', ry: '3.5' }]],
  arc: [['path', { d: 'M1.5 10a5 5 0 0 1 10 0' }]],
  grid: [['path', { d: 'M1.5 1.5h10v10h-10zM5 1.5v10M8 1.5v10M1.5 5h10M1.5 8h10' }]],
  fill: [['path', { d: 'M1.5 11h10L6.5 2z', class: 'filled' }]],
  plot: [['path', { d: 'M1.5 1.5v10h10M3 9.5c2-6 4-6.5 8-7.5' }]],
  loop: [['path', { d: 'M6.5 2a4.5 4.5 0 1 0 4.5 4.5M11 2v3H8' }]],
  scope: [['path', { d: 'M1.5 4h3.5l1 1.5h5.5v5h-10z' }]],
  layer: [['path', { d: 'M6.5 2l5 2.5-5 2.5-5-2.5zM1.5 8l5 2.5 5-2.5' }]],
  command: [['path', { d: 'M3.5 1.5l6 10' }]],
  environment: [['path', { d: 'M4.5 1.5c-2 0-1 5-3 5 2 0 1 5 3 5M8.5 1.5c2 0 1 5 3 5-2 0-1 5-3 5' }]],
  definition: [['path', { d: 'M2 4.5h9M2 8.5h9' }]],
  matrix: [['path', { d: 'M3.5 1.5h-2v10h2M9.5 1.5h2v10h-2M5 4.5h3M5 8.5h3' }]],
  text: [['path', { d: 'M2 2.5h9M6.5 2.5v9' }]],
};
function glyph(icon: Icon): SVGSVGElement {
  const g = s('svg', { class: 'tp-ico', viewBox: '0 0 13 13', 'aria-hidden': 'true', 'data-icon': icon });
  for (const [tag, attrs] of GLYPHS[icon]) g.append(s(tag, attrs));
  return g;
}

function drawTree(): void {
  if (cd) return cd.drawTree();
  rows = structureRows(parsed, typeset);
  const text = doc();
  const c = countRows(rows, (r) => axisSelection(text, r.item, null, matches) !== null);
  counts.textContent = rows.length === 0 ? '' : itemCount(c);
  const sel = chosen();
  tree.replaceChildren(
    ...rows.map((r) => {
      const li = h('li', { 'data-index': String(r.index), 'data-status': r.status, role: 'option', title: r.why }, glyph(r.icon), h('span', { class: 'tp-label' }, r.label));
      if (r.detail) li.append(h('span', { class: 'tp-detail' }, r.detail));
      const slide = onSlide(r.index);
      if (slide) {
        li.classList.toggle('off-slide', slide.off);
        li.append(h('span', { class: 'tp-detail tp-slide-note', 'data-testid': 'picture-slide-note' }, slide.words));
      }
      li.style.paddingLeft = `${10 + 14 * r.depth}px`;
      if (r.status === 'shown') li.append(h('span', { class: 'tp-pill' }, 'shown'));
      if (sel.includes(r.index)) {
        li.classList.add('sel');
        li.setAttribute('aria-selected', 'true');
      }
      return li;
    }),
  );
  if (rows.length === 0) tree.append(h('li', {}, h('span', { class: 'note' }, parsed.begin ? 'The picture has no items yet.' : 'The text is not a tikzpicture environment.')));
}
tree.addEventListener('click', (e) => {
  const li = (e.target as Element).closest('li[data-index]');
  if (!li) return;
  const i = Number(li.getAttribute('data-index'));
  if (e.shiftKey) toggle(i);
  else select(i, 'list');
});

/** The Inspector as last drawn: it is drawn again only when what it shows changes (a select stays open). */
let inspectorKey = '';
let sideTab: 'inspector' | 'arrange' = 'inspector';
for (const [b, t] of [[tabInspector, 'inspector'], [tabArrange, 'arrange']] as const) {
  b.addEventListener('click', () => {
    sideTab = t;
    tabInspector.classList.toggle('on', t === 'inspector');
    tabArrange.classList.toggle('on', t === 'arrange');
    inspectorKey = '';
    drawInspector();
  });
}

/** The next shape's style (the style panel with nothing selected), and an edge's route. */
const nextStyle: DrawStyle = {};
let route: EdgeRoute = '--';
/** The next edge's label (empty: none). */
let edgeLabel = '';
/** The next polygon's sides and star's points. */
let polySides = 5;
let starPoints = 5;
const NEXT_FIELDS: PanelField[] = ['color', 'width', 'dash', 'arrows', 'fill', 'pattern', 'patternColor', 'opacity', 'corners', 'shape', 'sides', 'route'];

/** The selected statements the style panel sets (editable ones). */
function styleTargets(): Array<Extract<Item, { kind: 'statement' }>> {
  return chosen()
    .map((i) => rows[i])
    .filter((r): r is Row => !!r && r.item.kind === 'statement' && r.status === 'editable')
    .map((r) => r.item as Extract<Item, { kind: 'statement' }>);
}

/** The selected items a named style can go on: editable statements, and scopes. */
function namedTargets(): Item[] {
  return chosen()
    .map((i) => rows[i])
    .filter((r): r is Row => !!r && ((r.item.kind === 'statement' && r.status === 'editable') || r.item.kind === 'scope'))
    .map((r) => r.item);
}

/** The Styles section's and Make Style's view of the page (styles-panel.ts). */
const stylesHost: StylesHost = {
  pic: () => parsed,
  items: namedTargets,
  selection: () => chosen(),
  preamble: () => eff().preamble,
  hasPreamble: () => paperPre.trim() !== '',
  colours: docColours,
  palette: docPalette,
  choices: colourChoices,
  work,
  edit: (e, event) => {
    if (e.reps.length === 0 && !e.work) return;
    commit(e.reps, event, chosen(), true, e.work);
    inspectorKey = '';
    drawInspector();
  },
  status: (words) => (statusWords.textContent = words),
  redraw: () => {
    inspectorKey = '';
    drawInspector();
  },
};

/** The Labels section's view of the page (labels-section.ts): a selected path's labels. */
const labelsHost: LabelsHost = {
  text: () => doc(),
  pic: () => parsed,
  choices: colourChoices,
  edit: (reps, event) => commit(reps, event, chosen(), true),
  status: (words) => (statusWords.textContent = words),
};

/** Make Style from Selection… (the Object menu, the Styles section): the Inspector shown, the panel at its top. */
function makeStyleFromSelection(): void {
  if (sideTab !== 'inspector') tabInspector.click();
  if (inspector.classList.contains('folded')) foldBtn.click();
  void startMakeStyle(stylesHost, proposedName());
}

/** The name Make Style offers: from the first selected item, not taken. */
function proposedName(): string {
  return proposeStyleName(parsed, namedTargets()[0] ?? null, namedStyles(parsed, eff().preamble, { colours: docColours() }), docColours());
}

/** The Inspector's Segments (segments-section.ts): the one selected editable statement, its match when current, the grid. */
const segmentsHost: SegmentsHost = {
  target: () => {
    const r = selected === null || also.length > 0 ? undefined : rows[selected];
    return r && r.item.kind === 'statement' && r.status === 'editable' ? { text: doc(), st: r.item, m: handMatch(selected!), unit: mannerOf(parsed).unit, grid: snapBox.checked ? grid : 0 } : null;
  },
  edit: (reps, words) => {
    commit(reps, 'input.segments', chosen(), true);
    statusWords.textContent = words;
  },
  refuse: (words) => {
    statusWords.textContent = words;
    inspectorKey = '';
    drawInspector();
  },
};

/** A redraw waits for the colour chooser open in the Inspector to close (the popover would go with its well). */
let inspectorWaits = false;

function drawInspector(): void {
  const open = inspector.querySelector('.tp-cc-pop:popover-open');
  if (open) {
    if (!inspectorWaits) {
      inspectorWaits = true;
      open.addEventListener(
        'toggle',
        () => {
          inspectorWaits = false;
          drawInspector();
        },
        { once: true },
      );
    }
    return;
  }
  if (cd) return cd.drawInspector();
  // a pgfplots axis: plot mode's panels (plot-panels.ts)
  if (sideTab === 'inspector' && plots.active()) {
    const key = `plot:${plots.key()}`;
    if (key === inspectorKey) return;
    inspectorKey = key;
    inspector.replaceChildren(...plots.panels());
    return;
  }
  const r = selected === null ? undefined : rows[selected];
  const sel = chosen();
  const st = r && r.item.kind === 'statement' && r.status === 'editable' ? r.item : null;
  const style = st ? styleOf(doc(), st, docColours()) : [];
  const styles = sideTab === 'inspector' ? stylesKey(stylesHost) : '';
  const shading = st ? shadingOf(doc(), st) : null;
  const m = selected === null ? null : handMatch(selected);
  const wt = sel.length === 1 && selected !== null ? widthShown(selected) : null;
  const fixed = [...new Set([...(m ? handlesOf(doc(), m, nodesByName([...matches.values()])).filter((x) => !x.draggable).map((x) => x.why!) : []), ...(wt ? wt.hs.filter((x) => !x.draggable).map((x) => `the side handles: ${x.why!}`) : [])])];
  const nk = st && st.command === 'node' ? nodeTextKeys(doc(), parsed, st, stylesAtItem(st)) : null;
  const inherited = (k: NonNullable<typeof nk>['textWidth']): { value: string; from: string } | null => (k && !k.own ? { value: k.value ?? '', from: k.from } : null);
  const xt = sel.length === 1 && selected !== null ? transformFor(selected) : null;
  const xf = xt && !('why' in xt) ? xt : null;
  const own = xf ? ownTransform(doc(), xf) : null;
  const deco = st && !isNodeStatement(st) ? decorationOf(doc(), st) : undefined;
  const plotOp = st ? plotsOf(st)[0] : undefined;
  const plot = st && plotOp ? readPlot(doc(), parsed, st, plotOp.op) : null;
  const mview = sel.length === 1 && r && r.item.kind === 'statement' && r.item.command === 'matrix' ? shownMatrix ?? matrixView(doc(), r.item, null) : null;
  const rview = sel.length === 1 && r && r.item.kind === 'opaque' && r.item.what === 'foreach' ? shownRepeat ?? repeatView(doc(), r.item, null) : null;
  const cf = st ? curveFields(doc(), st, m, typeset && typeset.text === doc() ? typeset.match : null) : null;
  const ov = sel.length === 1 && r && slideState ? overlayOf(doc(), r.item) : null;
  const slideNote = selected === null ? null : onSlide(selected);
  const labels = st && sel.length === 1 ? labelsKey(labelsHost, st) : null;
  const segs = sideTab === 'inspector' ? segmentsOf(segmentsHost) : null;
  const key = JSON.stringify([labels, styles, ov && [ov.manner, ov.text], slideNote, slideState?.slides.slide, sideTab, tool, sel, r?.label, r?.status, r?.why, style, shading, fixed, typeset?.match.mode, nextStyle, route, polySides, starPoints, sel.length > 1 && sel.every((i) => handMatch(i) && movable(doc(), handMatch(i)!)), typeset?.text === doc(), own && [own.rotate, own.scale], cf && [cf.out, cf.in, cf.bend, cf.looseness, cf.angles.editable], nk && [inherited(nk.textWidth), inherited(nk.align)], deco && [deco.name, deco.amplitude, deco.segmentLength, deco.mirror, deco.editable], plot && [plot.domain.value, plot.samples.value, plot.handler.value, plot.expression && doc().slice(plot.expression.x.from, plot.expression.y.to)], mview && [mview.matrix.rows.length, mview.matrix.columns, matrixCell, mview.why, mview.cells.length], rview && [doc().slice(rview.repeat.span.from, rview.repeat.body.span.from), rview.copies.length, rview.why], segmentsKey(segs)]);
  if (key === inspectorKey) return;
  inspectorKey = key;
  if (sideTab === 'arrange') {
    inspector.replaceChildren(...arrangePanel());
    return;
  }
  if (!r) {
    const t = typeset;
    const kv = h('div', { class: 'tp-kv', 'data-testid': 'picture-next-style' });
    for (const f of NEXT_FIELDS) {
      const value = f === 'route' ? (route === '--' ? null : route) : ((nextStyle[f as keyof DrawStyle] as string | null | undefined) ?? null);
      kv.append(h('label', {}, FIELD_LABEL[f]), fieldControl(f, value, true, undefined, (v) => setNext(f, v), colourChoices()));
    }
    kv.append(h('label', {}, 'Shading'), shadingControl(nextStyle.shading ?? null, true, undefined, false, (c) => setNext('shading', c), colourChoices()));
    if (tool === 'edge')
      kv.append(
        h('label', {}, 'Label'),
        textInput({ id: 'picture-edge-label', value: edgeLabel, placeholder: 'none', title: 'Text the next edge carries at its middle (node[auto])' }, (v) => {
          edgeLabel = v;
          inspectorKey = '';
        }),
      );
    const shape =
      tool === 'polygon'
        ? [section('Polygon', [['Sides', numberField({ id: 'picture-polygon-sides', value: polySides, step: '1', min: '3', max: '24', title: 'The next polygon’s sides' }, (v) => setShapeCount(v))]], 'picture-polygon')]
        : tool === 'star'
          ? [section('Star', [['Points', numberField({ id: 'picture-star-points', value: starPoints, step: '1', min: '2', max: '24', title: 'The next star’s points' }, (v) => setShapeCount(v))]], 'picture-star')]
          : [];
    inspector.replaceChildren(
      ...shape,
      ...(t?.match.mode === 'block' ? [h('p', { class: 'note' }, `The whole picture is one block: ${t.match.why?.text ?? ''}. Edit it in the source pane; the picture follows as you type.`)] : []),
      h('p', { class: 'tp-ihead' }, h('b', {}, 'New shapes'), h('span', { class: 'tp-detail' }, 'the style the tools draw with')),
      kv,
      h('p', { class: 'note' }, 'Select an item to change its own style. A pattern needs the patterns library; Apply adds it to the preamble.'),
      stylesSection(stylesHost),
    );
    return;
  }
  const words = inspectorWords(r.status, { repeat: !!rview, matrix: !!mview, block: sel.length === 1 && r.status === 'shown' && blockOf(selected!) !== null });
  const what = words.what;
  const making = makePanel(stylesHost, proposedName);
  const out: Node[] = [...(making ? [making] : []), h('p', { class: 'tp-ihead' }, h('b', {}, sel.length > 1 ? `${sel.length} items selected` : r.label), h('span', { class: 'tp-detail' }, sel.length > 1 ? 'the style goes to each' : what))];
  if (st) {
    const choices = colourChoices();
    const kv = h('div', { class: 'tp-kv', 'data-testid': 'picture-style' });
    for (const f of style) kv.append(h('label', {}, FIELD_LABEL[f.field]), fieldControl(f.field, f.value, f.editable, f.why, (v) => setField(f.field, v), choices, f.field === 'textWidth' && nk ? inherited(nk.textWidth) : f.field === 'align' && nk ? inherited(nk.align) : null));
    if (shading && st.command !== 'coordinate') {
      const hasFill = style.some((f) => f.field === 'fill' && f.value !== null && f.editable);
      kv.append(h('label', {}, 'Shading'), shadingControl(shading.shading, shading.editable, shading.why, hasFill, (c) => setShadingOf(c), choices));
    }
    out.push(kv);
    if (deco !== undefined) out.push(decorationSection(st, deco));
  }
  if (st || r.item.kind === 'scope') out.push(stylesSection(stylesHost));
  if (sel.length > 1) {
    const all = sel.every((i) => handMatch(i) && movable(doc(), handMatch(i)!));
    out.push(h('p', { class: 'note' }, all ? 'Drag one of them, or press the arrow keys, to move them together; Arrange lines them up.' : 'They cannot move together: one of them has a point that follows a node or is computed, or is shown only.'));
    inspector.replaceChildren(...out);
    return;
  }
  if (xf && own) out.push(transformSection(xf, own));
  if (cf && st) out.push(curveSection(st, cf));
  if (segs) out.push(segmentsSection(segs, segmentsHost));
  const ls = labels !== null && st ? labelsSection(labelsHost, st) : null;
  if (ls) out.push(ls);
  if (plot) out.push(plotSection(plot));
  if (mview) out.push(matrixSection(mview));
  if (rview) out.push(repeatSection(rview));
  if (ov && r) out.push(overlaySection(r.item, ov, slideNote));
  if (st && !isNodeStatement(st) && sel.length === 1) out.push(h('div', { class: 'tp-row' }, textButton('picture-make-repeat', 'Make Repeat', 'Copies of it along x: a \\foreach round it, its points’ x written with the variable', makeRepeatOf, true)));
  if (r.status !== 'editable') out.push(h('p', { class: 'why', 'data-testid': 'picture-why' }, r.why));
  for (const w of fixed) out.push(h('p', { class: 'why fixed' }, `Fixed: ${w}.`));
  out.push(
    h('p', { class: 'note', 'data-testid': 'picture-inspector-note' }, words.note),
  );
  inspector.replaceChildren(...out);
}

/** The Inspector's Slides (a picture in a beamer frame): its overlay specification, and the slides it is on. */
function overlaySection(item: Item, ov: ReturnType<typeof overlayOf>, note: { off: boolean; words: string } | null): HTMLElement {
  const takes = setOverlay(doc(), item, null) !== null;
  const shown = slideState?.slides.slide ?? 1;
  const words = note ? (note.off ? `Not on slide ${shown}: on ${note.words}` : note.words) : `On slide ${shown}`;
  const rows: Array<readonly [string, HTMLElement] | HTMLElement> = [];
  if (takes)
    rows.push([
      'On slides',
      textInput({ id: 'picture-overlay-spec', value: ov.text ?? '', placeholder: 'every slide', title: 'Its overlay specification, as beamer reads it: 2- (from slide 2), 1,3, 2-4; empty for every slide' }, (v) => {
        const reps = setOverlay(doc(), item, specFrom(v));
        if (reps === null) {
          statusWords.textContent = 'Not set: a specification has no braces, backslashes, semicolons or angle brackets inside';
          inspectorKey = '';
          drawInspector();
          return;
        }
        if (selected !== null) commit(reps, 'input.overlay', [selected], true);
      }),
    ]);
  else rows.push(h('p', { class: 'note' }, ov.manner === 'cover' ? 'It covers what follows it in its group.' : 'It takes no overlay specification of its own.'));
  rows.push(h('p', { class: `note${note?.off ? ' why' : ''}`, 'data-testid': 'picture-slide-words' }, words));
  return section('Slides', rows, 'picture-slides-section');
}

/** The Inspector's Rotate and Scale: the item's own, as its options write them first; a new value turns or scales it by the difference. */
function transformSection(t: TransformTarget, own: ReturnType<typeof ownTransform>): HTMLElement {
  const about = t.kind === 'node' ? 'about the point it is placed at' : 'about its centre';
  return section(
    'Transform',
    [
      ['Rotate', numberField({ id: 'picture-rotate', value: Number(own.rotate.toFixed(2)), step: '15', unit: '°', title: `Its own rotation, in degrees anticlockwise, ${about}` }, (v) => commitTransform(setOwnRotation(doc(), t, v), 'turned'))],
      ['Scale', numberField({ id: 'picture-scale', value: own.scale === null ? null : Number(own.scale.toFixed(3)), step: '0.1', min: '0.05', unit: '×', disabled: own.scale === null, title: own.scale === null ? 'Scaled across and down apart (xscale, yscale): change it in the source pane' : `Its own scale, ${about}` }, (v) => commitTransform(setOwnScale(doc(), t, v), 'scaled'))],
    ],
    'picture-transform',
  );
}

/** A path's decoration: its kind, amplitude, segment length and mirror (the library is added on Apply). */
function decorationSection(st: Extract<Item, { kind: 'statement' }>, d: ReturnType<typeof decorationOf>): HTMLElement {
  const off = d !== null && !d.editable;
  const name = d?.name ?? '';
  const options: Array<[string, string]> = [['', 'none'], ...DECORATIONS.map((x): [string, string] => [x, x])];
  if (name && !DECORATIONS.includes(name)) options.push([name, name]);
  const set = (spec: Partial<{ name: string; amplitude: string | null; segmentLength: string | null; mirror: boolean }>): void => {
    const text = doc();
    const kind = spec.name ?? name;
    const reps = kind === '' ? clearDecoration(text, st) : setDecoration(text, st, { name: kind, ...spec });
    commitTransform(reps, 'decorated');
  };
  const length = (v: string): string | null => (v.trim() === '' ? null : v.trim());
  const lib = name ? libraryFor(name) : null;
  const rows: Array<readonly [string, HTMLElement] | HTMLElement> = [
    ['Kind', selectField({ id: 'picture-decoration', value: name, options, disabled: off, title: 'The path drawn as a snake, a zigzag, a brace…' }, (v) => set({ name: v }))],
  ];
  if (name) {
    rows.push(
      ['Amplitude', textInput({ id: 'picture-decoration-amplitude', value: d?.amplitude ?? '', placeholder: '2.5pt', disabled: off, title: 'How far it swings from the path: a length; empty for TikZ’s default' }, (v) => set({ amplitude: length(v) }))],
      ['Segment', textInput({ id: 'picture-decoration-segment', value: d?.segmentLength ?? '', placeholder: '10pt', disabled: off, title: 'The length of one wave or step: a length; empty for TikZ’s default' }, (v) => set({ segmentLength: length(v) }))],
      ['', checkField({ id: 'picture-decoration-mirror', checked: d?.mirror ?? false, label: 'mirrored', disabled: off, title: 'To the other side of the path (a brace opens the other way)' }, (v) => set({ mirror: v }))],
    );
    if (lib) rows.push(h('p', { class: 'note' }, `Needs \\usetikzlibrary{${lib}}: Apply adds it to the preamble.`));
  }
  if (off && d?.why) rows.push(h('p', { class: 'why fixed' }, `Fixed: ${d.why}.`));
  return section('Decoration', rows, 'picture-decoration-section');
}

/** A plot's domain, samples, smooth or sharp, and its expression (stage 8a, packages/tikz plot.ts). */
function plotSection(p: ReturnType<typeof readPlot>): HTMLElement {
  const where = (from: string): string => (from === 'default' ? 'TikZ’s default' : from === 'plot' ? 'the plot’s own options' : from === 'statement' ? 'the statement’s options' : `the ${from}’s options (a new value goes in the plot’s own)`);
  const smoothable = ['smooth', 'smooth cycle', 'sharp plot', 'sharp cycle'].includes(p.handler.value);
  const rows: Array<readonly [string, HTMLElement] | HTMLElement> = [];
  if (p.source === 'expression') {
    const x = p.expression ? doc().slice(p.expression.x.from, p.expression.x.to) : '';
    const y = p.expression ? doc().slice(p.expression.y.from, p.expression.y.to) : '';
    rows.push(
      ['Domain', h('div', { class: 'tp-field' }, textInput({ id: 'picture-plot-from', value: p.domain.start, title: `Where ${p.variable.value} starts (from ${where(p.domain.from)})` }, (v) => commitTransform(setPlotDomain(doc(), p, v, p.domain.end), 'changed')), h('span', { class: 'tp-unit' }, 'to'), textInput({ id: 'picture-plot-to', value: p.domain.end, title: `Where ${p.variable.value} ends` }, (v) => commitTransform(setPlotDomain(doc(), p, p.domain.start, v), 'changed')))],
      ['Samples', numberField({ id: 'picture-plot-samples', value: Number(p.samples.value) || null, step: '1', min: '2', title: `How many points TikZ computes (from ${where(p.samples.from)})` }, (v) => commitTransform(setPlotSamples(doc(), p, Math.round(v)), 'changed'))],
      ['x', textInput({ id: 'picture-plot-x', value: x, wide: true, title: 'The x of each point, in pgf’s mathematics' }, (v) => commitTransform(setPlotExpression(doc(), p, { x: v }), 'changed'))],
      ['y', textInput({ id: 'picture-plot-y', value: y, wide: true, title: 'The y of each point, in pgf’s mathematics' }, (v) => commitTransform(setPlotExpression(doc(), p, { y: v }), 'changed'))],
    );
  } else rows.push(h('p', { class: 'note' }, `${p.op.points?.length ?? 0} points: drag them on the canvas.`));
  rows.push(['', checkField({ id: 'picture-plot-smooth', checked: p.handler.value.startsWith('smooth'), label: 'smooth', disabled: !smoothable, title: smoothable ? 'A smooth curve through the points, else straight lines' : `Drawn as ${p.handler.value}: change it in the source pane` }, (v) => commitTransform(setPlotSmooth(doc(), p, v), 'changed'))]);
  return section('Plot', rows, 'picture-plot');
}

/** A matrix's rows and columns, the chosen cell's row or column inserted or deleted, and its separations (stage 8a, packages/tikz matrix.ts). */
function matrixSection(v: MatrixView): HTMLElement {
  const mx = v.matrix;
  const c = matrixCell;
  const edit = (reps: Replacement[] | null, what: string, after?: { row: number; column: number } | null): void => {
    if (!reps) {
      statusWords.textContent = `Not ${what}: the matrix's text does not allow it here; change it in the source pane`;
      return;
    }
    if (after !== undefined) matrixCell = after;
    commit(reps, 'input.matrix', chosen(), true);
  };
  const lost = (which: 'row' | 'column', n: number): void => {
    const refs = referencesTo(doc(), mx, which, n);
    const reps = which === 'row' ? deleteRow(doc(), mx, n) : deleteColumn(doc(), mx, n);
    const names = [...new Set(refs.map((x) => doc().slice(x.span.from, x.span.to)))];
    edit(reps, 'deleted', null);
    if (reps && names.length > 0) statusWords.textContent = `Deleted; ${names.length === 1 ? `${names[0]} names` : `${names.join(', ')} name`} no cell now: change ${refs.length === 1 ? 'it' : 'them'} in the source pane`;
  };
  const sep = (which: 'row' | 'column'): HTMLElement => {
    const now = matrixOption(doc(), mx, `${which} sep`);
    return textInput({ id: `picture-matrix-${which}-sep`, value: typeof now === 'string' ? now : '', placeholder: 'none', title: `The ${which} separation (a length such as 2mm; empty: none)` }, (val) => edit(setMatrixSep(doc(), mx, which, val.trim() === '' ? null : val.trim()), 'changed'));
  };
  const rows: Array<readonly [string, HTMLElement] | HTMLElement> = [
    ['Size', h('span', { class: 'tp-span' }, `${mx.rows.length} × ${mx.columns}${mx.name ? `, named ${mx.name}` : ''}`)],
    ['Cell', h('span', { class: 'tp-span', 'data-testid': 'picture-matrix-cell' }, c ? `row ${c.row}, column ${c.column}` : 'click one on the canvas')],
    [
      'Row',
      h(
        'div',
        { class: 'tp-row' },
        textButton('picture-matrix-row-above', 'Above', 'A row of empty cells above the chosen cell’s (references below it renumbered)', () => edit(insertRow(doc(), mx, c?.row ?? 1), 'inserted', c && { row: c.row + 1, column: c.column }), true),
        textButton('picture-matrix-row-below', 'Below', 'A row of empty cells below the chosen cell’s (without one: after the last)', () => edit(insertRow(doc(), mx, (c?.row ?? mx.rows.length) + 1), 'inserted'), true),
        textButton('picture-matrix-row-delete', 'Delete', 'The chosen cell’s row (references below it renumbered)', () => c && lost('row', c.row), !!c && mx.rows.length > 1),
      ),
    ],
    [
      'Column',
      h(
        'div',
        { class: 'tp-row' },
        textButton('picture-matrix-column-left', 'Left', 'A column of empty cells left of the chosen cell’s', () => edit(insertColumn(doc(), mx, c?.column ?? 1), 'inserted', c && { row: c.row, column: c.column + 1 }), true),
        textButton('picture-matrix-column-right', 'Right', 'A column of empty cells right of the chosen cell’s (without one: after the last)', () => edit(insertColumn(doc(), mx, (c?.column ?? mx.columns) + 1), 'inserted'), true),
        textButton('picture-matrix-column-delete', 'Delete', 'The chosen cell’s column', () => c && lost('column', c.column), !!c && mx.columns > 1),
      ),
    ],
    ['Row sep', sep('row')],
    ['Column sep', sep('column')],
  ];
  if (v.why) rows.push(h('p', { class: 'note' }, `Its cells are not outlined: ${v.why}.`));
  else rows.push(h('p', { class: 'note' }, 'Double-click a cell to edit its text.'));
  return section('Matrix', rows, 'picture-matrix');
}

/** A `\foreach`'s list (as written), its range, step and count, and Unroll (stage 8a, packages/tikz repeat.ts). */
function repeatSection(v: RepeatView): HTMLElement {
  const rp = v.repeat;
  const edit = (reps: Replacement[] | null, what: string): void => {
    if (!reps) {
      statusWords.textContent = `Not ${what}: the list does not allow it (a macro, letters, or more values than it has); change it in the source pane`;
      return;
    }
    commit(reps, 'input.repeat', chosen(), true);
  };
  const list = rp.list.inner ? doc().slice(rp.list.inner.from, rp.list.inner.to) : (rp.list.macro ?? '');
  const range = rangeOf(rp);
  const nums = numericValues(rp);
  const step = nums && nums.length >= 2 ? Number((nums[1]! - nums[0]!).toFixed(4)) : null;
  const rows: Array<readonly [string, HTMLElement] | HTMLElement> = [
    ['Variables', h('span', { class: 'tp-span' }, rp.vars.map((x) => x.name).join(' / '))],
    ['List', textInput({ id: 'picture-repeat-list', value: list, wide: true, disabled: rp.list.macro !== null, title: rp.list.macro !== null ? 'The list is a macro: change it in the source pane' : 'The values, as pgffor reads them (1,2,3 or 1,...,5)' }, (val) => edit(setRepeatList(doc(), rp, val.split(',').map((x) => x.trim())), 'changed'))],
  ];
  if (range && nums) {
    rows.push(
      ['From', numberField({ id: 'picture-repeat-from', value: nums[0] ?? null, title: 'The first value' }, (x) => edit(setRepeatRange(doc(), rp, x, nums[nums.length - 1]!, step ?? 1), 'changed'))],
      ['To', numberField({ id: 'picture-repeat-to', value: nums[nums.length - 1] ?? null, title: 'The last value' }, (x) => edit(setRepeatRange(doc(), rp, nums[0]!, x, step ?? (x >= nums[0]! ? 1 : -1)), 'changed'))],
    );
  }
  if (nums && nums.length >= 2) rows.push(['Step', numberField({ id: 'picture-repeat-step', value: step, title: 'The difference between values' }, (x) => edit(setRepeatStep(doc(), rp, x), 'changed'))]);
  rows.push(['Copies', numberField({ id: 'picture-repeat-count', value: v.copies.length || (nums?.length ?? null), step: '1', min: '1', title: 'How many copies (a numeric list keeps its start and step)' }, (x) => edit(setRepeatCount(doc(), rp, Math.round(x)), 'changed'))]);
  rows.push(h('div', { class: 'tp-row' }, textButton('picture-repeat-unroll', 'Unroll', 'Its copies written out as plain statements, each editable', () => edit(unrollRepeat(doc(), rp), 'unrolled'), true)));
  if (v.why) rows.push(h('p', { class: 'note' }, `Its copies are not outlined: ${v.why}.`));
  else rows.push(h('p', { class: 'note' }, `${v.copies.length} copies, outlined on the canvas. Drag it to move them all.`));
  return section('Repeat', rows, 'picture-repeat');
}

/** Make Repeat: the selected statement's absolute points varied along x by a \foreach (three copies, a unit apart). */
function makeRepeatOf(): void {
  const r = selected === null ? undefined : rows[selected];
  if (!r || r.item.kind !== 'statement') return;
  const st = r.item;
  const coords: Coord[] = [];
  for (const op of st.ops) {
    if (op.kind === 'coord') coords.push(op);
    else if (op.kind === 'line' && op.target !== 'cycle') coords.push(op.target);
    else if (op.kind === 'curve') coords.push(op.c1, ...(op.c2 ? [op.c2] : []), op.target);
    else if (op.kind === 'shape' && op.target) coords.push(op.target);
    else if (op.kind === 'to') coords.push(op.target);
  }
  for (const n of nodeSpecs(st)) if (n.at) coords.push(n.at);
  const targets = coords.filter((c) => c.rel === '' && c.form === 'xy' && c.nums).map((coord) => ({ coord, axis: 0 as const }));
  const reps = targets.length ? makeRepeat(doc(), st, targets, { count: 3, step: 1 }) : null;
  if (!reps) {
    statusWords.textContent = 'Not made a repeat: it has no point written as plain numbers, or its numbers have different units';
    return;
  }
  commit(reps, 'input.repeat', chosen(), true);
  statusWords.textContent = 'Three copies a unit apart: change the list, step or count in the Inspector';
}

/** The Inspector's Out, In, Bend and Looseness of a statement's first to-path. */
function curveSection(st: Extract<Item, { kind: 'statement' }>, f: NonNullable<ReturnType<typeof curveFields>>): HTMLElement {
  const off = !f.angles.editable;
  const rel = f.angles.mode === 'angles' && f.angles.relative ? ' (relative to the line between its ends)' : '';
  const rows: Array<readonly [string, HTMLElement] | HTMLElement> = [
    ['Out', numberField({ id: 'picture-curve-out', value: f.out, step: '5', unit: '°', disabled: off, title: `The direction it leaves its start${rel}` }, (v) => commitTransform(setCurveAngle(doc(), st, f, 'out', v), 'curved'))],
    ['In', numberField({ id: 'picture-curve-in', value: f.in, step: '5', unit: '°', disabled: off, title: `The direction it leaves its target back towards the curve${rel}` }, (v) => commitTransform(setCurveAngle(doc(), st, f, 'in', v), 'curved'))],
    ['Bend', numberField({ id: 'picture-curve-bend', value: f.bend, step: '5', unit: '°', disabled: off, placeholder: 'out/in', title: 'Positive bends left, negative right; 0 is straight. It replaces out and in.' }, (v) => commitTransform(setCurveBend(doc(), st, f, v), 'curved'))],
    ['Looseness', numberField({ id: 'picture-curve-looseness', value: f.looseness, step: '0.1', min: '0.1', disabled: off, title: 'How far the curve keeps its directions (1 is TikZ’s default)' }, (v) => commitTransform(setCurveLooseness(doc(), st, f, v), 'curved'))],
  ];
  if (off && f.angles.why) rows.push(h('p', { class: 'why fixed' }, `Fixed: ${f.angles.why}.`));
  return section('Curve', rows, 'picture-curve');
}

function commitTransform(reps: Replacement[] | null, what: string): void {
  if (!reps) {
    statusWords.textContent = `Not ${what}: its frame or its options do not allow it here; change it in the source pane`;
    inspectorKey = '';
    drawInspector();
    return;
  }
  commit(reps, 'input.transform', chosen(), true);
}

/** The next polygon's sides or star's points (3 to 24 sides, 2 to 24 points). */
function setShapeCount(v: number): void {
  const n = Math.round(v);
  if (tool === 'polygon') polySides = Math.max(3, Math.min(24, n));
  else starPoints = Math.max(2, Math.min(24, n));
  inspectorKey = '';
  drawInspector();
}

/** A field of the next shape's style. */
function setNext(field: PanelField | 'shading', value: string | null | ShadingChoice): void {
  if (field === 'route') route = (value as EdgeRoute | null) ?? '--';
  else if (field === 'shading') nextStyle.shading = (value as ShadingChoice).shading;
  else (nextStyle as Record<string, string | null>)[field] = value as string | null;
  inspectorKey = '';
  drawInspector();
}

/** A field set on each selected statement: one transaction. */
function setField(field: StyleField, value: string | null): void {
  const targets = styleTargets();
  if (targets.length === 0) return;
  const reps: Replacement[] = [];
  if (field === 'textWidth' && value === null) {
    // the text width taken away: a text with \\ keeps its lines apart (nodetext.ts clearTextWidth)
    let why = '';
    for (const st of targets) {
      const r = clearTextWidth(doc(), parsed, st, stylesAtItem(st));
      if ('why' in r) why = r.why;
      else reps.push(...r.reps);
    }
    if (reps.length) commit(reps, 'input.style', chosen(), true);
    else if (why) statusWords.textContent = why;
    return;
  }
  for (const st of targets) {
    const r = setStyle(doc(), st, field, value, docColours());
    if (r === null) {
      statusWords.textContent = `Not changed: the ${FIELD_LABEL[field].toLowerCase()} is not one this item takes here, or is set elsewhere in the statement; change it in the source pane`;
      inspectorKey = '';
      drawInspector();
      return;
    }
    reps.push(...r);
  }
  commit(reps, 'input.style', chosen(), true);
}

function setShadingOf(c: ShadingChoice): void {
  const reps: Replacement[] = [];
  for (const st of styleTargets()) {
    const r = setShading(doc(), st, c.shading, c.replaceFill);
    if (r === null) {
      statusWords.textContent = 'Not changed: the shading is one of its own, or set elsewhere in the statement; change it in the source pane';
      return;
    }
    reps.push(...r);
  }
  commit(reps, 'input.style', chosen(), true);
}

// ---------------------------------------------------------------- Arrange (align, distribute, order, group, duplicate, delete)

const ALIGN: Array<[AlignHow, string, string]> = [
  ['left', 'Left edges', 'M2 1v11M4 3h7v3H4zM4 8h4v3H4z'],
  ['hcenter', 'Centres across', 'M6.5 1v11M3 3h7v3H3zM4.5 8h4v3h-4z'],
  ['right', 'Right edges', 'M11 1v11M2 3h7v3H2zM5 8h4v3H5z'],
  ['top', 'Top edges', 'M1 2h11M3 4v7h3V4zM8 4v4h3V4z'],
  ['vcenter', 'Centres down', 'M1 6.5h11M3 3v7h3V3zM8 4.5v4h3v-4z'],
  ['bottom', 'Bottom edges', 'M1 11h11M3 2v7h3V2zM8 5v4h3V5z'],
];

function iconButton(id: string, title: string, d: string, run: () => void, enabled: boolean): HTMLButtonElement {
  const b = h('button', { type: 'button', class: 'tp-ibtn', title, 'aria-label': title, 'data-testid': id });
  const g = s('svg', { viewBox: '0 0 13 13', class: 'tp-ico', 'aria-hidden': 'true' });
  g.append(s('path', { d }));
  b.append(g);
  if (!enabled) b.disabled = true;
  b.addEventListener('click', run);
  return b;
}
function textButton(id: string, label: string, title: string, run: () => void, enabled: boolean): HTMLButtonElement {
  const b = h('button', { type: 'button', class: 'tp-btn small', title, 'data-testid': id }, label);
  if (!enabled) b.disabled = true;
  b.addEventListener('click', run);
  return b;
}

function arrangePanel(): Node[] {
  const sel = chosen();
  const current = typeset !== null && typeset.text === doc();
  const items = sel.map((i) => itemsOf(parsed)[i]?.item).filter((x): x is Item => !!x);
  const one = items.length === 1 ? items[0]! : null;
  const k = mac ? '⌘' : 'Ctrl+';
  return [
    h('p', { class: 'tp-ahead' }, 'Align'),
    h('div', { class: 'tp-row' }, ...ALIGN.map(([how, title, d]) => iconButton(`picture-align-${how}`, title, d, () => arrangeAlign(how), current && sel.length >= 2))),
    h('p', { class: 'tp-ahead' }, 'Distribute'),
    h(
      'div',
      { class: 'tp-row' },
      iconButton('picture-distribute-x', 'Equal gaps across', 'M1 2v9M12 2v9M4 4h2v5H4zM8 4h2v5H8z', () => arrangeDistribute('x'), current && sel.length >= 3),
      iconButton('picture-distribute-y', 'Equal gaps down', 'M2 1h9M2 12h9M4 4v2h5V4zM4 8v2h5V8z', () => arrangeDistribute('y'), current && sel.length >= 3),
    ),
    h('p', { class: 'note' }, 'Nodes placed relative to another (right=of) keep their placement and are left out.'),
    h('p', { class: 'tp-ahead' }, 'Order'),
    h(
      'div',
      { class: 'tp-row' },
      textButton('picture-order-forward', 'Forward', `Drawn after the next item (${k}])`, () => arrangeOrder('forward'), one !== null),
      textButton('picture-order-backward', 'Backward', `Drawn before the item before (${k}[)`, () => arrangeOrder('backward'), one !== null),
      textButton('picture-order-front', 'To Front', `Drawn last (⇧${k}])`, () => arrangeOrder('front'), one !== null),
      textButton('picture-order-back', 'To Back', `Drawn first (⇧${k}[)`, () => arrangeOrder('back'), one !== null),
    ),
    h('p', { class: 'tp-ahead' }, 'Group'),
    h(
      'div',
      { class: 'tp-row' },
      textButton('picture-group', 'Group', `The selected items in a scope (${k}G)`, arrangeGroup, items.length >= 1),
      textButton('picture-ungroup', 'Ungroup', `The scope's items without it (⇧${k}G)`, arrangeUngroup, one?.kind === 'scope'),
    ),
    h('p', { class: 'note' }, 'A group is a scope environment.'),
    h('p', { class: 'tp-ahead' }, 'Layers'),
    h(
      'div',
      { class: 'tp-row' },
      textButton('picture-layer-back', 'Send to Back', 'Onto the back-most layer, where it is in the source (a background layer is declared on Apply when the paper has none)', () => arrangeLayer('back'), one !== null && one.kind !== 'scope'),
      textButton('picture-layer-front', 'Bring to Front', 'Onto the front-most layer (a foreground layer is declared on Apply when the paper has none)', () => arrangeLayer('front'), one !== null && one.kind !== 'scope'),
    ),
    h('p', { class: 'note', 'data-testid': 'picture-layer' }, one && one.kind !== 'scope' ? `On layer ${layerOf(parsed, one)}; the paper's order: ${paperLayers(picture?.preamble ?? '').order.join(', ')}.` : 'Order moves an item among the others; a layer moves it across all of them.'),
    h('p', { class: 'tp-ahead' }, 'Clip'),
    h(
      'div',
      { class: 'tp-row' },
      textButton('picture-clip-rect', 'Rectangle', 'Only what lies inside a rectangle round them is drawn: a scope whose first statement is a \\clip (a selected scope gets the clip itself)', () => arrangeClip('rectangle'), current && items.length >= 1),
      textButton('picture-clip-ellipse', 'Ellipse', 'Only what lies inside an ellipse round them is drawn', () => arrangeClip('ellipse'), current && items.length >= 1),
      textButton('picture-clip-remove', 'Remove', 'The selected clip, or the selected scope’s, taken away', arrangeUnclip, one !== null && clipToRemove(parsed, one) !== null),
    ),
    h('p', { class: 'note' }, 'Select the clip to change its shape by its handles.'),
    ...(parsed.inline
      ? [
          h('p', { class: 'tp-ahead' }, 'Picture'),
          h('div', { class: 'tp-row' }, textButton('picture-make-display', 'Make Display Picture', 'The inline \\tikz as a tikzpicture environment, in place', makeDisplay, true)),
          h('p', { class: 'note' }, 'An inline \\tikz: new items go in its braces, on its line; Apply keeps it inline.'),
        ]
      : []),
    h('p', { class: 'tp-ahead' }, 'Items'),
    h(
      'div',
      { class: 'tp-row' },
      textButton('picture-duplicate', 'Duplicate', `A copy after each, moved by a grid step (${k}D)`, arrangeDuplicate, items.length >= 1),
      textButton('picture-delete', 'Delete', 'The selected items, with their lines (⌫)', arrangeDelete, items.length >= 1),
    ),
  ];
}

/** The selected items' matches, when the canvas shows the source pane's text; null (said in the status line) otherwise. */
function selectedMatches(): ItemMatch[] | null {
  if (!typeset || typeset.text !== doc()) {
    statusWords.textContent = 'Wait for the picture to be typeset, then try again';
    return null;
  }
  return chosen()
    .map(handMatch)
    .filter((x): x is ItemMatch => x !== null);
}

function arrangeAlign(how: AlignHow): void {
  const ms = selectedMatches();
  if (!ms) return;
  const r = alignItems(doc(), ms, how);
  if (!r) {
    statusWords.textContent = 'Not aligned: fewer than two of the selected items can move by their numbers';
    return;
  }
  statusWords.textContent = r.left > 0 ? `${r.left} of the items cannot move by their numbers and were left out` : '';
  commit(r.reps, 'input.align', chosen(), true);
}

function arrangeDistribute(axis: 'x' | 'y'): void {
  const ms = selectedMatches();
  if (!ms) return;
  const r = distributeItems(doc(), ms, axis);
  if (!r) {
    statusWords.textContent = 'Not distributed: fewer than three of the selected items can move by their numbers';
    return;
  }
  statusWords.textContent = r.left > 0 ? `${r.left} of the items cannot move by their numbers and were left out` : '';
  commit(r.reps, 'input.align', chosen(), true);
}

function selectedItems(): Item[] {
  return chosen()
    .map((i) => itemsOf(parsed)[i]?.item)
    .filter((x): x is Item => !!x);
}

function arrangeOrder(how: Order): void {
  const items = selectedItems();
  if (items.length !== 1) return;
  const item = items[0]!;
  const text = doc().slice(item.span.from, item.span.to);
  const reps = reorder(parsed, item, how);
  if (!reps) {
    statusWords.textContent = how === 'forward' || how === 'front' ? 'It is drawn last already' : 'It is drawn first already';
    return;
  }
  commitAt(reps, 'input.order', () => {
    const i = itemsOf(parsed).findIndex((x) => doc().slice(x.item.span.from, x.item.span.to) === text);
    return i >= 0 ? [i] : [];
  });
}

function arrangeGroup(): void {
  const items = selectedItems();
  if (items.length === 0) return;
  const r = groupItems(parsed, items);
  if (!r) {
    statusWords.textContent = 'Not grouped: the items are not in one scope';
    return;
  }
  // r.at: the scope's start in the new text
  commitAt(r.reps, 'input.group', () => [itemAt(parsed, r.at)].filter((x): x is number => x !== null));
}

function arrangeClip(kind: 'rectangle' | 'ellipse'): void {
  if (!typeset || typeset.text !== doc()) {
    statusWords.textContent = 'Wait for the picture to be typeset, then try again';
    return;
  }
  const sel = chosen();
  const all = itemsOf(parsed);
  const items = selectedItems();
  const ms = sel.flatMap((i) => within(all, i)).map((j) => matches.get(all[j]!.item)).filter((x): x is ItemMatch => !!x);
  const r = clipSelection(parsed, typeset.match, items, ms, kind);
  if (!Array.isArray(r)) {
    statusWords.textContent = `Not clipped: ${r.why}`;
    return;
  }
  // the clip selected after, for its handles
  // the clip selected after, for its handles: the first \clip from the first item's line on
  const at = doc().lastIndexOf('\n', items[0]!.span.from - 1) + 1;
  commitAt(r, 'input.clip', () => {
    const k = itemsOf(parsed).findIndex((x) => x.item.kind === 'statement' && x.item.command === 'clip' && x.item.span.from >= at);
    return k >= 0 ? [k] : [];
  });
}

function arrangeUnclip(): void {
  const items = selectedItems();
  const c = items.length === 1 ? clipToRemove(parsed, items[0]!) : null;
  if (!c) return;
  commit(removeClip(parsed, c), 'input.clip', [], true);
}

/** Where Send to Back and Bring to Front put the layers they asked the preamble for (the order Apply writes). */
const layerPlaced = new Map<string, 'back' | 'front'>();

/** The layers' preamble lines the text needs (Apply, Save as Figure File). */
function layerLines(text: string): string[] {
  // and pgfplots, for an axis the paper does not load it for (docs/26 §6: in the same Undo as the picture)
  const plots = pgfplotsLines(picture?.preamble ?? '', text).slice(0, 4);
  return [...preambleLinesFor(picture?.preamble ?? '', parsePicture(text), layerPlaced).slice(0, 8 - plots.length), ...plots];
}

/** Send to Back or Bring to Front across layers: onto the back-most or front-most layer, declared on Apply when the paper has none. */
function arrangeLayer(where: 'back' | 'front'): void {
  const items = selectedItems();
  const it = items.length === 1 ? items[0]! : null;
  if (!it) return;
  const layers = layersOf(picture?.preamble ? paperPreambleOnly() : '', parsed);
  const r = where === 'back' ? sendToBack(parsed, it, layers) : bringToFront(parsed, it, layers);
  if (!r) {
    statusWords.textContent = 'Not moved to another layer: it shares its line with the items next to it on its layer';
    return;
  }
  if (r.reps.length === 0) {
    statusWords.textContent = `It is on the ${where === 'back' ? 'back-most' : 'front-most'} layer already`;
    return;
  }
  const name = /\pgfdeclarelayer\{([^}]*)\}/.exec(r.preamble?.lines.join('\n') ?? '')?.[1];
  if (name) layerPlaced.set(name, where);
  const at = it.span.from;
  commitAt(r.reps, 'input.layer', () => {
    // the item again, by its start (a pgfonlayer round it starts a line before)
    const now = itemsOf(parsed);
    const k = now.findIndex((x) => x.item.kind !== 'scope' && x.item.span.from >= at);
    return k >= 0 ? [k] : [];
  });
  if (r.preamble) statusWords.textContent = `On a new layer: Apply adds ${r.preamble.lines.join(', ')} to the preamble`;
}

/** The paper's preamble as the window was given it, before \begin{document}. */
function paperPreambleOnly(): string {
  const p = picture?.preamble ?? '';
  const end = p.search(/\\begin\s*\{document\}/);
  return end >= 0 ? p.slice(0, end) : p;
}

function arrangeUngroup(): void {
  const items = selectedItems();
  const sc = items.length === 1 && items[0]!.kind === 'scope' ? items[0]! : null;
  if (!sc || sc.kind !== 'scope') return;
  const r = ungroup(parsed, sc);
  if (!Array.isArray(r)) {
    statusWords.textContent = `Not ungrouped: ${r.why}`;
    return;
  }
  commit(r, 'input.group', [], true);
}

function arrangeDuplicate(): void {
  const items = selectedItems();
  if (items.length === 0) return;
  const current = typeset !== null && typeset.text === doc();
  const step = grid * unitPt();
  const text = doc();
  const r = duplicateItems(parsed, items, (it) => {
    const m = current ? matches.get(it) : undefined;
    return m ? translateItem(text, m, [step, -step]) : null;
  });
  commitAt(r.reps, 'input.duplicate', () => r.starts.map((at) => itemAt(parsed, at)).filter((x): x is number => x !== null));
}

function arrangeDelete(): void {
  const items = selectedItems();
  if (items.length === 0) return;
  if (parsed.inline) {
    // in a paragraph: an item and the blank before it, not its line
    const reps = items.length === 1 ? removeInlineItem(parsed, items[0]!) : null;
    if (!reps) {
      statusWords.textContent = items.length === 1 ? 'Not deleted: it is the inline picture’s only statement (delete the picture in the paper)' : 'In an inline picture, delete one item at a time';
      return;
    }
    commit(reps, 'input.delete', [], true);
    return;
  }
  commit(deleteItems(parsed, items), 'input.delete', [], true);
}

/** Make Display Picture: an inline \tikz as a tikzpicture environment, in place (Apply writes it so). */
function makeDisplay(): void {
  const reps = toEnvironment(parsed);
  if (reps.length === 0) return;
  commit(reps, 'input.display', chosen(), true);
  statusWords.textContent = 'Now a tikzpicture environment: Apply puts it in the paper so';
}

/**
 * An edit that would take part of an inline \tikz out of it (a new line after a `;` form's
 * statement, a scope round it): refused, with what to do. Other pictures: nothing to check.
 */
function breaksInline(reps: readonly Replacement[]): boolean {
  if (!parsed.inline) return false;
  const after = parsePicture(applyReplacements(doc(), reps));
  // the picture still ends where its text does: its closing brace, or a `;` form's one statement
  const extent = after.end ? after.end.to : (after.items[after.items.length - 1]?.span.to ?? 0);
  const ok = !!after.inline && extent === after.text.trimEnd().length;
  if (!ok) statusWords.textContent = 'Not changed: it would take part of the picture out of the inline \\tikz. Make it a display picture first (Arrange → Make Display Picture)';
  return !ok;
}

// ---------------------------------------------------------------- plot mode (docs/26 §5; plot-view.ts)

/** A pgfplots axis selected alone: its edges and data points on the canvas, its panels in the Inspector. */
const plots = new PlotView({
  doc,
  parsed: () => parsed,
  typeset: () => typeset,
  matches: () => matches,
  selectedIndex: () => (selected !== null && also.length === 0 ? selected : null),
  px,
  snapping: (e) => snapBox.checked && !e.altKey,
  commit: (reps, event, files) => commit(reps, event, chosen(), true, null, files),
  fileText: (n) => data.text(n),
  fileWhy: (n) => data.why(n),
  palette: () => docPalette(),
  data: () => view.state.field(dataField),
  status: (words) => (statusWords.textContent = words),
  notice: showNotice,
  hideNotice,
  sendCandidate: (text, files) => sendCandidate(text, (files ?? []).flatMap((f) => data.asSent(f.name, f.text) ?? [])),
  render: () => render(),
  redrawInspector: () => {
    inspectorKey = '';
    drawInspector();
  },
  startDrag: (e, at, state) => {
    startDrag(e, { kind: 'plot', handle: null, ms: [], keep: chosen(), points: [] }, at);
    drag!.plot = state;
  },
});

// ---------------------------------------------------------------- selection

function select(index: number | null, from: 'list' | 'canvas' | 'source'): void {
  if (cd) {
    // a diagram's selection is the mode's: a place, an arrow, a row or a column
    if (from === 'source') cd.fromSource(view.state.selection.main.head);
    else cd.clear();
    return;
  }
  selected = index;
  also = [];
  const item = index === null ? undefined : itemsOf(parsed)[index]?.item;
  if (item && from !== 'source') {
    selecting = true;
    try {
      view.dispatch({ selection: EditorSelection.single(item.span.from, item.span.to), scrollIntoView: true });
    } finally {
      selecting = false;
    }
  }
  render();
  if (from === 'list') tree.querySelector('li.sel')?.scrollIntoView({ block: 'nearest' });
}

/** ⇧-click: an item added to the selection, or taken from it. */
function toggle(index: number): void {
  if (index === selected) {
    selected = also.shift() ?? null;
  } else if (also.includes(index)) {
    also = also.filter((i) => i !== index);
  } else {
    if (selected !== null) also.unshift(selected);
    selected = index;
  }
  const item = selected === null ? undefined : itemsOf(parsed)[selected]?.item;
  if (item) {
    selecting = true;
    try {
      view.dispatch({ selection: EditorSelection.single(item.span.from, item.span.to), scrollIntoView: true });
    } finally {
      selecting = false;
    }
  }
  render();
}

function render(): void {
  drawTree();
  drawOverlay();
  drawInspector();
  drawGridChoices();
  sendMenu();
}

// ---------------------------------------------------------------- notices

function showNotice(text: string, tone: 'info' | 'warning' | 'error', actions: Array<{ label: string; run: () => void; id: string }> = []): void {
  noticeText.textContent = text;
  notice.className = `tp-notice ${tone}`;
  notice.dataset['tone'] = tone;
  for (const b of [...notice.querySelectorAll('button, .tp-notice-input')]) b.remove();
  for (const a of actions) {
    const b = h('button', { class: 'tp-btn', type: 'button', 'data-testid': a.id }, a.label);
    b.addEventListener('click', a.run);
    notice.append(b);
  }
  notice.hidden = false;
}
function hideNotice(): void {
  notice.hidden = true;
}

// ---------------------------------------------------------------- Apply, Revert, Close

async function apply(close = false): Promise<void> {
  if (gone) return;
  if (conflict !== null) {
    showNotice('Choose what to keep first: the picture changed in the main window where you have changes here too.', 'warning', [
      { label: 'Keep Mine', run: keepMine, id: 'picture-keep-mine' },
      { label: 'Take the Paper’s', run: takePapers, id: 'picture-take-paper' },
    ]);
    return;
  }
  const text = doc();
  const files = data.forApply();
  const pre = eff();
  if (text === base && pre.pending === NO_WORK && files.length === 0) {
    if (close) api.close();
    return;
  }
  const wrap = fresh ? { figure: wrapBox.checked, caption: captionInput.value.trim(), label: labelInput.value.trim() } : null;
  if (wrap && (!/^[A-Za-z0-9:_.-]{0,80}$/.test(wrap.label) || !balancedBraces(wrap.caption))) {
    showNotice('The label is letters, digits and “:”, “_”, “.”, “-”; the caption’s braces must pair.', 'warning', [{ label: 'OK', run: hideNotice, id: 'picture-notice-ok' }]);
    return;
  }
  applyBtn.disabled = true;
  const w = pre.pending;
  const r = await api.apply(text, base, { libraries: newLibraries(text), wrap, preamble: layerLines(text), ...(w !== NO_WORK ? { styles: [...w.styles], colours: [...w.colours] } : {}), ...(files.length > 0 ? { files } : {}) });
  if (r.ok) {
    // the paper reports its new text of the picture (none comes when only data files changed)
    if (text !== base) applied = text;
    data.applied(files);
    base = text;
    pending = ChangeSet.empty(text.length);
    tookPreamble(pre.preamble);
    if (fresh) {
      fresh = false;
      freshBar.hidden = true;
    }
    updatePending();
    statusWords.textContent = 'Applied: one Undo in the main window takes it back';
    if (close) api.close();
  } else {
    updatePending();
    showNotice(`Not applied. ${r.reason}`, 'warning', [{ label: 'OK', run: hideNotice, id: 'picture-notice-ok' }]);
  }
}

/** The TikZ libraries the text needs that the paper's text of the picture did not: Apply adds them to the preamble unless it has them. */
function newLibraries(text: string): string[] {
  const had = new Set(librariesNeeded(base));
  return librariesNeeded(text).filter((l) => !had.has(l));
}

function balancedBraces(t: string): boolean {
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '\\') i++;
    else if (t[i] === '{') depth++;
    else if (t[i] === '}' && --depth < 0) return false;
  }
  return depth === 0;
}

// ---------------------------------------------------------------- Save as Figure File…

/** The name offered: the picture's label without `fig:`, else "picture". */
function figureName(): string {
  const label = /\\label\{(?:fig:)?([A-Za-z0-9_.-]{1,60})\}/.exec(doc())?.[1] ?? picture?.label?.replace(/^fig:/, '') ?? '';
  return /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(label) ? label : 'picture';
}

function askFigureName(): void {
  if (gone || conflict !== null) return;
  const input = h('input', { type: 'text', class: 'tp-text tp-notice-input', value: figureName(), spellcheck: 'false', 'data-testid': 'picture-figure-name' });
  showNotice('Save the picture as figures/<name>.tex, with \\input{figures/<name>} in its place in the paper. Name:', 'info', [
    { label: 'Save', run: () => void saveFigure(input.value), id: 'picture-figure-save' },
    { label: 'Cancel', run: hideNotice, id: 'picture-figure-cancel' },
  ]);
  notice.insertBefore(input, notice.querySelector('button'));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void saveFigure(input.value);
    } else if (e.key === 'Escape') hideNotice();
  });
  input.focus();
  input.select();
}

async function saveFigure(name: string): Promise<void> {
  const n = name.trim().replace(/\.tex$/i, '');
  if (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,79}$/.test(n) || n.includes('..')) {
    statusWords.textContent = 'A figure file’s name is letters, digits, “-”, “_” and “.”';
    return;
  }
  const text = doc();
  const pre = eff();
  const r = await api.saveFigure(n, text, base, newLibraries(text), layerLines(text), { styles: [...pre.pending.styles], colours: [...pre.pending.colours] });
  if (r.ok) {
    hideNotice();
    statusWords.textContent = `Saved as figures/${n}.tex`;
    pending = ChangeSet.empty(text.length);
    base = text;
    tookPreamble(pre.preamble);
    updatePending();
  } else showNotice(`Not saved. ${r.reason}`, 'warning', [{ label: 'OK', run: hideNotice, id: 'picture-notice-ok' }]);
}
figureBtn.addEventListener('click', askFigureName);

/**
 * After an Apply: the paper's preamble has the work made, and the work is cleared (outside the
 * Undo history: an Undo after it may bring back intents the paper has now, which change nothing
 * and are not sent again; the main window's Undo takes the preamble's change back).
 */
function tookPreamble(made: string): void {
  if (work() === NO_WORK && made === paperPre) return;
  paperPre = made;
  // not sent again without them: the session keeps the last candidate's until the next, which the
  // paper's preamble makes harmless (defined again as they are), and the paper may not have them yet
  sentWork = '';
  view.dispatch({ effects: setWork.of(NO_WORK), annotations: Transaction.addToHistory.of(false) });
}

function revert(): void {
  if (!dirty()) return;
  // the text, the preamble's styles and colours and the data files, back as the paper has them: one Undo step
  view.dispatch({ changes: diffChanges(doc(), base), effects: [...(work() !== NO_WORK ? [setWork.of(NO_WORK)] : []), ...data.revertEffects()], userEvent: 'input.revert' });
}

applyBtn.addEventListener('click', () => void apply());
revertBtn.addEventListener('click', revert);
api.onApplyAndClose(() => void apply(true));

// ---------------------------------------------------------------- the window's own menu (menu.ts, main/picture-menu.ts)

/** Where the focus is, for a command: the source pane, a text field, or elsewhere. */
function focusNow(): Focus {
  const a = document.activeElement;
  if (a === editorHost) return 'source';
  if (a instanceof HTMLTextAreaElement || (a instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'color', 'button'].includes(a.type))) return 'field';
  return 'other';
}

/** A View toggle's check box, set and told. */
function toggleBox(box: HTMLInputElement): void {
  box.checked = !box.checked;
  box.dispatchEvent(new Event('change'));
  sendMenu();
}

/** Unroll: the selected \foreach written out. */
function unrollSelected(): void {
  const r = selected === null ? undefined : rows[selected];
  const v = r && r.item.kind === 'opaque' && r.item.what === 'foreach' ? repeatView(doc(), r.item, null) : null;
  const reps = v ? unrollRepeat(doc(), v.repeat) : null;
  if (!reps) {
    statusWords.textContent = 'Not unrolled: select a \\foreach whose list the editor reads';
    return;
  }
  commit(reps, 'input.repeat', chosen(), true);
}

/** Every item selected (Select All with the focus on the canvas or the lists). */
function selectAllItems(): void {
  const n = itemsOf(parsed).length;
  if (n === 0) return;
  selected = 0;
  also = Array.from({ length: n - 1 }, (_, i) => i + 1);
  render();
}

function runCommand(c: PictureCommand, byKey: boolean): void {
  const action = commandAction(c, byKey, focusNow());
  // a diagram: the item mode's commands are the mode's or none (diagram-mode.ts `command`)
  if (cd && action !== null && cd.command(action)) {
    sendMenu();
    return;
  }
  switch (action) {
    case null:
      return;
    case 'apply':
      void apply();
      return;
    case 'apply-close':
      void apply(true);
      return;
    case 'revert':
      revert();
      return;
    case 'save-figure':
      askFigureName();
      return;
    case 'undo':
      undo(view);
      return;
    case 'redo':
      redo(view);
      return;
    case 'zoom-in':
      zoomIn.click();
      return;
    case 'zoom-out':
      zoomOut.click();
      return;
    case 'zoom-fit':
      zoomFit.click();
      return;
    case 'zoom-actual':
      pane?.command('zoom-actual');
      showZoom();
      return;
    case 'indent-more':
      indentMore(view);
      return;
    case 'indent-less':
      indentLess(view);
      return;
    case 'source-select-all':
      selectAll(view);
      return;
    case 'field-select-all':
      (document.activeElement as HTMLInputElement).select();
      return;
    case 'select-all':
      selectAllItems();
      return;
    case 'source-delete':
      view.dispatch(view.state.replaceSelection(''), { userEvent: 'delete.selection' });
      return;
    case 'field-delete':
      document.execCommand('delete');
      return;
    case 'delete':
      arrangeDelete();
      return;
    case 'duplicate':
      arrangeDuplicate();
      return;
    case 'group':
      arrangeGroup();
      return;
    case 'ungroup':
      arrangeUngroup();
      return;
    case 'forward':
    case 'backward':
    case 'front':
    case 'back':
      arrangeOrder(action);
      return;
    case 'align-left':
    case 'align-hcenter':
    case 'align-right':
    case 'align-top':
    case 'align-vcenter':
    case 'align-bottom':
      arrangeAlign(action.slice('align-'.length) as AlignHow);
      return;
    case 'distribute-x':
      arrangeDistribute('x');
      return;
    case 'distribute-y':
      arrangeDistribute('y');
      return;
    case 'layer-back':
      arrangeLayer('back');
      return;
    case 'layer-front':
      arrangeLayer('front');
      return;
    case 'clip-rectangle':
      arrangeClip('rectangle');
      return;
    case 'clip-ellipse':
      arrangeClip('ellipse');
      return;
    case 'clip-remove':
      arrangeUnclip();
      return;
    case 'make-style':
      makeStyleFromSelection();
      return;
    case 'make-repeat':
      makeRepeatOf();
      return;
    case 'unroll':
      unrollSelected();
      return;
    case 'grid':
      toggleBox(gridShow);
      return;
    case 'snap-grid':
      toggleBox(snapBox);
      return;
    case 'snap-points':
      toggleBox(snapPointsBox);
      return;
    case 'guides':
      guidesOn = !guidesOn;
      statusWords.textContent = guidesOn ? 'Smart guides on: a dragged item lines up with the others' : 'Smart guides off';
      sendMenu();
      return;
    case 'hints':
      hintsOn = !hintsOn;
      hint.hidden = !hintsOn;
      sendMenu();
      return;
    case 'fold-inspector':
      foldBtn.click();
      sendMenu();
      return;
  }
}
api.onCommand(runCommand);

/** What the window's menu shows now. */
function menuNow(): PictureMenuState {
  // a diagram: no items to arrange (the mode takes Delete); View → Grid is the mode's switch
  if (cd) {
    return menuState({ dirty: dirty(), gone, undo: undoDepth(view.state) > 0, redo: redoDepth(view.state) > 0, count: 0, scope: false, current: false, unclip: false, makeStyle: false, makeRepeat: false, unroll: false, grid: cd.grid(), snapGrid: snapBox.checked, snapPoints: snapPointsBox.checked, guides: guidesOn, hints: hintsOn, folded: inspector.classList.contains('folded') });
  }
  const sel = chosen();
  const items = sel.map((i) => itemsOf(parsed)[i]?.item).filter((x): x is Item => !!x);
  const one = items.length === 1 ? items[0]! : null;
  const r = selected === null ? undefined : rows[selected];
  const st = r && r.item.kind === 'statement' && r.status === 'editable' ? r.item : null;
  return menuState({
    dirty: dirty(),
    gone,
    undo: undoDepth(view.state) > 0,
    redo: redoDepth(view.state) > 0,
    count: items.length,
    scope: one?.kind === 'scope',
    current: typeset !== null && typeset.text === doc(),
    unclip: one !== null && clipToRemove(parsed, one) !== null,
    makeStyle: makeKeys(parsed, namedTargets()).length > 0,
    makeRepeat: !!st && !isNodeStatement(st) && sel.length === 1,
    unroll: sel.length === 1 && !!r && r.item.kind === 'opaque' && r.item.what === 'foreach',
    grid: gridShow.checked,
    snapGrid: snapBox.checked,
    snapPoints: snapPointsBox.checked,
    guides: guidesOn,
    hints: hintsOn,
    folded: inspector.classList.contains('folded'),
  });
}

/** Tell main what the menu shows, when it changed (each render). */
let menuSent = '';
function sendMenu(): void {
  const st = menuNow();
  const k = JSON.stringify(st);
  if (k === menuSent) return;
  menuSent = k;
  api.menuState(st);
}
for (const box of [gridShow, snapBox, snapPointsBox]) box.addEventListener('change', sendMenu);

// the grid: steps of the picture's unit, named by their length
const GRID_STEPS = [1, 0.5, 0.25, 0.1];
let gridUnit = 0;
function drawGridChoices(): void {
  const u = unitPt();
  if (u === gridUnit && gridSelect.options.length > 0) return;
  gridUnit = u;
  const mm = u / (72.27 / 25.4);
  gridSelect.replaceChildren(...GRID_STEPS.map((k) => h('option', { value: String(k) }, `${Number((k * mm).toFixed(2))} mm`)));
  gridSelect.value = String(grid);
}
gridSelect.addEventListener('change', () => (grid = Number(gridSelect.value) || 0.25));
drawGridChoices();

document.addEventListener('visibilitychange', () => send({ type: 'picture-view', visible: !document.hidden }));

// ---------------------------------------------------------------- start

window.addEventListener('message', (e: MessageEvent) => {
  if (e.source !== window || e.origin !== window.location.origin) return;
  const m = e.data as CorePortMessage | undefined;
  if (m?.type !== CORE_PORT_MESSAGE || !e.ports[0]) return;
  connect(e.ports[0]);
});

void (async () => {
  picture = await api.state();
  fresh = picture.fresh;
  // the paper's preamble as the window reads it (its styles and colours), cut before \begin{document}
  paperPre = paperPreambleOnly();
  // Insert → Commutative Diagram…: the template's diagram is the working copy (docs/24 §5)
  const start = fresh && picture.template ? DIAGRAM_TEMPLATE_TEXT[picture.template] : null;
  if (isDiagramText(start ?? picture.text)) cd = createDiagramMode(diagramHost());
  const kind = start ? 'diagram' : 'picture';
  const title = fresh ? `New ${kind} — ${picture.file}` : pictureTitle(picture);
  document.title = title;
  titleEl.replaceChildren(fresh ? `New ${kind} ` : `Picture: ${picture.label ?? `line ${picture.line}`} `, h('span', {}, `in ${picture.file}`));
  if (start) freshNote.textContent = 'A new diagram: Apply puts it at the cursor in the paper (in \\[ … \\] in text, with \\usepackage{tikz-cd} if the paper lacks it),';
  base = normalise(picture.text);
  pending = ChangeSet.empty(base.length);
  takePaper(base);
  if (fresh) {
    // the empty environment: the first edit of the working copy, not undone
    freshBar.hidden = false;
    view.dispatch({ changes: { from: 0, insert: start ?? (picture.plot ? plotPicture('line', null) : '\\begin{tikzpicture}\n\\end{tikzpicture}') }, annotations: Transaction.addToHistory.of(false) });
  }
  // Insert → Plot…: the gallery over the canvas (insert-plot.ts)
  if (fresh && picture.plot)
    showInsertPlot(root, {
      insert: (text) => {
        view.dispatch({ changes: { from: 0, to: doc().length, insert: text }, annotations: Transaction.addToHistory.of(false) });
        reparse();
        select(0, 'list');
        render();
      },
      newData: async (name, csv) => {
        const n = checkDataName(name);
        if (!n) return { ok: false, reason: 'A data file’s name is letters, digits, “-”, “_” and “.”.' };
        const written = `data/${n}.csv`;
        const r = await api.readData(written);
        if (!r.ok) return { ok: false, reason: `${written}: ${r.reason}` };
        if (r.text !== null) return { ok: false, reason: `${written} is in the project already: choose another name.` };
        data.addFresh(written, r.path, csv);
        return { ok: true, file: written };
      },
      paperName: () => (picture?.file ?? 'paper').replace(/^.*\//, '').replace(/\.[^.]*$/, ''),
    });
  view.dispatch({ selection: EditorSelection.cursor(0) });
  reparse();
  render();
  updatePending();
  if (start && cd) {
    // the first cell's text selected in the source pane, to be typed over
    cd.select({ kind: 'cell', row: 1, column: 1 });
    view.focus();
  }
  // the port comes once the page listens for it
  await api.ready();
})();

/** What the diagram mode draws into, and the page's few services it uses. */
function diagramHost(): Parameters<typeof createDiagramMode>[0] {
  return {
    doc,
    typeset: () => typeset,
    selectSource(from, to) {
      selecting = true;
      try {
        view.dispatch({ selection: EditorSelection.single(from, to), scrollIntoView: true });
      } finally {
        selecting = false;
      }
    },
    px,
    clientAt,
    render,
    status: (words) => (statusWords.textContent = words),
    overlayRoot,
    tree,
    counts,
    inspector,
    hint,
    palette,
    titleEl,
    hide: [snapping, gridToggle, tabArrange],
    barBefore: zoomOut.parentElement!,
    edit(reps) {
      selecting = true;
      try {
        view.dispatch({ changes: reps.map((r) => ({ from: r.from, to: r.to, insert: r.insert })), userEvent: 'input.diagram', annotations: isolateHistory.of('full') });
      } finally {
        selecting = false;
      }
    },
    takeBack(after) {
      if (doc() !== after) return false;
      selecting = true;
      try {
        undo(view);
      } finally {
        selecting = false;
      }
      render();
      return true;
    },
    canvasAt,
    canvas: canvasBox,
    colours: () => [...docColours()],
    colourPalette: () => docPalette(),
  };
}

/** For the tests (e2e:picture) and the help's pictures: the page's state, read only. */
Object.defineProperty(window, 'texforgePicture', {
  value: {
    text: () => doc(),
    base: () => base,
    selected: () => selected,
    typesetText: () => typeset?.text ?? null,
    rows: () => rows.map((r) => ({ label: r.label, status: r.status, icon: r.icon, detail: r.detail })),
    /** For each row: not on the slide shown (a picture in a beamer frame). */
    offSlide: () => rows.map((r) => onSlide(r.index)?.off ?? false),
    /** The candidate's state, for a test whose wait for TeX failed. */
    pending: () => ({ textId, inflight: inflight?.id ?? null, queued: queued !== null, sentNull, lastResult, typesetIsDoc: typeset?.text === doc(), sentIsDoc: (sent.get(textId) ?? base) === doc(), port: !!port, link: !!link, gone }),
    /** A picture in a beamer frame: the slide shown, the frame's count (null: not known yet), the slide asked for. */
    slides: () => (slideState ? { slide: slideState.slides.slide, count: slideState.slides.count, asked: slideAsked } : null),
    chosen: () => chosen(),
    current: () => typeset !== null && typeset.text === doc(),
    handles: () => shownHandles.map((hd) => ({ kind: hd.kind, draggable: hd.draggable, why: hd.why, canvas: hd.canvas, client: clientAt(hd.canvas) })),
    /** The selected node's side handles (its text width) on the screen. */
    widthHandles: () => (shownWidth ? shownWidth.hs.map((hd) => ({ side: hd.side, draggable: hd.draggable, why: hd.why, client: clientAt(hd.canvas) })) : []),
    /** A node's box as TeX made it, in the picture typeset last: across and up its anchors (pt), and its text's box. */
    nodeBox: (name: string) => {
      const n = typeset ? nodesByName(typeset.match.items).get(name) : undefined;
      const a = n?.anchors;
      return n && a?.east && a.west && a.north && a.south ? { width: a.east[0] - a.west[0], height: a.north[1] - a.south[1], text: n.text } : null;
    },
    /** A node's centre on the canvas as TeX put it, in the picture typeset last. */
    node: (name: string) => (typeset ? (nodesByName(typeset.match.items).get(name)?.anchors['center'] ?? null) : null),
    lastDrop: () => lastDrop,
    undo: () => undo(view),
    sourceSelection: () => ({ from: view.state.selection.main.from, to: view.state.selection.main.to }),
    type: (from: number, to: number, insert: string) => view.dispatch({ changes: { from, to, insert }, userEvent: 'input.type' }),
    cursor: (at: number) => view.dispatch({ selection: { anchor: at } }),
    tool: () => tool,
    free: () => free,
    fresh: () => fresh,
    /** Where a point of the picture (in its units, at its top level) is on the screen. */
    clientOf: (x: number, y: number) => {
      const f = topFrame(parsed, matches);
      return clientAt(toCanvas(f, [x * f[6] + y * f[8], x * f[7] + y * f[9]]));
    },
    /** A node's centre on the screen. */
    nodeClient: (name: string) => {
      const c = typeset ? nodesByName(typeset.match.items).get(name)?.anchors['center'] : undefined;
      return c ? clientAt(c) : null;
    },
    libraries: () => librariesNeeded(doc()),
    /** Each item's outline on the canvas as TeX drew it (path data), when the canvas shows the source pane's text. */
    outlines: () =>
      typeset && typeset.text === doc()
        ? itemsOf(parsed).map(({ item }) => {
            const m = matches.get(item);
            const o = m ? outlineOf(m) : null;
            return o ? [...o.paths, ...o.boxes.map((b) => b.map((n) => n.toFixed(1)).join(','))].join(' ') : '';
          })
        : null,
    gridLines: () => overlayGrid.childElementCount,
    /** The selected item's rotation and scale handles on the screen. */
    transformHandles: () => (shownTransform ? shownTransform.hs.map((hd) => ({ role: hd.role, client: clientAt(hd.canvas) })) : []),
    /** The selected matrix's cells on the screen (their centres), and the chosen one. */
    cells: () => (shownMatrix ? shownMatrix.cells.map((c) => ({ row: c.row, column: c.column, text: c.text, client: clientAt([(c.box[0] + c.box[2]) / 2, (c.box[1] + c.box[3]) / 2]) })) : []),
    /** The selected matrix as the canvas has it: its rows and columns, and why its cells are not placed (null: TeX's run agrees with the text). */
    matrix: () => (shownMatrix ? { rows: shownMatrix.matrix.rows.length, columns: shownMatrix.matrix.columns, why: shownMatrix.why } : null),
    /** The selected \foreach's copies outlined. */
    copies: () => (shownRepeat ? shownRepeat.copies.map((c) => c.words) : []),
    /** Why the selected item has no rotation and scale handles ('' when it has them; null with nothing to say). */
    transformWhy: () => {
      const t = selected === null ? null : transformFor(selected);
      return t === null ? null : 'why' in t ? t.why : '';
    },
    /** Its centre (what it turns about) on the screen. */
    transformCentre: () => (shownTransform ? clientAt(shownTransform.t.centre) : null),
    /** The selected path's labels (the Inspector's Labels section) and where TeX put each, on the canvas and the screen. */
    labels: () => {
      const r = selected === null ? undefined : rows[selected];
      if (!r || r.item.kind !== 'statement') return [];
      const m = typeset && typeset.text === doc() ? (matches.get(r.item) ?? null) : null;
      return labelsProbe(labelsHost, r.item, m).map((l) => ({ ...l, client: l.centre ? clientAt(l.centre) : null }));
    },
    /** The selected to-path's curve handles on the screen. */
    curveHandles: () => shownCurve.map((hd) => ({ role: hd.role, editable: hd.editable, client: clientAt(hd.canvas), anchor: clientAt(hd.anchor) })),
    /** A diagram's mode (docs/24 §4): its list, canvas and Inspector as the window has them; null for a picture. */
    diagram: () => cd?.probe() ?? null,
    /** Plot mode (docs/26 §5): the axis selected, its edges and points on the screen; null when no axis is selected. */
    plot: () => plots.probe(clientAt),
    /** The preamble's styles and colours held until Apply, and the paper's preamble with them made. */
    work: () => JSON.parse(JSON.stringify(eff().pending)) as PreambleWork,
    preamble: () => eff().preamble,
    /** The colour pickers' list (the document's own first), with each colour's source. */
    palette: () => docPalette().colours.map((c) => ({ name: c.name, source: c.source, cannotDraw: !!c.cannotDraw })),
    /** What the window's own menu shows. */
    menu: () => menuNow(),
    making: () => isMaking(),
    dirty: () => dirty(),
  },
});
