/**
 * The network policy for VS Code Marketplace theme requests.
 *
 * This module is pure: Electron's session uses these rules in main, and the
 * unit tests can use them without starting Electron.
 */

/** The gallery's ExtensionQuery endpoint. */
export const MARKETPLACE_QUERY_URL = 'https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery';

/** A small, fixed set of hosts: the gallery and its publisher asset CDN. */
const GALLERY_HOST = 'marketplace.visualstudio.com';
const ASSET_HOST = 'gallerycdn.vsassets.io';

export const MARKETPLACE_MAX_REDIRECTS = 4;
export const MARKETPLACE_TIMEOUT_MS = 20_000;
export const MARKETPLACE_SEARCH_MAX_BYTES = 4 * 1024 * 1024;
export const MARKETPLACE_DOWNLOAD_MAX_BYTES = 40 * 1024 * 1024;
export const MARKETPLACE_MAX_RESULTS = 20;

/**
 * Whether an extension id has the Marketplace's publisher.extension form, at most 140 characters
 * long: a theme's ID (that, its label and a number) stays within the 200 settings.json takes.
 */
export function extensionIdValid(id: string): boolean {
  return id.length <= 140 && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(id);
}

/** Whether a URL is HTTPS, credential-free, on the default port, and on an allowed host. */
function allowedUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username !== '' || u.password !== '' || u.port !== '') return false;
  const host = u.hostname;
  return host === GALLERY_HOST || host === ASSET_HOST || host.endsWith(`.${ASSET_HOST}`);
}

/**
 * The session lock's rule. GET may reach the gallery and asset CDN; POST is
 * reserved for the one ExtensionQuery endpoint, so a redirect cannot turn a
 * download into an arbitrary POST.
 */
export function marketplaceAllowed(url: string, method = 'GET'): boolean {
  if (!allowedUrl(url)) return false;
  if (method === 'POST') return url === MARKETPLACE_QUERY_URL;
  return method === 'GET';
}

/** Redirects always become GET requests, including after the query's POST. */
export function marketplaceRedirectAllowed(url: string): boolean {
  return marketplaceAllowed(url, 'GET');
}
