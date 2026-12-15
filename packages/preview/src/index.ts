// Page-bundle assembly, rasterising, the viewer. docs/08-preview.md.
//
// M7a (renderer feasibility): the splitter (a stand-in for the engine's hooks), the assembler,
// and a Rasteriser over MuPDF with the three feeding strategies. See handover/preview.md.
export { indexPdf, scanObject, type ObjectInfo, type PdfIndex, type Ref } from './assemble/scan.ts';
export { splitPdf, type PdfObjectsOutput, type SplitResult } from './assemble/split.ts';
export { assemblePage, incrementalUpdate, xrefTable, MissingObjectError, type Assembled } from './assemble/assemble.ts';
export { parseObject, type PdfValue, type ParsedObject } from './assemble/value.ts';
export type { Rasteriser, Tile, RasterBitmap, TextLine, LinkInfo, Strategy, Rect } from './raster/types.ts';
export { ResourceStore } from './raster/store.ts';
export { MupdfRasteriser, type MupdfRasteriserOptions } from './raster/rasteriser.ts';
export { FreshFeeder, IncrementalFeeder, LiveFeeder, cachedKind, type Feeder, type FeedTimings } from './raster/feed.ts';
export { drawTile, pageTile } from './raster/draw.ts';
