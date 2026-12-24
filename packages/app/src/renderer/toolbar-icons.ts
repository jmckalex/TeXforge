/**
 * The toolbar's icons (docs/11 §5a): drawn for TeXforge (16 × 16, `currentColor`), so under the
 * project's own licence (AGPL-3.0-or-later). Inline SVG made with createElementNS: no icon font,
 * nothing from the network. Letters are SVG text in the interface's own fonts.
 *
 * To add an icon: a name and its shapes below.
 */

type Shape =
  | { path: string; fill?: boolean; width?: number }
  | { rect: [number, number, number, number]; fill?: boolean; r?: number }
  | { circle: [number, number, number]; fill?: boolean }
  | { text: string; x?: number; y?: number; size?: number; weight?: number; italic?: boolean; family?: 'serif' | 'mono' | 'ui' | 'math' };

const ICONS: Record<string, Shape[]> = {
  bold: [{ text: 'B', weight: 800, size: 14, family: 'ui' }],
  italic: [{ text: 'I', italic: true, size: 14, family: 'serif', weight: 500 }],
  emph: [{ text: 'E', italic: true, size: 13, family: 'serif', weight: 500 }, { path: 'M3 14.5h10', width: 1.2 }],
  typewriter: [{ text: 'T', size: 13, family: 'mono', weight: 500 }],
  heading: [{ text: '§', size: 14, family: 'serif', weight: 500 }],
  'inline-math': [{ text: '$x$', size: 9, family: 'mono', weight: 500 }],
  'display-math': [{ rect: [2, 3, 12, 10], r: 1.5 }, { text: 'x²', size: 8, family: 'serif', y: 11 }],
  equation: [{ text: '(1)', size: 9.5, family: 'serif', weight: 500 }],
  sigma: [{ text: 'Σ', size: 14, family: 'serif', weight: 500 }],
  sqrt: [{ path: 'M1.5 9l2-1 2.5 5 3-11h5.5', width: 1.3 }],
  itemize: [
    { circle: [3, 4, 1.3], fill: true },
    { circle: [3, 8, 1.3], fill: true },
    { circle: [3, 12, 1.3], fill: true },
    { path: 'M6.5 4h7.5M6.5 8h7.5M6.5 12h7.5', width: 1.3 },
  ],
  enumerate: [{ text: '1', x: 3, y: 6.5, size: 6, family: 'ui', weight: 700 }, { text: '2', x: 3, y: 13.5, size: 6, family: 'ui', weight: 700 }, { path: 'M6.5 4.5h7.5M6.5 11.5h7.5', width: 1.3 }],
  environment: [{ path: 'M5.5 2.5c-2 0-2 1-2 2.5v1.5c0 1-.5 1.5-1.5 1.5 1 0 1.5.5 1.5 1.5V11c0 1.5 0 2.5 2 2.5M10.5 2.5c2 0 2 1 2 2.5v1.5c0 1 .5 1.5 1.5 1.5-1 0-1.5.5-1.5 1.5V11c0 1.5 0 2.5-2 2.5', width: 1.2 }],
  figure: [{ rect: [1.5, 2.5, 13, 11], r: 1.5 }, { circle: [5.5, 6, 1.4], fill: true }, { path: 'M2 12l4-3.5 3 2.5 2.5-2 3 3', width: 1.2 }],
  table: [{ rect: [1.5, 2.5, 13, 11], r: 1 }, { path: 'M1.5 6h13M1.5 9.5h13M6 2.5v11M10.5 2.5v11', width: 1 }],
  // a book standing open at its spine, lines of text on the right page
  bibliography: [{ path: 'M8 4c-1.5-1.3-3.7-1.6-6-1.3v9.6c2.3-.3 4.5 0 6 1.3 1.5-1.3 3.7-1.6 6-1.3V2.7c-2.3-.3-4.5 0-6 1.3zM8 4v9.6', width: 1.2 }, { path: 'M9.8 6.2h2.6M9.8 8.4h2.6', width: 1 }],
  references: [{ path: 'M6.5 9.5l3-3M7 4.5l1.3-1.3a2.6 2.6 0 0 1 3.7 3.7L10.7 8.2M9 11.5l-1.3 1.3a2.6 2.6 0 0 1-3.7-3.7L5.3 7.8', width: 1.3 }],
  log: [{ path: 'M3.5 1.5h6l3 3v10h-9z', width: 1.2 }, { path: 'M5.5 7h5M5.5 9.5h5M5.5 12h3', width: 1.1 }],
  export: [{ path: 'M8 10V2M5 4.5L8 1.5l3 3', width: 1.3 }, { path: 'M3 7.5v6h10v-6', width: 1.3 }],
  more: [{ circle: [3.5, 8, 1.3], fill: true }, { circle: [8, 8, 1.3], fill: true }, { circle: [12.5, 8, 1.3], fill: true }],
  caret: [{ path: 'M4.5 6.5L8 10l3.5-3.5', width: 1.4 }],
  text: [{ text: 'Aa', size: 10.5, family: 'serif', weight: 500 }],
  close: [{ path: 'M4 4l8 8M12 4l-8 8', width: 1.4 }],
  // a favorite (the AI side bar's model menu fills it, ai.css)
  star: [{ path: 'M8 2L9.6 6.3 14.2 6.5 10.6 9.35 11.8 13.75 8 11.25 4.2 13.75 5.4 9.35 1.8 6.5 6.4 6.3z', width: 1.2 }],
};

