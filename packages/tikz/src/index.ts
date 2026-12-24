// @texforge/tikz: TikZ pictures read for the picture editor (docs/22-tikz-editor.md): the lossless
// parser and its printer, pictures in a buffer, the job's first line and marks, the capture's
// reader, matching and the check, the edit functions, and the report. No DOM, no Node.

export type { Coord, CoordForm, Item, Node, NodeName, NodeSpec, NodeText, Num, Op, Opaque, OpaqueWhat, Option, Options, Picture, PlotOp, Scope, Span, Statement } from './parse.ts';
export { children, flatItems, lineAt, nodeSpecs, OPAQUE_PATH_COMMANDS, OVERLAY_COMMANDS, parseCoord, parseItems, parseOptions, parsePicture, PATH_COMMANDS, print } from './parse.ts';
export type { FoundPicture } from './find.ts';
export { pictureAt, picturesIn } from './find.ts';
export type { MarkedPicture, MarkTarget } from './job.ts';
export { CAPTURE_MACROS, captureFile, markPicture, markText, prelude, THIS } from './job.ts';
export type { CapArrow, CapCell, CapGrid, CapNode, CapStatement, Capture, CapToken, Frame, Pt, Segment } from './capture.ts';
export { CAPTURE_LIMITS, captureClosed, readCapture, readSlides, softPath, toCanvas } from './capture.ts';
export { decimalsFor, dist, formatNumber, fromCanvas, localOf, near, numbersFor, ptPerUnit, UNIT } from './geometry.ts';
export type { ItemMatch, NodeMatch, PictureMatch, Vertex, Why, WhyCode } from './match.ts';
export { expectedTokens, matchPicture } from './match.ts';
export type { Placement, Replacement } from './edit.ts';
export { applyReplacements, insertStatement, moveVertex, placementOf, replaceOption, setNodeText, setOption, setPlacementDistance, translateItem } from './edit.ts';
export type { PictureReport, ReportCounts } from './report.ts';
export { countReport, foundBlock, formatReport, reasonLabel, reportPicture } from './report.ts';
export type { StyleField, StyleValue } from './style.ts';
export { ARROWS, COLOURS, DASHES, fieldOf, fieldsFor, isColour, setStyle, styleOf, WIDTHS } from './style.ts';
export { ALL_ARROWS, CORNERS, META_ARROWS, PATTERNS, SHAPES, setShading, shadingEntries, shadingOf } from './style.ts';
export { ALIGNS, isTextWidth } from './style.ts';
// a node's text over several lines (docs/22 §8, "Node text width and align, as built")
export type { KeySource, NodeTextKeys } from './nodetext.ts';
export { breaksLines, clearTextWidth, lengthPt, lineBreaks, nodeTextKeys, ownNode, setNodeTextBreaking } from './nodetext.ts';
export type { Shading } from './style.ts';
export { loadsPgfplots, PGFPLOTS_COMPAT, PGFPLOTS_LIBRARIES, pgfplotsJobLine, pgfplotsLines, pgfplotsLinesChange, pgfplotsNeeded, pgfplotsPreambleLine } from './pgfplots-preamble.ts';
export { GEOMETRIC_SHAPES, librariesNeeded, MISC_SHAPES, preambleChanges, preambleLibraries, preambleLinesChange, TIKZ_LIBRARIES, usetikzlibraryChange } from './libraries.ts';
export type { DrawStyle, EdgeRoute, Manner, PenPoint } from './write.ts';
export { coordText, EDGE_ROUTES, edgeStatement, ellipseStatement, frameOfOptions, insertNew, lengthText, lineStatement, mannerOf, nameNode, namesIn, nodeStatement, penStatement, proposeName, rectangleStatement, styleOptions, transforms } from './write.ts';
export type { Order } from './arrange.ts';
export { containerOf, deleteItems, duplicateItems, groupItems, reorder, ungroup } from './arrange.ts';
// stage 6 (docs/22 §8): transformations, in/out and bend, scopes, clipping, layers, decorations, polygons, smart guides
export type { Affine, HandleOptions, PointText, TransformKey, TransformKind, Transforms } from './transform.ts';
export {
  about, affineOf, applyAffine, compose, DEFAULT_VECTORS, frameBefore, frameInside, frameOf, IDENTITY, invert, isNodeStatement, itemMatchOf, normalAngle, pointIn, pointValue, rotateAbout, rotateNode,
  rotation, rotationOnCanvas, scaleAbout, scaleNode, scaleNodeAbout, scaling, scalingOnCanvas, shiftBy, shiftEntry, transformKey, transformsOf, translation,
} from './transform.ts';
export type { ToAngles, ToGeometry, ToOp } from './angles.ts';
export { absoluteAngles, bendHandle, bendThrough, controlPoints, DEFAULT_BEND, localAngle, setBend, setLooseness, setToAngle, snapAngle, toAnglesOf, toGeometry } from './angles.ts';
export type { WrapOptions } from './scope.ts';
export { moveAsBlock, unwrapScope, wrapItems } from './scope.ts';
export type { Clip, ClipShape } from './clip.ts';
export { clipItems, clipPath, clipsOf, removeClip, setClip } from './clip.ts';
export type { LayerEdit, Layers, PreambleNeed } from './layers.ts';
export { bringToFront, declareLayer, LAYER_NAME, layerOf, layersLine, layersOf, moveToLayer, preambleLine, sendToBack } from './layers.ts';
export type { Decoration, DecorationSpec } from './decorate.ts';
export { clearDecoration, DECORATION_KEYS, DECORATION_LIBRARIES, DECORATIONS, decorationName, decorationOf, libraryFor, setDecoration } from './decorate.ts';
export type { PolygonSpec, StarSpec } from './polygon.ts';
export { polygonPath, shapeStatement, starPath } from './polygon.ts';
export type { Box, Guide, GuideDrag, GuideItem, GuideKind, GuideOptions, Guides } from './guides.ts';
export { smartGuides } from './guides.ts';
// stage 8a: repeats, matrices, plots and inline pictures
export { evaluate } from './arith.ts';
export type { Iteration, ListEntry, Repeat, RepeatCopy } from './repeat.ts';
export { copiesOf, iterations, listValues, makeRepeat, numericValues, printScaled, rangeOf, readRepeat, repeatCopies, setRepeatCount, setRepeatList, setRepeatRange, setRepeatStep, simplify, substitute, unrollRepeat } from './repeat.ts';
export type { CellMatch, CellReference, Matrix, MatrixCell, MatrixGrid, MatrixMatch, MatrixRow } from './matrix.ts';
export { cellAt, cellName, cellReferences, cellsOf, deleteColumn, deleteRow, insertColumn, insertRow, matrixCellNodes, matrixCells, matrixOption, readMatrix, referencesTo, setCellName, setCellText, setMatrixSep, setRowGap, shiftNode, splitCells } from './matrix.ts';
export type { PlotInfo, PlotSetting, SettingFrom } from './plot.ts';
export { deletePlotPoint, insertPlotPoint, movePlotPoint, plotsOf, readPlot, setPlotDomain, setPlotExpression, setPlotPoint, setPlotSamples, setPlotSmooth } from './plot.ts';
export type { InlinePicture } from './inline.ts';
export { insertInlineStatement, isInline, readInline, removeInlineItem, toEnvironment, toGroupForm } from './inline.ts';
// stage 8b: beamer overlay specifications
export type { ItemSlides, Overlay, OverlayManner, SlideRange, SpecRead } from './overlay.ts';
export { itemSlides, OVERLAY_MAX_LISTED, OVERLAY_MAX_SLIDES, overlayOf, overlaysOf, overlaySignature, readSpec, setOverlay, slidesIn } from './overlay.ts';
// named styles (docs/22 §5, "Named styles and colours, the model")
export type { MadeStyle, NamedStyle, PreambleStyleIntent, StyleDef, StyleEdit, StyleHandler, StyleSetting } from './named.ts';
export {
  appliedStyles, applyStyle, applyStyleToItems, blankComments, checkStyleIntent, coveredKeys, dropCoveredKeys, makeStyle, namedStyles, pictureStyleDefs, preambleStyleChange, preambleStyleDefs, proposeStyleName, removeStyle,
  removeStyleFromItems, setStyleField, setStyleKey, setStyleShading, STYLE_NAME, styleEntry, styleKeysOf, styleNameProblem, stylesAt, stylesLine,
} from './named.ts';
export type { ColourModel, ColourSource, ColourValue, DocColour, Palette } from './colours.ts';
export { colourHex, colourRgb, colourValue, convertColour, defineColourChange, documentColours } from './colours.ts';
// the named styles' and new colours' preamble changes on Apply, and the session's colours line (docs/22 §8, "Named styles UI and the window's menu")
export type { NewColour, PreambleEdits } from './preamble-edits.ts';
export { checkNewColour, checkPreambleExtra, coloursLine, NEW_COLOURS_MAX, preambleEdits, STYLE_INTENTS_MAX } from './preamble-edits.ts';
// pgfplots (docs/26-pgfplots.md): axes read from the text, matched to the run's AX records, and their edits
export type { AxisPart, AxisText, ColSep, CoordPoint, DataNum, InlineTable, LegendEntry, LegendRead, PlotSource, PlotText, TableCell, TableRow } from './pgfplots.ts';
export { AFFINE_AXES, AXIS_ENVIRONMENTS, axisOptionText, colSepText, dataValue, forgotten, legendEntries, legendOf, legendPlots, optionList, optionText, readAxis, readCoordinates, readInlineTable } from './pgfplots.ts';
export type { Affine6, AxisCapture, AxisCaptures, AxisCounts, AxisMatch, AxisScale, CapPass, DataPoint, DragAxes, PlotMatch } from './axis.ts';
export { axisEdges, canvasToData, countAxes, dataPoints, dataToCanvas, fileTable, hasMap, matchAxes, ptPerUnit as axisPtPerUnit, readAxisCaptures, valueAt } from './axis.ts';
export type { GridValue, LabelKey, NewPlot, PlotField } from './axisedit.ts';
export {
  addPlot, axisOption, dataText, deletePoint, dragLimit, envMode, insertPoint, LEGEND_POSITIONS, limitWritten, MARKS, movePlot, movePoint, plotStatement, plotStyleOf, removeLegendEntry, removePlot, setAxisOption, setDomain,
  setExpression, setGrid, setLabel, setLegendEntry, setLegendPos, setLimit, setMode, setPlotOption, setPlotStyle, setPoint, setSamples, setStacked, setTableCell, setTickDistance, setTicks,
} from './axisedit.ts';
// tikz-cd (docs/24, stage C1): diagrams read, checked against the run's A, G and C records, reported
export type { CdArrow, CdCell, CdEnd, CdEndForm, CdLabel, CdRow, Diagram, DiagramPlace } from './cd.ts';
export { ARROW_COMMANDS, cdOptions, diagramCell, diagramCells, diagramPlace, directionStep, endText, placeText, readDiagram, SHORT_ARROWS } from './cd.ts';
export type { ArrowMatch, CdWhy, CdWhyCode, DiagramCellMatch, DiagramMatch } from './cdmatch.ts';
export { matchDiagram } from './cdmatch.ts';
export type { DiagramReport } from './cdreport.ts';
export { diagramTotals, formatDiagram, reportDiagram } from './cdreport.ts';
// tikz-cd edits (docs/24 §3): the grid (stage C3's model), and their check against the run (§3.9)
export type { Bound, Place, Removal } from './cdedit.ts';
export {
  arrowText, boundPairs, cellTextProblem, clearDiagramCell, combine, deleteDiagramColumn, deleteDiagramRow, diagramSeparation, directionLetters, dropEntries, extendDiagramTo, fixedPlaces, gapBefore,
  insertDiagramColumn, insertDiagramRow, labelNames, moveDiagramCell, samePlace, SEPARATIONS, separationText, setDiagramCellOption, setDiagramCellText, setDiagramGap, setDiagramSeparation,
} from './cdedit.ts';
// tikz-cd arrows (docs/24 §3.5, §3.6's shift and bend: stage C4's model)
export type { LoopSide } from './cdarrow.ts';
export {
  arrowBend, arrowShift, BEND_STEP, drawArrow, ownArrow, removeArrow, replaceEntries, restartArrow, retargetArrow, reverseArrow, setArrowBend, setArrowKey, setArrowShift, toggleLabelSide,
} from './cdarrow.ts';
// tikz-cd labels and styles (docs/24 §3.6, §3.8: stage C5's model)
export type { ArrowParts } from './cdlabel.ts';
export {
  addLabel, arrowColour, arrowParts, arrowsCrossed, diagramOption, drawTwoCell, HEADS, LABEL_POSITIONS, labelPosition, labelSwapped, labelUsers, LINES, PART_LIBRARIES, quotedText, removeLabel,
  setArrowColour, setArrowPart, setCellColour, setCrossingOver, setDiagramOption, setLabelColour, setLabelDescription, setLabelOption, setLabelPosition, setLabelSide, setLabelText, TAILS,
} from './cdlabel.ts';
export type { EditCheck } from './cdoracle.ts';
export { cellBox, checkEdit, diagramGraph } from './cdoracle.ts';
export { diagramLibraries, isDiagramPicture, loadsBabel, loadsTikzcd, packagesNeeded, PICTURE_PACKAGES, usepackageChangeFor } from './cdpackage.ts';
// labels on paths (docs/22 §8, "Labels on paths, as built"): the nodes on a path's segments, read and edited
export type { LabelSide, PathLabel, LabelSegment } from './pathnodes.ts';
export {
  addPathLabel, NEW_LABEL_TEXT, PATH_LABEL_PLACES, PATH_LABEL_SIDES, pathLabels, pathLabelTextProblem, labelSegments, removePathLabel, setPathLabelColour, setPathLabelPlace, setPathLabelSide, setPathLabelSloped, setPathLabelText,
} from './pathnodes.ts';
// a path's segments and the Inspector's Segments section (docs/22 §8, "Segments, as built")
export type { PathSegment, SegmentContext, SegmentEdit, SegmentKind, SegmentNode, SegmentShape } from './segments.ts';
export { addSegment, curveSegment, EDGE_WHY, joins, NO_SHAPE_WHY, pathSegments, removePoint, segmentContext, segmentShapes, splitCubic, splitSegment, straightenSegment, toCurved } from './segments.ts';
