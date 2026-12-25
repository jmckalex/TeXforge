/**
 * The keys of model servers (main/ai/key-store.ts), with a stand-in for Electron's safeStorage:
 * what the file holds, who may read it, when the system is asked to encrypt or decrypt, and what
 * the user is told when it cannot be done.
 */

import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { createKeyStore } from '../src/main/ai/key-store.ts';

const HERE = 'http://127.0.0.1:8002/v1';
const THERE = 'https://api.example.com/v1';
const KEY = 'sk-made-up-4f1c';

/** Stands in for safeStorage: an "encryption" that hides the text, with its calls counted. */
function fakeSafeStorage(available = true) {
  const turned = (bytes: Buffer): Buffer => Buffer.from(bytes.map((b) => b ^ 0x5a));
  return {
    isEncryptionAvailable: vi.fn(() => available),
    encryptString: vi.fn((text: string) => Buffer.concat([Buffer.from('v1'), turned(Buffer.from(text, 'utf8'))])),
    decryptString: vi.fn((sealed: Buffer) => {
      if (sealed.subarray(0, 2).toString() !== 'v1') throw new Error('not sealed by this');
      return turned(sealed.subarray(2)).toString('utf8');
    }),
  };
}
const unused = (s: ReturnType<typeof fakeSafeStorage>): void => {
  expect(s.isEncryptionAvailable).not.toHaveBeenCalled();
  expect(s.encryptString).not.toHaveBeenCalled();
  expect(s.decryptString).not.toHaveBeenCalled();
};
/** The message of what a call throws. */
function thrown(call: () => unknown): string {
  try {
    call();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('nothing was thrown');
}

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tf-keys-'));
  file = path.join(dir, 'ai-keys.json');
});
afterEach(async () => {
  await chmod(file, 0o600).catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
});

const store = (safeStorage = fakeSafeStorage(), headless = false) => createKeyStore({ file, headless, safeStorage });

