/**
 * The keys of model servers (docs/24-ai-side-bar.md): one JSON file in TeXforge's data folder,
 * which only the user can read, holding each server's address and its key encrypted with
 * Electron's safeStorage (on a Mac, with a secret kept in the Keychain). A key is written here and
 * read for a request, never into settings.json, a window or a log. macOS may ask the user for
 * permission when safeStorage is used, so it is used only to save a key and to read one. Headless
 * (the app's tests), keys stay in memory, and neither the file nor the Keychain is touched. No
 * electron at run time: main passes safeStorage in.
 */

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { AiError } from './backend.ts';

/** Keys by server address, as main reads and stores them. No window is ever given one. */
export interface KeyStore {
  has(address: string): boolean;
  get(address: string): string;
  set(address: string, key: string): void; // '' as the key removes it
}

export function createKeyStore(o: {
  file: string;
  headless: boolean;
  safeStorage: Pick<Electron.SafeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString'> & Partial<Pick<Electron.SafeStorage, 'getSelectedStorageBackend'>>;
}): KeyStore {
  if (o.headless) {
    const kept = new Map<string, string>();
    return {
      has: (address) => kept.has(address),
      get: (address) => kept.get(address) ?? '',
      set: (address, key) => void (key ? kept.set(address, key) : kept.delete(address)),
    };
  }

  /**
   * The encrypted keys, by address. None from a file that is not there, or that is damaged (what
   * it held is lost, and a new one is written); a file that is there and cannot be read throws.
   */
  function read(): Map<string, string> {
    let text: string;
    try {
      text = readFileSync(o.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
      throw new AiError('TeXforge could not read its saved keys, so it changed none of them.');
    }
    let keys: unknown;
    try {
      keys = (JSON.parse(text) as { keys?: unknown } | null)?.keys;
    } catch {
      return new Map();
    }
    if (typeof keys !== 'object' || keys === null) return new Map();
    return new Map(Object.entries(keys).filter((e): e is [string, string] => typeof e[1] === 'string'));
  }

  /** Written whole, under another name first, readable by the user alone. */
  function write(keys: Map<string, string>, otherwise: string): void {
    const next = `${o.file}.${process.pid}.tmp`;
    try {
      mkdirSync(path.dirname(o.file), { recursive: true });
      rmSync(next, { force: true });
      writeFileSync(next, `${JSON.stringify({ version: 1, keys: Object.fromEntries(keys) }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      renameSync(next, o.file);
    } catch {
      rmSync(next, { force: true });
      throw new AiError(otherwise);
    }
  }

  return {
    // the file alone: no Keychain
    has(address) {
      try {
        return read().has(address);
      } catch {
        return false;
      }
    },

    get(address) {
      const sealed = read().get(address);
      if (sealed === undefined) return '';
      try {
        return o.safeStorage.decryptString(Buffer.from(sealed, 'base64'));
      } catch {
        // none of the system's words: they could quote what it was given
        throw new AiError('TeXforge could not read the saved key; enter it again in Settings.');
      }
    },

    set(address, key) {
      const keys = read();
      if (!key) {
        if (keys.delete(address)) write(keys, 'TeXforge could not remove the key.');
        return;
      }
      // Linux without a keyring: safeStorage then encrypts with a password that is in every copy of it
      if (!o.safeStorage.isEncryptionAvailable() || o.safeStorage.getSelectedStorageBackend?.() === 'basic_text') {
        throw new AiError('TeXforge cannot save the key, because this system offers no way to encrypt it.');
      }
      let sealed: string;
      try {
        sealed = o.safeStorage.encryptString(key).toString('base64');
      } catch {
        throw new AiError('TeXforge could not save the key.');
      }
      write(keys.set(address, sealed), 'TeXforge could not save the key.');
    },
  };
}
