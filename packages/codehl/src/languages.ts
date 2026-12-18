/**
 * The languages TeXforge highlights: CodeMirror's stream modes (`@codemirror/legacy-modes`),
 * each known by the names minted gives Pygments' lexers, the names listings gives its languages
 * (`language=[Sharp]C`), and file extensions. One table serves the editor and latexminted.
 *
 * A name is looked up case-insensitively. Pygments' names are its lexers' aliases (`python`,
 * `py`, `c++`, …). listings' names are its `lstlang*.sty` languages, with a dialect in brackets
 * before the name (`[Objective]C`, `[LaTeX]TeX`); a dialect TeXforge does not tell apart falls back
 * to the language.
 */

import type { StreamParser } from '@codemirror/streamparser';

import { c, cpp, csharp, dart, java, kotlin, objectiveC, objectiveCpp, scala } from '@codemirror/legacy-modes/mode/clike';
import { clojure } from '@codemirror/legacy-modes/mode/clojure';
import { cmake } from '@codemirror/legacy-modes/mode/cmake';
import { cobol } from '@codemirror/legacy-modes/mode/cobol';
import { coffeeScript } from '@codemirror/legacy-modes/mode/coffeescript';
import { commonLisp } from '@codemirror/legacy-modes/mode/commonlisp';
import { crystal } from '@codemirror/legacy-modes/mode/crystal';
import { css, less, sCSS } from '@codemirror/legacy-modes/mode/css';
import { d } from '@codemirror/legacy-modes/mode/d';
import { diff } from '@codemirror/legacy-modes/mode/diff';
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile';
import { eiffel } from '@codemirror/legacy-modes/mode/eiffel';
import { elm } from '@codemirror/legacy-modes/mode/elm';
import { erlang } from '@codemirror/legacy-modes/mode/erlang';
import { fortran } from '@codemirror/legacy-modes/mode/fortran';
import { gas } from '@codemirror/legacy-modes/mode/gas';
import { go } from '@codemirror/legacy-modes/mode/go';
import { groovy } from '@codemirror/legacy-modes/mode/groovy';
import { haskell } from '@codemirror/legacy-modes/mode/haskell';
import { haxe } from '@codemirror/legacy-modes/mode/haxe';
import { http } from '@codemirror/legacy-modes/mode/http';
import { javascript, json, typescript } from '@codemirror/legacy-modes/mode/javascript';
import { jinja2 } from '@codemirror/legacy-modes/mode/jinja2';
import { julia } from '@codemirror/legacy-modes/mode/julia';
import { lua } from '@codemirror/legacy-modes/mode/lua';
import { mathematica } from '@codemirror/legacy-modes/mode/mathematica';
import { fSharp, oCaml, sml } from '@codemirror/legacy-modes/mode/mllike';
import { modelica } from '@codemirror/legacy-modes/mode/modelica';
import { nginx } from '@codemirror/legacy-modes/mode/nginx';
import { octave } from '@codemirror/legacy-modes/mode/octave';
import { pascal } from '@codemirror/legacy-modes/mode/pascal';
import { perl } from '@codemirror/legacy-modes/mode/perl';
import { powerShell } from '@codemirror/legacy-modes/mode/powershell';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { protobuf } from '@codemirror/legacy-modes/mode/protobuf';
import { puppet } from '@codemirror/legacy-modes/mode/puppet';
import { python } from '@codemirror/legacy-modes/mode/python';
import { r } from '@codemirror/legacy-modes/mode/r';
import { ruby } from '@codemirror/legacy-modes/mode/ruby';
import { rust } from '@codemirror/legacy-modes/mode/rust';
import { sas } from '@codemirror/legacy-modes/mode/sas';
import { sass } from '@codemirror/legacy-modes/mode/sass';
import { scheme } from '@codemirror/legacy-modes/mode/scheme';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { smalltalk } from '@codemirror/legacy-modes/mode/smalltalk';
import { sparql } from '@codemirror/legacy-modes/mode/sparql';
import { msSQL, mySQL, pgSQL, plSQL, sqlite, standardSQL } from '@codemirror/legacy-modes/mode/sql';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { swift } from '@codemirror/legacy-modes/mode/swift';
import { tcl } from '@codemirror/legacy-modes/mode/tcl';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import { troff } from '@codemirror/legacy-modes/mode/troff';
import { turtle } from '@codemirror/legacy-modes/mode/turtle';
import { vb } from '@codemirror/legacy-modes/mode/vb';
import { vbScript } from '@codemirror/legacy-modes/mode/vbscript';
import { verilog } from '@codemirror/legacy-modes/mode/verilog';
import { vhdl } from '@codemirror/legacy-modes/mode/vhdl';
import { wast } from '@codemirror/legacy-modes/mode/wast';
import { html, xml } from '@codemirror/legacy-modes/mode/xml';
import { xQuery } from '@codemirror/legacy-modes/mode/xquery';
import { yaml } from '@codemirror/legacy-modes/mode/yaml';
import { z80 } from '@codemirror/legacy-modes/mode/z80';

