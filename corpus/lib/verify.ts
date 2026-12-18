/**
 * Verify the corpus against the native TeX Live: build every document with latexmk to
 * convergence, in a scratch copy under corpus/.cache/verify/, and check the manifest's page
 * count, errors, warnings and convergence.
 *
 *   node corpus/lib/verify.ts                 every document except the weekly ones
 *   node corpus/lib/verify.ts --all           and the weekly ones (pgfmanual)
 *   node corpus/lib/verify.ts --local         and the owner's own documents
 *   node corpus/lib/verify.ts article math    just these
 *
 * Builds run one at a time. Exit status 0 when every check passes.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CorpusDocument } from './corpus.ts';
import { CACHE_DIR, documentFiles, fileSetHash, listCorpus, materialise } from './corpus.ts';
import type { EngineName, IndexRun, Job, Manifest } from './manifest.ts';
import { manifestJobs } from './manifest.ts';
import { formatError, summariseLog } from './texlog.ts';

export const TEXBIN = process.env.TEXFORGE_TEXBIN ?? '/Library/TeX/texbin';

/** The date the native engines are told (2026-01-01 12:00 UTC), so that `\today` is stable. */
export const SOURCE_DATE_EPOCH = '1767268800';

/** latexmk rule name for each engine, as it prints "Run number N of rule '…'". */
const RULE: Record<EngineName, string> = { pdflatex: 'pdflatex', pdftex: 'pdflatex', lualatex: 'lualatex', luatex: 'lualatex', xelatex: 'xelatex', xetex: 'xelatex', latex: 'latex' };

function engineFlags(engine: EngineName): string[] {
  switch (engine) {
    case 'pdflatex':
      return ['-pdf'];
    case 'lualatex':
      return ['-lualatex'];
    case 'pdftex':
      return ['-pdf', '-pdflatex=pdftex %O %S'];
    case 'luatex':
      return ['-pdflua', '-lualatex=luatex %O %S'];
    case 'xelatex':
      return ['-xelatex'];
    case 'xetex':
      return ['-xelatex', '-xelatex=xetex %O %S'];
    case 'latex':
      // latex, dvips, ps2pdf: TeX Live's own route for PostScript documents.
      return ['-pdfps'];
  }
}

