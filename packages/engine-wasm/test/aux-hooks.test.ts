/**
 * Patches 0018 (inject) and 0019 (uses) on tfpdftex: docs/04 §2.5, §2.6; the cases are in
 * aux-hooks-cases.ts. An engine without the patches (older builds) fails these tests clearly:
 * `inject` and `takeUses` throw.
 */
import { describe } from 'vitest';
import { defineAuxHookTests } from './aux-hooks-cases.ts';
import { haveEngine, haveReference } from './helpers.ts';

describe.skipIf(!haveEngine || !haveReference)('0018 inject and 0019 uses (pdfTeX)', () => {
  defineAuxHookTests('pdftex', 120_000);
});
