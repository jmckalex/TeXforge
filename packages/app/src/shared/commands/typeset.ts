/**
 * Typeset → Engine (shared/engine-menu.ts): one radio item per choice for the document the window
 * typesets, *Automatic* first, then the LaTeX engines, then the plain TeX ones, then ConTeXt. Each writes the
 * document's entry in `.texforge.toml`'s `[engines]` (or takes it out), in main (main/commands.ts).
 * No default keys: they can be given one in settings.json's `"keys"`.
 */

import { ENGINE_CHOICES, type EngineMenuChoice } from '../engine-menu.ts';
import { ENGINE_LABELS } from '../standalone.ts';
import type { Command } from './types.ts';

const PLAIN: ReadonlySet<EngineMenuChoice> = new Set(['pdftex', 'luatex', 'xetex']);

export const engineCommandId = (choice: EngineMenuChoice): string => `typeset.engine-${choice}`;

export const TYPESET_COMMANDS: Command[] = ENGINE_CHOICES.map(
  (e): Command => ({
    id: engineCommandId(e),
    title: e === 'automatic' ? 'Automatic' : ENGINE_LABELS[e],
    run: 'main',
    menu: { menu: 'Typeset', submenu: 'Engine', group: e === 'automatic' ? 'automatic' : PLAIN.has(e) ? 'plain' : e === 'context' ? 'context' : 'latex' },
    engine: e,
    detail:
      e === 'automatic'
        ? 'This document without an engine of its own in .texforge.toml: the project’s engine, a % !TeX program line, or what the document needs'
        : `This document typeset with ${ENGINE_LABELS[e]}, written under [engines] in .texforge.toml`,
  }),
);
