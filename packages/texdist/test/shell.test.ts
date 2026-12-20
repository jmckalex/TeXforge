/**
 * Shell escape (docs/10 §6): the restricted list read from the tree's texmf.cnf, arguments
 * checked as TeX Live checks them, `full` only on a per-project grant in the user's settings,
 * and the runner (overlay outputs, journal, replay, kpsewhich from the tree service).
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { vfs } from '@texforge/core';
import { Cnf, shellEscapeCommands } from '../src/cnf.ts';
import { canonicalPath, effectivePolicy, FileGrantStore, MemoryGrantStore } from '../src/shell/grants.ts';
import { decide, tokenize } from '../src/shell/policy.ts';
import type { ShellEscapePolicy } from '../src/shell/policy.ts';
import { fullShellPath, ShellEscapeRunner } from '../src/shell/runner.ts';
import { nativeProgramsGrant } from '../src/tools/native.ts';
import { WasmTools } from '../src/tools/wasm.ts';
import { openTrees } from '../src/trees.ts';
import type { TreeSet } from '../src/trees.ts';
import { fixture, readFile, texliveBin } from './support/fixtures.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();
const TL_LIST = ['bibtex', 'bibtex8', 'extractbb', 'gregorio', 'kpsewhich', 'l3sys-query', 'latexminted', 'makeindex', 'memoize-extract.pl', 'memoize-extract.py', 'repstopdf', 'r-mpost', 'texosquery-jre8'];
const restricted = (commands: readonly string[] = TL_LIST): ShellEscapePolicy => ({ level: 'restricted', requested: 'restricted', commands });

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'texforge-dist-shell-'));
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('the restricted list comes from the tree', () => {
  it.runIf(texliveBin() !== null)("is TeX Live's shell_escape_commands, read from its texmf.cnf", () => {
    const trees = openTrees({ userTree: null });
    expect(trees.shellEscapeCommands).toEqual(TL_LIST);
  });

  it('follows whatever texmf.cnf says', () => {
    const c = new Cnf().add('shell_escape_commands = bibtex,mycmd,\nshell_escape_commands = ignored\n', 'x');
    expect(shellEscapeCommands(c)).toEqual(['bibtex', 'mycmd']);
    expect(decide('mycmd doc', restricted(shellEscapeCommands(c))).allow).toBe(true);
    expect(decide('makeindex doc', restricted(shellEscapeCommands(c))).allow).toBe(false);
  });
});

describe('restricted: TeX Live\'s argument checks', () => {
  // Safe arguments for every listed command: accepted.
  const safe: Record<string, string> = {
    bibtex: 'doc',
    bibtex8: '-W doc',
    extractbb: 'figures/plot.pdf',
    gregorio: '-o score.gtex score.gabc',
    kpsewhich: '-var-value=TEXMFHOME',
    'l3sys-query': 'pwd',
    latexminted: 'highlight --timestamp=abc doc',
    makeindex: '-s doc.ist -o doc.gls doc.glo',
    'memoize-extract.pl': '-q doc.mmz',
    'memoize-extract.py': '-q doc.mmz',
    repstopdf: '--outfile=fig-eps-converted-to.pdf fig.eps',
    'r-mpost': '-progname=mpost fig.mp',
    'texosquery-jre8': '-l',
  };
  for (const cmd of TL_LIST) {
    it(`${cmd}: accepted with safe arguments, refused with unsafe ones`, () => {
      const ok = decide(`${cmd} ${safe[cmd]}`, restricted());
      expect(ok).toMatchObject({ allow: true, mode: 'restricted', name: cmd });
      for (const bad of [
        `${cmd} /etc/passwd`, // absolute path (openout_any = p)
        `${cmd} ../outside`, // parent directory
        `${cmd} sub/../../outside`,
        `${cmd} .bashrc`, // dot file
        `${cmd} --output=/tmp/x`, // absolute path as an option value
        `${cmd} 'doc`, // an unclosed ' is a quotation error
        `${cmd} '/etc/passwd'`, // quoting changes nothing about the path rules
        `${cmd} "doc`, // unterminated "
        `${cmd} "doc"x`, // a closing " must be followed by a space
        `${cmd} doc|cat`, // a pipe
        `${cmd} ~/doc`,
      ]) {
        expect(decide(bad, restricted()), bad).toMatchObject({ allow: false });
      }
    });
  }

  it("reads the safe command the engine gives system(): each argument in sh's single quotes", () => {
    expect(tokenize("latexminted 'config'  '--timestamp' '20261216Z' 'FAD58DE7366495DB4650CFEFAC2FCD61'")).toEqual({
      ok: true,
      name: 'latexminted',
      args: ['config', '--timestamp', '20261216Z', 'FAD58DE7366495DB4650CFEFAC2FCD61'],
    });
    // TeX Live's form of --format="other text files"
    expect(tokenize("kpsewhich '--format=''other text files' 'config'")).toEqual({ ok: true, name: 'kpsewhich', args: ['--format=other text files', 'config'] });
    expect(decide("makeindex '-s' '../x.ist' 'doc'", restricted())).toMatchObject({ allow: false, reason: 'unsafe-argument' });
  });

  it('quotes as TeX Live does: "…" groups an argument', () => {
    expect(tokenize('makeindex -s "my style.ist" doc')).toEqual({ ok: true, name: 'makeindex', args: ['-s', 'my style.ist', 'doc'] });
    expect(decide('makeindex -s "my style.ist" doc', restricted())).toMatchObject({ allow: true, args: ['-s', 'my style.ist', 'doc'] });
    // Shell metacharacters inside an argument are inert: each argument is passed as it is, never to a shell.
    expect(decide('bibtex doc;rm', restricted())).toMatchObject({ allow: true, args: ['doc;rm'] });
  });

  it('refuses the options that leave a program\'s own restrictions', () => {
    for (const bad of ['repstopdf --gscmd=sh fig.eps', 'repstopdf --nosafer fig.eps', 'repstopdf --gsopt=-dNOSAFER fig.eps', 'repstopdf --device=x fig.eps', 'r-mpost -ini fig.mp', 'r-mpost --tex=evil fig.mp', 'r-mpost -shell-escape fig.mp', 'kpsewhich -mktex=tfm cmr10']) {
      expect(decide(bad, restricted()), bad).toMatchObject({ allow: false, reason: 'denied-option' });
    }
  });

  it('refuses anything not on the list', () => {
    for (const c of ['rm -rf doc', 'sh -c true', 'python3 doc.py', 'BibTeX doc', 'bibtexx doc', '/usr/bin/bibtex doc', './bibtex doc', 'epstopdf fig.eps', 'mpost fig.mp', 'pdflatex doc', 'latexmk']) {
      expect(decide(c, restricted()), c).toMatchObject({ allow: false, reason: 'not-listed' });
    }
  });

  it('off refuses everything', () => {
    expect(decide('bibtex doc', { level: 'off', requested: 'off', commands: TL_LIST })).toMatchObject({ allow: false, reason: 'off' });
  });
});

describe('full: only on a per-project grant in the user\'s settings', () => {
  it('is refused until granted, then allowed', () => {
    const project = fs.mkdtempSync(nodePath.join(tmp, 'proj-'));
    const grants = new MemoryGrantStore();
    let p = effectivePolicy('full', project, grants, TL_LIST);
    expect(p.level).toBe('restricted');
    expect(decide('gnuplot plot.gp', p)).toMatchObject({ allow: false, reason: 'needs-grant' });
    expect(decide('bibtex doc', p).allow).toBe(true); // restricted still works
    grants.grant(project, { command: 'gnuplot plot.gp' });
    p = effectivePolicy('full', project, grants, TL_LIST);
    expect(p.level).toBe('full');
    expect(decide('gnuplot plot.gp', p)).toMatchObject({ allow: true, mode: 'full' });
    // Another folder (a clone) is not granted.
    const clone = fs.mkdtempSync(nodePath.join(tmp, 'clone-'));
    expect(effectivePolicy('full', clone, grants, TL_LIST).level).toBe('restricted');
  });

  it('the project file cannot grant it', () => {
    const userConfig = fs.mkdtempSync(nodePath.join(tmp, 'config-'));
    const project = fs.mkdtempSync(nodePath.join(tmp, 'proj-'));
    // A project that asks for full and ships its own "grant" in every place it could think of.
    fs.writeFileSync(nodePath.join(project, '.texforge.toml'), '[build]\nshell_escape = "full"\n');
    fs.writeFileSync(nodePath.join(project, 'shell-escape-grants.json'), JSON.stringify({ version: 1, grants: { [fs.realpathSync(project)]: { granted: 'now' } } }));
    const store = new FileGrantStore(userConfig);
    expect(effectivePolicy('full', project, store, TL_LIST).level).toBe('restricted');
    // A settings directory inside the project is the project's: never trusted, never written.
    const inside = new FileGrantStore(project);
    expect(inside.isGranted(project)).toBe(false);
    expect(() => inside.grant(project)).toThrow(/inside the project/);
    // The user's own grant works and is stored outside the project.
    store.grant(project);
    expect(effectivePolicy('full', project, store, TL_LIST).level).toBe('full');
    expect(store.file.startsWith(userConfig)).toBe(true);
  });

  it('a settings folder not made yet, or reached through links, is judged by where it is (real paths)', () => {
    // The project named through a link (on macOS the temporary folder itself is one: /var →
    // /private/var), the settings folder inside it, not made yet.
    const real = fs.realpathSync(fs.mkdtempSync(nodePath.join(tmp, 'proj-')));
    const link = nodePath.join(tmp, `plink-${Date.now()}`);
    fs.symlinkSync(real, link);
    for (const named of [link, real]) {
      const notYet = new FileGrantStore(nodePath.join(named, '.config', 'texforge'));
      expect(notYet.isGranted(real)).toBe(false);
      expect(() => notYet.grant(real)).toThrow(/inside the project/);
      expect(() => notYet.grant(link)).toThrow(/inside the project/);
    }
    expect(fs.existsSync(nodePath.join(real, '.config'))).toBe(false);
    // A settings folder linked into the project from outside is outside: its grants hold.
    const outsideConfig = fs.mkdtempSync(nodePath.join(tmp, 'config-'));
    fs.symlinkSync(outsideConfig, nodePath.join(real, 'cfg'));
    const viaLink = new FileGrantStore(nodePath.join(real, 'cfg'));
    viaLink.grant(real);
    expect(viaLink.isGranted(link)).toBe(true);
    expect(canonicalPath(nodePath.join(link, 'a', 'b'))).toBe(nodePath.join(real, 'a', 'b'));
  });

  it('a grant is keyed by the real folder: a symbolic link to it is the same project', () => {
    const project = fs.mkdtempSync(nodePath.join(tmp, 'proj-'));
    const link = nodePath.join(tmp, `link-${Date.now()}`);
    fs.symlinkSync(project, link);
    const store = new FileGrantStore(fs.mkdtempSync(nodePath.join(tmp, 'config-')));
    store.grant(link);
    expect(store.isGranted(project)).toBe(true);
  });
});

describe('the runner', () => {
  const wasm = WasmTools.locate();
  let trees: TreeSet;
  beforeAll(async () => {
    trees = openTrees({ userTree: null });
  });

  const hostFor = (files: Record<string, string | Uint8Array>) =>
    new vfs.Vfs({ project: new vfs.MemoryDisk(files), trees: trees.sources, treeFingerprints: trees.fingerprints, jobname: 'doc' });

  it.runIf(wasm !== null && texliveBin() !== null)('bibtex runs in wasm: outputs into the overlay, a journal tool entry, replay after rollback', async () => {
    const f = fixture('natbib');
    const host = hostFor({ 'refs.bib': readFile(f.src, 'refs.bib'), 'doc.tex': readFile(f.src, 'doc.tex') });
    const runner = new ShellEscapeRunner({ host, policy: restricted(trees.shellEscapeCommands), cnf: trees.engineCnf('pdflatex'), binDir: trees.texlive?.binDir ?? null, wasm });
    await runner.prepare();
    const mark = host.mark();
    // The engine wrote the .aux, then asks for bibtex.
    const h = host.open('/p/doc.aux', { read: false, write: true, create: true, truncate: true, append: false });
    host.write(h, readFile(f.work, 'doc.aux'), 0);
    host.close(h);
    expect(runner.system('bibtex doc')).toBe(0);
    expect(same(host.overlayFile('/p/doc.bbl'), readFile(f.native, 'doc.bbl'))).toBe(true);
    const entry = host.journal.entries.find((e) => e.kind === 'tool') as { command: string; inputs: ReadonlyArray<{ path: string; hash: string | null }>; outputs: readonly string[] };
    expect(entry.command).toBe('bibtex doc');
    expect(entry.inputs.map((i) => i.path)).toContain('/p/refs.bib');
    expect(entry.inputs.find((i) => i.path === '/p/refs.bib')!.hash).not.toBeNull();
    expect(entry.outputs).toEqual(expect.arrayContaining(['/p/doc.bbl', '/p/doc.blg']));
    expect(runner.executed).toBe(1);
    // Roll back and run again: replayed, not executed.
    host.rollback(mark);
    expect(host.overlayFile('/p/doc.bbl')).toBeNull();
    const h2 = host.open('/p/doc.aux', { read: false, write: true, create: true, truncate: true, append: false });
    host.write(h2, readFile(f.work, 'doc.aux'), 0);
    host.close(h2);
    const o = runner.request('bibtex doc');
    expect(o).toMatchObject({ replayed: true, status: 0 });
    expect(runner.executed).toBe(1);
    expect(same(host.overlayFile('/p/doc.bbl'), readFile(f.native, 'doc.bbl'))).toBe(true);
    // A changed input runs it again.
    host.apply([{ file: 'refs.bib', version: 1, text: enc.encode(dec.decode(readFile(f.src, 'refs.bib')).replace('Addison-Wesley', 'AW')) }]);
    expect(runner.request('bibtex doc').replayed).toBe(false);
    expect(runner.executed).toBe(2);
  });

  it.runIf(wasm !== null)('a wasm program not ready yet is refused as retryable', () => {
    const fresh = new WasmTools(wasm!.dir);
    const host = hostFor({});
    const runner = new ShellEscapeRunner({ host, policy: restricted(), cnf: trees.engineCnf('pdflatex'), binDir: null, wasm: fresh });
    const o = runner.request('makeindex doc');
    expect(o).toMatchObject({ status: -1, retryable: true });
  });

  it.runIf(wasm !== null && texliveBin() !== null)('a wasm program not ready yet, with a TeX Live and no grant: retryable, never a request for the grant', () => {
    const fresh = new WasmTools(wasm!.dir);
    let asked = 0;
    const runner = new ShellEscapeRunner({ host: hostFor({}), policy: restricted(trees.shellEscapeCommands), cnf: trees.engineCnf('pdflatex'), binDir: texliveBin(), wasm: fresh, onNeedsGrant: () => void asked++ });
    const o = runner.request('makeindex doc');
    expect(o).toMatchObject({ status: -1, retryable: true, ranBy: null });
    expect(asked).toBe(0);
    expect(o.diagnostics).toEqual(['shell escape: makeindex.wasm was not ready; the run will be repeated']);
  });

  it.runIf(wasm !== null && texliveBin() !== null)("the project's index style: imakeidx's own makeindex on the main index runs with it; any other as asked; a missing one as asked", async () => {
    const IDX = '\\indexentry{damson}{2}\n\\indexentry{apple}{1}\n';
    const MYSTYLE = 'headings_flag 1\ndelim_0 " \\\\dotfill "\n';
    const HOUSE = 'headings_flag 1\ndelim_0 ", p.~"\n';
    const dir = fs.mkdtempSync(nodePath.join(tmp, 'index-style-'));
    fs.writeFileSync(nodePath.join(dir, 'doc.idx'), IDX);
    fs.writeFileSync(nodePath.join(dir, 'mystyle.ist'), MYSTYLE);
    fs.writeFileSync(nodePath.join(dir, 'house.ist'), HOUSE);
    const native = (style: string) => {
      execFileSync(nodePath.join(texliveBin()!, 'makeindex'), ['-s', style, '-o', `${style}.ind`, 'doc.idx'], { cwd: dir, stdio: 'ignore' });
      return fs.readFileSync(nodePath.join(dir, `${style}.ind`));
    };
    const run = async (indexStyle: string, command: string, input = 'doc.idx') => {
      const host = hostFor({ 'mystyle.ist': MYSTYLE, 'house.ist': HOUSE });
      const runner = new ShellEscapeRunner({ host, policy: restricted(trees.shellEscapeCommands), cnf: trees.engineCnf('pdflatex'), binDir: trees.texlive?.binDir ?? null, wasm, indexStyle });
      await runner.prepare();
      // the engine closed the .idx, then imakeidx asks for makeindex (\imki@exec)
      const h = host.open(`/p/${input}`, { read: false, write: true, create: true, truncate: true, append: false });
      host.write(h, enc.encode(IDX), 0);
      host.close(h);
      const o = runner.request(command);
      const entry = host.journal.entries.find((e) => e.kind === 'tool' && e.command === command) as { inputs: ReadonlyArray<{ path: string }> };
      return { o, ind: host.overlayFile(`/p/${input.replace(/\.idx$/, '.ind')}`), inputs: entry.inputs.map((i) => i.path) };
    };
    const house = await run('house.ist', 'makeindex -s mystyle doc.idx');
    expect(house.o.verdict).toMatchObject({ allow: true, args: ['-s', 'house.ist', 'doc.idx'] });
    expect(house.o.ranBy).toBe('wasm');
    expect(same(house.ind, native('house.ist'))).toBe(true);
    expect(house.inputs).toContain('/p/house.ist');
    // the main index named without .idx, and imakeidx without options; a style from the TeX trees
    expect((await run('house.ist', 'makeindex doc')).o.verdict).toMatchObject({ args: ['-s', 'house.ist', 'doc'] });
    expect((await run('nomencl.ist', 'makeindex doc.idx')).o.verdict).toMatchObject({ args: ['-s', 'nomencl.ist', 'doc.idx'] });
    // another index (imakeidx's name=names) as asked
    const names = await run('house.ist', 'makeindex -s mystyle names.idx', 'names.idx');
    expect(names.o.verdict).toMatchObject({ args: ['-s', 'mystyle', 'names.idx'] });
    expect(same(names.ind, native('mystyle'))).toBe(true);
    // missing: as the document asks; the style's names in the project are inputs, so that making it runs makeindex again
    const missing = await run('monstyle.ist', 'makeindex -s mystyle doc.idx');
    expect(missing.o).toMatchObject({ status: 0, verdict: { args: ['-s', 'mystyle', 'doc.idx'] } });
    expect(same(missing.ind, native('mystyle'))).toBe(true);
    expect(missing.inputs).toContain('/p/monstyle.ist');
    // a name the project may not give is not used
    expect((await run('../house.ist', 'makeindex -s mystyle doc.idx')).o.verdict).toMatchObject({ args: ['-s', 'mystyle', 'doc.idx'] });
  });

  it('kpsewhich is answered by the tree service', () => {
    const host = hostFor({ 'doc.tex': 'x', 'mystyle.sty': 'y' });
    const runner = new ShellEscapeRunner({ host, policy: restricted(trees.shellEscapeCommands), cnf: trees.engineCnf('pdflatex'), binDir: null });
    const a = runner.popen('kpsewhich mystyle.sty')!;
    expect(a.status).toBe(0);
    expect(dec.decode(a.stdout)).toBe('./mystyle.sty\n');
    expect(dec.decode(runner.popen('kpsewhich -var-value=shell_escape')!.stdout)).toBe('p\n');
    expect(runner.popen('kpsewhich no-such-file-4711.sty')!.status).toBe(1);
    if (trees.kind !== 'none') expect(dec.decode(runner.popen('kpsewhich article.cls')!.stdout)).toMatch(/^\/t\/\d+\/.*tex\/latex\/base\/article\.cls\n$/);
    // Never a program: works without any TeX Live bin directory, and records the probe.
    const entry = host.journal.entries.find((e) => e.kind === 'tool' && e.command === 'kpsewhich no-such-file-4711.sty') as { command: string; inputs: ReadonlyArray<{ path: string }> };
    expect(entry.inputs.map((i) => i.path)).toContain('/p/no-such-file-4711.sty');
  });

  it('latexminted is answered in-process: no grant, no TeX Live, outputs into the overlay, a tool entry, replay', () => {
    // what minted wrote for a made-up document, and what TeX Live's latexminted made of it (codehl's fixtures)
    const fix = (n: string) => fs.readFileSync(new URL(`../../codehl/test/fixtures/minted/${n}`, import.meta.url));
    const MD5 = '9A09B4DFDA82E3E665E31092D1C3EC8D';
    const host = hostFor({ 'doc.tex': 'x', 'code.py': fix('code.py') });
    const runner = new ShellEscapeRunner({ host, policy: restricted(trees.shellEscapeCommands), cnf: trees.engineCnf('pdflatex'), binDir: null });
    const writeData = () => {
      const h = host.open(`/p/_${MD5}.data.minted`, { read: false, write: true, create: true, truncate: true, append: false });
      host.write(h, fix('batch.data.minted'), 0);
      host.close(h);
    };
    const mark = host.mark();
    writeData();
    const cmd = `latexminted batch  --timestamp 20261216152706Z ${MD5}`;
    const o = runner.request(cmd);
    expect(o).toMatchObject({ status: 0, ranBy: 'builtin', replayed: false });
    expect(dec.decode(host.overlayFile('/p/_minted/default.style.minted')!)).toBe(dec.decode(fix('default.style.minted')));
    expect(dec.decode(host.overlayFile('/p/_minted/D3DCA7A858BD1ECC9E47D185D4559CD0.highlight.minted')!)).toContain('\\PYG{k}{def}');
    expect(host.overlayFile(`/p/_minted/_${MD5}.index.minted`)).not.toBeNull();
    // the data file, a temporary, is gone; nothing was reported
    expect(host.overlayFile(`/p/_${MD5}.data.minted`)).toBeNull();
    expect(o.diagnostics).toEqual([]);
    const entry = host.journal.entries.find((e) => e.kind === 'tool' && e.command === cmd) as { inputs: ReadonlyArray<{ path: string }>; outputs: readonly string[] };
    expect(entry.inputs.map((i) => i.path)).toContain('/p/code.py');
    expect(entry.outputs).toContain('/p/_minted/default.style.minted');
    expect(runner.executed).toBe(1);
    // after a rollback, the same request with the same inputs is replayed
    host.rollback(mark);
    expect(host.overlayFile('/p/_minted/default.style.minted')).toBeNull();
    writeData();
    expect(runner.request(cmd)).toMatchObject({ status: 0, replayed: true });
    expect(runner.executed).toBe(1);
    expect(host.overlayFile('/p/_minted/default.style.minted')).not.toBeNull();
    // with shell escape off it is refused, as in TeX Live
    const off = new ShellEscapeRunner({ host, policy: { level: 'off', requested: 'off', commands: [] }, cnf: trees.engineCnf('pdflatex'), binDir: null });
    expect(off.request(cmd).status).toBe(-1);
  });

  it('refusals return -1 with a diagnostic, and a needed grant is reported', () => {
    const host = hostFor({});
    const asked: string[] = [];
    const runner = new ShellEscapeRunner({ host, policy: { level: 'restricted', requested: 'full', commands: TL_LIST }, cnf: trees.engineCnf('pdflatex'), binDir: null, onNeedsGrant: (c) => asked.push(c) });
    expect(runner.system('rm -rf /')).toBe(-1);
    expect(runner.system('bibtex /etc/passwd')).toBe(-1);
    expect(asked).toEqual(['rm -rf /']);
    expect(runner.diagnostics.join('\n')).toMatch(/not been granted/);
    expect(host.journal.entries.some((e) => e.kind === 'tool')).toBe(false);
  });

  it('full (granted): runs natively in a scratch directory, takes outputs into the overlay, not symlinks', () => {
    const host = hostFor({ 'data.txt': '3 4\n' });
    const runner = new ShellEscapeRunner({ host, policy: { level: 'full', requested: 'full', commands: TL_LIST }, cnf: trees.engineCnf('pdflatex'), binDir: null, populate: 'project', scratchParent: tmp, grant: nativeProgramsGrant({ nativePrograms: true }) });
    expect(runner.system('sh -c "cat data.txt > copy.txt; ln -s /etc/passwd leak"')).toBe(0);
    expect(dec.decode(host.overlayFile('/p/copy.txt')!)).toBe('3 4\n');
    expect(host.overlayFile('/p/leak')).toBeNull();
    expect(runner.diagnostics.join('\n')).toMatch(/leak/);
    // Nothing left behind.
    expect(fs.readdirSync(tmp).filter((n) => n.startsWith('texforge-'))).toEqual([]);
  });

  it('full: a command that does not finish is stopped at the time limit', () => {
    const host = hostFor({});
    const runner = new ShellEscapeRunner({ host, policy: { level: 'full', requested: 'full', commands: TL_LIST }, cnf: trees.engineCnf('pdflatex'), binDir: null, timeoutMs: 300, scratchParent: tmp, grant: nativeProgramsGrant({ nativePrograms: true }) });
    const t0 = Date.now();
    expect(runner.system('sleep 20')).toBe(-1);
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(runner.diagnostics.join('\n')).toMatch(/did not finish/);
  });
});

describe('fullShellPath', () => {
  it.skipIf(process.platform === 'win32')("TeX Live's bin, the PATH, then /etc/paths and /etc/paths.d as a login shell reads them; missing directories left out", () => {
    const root = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'tf-paths-'));
    try {
      const d = (n: string) => {
        const p = nodePath.join(root, n);
        fs.mkdirSync(p, { recursive: true });
        return p;
      };
      const [a, b, c, e] = [d('a'), d('b'), d('c'), d('e')];
      fs.mkdirSync(nodePath.join(root, 'etc/paths.d'), { recursive: true });
      fs.writeFileSync(nodePath.join(root, 'etc/paths'), `${b}\n# a comment\n${nodePath.join(root, 'missing')}\n`);
      fs.writeFileSync(nodePath.join(root, 'etc/paths.d/10-x'), `${c}\n${a}\n`);
      const got = fullShellPath('/texlive/bin', { PATH: `${a}:${e}` }, root).split(':');
      expect(got.slice(0, 5)).toEqual(['/texlive/bin', a, e, b, c]);
      expect(got).not.toContain(nodePath.join(root, 'missing'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

function same(a: Uint8Array | null, b: Uint8Array): boolean {
  return !!a && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
}
