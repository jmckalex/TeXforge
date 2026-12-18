/**
 * The report window's API (Help → Report a Problem…; main/report.ts): `window.report` in
 * report.html, from its own preload (preload/report-preload.ts). The page gets the facts main
 * gathered and gives back text: to the clipboard, or to be opened as a new GitHub issue, whose
 * link main makes itself (shared/report.ts `issueLink`), so the page cannot open anything else.
 */

import type { ReportFacts } from './report.ts';

export interface ReportState {
  facts: ReportFacts;
  /** ⌘ or Ctrl, for the page's keys. */
  mac: boolean;
}

/** What Open in GitHub did. */
export type ReportOpened = { ok: true; shortened: boolean } | { ok: false; reason: 'too-long' };

export interface ReportApi {
  state(): Promise<ReportState>;
  copy(text: string): Promise<boolean>;
  /** Open a new issue in the browser with this title and body (the user's words, then the details). */
  openIssue(title: string, words: string, details: string): Promise<ReportOpened>;
  close(): void;
}

export const REPORT_INVOKE = { state: 'report:state', copy: 'report:copy', openIssue: 'report:open-issue' } as const;
export const REPORT_SEND = { close: 'report:close' } as const;
export const REPORT_PAGE = 'report.html';
/** The longest text the page may hand main (the user's words included). */
export const REPORT_TEXT_MAX = 1024 * 1024;
