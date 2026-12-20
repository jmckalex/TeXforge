/**
 * The spell checker's settings and menu in main (docs/09 §7 "Assistance"; docs/11 §3, §4).
 *
 * `editor.spellcheck` (on by default on a Mac, off elsewhere) switches the session's checker on
 * and off; the editor asks it about words through `webFrame` and draws its own marks. On a Mac the
 * checker is the system's and nothing is downloaded. Elsewhere it is Hunspell, whose
 * dictionaries Chromium downloads from Google the first time: only then, and only those, get
 * through the network lock (`spellDownloadAllowed`).
 *
 * The menu on a marked word is native: up to six suggestions, Learn Spelling, Ignore Spelling,
 * then Cut, Copy and Paste. Headless (the tests) no menu is shown: a test seam picks an item,
 * and Learn Spelling is recorded rather than written to the system's dictionary.
 */

import { app, Menu, type BrowserWindow, type MenuItemConstructorOptions, type Session } from 'electron';

import type { SpellChoice } from '../../shared/assist-api.ts';

/** Chromium's Hunspell dictionaries (spellcheck_hunspell_dictionary.cc), and nothing else. */
const DICTIONARY_URL = /^https:\/\/(redirector\.gvt1\.com|[a-z0-9-]+\.gvt1\.com|dl\.google\.com)\/edgedl\/chrome\/dict\/[a-z0-9_-]+\.bdic$/i;

/** Where Chromium downloads its Hunspell dictionaries from (its default, put back when spelling is on). */
export const DICTIONARY_BASE = 'https://redirector.gvt1.com/edgedl/chrome/dict/';
/**
 * Where it is pointed while spelling is off: a file URL, which the network service refuses
 * (ERR_UNKNOWN_URL_SCHEME) without opening a connection or looking up a name.
 */
export const NO_DICTIONARY_BASE = 'file:///dev/null/texforge-spelling-is-off/';

let enabled = false;

/** Whether the network lock lets this request through: a dictionary, off the Mac, with spelling on. */
export function spellDownloadAllowed(url: string): boolean {
  return enabled && process.platform !== 'darwin' && DICTIONARY_URL.test(url);
}

/** What applySpellcheck asks of the session (Electron's Session has it). */
export type SpellSession = Pick<Session, 'setSpellCheckerEnabled' | 'setSpellCheckerLanguages' | 'setSpellCheckerDictionaryDownloadURL' | 'availableSpellCheckerLanguages'>;

/**
 * Apply `editor.spellcheck` to a session; main.ts calls it with `false` before anything else, off
 * the Mac, so that the first start asks for nothing either.
 *
 * Off the Mac the checker is Chromium's Hunspell, and Chromium downloads a dictionary for each of
 * the session's languages (by default the locale's, `en-US`) as soon as its spell-check service
 * starts, whether spelling is on or not: the Linux 0.7.1 build fetched `en-US-10-1.bdic` from
 * Google about 2 s after a first start with spelling off. `webRequest` (main.ts lockDown) never
 * sees that download: Chromium makes it in the browser process, through the storage partition's
 * own URL loader factory, which Electron's web-request proxy is not installed on (it wraps only
 * the loaders made for web contents: frames, workers, navigations). So spelling off means: no
 * languages (nothing to download, and Chromium's checker off), and the download address pointed
 * at a file URL, so that even a download started before this ran goes nowhere. Spelling on puts
 * Chromium's address back and asks for the user's languages; only then is a dictionary fetched.
 * On a Mac the checker is the system's: Electron has no Hunspell there and these calls do nothing.
 */
export function applySpellcheck(ses: SpellSession, on: boolean, platform: NodeJS.Platform = process.platform): void {
  enabled = on;
  if (platform !== 'darwin') {
    if (on) {
      ses.setSpellCheckerDictionaryDownloadURL(DICTIONARY_BASE);
      // the user's languages that Chromium has dictionaries for (English if none)
      const available = new Set(ses.availableSpellCheckerLanguages);
      const wanted = app.getPreferredSystemLanguages().flatMap((l) => [l, l.split('-')[0]!]).filter((l) => available.has(l));
      ses.setSpellCheckerLanguages(wanted.length > 0 ? [...new Set(wanted)].slice(0, 3) : available.has('en-US') ? ['en-US'] : []);
    } else {
      ses.setSpellCheckerDictionaryDownloadURL(NO_DICTIONARY_BASE);
      ses.setSpellCheckerLanguages([]);
    }
  }
  ses.setSpellCheckerEnabled(on);
}

/** Test seam (headless): picks a menu item by its label, or null to close the menu. */
type SpellMenuSeam = (request: { word: string; items: string[] }) => string | null;
interface Seams {
  texforgeSpellMenuSeam?: SpellMenuSeam;
  /** Words "learnt" headless, instead of the system's dictionary. */
  texforgeLearned?: string[];
}

export async function spellMenu(win: BrowserWindow, ses: Session, headless: boolean, raw: unknown): Promise<SpellChoice | null> {
  const req = raw as { word?: unknown; suggestions?: unknown } | null;
  const word = typeof req?.word === 'string' && req.word.length > 0 && req.word.length < 100 ? req.word : null;
  if (word === null) return null;
  const suggestions = Array.isArray(req?.suggestions) ? req.suggestions.filter((s): s is string => typeof s === 'string' && s.length < 100).slice(0, 6) : [];
  const learn = (): SpellChoice => {
    if (headless) ((globalThis as Seams).texforgeLearned ??= []).push(word);
    else ses.addWordToSpellCheckerDictionary(word);
    return { action: 'learn' };
  };
  const labels = [...(suggestions.length > 0 ? suggestions : ['No Guesses Found']), 'Learn Spelling', 'Ignore Spelling', 'Cut', 'Copy', 'Paste'];
  if (headless) {
    const pick = (globalThis as Seams).texforgeSpellMenuSeam?.({ word, items: labels }) ?? null;
    if (pick === null) return null;
    if (suggestions.includes(pick)) return { action: 'replace', text: pick };
    if (pick === 'Learn Spelling') return learn();
    if (pick === 'Ignore Spelling') return { action: 'ignore' };
    return null;
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = (c: SpellChoice | null): void => {
      if (done) return;
      done = true;
      resolve(c);
    };
    const template: MenuItemConstructorOptions[] = [
      ...(suggestions.length > 0 ? suggestions.map((s): MenuItemConstructorOptions => ({ label: s, click: () => finish({ action: 'replace', text: s }) })) : [{ label: 'No Guesses Found', enabled: false }]),
      { type: 'separator' },
      { label: 'Learn Spelling', click: () => finish(learn()) },
      { label: 'Ignore Spelling', click: () => finish({ action: 'ignore' }) },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
    ];
    // a chosen item's click comes after the menu closes: wait a moment before calling it closed
    Menu.buildFromTemplate(template).popup({ window: win, callback: () => setTimeout(() => finish(null), 200) });
  });
}
