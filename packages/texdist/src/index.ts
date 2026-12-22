// @texforge/texdist: TeX trees, external tools, shell escape, packages on demand (docs/10).
// See handover/dist.md for what each part does and how the app wires it.

// Platform and data directories
export { appDirs, dataLayout, fakeHost, MemoryHostFs, nodeFs, nodeHost } from './platform.ts';
export type { AppDirs, HostEnv, HostFs, HostStat, PlatformName } from './platform.ts';

// texmf.cnf
export { braceExpand, Cnf, DEFAULT_TEXMFCNF, parseCnf, pathElement, shellEscapeCommands, splitPath } from './cnf.ts';
export type { PathElement } from './cnf.ts';

// Discovery and trees
export { binDirOfRoot, CNF_ENVIRONMENT, describeInstallation, findOnPath, findProgramIn, findTexLive, isMiKTeXProgram, loadInstallationCnf, selfAuto, usualPlaces } from './discover.ts';
export type { Discovery, FindOptions, FoundTree, TexLiveInstall, TreeRole } from './discover.ts';
export { bundledBaseCnf, CACHE_ROOT, CNF_DIR, ENGINE_PROGRAMS, generateTexmfCnf, openTrees, treeContentFingerprint, TreeSet } from './trees.ts';
export type { CnfBase, CnfSettings, OpenTreesOptions, TreeEntry } from './trees.ts';
export { ConfinedDisk } from './confined-disk.ts';
export { findMiKTeX, fndbOf, isMiKTeXInstallRoot, MIKTEX_CNF, MiKTeXPackages, miktexPackages, MiKTeXRootDisk, miktexRootStamp, parseIni, walkMiKTeXRoot } from './miktex.ts';
export type { FindMiKTeXOptions, MiKTeXInstall, MiKTeXRegistry, MiKTeXRoot, MiKTeXRootKind } from './miktex.ts';
export { FONT_CACHE_ENV, FONT_REQUEST_DIR, findFontCaches, fontCacheEnv, NO_FONT_CACHES, showPathDirs, withOwnFontCache } from './font-caches.ts';
export type { FontCaches } from './font-caches.ts';
export { FONT_FILE, fontFiles, systemFontDirs } from './system-fonts.ts';
export type { FontFiles } from './system-fonts.ts';
export { LS_R_HEADER, parseLsR, renderLsR, walkForLsR } from './lsr.ts';
export { ensureUserTree, readUserTreeState, updateLsR, USER_TREE_STATE, userTreeFingerprint, writeUserTreeState } from './usertree.ts';
export type { InstalledPackage, UserTreeState } from './usertree.ts';
export { builtinTreeDir, mptikzDir, wasmToolDir } from './mptikz.ts';
export { FORMATS, formatById, formatByName, formatOfName, Kpse } from './kpse.ts';
export type { FormatInfo, KpseView } from './kpse.ts';

// Rerun-loop tools
export { biberProgram, locateBiblify, sessionTools } from './tools/index.ts';
export { Biblify, BiblifyFailure, BiblifyLookups, BiblifyRunner, biblifyRunner, biblifyWorkerFile } from './tools/biblify.ts';
export type { BiblifyMode, BiblifyRequest, BiblifyRun, BiblifyStats } from './tools/biblify.ts';
export { cslFingerprint, cslTool } from './tools/csl.ts';
export type { SessionTools, SessionToolsOptions } from './tools/index.ts';
export { WasmTools } from './tools/wasm.ts';
export type { ToolWorld, WasmRunRequest, WasmRunResult, WasmToolName } from './tools/wasm.ts';
export { PreparedTool } from './tools/prepared.ts';
export type { PreparedRunResult, PreparedVia } from './tools/prepared.ts';
export { bibtexFingerprint, bibtexTool } from './tools/bibtex.ts';
export { indexJobs, indexStyleProblem, makeindexFingerprint, makeindexTool } from './tools/makeindex.ts';
export { BIBER_NEEDS_GRANT, BIBLIFY_BCF_VERSION, bcfVersion, biberFingerprint, biberTool } from './tools/biber.ts';
export { isNativeGrant, nativeProgramsGrant, NativeProgramsRefused, nativeProgramsUnavailable, NativeProgramsUnavailable, nativeSpawns, runNative, runNativeSync } from './tools/native.ts';
export type { NativeGrant, NativeRunRequest, NativeRunResult } from './tools/native.ts';
export { contentHash, fingerprintOf, normalizePath } from './hash.ts';

// Shell escape
export { decide, DENIED_OPTIONS, runnerFor, tokenize, unsafePath } from './shell/policy.ts';
export type { Runner, ShellEscapeLevel, ShellEscapePolicy, Verdict } from './shell/policy.ts';
export { canonicalPath, denyShellEscape, effectivePolicy, FileGrantStore, GRANTS_FILE, MemoryGrantStore, projectKey } from './shell/grants.ts';
export type { Grant, GrantStore, ShellEscapeConsent } from './shell/grants.ts';
export { runView, ShellEscapeRunner } from './shell/runner.ts';
export type { FigureAnswer, FigureHook, ShellEscapeHost, ShellEscapeOutcome, ShellEscapeRunnerOptions } from './shell/runner.ts';
export { FIGURE_ENGINES, figureNameProblem, isFigureEngine, parseFigureRequest } from './shell/figure.ts';
export type { FigureContext, FigureParse, FigureRequest } from './shell/figure.ts';
export { kpsewhich } from './shell/kpsewhich.ts';
export { epstopdfGsArgs, parseEpstopdf, prepareEps, runEpstopdf, safeGsOption, SAFE_GS_OPTIONS } from './shell/epstopdf.ts';
export type { EpsConversion, EpsConverter, EpstopdfOptions, EpstopdfParse, GsPdfOptions, PreparedEps } from './shell/epstopdf.ts';
export { imageBox, pdfPages, runExtractbb } from './shell/extractbb.ts';
export type { ImageBox } from './shell/extractbb.ts';
export type { KpsewhichResult } from './shell/kpsewhich.ts';

// Packages on demand
export { parseTlpdb, texmfRelative } from './packages/tlpdb.ts';
export type { TlpObj } from './packages/tlpdb.ts';
export { PackageIndex } from './packages/index.ts';
export type { PackageInfo, Provider } from './packages/index.ts';
export { readTar, unsafeArchivePath, xzDecompress } from './packages/archive.ts';
export { composeFontMap, PDFTEX_MAP, writeFontMap } from './packages/fontmap.ts';
export type { BaseMap } from './packages/fontmap.ts';
export { denyPackages, httpFetch, PackageInstaller, PINNED_REPOSITORY, presentIn } from './packages/installer.ts';
export type { Fetch, InstallerOptions, InstallResult, InstallStatus, PackageConsent, PackageRequest } from './packages/installer.ts';
export { indexFile, installerFor, loadPackageIndex, onMissing } from './packages/service.ts';
export type { MissingOutcome, OnDemandOptions } from './packages/service.ts';

// Package documentation (texdoc's lookup)
export { docKind, docSource, PACKAGE_NAME, PackageDocs, parseAliases, parseManifestDocs, parseTlpdbDocs, texLiveRootSource } from './docs.ts';
export type { DocDistribution, DocFile, DocKind, DocLookup, DocSource, MissingReason } from './docs.ts';

// doctor
export { doctor, formatDoctor } from './doctor.ts';
export type { DoctorProgram, DoctorReport } from './doctor.ts';
