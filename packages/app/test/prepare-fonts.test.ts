import { describe, expect, it } from 'vitest';
import { PREPARE_FONTS_DELAY_MS, fontPreparation } from '../src/core/prepare-fonts.ts';

describe('XeTeX’s font list, prepared by the core after it starts', () => {
  it('is on by default, after the default delay', () => {
    expect(fontPreparation({})).toEqual({ delayMs: PREPARE_FONTS_DELAY_MS });
  });
  it('can be turned off', () => {
    expect(fontPreparation({ TEXFORGE_PREPARE_FONTS: '0' })).toBeNull();
  });
  it('is off in the tests (headless) unless asked for', () => {
    expect(fontPreparation({ TEXFORGE_HEADLESS: '1' })).toBeNull();
    expect(fontPreparation({ TEXFORGE_HEADLESS: '1', TEXFORGE_PREPARE_FONTS: '1', TEXFORGE_PREPARE_FONTS_MS: '200' })).toEqual({ delayMs: 200 });
  });
  it('takes its delay from the environment, falling back to the default on nonsense', () => {
    expect(fontPreparation({ TEXFORGE_PREPARE_FONTS_MS: '0' })).toEqual({ delayMs: 0 });
    expect(fontPreparation({ TEXFORGE_PREPARE_FONTS_MS: '' })).toEqual({ delayMs: PREPARE_FONTS_DELAY_MS });
    expect(fontPreparation({ TEXFORGE_PREPARE_FONTS_MS: 'soon' })).toEqual({ delayMs: PREPARE_FONTS_DELAY_MS });
    expect(fontPreparation({ TEXFORGE_PREPARE_FONTS_MS: '-5' })).toEqual({ delayMs: PREPARE_FONTS_DELAY_MS });
  });
});
