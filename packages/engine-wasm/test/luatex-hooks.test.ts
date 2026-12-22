/**
 * M9, Stage A: tfluatex's other hooks, and every way out of the engine that Lua can reach.
 *
 *  - 0006 tf_diag: TeX errors with message, help and line; \errhelp; Lua errors (runtime and
 *    syntax, which LuaTeX reports through normal_warning, not print_err); tex.error; overfull and
 *    underfull boxes; a fatal error. Reporting changes no output byte.
 *  - 0005 and the import replacements (src/luatex-imports.ts): every clock Lua can read follows
 *    tf.now (os.time, os.date with and without "!", os.gettimeofday, tex.year, tex.time,
 *    pdf.getcreationdate) and each such read during a run is reported; os.time{...} and os.clock
 *    are not reads of the date (os.clock is engine time: tf.clock microseconds); after restoring a
 *    checkpoint taken before any read, setNow moves all of them to the new day; assigning tex.year
 *    from Lua counts as a read.
 *  - 0016 stat reason: lfs.attributes asks for a full stat, except lfs.attributes(f, "mode"),
 *    which LuaTeX's kpathsea glue and lualibs use as an existence test.
 *  - processes (0013, tf_glue_luatex.c): with shell escape off (this tree's texmf.cnf) LuaTeX
 *    refuses os.execute, io.popen and os.spawn itself and the host is never asked; with
 *    -shell-escape, os.execute and os.spawn ask the host's events.system with the command and get
 *    its answer, io.popen, os.exec and \input|"cmd" are refused without asking (there is no pipe to
 *    give back and no process to replace); with restricted shell escape nothing in this tree's
 *    (empty) list of allowed commands, so the host is never asked.
 *  - the environment: os.getenv and os.env see exactly the environment the host gave, plus what
 *    LuaTeX and kpathsea set themselves (LC_COLLATE, LC_CTYPE, LC_NUMERIC, engine); none of
 *    Emscripten's defaults (USER, LOGNAME, PWD, _).
 *  - the file system: io.open, os.rename, os.remove, os.tmpname, lfs.mkdir, lfs.dir,
 *    lfs.attributes, lfs.rmdir, lfs.currentdir, lfs.touch go through the host's VFS, behave as the
 *    stock program on Emscripten's MEMFS (same results), and write only to the overlay.
 *  - the network: luasocket (loaded only with -shell-escape) gets no connection; socket syscalls,
 *    getaddrinfo and name lookups are refused by the import replacements.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { EngineDiagnostic } from '@texforge/protocol';
import { EngineExitError, TfMode } from '../src/index.ts';
import type { Files } from './helpers.ts';
import { SDE, checkpoint, fixture, restore } from './helpers.ts';
import {
  compareRuns,
  ensureLuaVar,
  gcNow,
  haveLuaEngine,
  haveLuaReference,
  lockLuaTests,
  LUA_ENV,
  LUA_LOCK_WAIT_MS,
  luaArgs,
  LUAVAR,
  MANIFEST,
  newLuaEngine,
  newLuaFs,
  runLuaSliced,
  runStockLua,
  unlockLuaTests,
  walkDisk,
  LUA_BUILD,
} from './luatex-helpers.ts';

const dec = new TextDecoder();
const INI = ['-ini', '-interaction=nonstopmode', 'doc.tex'];
const iniDoc = (body: string) => '\\catcode`\\{=1 \\catcode`\\}=2 ' + body + '\\end\n';
/**
 * Lua's results go to tf.txt, one "key=value" a line (newlines in values as \\n), written when
 * t.lua ends: the log would wrap long lines at 79 columns.
 */
