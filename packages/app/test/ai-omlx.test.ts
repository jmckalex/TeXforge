/**
 * oMLX's address and key from its own settings file (main/ai/omlx.ts): the forms the file takes,
 * and those that give nothing. Every file is written in a home folder made for the test; the
 * user's own ~/.omlx is never read.
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { readOmlx } from '../src/main/ai/omlx.ts';

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tf-omlx-'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(home, { recursive: true, force: true });
});

const file = (): string => path.join(home, '.omlx', 'settings.json');
async function write(text: string): Promise<void> {
  await mkdir(path.dirname(file()), { recursive: true });
  await writeFile(file(), text);
}
/** The file as oMLX writes it, as far as TeXforge reads it, with a secret that must stay in it. */
const oMlx = (server: unknown, auth: unknown = { api_key: 'sk-made-up', secret_key: 'never-read' }): Promise<void> => write(JSON.stringify({ version: '1.0', server, auth }));

describe('a file oMLX wrote', () => {
  test('gives the address of its API and the key', async () => {
    await oMlx({ host: '127.0.0.1', port: 8002, log_level: 'info' });
    expect(readOmlx(home)).toEqual({ address: 'http://127.0.0.1:8002/v1', key: 'sk-made-up' });
  });

  test('is read each time', async () => {
    await oMlx({ host: '127.0.0.1', port: 8002 });
    expect(readOmlx(home)?.address).toBe('http://127.0.0.1:8002/v1');
    await oMlx({ host: '127.0.0.1', port: 8100 }, { api_key: 'sk-new' });
    expect(readOmlx(home)).toEqual({ address: 'http://127.0.0.1:8100/v1', key: 'sk-new' });
  });

  test('is ~/.omlx/settings.json unless another home is named', async () => {
    await oMlx({ host: '127.0.0.1', port: 8002 });
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    expect(readOmlx()?.address).toBe('http://127.0.0.1:8002/v1');
  });

  test.each(['0.0.0.0', '::', '[::]', 'localhost', 'LocalHost', '', null, undefined, '  0.0.0.0  '])('a server listening on %j is reached at 127.0.0.1', async (host) => {
    await oMlx({ host, port: 8002 });
    expect(readOmlx(home)?.address).toBe('http://127.0.0.1:8002/v1');
  });

  test.each([
    ['127.0.0.5', 'http://127.0.0.5:8002/v1'],
    ['192.168.1.20', 'http://192.168.1.20:8002/v1'],
    ['100.101.102.103', 'http://100.101.102.103:8002/v1'],
    ['studio.local', 'http://studio.local:8002/v1'],
    ['studio.tail1234.ts.net', 'http://studio.tail1234.ts.net:8002/v1'],
    ['::1', 'http://[::1]:8002/v1'],
    ['[::1]', 'http://[::1]:8002/v1'],
  ])('a server listening on %s is reached there', async (host, address) => {
    await oMlx({ host, port: 8002 });
    expect(readOmlx(home)?.address).toBe(address);
  });

  test.each([
    ['127.0.0.1, 192.168.1.20', 'http://127.0.0.1:8002/v1'],
    ['192.168.1.20,127.0.0.1', 'http://127.0.0.1:8002/v1'],
    ['192.168.1.20, 0.0.0.0', 'http://127.0.0.1:8002/v1'],
    ['192.168.1.20, 100.64.0.2', 'http://192.168.1.20:8002/v1'],
    ['192.168.1.20,', 'http://192.168.1.20:8002/v1'],
    [['192.168.1.20', '100.64.0.2'], 'http://192.168.1.20:8002/v1'],
  ])('a server listening on several addresses (%j) is reached at this Mac’s own, else at the first', async (host, address) => {
    await oMlx({ host, port: 8002 });
    expect(readOmlx(home)?.address).toBe(address);
  });

  test('a port written as text is read; with none it is oMLX’s own default', async () => {
    await oMlx({ host: '127.0.0.1', port: '8002' });
    expect(readOmlx(home)?.address).toBe('http://127.0.0.1:8002/v1');
    await oMlx({ host: '127.0.0.1' });
    expect(readOmlx(home)?.address).toBe('http://127.0.0.1:8000/v1');
  });

  test.each([null, {}, { api_key: null }, { api_key: '' }, { api_key: 12 }])('with auth %j there is no key', async (auth) => {
    await oMlx({ host: '127.0.0.1', port: 8002 }, auth);
    expect(readOmlx(home)).toEqual({ address: 'http://127.0.0.1:8002/v1', key: '' });
  });

  test('without an auth section there is no key', async () => {
    await write(JSON.stringify({ server: { host: '127.0.0.1', port: 8002 } }));
    expect(readOmlx(home)).toEqual({ address: 'http://127.0.0.1:8002/v1', key: '' });
  });

  test('a key is given without the blanks around it', async () => {
    await oMlx({ host: '127.0.0.1', port: 8002 }, { api_key: ' sk-made-up\n' });
    expect(readOmlx(home)?.key).toBe('sk-made-up');
  });
});

describe('a file that gives nothing', () => {
  test('there is none', async () => {
    expect(readOmlx(home)).toBeNull();
    await mkdir(path.join(home, '.omlx'));
    expect(readOmlx(home)).toBeNull();
    await mkdir(file());
    expect(readOmlx(home)).toBeNull();
  });

  test.each(['', '{ "server": { "host": "127.0.0.1", "port": 8002 }, "auth": { "api_key": "sk-half', 'null', '[]', '"sk-made-up"', '{}', '{"server": null}', '{"server": "127.0.0.1:8002"}'])('it holds %j', async (text) => {
    await write(text);
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level));
    expect(readOmlx(home)).toBeNull();
    // nothing of what it holds is said anywhere, and it stays as it was
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(await readFile(file(), 'utf8')).toBe(text);
  });

  test.each(['8.8.8.8', 'example.com', 'fd00::1', 'example.com/x', '127.0.0.1#', 'me@127.0.0.1', 'a b', '127.0.0.1:9', 12, true])('its host is %j, where TeXforge sends nothing in the open', async (host) => {
    await oMlx({ host, port: 8002 });
    expect(readOmlx(home)).toBeNull();
  });

  test.each([0, -1, 65536, 80.5, 'eight', '', true, {}])('its port is %j', async (port) => {
    await oMlx({ host: '127.0.0.1', port });
    expect(readOmlx(home)).toBeNull();
  });
});
