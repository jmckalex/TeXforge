/**
 * The AI server's address (main/ai/address.ts): what is pasted from elsewhere is made usable,
 * and plain http goes only to this Mac, private networks and Tailscale.
 */

import { describe, expect, test } from 'vitest';

import { checkAddress, isThisMac, placeOf } from '../src/main/ai/address.ts';

describe('an address that works', () => {
  test.each([
    ['http://127.0.0.1:8002/v1', 'http://127.0.0.1:8002/v1'],
    ['  http://127.0.0.1:8002  ', 'http://127.0.0.1:8002/v1'],
    ['http://127.0.0.1:8002/', 'http://127.0.0.1:8002/v1'],
    ['http://127.0.0.1:8002/v1/', 'http://127.0.0.1:8002/v1'],
    ['http://127.0.0.1:8002/v1/chat/completions', 'http://127.0.0.1:8002/v1'],
    ['http://127.0.0.1:8002/v1/models/', 'http://127.0.0.1:8002/v1'],
    ['http://127.0.0.1:8002/models', 'http://127.0.0.1:8002/v1'],
    ['HTTP://LocalHost:1234/v1', 'http://localhost:1234/v1'],
    ['https://api.openai.com/v1', 'https://api.openai.com/v1'],
    ['https://example.com/openai/v1/', 'https://example.com/openai/v1'],
    ['https://example.com:443/api', 'https://example.com/api'],
    ['https://8.8.8.8', 'https://8.8.8.8/v1'],
  ])('%s', (text, address) => {
    expect(checkAddress(text)).toEqual({ ok: true, address });
  });

  test.each([
    'localhost', '127.0.0.1', '127.255.0.9', '[::1]', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.10',
    '100.64.0.1', '100.127.255.254', 'mac.local', 'mac.local.', 'studio.tail1234.ts.net',
  ])('http is allowed to %s', (host) => {
    expect(checkAddress(`http://${host}:8002/v1`)).toEqual({ ok: true, address: `http://${host}:8002/v1` });
  });
});

describe('an address that is refused', () => {
  test.each([
    'example.com', '8.8.8.8', '11.0.0.1', '172.15.0.1', '172.32.0.1', '192.169.0.1', '100.63.0.1', '100.128.0.1', '0.0.0.0',
    '10.example.com', '127.0.0.1.example.com', 'localhost.example.com', 'mac.local.example.com', 'ts.net.example.com', '[fd00::1]',
  ])('http to %s', (host) => {
    const r = checkAddress(`http://${host}/v1`);
    expect(r).toEqual({ ok: false, message: `Use https:// for ${host}: plain http:// is only for this Mac, private networks and Tailscale.` });
  });

  test.each([
    ['', /^Enter the server’s address/],
    ['   ', /^Enter the server’s address/],
    ['not an address', /is not a server address/],
    ['127.0.0.1:8002', /is not a server address/],
    ['localhost:8002/v1', /must begin with http:\/\/ or https:\/\//],
    ['ftp://127.0.0.1/v1', /must begin with http:\/\/ or https:\/\//],
    ['https://me@example.com/v1', /user name and password/],
    ['https://me:secret@example.com/v1', /user name and password/],
    ['https://example.com/v1?key=secret', /from \? or #/],
    ['https://example.com/v1#part', /from \? or #/],
    ['https://example.com/v1?', /from \? or #/],
  ])('%j', (text, message) => {
    const r = checkAddress(text);
    expect(r.ok ? r.address : r.message).toMatch(message);
    // one sentence for the user, which repeats no secret from the address
    expect(r.ok ? '' : r.message).toMatch(/^[^]*\.$/);
    expect(r.ok ? '' : r.message).not.toMatch(/\. [A-Z]|secret/);
  });
});

test('this Mac’s own addresses', () => {
  expect(['localhost', '127.0.0.1', '127.9.9.9', '[::1]'].every(isThisMac)).toBe(true);
  expect(['mac.local', '10.0.0.1', '100.64.0.1', 'localhost.example.com', '127.example.com'].some(isThisMac)).toBe(false);
});

test.each([
  ['http://127.0.0.1:8002/v1', 'On this Mac'],
  ['http://localhost:1234/v1', 'On this Mac'],
  ['http://localhost.:1234/v1', 'On this Mac'],
  ['http://[::1]:8002/v1', 'On this Mac'],
  ['https://api.example.com/v1', 'api.example.com'],
  ['http://studio.local:8002/v1', 'studio.local'],
  ['http://100.64.0.1:8002/v1', '100.64.0.1'],
  ['', ''],
  ['not an address', ''],
])('where the text of %j goes: %j', (address, place) => {
  expect(placeOf(address)).toBe(place);
});
