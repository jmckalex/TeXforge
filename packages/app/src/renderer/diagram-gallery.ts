/**
 * Insert → Commutative Diagram…'s gallery (docs/24 §5): the templates, each a button with a small
 * drawing of it. The choice opens a picture window on a new diagram at the cursor, its working copy
 * the template (shared/picture-api.ts `DIAGRAM_TEMPLATES`; the texts are the picture window's,
 * picture/diagram-templates.ts). Nothing is in the paper until Apply.
 */

import { DIAGRAM_TEMPLATES, type DiagramTemplate } from '../shared/picture-api.ts';
import { h } from './dom.ts';
import './diagram-gallery.css';

const SVG = 'http://www.w3.org/2000/svg';

/** Each template's name, what it is, and its drawing: places (x, y, letter) and arrows between them (`bend` in degrees, `double`, `dashed`). */
interface Sketch {
  label: string;
  detail: string;
  places: Array<[number, number, string]>;
  arrows: Array<{ from: number; to: number; bend?: number; double?: boolean; phantom?: string }>;
}

export const DIAGRAM_SKETCHES: Readonly<Record<DiagramTemplate, Sketch>> = {
  square: {
    label: 'Square',
    detail: 'Four objects, four arrows',
    places: [[12, 10, 'A'], [52, 10, 'B'], [12, 40, 'C'], [52, 40, 'D']],
    arrows: [{ from: 0, to: 1 }, { from: 0, to: 2 }, { from: 1, to: 3 }, { from: 2, to: 3 }],
  },
  triangle: {
    label: 'Triangle',
    detail: 'Three objects; one arrow the diagonal',
    places: [[12, 10, 'A'], [52, 10, 'B'], [52, 40, 'C']],
    arrows: [{ from: 0, to: 1 }, { from: 0, to: 2 }, { from: 1, to: 2 }],
  },
  pullback: {
    label: 'Pullback',
    detail: 'A square with the pullback’s corner (\\lrcorner, amssymb’s)',
    places: [[12, 10, 'P'], [52, 10, 'B'], [12, 40, 'A'], [52, 40, 'C']],
    arrows: [{ from: 0, to: 1 }, { from: 0, to: 2 }, { from: 1, to: 3 }, { from: 2, to: 3 }, { from: 0, to: 3, phantom: '⌟' }],
  },
  'exact-sequence': {
    label: 'Exact sequence',
    detail: '0 → A → B → C → 0 on one row',
    places: [[4, 25, '0'], [18, 25, 'A'], [32, 25, 'B'], [46, 25, 'C'], [60, 25, '0']],
    arrows: [{ from: 0, to: 1 }, { from: 1, to: 2 }, { from: 2, to: 3 }, { from: 3, to: 4 }],
  },
  'two-cell': {
    label: '2-cell',
    detail: 'Two parallel arrows bent apart, a double arrow between them (α)',
    places: [[12, 25, 'A'], [52, 25, 'B']],
    arrows: [{ from: 0, to: 1, bend: 45 }, { from: 0, to: 1, bend: -45 }],
  },
};

/** A template's drawing: letters at its places, lines between them stopping short of the letters. */
function drawing(k: DiagramTemplate): SVGSVGElement {
  const sk = DIAGRAM_SKETCHES[k];
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 64 50');
  svg.setAttribute('class', 'cd-gallery-pic');
  svg.setAttribute('aria-hidden', 'true');
  const el = (tag: string, attrs: Record<string, string | number>): SVGElement => {
    const e = document.createElementNS(SVG, tag);
    for (const [a, v] of Object.entries(attrs)) e.setAttribute(a, String(v));
    svg.append(e);
    return e;
  };
  for (const a of sk.arrows) {
    const [x1, y1] = sk.places[a.from]!;
    const [x2, y2] = sk.places[a.to]!;
    if (a.phantom) {
      const t = el('text', { x: x1 + (x2 - x1) * 0.25, y: y1 + (y2 - y1) * 0.25 + 3, class: 'cd-gallery-mark' });
      t.textContent = a.phantom;
      continue;
    }
    const len = Math.hypot(x2 - x1, y2 - y1);
    const ux = (x2 - x1) / len;
    const uy = (y2 - y1) / len;
    const pad = 5;
    const sx = x1 + ux * pad;
    const sy = y1 + uy * pad;
    const ex = x2 - ux * pad;
    const ey = y2 - uy * pad;
    if (a.bend) {
      // the control point off the middle, to the arrow's left for a positive bend (y is downwards here)
      const off = (len / 2) * Math.tan((a.bend * Math.PI) / 360) * 2;
      const mx = (sx + ex) / 2 + uy * off;
      const my = (sy + ey) / 2 - ux * off;
      el('path', { d: `M${sx} ${sy}Q${mx} ${my} ${ex} ${ey}`, class: 'cd-gallery-arrow' });
    } else el('path', { d: `M${sx} ${sy}L${ex} ${ey}`, class: 'cd-gallery-arrow' });
    // the head: two short strokes back from the end
    const back = (deg: number): string => {
      const r = (deg * Math.PI) / 180;
      const bx = -(ux * Math.cos(r) - uy * Math.sin(r)) * 3.2;
      const by = -(ux * Math.sin(r) + uy * Math.cos(r)) * 3.2;
      return `M${ex} ${ey}l${bx.toFixed(2)} ${by.toFixed(2)}`;
    };
    if (!a.bend) el('path', { d: `${back(35)}${back(-35)}`, class: 'cd-gallery-arrow' });
  }
  if (k === 'two-cell') {
    el('path', { d: 'M31 18.5v12.5M33 18.5v12.5', class: 'cd-gallery-arrow' });
    el('path', { d: 'M29.2 28.5L32 32.5L34.8 28.5', class: 'cd-gallery-arrow' });
  }
  for (const [x, y, letter] of sk.places) {
    const t = el('text', { x, y: y + 3.5, class: 'cd-gallery-letter' });
    t.textContent = letter;
  }
  return svg;
}

/** The gallery: `onPick` gets the template chosen (a click, or Return on a button). */
export function diagramGallery(onPick: (template: DiagramTemplate) => void): HTMLElement {
  let picked = false;
  const pick = (k: DiagramTemplate): void => {
    if (picked) return;
    picked = true;
    onPick(k);
  };
  const buttons = DIAGRAM_TEMPLATES.map((k) => {
    const sk = DIAGRAM_SKETCHES[k];
    const b = h('button', { type: 'button', class: 'cd-gallery-item', title: sk.detail, 'data-testid': `diagram-template-${k}` }, drawing(k), h('span', {}, sk.label));
    b.addEventListener('click', () => pick(k));
    return b;
  });
  return h(
    'div',
    { class: 'cd-gallery', 'data-testid': 'diagram-gallery' },
    h('div', { class: 'cd-gallery-items', role: 'group', 'aria-label': 'Templates' }, ...buttons),
    h('div', { class: 'cd-gallery-note' }, 'A new tikz-cd diagram in a picture window. Apply puts it at the cursor, in \\[ … \\] in text, and adds \\usepackage{tikz-cd} if the paper lacks it.'),
  );
}
