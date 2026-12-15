/**
 * `kpsewhich` answered by the tree service (docs/10 §6), never by running a program: the same
 * trees, the same generated texmf.cnf and the same project the engine sees.
 *
 * Supported: names (format guessed from the suffix), -format, -progname, -engine, -all,
 * -var-value, -var-brace-value, -expand-var, -expand-braces, -expand-path, -show-path, -path,
 * -must-exist (no effect: nothing is made), -version. Exit status 0 if every name was found.
 */
import type { Cnf } from '../cnf.ts';
import { Kpse, formatByName, formatOfName } from '../kpse.ts';
import type { KpseView } from '../kpse.ts';

export interface KpsewhichResult {
  status: number;
  stdout: string;
  /** Project paths whose existence the answer depends on (for the journal's tool entry). */
  probes: string[];
}

function optionValue(args: string[], i: number, name: string): { value: string; next: number } | null {
  const a = args[i]!;
  const m = new RegExp(`^--?${name}(?:=(.*))?$`).exec(a);
  if (!m) return null;
  if (m[1] !== undefined) return { value: m[1], next: i };
  if (i + 1 < args.length) return { value: args[i + 1]!, next: i + 1 };
  return { value: '', next: i };
}

export function kpsewhich(args: readonly string[], view: KpseView, cnf: Cnf, options: { progname?: string; cwd?: string } = {}): KpsewhichResult {
  const a = [...args];
  let progname = options.progname ?? 'kpsewhich';
  let engine = '';
  let format: string | null = null;
  let all = false;
  let pathSpec: string | null = null;
  const names: string[] = [];
  const queries: Array<{ kind: string; value: string }> = [];
  for (let i = 0; i < a.length; i++) {
    const arg = a[i]!;
    let v: { value: string; next: number } | null;
    if ((v = optionValue(a, i, 'progname'))) ((progname = v.value), (i = v.next));
    else if ((v = optionValue(a, i, 'engine'))) ((engine = v.value), (i = v.next));
    else if ((v = optionValue(a, i, 'format'))) ((format = v.value), (i = v.next));
    else if ((v = optionValue(a, i, 'path'))) ((pathSpec = v.value), (i = v.next));
    else if (/^--?all$/.test(arg)) all = true;
    else if (/^--?must-exist$/.test(arg)) continue;
    else if (/^--?version$/.test(arg)) queries.push({ kind: 'version', value: '' });
    else if ((v = optionValue(a, i, 'var-value'))) (queries.push({ kind: 'var-value', value: v.value }), (i = v.next));
    else if ((v = optionValue(a, i, 'var-brace-value'))) (queries.push({ kind: 'var-brace-value', value: v.value }), (i = v.next));
    else if ((v = optionValue(a, i, 'expand-var'))) (queries.push({ kind: 'expand-var', value: v.value }), (i = v.next));
    else if ((v = optionValue(a, i, 'expand-braces'))) (queries.push({ kind: 'expand-braces', value: v.value }), (i = v.next));
    else if ((v = optionValue(a, i, 'expand-path'))) (queries.push({ kind: 'expand-path', value: v.value }), (i = v.next));
    else if ((v = optionValue(a, i, 'show-path'))) (queries.push({ kind: 'show-path', value: v.value }), (i = v.next));
    else if (arg.startsWith('-') && arg !== '-') return { status: 1, stdout: '', probes: [] }; // unknown option: kpsewhich prints usage and fails
    else names.push(arg);
  }
  const c = cnf.withProgram(progname, engine);
  const k = new Kpse(view, c, options.cwd ? { cwd: options.cwd } : {});
  const out: string[] = [];
  const probes: string[] = [];
  let status = 0;
  for (const q of queries) {
    switch (q.kind) {
      case 'version':
        out.push('kpathsea version 6.4.1 (TeXforge tree service)');
        break;
      case 'var-value': {
        const val = c.value(q.value);
        if (val === undefined) status = 1;
        else out.push(val);
        break;
      }
      case 'var-brace-value':
      case 'expand-braces': {
        const raw = q.kind === 'var-brace-value' ? c.raw(q.value) : q.value;
        if (raw === undefined) status = 1;
        else out.push(c.expandPath(raw).map((e) => e.spec).join(':'));
        break;
      }
      case 'expand-var':
        out.push(c.expandTilde(c.expandVars(q.value)));
        break;
      case 'expand-path':
        out.push(
          c
            .expandPath(q.value)
            .map((e) => e.dir)
            .filter((d) => view.kind(d === '.' ? '/p' : d) === 'dir')
            .join(':'),
        );
        break;
      case 'show-path': {
        const f = formatByName(q.value);
        if (!f) status = 1;
        else out.push(c.raw(f.variable) ? c.expandPath(c.raw(f.variable)!).map((e) => e.spec).join(':') : '');
        break;
      }
    }
  }
  for (const n of names) {
    const f = (format && formatByName(format)) || formatOfName(n);
    // The project is `.`: these probes are what the answer depends on there.
    if (!n.startsWith('/')) for (const cand of [n, ...f.suffixes.filter((s) => s.startsWith('.')).map((s) => n + s)]) probes.push(`/p/${cand}`.replace(/\/\.\//g, '/'));
    let found: string[];
    if (pathSpec !== null) {
      found = [];
      for (const e of c.expandPath(pathSpec)) {
        const dir = e.dir === '.' ? '/p' : e.dir;
        const p = `${dir}/${n}`;
        if (view.kind(p) === 'file') {
          found.push(p);
          if (!all) break;
        }
      }
    } else found = k.find(n, f, { all });
    if (found.length === 0) status = 1;
    // Paths in the project are reported relative, as kpsewhich reports them (./doc.tex).
    for (const p of all ? found : found.slice(0, 1)) out.push(p.startsWith('/p/') ? `./${p.slice(3)}` : p);
  }
  return { status, stdout: out.length ? out.join('\n') + '\n' : '', probes };
}
