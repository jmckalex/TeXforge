// The WebAssembly TeX engines, their typed bindings and file-system back end (docs/04-engine-abi.md).
export * from './abi.ts';
export { Engine, EngineAbortError, EngineExitError, buildKind, defaultEngineDir, localNoonAsUtc } from './engine.ts';
export { INJECT_MAX_BYTES } from './engine.ts';
export type { EngineOptions, InjectResult, NameUse, UsesTaken } from './engine.ts';
export { DirFs } from './dir-fs.ts';
export { printedStringValue } from './pdf-string.ts';
export { KNOWN_KERNELS, SIZE_READERS, absolutePath, kernelOf, parseSizeRequest, sizeVerdict } from './size-readers.ts';
export type { SizeFrame, SizeKernel, SizeRequest, SizeVerdict } from './size-readers.ts';
export type { DirFsMark, DirFsOptions, LineRead, StatRecord } from './dir-fs.ts';