function perlString(s: string): string {
  return `'${s.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
}

/** The latexmkrc for one job: the pass limit, the manifest's index runs, its extra lines. */
export function latexmkrc(m: Manifest, job: Job): string {
  const jobname = basename(job.main).replace(/\.[^.]*$/, '');
  const lines = ['# Written by corpus/lib/verify.ts.', '$max_repeat = 5;'];
  const custom: IndexRun[] = [];
  for (const run of m.tools.index) {
    if (run.input === `${jobname}.idx` && run.output === `${jobname}.ind`) {
      const style = run.style ? `-s ${run.style} ` : '';
      const log = run.log ? `-t ${run.log} ` : '';
      lines.push(`$makeindex = ${perlString(`makeindex ${style}${log}%O -o %D %S`)};`);
    } else custom.push(run);
  }
  if (custom.length > 0) {
    const args = custom.map((r) => {
      const a: string[] = [];
      if (r.style) a.push('-s', r.style);
      if (r.log) a.push('-t', r.log);
      return `  ${perlString(r.input)} => [${a.map(perlString).join(', ')}],`;
    });
    lines.push(
      'my %tf_index_args = (',
      ...args,
      ');',
      'sub tf_makeindex {',
      '  my ($base, $from, $to) = @_;',
      '  my $key = "$base.$from"; $key =~ s{^.*/}{};',
      '  return 0 unless exists $tf_index_args{$key};',
      "  return system('makeindex', @{ $tf_index_args{$key} }, '-o', \"$base.$to\", \"$base.$from\");",
      '}',
    );
    const pairs = new Set(custom.map((r) => `${r.input.split('.').pop()} ${r.output.split('.').pop()}`));
    for (const p of pairs) {
      const [from, to] = p.split(' ') as [string, string];
      lines.push(`add_cus_dep('${from}', '${to}', 0, 'tf_makeindex_${from}_${to}');`, `sub tf_makeindex_${from}_${to} { return tf_makeindex($_[0], '${from}', '${to}'); }`);
    }
  }
  lines.push(...(m.build?.latexmkrc ?? []));
  return `${lines.join('\n')}\n`;
}

export interface NativeBuild {
  /** latexmk's exit status. */
  status: number | null;
  /** Engine runs latexmk made. */
  passes: number;
  /** latexmk gave up after `$max_repeat` runs without stable files. */
  maxRunsReached: boolean;
  seconds: number;
  log: string;
  latexmkOutput: string;
  timedOut: boolean;
}

/**
 * Build `main` in `root` with latexmk and the native engines. Writes `.verify-latexmkrc` into
 * `root`; everything else written is latexmk's and the engine's.
 */
export function nativeBuild(
  root: string,
  main: string,
  engine: EngineName,
  options: { rc: string; shellEscape: Manifest['shellEscape']; force: boolean; env?: Record<string, string>; timeoutSeconds?: number },
): NativeBuild {
  const rcFile = join(root, '.verify-latexmkrc');
  writeFileSync(rcFile, options.rc);
  const shell = options.shellEscape === 'full' ? ['-shell-escape'] : options.shellEscape === 'off' ? ['-no-shell-escape'] : [];
  const args = [
    '-norc',
    '-r',
    rcFile,
    ...engineFlags(engine),
    '-interaction=scrollmode',
    '-file-line-error',
    ...shell,
    ...(options.force ? ['-f'] : []),
    main,
  ];
  const env: Record<string, string | undefined> = {
    ...process.env,
    PATH: `${TEXBIN}:${process.env.PATH ?? ''}`,
    max_print_line: '10000',
    error_line: '254',
    half_error_line: '238',
    SOURCE_DATE_EPOCH,
    FORCE_SOURCE_DATE: '1',
    TZ: 'UTC',
    ...options.env,
  };
  const t0 = performance.now();
  const r = spawnSync(join(TEXBIN, 'latexmk'), args, {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: (options.timeoutSeconds ?? 120) * 1000,
    maxBuffer: 256 * 1024 * 1024,
  });
  const seconds = (performance.now() - t0) / 1000;
  const latexmkOutput = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const rule = RULE[engine];
  const passes = [...latexmkOutput.matchAll(new RegExp(`^Run number \\d+ of rule '${rule}'`, 'gm'))].length;
  const logFile = join(root, `${basename(main).replace(/\.[^.]*$/, '')}.log`);
  const log = existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
  return {
    status: r.status,
    passes,
    maxRunsReached: /Maximum runs of \S+ reached/.test(latexmkOutput),
    seconds,
    log,
    latexmkOutput,
    timedOut: r.error !== undefined && (r.error as NodeJS.ErrnoException).code === 'ETIMEDOUT',
  };
}

export interface JobResult {
  document: string;
  main: string;
  /** The manifest's primary job (not one of `jobs`). */
  primary: boolean;
  engine: EngineName;
  passes: number;
  pages: number | null;
  expectedPages: number;
  seconds: number;
  ok: boolean;
  problems: string[];
  /** Checks that could not be made, and why. */
  notes: string[];
  dir: string;
}

/** The text of a PDF with its line breaks and hyphenation joined up, or null without pdftotext. */
export function pdfText(pdf: string): string | null {
  for (const dir of [TEXBIN, ...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin']) {
    const exe = join(dir, 'pdftotext');
    if (!existsSync(exe)) continue;
    const r = spawnSync(exe, ['-enc', 'UTF-8', pdf, '-'], { encoding: 'utf8' });
    if (r.status !== 0) return null;
    return r.stdout.replace(/-\n/g, '').replace(/\s+/g, ' ');
  }
  return null;
}

function snapshot(doc: CorpusDocument): string | null {
  return doc.manifest.source.kind === 'files' ? fileSetHash(documentFiles(doc)) : null;
}

/** Build and check one job of one document. */
export function verifyJob(doc: CorpusDocument, job: Job): JobResult {
  const m = doc.manifest;
  const stem = basename(job.main).replace(/\.[^.]*$/, '');
  const dir = join(CACHE_DIR, 'verify', job.main === m.main ? doc.name : `${doc.name}--${stem}`);
  const before = snapshot(doc);
  const mat = materialise(doc, dir, job.main);
  const expectsErrors = (job.expect?.errors?.length ?? 0) > 0 || job.expect?.fatal !== undefined;
  const b = nativeBuild(mat.root, mat.main, job.engine, {
    rc: latexmkrc(m, job),
    shellEscape: job.shellEscape ?? m.shellEscape,
    force: expectsErrors || job.expect?.nonconvergent === true,
    env: mat.env,
    ...(m.build?.timeoutSeconds ? { timeoutSeconds: m.build.timeoutSeconds } : {}),
  });
  const s = summariseLog(b.log, mat.root);
  const problems: string[] = [];
  const notes: string[] = [];
  if (b.timedOut) problems.push(`timed out after ${b.seconds.toFixed(0)} s`);
  if (s.pages !== job.pages) problems.push(`pages: expected ${job.pages}, got ${s.pages ?? 'no output'}`);

  const expectedErrors = [...(job.expect?.errors ?? [])];
  if (job.expect?.fatal) expectedErrors.push(job.expect.fatal);
  const got = s.errors.map(formatError);
  const want = expectedErrors.map(formatError);
  if (got.join('\n') !== want.join('\n')) {
    const extra = got.filter((g) => !want.includes(g));
    const missing = want.filter((w) => !got.includes(w));
    const some = (xs: string[]): string => (xs.length > 4 ? `${xs.slice(0, 4).join(' | ')} | … (${xs.length} in all)` : xs.join(' | '));
    problems.push(
      `errors differ from the manifest${extra.length ? `; unexpected: ${some(extra)}` : ''}${missing.length ? `; missing: ${some(missing)}` : ''}${!extra.length && !missing.length ? '; same errors, different order or count' : ''}`,
    );
  }
  if (job.expect?.fatal) {
    if (!s.fatal) problems.push('expected a fatal error, but the run completed');
    for (const line of job.expect.fatal.alsoInLog ?? []) if (!b.log.includes(line)) problems.push(`log lacks: ${line}`);
  } else if (s.fatal) problems.push('the run stopped with a fatal error');
  for (const w of job.expect?.warnings ?? []) if (!b.log.includes(w)) problems.push(`log lacks the warning: ${w}`);
  if (job.expect?.text?.length) {
    const text = pdfText(join(mat.root, `${stem}.pdf`));
    if (text === null) notes.push('pdftotext not found: text not checked');
    else for (const t of job.expect.text) if (!text.includes(t)) problems.push(`the PDF lacks the text: ${t}`);
  }

  if (job.expect?.nonconvergent) {
    if (!b.maxRunsReached) problems.push(`expected not to settle in five passes, but latexmk settled after ${b.passes}`);
    if (b.passes !== 5) problems.push(`expected latexmk to give up after 5 passes, it ran ${b.passes}`);
  } else {
    if (b.maxRunsReached) problems.push('did not settle within five passes');
    if (!expectsErrors && b.status !== 0) problems.push(`latexmk exited with status ${b.status}`);
  }
  if (before !== null && snapshot(doc) !== before) problems.push('the corpus directory changed during the build');
  const src = doc.manifest.source;
  if (src.kind === 'generated' && src.sha256 !== undefined) {
    const hash = fileSetHash(documentFiles(doc));
    if (hash !== src.sha256) problems.push(`the generator's output changed: sha256 ${hash}, manifest pins ${src.sha256}`);
  }

  return {
    document: doc.name,
    main: job.main,
    primary: job.main === m.main,
    engine: job.engine,
    passes: b.passes,
    pages: s.pages,
    expectedPages: job.pages,
    seconds: b.seconds,
    ok: problems.length === 0,
    problems,
    notes,
    dir,
  };
}

