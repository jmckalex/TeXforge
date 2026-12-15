// Preloaded (--import) into the resources test's child process: records every path the process
// gives to node:fs (sync, callback and promise forms, through the module object and the named
// exports alike) and every module it resolves, and writes them as JSON to TRACE_OUT at exit.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import module, { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';

const seen = new Set();
const note = (v) => {
  try {
    if (typeof v === 'string') seen.add(v);
    else if (v instanceof URL && v.protocol === 'file:') seen.add(fileURLToPath(v));
    else if (Buffer.isBuffer(v)) seen.add(v.toString());
  } catch {
    // not a path
  }
};
const wrapAll = (o) => {
  for (const k of Object.keys(o)) {
    const f = o[k];
    if (typeof f !== 'function' || /^[A-Z]/.test(k) || k === 'promises') continue;
    o[k] = function (...a) {
      note(a[0]);
      note(a[1]);
      return f.apply(this, a);
    };
    Object.defineProperties(o[k], Object.getOwnPropertyDescriptors(f));
  }
};
wrapAll(fs);
wrapAll(fs.promises);
if (fsp !== fs.promises) wrapAll(fsp);
syncBuiltinESMExports();

module.registerHooks({
  resolve(specifier, context, next) {
    const r = next(specifier, context);
    if (r.url.startsWith('file:')) seen.add(fileURLToPath(r.url));
    return r;
  },
});

const writeFileSync = fs.writeFileSync;
process.on('exit', () => {
  if (process.env.TRACE_OUT) writeFileSync(process.env.TRACE_OUT, JSON.stringify([...seen]));
});
