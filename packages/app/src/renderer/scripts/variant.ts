import type { QuickJSSyncVariant } from 'quickjs-emscripten-core';

/** QuickJS's variant as an ES module gives it (the bundle), or under a CommonJS wrapper (its typings, Node). */
export function syncVariant(m: unknown): QuickJSSyncVariant {
  return ((m as { default?: unknown }).default ?? m) as QuickJSSyncVariant;
}