export interface Language {
  /** The name shown (the Insert menu, the help, messages). */
  name: string;
  mode: StreamParser<unknown>;
  /** Pygments lexer names and aliases (lower case). */
  pygments: readonly string[];
  /** listings language names (lower case), each optionally `[dialect]name`. */
  listings: readonly string[];
  /** File name extensions, without the dot. */
  extensions: readonly string[];
  /** Pygments token types for CodeMirror token names that mean something else in this language. */
  tokens?: Readonly<Record<string, string>>;
}

const DECORATORS = { meta: 'Name.Decorator' };
const KEYS = { property: 'Name.Tag', def: 'Name.Tag', atom: 'Keyword.Constant' };

const L = (
  name: string,
  mode: StreamParser<unknown> | StreamParser<never>,
  pygments: string[],
  listings: string[],
  extensions: string[],
  tokens?: Record<string, string>,
): Language => ({ name, mode: mode as StreamParser<unknown>, pygments, listings, extensions, ...(tokens ? { tokens } : {}) });

export const LANGUAGES: readonly Language[] = [
  L('Python', python, ['python', 'py', 'sage', 'python3', 'py3', 'bazel', 'starlark', 'pyi', 'python2', 'py2', 'pycon', 'ipython', 'ipython3'], ['python'], ['py', 'pyw', 'pyi', 'sage'], DECORATORS),
  L('C', c, ['c', 'h'], ['c', '[ansi]c', '[handel]c'], ['c', 'h']),
  L('C++', cpp, ['cpp', 'c++', 'cxx', 'hpp', 'arduino', 'ino', 'cuda', 'cu'], ['c++', '[ansi]c++', '[iso]c++', '[gnu]c++', '[visual]c++', '[11]c++'], ['cpp', 'cc', 'cxx', 'hpp', 'hh', 'hxx', 'ino', 'cu']),
  L('C#', csharp, ['csharp', 'c#', 'cs'], ['[sharp]c'], ['cs']),
  L('Objective-C', objectiveC, ['objective-c', 'objectivec', 'obj-c', 'objc'], ['[objective]c'], []),
  L('Objective-C++', objectiveCpp, ['objective-c++', 'objectivec++', 'obj-c++', 'objc++'], [], ['mm']),
  L('Java', java, ['java'], ['java', '[aspectj]java'], ['java'], DECORATORS),
  L('Kotlin', kotlin, ['kotlin'], [], ['kt', 'kts'], DECORATORS),
  L('Scala', scala, ['scala'], ['scala'], ['scala', 'sc'], DECORATORS),
  L('Dart', dart, ['dart'], [], ['dart'], DECORATORS),
  L('JavaScript', javascript, ['javascript', 'js', 'jsx', 'react', 'mjs', 'cjs', 'node', 'nodejs'], ['javascript', 'js'], ['js', 'mjs', 'cjs', 'jsx']),
  L('TypeScript', typescript, ['typescript', 'ts', 'tsx'], ['typescript'], ['ts', 'tsx', 'mts', 'cts'], DECORATORS),
  L('JSON', json, ['json', 'json-object', 'jsonld', 'json-ld', 'jsonc'], ['json'], ['json', 'jsonc', 'jsonld'], KEYS),
  L('Go', go, ['go', 'golang'], ['go'], ['go']),
  L('Rust', rust, ['rust', 'rs'], ['rust'], ['rs']),
  L('Swift', swift, ['swift'], ['swift'], ['swift']),
  L('Ruby', ruby, ['ruby', 'rb', 'duby', 'rbcon', 'irb'], ['ruby'], ['rb', 'rake', 'gemspec']),
  L('Crystal', crystal, ['cr', 'crystal'], [], ['cr']),
  L('Perl', perl, ['perl', 'pl', 'perl6', 'pl6', 'raku'], ['perl'], ['pl', 'pm', 't']),
  L('Lua', lua, ['lua', 'luau'], ['lua', '[5.0]lua', '[5.1]lua', '[5.2]lua', '[5.3]lua'], ['lua']),
  L('Bash', shell, ['bash', 'sh', 'ksh', 'zsh', 'shell', 'openrc', 'console', 'shell-session', 'tcsh', 'csh', 'fish'], ['bash', 'sh', 'ksh', 'csh'], ['sh', 'bash', 'zsh', 'ksh', 'command'], { def: 'Name.Variable', attribute: 'Text' }),
  L('PowerShell', powerShell, ['powershell', 'pwsh', 'posh', 'ps1', 'psm1', 'pwsh-session', 'ps1con'], ['command.com', '[winxp]command.com'], ['ps1', 'psm1', 'psd1']),
  L('R', r, ['r', 'splus', 's', 'rconsole', 'rout'], ['r', 's', '[plus]s'], ['r', 'R']),
  L('Julia', julia, ['julia', 'jl', 'jlcon', 'julia-repl'], [], ['jl']),
  L('MATLAB', octave, ['matlab', 'matlabsession'], ['matlab'], ['m']),
  L('Octave', octave, ['octave', 'scilab'], ['octave', 'scilab'], []),
  L('Haskell', haskell, ['haskell', 'hs', 'literate-haskell', 'lhaskell', 'lhs', 'idris', 'agda'], ['haskell', 'miranda'], ['hs', 'lhs']),
  L('Elm', elm, ['elm'], [], ['elm']),
  L('OCaml', oCaml, ['ocaml', 'reasonml', 'reason'], ['caml', '[objective]caml', '[light]caml', 'ml'], ['ml', 'mli']),
  L('F#', fSharp, ['fsharp', 'f#'], [], ['fs', 'fsi', 'fsx']),
  L('Standard ML', sml, ['sml'], [], ['sml', 'sig', 'fun']),
  L('Erlang', erlang, ['erlang', 'erl', 'elixir', 'ex', 'exs', 'iex'], ['erlang'], ['erl', 'hrl', 'ex', 'exs']),
  L('Clojure', clojure, ['clojure', 'clj', 'clojurescript', 'cljs'], [], ['clj', 'cljs', 'cljc', 'edn']),
  L('Common Lisp', commonLisp, ['common-lisp', 'cl', 'lisp', 'emacs-lisp', 'elisp', 'emacs', 'newlisp', 'hylang'], ['lisp', '[auto]lisp'], ['lisp', 'lsp', 'cl', 'el']),
  L('Scheme', scheme, ['scheme', 'scm', 'racket', 'rkt'], [], ['scm', 'ss', 'rkt']),
  L('Fortran', fortran, ['fortran', 'f90', 'fortranfixed', 'f77'], ['fortran', '[77]fortran', '[90]fortran', '[95]fortran', '[03]fortran', '[08]fortran'], ['f', 'for', 'f90', 'f95', 'f03', 'f08']),
  L('Pascal', pascal, ['delphi', 'pas', 'pascal', 'objectpascal', 'freepascal'], ['pascal', 'delphi', '[borland6]pascal', '[standard]pascal', '[xsc]pascal'], ['pas', 'pp', 'dpr']),
  L('D', d, ['d'], [], ['d', 'di']),
  L('Visual Basic', vb, ['vb.net', 'vbnet', 'lobas', 'oobas', 'sobas', 'visual-basic', 'visualbasic', 'vba', 'basic'], ['basic', '[visual]basic'], ['vb', 'bas']),
  L('VBScript', vbScript, ['vbscript'], ['vbscript'], ['vbs']),
  L('Verilog', verilog, ['verilog', 'v', 'systemverilog', 'sv'], ['verilog'], ['v', 'sv', 'svh']),
  L('VHDL', vhdl, ['vhdl'], ['vhdl', '[ams]vhdl'], ['vhd', 'vhdl']),
  L('Tcl', tcl, ['tcl'], ['tcl', '[tk]tcl'], ['tcl', 'tk']),
  L('SQL', standardSQL, ['sql', 'sql+jinja', 'transactsql'], ['sql'], ['sql']),
  L('MySQL', mySQL, ['mysql', 'mariadb'], [], []),
  L('PostgreSQL', pgSQL, ['postgresql', 'postgres', 'psql', 'postgresql-console', 'plpgsql'], [], []),
  L('PL/SQL', plSQL, ['plsql'], [], []),
  L('T-SQL', msSQL, ['tsql', 't-sql'], [], []),
  L('SQLite', sqlite, ['sqlite3'], [], []),
  L('HTML', html, ['html', 'xhtml', 'html+jinja', 'htmldjango', 'html+django'], ['html'], ['html', 'htm', 'xhtml']),
  L('XML', xml, ['xml', 'xslt', 'xsd', 'svg', 'plist'], ['xml', 'xslt', 'ant'], ['xml', 'xsl', 'xslt', 'xsd', 'svg', 'plist']),
  L('CSS', css, ['css'], [], ['css'], { property: 'Keyword', def: 'Name.Class', qualifier: 'Name.Class', tag: 'Name.Tag', builtin: 'Name.Tag' }),
  L('SCSS', sCSS, ['scss'], [], ['scss'], { property: 'Keyword', def: 'Name.Class', qualifier: 'Name.Class' }),
  L('Sass', sass, ['sass'], [], ['sass']),
  L('Less', less, ['less'], [], ['less'], { property: 'Keyword', def: 'Name.Class', qualifier: 'Name.Class' }),
  L('YAML', yaml, ['yaml', 'yml'], [], ['yaml', 'yml'], KEYS),
  L('TOML', toml, ['toml'], [], ['toml'], KEYS),
  L('INI', properties, ['ini', 'cfg', 'dosini', 'properties', 'jproperties', 'desktop', 'systemd'], [], ['ini', 'cfg', 'properties', 'conf'], KEYS),
  L('Diff', diff, ['diff', 'udiff', 'patch'], [], ['diff', 'patch']),
  L('Dockerfile', dockerFile, ['docker', 'dockerfile'], [], ['dockerfile']),
  L('Nginx', nginx, ['nginx'], [], []),
  L('CMake', cmake, ['cmake'], [], ['cmake']),
  L('TeX', stex, ['tex', 'latex', 'context', 'bibtex', 'bib'], ['tex', '[latex]tex', '[plain]tex', '[alpha]tex', '[common]tex'], ['tex', 'sty', 'cls', 'ltx', 'dtx', 'ins', 'bib']),
  L('Groovy', groovy, ['groovy'], [], ['groovy', 'gradle']),
  L('CoffeeScript', coffeeScript, ['coffeescript', 'coffee-script', 'coffee'], [], ['coffee']),
  L('Haxe', haxe, ['haxe', 'hxsl', 'hx'], [], ['hx']),
  L('Protocol Buffers', protobuf, ['protobuf', 'proto'], [], ['proto']),
  L('Mathematica', mathematica, ['mathematica', 'mma', 'nb', 'wolfram'], ['mathematica', '[1.0]mathematica', '[3.0]mathematica', '[5.2]mathematica'], ['wl', 'nb']),
  L('Modelica', modelica, ['modelica'], [], ['mo']),
  L('COBOL', cobol, ['cobol', 'cobolfree'], ['cobol', '[1974]cobol', '[1985]cobol', '[ibm]cobol'], ['cob', 'cbl']),
  L('Eiffel', eiffel, ['eiffel'], ['eiffel'], ['e']),
  L('Smalltalk', smalltalk, ['smalltalk', 'squeak', 'st'], [], ['st']),
  L('SAS', sas, ['sas'], ['sas'], ['sas']),
  L('SPARQL', sparql, ['sparql'], ['sparql'], ['rq', 'sparql']),
  L('Turtle', turtle, ['turtle'], [], ['ttl']),
  L('XQuery', xQuery, ['xquery', 'xqy', 'xq', 'xql', 'xqm'], [], ['xq', 'xql', 'xqm', 'xqy', 'xquery']),
  L('Assembly', gas, ['gas', 'asm', 'nasm', 'tasm', 'armasm'], ['assembler', '[motorola68k]assembler', '[x86masm]assembler'], ['s', 'asm']),
  L('Z80', z80, ['z80'], [], ['z80']),
  L('WebAssembly', wast, ['wast', 'wat'], [], ['wat', 'wast']),
  L('HTTP', http, ['http'], [], []),
  L('Jinja', jinja2, ['django', 'jinja'], [], ['j2', 'jinja']),
  L('Puppet', puppet, ['puppet'], [], ['pp']),
  L('Troff', troff, ['groff', 'nroff', 'man'], [], ['man', 'roff']),
];