export function verifyDocument(doc: CorpusDocument): JobResult[] {
  return manifestJobs(doc.manifest).map((job) => verifyJob(doc, job));
}

export function resultTable(results: readonly JobResult[]): string {
  const rows = results.map((r) => {
    const name = r.primary ? r.document : `${r.document} (${r.main})`;
    return `| ${name} | ${r.engine} | ${r.passes} | ${r.pages ?? '–'}${r.pages === r.expectedPages ? '' : ` (expected ${r.expectedPages})`} | ${r.seconds.toFixed(2)} | ${r.ok ? 'pass' : 'FAIL'} |`;
  });
  return ['| Document | Engine | Passes | Pages | Seconds | Result |', '| --- | --- | ---: | ---: | ---: | --- |', ...rows].join('\n');
}

function main(argv: string[]): number {
  const all = argv.includes('--all');
  const local = argv.includes('--local');
  const names = argv.filter((a) => !a.startsWith('--'));
  const docs = listCorpus({ local }).filter((d) => (names.length > 0 ? names.includes(d.name) : all || d.manifest.schedule !== 'weekly'));
  const unknown = names.filter((n) => !docs.some((d) => d.name === n));
  if (unknown.length > 0) {
    console.error(`unknown document(s): ${unknown.join(', ')}`);
    return 2;
  }
  const results: JobResult[] = [];
  for (const doc of docs) {
    for (const job of manifestJobs(doc.manifest)) {
      process.stderr.write(`${doc.name} ${job.main} (${job.engine}) … `);
      const r = verifyJob(doc, job);
      results.push(r);
      process.stderr.write(`${r.ok ? 'pass' : 'FAIL'}: ${r.passes} passes, ${r.pages ?? '–'} pages, ${r.seconds.toFixed(2)} s\n`);
      for (const p of r.problems) process.stderr.write(`    ${p}\n`);
      for (const n of r.notes) process.stderr.write(`    (${n})\n`);
    }
  }
  mkdirSync(join(CACHE_DIR, 'verify'), { recursive: true });
  writeFileSync(join(CACHE_DIR, 'verify', 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
  console.log(resultTable(results));
  const failed = results.filter((r) => !r.ok);
  console.log(failed.length === 0 ? `\nAll ${results.length} jobs pass.` : `\n${failed.length} of ${results.length} jobs FAIL.`);
  return failed.length === 0 ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
