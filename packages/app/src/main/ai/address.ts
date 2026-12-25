/**
 * The AI server's address (docs/27-ai-side-bar.md): https goes anywhere, plain http only to this
 * Mac, private networks and Tailscale, so that the key and the document never cross the internet
 * in the open. An address pasted from elsewhere is made usable. Pure.
 */

import { isIPv4 } from 'node:net';

/** Whether a URL's host name is one of this Mac's own addresses. */
export function isThisMac(host: string): boolean {
  return host === 'localhost' || host === '[::1]' || (isIPv4(host) && host.startsWith('127.'));
}

/**
 * Where the text sent to a server's address goes, in words for the user: 'On this Mac', or the
 * host's name; '' for an address that is none.
 */
export function placeOf(address: string): string {
  const host = URL.parse(address)?.hostname.replace(/\.$/, '') ?? '';
  return isThisMac(host) ? 'On this Mac' : host;
}

/** Whether plain http may go to a host: this Mac, a private network or Tailscale. */
function isNear(host: string): boolean {
  if (isThisMac(host) || host.endsWith('.local') || host.endsWith('.ts.net')) return true;
  if (!isIPv4(host)) return false;
  const [a, b] = host.split('.').map(Number) as [number, number];
  // 10/8, 172.16/12, 192.168/16, and Tailscale's 100.64/10
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** The server's base address (…/v1) from what was typed or pasted, or what is wrong with it. */
export function checkAddress(text: string): { ok: true; address: string } | { ok: false; message: string } {
  const no = (message: string) => ({ ok: false as const, message });
  const typed = text.trim();
  if (!typed) return no('Enter the server’s address, such as http://127.0.0.1:8002/v1.');
  let url: URL;
  try {
    url = new URL(typed);
  } catch {
    return no('That is not a server address; one looks like http://127.0.0.1:8002/v1.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return no('The server’s address must begin with http:// or https://.');
  if (url.username || url.password) return no('Take the user name and password out of the address; the key is entered separately.');
  if (/[?#]/.test(url.href)) return no('Take the part from ? or # on out of the address.');
  const host = url.hostname.replace(/\.$/, '');
  if (url.protocol === 'http:' && !isNear(host)) return no(`Use https:// for ${host}: plain http:// is only for this Mac, private networks and Tailscale.`);
  const path = url.pathname
    .replace(/\/+$/, '')
    .replace(/\/(chat\/completions|models)$/, '')
    .replace(/\/+$/, '');
  return { ok: true, address: `${url.origin}${path || '/v1'}` };
}
