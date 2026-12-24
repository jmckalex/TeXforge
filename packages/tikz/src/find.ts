/**
 * Pictures in a buffer (docs/22 §3.1, `picturesIn`): each `tikzpicture` environment (or plain
 * TeX's `\tikzpicture … \endtikzpicture`) and each inline `\tikz` outside comments and verbatim text, and whether it lies in a macro's definition
 * (then it is typeset where the macro is used, and cannot be linked to its text here, §1.6).
 * Pictures inside a picture (in a node's text) belong to the outer one and are not listed.
 * A tikz-cd diagram (`tikzcd`, or plain TeX's `\tikzcd … \endtikzcd`) is a picture of kind
 * `diagram` (docs/24 §2.4), read by cd.ts.
 */

export interface FoundPicture {
  /**
   * library: an environment of a library that draws through TikZ (circuitikz's), shown as one block.
   * diagram: a tikz-cd diagram (docs/24), its `env` `tikzcd`; the picture window still refuses one
   * (`foundBlock` without `diagram`).
   */
  kind: 'environment' | 'inline' | 'library' | 'diagram';
  /** For a library environment or a diagram, its name. */
  env?: string;
  /** A diagram written in plain TeX's form, `\tikzcd … \endtikzcd`. */
  plain?: true;
  /** From `\begin{tikzpicture}` (`\tikzpicture`, `\tikz`) to after its `\end{tikzpicture}` (`\endtikzpicture`, its `;` or group). */
  from: number;
  to: number;
  /** Its end was found (else `to` is the end of the text, or of the `\tikz` command). */
  closed: boolean;
  /** 1-based line of `from`. */
  line: number;
  /** Inside the body of a definition (`\newcommand`, `\def`, …). */
  inDefinition: boolean;
  /** An inline `\tikz` (kind `inline`): the parser reads it as a picture (stage 8a, inline.ts). */
  inline?: true;
}

const VERBATIM = new Set(['verbatim', 'verbatim*', 'Verbatim', 'Verbatim*', 'lstlisting', 'minted', 'comment', 'filecontents', 'filecontents*', 'BVerbatim', 'LVerbatim']);
const DEFINING = new Set(['def', 'gdef', 'edef', 'xdef', 'newcommand', 'renewcommand', 'providecommand', 'DeclareRobustCommand', 'NewDocumentCommand', 'RenewDocumentCommand', 'ProvideDocumentCommand', 'DeclareDocumentCommand', 'newenvironment', 'renewenvironment', 'NewDocumentEnvironment', 'RenewDocumentEnvironment', 'newsavebox', 'sbox', 'savebox']);

const isLetter = (c: string | undefined): boolean => c !== undefined && /[A-Za-z@]/.test(c);

function csAt(s: string, i: number): string | null {
  if (s[i] !== '\\') return null;
  let j = i + 1;
  if (!isLetter(s[j])) return j < s.length ? s[j]! : null;
  while (isLetter(s[j])) j++;
  return s.slice(i + 1, j);
}

/** After the group opening at i ({, [ or (): braces nest inside all; -1 if it does not close. */
function groupEnd(s: string, i: number): number {
  const o = s[i];
  const close = o === '{' ? '}' : o === '[' ? ']' : ')';
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    const c = s[j]!;
    if (c === '\\') j++;
    else if (c === '%') while (j < s.length && s[j] !== '\n') j++;
    else if (c === '{' && o !== '{') {
      const g = groupEnd(s, j);
      if (g < 0) return -1;
      j = g - 1;
    } else if (c === o) depth++;
    else if (c === close && --depth === 0) return j + 1;
  }
  return -1;
}

/** Where `\end{env}` matching an environment opened before i begins; -1 if none. */
function envEnd(s: string, env: string, i: number): number {
  const b = `\\begin{${env}}`;
  const e = `\\end{${env}}`;
  let depth = 1;
  for (let j = i; j < s.length; j++) {
    const c = s[j]!;
    if (c === '%') while (j < s.length && s[j] !== '\n') j++;
    else if (c === '\\') {
      if (s.startsWith(e, j)) {
        if (--depth === 0) return j;
      } else if (s.startsWith(b, j)) depth++;
      else j++;
    }
  }
  return -1;
}

/** Where plain TeX's `\endtikzpicture` (`\endtikzcd`) matching a `\tikzpicture` (`\tikzcd`) before i begins; -1 if none. */
function plainEnd(s: string, i: number, env = 'tikzpicture'): number {
  let depth = 1;
  for (let j = i; j < s.length; j++) {
    const c = s[j]!;
    if (c === '%') while (j < s.length && s[j] !== '\n') j++;
    else if (c === '\\') {
      const name = csAt(s, j);
      if (name === `end${env}` && --depth === 0) return j;
      if (name === env) depth++;
      j += name?.length ?? 1;
    }
  }
  return -1;
}