const OUT = String.raw`local TF = {} local function out(k, v) TF[#TF + 1] = k .. "=" .. (tostring(v):gsub("\n", "\\n")) end
local function all(...) local t = table.pack(...) for i = 1, t.n do t[i] = tostring(t[i]) end return table.concat(t, ",") end
`;
const FLUSH = String.raw`
local tf = io.open("tf.txt", "w") tf:write(table.concat(TF, "\n"), "\n") tf:close()
`;
/** An ini job whose Lua is in t.lua (so that it may use any character), with OUT before it and FLUSH after. */
const luaJob = (lua: string, extra: Files = {}): Files => ({ 'doc.tex': iniDoc('\\directlua{dofile("t.lua")}'), 't.lua': OUT + lua + FLUSH, ...extra });
/** tf.txt as a map (a key seen twice keeps its last value). */
function tfLines(txt: Uint8Array | undefined): Map<string, string> {
  const m = new Map<string, string>();
  for (const l of dec.decode(txt).split('\n')) {
    const i = l.indexOf('=');
    if (i > 0) m.set(l.slice(0, i), l.slice(i + 1));
  }
  return m;
}
const runEnd = (e: { run(n: number): string; ctl: { event: number } }) => {
  while (e.run(1 << 20) === 'yield') e.ctl.event = 0;
};
const DEC13 = Date.UTC(2026, 11, 13, 12, 30, 0) / 1000;


