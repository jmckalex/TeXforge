/**
 * oMLX on this Mac (docs/24-ai-side-bar.md): the address and key of its server, from oMLX's own
 * settings file, ~/.omlx/settings.json (`server.host`, `server.port`, `auth.api_key`), read there
 * each time they are needed and kept nowhere else. Nothing the file holds goes into a message or a
 * log.
 */

import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { checkAddress } from './address.ts';

/** oMLX's own port, when its file names none. */
const DEFAULT_PORT = 8000;
/** Where a server listens on every address: reached, from this Mac, at 127.0.0.1. */
const EVERYWHERE = new Set(['0.0.0.0', '::', '[::]', 'localhost']);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The host to reach the server at, from `server.host`: where it listens, which may be several
 * addresses (with commas, or a list). Null for what is no host name.
 */
function hostToReach(listen: unknown): string | null {
  const text = Array.isArray(listen) ? listen.join(',') : (listen ?? '');
  if (typeof text !== 'string') return null;
  const hosts = text
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (hosts.length === 0 || hosts.some((h) => EVERYWHERE.has(h))) return '127.0.0.1';
  const host = hosts.find((h) => /^127(\.\d+){3}$|^\[?::1\]?$/.test(h)) ?? hosts[0]!;
  const written = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  // nothing that would make the address say something else than a host
  return /^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)$/.test(written) ? written : null;
}

function portOf(port: unknown): number | null {
  if (port === undefined || port === null) return DEFAULT_PORT;
  const n = typeof port === 'string' && /^\d+$/.test(port) ? Number(port) : port;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

/** oMLX's address (…/v1) and key ('' without one), or null if it is not set up on this Mac. */
export function readOmlx(home: string = os.homedir()): { address: string; key: string } | null {
  let file: unknown;
  try {
    file = JSON.parse(readFileSync(path.join(home, '.omlx', 'settings.json'), 'utf8'));
  } catch {
    return null; // none, or damaged: the error would quote the file, so it goes nowhere
  }
  if (!isObj(file) || !isObj(file['server'])) return null;
  const host = hostToReach(file['server']['host']);
  const port = portOf(file['server']['port']);
  if (host === null || port === null) return null;
  const checked = checkAddress(`http://${host}:${port}/v1`);
  if (!checked.ok) return null;
  const key = isObj(file['auth']) ? file['auth']['api_key'] : undefined;
  return { address: checked.address, key: typeof key === 'string' ? key.trim() : '' };
}
