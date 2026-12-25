// @texforge/tables: LaTeX tables read for the table editor (docs/25-table-editor.md): tables in a
// buffer, the lossless parser and its printer, the column spec, the logical grid, the manner, the
// report, the edit functions, and SyncTeX's alignment boxes for the check against TeX. No DOM, no Node.

export type { Arg, Span } from './scan.ts';
export type { ColumnType, SpecColumn, SpecEntry } from './spec.ts';
export { assumedLetters, breaksLines, columnTypesIn, expandColumns, parseSpec, specCountable, specLeaves } from './spec.ts';
export type { Cell, Lead, Multicolumn, Multirow, ParseOptions, Row, RowEnd, RowEndKind, Table, Trivia } from './parse.ts';
export { dataRows, isEmptyRow, leadsRow, leaves, LONG_RULE_ENVS, openersAfter, parseBody, parseTable, print, TABLE_ENVS } from './parse.ts';
export type { Container, FoundTable } from './find.ts';
export { FLOATS, tableAt, tablesIn } from './find.ts';
export type { Grid, GridCell, GridOptions, GridRow, Rule, Section, Slot } from './grid.ts';
export { BOOKTABS_RULES, cellAt, cellOver, fullyEditable, gridOf, isRow, LINE_RULES, rowMakersIn } from './grid.ts';
export type { Manner } from './manner.ts';
export { mannerOf } from './manner.ts';
export type { ReportTotals, TableReport } from './report.ts';
export { formatReport, foundBlock, mannerLine, reportTable, reportTables, tableBlock, totals } from './report.ts';
export type { EditResult, InsertColumnOptions, InsertRowOptions, Replacement } from './edit.ts';
export { applyReplacements, cellText, deleteColumn, deleteRow, gridOfText, guardFirst, guardText, takenBefore, insertColumn, insertRow, normalizeReplacements, rowText, setCellText, structureRefusal } from './edit.ts';
export type { Alignment, ShapeRow, SyncBox, SyncFile, SyncPage } from './sync.ts';
export { alignmentsAt, compareShape, matchShape, parseSynctex, predictShape, slotsOf, tagOf } from './sync.ts';
export type { Change, EnvSpan, LineUpOptions, LineUpResult } from './align.ts';
export { alignedEnvAt, blankChanges, environmentSpans, lineUp, TIDY_ENVIRONMENTS } from './align.ts';
export type { CellPlace, CellWrite, SetCellsOptions } from './cells.ts';
export { breaksLinesIn, cellAtOffset, diffReplacement, nextCell, setCells } from './cells.ts';
export { moveColumn, moveRow, multirowRanges, permuteRows, rowBody } from './move.ts';
export type { ColumnAlignment } from './align-column.ts';
export { alignmentOf, setAlignment } from './align-column.ts';
export { boundaryTexts, mergeDown, mergeRight, splitCell } from './merge.ts';
export type { SortGroup, SortKind, SortOptions } from './sort.ts';
export { headerRows, numberOf, plainText, ruledEverywhere, sortGroups, sortRows } from './sort.ts';
export type { FinishOptions } from './finish.ts';
export { finish } from './finish.ts';
export { transpose } from './transpose.ts';
export { publicationStyle } from './publication.ts';
export type { NewTable, NewTableOptions, NewTableStyle } from './write.ts';
export { escapeCell, isNumber, newTable, pasteGrid, TABLE_STYLES } from './write.ts';
// Import and export (docs/25 stage 9): readers of untrusted data, bounded, errors as values; writers.
export type { Align, ColumnKind, DataGrid, DataSpan, Deadline, IoResult, ReadLimits } from './io/data.ts';
export { coveredSlots, DEFAULT_LIMITS, limitsWith, rectangular, spanAt } from './io/data.ts';
export type { DateValue } from './io/values.ts';
export { columnKind, columnKinds, guessHeader, isPlainNumber, readDate, readNumber } from './io/values.ts';
export type { Encoding } from './io/text.ts';
export { decodeText } from './io/text.ts';
export type { DelimitedOptions, DelimitedTable, Separator, WriteDelimitedOptions } from './io/csv.ts';
export { readDelimited, SEPARATORS, sniffSeparator, splitRecords, writeDelimited } from './io/csv.ts';
export type { MarkdownTableOptions, WriteMarkdownOptions } from './io/markdown.ts';
export { delimiterRow, escapeMarkdown, inlineText, readMarkdownTable, splitPipeRow, writeMarkdown } from './io/markdown.ts';
export type { HtmlCell, HtmlLimits, HtmlRead, HtmlSlot, HtmlSlots, HtmlTableOptions, HtmlTableRows } from './io/html.ts';
export { clipboardHtmlTable, decodeEntities, DEFAULT_HTML_LIMITS, layoutHtmlRows, readHtml, readHtmlTable, slotsToData } from './io/html.ts';
export type { LatexPackage, LatexTable, LatexTableOptions, TableStyle } from './io/latex.ts';
export { escapeLatex, escapeLatexKeepingMath, latexTable, tableFormat } from './io/latex.ts';
export type { DetexOptions } from './io/detex.ts';
export { detex } from './io/detex.ts';
export type { ExportOptions } from './io/export.ts';
export { gridToData, tableToDelimited, tableToMarkdown } from './io/export.ts';
export type { ConvertOptions, Conversion, DataFileCommand, DataReadOptions, DataSeparator, DataTable } from './io/data-files.ts';
export { convertDataCommand, dataCommandsIn, keyValues, readDataFile, resolveDataPath, stripBraces } from './io/data-files.ts';
export type { InflateOptions } from './io/inflate.ts';
export { inflateRaw } from './io/inflate.ts';
export type { OpenZipOptions, ZipArchive, ZipEntry, ZipLimits } from './io/zip.ts';
export { crc32, DEFAULT_ZIP_LIMITS, openZip } from './io/zip.ts';
export type { XmlHandler, XmlLimits, XmlOptions } from './io/xml.ts';
export { decodeXmlText, DEFAULT_XML_LIMITS, scanXml, XmlAbort, xmlBytesToText } from './io/xml.ts';
export type { DateParts } from './io/numfmt.ts';
export { formatCode, formatGeneral, formatNumber, formatText, isDateFormat, isoDate, isoOf, isoToSerial, MAX_FORMAT_LENGTH, serialToDate } from './io/numfmt.ts';
export type { XlsxLimits, XlsxOptions, XlsxSheetInfo, XlsxTable, XlsxValue } from './io/xlsx.ts';
export { cellRef, DEFAULT_XLSX_LIMITS, readXlsx, resolvePart, xlsxSheets } from './io/xlsx.ts';
// stage 6, numbers (docs/25 §4): exact decimals, numbers in cells, columns of numbers, siunitx and
// dcolumn, conversions, rounding, signs, uncertainties, units, computed rows and columns.
export type { Dec, Half } from './decimal.ts';
export { addDec, agreesWithin, compareDec, divInt, formatDec, makeDec, maxDec, meanDec, medianDec, minDec, parseDec, roundFigures, roundPlaces, subDec, sumDec } from './decimal.ts';
export type { Exponent, NumberReading, NumericKey, Part, Reading, ReadOptions, Sign, SignStyle, Suffix, Uncertainty, Wrapper } from './numbers.ts';
export { compareKeys, compareNumeric, decimalOf, numericKey, readCell, valueOf } from './numbers.ts';
export type { AnalyzeOptions, ColumnCell, ColumnNumbers, NumberManner, TableFormat } from './columns.ts';
export { analyzeColumn, analyzeColumns, bodyNumbers, formatOf, formatText as tableFormatText, headerRowsOf, parseFormat } from './columns.ts';
export type { ColumnKind as NumberColumnKind, DPlaces, KeyVal, Target } from './forms.ts';
export { columnKindOf, keyvals, parsePlaces, rewriteNumber } from './forms.ts';
export type { KeyValsAt, RoundSpec, SiunitxUse } from './siunitx.ts';
export { fitTableFormat, roundNumber, setKeys, setSOptions, setSRounding, siunitxIn } from './siunitx.ts';
export type { DcolumnUse, DIssue } from './dcolumn.ts';
export { dcolumnIn, dIssues, dPlacesFor, suggestAlignment } from './dcolumn.ts';
export type { ConvertOptions as ColumnConvertOptions, NumbersEdit } from './convert.ts';
export { convertColumn, preambleNeeds, toDColumn, toSColumn, toTextColumn } from './convert.ts';
export type { NumberEditOptions, NumbersResult, RoundOptions, UnitMove } from './numedit.ts';
export { refitSpec, roundColumn, setSignStyle, setUncertaintyStyle, unitToCells, unitToHeader } from './numedit.ts';
export type { ComputedCell, ComputedColumn, ComputedColumnOptions, ComputedEdit, ComputedRow, ComputedRowOptions, Statistic } from './computed.ts';
export { addComputedColumn, addComputedRow, compute, LABELS, recognizeComputed, statisticsOfLabel, updateComputed } from './computed.ts';
export { numbersReport } from './numreport.ts';
// the table window's selection (docs/25 stage 4): a rectangle of the grid
export { clampRange, columnsRange, inRange, normalizeRange, rangeBetween, rangeSize, rowsRange, wholeTable } from './cellrange.ts';
// stage 4, ranges (docs/25 §3.11–3.12, §4 row 1)
export { cellRect, cellStartingAt, cellWriteProblem, expandRange, isSpan, minimal, minimalReplacements, rangeCells, rangeEditable, rangeRefusal, rangeTexts, slotText, spansAcross, Steps, trimReplacement, writesProblem } from './range.ts';
export type { Block, BlockResult, ClipboardBlock, ClipboardInput, CopiedBlock, WriteBlockOptions } from './block.ts';
export { copyBlock, emphasisOf, pasteBlock, rangeBlock, readClipboard, readTexforgeHtml, TEXFORGE_CELLS, writeBlock } from './block.ts';
export type { SeriesContext, SeriesOptions, SeriesResult } from './fill.ts';
export { continueSeries, fillDown, fillRight, fillSeries } from './fill.ts';
export type { SortKey, SortKeysOptions } from './multisort.ts';
export { sortByKeys } from './multisort.ts';
export type { FindMatch, FindOptions } from './search.ts';
export { expandReplacement, findInTable, queryError, replaceInTable } from './search.ts';
// a range cleared (the range forms of insert, delete and move are stage 5's multi.ts)
export { clearRange } from './clear.ts';
// borders (docs/25, the table window's Borders control)
export type { BorderLine, BorderMap, Edge, LineSource, LineStyle } from './borders-read.ts';
export type { BorderOptions, BorderPreset, BorderResult, BorderStyle, EdgeLine, PresetGroup } from './borders.ts';
export { BORDER_PRESETS, borderRange, bordersAfter, bordersOf, edgeLine, presetEdges, sameLine, setBorders, setEdgeLines, setEdges } from './borders.ts';
// stage 5, structure and typography (docs/25 §4): merging over rows and both ways, splitting back,
// a cell's alignment, several rows and columns at once, longtable heads and feet, turned and
// diagonal headers, header styles, stripes and colours.
export type { Place } from './around.ts';
export { blankComments, containersOut, endsLine, indentAt, inPlace, lineAfter, lineBefore, loadedPackages, missingPackages, packageLine, placeAt, placeOf, placeOfIndex, removeSpan, shiftReplacements, startsLine } from './around.ts';
export type { CellAlignment, CellExtent, CellRange, MergeOptions, SplitOptions } from './structure.ts';
export { argumentRefusal, cellAlignmentOf, decorations, extentOf, letterOf, mergeRange, rangeOf, setCellAlignment, splitMerged } from './structure.ts';
export type { ChainOptions, InsertColumnsOptions, InsertRowsOptions, Step } from './multi.ts';
export { chainEdits, deleteColumns, deleteRows, insertColumns, insertRows, moveColumns, moveRows, setAlignments, setCellAlignments } from './multi.ts';
export type { ContinuedFootOptions, LongtableParts, Marker, MarkerKind, RepeatedHeadOptions } from './longtable.ts';
export { LONG_TABLES, longtableParts, removeFoot, removeRepeatedHead, setContinuedCaption, setContinuedFoot, setRepeatedHead } from './longtable.ts';
export type { CellRef, Diagonal, DiagonalOptions, HeaderStyle, RotateOptions, RotateVia, Rotation, StyleOptions } from './headers.ts';
export { diagonalOf, headerCells, removeDiagonal, rotateCells, rotationOf, setDiagonal, styleCells, styleOf, unrotateCells, unstyleCells } from './headers.ts';
export type { Colour, StripeOptions, Stripes } from './colours.ts';
export { cellColourOf, colourArgs, colourFromArgs, columnColourOf, firstBodyRow, removeStripes, rowColourOf, setCellColour, setColumnColour, setRowColour, setStripes, stripesOf, tableColours } from './colours.ts';
// stage 8, content (docs/25 §4): threeparttable notes, caption and label, math cells.
export type { AddNoteOptions, NoteMarker, Notes, RemoveNoteOptions, TableNote } from './notes.ts';
export { addNote, NOTE_TABLES, notesOf, removeNote, renumberNotes, setNoteText } from './notes.ts';
export type { CaptionCommand, CaptionInfo, LabelCommand, RemoveCaptionOptions, SetCaptionOptions } from './caption.ts';
export { captionAt, captionOf, labelAt, labelKeyProblem, labelRename, moveCaption, removeCaption, setCaption, setLabel, spanText } from './caption.ts';
export type { CellMath, MathKind, MathSpan } from './mathcells.ts';
export { asText, cellIsMath, cellMath, cellTextProblem, columnMath, fromText, MATH_TABLES, mathSpans, setMathText } from './mathcells.ts';
export type { ColumnParts } from './columnparts.ts';
export { columnParts, partsMath } from './columnparts.ts';
// stage 7, widths and layout (docs/25 stage 7): tabularray's tables read and edited, column widths
// set and measured, fitting to the line, landscape, splitting, converting between environments,
// \arraystretch and \tabcolsep. Results carry the packages they need as data (`needs`).
export type { SelectorItem, TblrIndex, TblrKey, TblrSpec } from './tblr-spec.ts';
export { readSelector, readTblrInner, renumberSelector, resolveSelector, spanOptions, TBLR_ENVS, TBLR_INNER_KEYS } from './tblr-spec.ts';
export type { TblrGrid, TblrSpan } from './tblr-grid.ts';
export { applyTblrSpans } from './tblr-grid.ts';
export { flatGrid, isTblr, setTblrKeys, tblrDeleteColumn, tblrDeleteRow, tblrInsertColumn, tblrInsertRow, tblrKeyValue, tblrMergeDown, tblrMergeRight, tblrSetAlignment, tblrSplitCell } from './tblr-edit.ts';
export type { LayoutResult, Need } from './layout-util.ts';
export { arrayNotes, BUILTIN_LACKS, inverseOf, library, loads, need, usesLibrary } from './layout-util.ts';
export type { PaperMetrics, Unit } from './units.ts';
export { DEFAULT_METRICS, formatLength, metricsOf, parseLength, recommendUnit, unitOf, writtenWidth } from './units.ts';
export type { ColumnInfo, ColumnMeasure, HAlign, MeasureOptions, WidthOptions } from './widths.ts';
export { chooseXColumns, columnInfo, dragColumnWidth, measureColumns, measuredWidth, normaliseShares, paragraphWidths, setColumnWidth, setXShares, xShares } from './widths.ts';
export type { ConvertOptions as EnvConvertOptions, TableEnv } from './convert-env.ts';
export { conversions, convertEnvironment, mathAt, specBoundaryTexts, TABLE_ENV_TARGETS } from './convert-env.ts';
export type { FitChoice, FitMethod, FitOptions } from './fit.ts';
export { fitChoices, fittedBy, fitToLine, unfit } from './fit.ts';
export type { LandscapeMethod } from './landscape.ts';
export { landscapeChoice, landscapeOf, makeLandscape, unLandscape } from './landscape.ts';
export type { SplitOptions as TableSplitOptions } from './split.ts';
export { joinTables, splitTable } from './split.ts';
export type { Spacing, SpacingSetting } from './spacing.ts';
export { setSpacing, spacingOf } from './spacing.ts';
