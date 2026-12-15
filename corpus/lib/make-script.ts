/**
 * Write an edit script for a corpus document as JSON on stdout.
 *
 *   node corpus/lib/make-script.ts <document> typing|fuzz [--seed N] [--steps N] [--bursts N]
 *                                  [--allow-fatal] [--check]
 *
 * --check also replays the script against the document and fails if it does not apply cleanly.
 */
import { documentFiles, getDocument } from './corpus.ts';
import { checkScript, fuzzScript, manifestFuzzOptions, typingScript } from './edit-script.ts';

function main(argv: string[]): number {
  const [name, kind, ...rest] = argv;
  if (!name || (kind !== 'typing' && kind !== 'fuzz')) {
    process.stderr.write('usage: node corpus/lib/make-script.ts <document> typing|fuzz [--seed N] [--steps N] [--bursts N] [--allow-fatal] [--check]\n');
    return 2;
  }
  const num = (flag: string): number | undefined => {
    const i = rest.indexOf(flag);
    return i >= 0 ? Number(rest[i + 1]) : undefined;
  };
  const doc = getDocument(name);
  const files = documentFiles(doc);
  const seed = num('--seed') ?? 1;
  const script =
    kind === 'typing'
      ? typingScript(files, { seed, bursts: num('--bursts'), document: doc.name })
      : fuzzScript(files, { seed, steps: num('--steps'), allowFatal: rest.includes('--allow-fatal'), ...manifestFuzzOptions(doc.manifest) });
  if (rest.includes('--check')) {
    const problems = checkScript(files, script);
    if (problems.length) {
      for (const p of problems) process.stderr.write(`${p}\n`);
      return 1;
    }
  }
  process.stdout.write(`${JSON.stringify(script, null, 1)}\n`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
