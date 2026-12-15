// Prepended to the measured build's raster-worker.js by test/perf/build.ts (never in the app). Keeps the MuPDF
// module's WebAssembly.Memory so that its size can be read, and counts live registrations of
// every FinalizationRegistry (mupdf.js frees its wrappers through one per class).
(() => {
  const S = (self.__perfWorker = { mem: null, regs: [], switches: {} });
  const keep = (r) => {
    const inst = r && (r.instance || r);
    const ex = inst && inst.exports;
    if (ex) for (const k of Object.keys(ex)) if (ex[k] instanceof WebAssembly.Memory) S.mem = ex[k];
    return r;
  };
  const wi = WebAssembly.instantiate;
  const ws = WebAssembly.instantiateStreaming;
  WebAssembly.instantiate = function (...a) {
    return wi.apply(this, a).then(keep);
  };
  if (ws)
    WebAssembly.instantiateStreaming = function (...a) {
      return ws.apply(this, a).then(keep);
    };
  const FR = FinalizationRegistry;
  self.FinalizationRegistry = class extends FR {
    constructor(cb) {
      const st = { name: '?', live: 0, made: 0, freed: 0, unreg: 0 };
      super((h) => {
        st.live--;
        st.freed++;
        cb(h);
      });
      S.regs.push(st);
      this.__st = st;
    }
    register(target, held, token) {
      const st = this.__st;
      if (st.name === '?' && target && target.constructor) st.name = target.constructor.name;
      st.live++;
      st.made++;
      return super.register(target, held, token);
    }
    unregister(token) {
      const r = super.unregister(token);
      if (r) {
        this.__st.live--;
        this.__st.unreg++;
      }
      return r;
    }
  };
  S.stats = () => ({ wasm: S.mem ? S.mem.buffer.byteLength : null, regs: S.regs.map((r) => ({ ...r })) });
})();
