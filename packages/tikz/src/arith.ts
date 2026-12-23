/**
 * A small part of pgfmath, for stage 8a's text (repeat.ts: `evaluate=… using …`, unrolled
 * coordinates; plot.ts): numbers, + − × ÷ ^, parentheses, `r` after a number in radians, and the
 * functions authors use in loops. Angles in degrees, as pgfmath's. Anything else (a macro, a unit, a
 * function it does not know) gives null: the text is then kept as it is.
 */

const FUNCS: Record<string, (...a: number[]) => number> = {
  sin: (x) => Math.sin((x * Math.PI) / 180),
  cos: (x) => Math.cos((x * Math.PI) / 180),
  tan: (x) => Math.tan((x * Math.PI) / 180),
  asin: (x) => (Math.asin(x) * 180) / Math.PI,
  acos: (x) => (Math.acos(x) * 180) / Math.PI,
  atan: (x) => (Math.atan(x) * 180) / Math.PI,
  atan2: (y, x) => (Math.atan2(y, x) * 180) / Math.PI,
  sqrt: Math.sqrt,
  abs: Math.abs,
  int: Math.trunc,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  mod: (a, b) => a % b,
  Mod: (a, b) => ((a % b) + b) % b,
  min: Math.min,
  max: Math.max,
  pow: Math.pow,
  exp: Math.exp,
  ln: Math.log,
  log10: Math.log10,
  deg: (x) => (x * 180) / Math.PI,
  rad: (x) => (x * Math.PI) / 180,
  veclen: (a, b) => Math.hypot(a, b),
};

/** The value of an expression, or null when it is not one this part of pgfmath reads. */
export function evaluate(src: string): number | null {
  const toks = src.match(/\d+\.?\d*|\.\d+|[A-Za-z]+[0-9]*|[-+*/^(),]|\S/g) ?? [];
  let i = 0;
  const peek = (): string | undefined => toks[i];
  const fail = (): never => {
    throw new Error('expression');
  };
  const expr = (): number => {
    let v = term();
    while (peek() === '+' || peek() === '-') v = toks[i++] === '+' ? v + term() : v - term();
    return v;
  };
  const term = (): number => {
    let v = power();
    while (peek() === '*' || peek() === '/') v = toks[i++] === '*' ? v * power() : v / power();
    return v;
  };
  // pgfmath's operator parser reduces equal precedences from the left: 2^3^2 is 64
  const power = (): number => {
    let v = unary();
    while (peek() === '^') {
      i++;
      v = Math.pow(v, unary());
    }
    return v;
  };
  const unary = (): number => {
    if (peek() === '-') {
      i++;
      return -unary();
    }
    if (peek() === '+') {
      i++;
      return unary();
    }
    const v = primary();
    if (peek() === 'r') {
      i++;
      return (v * 180) / Math.PI;
    }
    return v;
  };
  const primary = (): number => {
    const t = toks[i++];
    if (t === undefined) return fail();
    if (/^(?:\d|\.\d)/.test(t)) return Number(t);
    if (t === '(') {
      const v = expr();
      if (toks[i++] !== ')') fail();
      return v;
    }
    if (t === 'pi') return Math.PI;
    if (t === 'e' && peek() !== '(') return Math.E;
    const f = FUNCS[t];
    if (!f || toks[i++] !== '(') return fail();
    const args = [expr()];
    while (peek() === ',') {
      i++;
      args.push(expr());
    }
    if (toks[i++] !== ')') fail();
    return f(...args);
  };
  try {
    if (toks.length === 0) return null;
    const v = expr();
    return i === toks.length && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}
