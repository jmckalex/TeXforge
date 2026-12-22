/**
 * A problem inside a file of the TeX trees (an error in a package's `.sty`): the diagnostic names
 * the file by its path in its tree (`Diagnostic.treeFile`), at its line, so that the window can
 * open it read-only (docs/11 §5h). A project file keeps `file`; anything else names nothing.
 */
import { describe, expect, it } from 'vitest';
import { diagnosticOf, treeFileOf } from '../../src/conductor/conductor.ts';
import type { DiagRecord } from '../../src/host/engine-host.ts';

function record(path: string | null, extra: Partial<DiagRecord> = {}): DiagRecord {
  return { kind: 'error', message: 'Package madeup Error: Something is wrong.', help: '', path, line: 12, clock: 0, page: 0, order: 0, ...extra };
}

describe('a problem in a file of the TeX trees', () => {
  it('names the file by its path in its tree, at its line', () => {
    const d = diagnosticOf(record('/t/3/tex/latex/madeup/madeup.sty'), () => undefined);
    expect(d.treeFile).toBe('tex/latex/madeup/madeup.sty');
    expect(d.line).toBe(12);
    expect(d.file).toBeUndefined();
  });

  it('a project file keeps its name; a file elsewhere, or none, names no tree file', () => {
    expect(diagnosticOf(record('/p/main.tex'), () => 4)).toMatchObject({ file: 'main.tex', version: 4 });
    expect(diagnosticOf(record('/p/main.tex'), () => undefined).treeFile).toBeUndefined();
    expect(diagnosticOf(record('/o/Users/x/other.tex'), () => undefined).treeFile).toBeUndefined();
    expect(diagnosticOf(record(null), () => undefined).treeFile).toBeUndefined();
  });

  it('only a well-formed path in a tree', () => {
    expect(treeFileOf('/t/0/fonts/source/public/cm/romanu.mf')).toBe('fonts/source/public/cm/romanu.mf');
    expect(treeFileOf('/t/12/tex/latex/base/article.cls')).toBe('tex/latex/base/article.cls');
    expect(treeFileOf('/t/3')).toBeNull();
    expect(treeFileOf('/t/3/')).toBeNull();
    expect(treeFileOf('/t/3/tex/../../etc/passwd')).toBeNull();
    expect(treeFileOf('/t/3/tex//x.sty')).toBeNull();
    expect(treeFileOf('/p/main.tex')).toBeNull();
    expect(treeFileOf(null)).toBeNull();
  });
});
