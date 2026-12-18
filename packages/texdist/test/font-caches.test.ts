// TeX Live's variable font caches (font-caches.ts): asked of kpsewhich, the trees' own folders
// left out, and given to the engines through PKFONTS and TFMFONTS after texmf.cnf's own paths.
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { TexLiveInstall } from '../src/discover.ts';
import { findFontCaches, fontCacheEnv, showPathDirs, withOwnFontCache } from '../src/font-caches.ts';
import { fakeHost, nodeHost } from '../src/platform.ts';
import { findTexLive } from '../src/discover.ts';

const SHOW_PK =
  '.:/home/user/.texlive/texmf-var/fonts/pk////:!!/tl/texmf-config/fonts/pk////:!!/tl/texmf-dist/fonts/pk////:' +
  '/home/user/.texlive/texmf-var/fonts/pk/modeless//:!!/tl/texmf-dist/fonts/pk/modeless//\n';

describe('showPathDirs', () => {
  it('the absolute directories, without modes, ls-R marks or repeats', () => {
    expect(showPathDirs(SHOW_PK, 'pk')).toEqual(['/home/user/.texlive/texmf-var/fonts/pk', '/tl/texmf-config/fonts/pk', '/tl/texmf-dist/fonts/pk']);
    expect(showPathDirs('.:!!/tl/texmf-dist/fonts/tfm//:/v/fonts/tfm//\n', 'tfm')).toEqual(['/tl/texmf-dist/fonts/tfm', '/v/fonts/tfm']);
  });
});

describe('findFontCaches', () => {
  const texlive = (binDir: string | null) => ({ binDir, cnf: { value: () => undefined, path: () => [{ dir: '/tl/texmf-dist/fonts/tfm//' }, { dir: '/home/user/.texlive/texmf-var/fonts/tfm//' }] } }) as unknown as TexLiveInstall;

  it("asks kpsewhich with the environment's variables, and drops the trees' own folders", () => {
    const asked: Array<{ args: string[]; env: Record<string, string> | undefined }> = [];
    const host = fakeHost('linux', {
      env: { TEXMFVAR: '/home/user/.texlive/texmf-var', PATH: '/usr/bin', UNRELATED: 'x' },
      run: (_f, args, env) => {
        asked.push({ args: [...args], env: env as Record<string, string> });
        if (args[0]!.startsWith('-expand-var=')) return '/home/user/.texlive/texmf-var|/home/user/.texlive/texmf-config|/tl/texmf-var|/tl/texmf-config\n';
        return args[0] === '-show-path=pk' ? SHOW_PK : '.:/tl/texmf-dist/fonts/tfm//:/home/user/.texlive/texmf-var/fonts/tfm//\n';
      },
    });
    host.fs.file('/tl/bin/x86_64-linux/kpsewhich', 'binary').dir('/home/user/.texlive/texmf-var').dir('/tl/texmf-var');
    const c = findFontCaches(host, texlive('/tl/bin/x86_64-linux'), ['/tl/texmf-dist', '/tl/texmf-config']);
    expect(c).toEqual({ pk: ['/home/user/.texlive/texmf-var/fonts/pk'], tfm: ['/home/user/.texlive/texmf-var/fonts/tfm'], vars: ['/home/user/.texlive/texmf-var', '/tl/texmf-var'] });
    expect(asked.map((a) => a.args)).toEqual([['-expand-var=$TEXMFVAR|$TEXMFCONFIG|$TEXMFSYSVAR|$TEXMFSYSCONFIG'], ['-show-path=pk'], ['-show-path=tfm']]);
    expect(asked[0]!.env).toEqual({ HOME: '/home/user', TEXMFVAR: '/home/user/.texlive/texmf-var' });
  });

  it("without a kpsewhich, from texmf.cnf as TeXforge reads it; none on Windows", () => {
    const host = fakeHost('linux');
    expect(findFontCaches(host, texlive(null), ['/tl/texmf-dist']).tfm).toEqual(['/home/user/.texlive/texmf-var/fonts/tfm']);
    expect(findFontCaches(fakeHost('win32'), texlive(null), [])).toEqual({ pk: [], tfm: [], vars: [] });
  });
});

describe('fontCacheEnv', () => {
  it("after texmf.cnf's paths; a PK cache by mode as TeX Live's own", () => {
    expect(fontCacheEnv({ pk: [], tfm: [], vars: [] })).toEqual({});
    expect(fontCacheEnv({ pk: ['/v/fonts/pk', '/w/bitmaps'], tfm: ['/v/fonts/tfm'], vars: [] })).toEqual({
      PKFONTS: ':/v/fonts/pk/{$MAKETEX_MODE,modeless}//:/w/bitmaps//',
      TFMFONTS: ':/v/fonts/tfm//',
    });
  });

  it("TeXforge's own cache last, and the name that tells what the program asked for after it", () => {
    const c = withOwnFontCache({ pk: ['/v/fonts/pk'], tfm: ['/v/fonts/tfm'], vars: [] }, '/data/texmf-var/fonts/');
    expect(c.own).toBe('/data/texmf-var/fonts');
    expect(withOwnFontCache(c, '/data/texmf-var/fonts').pk).toEqual(['/v/fonts/pk', '/data/texmf-var/fonts/pk']);
    expect(fontCacheEnv(c)).toEqual({
      PKFONTS: ':/v/fonts/pk/{$MAKETEX_MODE,modeless}//:/data/texmf-var/fonts/pk/{$MAKETEX_MODE,modeless}//:/data/texmf-var/fonts/pk/.request-$MAKETEX_BASE_DPI-$MAKETEX_MODE',
      TFMFONTS: ':/v/fonts/tfm//:/data/texmf-var/fonts/tfm//',
    });
  });
});

// With the TeX Live on this computer: a TEXMFVAR of the test's own is found, as native TeX finds it.
const tl = findTexLive(nodeHost());
describe.runIf(tl.kind === 'texlive')('with the TeX Live', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(nodePath.join(os.tmpdir(), 'tf-font-caches-')));
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("finds the scratch TEXMFVAR's caches, and a PK there is where native kpsewhich finds it", () => {
    const install = tl.kind === 'texlive' ? tl.texlive : (null as never);
    const env = { ...process.env, TEXMFVAR: nodePath.join(tmp, 'var') };
    const c = findFontCaches(nodeHost({ env }), install, []);
    expect(c.pk).toContain(nodePath.join(tmp, 'var/fonts/pk'));
    expect(c.tfm).toContain(nodePath.join(tmp, 'var/fonts/tfm'));
    const pk = nodePath.join(tmp, 'var/fonts/pk/ljfour/public/test/tfcachetest10.600pk');
    fs.mkdirSync(nodePath.dirname(pk), { recursive: true });
    fs.writeFileSync(pk, '');
    const found = execFileSync(nodePath.join(install.binDir!, 'kpsewhich'), ['-mktex=pk', '-mode=ljfour', 'tfcachetest10.600pk'], { env: { ...env, MKTEXPK: '0' }, encoding: 'utf8' }).trim();
    expect(found).toBe(pk);
    expect(c.pk.some((d) => pk.startsWith(d + '/'))).toBe(true);
  });
});