const NS = 'http://www.w3.org/2000/svg';
const FAMILY = { serif: "'Times New Roman', Times, serif", mono: 'ui-monospace, Menlo, monospace', ui: 'system-ui, -apple-system, sans-serif', math: "'STIX Two Math', 'Latin Modern Math', serif" };

export function hasIcon(name: string): boolean {
  return name in ICONS;
}

/** An icon as an SVG element (a blank square for an unknown name). */
export function icon(name: string, size = 16): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.classList.add('tb-icon');
  for (const s of ICONS[name] ?? []) {
    let el: SVGElement;
    if ('path' in s) {
      el = document.createElementNS(NS, 'path');
      el.setAttribute('d', s.path);
      el.setAttribute('stroke-width', String(s.width ?? 1.3));
    } else if ('rect' in s) {
      el = document.createElementNS(NS, 'rect');
      const [x, y, w, h] = s.rect;
      el.setAttribute('x', String(x));
      el.setAttribute('y', String(y));
      el.setAttribute('width', String(w));
      el.setAttribute('height', String(h));
      if (s.r) el.setAttribute('rx', String(s.r));
      el.setAttribute('stroke-width', '1.2');
    } else if ('circle' in s) {
      el = document.createElementNS(NS, 'circle');
      el.setAttribute('cx', String(s.circle[0]));
      el.setAttribute('cy', String(s.circle[1]));
      el.setAttribute('r', String(s.circle[2]));
    } else {
      el = document.createElementNS(NS, 'text');
      el.textContent = s.text;
      el.setAttribute('x', String(s.x ?? 8));
      el.setAttribute('y', String(s.y ?? 12.5));
      el.setAttribute('text-anchor', 'middle');
      el.setAttribute('font-size', String(s.size ?? 12));
      el.setAttribute('font-family', FAMILY[s.family ?? 'ui']);
      if (s.weight) el.setAttribute('font-weight', String(s.weight));
      if (s.italic) el.setAttribute('font-style', 'italic');
      el.setAttribute('fill', 'currentColor');
      el.setAttribute('stroke', 'none');
      svg.append(el);
      continue;
    }
    const filled = 'fill' in s && s.fill;
    el.setAttribute('fill', filled ? 'currentColor' : 'none');
    el.setAttribute('stroke', filled ? 'none' : 'currentColor');
    el.setAttribute('stroke-linecap', 'round');
    el.setAttribute('stroke-linejoin', 'round');
    svg.append(el);
  }
  return svg;
}