/** The end of a definition command's arguments starting at i (after its name). */
function definitionEnd(s: string, i: number, name: string): number {
  let j = i;
  if (s[j] === '*') j++;
  const tex = name === 'def' || name === 'gdef' || name === 'edef' || name === 'xdef';
  for (;;) {
    let k = j;
    while (k < s.length && (s[k] === ' ' || s[k] === '\t' || (s[k] === '\n' && s[k + 1] !== '\n'))) k++;
    const c = s[k];
    if (c === '{' || c === '[') {
      const g = groupEnd(s, k);
      if (g < 0) return s.length;
      j = g;
      if (tex && c === '{') return j;
    } else if (c === '\\' && j === i + (s[i] === '*' ? 1 : 0)) j = k + 1 + (csAt(s, k)?.length ?? 0);
    else if (tex && c === '#') j = k + 2;
    else if (tex && c !== undefined && c !== '{' && k < s.length) j = k + 1; // delimited parameter text
    else return j;
  }
}

function lineOf(s: string, offset: number, from: { at: number; line: number }): number {
  let n = from.line;
  for (let i = from.at; i < offset; i++) if (s.charCodeAt(i) === 10) n++;
  from.at = offset;
  from.line = n;
  return n;
}

/** The pictures of a buffer, in order. */
export function picturesIn(s: string): FoundPicture[] {
  const out: FoundPicture[] = [];
  const defs: Array<{ from: number; to: number }> = [];
  const lines = { at: 0, line: 1 };
  const inDef = (at: number): boolean => defs.some((d) => d.from <= at && at < d.to);
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '%') {
      while (i < s.length && s[i] !== '\n') i++;
      continue;
    }
    if (c !== '\\') continue;
    const name = csAt(s, i);
    if (name === null) continue;
    const after = i + 1 + name.length;
    if (name === 'verb' || name === 'verb*') {
      const d = s[after];
      const e = d ? s.indexOf(d, after + 1) : -1;
      i = e < 0 ? s.length : e;
      continue;
    }
    if (DEFINING.has(name)) {
      defs.push({ from: after, to: definitionEnd(s, after, name) });
      i = after - 1;
      continue;
    }
    if (name === 'begin' && s[after] === '{') {
      const g = groupEnd(s, after);
      if (g < 0) continue;
      const env = s.slice(after + 1, g - 1);
      if (VERBATIM.has(env)) {
        const e = envEnd(s, env, g);
        i = e < 0 ? s.length : e + env.length + 5;
        continue;
      }
      if (env === 'tikzpicture' || LIBRARY.has(env)) {
        const e = envEnd(s, env, g);
        const to = e < 0 ? s.length : e + `\\end{${env}}`.length;
        const at = { from: i, to, closed: e >= 0, line: lineOf(s, i, lines), inDefinition: inDef(i) };
        out.push(env === 'tikzpicture' ? { kind: 'environment', ...at } : { kind: env === 'tikzcd' ? 'diagram' : 'library', env, ...at });
        i = to - 1;
        continue;
      }
      i = g - 1;
      continue;
    }
    if (name === 'tikzpicture') {
      // plain TeX's form
      const e = plainEnd(s, after);
      const to = e < 0 ? s.length : e + '\\endtikzpicture'.length;
      out.push({ kind: 'environment', from: i, to, closed: e >= 0, line: lineOf(s, i, lines), inDefinition: inDef(i) });
      i = to - 1;
      continue;
    }
    if (name === 'tikzcd') {
      // plain TeX's form of a diagram
      const e = plainEnd(s, after, 'tikzcd');
      const to = e < 0 ? s.length : e + '\\endtikzcd'.length;
      out.push({ kind: 'diagram', env: 'tikzcd', plain: true, from: i, to, closed: e >= 0, line: lineOf(s, i, lines), inDefinition: inDef(i) });
      i = to - 1;
      continue;
    }
    if (name === 'tikz') {
      // \tikz[options] {…} or \tikz[options] path… ;
      let j = after;
      while (s[j] === ' ' || s[j] === '\t' || s[j] === '\n') j++;
      if (s[j] === '[') {
        const g = groupEnd(s, j);
        j = g < 0 ? s.length : g;
        while (s[j] === ' ' || s[j] === '\t' || s[j] === '\n') j++;
      }
      let to = -1;
      if (s[j] === '{') to = groupEnd(s, j);
      else
        for (let k = j; k < s.length; k++) {
          const d = s[k]!;
          if (d === '\\') k++;
          else if (d === '{' || d === '[' || d === '(') {
            const g = groupEnd(s, k);
            if (g < 0) break;
            k = g - 1;
          } else if (d === ';') {
            to = k + 1;
            break;
          } else if (d === '\n' && s[k + 1] === '\n') break;
        }
      out.push({ kind: 'inline', from: i, to: to < 0 ? after : to, closed: to >= 0, line: lineOf(s, i, lines), inDefinition: inDef(i), inline: true });
      i = (to < 0 ? after : to) - 1;
      continue;
    }
    i = after - 1;
  }
  return out;
}

/** The picture at an offset of the buffer (the cursor in it), or null. */
/** Environments of libraries that draw through TikZ: found, so that the report and the editor can say what they are (tikzcd's: a diagram). */
const LIBRARY: ReadonlySet<string> = new Set(['tikzcd', 'circuitikz']);

export function pictureAt(s: string, offset: number): FoundPicture | null {
  return picturesIn(s).find((p) => p.from <= offset && offset <= p.to) ?? null;
}
