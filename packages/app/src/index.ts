// The Electron application (M6). Entry points are bundled by bin/build.ts:
//   src/main/main.ts        → out/main.cjs      Electron main process
//   src/preload/preload.ts  → out/preload.cjs   preload (sandboxed)
//   src/core/main.ts        → out/core.cjs      the core, as a utility process
//   src/renderer/main.ts    → out/renderer/     the window
//
// The contracts other packages fill in. `SessionHost` lives in @texforge/protocol (core must
// implement it without depending on the app); the pane interfaces are the shell's.
export type {
  BufferState,
  EditorHost,
  EditorPane,
  EditorPaneFactory,
  PreviewHost,
  PreviewPane,
  PreviewPaneFactory,
} from './renderer/panes.ts';
export type { FileRead, FileStamp } from './shared/api.ts';
export type { TextFormat } from './shared/text-format.ts';
export type { SessionContext, SessionFactory, SessionHost } from '@texforge/protocol';
