// Fonts made only from Metafont (host/metafont.ts): which messages name a missing one, how its
// source is found, the diagnostic that replaces the engine's message, and what TeX Live's
// mktexpk, mktextfm, mktexmf and mktexnam would do with it (font-maker.ts does the same).
import { describe, expect, it } from 'vitest';
import { fontCachePath, fontKey, fontNamePart, guessMode, isMetafontDiagnostic, kpseMagstep, lastBitmapAsked, magstepFix, maketexMag, metafontFailure, metafontMessage, metafontSourceOf, mfDriver, missingFontOf, nativeCommand, pkRequestOf } from '../../src/host/metafont.ts';
import { onlyIndex } from '../../src/host/font-maker.ts';

describe('missingFontOf', () => {
  it('reads the bitmap messages of pdfTeX, LuaTeX and dvips', () => {
    expect(missingFontOf('Font bbm10 at 600 not found')).toEqual({ name: 'bbm10', what: 'pk', dpi: 600 });
    expect(missingFontOf('font bbm10 at 657 not found (type 3)')).toEqual({ name: 'bbm10', what: 'pk', dpi: 657 });
    expect(missingFontOf('PK font cmbcsc10 at 600 dpi not found')).toEqual({ name: 'cmbcsc10', what: 'pk', dpi: 600 });
    expect(missingFontOf('Font eiadcr10 at 600 not found; using cmr10')).toEqual({ name: 'eiadcr10', what: 'pk', dpi: 600 });
  });

  it("reads TeX's missing metric file, with or without a font identifier and size", () => {
    expect(missingFontOf('Font T2A/cmr/m/n/14.4=larm1440 at 14.4pt not loadable: Metric (TFM) file not found.')).toEqual({ name: 'larm1440', what: 'tfm' });
    expect(missingFontOf('Font \\x=larm1200 not loadable: Metric (TFM) file not found.')).toEqual({ name: 'larm1200', what: 'tfm' });
    expect(missingFontOf('Font \\x=bbm10 scaled 1200 not loadable: Metric (TFM) file not found.')).toEqual({ name: 'bbm10', what: 'tfm' });
    // XeTeX's and LuaTeX's words.
    expect(missingFontOf('Font \\T2A/cmr/m/n/20.74=larm2074 at 20.74pt not loadable: Metric (TFM) file or installed font not found.')).toEqual({ name: 'larm2074', what: 'tfm' });
    expect(missingFontOf('Font \\T2A/lmr/m/n/20.74=larm2074 at 20.74pt not loadable: metric data not found or bad')).toEqual({ name: 'larm2074', what: 'tfm' });
  });

  it('leaves other messages alone', () => {
    expect(missingFontOf('File `bbm.sty\' not found.')).toBeNull();
    expect(missingFontOf('Font \\x=cmr10 not loadable: Bad metric (TFM) file.')).toBeNull();
    expect(missingFontOf('Undefined control sequence.')).toBeNull();
  });
});

describe('metafontSourceOf', () => {
  const trees = new Set(['bbm10.mf', 'b-cmbcsc.mf', 'lacodes.mf', 'cscode.mf', 'eiadcr.mf', 'cmr10.mf']);
  const has = (f: string) => trees.has(f);
  it("finds the source mktexmf would use", () => {
    expect(metafontSourceOf('bbm10', has)).toBe('bbm10.mf');
    expect(metafontSourceOf('cmbcsc10', has)).toBe('b-cmbcsc.mf');
    expect(metafontSourceOf('larm1440', has)).toBe('lacodes.mf');
    expect(metafontSourceOf('csr10', has)).toBe('cscode.mf');
    expect(metafontSourceOf('eiadcr10', has)).toBe('eiadcr.mf');
  });
  it('none for a font without one, or a name that is no font name', () => {
    expect(metafontSourceOf('ptmr8r', has)).toBeNull();
    expect(metafontSourceOf('larm', has)).toBeNull();
    expect(metafontSourceOf('../bbm10', has)).toBeNull();
  });
});

describe('the diagnostic', () => {
  it('names the font, says why, and how to have TeX Live make it', () => {
    const pk = metafontMessage({ name: 'bbm10', what: 'pk', dpi: 600 }, 'bbm10.mf', nativeCommand('latex', 'main.tex'));
    expect(pk.message).toBe('Font bbm10 exists only as Metafont source: this build of TeXforge cannot make its bitmaps');
    expect(pk.help).toContain('(bbm10.mf)');
    expect(pk.help).toContain('mktexpk');
    expect(pk.help).toContain('with pdflatex main.tex in Terminal');
    expect(pk.help).toContain('TeXforge finds them there at its next run');
    expect(isMetafontDiagnostic(pk.message)).toBe(true);
    const tfm = metafontMessage({ name: 'larm1440', what: 'tfm' }, 'lacodes.mf', nativeCommand('xelatex', 'my doc.tex'));
    expect(tfm.message).toBe('Font larm1440 exists only as Metafont source: this build of TeXforge cannot make its metrics (TFM file)');
    expect(tfm.help).toContain('mktextfm');
    expect(tfm.help).toContain('with xelatex "my doc.tex" in Terminal');
    expect(isMetafontDiagnostic('Font bbm10 at 600 not found')).toBe(false);
  });

  it("Metafont's failure: what it said, the end of its transcript, and how to have TeX Live try", () => {
    const f = metafontFailure({ name: 'bbm10', what: 'pk', dpi: 657 }, 'bbm10.mf', 'no Metafont mode is known for 601 dpi (mktexpk would stop too)', '! Strange.\nl.12 x', nativeCommand('latex', 'main.tex'));
    expect(f.message).toBe('Font bbm10 exists only as Metafont source, and Metafont could not make its bitmaps: no Metafont mode is known for 601 dpi (mktexpk would stop too)');
    expect(isMetafontDiagnostic(f.message)).toBe(true);
    expect(f.help).toContain('mktexpk');
    expect(f.help).toContain('pdflatex main.tex');
    expect(f.help).toContain("The end of Metafont's transcript:\n! Strange.\nl.12 x");
  });

  it('XeTeX: the last bitmap kpathsea looked for', () => {
    expect(lastBitmapAsked(['/p/main.tex', '/p/bbm10.600pk', '/p/cmbcsc10.657pk', '/p/x.aux'])).toEqual({ name: 'cmbcsc10', what: 'pk', dpi: 657 });
    expect(lastBitmapAsked(['/p/main.tex'])).toBeNull();
  });
});

