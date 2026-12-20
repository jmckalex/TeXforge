/**
 * The spell checker's dictionaries (main/assist/spelling.ts): off the Mac, nothing is downloaded
 * while spelling is off, and the download address is Chromium's again when it is turned on.
 * Found on Linux: Chromium fetched en-US-10-1.bdic from Google at a first start with spelling off.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPreferredSystemLanguages: () => ['de-DE', 'en-GB'] }, Menu: {} }));

const { applySpellcheck, DICTIONARY_BASE, NO_DICTIONARY_BASE, spellDownloadAllowed } = await import('../src/main/assist/spelling.ts');

function fakeSession() {
  const calls: string[] = [];
  return {
    calls,
    availableSpellCheckerLanguages: ['de-DE', 'en-GB', 'en-US', 'fr'],
    setSpellCheckerEnabled: (on: boolean) => void calls.push(`enabled ${on}`),
    setSpellCheckerLanguages: (l: string[]) => void calls.push(`languages ${l.join(',')}`),
    setSpellCheckerDictionaryDownloadURL: (u: string) => void calls.push(`url ${u}`),
  };
}

describe('spelling dictionaries', () => {
  for (const platform of ['linux', 'win32'] as const) {
    it(`${platform}: off asks for no language and points the download nowhere; on puts Chromium's back`, () => {
      const s = fakeSession();
      applySpellcheck(s, false, platform);
      expect(s.calls).toEqual([`url ${NO_DICTIONARY_BASE}`, 'languages ', 'enabled false']);
      expect(new URL(NO_DICTIONARY_BASE).protocol).toBe('file:');
      s.calls.length = 0;
      applySpellcheck(s, true, platform);
      expect(s.calls).toEqual([`url ${DICTIONARY_BASE}`, 'languages de-DE,en-GB', 'enabled true']);
      applySpellcheck(s, false, platform);
      expect(s.calls.at(-3)).toBe(`url ${NO_DICTIONARY_BASE}`);
    });
  }

  it("macOS: the system's checker; no languages and no download address are set", () => {
    const s = fakeSession();
    applySpellcheck(s, false, 'darwin');
    applySpellcheck(s, true, 'darwin');
    expect(s.calls).toEqual(['enabled false', 'enabled true']);
  });

  it('the network lock lets a dictionary through only with spelling on', () => {
    const url = `${DICTIONARY_BASE}en-us-10-1.bdic`;
    applySpellcheck(fakeSession(), false, 'linux');
    expect(spellDownloadAllowed(url)).toBe(false);
    applySpellcheck(fakeSession(), true, 'linux');
    expect(spellDownloadAllowed(url)).toBe(process.platform !== 'darwin');
    expect(spellDownloadAllowed('https://example.com/en-us-10-1.bdic')).toBe(false);
    applySpellcheck(fakeSession(), false, 'linux');
  });
});
