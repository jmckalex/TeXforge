// The memory limit on the sessions all windows keep (main/session-memory.ts, docs/11 §2 "Memory").

import { describe, expect, it } from 'vitest';

import { BUDGET_MAX, BUDGET_MIN, overBudget, sessionBudget, type KeptSession } from '../src/main/session-memory.ts';

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

describe('sessionBudget', () => {
  it('is a quarter of the machine’s memory, at least 1 GiB and at most 8 GiB', () => {
    expect(sessionBudget(16 * GiB, {})).toBe(4 * GiB);
    expect(sessionBudget(8 * GiB, {})).toBe(2 * GiB);
    expect(sessionBudget(2 * GiB, {})).toBe(BUDGET_MIN);
    expect(sessionBudget(64 * GiB, {})).toBe(BUDGET_MAX);
    expect(BUDGET_MIN).toBe(GiB);
    expect(BUDGET_MAX).toBe(8 * GiB);
  });

  it('TEXFORGE_SESSION_BUDGET_MB sets it; anything else in it is ignored', () => {
    expect(sessionBudget(16 * GiB, { TEXFORGE_SESSION_BUDGET_MB: '300' })).toBe(300 * MiB);
    expect(sessionBudget(16 * GiB, { TEXFORGE_SESSION_BUDGET_MB: '0' })).toBe(0);
    expect(sessionBudget(16 * GiB, { TEXFORGE_SESSION_BUDGET_MB: 'lots' })).toBe(4 * GiB);
    expect(sessionBudget(16 * GiB, { TEXFORGE_SESSION_BUDGET_MB: '-1' })).toBe(4 * GiB);
  });
});

let nextId = 1;
const s = (window: number, slot: number, mb: number, shownAt: number, shown = false): KeptSession => ({ id: nextId++, window, slot, bytes: mb * MiB, shown, shownAt });

describe('overBudget', () => {
  it('lets nothing go within the budget', () => {
    expect(overBudget([s(1, 0, 900, 5, true), s(1, 1, 300, 4)], 1200 * MiB)).toEqual([]);
  });

  it('lets hidden sessions go, least recently shown first across windows, until the total is within', () => {
    const shownA = s(1, 0, 900, 9, true);
    const shownB = s(2, 0, 300, 8, true);
    const old = s(1, 1, 300, 2);
    const older = s(2, 1, 200, 1);
    const recent = s(1, 2, 900, 7);
    // 2600 MB against 2000: the two oldest free 500, not enough; then the recent one
    expect(overBudget([shownA, shownB, old, older, recent], 2000 * MiB).map((x) => x.id)).toEqual([older.id, old.id, recent.id]);
    // against 2300: the two oldest are enough
    expect(overBudget([shownA, shownB, old, older, recent], 2300 * MiB).map((x) => x.id)).toEqual([older.id, old.id]);
  });

  it('never lets a shown session go, even when the shown ones alone are over', () => {
    const shown = [s(1, 0, 900, 3, true), s(2, 3, 900, 2, true)];
    const hidden = s(1, 1, 100, 1);
    expect(overBudget([...shown, hidden], 1000 * MiB)).toEqual([hidden]);
    expect(overBudget(shown, 1000 * MiB)).toEqual([]);
  });

  it('keeps a session that holds nothing yet: losing it frees nothing', () => {
    const empty = s(1, 1, 0, 1);
    const full = s(1, 2, 400, 2);
    expect(overBudget([s(1, 0, 900, 3, true), empty, full], 1000 * MiB)).toEqual([full]);
  });
});
