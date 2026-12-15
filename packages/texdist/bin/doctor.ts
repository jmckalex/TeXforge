#!/usr/bin/env node
/**
 * Print what TeXforge finds on this machine: `node packages/texdist/bin/doctor.ts [--json] [--no-versions]`.
 * Reads only; runs each program's --version once, one at a time.
 */
import { doctor, formatDoctor } from '../src/doctor.ts';

const args = new Set(process.argv.slice(2));
const report = await doctor({ versions: !args.has('--no-versions') });
process.stdout.write(args.has('--json') ? JSON.stringify(report, null, 2) + '\n' : formatDoctor(report));
