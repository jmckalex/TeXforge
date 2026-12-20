/**
 * "Did you mean …?" for a command or an environment TeX does not know (docs/09 §7 "Quick
 * fixes"): the nearest names the document has, by an edit distance in which a swap of two
 * neighbouring letters counts once and a change of case counts half. Offered only when the
 * nearest names are close for the name's length and few: fewer, right corrections rather than
 * many guesses.
 */

/**
 * The optimal string alignment distance: insertions, deletions, substitutions and swaps of two
 * neighbouring characters count 1 each; a substitution that only changes case counts 0.5.
 * Stops early (returns `limit + 1`) once the distance must exceed `limit`.
 */
export function nameDistance(a: string, b: string, limit = Infinity): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  const n = a.length;
  const m = b.length;
  let prev2: number[] = [];
  let prev: number[] = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= m; j++) {
      const x = a[i - 1]!;
      const y = b[j - 1]!;
      const sub = x === y ? 0 : x.toLowerCase() === y.toLowerCase() ? 0.5 : 1;
      let d = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + sub);
      if (i > 1 && j > 1 && x === b[j - 2] && a[i - 2] === y && x !== y) d = Math.min(d, prev2[j - 2]! + 1);
      cur[j] = d;
      if (d < best) best = d;
    }
    if (best > limit) return limit + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[m]!;
}

/** How far a name of this length may be from a correction: one edit up to seven letters, two from eight. */
export function allowedDistance(length: number): number {
  if (length < 3) return 0.5;
  return length >= 8 ? 2 : 1;
}

/** At most this many corrections are offered; more at the same distance is too uncertain to offer any. */
export const MAX_CORRECTIONS = 2;

/**
 * The corrections for `name` among `known`: the names at the least distance, if that is within
 * `allowedDistance` and there are at most `MAX_CORRECTIONS` of them; `preferred` names (the
 * common ones) are looked at first, and the rest only when none of those is close.
 */
export function corrections(name: string, known: Iterable<string>, preferred?: ReadonlySet<string>): string[] {
  const limit = allowedDistance(name.length);
  const pick = (pool: Iterable<string>): string[] | null => {
    let best = limit + 1;
    let out: string[] = [];
    for (const k of pool) {
      if (k === name) return null;
      const d = nameDistance(name, k, Math.min(limit, best));
      if (d > limit || d > best) continue;
      if (d < best) {
        best = d;
        out = [k];
      } else if (!out.includes(k)) out.push(k);
    }
    return out;
  };
  const all = [...new Set(known)];
  if (preferred) {
    const first = pick(all.filter((k) => preferred.has(k)));
    if (first === null) return [];
    if (first.length > 0) return first.length <= MAX_CORRECTIONS ? first.sort() : [];
  }
  const rest = pick(all);
  if (rest === null) return [];
  return rest.length <= MAX_CORRECTIONS ? rest.sort() : [];
}
