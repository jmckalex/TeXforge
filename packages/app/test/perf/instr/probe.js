// Measurement probe for the window (handover/perf-app.md; added as an init script by test/perf/run.ts).
// Times are absolute ms (performance.timeOrigin + performance.now()), the clock of the core's log.
(() => {
  const T0 = performance.timeOrigin;
  const now = () => T0 + performance.now();
  const P = (window.__perf = {
    msgs: [], // one per message on a MessagePort: port, seq, at, deser, type, index, epoch, prov, bytes, h (each listener's ms)
    coreIds: [],
    keys: [], // { at (event timeStamp), start (handler), key, mut, frame }
    frames: [], // rAF times
    longtasks: [],
    loafs: [],
    worker: [], // posts to raster workers
    ctrl: [], // controller.receive: at, ms, type, index, version, changed
    bitmaps: [],
    metrics: [],
    mem: [],
  });
  const ids = new WeakMap();
  let nextId = 0;
  const pid = (p) => {
    let i = ids.get(p);
    if (i === undefined) ids.set(p, (i = nextId++));
    return i;
  };
  window.addEventListener(
    'message',
    (ev) => {
      const d = ev.data;
      if (d && d.type === 'texforge:core-port' && ev.ports.length === 1 && !d.__recorded) P.coreIds.push(pid(ev.ports[0]));
    },
    true,
  );
  const size = (m) => {
    if (!m || typeof m !== 'object') return 0;
    if (m.type === 'page') {
      const o = m.output || {};
      let b = 0;
      if (o.own) for (const x of o.own) b += x.bytes.byteLength;
      if (o.svg) b += o.svg.byteLength;
      if (o.bytes) b += o.bytes.byteLength;
      return b;
    }
    if (m.type === 'sync') return m.records.byteLength;
    if (m.type === 'resources') {
      let b = 0;
      for (const x of m.objects) b += x.bytes.byteLength;
      return b;
    }
    return 0;
  };
  const evs = new WeakMap();
  const seqs = new Map();
  const first = (e, port) => {
    const at = now();
    const t0 = performance.now();
    const d = e.data; // the first access deserialises (MessageEvent.data is lazy)
    const deser = performance.now() - t0;
    const id = pid(port);
    const seq = seqs.get(id) ?? 0;
    seqs.set(id, seq + 1);
    // (a de-duplicated link's markers, core/dedup.ts, count as the page or Sync they stand for)
    const type = d && (d.type === 'same-page' ? 'page' : d.type === 'same-sync' ? 'sync' : d.type);
    const r = { port: id, seq, at, deser, type, bytes: size(d), h: [] };
    if (type !== (d && d.type)) r.marker = true;
    if (d && d.index !== undefined) r.index = d.index;
    if (d && d.epoch !== undefined) r.epoch = d.epoch;
    if (d && d.provisional) r.prov = true;
    if (d && d.type === 'status') r.phase = d.phase;
    if (d && (d.type === 'page' || d.type === 'same-page')) r.versions = d.versions;
    P.msgs.push(r);
    evs.set(e, r);
    return r;
  };
  // Experiment switch (P.drop = 'pages' | 'all'): a page whose bytes the viewer already holds is
  // not delivered (unless it turns a provisional page final); with 'all', nor is an identical Sync.
  const held = new Map();
  const heldSync = new Map();
  const sameArr = (a, b) => {
    if (a.byteLength !== b.byteLength) return false;
    const x = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    const y = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
    return true;
  };
  const payload = (o) => (o.kind === 'pdf-objects' ? o.own.map((x) => x.bytes) : o.kind === 'svg' ? [o.svg] : [o.bytes]);
  const shouldDrop = (d) => {
    if (!d || typeof d !== 'object') return false;
    if (d.type === 'page') {
      const now = payload(d.output);
      const was = held.get(d.index);
      const prov = !!d.provisional;
      const same = was && was.parts.length === now.length && now.every((b, i) => sameArr(b, was.parts[i]));
      if (same && (prov || !was.prov)) return true;
      held.set(d.index, { parts: now, prov });
      return false;
    }
    if (d.type === 'sync' && P.drop === 'all') {
      const was = heldSync.get(d.index);
      if (was && sameArr(was, d.records)) return true;
      heldSync.set(d.index, d.records);
    }
    return false;
  };
  P.drop = null;
  P.dropped = 0;
  const wrap = (port, fn) =>
    function (e) {
      const r = evs.get(e) ?? first(e, port);
      if (P.drop && P.coreIds.length && pid(port) === P.coreIds[P.coreIds.length - 1]) {
        if (r.drop === undefined) {
          r.drop = shouldDrop(e.data);
          if (r.drop) P.dropped++;
        }
        if (r.drop) return;
      }
      const t0 = performance.now();
      try {
        return fn.call(this, e);
      } finally {
        r.h.push(performance.now() - t0);
      }
    };
  const wrapped = new WeakMap();
  const add = MessagePort.prototype.addEventListener;
  const remove = MessagePort.prototype.removeEventListener;
  MessagePort.prototype.addEventListener = function (type, fn, opts) {
    if (type === 'message' && typeof fn === 'function') {
      let w = wrapped.get(fn);
      if (!w) wrapped.set(fn, (w = wrap(this, fn)));
      return add.call(this, type, w, opts);
    }
    return add.call(this, type, fn, opts);
  };
  MessagePort.prototype.removeEventListener = function (type, fn, opts) {
    return remove.call(this, type, (type === 'message' && wrapped.get(fn)) || fn, opts);
  };
  const desc = Object.getOwnPropertyDescriptor(MessagePort.prototype, 'onmessage');
  Object.defineProperty(MessagePort.prototype, 'onmessage', {
    configurable: true,
    enumerable: desc.enumerable,
    get() {
      return desc.get.call(this);
    },
    set(fn) {
      desc.set.call(this, typeof fn === 'function' ? wrap(this, fn) : fn);
    },
  });

  // edits leaving the window (the version each key made), and other client messages
  P.out = [];
  const ppost = MessagePort.prototype.postMessage;
  MessagePort.prototype.postMessage = function (m, t) {
    try {
      if (m && typeof m === 'object' && typeof m.type === 'string' && m.type !== 'texforge:core-port') {
        const r = { at: now(), type: m.type };
        if (m.type === 'files') {
          r.changes = m.changes.map((c) => [c.file, c.version, c.edits ? c.edits.length : -1]);
          // what the editor sent: each edit's range and inserted text (the hard-wrap filter may refill a paragraph)
          const td = new TextDecoder();
          r.edits = m.changes.map((c) => (c.edits ? c.edits.map((e) => [e.from, e.to, td.decode(e.insert)]) : c.text ? ['text', c.text.byteLength] : null));
        }
        if (m.type === 'view') r.cursor = m.cursor ? [m.cursor.file, m.cursor.line] : null;
        P.out.push(r);
      }
    } catch {}
    return t === undefined ? ppost.call(this, m) : ppost.call(this, m, t);
  };

  // keys, and the frame in which the editor shows each
  let waiting = [];
  document.addEventListener(
    'keydown',
    (e) => {
      const k = { at: T0 + e.timeStamp, start: now(), key: e.key };
      P.keys.push(k);
      waiting.push(k);
    },
    true,
  );
  const glyph = new MutationObserver((records) => {
    if (waiting.length === 0) return;
    let ours = false;
    for (const r of records) {
      const n = r.target.nodeType === 1 ? r.target : r.target.parentElement;
      if (n && n.closest && n.closest('.cm-content')) {
        ours = true;
        break;
      }
    }
    if (!ours) return;
    const t = now();
    const ks = waiting;
    waiting = [];
    for (const k of ks) k.mut = t;
    requestAnimationFrame(() => {
      const f = now();
      for (const k of ks) k.frame = f;
    });
  });
  // the editor is in a shadow root: its content element is observed when the driver hands it over
  P.observeEditor = (el) => glyph.observe(el, { subtree: true, childList: true, characterData: true });
  // DOM mutations by area (counts only)
  P.mut = { inspector: 0, pages: 0, viewer: 0, other: 0 };
  const counter = new MutationObserver((records) => {
    for (const r of records) {
      const n = r.target.nodeType === 1 ? r.target : r.target.parentElement;
      if (!n || !n.closest) continue;
      if (n.closest('.tfv-inspector')) P.mut.inspector++;
      else if (n.closest('[data-testid="viewer-page"]')) P.mut.pages++;
      else if (n.closest('.tfv-root')) P.mut.viewer++;
      else P.mut.other++;
    }
  });
  const startCounter = () => {
    if (!document.body) return void setTimeout(startCounter, 50);
    counter.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  };
  startCounter();

  // frames
  const frame = () => {
    if (P.frames.length < 400000) P.frames.push(now());
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  // long tasks and long animation frames (with the scripts that ran)
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) P.longtasks.push({ at: T0 + e.startTime, ms: e.duration });
    }).observe({ type: 'longtask', buffered: true });
  } catch {}
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        P.loafs.push({
          at: T0 + e.startTime,
          ms: e.duration,
          block: e.blockingDuration,
          render: e.renderStart ? e.startTime + e.duration - e.renderStart : 0,
          style: e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0,
          scripts: (e.scripts || []).map((s) => ({ ms: s.duration, inv: s.invoker, type: s.invokerType, src: (s.sourceFunctionName || '') + '@' + (s.sourceURL || '').split('/').pop() + ':' + (s.sourceCharPosition ?? ''), forced: s.forcedStyleAndLayoutDuration })),
        });
      }
    }).observe({ type: 'long-animation-frame', buffered: true });
  } catch {}

  // posts to the raster workers
  const wpost = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (m, t) {
    try {
      if (m && typeof m === 'object' && m.type) {
        const r = { at: now(), type: m.type };
        if (m.type === 'page') {
          r.index = m.index;
          r.version = m.version;
          r.bytes = size(m.page);
          if (m.render) r.req = [[m.render.index, m.render.version, m.render.scale, m.render.rect.width * m.render.rect.height, m.render.priority, m.render.job]];
        } else if (m.type === 'render') {
          r.req = m.requests.map((q) => [q.index, q.version, q.scale, q.rect.width * q.rect.height, q.priority, q.job]);
        } else if (m.type === 'resources') {
          r.bytes = m.objects.reduce((s, x) => s + x.bytes.byteLength, 0);
          r.objects = m.objects.length;
        } else if (m.type === 'cancel') r.jobs = m.jobs.length;
        P.worker.push(r);
      }
    } catch {}
    return t === undefined ? wpost.call(this, m) : wpost.call(this, m, t);
  };

  // the viewer's controller, once it exists: receive and worker messages timed, every metric kept
  P.hookViewer = () => {
    const el = [...document.querySelectorAll('*')].find((e) => e.texforgeViewer);
    if (!el) return false;
    const v = el.texforgeViewer;
    const c = v.controller;
    if (c.__perf) return true;
    c.__perf = true;
    const recv = c.receive.bind(c);
    c.receive = (m, arrivedAt) => {
      const at = arrivedAt ?? now();
      const t0 = performance.now();
      recv(m, at);
      const ms = performance.now() - t0;
      const r = { at, ms, type: m.type };
      if (m.type === 'page') {
        r.index = m.index;
        const held = c.model.page(m.index);
        r.version = held ? held.version : -1;
        r.versions = m.versions;
      } else if (m.index !== undefined) r.index = m.index;
      P.ctrl.push(r);
    };
    const wm = c.workerMessage.bind(c);
    c.workerMessage = (m, w) => {
      const t0 = performance.now();
      if (m.type === 'bitmap') P.bitmaps.push({ at: now(), w, job: m.job, index: m.index, version: m.version, scale: m.scale, px: m.rect.width * m.rect.height, t: m.timings });
      else if (m.type === 'dropped') P.bitmaps.push({ at: now(), w, dropped: m.jobs.length });
      wm(m, w);
      const last = P.bitmaps[P.bitmaps.length - 1];
      if (m.type === 'bitmap' && last) last.ms = performance.now() - t0;
    };
    const push = v.metrics.push.bind(v.metrics);
    v.metrics.push = (...xs) => {
      P.metrics.push(...xs);
      return push(...xs);
    };
    return true;
  };
  P.memory = (label) => {
    const m = performance.memory;
    P.mem.push({ at: now(), label, used: m ? m.usedJSHeapSize : null, total: m ? m.totalJSHeapSize : null });
  };
})();
