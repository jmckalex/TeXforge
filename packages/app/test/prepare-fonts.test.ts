import { describe, expect, it } from 'vitest';
import { PREPARE_DELAY_MS, preparation } from '../src/core/prepare-fonts.ts';

describe('what each engine needs once, prepared by the core after it starts', () => {
  it('is on by default, after the default delay', () => {
    expect(preparation({})).toEqual({ delayMs: PREPARE_DELAY_MS });
  });
  it('can be turned off, by its name or its earlier one', () => {
    expect(preparation({ TEXFORGE_PREPARE: '0' })).toBeNull();
    expect(preparation({ TEXFORGE_PREPARE_FONTS: '0' })).toBeNull();
  });
  it('is off in the tests (headless) unless asked for', () => {
    expect(preparation({ TEXFORGE_HEADLESS: '1' })).toBeNull();
    expect(preparation({ TEXFORGE_HEADLESS: '1', TEXFORGE_PREPARE: '1', TEXFORGE_PREPARE_MS: '200' })).toEqual({ delayMs: 200 });
    expect(preparation({ TEXFORGE_HEADLESS: '1', TEXFORGE_PREPARE_FONTS: '1', TEXFORGE_PREPARE_FONTS_MS: '200' })).toEqual({ delayMs: 200 });
  });
  it('takes its delay from the environment, falling back to the default on nonsense', () => {
    expect(preparation({ TEXFORGE_PREPARE_MS: '0' })).toEqual({ delayMs: 0 });
    expect(preparation({ TEXFORGE_PREPARE_MS: '5000' })).toEqual({ delayMs: 5000 });
    expect(preparation({ TEXFORGE_PREPARE_MS: '' })).toEqual({ delayMs: PREPARE_DELAY_MS });
    expect(preparation({ TEXFORGE_PREPARE_MS: 'soon' })).toEqual({ delayMs: PREPARE_DELAY_MS });
    expect(preparation({ TEXFORGE_PREPARE_MS: '-5' })).toEqual({ delayMs: PREPARE_DELAY_MS });
  });
  it('takes the longest wait for a quiet computer from the environment', () => {
    expect(preparation({ TEXFORGE_PREPARE_WAIT_MS: '1000' })).toEqual({ delayMs: PREPARE_DELAY_MS, maxWaitMs: 1000 });
    expect(preparation({ TEXFORGE_PREPARE_WAIT_MS: 'never' })).toEqual({ delayMs: PREPARE_DELAY_MS });
  });
});
