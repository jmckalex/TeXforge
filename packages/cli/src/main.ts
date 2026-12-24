#!/usr/bin/env node
// tf: the core without a window (docs/13, M4).
//
//   tf watch <main.tex> [--once] [--quiet]        typeset, follow changes on disk, print status and diagnostics
//   tf replay <script.json> [--real] [--check both|step|settled|none] [--json out.json]
//   tf bench <main.tex> [--file f] [--at 0.8] [--keys 60] [--interval 150] [--json out.json]
//   tf fuzz <dir> <main> [--edits 2000] [--per 50] [--seed 1] [--check both] [--convergent]
//   tf picture report <file> [--main m.tex] [--items] [--json]   how the picture editor reads each TikZ picture
//   tf table report <file> [--main m.tex] [--rows] [--json]      how the table editor reads each table
//   tf mcp --project <dir> [--user-data <dir>] [--resources <dir>]   the MCP server for an AI assistant (docs/23)
import { bench } from './bench.ts';
import { fuzz } from './fuzz.ts';
import { picture } from './picture.ts';
import { replayCommand } from './replay.ts';
import { table } from './table.ts';
import { watch } from './watch.ts';

const USAGE = `usage:
  tf watch <main.tex> [--once] [--quiet]
  tf replay <script.json> [--real] [--check both|step|settled|none] [--json out.json]
  tf bench <main.tex> [--file <file>] [--at <0..1>] [--keys <n>] [--interval <ms>] [--json out.json]
  tf fuzz <dir> <main> [--edits <n>] [--per <n>] [--seed <n>] [--check both|step|settled] [--convergent] [--no-minimize]
  tf picture report <file> [--main <main.tex>] [--engine <engine>] [--items] [--json]
  tf table report <file> [--main <main.tex>] [--rows] [--json]
  tf mcp --project <dir> [--user-data <dir>] [--resources <dir>]`;

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'watch':
      return watch(rest);
    case 'replay':
      return replayCommand(rest);
    case 'bench':
      return bench(rest);
    case 'fuzz':
      return fuzz(rest);
    case 'picture':
      return picture(rest);
    case 'table':
      return table(rest);
    case 'mcp':
      // the MCP server (docs/23-mcp.md), loaded only when asked for: it brings MuPDF and the app's project code
      return (await import('@texforge/app/mcp')).mcp(rest);
    default:
      console.error(USAGE);
      return cmd === undefined || cmd === 'help' || cmd === '--help' ? 0 : 2;
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('/tf')) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
