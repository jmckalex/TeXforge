/**
 * Insert → Commutative Diagram…'s templates (docs/24 §5): the working copy a new diagram's window
 * starts with. Only the name crosses from the project window (shared/picture-api.ts
 * `DIAGRAM_TEMPLATES`); the texts are here. The pullback's corner is amssymb's `\lrcorner`, which
 * Apply loads with tikz-cd when the paper has neither (packages/tikz `packagesNeeded`).
 */

import type { DiagramTemplate } from '../shared/picture-api.ts';

export const DIAGRAM_TEMPLATE_TEXT: Readonly<Record<DiagramTemplate, string>> = {
  square: ['\\begin{tikzcd}', '  A \\arrow[r] \\arrow[d] & B \\arrow[d] \\\\', '  C \\arrow[r] & D', '\\end{tikzcd}'].join('\n'),
  triangle: ['\\begin{tikzcd}', '  A \\arrow[r] \\arrow[dr] & B \\arrow[d] \\\\', '  & C', '\\end{tikzcd}'].join('\n'),
  pullback: ['\\begin{tikzcd}', '  P \\arrow[r] \\arrow[d] \\arrow[dr, phantom, "\\lrcorner", very near start] & B \\arrow[d] \\\\', '  A \\arrow[r] & C', '\\end{tikzcd}'].join('\n'),
  'exact-sequence': ['\\begin{tikzcd}', '  0 \\arrow[r] & A \\arrow[r] & B \\arrow[r] & C \\arrow[r] & 0', '\\end{tikzcd}'].join('\n'),
  'two-cell': ['\\begin{tikzcd}', '  A \\arrow[r, bend left=50, "f", ""{name=U, below}] \\arrow[r, bend right=50, "g"\', ""{name=D}] & B', '  \\arrow[Rightarrow, from=U, to=D, "\\alpha"]', '\\end{tikzcd}'].join('\n'),
};
