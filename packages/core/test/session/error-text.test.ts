/**
 * errorText: words for what a session or a tool throws (session.ts `#crash` and the converters).
 */
import { describe, expect, it } from 'vitest';
import { errorText } from '../../src/session/error-text.ts';

describe('errorText', () => {
  it("names Emscripten's ErrnoError (not an Error) by its name and errno, never [object Object]", () => {
    class ErrnoError {
      name = 'ErrnoError';
      errno: number;
      constructor(errno: number) {
        this.errno = errno;
      }
    }
    expect(errorText(new ErrnoError(44))).toBe('ErrnoError (errno 44, ENOENT)');
    expect(errorText(new ErrnoError(9999))).toBe('ErrnoError (errno 9999)');
    expect(errorText(new ErrnoError(44))).not.toContain('[object Object]');
  });

  it('an Error: its stack, or its message', () => {
    const e = new Error('boom');
    expect(errorText(e)).toBe(e.stack);
    expect(errorText(e, { stack: false })).toBe('boom');
  });

  it('other values: a message, JSON, or what String gives', () => {
    expect(errorText({ name: 'Cancelled', message: 'the request was withdrawn' })).toBe('Cancelled: the request was withdrawn');
    expect(errorText({ code: 7 })).toBe('{"code":7}');
    expect(errorText('plain')).toBe('plain');
    expect(errorText(42)).toBe('42');
    expect(errorText(null)).toBe('null');
    class Quiet {}
    expect(errorText(new Quiet())).toBe('a Quiet with nothing to say');
  });
});