describe('keys on disk', () => {
  test('a key saved for a server is there for it, also after a restart', () => {
    const keys = store();
    keys.set(HERE, KEY);
    expect(keys.has(HERE)).toBe(true);
    expect(keys.get(HERE)).toBe(KEY);
    expect(store().get(HERE)).toBe(KEY);
  });

  test('the file holds the address and the key encrypted, and only the user can read it', async () => {
    store().set(HERE, KEY);
    const text = await readFile(file, 'utf8');
    expect(text).toContain(HERE);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(Buffer.from(KEY).toString('base64').slice(0, 12));
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(['ai-keys.json']); // nothing left of the writing
  });

  test('a file others could read is theirs no longer once a key is written', async () => {
    await writeFile(file, '{}', { mode: 0o644 });
    await chmod(file, 0o644);
    store().set(HERE, KEY);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  test('each server has its own key; "" removes one', () => {
    const keys = store();
    keys.set(HERE, KEY);
    keys.set(THERE, 'sk-other');
    expect([keys.get(HERE), keys.get(THERE)]).toEqual([KEY, 'sk-other']);
    keys.set(HERE, '');
    expect([keys.has(HERE), keys.get(HERE), keys.get(THERE)]).toEqual([false, '', 'sk-other']);
    keys.set(THERE, 'sk-newer');
    expect(keys.get(THERE)).toBe('sk-newer');
  });

  test('the folder is made if it is not there', () => {
    file = path.join(dir, 'data', 'ai-keys.json');
    store().set(HERE, KEY);
    expect(store().get(HERE)).toBe(KEY);
  });

  test('macOS may ask the user when safeStorage is used: has(), a server without a key and removing do not use it', () => {
    store().set(HERE, KEY);
    const s = fakeSafeStorage();
    const keys = store(s);
    expect([keys.has(HERE), keys.has(THERE), keys.has('toString'), keys.has('__proto__')]).toEqual([true, false, false, false]);
    expect(keys.get(THERE)).toBe('');
    keys.set(THERE, '');
    keys.set(HERE, '');
    unused(s);
  });

  test('without encryption no key is saved, and the user is told in one sentence; one can still be removed', async () => {
    store().set(THERE, 'sk-other');
    const before = await readFile(file, 'utf8');
    const keys = store(fakeSafeStorage(false));
    const message = thrown(() => keys.set(HERE, KEY));
    expect(message).toBe('TeXforge cannot save the key, because this system offers no way to encrypt it.');
    expect(await readFile(file, 'utf8')).toBe(before);
    keys.set(THERE, '');
    expect(keys.has(THERE)).toBe(false);
  });

  test('on Linux without a keyring safeStorage only seems to encrypt (basic_text): no key is saved', async () => {
    const without = { ...fakeSafeStorage(), getSelectedStorageBackend: () => 'basic_text' as const };
    expect(thrown(() => createKeyStore({ file, headless: false, safeStorage: without }).set(HERE, KEY))).toBe('TeXforge cannot save the key, because this system offers no way to encrypt it.');
    expect(without.encryptString).not.toHaveBeenCalled();
    await expect(readFile(file, 'utf8')).rejects.toThrow(/ENOENT/);
    const kept = createKeyStore({ file, headless: false, safeStorage: { ...fakeSafeStorage(), getSelectedStorageBackend: () => 'gnome_libsecret' as const } });
    kept.set(HERE, KEY);
    expect(kept.get(HERE)).toBe(KEY);
  });

  test('a key the system will not encrypt or decrypt: one sentence, without the key or the system’s words', async () => {
    const s = fakeSafeStorage();
    s.encryptString.mockImplementationOnce((text) => {
      throw new Error(`keychain refused ${text}`);
    });
    expect(thrown(() => store(s).set(HERE, KEY))).toBe('TeXforge could not save the key.');
    await expect(readFile(file, 'utf8')).rejects.toThrow(/ENOENT/);

    store().set(HERE, KEY);
    s.decryptString.mockImplementationOnce(() => {
      throw new Error('keychain locked');
    });
    expect(thrown(() => store(s).get(HERE))).toBe('TeXforge could not read the saved key; enter it again in Settings.');
  });

  test.each(['', 'not JSON', '{"keys": "sk"}', '{"keys": {"http://127.0.0.1:8002/v1": 7}}', '[]', 'null'])('a damaged file (%j) holds no key, and saving writes a good one', async (text) => {
    await writeFile(file, text);
    const keys = store();
    expect([keys.has(HERE), keys.get(HERE)]).toEqual([false, '']);
    keys.set(HERE, KEY);
    expect(keys.get(HERE)).toBe(KEY);
  });

  test.skipIf(process.getuid?.() === 0)('a file that cannot be read is left as it is', async () => {
    store().set(THERE, 'sk-other');
    await chmod(file, 0o000);
    const keys = store();
    expect(keys.has(THERE)).toBe(false);
    expect(thrown(() => keys.set(HERE, KEY))).toBe('TeXforge could not read its saved keys, so it changed none of them.');
    expect(thrown(() => keys.get(THERE))).toBe('TeXforge could not read its saved keys, so it changed none of them.');
    await chmod(file, 0o600);
    expect(store().get(THERE)).toBe('sk-other');
  });

  test('a key that cannot be written is not reported as saved', async () => {
    await mkdir(file);
    expect(() => store().set(HERE, KEY)).toThrow(/^TeXforge could not/);
    expect(await readdir(dir)).toEqual(['ai-keys.json']);
  });
});

describe('headless (the tests of the app)', () => {
  test('keys stay in memory: no file, and safeStorage is never called', async () => {
    const s = fakeSafeStorage();
    const keys = store(s, true);
    expect([keys.has(HERE), keys.get(HERE)]).toEqual([false, '']);
    keys.set(HERE, KEY);
    keys.set(THERE, 'sk-other');
    expect([keys.has(HERE), keys.get(HERE), keys.get(THERE)]).toEqual([true, KEY, 'sk-other']);
    keys.set(HERE, '');
    expect([keys.has(HERE), keys.get(HERE)]).toEqual([false, '']);
    unused(s);
    expect(await readdir(dir)).toEqual([]);
    // nothing outlives the run
    expect(store(s, true).has(THERE)).toBe(false);
  });
});
