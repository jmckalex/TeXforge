/**
 * The update notices (main/updates.ts decides, the window shows): the offer of a newer version,
 * and Download and Open's progress and outcome, each one notice (ids `update` and
 * `update-download`), whose buttons answer main through `updates.answer`.
 */

import type { UpdateChoice, UpdateDownloadState } from '../shared/api.ts';
import type { Notice } from './notices.ts';

type Answer = (version: string, choice: UpdateChoice) => void;

/** "45 of 126 MB". */
export function progressWords(received: number, total: number): string {
  const mb = (n: number): string => (n / 1e6).toFixed(total < 10e6 ? 1 : 0);
  return `${mb(received)} of ${mb(total)} MB`;
}

/**
 * The automatic check found a newer release: a notice rather than a dialog, so that typing goes
 * on. Closing it is "later": the next day's check offers it again. On a Mac (`download`),
 * Download and Open is the first button and the default; elsewhere Download opens the release
 * page, as before there were downloads.
 */
export function offerNotice(u: { version: string; current: string; download: boolean }, answer: Answer): Notice {
  const text = `TeXforge ${u.version} is available. You have ${u.current}.`;
  if (!u.download) {
    return {
      id: 'update',
      tone: 'info',
      text,
      detail: 'Download opens its release page in your browser.',
      actions: [
        { label: 'Download', testId: 'update-download', run: () => answer(u.version, 'page') },
        { label: 'Skip This Version', testId: 'update-skip', run: () => answer(u.version, 'skip') },
      ],
    };
  }
  return {
    id: 'update',
    tone: 'info',
    text,
    detail: 'Download and Open saves its disk image in your Downloads folder, checks it and opens it.',
    actions: [
      { label: 'Download and Open', testId: 'update-get', primary: true, run: () => answer(u.version, 'get') },
      { label: 'Release Page', testId: 'update-page', run: () => answer(u.version, 'page') },
      { label: 'Skip This Version', testId: 'update-skip', run: () => answer(u.version, 'skip') },
    ],
  };
}

/** What to do once the image is open in the Finder (the Finder does not replace an app that is open). */
export const INSTALL_STEPS = 'Quit TeXforge, drag TeXforge from the disk image’s window to Applications, replacing the old one, and open it again.';

/** Download and Open's notice for a state; null to close it. */
export function downloadNotice(s: UpdateDownloadState, answer: Answer): Notice | null {
  switch (s.phase) {
    case 'gone':
      return null;
    case 'downloading':
      return {
        id: 'update-download',
        tone: 'info',
        text: `Downloading TeXforge ${s.version}…`,
        detail: s.total > 0 ? progressWords(s.received, s.total) : 'Starting.',
        progress: s.total > 0 ? s.received / s.total : null,
        sticky: true,
        actions: [{ label: 'Cancel', testId: 'update-cancel', run: () => answer(s.version, 'cancel') }],
      };
    case 'checking':
      return {
        id: 'update-download',
        tone: 'info',
        text: `Checking TeXforge ${s.version}…`,
        detail: 'Its size, its checksum and its signature.',
        progress: null,
        sticky: true,
        actions: [{ label: 'Cancel', testId: 'update-cancel', run: () => answer(s.version, 'cancel') }],
      };
    case 'saved': {
      const where = `It is saved in your Downloads folder as ${s.name}.`;
      const unchecked = s.unchecked ? ' Its signature was not checked: this copy of TeXforge is not signed (a development build).' : '';
      const reveal = { label: 'Show in Finder', testId: 'update-reveal', closes: false, run: () => answer(s.version, 'reveal') };
      return s.opened
        ? { id: 'update-download', tone: 'info', text: `TeXforge ${s.version} is open in the Finder.`, detail: `${INSTALL_STEPS} ${where}${unchecked}`, actions: [reveal] }
        : { id: 'update-download', tone: 'warning', text: `TeXforge ${s.version} is downloaded and checked, but could not be opened.`, detail: `${where} Open it from the Finder.${unchecked}`, actions: [reveal] };
    }
    case 'failed':
      return {
        id: 'update-download',
        tone: 'error',
        text: `TeXforge ${s.version} was not opened.`,
        detail: `${s.reason}${s.deleted ? ' The download was deleted.' : ''} The release page has the disk images.`,
        actions: [{ label: 'Open Release Page', testId: 'update-page', run: () => answer(s.version, 'page') }],
      };
  }
}
