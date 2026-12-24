/**
 * The check of an edit of a tikz-cd diagram against TeX (docs/24 §3.9): the run after the edit must
 * draw the same graph (each arrow by the text boxes of the cells it joins and of its labels: a cell's
 * box stands for its content without reading it), keep every bound pair in its drawing order, and its
 * reading must be confirmed again. The window takes an edit back when it fails; the tests run it on
 * every edit of the corpus.
 */
import type { CapNode, Capture, CapStatement } from './capture.ts';
import type { DiagramMatch } from './cdmatch.ts';
import type { Bound, Place } from './cdedit.ts';

const HELPERS = /^tikzcd@node[ab]$/;
const box = (n: CapNode | undefined): string => (n ? `${n.text.wd.toFixed(2)}/${n.text.ht.toFixed(2)}/${n.text.dp.toFixed(2)}` : '?');

function nodesOf(cap: Capture): Map<string, CapNode> {
  const out = new Map<string, CapNode>();
  const walk = (st: CapStatement): void => {
    for (const n of st.nodes) out.set(n.name, n);
    st.children.forEach(walk);
  };
  for (const s of cap.segments) {
    for (const n of s.nodes) out.set(n.name, n);
    s.statements.forEach(walk);
  }
  return out;
}

/** A cell's text box in a run, as the graph writes it (`?` when the run has no node there). */
export function cellBox(cap: Capture, p: Place): string {
  const grid = cap.grids.find((g) => !g.nested);
  if (!grid) return '?';
  return box(nodesOf(cap).get(`${grid.name}-${p.row}-${p.column}`));
}

/** The arrows the run drew, in its drawing order, each as `start -> target [labels]` by text boxes (a name's end by its name). */
export function diagramGraph(cap: Capture): string[] {
  const nodes = nodesOf(cap);
  const grid = cap.grids.find((g) => !g.nested) ?? null;
  const end = (name: string): string => {
    const cell = grid?.cells.find((c) => c.name === name);
    if (cell) {
      // a cell by its own node (`<matrix>-r-c`), whatever name the arrow used for it
      const own = grid!.cells.find((c) => c.row === cell.row && c.column === cell.column && c.name === `${grid!.name}-${c.row}-${c.column}`);
      return box(nodes.get(own?.name ?? name));
    }
    return `name:${name}`;
  };
  return cap.segments
    .flatMap((s) => s.statements)
    .filter((st) => st.arrow && st.depth === 1)
    .map(
      (st) =>
        `${end(st.arrow!.start)} -> ${end(st.arrow!.target)} [${st.nodes
          .filter((n) => !HELPERS.test(n.name))
          .map(box)
          .sort()
          .join(' ')}]`,
    );
}

export interface EditCheck {
  ok: boolean;
  /** Why not, in words. */
  why: string | null;
}

/**
 * An edit checked: `before` and `after` are the checks of the text before and after it. `changed`
 * lists arrows (by index in `before`'s reading order) whose ends the edit meant to change (a retarget,
 * a reverse), `removed` those it meant to take away, `added` how many it draws; everything else must
 * draw as before. `joins` gives, for the changed and added arrows, the cells each must join now (by
 * the cells' boxes in `before`'s run): check 3 of §3.9.
 */
export function checkEdit(
  before: DiagramMatch,
  after: DiagramMatch,
  o: { bound?: Bound; changed?: readonly number[]; removed?: readonly number[]; added?: number; joins?: ReadonlyArray<readonly [Place, Place]> } = {},
): EditCheck {
  if (after.mode !== 'editable') return { ok: false, why: `the diagram is now a block: ${after.why?.text ?? ''}` };
  const shownBefore = before.arrows.filter((a) => a.status !== 'editable').length;
  const shownAfter = after.arrows.filter((a) => a.status !== 'editable').length;
  if (shownAfter > shownBefore) return { ok: false, why: `${shownAfter - shownBefore} more arrows are shown: the reading is not confirmed` };
  const g0 = diagramGraph(before.capture);
  const g1 = diagramGraph(after.capture);
  const ranBefore = before.capture.segments.flatMap((s) => s.statements).filter((st) => st.arrow && st.depth === 1);
  const runIndex = (i: number): number => {
    const st = before.arrows[i]?.statement;
    return st ? ranBefore.indexOf(st) : -1;
  };
  const skip = new Set([...(o.changed ?? []), ...(o.removed ?? [])].map(runIndex).filter((k) => k >= 0));
  const kept = g0.filter((_, k) => !skip.has(k));
  const fresh = (o.changed?.length ?? 0) + (o.added ?? 0);
  if (g1.length !== kept.length + fresh) return { ok: false, why: 'the run draws another number of arrows' };
  // what the run draws besides what it drew before: the changed and added arrows
  const rest = [...g1];
  for (const k of kept) {
    const at = rest.indexOf(k);
    if (at < 0) return { ok: false, why: 'the run draws another graph' };
    rest.splice(at, 1);
  }
  for (const [p, q] of o.joins ?? []) {
    const want = `${cellBox(before.capture, p)} -> ${cellBox(before.capture, q)} [`;
    const at = rest.findIndex((e) => e.startsWith(want));
    if (at < 0) return { ok: false, why: `no arrow joins ${p.row}-${p.column} to ${q.row}-${q.column}` };
    rest.splice(at, 1);
  }
  if (o.bound) {
    const taken = new Set<number>();
    const pos = g0.map((k, n) => {
      if (skip.has(n)) return -1;
      const p = g1.findIndex((q, m) => q === k && !taken.has(m));
      taken.add(p);
      return p;
    });
    const n = before.arrows.length;
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++) {
        if (!o.bound(i, j)) continue;
        const pi = pos[runIndex(i)] ?? -1;
        const pj = pos[runIndex(j)] ?? -1;
        if (pi >= 0 && pj >= 0 && pi > pj) return { ok: false, why: `arrows ${i + 1} and ${j + 1} are drawn in the other order` };
      }
  }
  return { ok: true, why: null };
}