describe("what mktexpk is told (kpathsea's arithmetic)", () => {
  it('magsteps, and a resolution near one taken as it', () => {
    expect(kpseMagstep(0, 600)).toBe(600);
    expect(kpseMagstep(1, 600)).toBe(657);
    expect(kpseMagstep(2, 600)).toBe(720);
    expect(kpseMagstep(-2, 600)).toBe(500);
    expect(magstepFix(658, 600)).toBe(657);
    expect(magstepFix(786, 600)).toBe(786);
  });

  it('the magnification as a quotient of the base resolution, as measured from native runs', () => {
    expect(maketexMag(657, 600)).toBe('1+57/600');
    expect(maketexMag(720, 600)).toBe('1+120/600');
    expect(maketexMag(864, 600)).toBe('1+264/600');
    expect(maketexMag(1037, 600)).toBe('1+437/600');
    expect(maketexMag(600, 600)).toBe('1+0/600');
    expect(maketexMag(351, 300)).toBe('1+51/300');
  });

  it("mktexpk's guess of a mode from the base resolution", () => {
    expect(guessMode(600)).toBe('ljfour');
    expect(guessMode(300)).toBe('cx');
    expect(guessMode(601)).toBeNull();
  });

  it('the base resolution and mode the program set, from the name its PKFONTS ends in', () => {
    const r = '/data/texmf-var/fonts/pk/.request';
    expect(pkRequestOf(['/p/main.tex', `${r}-600-`], r)).toEqual({ bdpi: 600 });
    expect(pkRequestOf([`${r}-600-/`], r)).toEqual({ bdpi: 600 });
    expect(pkRequestOf([`${r}-600-`, `${r}-300-cx`], r)).toEqual({ bdpi: 300, mode: 'cx' });
    expect(pkRequestOf(['/data/texmf-var/fonts/pk'], r)).toEqual({});
    expect(pkRequestOf([`${r}-600-x y`], r)).toEqual({});
  });

  it('one attempt per font: a bitmap by resolution and what the program set, metrics by name', () => {
    expect(fontKey({ name: 'bbm10', what: 'pk', dpi: 657, bdpi: 600 })).not.toBe(fontKey({ name: 'bbm10', what: 'pk', dpi: 720, bdpi: 600 }));
    expect(fontKey({ name: 'larm1440', what: 'tfm' })).toBe(fontKey({ name: 'larm1440', what: 'tfm' }));
  });
});

describe("mktexmf's driver and mktexnam's place", () => {
  it('a font with its own source needs no driver; the others get the one mktexmf writes', () => {
    expect(mfDriver('bbm10', 'bbm10.mf')).toBeNull();
    expect(mfDriver('larm1440', 'lacodes.mf')).toBe('input fikparm;\n');
    expect(mfDriver('cmbcsc10', 'b-cmbcsc.mf')).toBe('design_size := 10;\ninput b-cmbcsc;\n');
    expect(mfDriver('eiadcr10', 'eiadcr.mf')).toBe('design_size := 10;\ninput eiadcr;\n');
    expect(mfDriver('csr10', 'cscode.mf')).toBe('input cscode\nuse_driver;\n');
    expect(mfDriver('ecrm1095', 'exbase.mf')).toBe('if unknown exbase: input exbase fi;\ngensize:=10.95;\ngenerate ecrm;\n');
  });

  it('the supplier and typeface from the TFM or source path; pk by mode, tfm without', () => {
    expect(fontNamePart('fonts/tfm/public/bbm/bbm10.tfm')).toBe('public/bbm');
    expect(fontNamePart('fonts/source/lh/lh-t2a/lacodes.mf')).toBe('lh/lh-t2a');
    expect(fontNamePart('metafont/misc/x.mf')).toBe('unknown/unknown');
    expect(fontNamePart(null)).toBe('unknown/unknown');
    expect(fontCachePath('pk', 'bbm10', 'public/bbm', 'ljfour', 657)).toBe('pk/ljfour/public/bbm/bbm10.657pk');
    expect(fontCachePath('tfm', 'larm1440', 'lh/lh-t2a')).toBe('tfm/lh/lh-t2a/larm1440.tfm');
  });

  it("Metafont's ls-R keeps only what MFINPUTS searches", () => {
    const lsr = new TextEncoder().encode('% ls-R -- filename database\n./:\nls-R\nfonts\n\n./fonts/source/public/bbm:\nbbm10.mf\n\n./tex/latex/bbm:\nbbm.sty\n\n./metafont/base:\nplain.mf\n\n./fonts/sourcex:\nno.mf\n');
    const out = new TextDecoder().decode(onlyIndex(lsr, ['metafont', 'fonts/source']));
    expect(out).toContain('./fonts/source/public/bbm:\nbbm10.mf');
    expect(out).toContain('./metafont/base:\nplain.mf');
    expect(out).not.toContain('bbm.sty');
    expect(out).not.toContain('no.mf');
    expect(out.startsWith('% ls-R')).toBe(true);
  });
});
