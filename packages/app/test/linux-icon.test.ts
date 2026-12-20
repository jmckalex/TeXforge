/**
 * Linux: the icon file for windows and Help → About (src/main/linux-icon.ts).
 */
import path from 'node:path';
import { existsSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false } }));

const { linuxIconPath, LINUX_ICON_FILE } = await import('../src/main/linux-icon.ts');
const { LINUX_RESOURCE_ICON } = await import('../packaging/other.ts');

describe('linuxIconPath', () => {
  const at = { resourcesPath: '/opt/TeXforge/resources', mainDir: path.join(__dirname, '..', 'out') };
  it("packaged: resources/icon.png, the file packaging writes; development: build-resources' drawing", () => {
    expect(LINUX_ICON_FILE).toBe(LINUX_RESOURCE_ICON);
    expect(linuxIconPath({ platform: 'linux', packaged: true, ...at, exists: () => true })).toBe('/opt/TeXforge/resources/icon.png');
    const dev = linuxIconPath({ platform: 'linux', packaged: false, ...at });
    expect(dev).toBe(path.join(__dirname, '..', 'build-resources', 'icon.png'));
    expect(existsSync(dev!)).toBe(true);
  });
  it('none when the file is missing, and none off Linux', () => {
    expect(linuxIconPath({ platform: 'linux', packaged: true, ...at, exists: () => false })).toBeNull();
    for (const platform of ['darwin', 'win32'] as const) expect(linuxIconPath({ platform, packaged: true, ...at, exists: () => true })).toBeNull();
  });
});
