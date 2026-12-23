/**
 * Regular polygons and stars as paths (docs/22 §5, "Polygon, star"; §8 stage 6), apart from stage 5's
 * node shapes (`regular polygon`, `star` of `shapes.geometric`): the TikZ a tool writes for one
 * drawn by its centre, radius, number of sides or points, and rotation. A plain path of absolute
 * points, `(x,y) -- (x,y) -- … -- cycle`, with no `\foreach` and no computation, so that every
 * corner stays a handle and the whole moves as any path does.
 */

export interface PolygonSpec {
  /** The centre, in the picture's numbers (bare: TikZ's x and y vectors; else in `unit`). */
  centre: readonly [number, number];
  /** The distance from the centre to a corner, in the same numbers. */
  radius: number;
  /** 3 or more. */
  sides: number;
  /** The direction of the first corner, in degrees (90: a corner at the top, the default). */
  rotation?: number;
  /** '' (bare numbers, the default) or a unit (`cm`, `mm`, `pt`). */
  unit?: string;
  /** Decimals to write (default: two bare or in centimetres, one in millimetres or points, as §2.2 does). */
  decimals?: number;
}

export interface StarSpec {
  centre: readonly [number, number];
  /** The outer corners' distance from the centre. */
  radius: number;
  /** The inner corners' distance (default: radius / 1.5, as TikZ's `star point ratio`). */
  inner?: number;
  /** 2 or more. */
  points: number;
  rotation?: number;
  unit?: string;
  decimals?: number;
}

const decimalsOf = (unit: string): number => (unit === '' || unit === 'cm' || unit === 'in' ? 2 : 1);

function num(v: number, d: number): string {
  const s = v.toFixed(d).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

/** Corners round a centre, the first at `rotation`, alternately at the radii given. */
function corners(centre: readonly [number, number], radii: readonly number[], n: number, rotation: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let k = 0; k < n; k++) {
    const t = ((rotation + (360 * k) / n) * Math.PI) / 180;
    const r = radii[k % radii.length]!;
    out.push([centre[0] + r * Math.cos(t), centre[1] + r * Math.sin(t)]);
  }
  return out;
}

function path(points: Array<[number, number]>, unit: string, d: number): string {
  return points.map(([x, y]) => `(${num(x, d)}${unit},${num(y, d)}${unit})`).join(' -- ') + ' -- cycle';
}

/** A regular polygon's path: `(x,y) -- … -- cycle`. Null for fewer than 3 sides or a radius not above 0. */
export function polygonPath(s: PolygonSpec): string | null {
  if (!Number.isInteger(s.sides) || s.sides < 3 || !(s.radius > 0)) return null;
  const unit = s.unit ?? '';
  return path(corners(s.centre, [s.radius], s.sides, s.rotation ?? 90), unit, s.decimals ?? decimalsOf(unit));
}

/** A star's path: outer and inner corners in turn, `(x,y) -- … -- cycle`. Null for fewer than 2 points or radii not above 0. */
export function starPath(s: StarSpec): string | null {
  const inner = s.inner ?? s.radius / 1.5;
  if (!Number.isInteger(s.points) || s.points < 2 || !(s.radius > 0) || !(inner > 0)) return null;
  const unit = s.unit ?? '';
  return path(corners(s.centre, [s.radius, inner], 2 * s.points, s.rotation ?? 90), unit, s.decimals ?? decimalsOf(unit));
}

/** A statement for a polygon or star path: `\draw[options] path;` (`command` draw by default). */
export function shapeStatement(pathText: string, options = '', command = 'draw'): string {
  return `\\${command}${options ? `[${options}]` : ''} ${pathText};`;
}
