/**
 * Labels and citations without a pass from page 1 (docs/05 §6 "Injectable lines"): which changes
 * to the generation's `.aux` files a paused engine can be given directly (patch 0018, docs/04
 * §2.5), and the text that gives them. Pure: no engine, no VFS.
 *
 * A line is one of:
 *   label      `\newlabel{k}{v}` (name `r@k`) or `\bibcite{k}{v}` (name `b@k`): injectable when
 *              added or changed, not when removed (below);
 *   writefile  `\@writefile{..}{..}`: `\document` reads the .aux with it gobbled: no effect;
 *   inert      `\citation`, `\bibstyle`, `\bibdata`: `\@gobble` in the kernel; without effect
 *              only where a probe (`probeText`) found them so;
 *   other      anything else: a change to it is not injectable.
 *
 * A removed label is not injectable: its name stays in the hash, which a clean run without the
 * line never has, and the `.log`'s statistics (`\tracingstats`, which LaTeX sets) count it.
 */

const latin1 = new TextDecoder('latin1');

export type LabelCmd = 'newlabel' | 'bibcite';
export type InertCmd = 'citation' | 'bibstyle' | 'bibdata';

export type AuxLine =
  | { kind: 'label'; cmd: LabelCmd; key: string; name: string; line: string }
  | { kind: 'writefile'; line: string }
  | { kind: 'inert'; cmd: InertCmd; line: string }
  | { kind: 'other'; line: string };