const byPygments = new Map<string, Language>();
const byListings = new Map<string, Language>();
const byExtension = new Map<string, Language>();
for (const l of LANGUAGES) {
  for (const n of l.pygments) if (!byPygments.has(n)) byPygments.set(n, l);
  for (const n of l.listings) if (!byListings.has(n)) byListings.set(n, l);
  for (const e of l.extensions) if (!byExtension.has(e.toLowerCase())) byExtension.set(e.toLowerCase(), l);
}

/** The language of a Pygments lexer name or alias (minted's `\begin{minted}{python}`), or null. */
export function languageForPygments(name: string): Language | null {
  return byPygments.get(name.trim().toLowerCase()) ?? null;
}

/**
 * The language of a listings `language=` value (`Python`, `[Sharp]C`, `{[LaTeX]TeX}`), or null. A
 * dialect TeXforge does not know falls back to the language without it.
 */
export function languageForListings(value: string): Language | null {
  const v = value.trim().replace(/^\{(.*)\}$/s, '$1').replace(/\s+/g, '').toLowerCase();
  const exact = byListings.get(v);
  if (exact) return exact;
  const m = /^\[[^\]]*\](.+)$/.exec(v);
  return m ? (byListings.get(m[1]!) ?? null) : null;
}

/** The language of a file name by its extension, or null. */
export function languageForFile(name: string): Language | null {
  const dot = name.lastIndexOf('.');
  if (dot < 0) return /^dockerfile$/i.test(name) ? byPygments.get('dockerfile')! : null;
  return byExtension.get(name.slice(dot + 1).toLowerCase()) ?? null;
}
