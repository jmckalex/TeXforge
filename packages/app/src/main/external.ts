/**
 * Links from the document to the outside world (docs/11 §3: "Links open externally only after
 * confirmation"). A PDF link can name any scheme; only web pages and mail addresses leave the
 * app, and only after the user has said yes in a native dialog shown by main, never on the
 * renderer's word. `file:`, `javascript:`, custom schemes that start other programs, and
 * anything malformed are refused without asking.
 */

const ALLOWED = new Set(['http:', 'https:', 'mailto:']);
const MAX_URL = 4096;

/** The URL if it may be offered to the user to open, else null. */
export function externalUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_URL) return null;
  // Control characters (a NUL, a line break in the middle) have no place in a link.
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (!ALLOWED.has(url.protocol)) return null;
  if ((url.protocol === 'http:' || url.protocol === 'https:') && url.hostname === '') return null;
  if (url.protocol === 'mailto:' && url.pathname.trim() === '') return null;
  return url;
}

/** How the confirmation shows the address: as written, shortened in the middle if very long. */
export function displayUrl(url: URL, max = 300): string {
  const s = url.href;
  return s.length <= max ? s : `${s.slice(0, max / 2)}…${s.slice(-max / 2)}`;
}