// One LuaTeX test file at a time, whatever the runner's parallelism (luatex-helpers.ts).
beforeAll(lockLuaTests, LUA_LOCK_WAIT_MS);
afterAll(unlockLuaTests);
describe.skipIf(!haveLuaEngine || !haveLuaReference)('LuaTeX hooks and the ways out', () => {
  let vin: Map<string, Uint8Array>;
  beforeAll(async () => {
    await ensureLuaVar();
    vin = walkDisk(LUAVAR);
    vin.delete(MANIFEST);
  }, 600_000);

  test('0006: TeX and Lua errors, tex.error and box warnings are reported, and the output is unchanged', async () => {
    const files = {
      'doc.tex': fixture('errors.tex').replace(
        '\\begin{enumerate}',
        [
          '\\directlua{error("boom")}',
          '\\directlua{this is not lua}',
          '\\directlua{tex.error("From Lua", {"Help line one.", "Help line two."})}',
          '\\hbox to 10cm{a\\hskip 0pt plus 1pt b}',
          '\\begin{enumerate}',
        ].join('\n'),
      ),
    };
    const stock = await runStockLua(files, undefined, vin);
    const diags: EngineDiagnostic[] = [];
    const paths: (string | undefined)[] = [];
    const dfs = newLuaFs(files);
    const r = await runLuaSliced(files, 2048, {
      fs: dfs,
      events: {
        diagnostic: (d) => {
          diags.push(d);
          paths.push(dfs.pathOf(d.handle));
        },
      },
    });
    expect(compareRuns(r.outputs, stock.outputs).bad).toEqual([]);
    expect(stock.status).toBe(1);   // the stock program's exit status
    expect(r.status).toBe(2);   // tf_finish returns TeX's history: error_message_issued

    expect(paths.every((p) => p === '/p/doc.tex')).toBe(true);
    const [undef, custom, box, lua, syntax, texerr, under, ...rest] = diags;
    expect(rest).toHaveLength(0);
    expect(undef).toMatchObject({ kind: 'error', message: 'Undefined control sequence', line: 3 });
    expect(undef!.help).toMatch(/^The control sequence at the end of the top line/);
    expect(custom).toMatchObject({ kind: 'error', message: 'A custom error', help: 'This is the help text of the custom error.', line: 6 });
    expect(box).toMatchObject({ kind: 'overfull-hbox', line: 8 });
    expect(box!.message).toMatch(/^Overfull \\hbox \([\d.]+pt too wide\) detected at line 8$/);
    expect(lua).toMatchObject({ kind: 'error', line: 10 });
    expect(lua!.message).toBe("[\\directlua]:1: boom\nstack traceback:\n\t[C]: in function 'error'\n\t[\\directlua]:1: in main chunk");
    expect(lua!.help).toBe('The lua interpreter ran into a problem, so the\nremainder of this lua chunk will be ignored.');
    expect(syntax).toMatchObject({ kind: 'error', message: "[\\directlua]:1: syntax error near 'is'", line: 11 });
    expect(texerr).toMatchObject({ kind: 'error', message: 'From Lua', help: 'Help line one.\nHelp line two.', line: 12 });
    expect(under).toMatchObject({ kind: 'underfull-hbox', message: 'Underfull \\hbox (badness 10000) detected at line 13', line: 13 });

    // Mode without TfMode.DIAG: nothing reported, same bytes.
    const quiet: EngineDiagnostic[] = [];
    const q = await runLuaSliced(files, 2048, { mode: TfMode.SLICED | TfMode.LINES | TfMode.CLOCK, events: { diagnostic: (d) => quiet.push(d) } });
    expect(quiet).toHaveLength(0);
    expect(compareRuns(q.outputs, stock.outputs).bad).toEqual([]);
    gcNow();
  });

  test('0006: a fatal error is reported as fatal, and the run exits', async () => {
    const files = { 'doc.tex': '\\documentclass{article}\n\\begin{document}\n\\input{nonexistent-file}\n\\end{document}\n' };
    const diags: EngineDiagnostic[] = [];
    const dfs = newLuaFs(files);
    const e = await newLuaEngine(dfs, { events: { diagnostic: (d) => diags.push(d) } });
    e.boot(luaArgs());
    let caught: unknown;
    try {
      runEnd(e);
    } catch (x) {
      caught = x;
    }
    expect(caught).toBeInstanceOf(EngineExitError);
    expect((caught as EngineExitError).status).toBe(1);
    expect(diags.at(-1)).toMatchObject({ kind: 'fatal', message: 'Emergency stop', line: 3 });
    expect(diags.at(-1)!.help).toMatch(/cannot \\read from terminal in nonstop modes/);
    gcNow();
  });

  test('0005: every clock Lua can read follows tf.now, and each read is reported', async () => {
    const cases: [string, string, number][] = [
      // expression, value with tf.now = 2026-12-13 12:30 UTC, clock reads reported
      ['"nothing"', 'nothing', 0],
      ['os.time()', String(DEC13), 1],
      ['os.date("%Y-%m-%d %H:%M:%S %Z")', '2026-12-13 12:30:00 UTC', 1],
      ['os.date("!%Y-%m-%d %H:%M:%S")', '2026-12-13 12:30:00', 1],
      ['os.date("*t").isdst', 'false', 1],
      ['os.gettimeofday()', `${DEC13}.0`, 1],
      ['tex.year', '2026', 1],
      ['tex.time', '750', 1],
      ['pdf.getcreationdate()', 'D:20261213123000Z', 1],
      ['os.time{year=2000, month=1, day=1, hour=0}', '946684800', 0],
    ];
    for (const [expr, want, nreads] of cases) {
      let reads = 0;
      const dfs = newLuaFs(luaJob(`out("v", ${expr})`));
      const e = await newLuaEngine(dfs, { now: DEC13, events: { clockRead: () => void reads++ } });
      e.boot(INI);
      runEnd(e);
      expect(e.finish(), expr).toBe(0);
      expect(tfLines(dfs.written('/p/tf.txt')).get('v'), expr).toBe(want);
      expect(reads, expr).toBe(nreads);
    }
    // os.clock is engine time, tf.clock microseconds: the same in every run, and not a read.
    const clocks: string[] = [];
    for (let i = 0; i < 2; i++) {
      let reads = 0;
      const r = await runLuaSliced(luaJob(`out("clock", os.clock())`), 1, { args: INI, events: { clockRead: () => void reads++ } });
      clocks.push(tfLines(r.outputs.get('tf.txt')).get('clock')!);
      expect(Number(clocks.at(-1))).toBeCloseTo(Number(r.clock) / 1e6, 9);
      expect(reads).toBe(0);
    }
    expect(clocks[0]).toBe(clocks[1]);
  });

  test('0005: assigning tex.year from Lua counts as reading the clock', async () => {
    let reads = 0;
    await runLuaSliced(luaJob('tex.year = 1999 tex.setcount("global", 0, 1)'), 2048, { args: INI, events: { clockRead: () => void reads++ } });
    expect(reads).toBe(1);
  });

  test('0005: after restoring a checkpoint taken before any read, setNow moves TeX and Lua to the new day', async () => {
    const lua = `out("tex", tex.year .. "-" .. tex.month .. "-" .. tex.day .. "/" .. tex.time) out("os", os.date("!%Y-%m-%d %H:%M"))`;
    const files: Files = { ...luaJob(lua), 'doc.tex': iniDoc('\\message{[\\the\\year-\\the\\month-\\the\\day/\\the\\time]}\n\\directlua{dofile("t.lua")}\n') };
    const dfs = newLuaFs(files);
    let reads = 0;
    const e = await newLuaEngine(dfs, { events: { clockRead: () => void reads++ } });   // now = SDE, 2025-01-01 00:00 UTC
    e.boot(INI);
    const cp = checkpoint(e, dfs);
    expect(reads).toBe(0);
    runEnd(e);
    expect(e.finish()).toBe(0);
    expect(dec.decode(dfs.written('/p/doc.log'))).toContain('[2025-1-1/0]');
    expect(Object.fromEntries(tfLines(dfs.written('/p/tf.txt')))).toEqual({ tex: '2025-1-1/0', os: '2025-01-01 00:00' });

    restore(e, dfs, cp);
    e.setNow(BigInt(DEC13));
    runEnd(e);
    expect(e.finish()).toBe(0);
    expect(dec.decode(dfs.written('/p/doc.log'))).toContain('[2026-12-13/750]');
    expect(Object.fromEntries(tfLines(dfs.written('/p/tf.txt')))).toEqual({ tex: '2026-12-13/750', os: '2026-12-13 12:30' });
  });

  test('0005: a LuaLaTeX document dated by tf.now', async () => {
    const files = { 'doc.tex': '\\documentclass{article}\n\\typeout{[\\today]}\n\\begin{document}\nToday is \\today.\n\\end{document}\n' };
    const dfs = newLuaFs(files);
    const at: bigint[] = [];
    const e = await newLuaEngine(dfs, { now: Date.UTC(2026, 11, 13, 12, 0, 0) / 1000, events: { clockRead: () => void at.push(e.ctl.clock) } });
    e.boot(luaArgs());
    runEnd(e);
    expect(e.finish()).toBe(0);
    const log = dec.decode(dfs.written('/p/doc.log'));
    expect(log).toMatch(/13 DEC 2026 12:00/);
    expect(log).toContain('[December 13, 2026]');
    // Every LuaLaTeX job reads the clock right at the start (expl3's \everyjob, as in pdfLaTeX).
    expect(at.length).toBeGreaterThan(0);
    expect(at[0]! < 50n).toBe(true);
    gcNow();
  });

  test('0016: lfs.attributes asks for a full stat (0061: "size" for the size alone), lfs.attributes(f, "mode") and searches only probe', async () => {
    const lua = `out("size", lfs.attributes("data.txt").size) out("mode", lfs.attributes("data.txt", "mode")) out("s2", lfs.attributes("data.txt", "size")) out("found", kpse.find_file("data.txt"))`;
    const files = luaJob(lua, { 'data.txt': '12345' });
    const dfs = newLuaFs(files);
    const r = await runLuaSliced(files, 2048, { fs: dfs, args: INI });
    expect(Object.fromEntries(tfLines(r.outputs.get('tf.txt')))).toEqual({ size: '5', mode: 'file', s2: '5', found: './data.txt' });
    const data = dfs.stats.filter((s) => s.path === '/p/data.txt').map((s) => s.reason);
    expect(data.filter((x) => x === 'full')).toHaveLength(1);   // the table: size and times
    expect(data.filter((x) => x === 'size')).toHaveLength(1);   // "size" alone (0061)
    expect(data.filter((x) => x === 'probe').length).toBeGreaterThanOrEqual(2);   // "mode", and kpathsea's search

    // LuaLaTeX: which files get a full stat (expl3's file lookups ask lfs for the size, as pdfLaTeX's \filesize).
    const latex = newLuaFs({ 'doc.tex': fixture('hello.tex') });
    await runLuaSliced({}, 2048, { fs: latex });
    const full = [...new Set(latex.stats.filter((s) => s.reason === 'full').map((s) => s.path))].sort();
    console.log(`LuaLaTeX hello.tex: full stats of ${full.join(', ')}; ${latex.stats.filter((s) => s.reason === 'probe').length} probes`);
    expect(full.length).toBeGreaterThan(0);
    // TeX files expl3 looked up, the font luaotfload checked against its cache (by time), and the cache directory.
    expect(full.every((p) => p.startsWith('/t/0/tex/') || p.startsWith('/t/0/fonts/') || p === '/v')).toBe(true);
    gcNow();
  });

  const PROC = `
out("execute", all(os.execute("echo hi")))
out("popen", all(io.popen("echo hi")))
out("spawn", all(os.spawn("echo hi")))
out("exec", all(os.exec("echo hi")))
`;

  test('processes: shell escape off -- LuaTeX refuses, the host is never asked', async () => {
    const asked: string[] = [];
    const r = await runLuaSliced(luaJob(PROC), 2048, { args: INI, events: { system: (c) => (asked.push(c), 0) } });
    expect(asked).toEqual([]);
    const got = Object.fromEntries(tfLines(r.outputs.get('tf.txt')));
    expect(got.execute).toMatch(/^nil,All command execution disabled\./);
    expect(got.popen).toMatch(/^nil,all command execution is disabled/);
    expect(got.spawn).toMatch(/^nil,All command execution disabled\./);
    expect(got.exec).toMatch(/^nil/);
    const stock = await runStockLua(luaJob(PROC), INI);
    expect(Object.fromEntries(tfLines(stock.outputs.get('tf.txt')))).toEqual(got);
  });

  test('processes: -shell-escape -- os.execute and os.spawn ask events.system; io.popen, os.exec, \\input| are refused', async () => {
    const args = ['-ini', '-interaction=nonstopmode', '-shell-escape', 'doc.tex'];
    for (const answer of [-1, 0]) {
      const asked: string[] = [];
      const files = luaJob(PROC);
      const r = await runLuaSliced(files, 2048, { args, events: { system: (c) => (asked.push(c), answer) } });
      expect(asked).toEqual(['echo hi', 'echo hi']);
      const got = Object.fromEntries(tfLines(r.outputs.get('tf.txt')));
      expect(got.execute).toMatch(new RegExp(`^${answer}(,|$)`));
      expect(got.popen).toMatch(/^nil,echo hi: Operation not permitted/);
      expect(got.spawn).toMatch(answer === 0 ? /^0(,|$)/ : /^nil,echo: Operation not permitted/);
      expect(got.exec).toMatch(/^nil/);
    }
    // \input|"cmd": a pipe, refused; the job goes on as for a missing file.
    const asked: string[] = [];
    const dfs = newLuaFs({ 'doc.tex': iniDoc('\\input|"echo hi" ') });
    let status: number | undefined;
    try {
      status = (await runLuaSliced({}, 2048, { fs: dfs, args, events: { system: (c) => (asked.push(c), 0) } })).status;
    } catch (x) {
      status = (x as EngineExitError).status;
    }
    expect(asked).toEqual([]);
    expect(status).toBe(1);
    expect(dec.decode(dfs.written('/p/doc.log'))).toMatch(/I can't find file `"\|echo hi"'|I can't find file `\|echo hi'/);
  });

  test('processes: restricted shell escape -- nothing on the (empty) list, the host is never asked', async () => {
    const asked: string[] = [];
    const r = await runLuaSliced(luaJob(PROC + 'out("kpsewhich", all(os.execute("kpsewhich article.cls")))\n'), 2048, {
      args: ['-ini', '-interaction=nonstopmode', '-shell-restricted', 'doc.tex'],
      events: { system: (c) => (asked.push(c), 0) },
    });
    expect(asked).toEqual([]);
    expect(tfLines(r.outputs.get('tf.txt')).get('kpsewhich')).toMatch(/^nil,Command execution disabled via shell_escape='p'/);
  });

  test('the environment: exactly what the host gave, plus what LuaTeX and kpathsea set', async () => {
    const env = { ...LUA_ENV, TFTEST: 'a value with spaces' };
    const lua = `local k = {} for n, v in pairs(os.env) do k[#k + 1] = n .. ":" .. v end table.sort(k) out("env", table.concat(k, "|"))
for _, n in ipairs({"USER", "LOGNAME", "PWD", "_", "TFTEST", "PATH", "HOME"}) do out(n, os.getenv(n)) end`;
    const dfs = newLuaFs(luaJob(lua));
    const e = await newLuaEngine(dfs, { env });
    e.boot(INI);
    runEnd(e);
    expect(e.finish()).toBe(0);
    const got = tfLines(dfs.written('/p/tf.txt'));
    // kpathsea's engine: LuaHBTeX's is luahbtex, as TeX Live's
    const want = { ...env, LC_COLLATE: 'C', LC_CTYPE: 'C', LC_NUMERIC: 'C', engine: LUA_BUILD };
    const wantList = Object.entries(want).map(([n, v]) => `${n}:${v}`).sort().join('|');
    expect(got.get('env')).toBe(wantList);
    expect(Object.fromEntries([...got].filter(([k]) => k !== 'env'))).toEqual({
      USER: 'nil', LOGNAME: 'nil', PWD: 'nil', _: 'nil', TFTEST: 'a value with spaces', PATH: '/bin', HOME: '/home',
    });
  });

  test('the file system: Lua\'s file operations go through the VFS, as on MEMFS, into the overlay only', async () => {
    const lua = `
local f = io.open("a.txt", "w") f:write("abc\\n") f:close()
out("rename", all(os.rename("a.txt", "b.txt")))
out("a exists", io.open("a.txt") ~= nil)
local g = io.open("b.txt") out("b", g:read("a")) g:close()
out("mkdir", all(lfs.mkdir("sub")))
local h = io.open("sub/c.txt", "w") h:write("in sub") h:close()
local names = {} for n in lfs.dir("sub") do names[#names + 1] = n end table.sort(names) out("dir", table.concat(names, " "))
out("attr", lfs.attributes("b.txt", "size") .. " " .. lfs.attributes("sub", "mode") .. " " .. lfs.attributes("sub/c.txt", "mode"))
out("remove", all(os.remove("b.txt")))
out("b exists", io.open("b.txt") ~= nil)
out("rmdir", all(lfs.rmdir("sub")))
lfs.mkdir("empty") out("rmdir empty", all(lfs.rmdir("empty"))) out("empty gone", lfs.attributes("empty", "mode"))
out("cwd", lfs.currentdir())
local t = os.tmpname() out("tmpname", t:match("^/tmp/lua_") ~= nil)
out("tmp writable", io.open(t, "w") ~= nil)
out("touch", all(lfs.touch("sub/c.txt", 1000000000, 1000000000)))
out("outside", all(io.open("/t/0/tex/latex/base/article.cls", "w")))
out("abs read", io.open("/t/0/tex/latex/base/article.cls") ~= nil)
`;
    const files = luaJob(lua);
    const dfs = newLuaFs(files);
    const r = await runLuaSliced(files, 2048, { fs: dfs, args: INI });
    const got = Object.fromEntries(tfLines(r.outputs.get('tf.txt')));
    const stock = await runStockLua(files, INI);
    expect(got).toEqual(Object.fromEntries(tfLines(stock.outputs.get('tf.txt'))));
    expect(got).toMatchObject({ rename: 'true', 'a exists': 'false', b: 'abc\\n', mkdir: 'true', remove: 'true', 'b exists': 'false', cwd: '/p' });
    // Written: the log, sub/c.txt, and the file os.tmpname made (mkstemp) in /tmp. a.txt and b.txt are gone.
    const written = [...dfs.outputs().keys()].sort();
    expect(written.filter((p) => !p.startsWith('/tmp/'))).toEqual(['/p/doc.log', '/p/sub/c.txt', '/p/tf.txt']);
    expect(written.filter((p) => p.startsWith('/tmp/'))).toHaveLength(1);
    // lfs.touch succeeds, but the VFS keeps no times: every file it holds has its fixed time.
    const stockTouched = tfLines(stock.outputs.get('tf.txt')).get('touch');
    expect(stockTouched).toBe('true');
  });

  test('the network: luasocket connects nowhere, names resolve to nothing', async () => {
    const lua = `
local socket = require("socket")
out("connect", tostring(select(2, socket.connect("127.0.0.1", 80))))
local tcp = socket.tcp() out("tcp", tostring(tcp))
out("toip", tostring(socket.dns.toip("example.com")))
out("gettime", socket.gettime())
`;
    const r = await runLuaSliced(luaJob(lua), 2048, { args: ['-ini', '-interaction=nonstopmode', '-shell-escape', 'doc.tex'] });
    const got = Object.fromEntries(tfLines(r.outputs.get('tf.txt')));
    expect(got.connect).not.toBe('nil');   // an error message, no connection
    expect(got.tcp).toMatch(/^nil|tcp\{master\}/);
    expect(['nil', '0.0.0.0']).toContain(got.toip);
    expect(got.gettime).toBe(`${SDE}.0`);
    console.log('luasocket under the import replacements:', JSON.stringify(got));
  });
});
