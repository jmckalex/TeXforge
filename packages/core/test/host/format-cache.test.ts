import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FormatCache } from '../../src/host/format.ts';

describe('FormatCache.putFailed', () => {
  it("keeps a failed build's whole log beside the formats, and says where", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texforge-format-cache-'));
    try {
      const cache = new FormatCache(path.join(dir, 'formats'));
      const log = `This is LuaTeX\n${'line\n'.repeat(100)}! Undefined control sequence.\n`;
      const file = cache.putFailed('lualatex', log);
      expect(file).toBe(path.join(dir, 'formats', 'failed', 'lualatex.log'));
      expect(fs.readFileSync(file!, 'latin1')).toBe(log);
      expect(cache.failedLog('lualatex')).toBe(log);
      expect(cache.failedLog('pdflatex')).toBeNull();
      // A second failure replaces the first.
      expect(fs.readFileSync(cache.putFailed('lualatex', 'again')!, 'latin1')).toBe('again');
      // Not a format: get() finds nothing under that name.
      expect(cache.get('failed', 'lualatex')).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a folder that cannot be written: null, nothing thrown', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texforge-format-cache-'));
    try {
      const blocker = path.join(dir, 'formats');
      fs.writeFileSync(blocker, 'a file where the folder should be');
      expect(new FormatCache(blocker).putFailed('lualatex', 'log')).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