/** A label's key: printable ASCII without TeX's specials and spaces (anything else: 'other'). */
const KEY = /^[!-~]*$/;
const KEY_BAD = /[\\{}%#$&^_~]/;

/** Whether `s` from `from` is a balanced group `{...}` ending at `s.length`, as TeX reads it. */
function groupEnd(s: string, from: number): number {
  if (s[from] !== '{') return -1;
  let depth = 0;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') i++;
    else if (c === '%') return -1;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

export function classify(line: string): AuxLine {
  const m = /^\\(newlabel|bibcite)\{([^{}]*)\}/.exec(line);
  if (m) {
    const key = m[2]!;
    const at = m[0].length;
    if (KEY.test(key) && !KEY_BAD.test(key) && key !== '' && groupEnd(line, at) === line.length) {
      const cmd = m[1] as LabelCmd;
      return { kind: 'label', cmd, key, name: (cmd === 'newlabel' ? 'r@' : 'b@') + key, line };
    }
    return { kind: 'other', line };
  }
  if (line.startsWith('\\@writefile{')) return { kind: 'writefile', line };
  const n = /^\\(citation|bibstyle|bibdata)\{[^{}\\%]*\}$/.exec(line);
  if (n) return { kind: 'inert', cmd: n[1] as InertCmd, line };
  return { kind: 'other', line };
}

export function linesOf(bytes: Uint8Array): string[] {
  const t = latin1.decode(bytes);
  const out = t.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  if (out.length > 0 && out[out.length - 1] === '') out.pop();
  return out;
}

/** What `diffAux` found injectable. */
export interface AuxChange {
  /** Names whose definition changes (`r@k`, `b@k`): a use of one, or of a longer name it begins, is affected. */
  names: string[];
  /** Changed keys, undefined first (docs/04 §2.5). */
  undefine: Array<{ cmd: LabelCmd; key: string }>;
  /** The new lines, added or changed. */
  define: string[];
  /** Characters of those lines and keys that are 'other' in the injection regime (codes below 0x80). */
  chars: Set<number>;
  /** Bytes from 0x80 in them (pdfTeX: active as when the .aux is read; LuaTeX: not handled). */
  high: boolean;
  /** The inert commands whose lines differ: injectable only where they are without effect. */
  inert: Set<InertCmd>;
}

export type AuxDiff = ({ ok: true } & AuxChange) | { ok: false; why: string };

/**
 * The change from `old` to `next` of the `.aux` files `paths` (bytes, or undefined for one that
 * does not exist), or why it is not injectable.
 */
export function diffAux(paths: readonly string[], old: (p: string) => Uint8Array | undefined, next: (p: string) => Uint8Array | undefined): AuxDiff {
  const oldLabels = new Map<string, string[]>();
  const newLabels = new Map<string, string[]>();
  const inert = new Set<InertCmd>();
  const add = (m: Map<string, string[]>, k: string, l: string) => {
    const a = m.get(k);
    if (a) a.push(l);
    else m.set(k, [l]);
  };
  for (const p of paths) {
    const a = old(p);
    const b = next(p);
    if (!a && !b) continue;
    if (!a || !b) return { ok: false, why: `${p} ${a ? 'removed' : 'added'}` };
    const la = linesOf(a).map(classify);
    const lb = linesOf(b).map(classify);
    // What is neither a label nor gobbled must be the same, in the same order.
    const skel = (ls: AuxLine[]) => ls.filter((l) => l.kind === 'other').map((l) => l.line);
    const sa = skel(la);
    const sb = skel(lb);
    if (sa.length !== sb.length) return { ok: false, why: `${p}: other lines differ` };
    for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return { ok: false, why: `${p}: ${sb[i]!.slice(0, 60)}` };
    for (const cmd of ['citation', 'bibstyle', 'bibdata'] as const) {
      const ia = la.filter((l) => l.kind === 'inert' && l.cmd === cmd).map((l) => l.line).join('\n');
      const ib = lb.filter((l) => l.kind === 'inert' && l.cmd === cmd).map((l) => l.line).join('\n');
      if (ia !== ib) inert.add(cmd);
    }
    for (const l of la) if (l.kind === 'label') add(oldLabels, l.name, l.line);
    for (const l of lb) if (l.kind === 'label') add(newLabels, l.name, l.line);
  }
  const names: string[] = [];
  const undefine: AuxChange['undefine'] = [];
  const define: string[] = [];
  const chars = new Set<number>();
  let high = false;
  const note = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c >= 0x80) high = true;
      else if (c < 0x20 && c !== 9) return false;
      else if (!/[A-Za-z@\\{}$&#^_~% \t]/.test(s[i]!)) chars.add(c);
    }
    return true;
  };
  for (const name of new Set([...oldLabels.keys(), ...newLabels.keys()])) {
    const a = oldLabels.get(name) ?? [];
    const b = newLabels.get(name) ?? [];
    if (a.length === b.length && a.slice().sort().join('\n') === b.slice().sort().join('\n')) continue;
    if (a.length > 1 || b.length > 1) return { ok: false, why: `${name} defined more than once` };
    if (b.length === 0) return { ok: false, why: `${name} removed` };
    const line = b[0]!;
    const c = classify(line) as Extract<AuxLine, { kind: 'label' }>;
    if (!note(line)) return { ok: false, why: `${name}: a control character` };
    names.push(name);
    if (a.length === 1) undefine.push({ cmd: c.cmd, key: c.key });
    define.push(line);
  }
  return { ok: true, names: names.sort(), undefine, define, chars, high, inert };
}

/** Recorded names the session itself makes: never uses. */
export const OWN_PREFIX = 'r@TF@';
export const SENTINEL = 'r@TF@end';
export const PROBE_MARK = 'r@TF@probe';

/**
 * What a probe found where it ran: whether `\citation`, `\bibstyle`, `\bibdata` are `\@gobble`,
 * and which of the characters it asked of are active (catcode 13).
 */
export interface Probe {
  inert: ReadonlySet<InertCmd>;
  active: ReadonlySet<number>;
}

/** The characters asked of: printable ASCII that the injection regime makes 'other'. */
export const PROBE_CHARS: readonly number[] = [...'!"\'()*+,-./0123456789:;<=>?[]`|'].map((c) => c.charCodeAt(0));

/**
 * The probe (docs/05 §6): conditionals only, so that it passes no quiescent point and changes
 * nothing, and `\ifcsname`, which enters no name in the hash; character codes as numbers, so that
 * no control symbol is looked up (LuaTeX would enter one). Each finding is a recorded name.
 */
export function probeText(): string {
  let t = `\\ifcsname ${PROBE_MARK}\\endcsname\\fi`;
  for (const c of ['citation', 'bibstyle', 'bibdata']) t += `\\ifx\\${c}\\@gobble\\else\\ifcsname ${PROBE_MARK}@${c}\\endcsname\\fi\\fi`;
  for (const c of PROBE_CHARS) t += `\\ifnum\\catcode${c}=13 \\ifcsname ${PROBE_MARK}@active@${c}\\endcsname\\fi\\fi`;
  return t;
}

/** The probe's findings from the names it recorded, or null if it did not run. */
export function probeResult(names: readonly string[]): Probe | null {
  if (!names.includes(PROBE_MARK)) return null;
  const inert = new Set<InertCmd>(['citation', 'bibstyle', 'bibdata']);
  const active = new Set<number>();
  for (const n of names) {
    if (!n.startsWith(PROBE_MARK + '@')) continue;
    const r = n.slice(PROBE_MARK.length + 1);
    if (r.startsWith('active@')) active.add(Number(r.slice(7)));
    else inert.delete(r as InertCmd);
  }
  return { inert, active };
}

/** Whether `c` can be injected where `probe` was found (and, for LuaTeX, without bytes from 0x80). */
export function injectableWith(c: AuxChange, probe: Probe, luatex: boolean): boolean {
  if (luatex && c.high) return false;
  for (const x of c.inert) if (!probe.inert.has(x)) return false;
  for (const ch of c.chars) if (probe.active.has(ch)) return false;
  return true;
}

/**
 * The text that gives a paused engine the change: the lines read as `\document` reads them, in a
 * box thrown away (docs/04 §2.5), the changed names undefined first; then a recorded name whose
 * record says that the injected stretch is over (the step that expands it ends at the quiescent
 * point after `\endgroup`, before anything of the document's own is read).
 */
export function injectionText(c: AuxChange): string {
  const und = c.undefine
    .map((u) =>
      u.cmd === 'newlabel'
        ? `\\global\\expandafter\\let\\csname r@${u.key}\\endcsname\\@undefined`
        : // natbib's and hyperref's \bibcite append \@extra@binfo; the kernel has no such name, and
          // looking it up as a token would enter it in the hash.
          `\\global\\expandafter\\let\\csname b@${u.key}\\ifcsname @extra@binfo\\endcsname\\csname @extra@binfo\\endcsname\\fi\\endcsname\\@undefined`,
    )
    .join('%\n');
  // No box (docs/04 §2.5 has one): a box makes nodes, and LuaTeX's log counts the free ones (its
  // "avail lists"), which then differ from a clean run's. Without it nothing is typeset in any
  // mode all the same: no line end makes a space (each ends in `%`) and the groups are
  // \begingroup…\endgroup, which in math mode make no atom as braces would.
  return (
    '\\begingroup\\let\\@writefile\\@gobbletwo' +
    '\\def\\@newl@bel#1#2#3{\\begingroup\\@ifundefined{#1@#2}\\relax{\\gdef\\@multiplelabels{%\n' +
    '\\@latex@warning@no@line{There were multiply-defined labels}}%\n' +
    "\\@latex@warning@no@line{Label `#2' multiply defined}}\\global\\@namedef{#1@#2}{#3}\\endgroup}%\n" +
    (und ? und + '%\n' : '') +
    c.define.map((l) => l.replace(/ +$/, '')).join('%\n') +
    `%\n\\ifcsname ${SENTINEL}\\endcsname\\fi\\endgroup`
  );
}

/** A `.bbl` entry: its key and its optional argument (null without one), line ends as spaces. */
export interface BblItem {
  key: string;
  opt: string | null;
}

/** The `\bibitem`s of a `.bbl`, in order, or null if one cannot be read plainly. */
export function bblItems(bytes: Uint8Array): BblItem[] | null {
  const t = latin1.decode(bytes);
  const out: BblItem[] = [];
  const re = /\\bibitem(?![A-Za-z@])/g;
  for (let m = re.exec(t); m; m = re.exec(t)) {
    let i = m.index + m[0].length;
    while (t[i] === ' ' || t[i] === '\n') i++;
    let opt: string | null = null;
    if (t[i] === '[') {
      // To the `]` outside braces, as TeX finds a delimited argument.
      let depth = 0;
      let j = i + 1;
      for (; j < t.length; j++) {
        const c = t[j];
        if (c === '\\') j++;
        else if (c === '{') depth++;
        else if (c === '}') depth--;
        else if (c === ']' && depth === 0) break;
      }
      if (j >= t.length) return null;
      // A line end is a space, and the next line's leading spaces are skipped.
      opt = t.slice(i + 1, j).replace(/ *\n */g, ' ');
      if (opt.startsWith('{') && groupEnd(opt, 0) === opt.length) opt = opt.slice(1, -1);
      i = j + 1;
      while (t[i] === ' ' || t[i] === '\n') i++;
    }
    const k = /^\{([^{}\\%#\s]+)\}/.exec(t.slice(i, i + 300));
    if (!k) return null;
    out.push({ key: k[1]!, opt });
  }
  return out;
}

/** How a `\write` gives back each command met in the labels: `\emph` as `\emph  `, say. */
export type Writes = ReadonlyMap<string, string>;

const COMMAND = /\\([A-Za-z]+) *|\\([^A-Za-z])/y;

/** The commands of a label, by name (`\emph`, `\'`). */
function commandsOf(s: string): string[] {
  return [...s.matchAll(/\\([A-Za-z]+|[^A-Za-z])/g)].map((m) => `\\${m[1]!}`);
}

/**
 * A piece of a label as the bibliography's `\write` gives it back, or null when that is not known.
 * Letters, digits, punctuation, braces, bytes above 127 and `~` (natbib writes with `~` as
 * `\relax`) come back as they are, a run of spaces as one; a command comes back as `writes` says,
 * and the spaces after a control word are not tokens. `% # $ & ^ _` are refused.
 */
function written(s: string, writes: Writes): string | null {
  let out = '';
  for (let i = 0; i < s.length; ) {
    const c = s[i]!;
    if (c === '\\') {
      COMMAND.lastIndex = i;
      const m = COMMAND.exec(s);
      const w = m ? writes.get(`\\${m[1] ?? m[2]!}`) : undefined;
      if (!m || w === undefined) return null;
      out += w;
      i = COMMAND.lastIndex;
    } else if ('%#$&^_'.includes(c)) return null;
    else {
      if (!(c === ' ' && out.endsWith(' '))) out += c;
      i++;
    }
  }
  return out;
}

/** An argument TeX has taken: a single brace group loses its braces. */
function stripped(s: string): string {
  return s.startsWith('{') && groupEnd(s, 0) === s.length ? s.slice(1, -1) : s;
}

/** natbib's `#1(#2)#3`: the first `(` and the next `)` outside braces. */
function splitLabel(opt: string): [string, string, string] | null {
  let depth = 0;
  let open = -1;
  for (let i = 0; i < opt.length; i++) {
    const c = opt[i];
    if (c === '\\') i++;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '(' && depth === 0 && open < 0) open = i;
    else if (c === ')' && depth === 0 && open >= 0) return [opt.slice(0, open), opt.slice(open + 1, i), opt.slice(i + 1)];
  }
  return null;
}

/**
 * The `\bibcite` line the bibliography writes for item `n` (1-based) of a `.bbl`, by a rule:
 * 'kernel' (`\bibitem{key}`: `\bibcite{key}{n}`; `\bibitem[label]{key}`: `\bibcite{key}{label}`)
 * or 'natbib' (`\bibitem[Short(Year)Long]{key}`: `\bibcite{key}{{n}{Year}{{Short}}{{Long}}}`),
 * the label's commands written as `writes` says. Null when the rule does not say.
 */
export function bibciteLine(rule: 'kernel' | 'natbib', it: BblItem, n: number, writes: Writes = new Map()): string | null {
  if (rule === 'kernel') {
    if (it.opt === null) return `\\bibcite{${it.key}}{${n}}`;
    const w = written(it.opt, writes);
    return w === null ? null : `\\bibcite{${it.key}}{${w}}`;
  }
  const parts = it.opt === null ? null : splitLabel(it.opt);
  if (!parts) return null;
  const [short, year, long] = parts.map((x) => written(stripped(x), writes));
  if (short == null || year == null || long == null) return null;
  return `\\bibcite{${it.key}}{{${n}}{${year}}{{${short}}}{{${long}}}}`;
}

/** A natbib line without its number, which moves when an entry comes or goes before it. */
function unnumbered(line: string): string {
  return line.replace(/^(\\bibcite\{[^{}]*\}\{\{)\d+\}/, '$1}');
}

/**
 * The `\bibcite` lines `bbl` will give, by name (`b@key`) in its order, by a rule that is checked
 * against what the generation has: `current` (every `\bibcite` line of the generation) and
 * `before` (its `.bbl`). How each command of the labels is written (`\emph{et~al.}` comes back as
 * `\emph  {et~al.}`: a robust command of the old kind is a control word whose name ends in a
 * space) is learnt from those pairs, one command at a time: the first way of writing it that
 * gives the generation's line for every entry it can be tried on. The rule stands only if no
 * entry it gives a line for differs from the generation's, and at least one agrees; entries with
 * a command not learnt are left out. The lines are compared as they are and, natbib's rule only,
 * without their number (a `.bbl` taken early, whose later entries have moved by one while their
 * lines are still the old ones); whichever agrees with more lines is used. Null when no rule stands. A line predicted
 * wrongly costs a pass, not correctness: the run writes the true one, and the decision at its end
 * sees the difference.
 */
export function predictBibcites(before: Uint8Array, current: readonly string[], bbl: Uint8Array): Map<string, string> | null {
  const a = bblItems(before);
  const b = bblItems(bbl);
  if (!a || !b || a.length === 0 || a.length !== current.length) return null;
  const have = new Map<string, string>();
  for (const l of current) {
    const m = /^\\bibcite\{([^{}]*)\}/.exec(l);
    if (!m || have.has(m[1]!)) return null;
    have.set(m[1]!, l);
  }
  const names = [...new Set(a.flatMap((it) => (it.opt === null ? [] : commandsOf(it.opt))))];
  for (const rule of ['natbib', 'kernel'] as const) {
    // With the numbers and without: whichever agrees with more of the generation's lines.
    let best: { agree: number; writes: Writes } | null = null;
    for (const strict of [true, false]) {
      if (!strict && rule !== 'natbib') continue;
      const same = (line: string, key: string): boolean => {
        const h = have.get(key);
        return h !== undefined && (strict ? h === line : unnumbered(h) === unnumbered(line));
      };
      // Learn how each command is written.
      const writes = new Map<string, string>();
      for (let progress = true; progress; ) {
        progress = false;
        for (const name of names) {
          if (writes.has(name)) continue;
          const ways = /^\\[A-Za-z]/.test(name) ? [`${name} `, `${name}  `] : [name];
          for (const way of ways) {
            const trial = new Map(writes).set(name, way);
            let tried = 0;
            let ok = true;
            a.forEach((it, i) => {
              if (!ok || it.opt === null || !commandsOf(it.opt).includes(name)) return;
              const l = bibciteLine(rule, it, i + 1, trial);
              if (l === null) return; // another command of it is not learnt yet
              tried++;
              if (!same(l, it.key)) ok = false;
            });
            if (ok && tried > 0) {
              writes.set(name, way);
              progress = true;
              break;
            }
          }
        }
      }
      // The rule stands if nothing it says differs from the generation.
      let agree = 0;
      let differ = false;
      a.forEach((it, i) => {
        const l = bibciteLine(rule, it, i + 1, writes);
        if (l === null) return;
        if (same(l, it.key)) agree++;
        else differ = true;
      });
      if (!differ && agree > (best?.agree ?? 0)) best = { agree, writes };
    }
    if (!best) continue;
    const out = new Map<string, string>();
    const writes = best.writes;
    b.forEach((it, i) => {
      const l = bibciteLine(rule, it, i + 1, writes);
      if (l && !out.has(`b@${it.key}`)) out.set(`b@${it.key}`, l);
    });
    return out;
  }
  return null;
}
