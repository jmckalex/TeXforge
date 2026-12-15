/**
 * A compile-time check, nothing at run time: the window's API (`window.texforge`) is what the
 * editor's assistance expects of it (packages/editor/src/assist/index.ts, `AssistApi`), so that
 * the pane can take it as it is (panes-config.ts passes `window.texforge`).
 */

import type { AssistApi } from '@texforge/editor';
import type { TexforgeApi } from '../shared/api.ts';

export function assistApiOf(api: TexforgeApi): AssistApi {
  return api;
}
