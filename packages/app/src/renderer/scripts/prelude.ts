/**
 * The `tf` interface inside the sandbox (docs/18 §6): JavaScript evaluated in each QuickJS
 * context before the snippet file's own code. It keeps a model of the document as the script
 * changes it (so that reading after a change sees it), collects the changes, and asks the window
 * for what needs it (`__call`, the one function the host gives the sandbox): questions, project
 * files, commands, typing, keys.
 *
 * `__begin(snapshot)` starts a run (sets `tf`, `match`, `t`), `__finish()` ends it and gives the
 * changes as JSON. Runs are one at a time (sandbox.ts queues them).
 */

export const PRELUDE = String.raw`
(function (G) {
  'use strict';
  var S = null, text = '', sels = [[0, 0]], effects = [], kind = 'command';

  function str(v) { return v == null ? '' : String(v); }
  function pos(v, what) {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > text.length)
      throw new RangeError((what || 'a position') + ' must be a whole number from 0 to ' + text.length + ', not ' + String(v));
    return v;
  }
  function onlyCommands(what) {
    if (kind !== 'command') throw new Error(what + ' is for commands; code in a snippet gives text');
  }
  function mapPos(p, from, to, len) {
    if (p < from) return p;
    if (p === from) return from === to ? from + len : from;
    if (p < to) return from + len;
    return p + len - (to - from);
  }
  function change(from, to, insert) {
    onlyCommands('Changing the document');
    from = pos(from, 'from'); to = pos(to, 'to');
    if (to < from) { var x = from; from = to; to = x; }
    insert = str(insert);
    text = text.slice(0, from) + insert + text.slice(to);
    sels = sels.map(function (r) { return [mapPos(r[0], from, to, insert.length), mapPos(r[1], from, to, insert.length)]; });
    effects.push({ k: 'change', from: from, to: to, insert: insert });
  }
  function ranges() {
    return sels.map(function (r) { var a = Math.min(r[0], r[1]), b = Math.max(r[0], r[1]); return { from: a, to: b, text: text.slice(a, b), empty: a === b }; });
  }
  function lineStarts() {
    var out = [0];
    for (var i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) out.push(i + 1);
    return out;
  }
  function lineOfOffset(off) {
    var starts = lineStarts(), lo = 0, hi = starts.length - 1;
    while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (starts[mid] <= off) lo = mid; else hi = mid - 1; }
    var from = starts[lo], end = text.indexOf('\n', from);
    var to = end < 0 ? text.length : end;
    return { number: lo + 1, from: from, to: to, text: text.slice(from, to) };
  }
  function expandReplacement(rep, m) {
    return rep.replace(/\$(\$|&|\d{1,2}|<([^>]*)>)/g, function (all, what, name) {
      if (what === '$') return '$';
      if (what === '&') return m[0];
      if (name !== undefined) return m.groups && m.groups[name] != null ? m.groups[name] : '';
      var n = Number(what);
      return n < m.length ? str(m[n]) : all;
    });
  }
  function freeze(o) { return Object.freeze(o); }

  /** A call to the window; the batch of changes so far goes with it when the call needs them applied. */
  function call(name, args, flush) {
    var payload = { args: args || [] };
    if (flush) { payload.batch = { effects: effects, sels: sels }; effects = []; }
    return G.__call(name, JSON.stringify(payload)).then(function (res) {
      var r = JSON.parse(res);
      if (r.snapshot) { text = r.snapshot.text; sels = r.snapshot.sels; }
      return r.value;
    });
  }

  var doc = freeze({
    get text() { return text; },
    get length() { return text.length; },
    get file() { return S.file; },
    get name() { return S.name; },
    get main() { return S.main; },
    get lines() { return text.split('\n'); },
    slice: function (from, to) { return text.slice(from, to); },
    lineAt: function (n) {
      var starts = lineStarts();
      if (typeof n !== 'number' || n < 1 || n > starts.length) throw new RangeError('line ' + n + ' is not in the document (1 to ' + starts.length + ')');
      return lineOfOffset(starts[n - 1]);
    },
    lineOf: function (offset) { return lineOfOffset(pos(offset, 'offset')); },
    replace: function (from, to, s) { change(from, to, s); },
    insert: function (at, s) { change(at, at, s); },
    setText: function (s) { change(0, text.length, s); },
    replaceAll: function (pattern, replacement) {
      onlyCommands('Changing the document');
      var re = pattern instanceof RegExp
        ? new RegExp(pattern.source, pattern.flags.indexOf('g') >= 0 ? pattern.flags : pattern.flags + 'g')
        : new RegExp(String(pattern).replace(/[.*+?^$()|[\]\\{}]/g, '\\$&'), 'g');
      var found = Array.from(text.matchAll(re));
      for (var i = found.length - 1; i >= 0; i--) {
        var m = found[i];
        var by = typeof replacement === 'function' ? str(replacement.apply(null, m.concat([m.index, text]))) : expandReplacement(str(replacement), m);
        change(m.index, m.index + m[0].length, by);
      }
      return found.length;
    }
  });

  var selection = freeze({
    get text() { return ranges()[0].text; },
    get from() { return ranges()[0].from; },
    get to() { return ranges()[0].to; },
    get empty() { return ranges()[0].empty; },
    get ranges() { return ranges(); },
    replace: function (s) {
      onlyCommands('Changing the selection');
      var rs = ranges(), out = [];
      for (var i = rs.length - 1; i >= 0; i--) change(rs[i].from, rs[i].to, s);
      // each replacement as it now stands
      var shift = 0;
      for (var j = 0; j < rs.length; j++) { var a = rs[j].from + shift; out.push([a, a + str(s).length]); shift += str(s).length - (rs[j].to - rs[j].from); }
      sels = out;
    },
    wrap: function (before, after) {
      onlyCommands('Changing the selection');
      before = str(before); after = str(after);
      var rs = ranges(), out = [], shift = 0;
      for (var i = rs.length - 1; i >= 0; i--) { change(rs[i].to, rs[i].to, after); change(rs[i].from, rs[i].from, before); }
      for (var j = 0; j < rs.length; j++) {
        var a = rs[j].from + shift + before.length;
        out.push([a, a + (rs[j].to - rs[j].from)]);
        shift += before.length + after.length;
      }
      sels = out;
    },
    set: function (from, to) { tf.select(from, to); }
  });

  var tf = {
    get doc() { return doc; },
    get selection() { return selection; },
    get selections() { return ranges(); },
    get cursor() {
      var off = sels[0][1], l = lineOfOffset(off);
      return freeze({ offset: off, line: l.number, column: off - l.from });
    },
    get line() {
      var off = sels[0][1], l = lineOfOffset(off);
      return freeze({ number: l.number, from: l.from, to: l.to, text: l.text, before: text.slice(l.from, off), after: text.slice(off, l.to) });
    },
    get context() { return S.context; },
    get labels() { return S.labels; },
    get citations() { return S.citations; },
    get packages() { return S.packages; },
    get preamble() { return S.preamble; },
    get match() { return S.match; },
    get visual() { return S.visual; },
    get trigger() { return S.match[0] || ''; },
    hasPackage: function (name) { return S.packages.indexOf(String(name)) >= 0; },
    insert: function (s) {
      onlyCommands('tf.insert');
      var rs = ranges(), out = [], shift = 0;
      s = str(s);
      for (var i = rs.length - 1; i >= 0; i--) change(rs[i].from, rs[i].to, s);
      for (var j = 0; j < rs.length; j++) { var a = rs[j].from + shift + s.length; out.push([a, a]); shift += s.length - (rs[j].to - rs[j].from); }
      sels = out;
    },
    select: function (from, to) {
      from = pos(from, 'from');
      to = to === undefined ? from : pos(to, 'to');
      sels = [[from, to]];
    },
    message: function (s) { effects.push({ k: 'message', text: str(s).slice(0, 500) }); },
    ask: function (question, initial) { return call('ask', [str(question), initial == null ? '' : str(initial)], false); },
    choose: function (items, title) {
      if (!Array.isArray(items)) throw new TypeError('tf.choose needs an array of items');
      var shown = items.map(function (it) { return typeof it === 'object' && it !== null ? { label: str(it.label), detail: str(it.detail) } : { label: str(it), detail: '' }; });
      return call('choose', [shown, title == null ? '' : str(title)], false).then(function (i) {
        if (i == null) return null;
        var it = items[i];
        return typeof it === 'object' && it !== null && 'value' in it ? it.value : it;
      });
    },
    project: freeze({
      read: function (path) { return call('read', [str(path)], false); },
      files: function (pattern) { return call('files', [pattern == null ? '' : str(pattern)], false); },
      get main() { return S.main; },
    }),
    run: function (id) { onlyCommands('tf.run'); return call('run', [str(id)], true); },
    type: function (s) { onlyCommands('tf.type'); return call('type', [str(s)], true); },
    keys: function () { onlyCommands('tf.keys'); return call('keys', Array.prototype.slice.call(arguments).map(str), true); },
    snippet: function (body) { onlyCommands('tf.snippet'); return call('snippet', [str(body)], true); },
    ensurePackage: function (name, options) {
      if (kind === 'live' || kind === 'condition') throw new Error('tf.ensurePackage is not for live code or conditions');
      return call('package', [str(name), options == null ? '' : str(options)], true);
    },
    escapeRegExp: function (s) { return str(s).replace(/[.*+?^$()|[\]\\{}]/g, '\\$&'); },
    slug: function (s) {
      return str(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\\[A-Za-z]+\s*/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
    }
  };
  Object.freeze(tf);

  G.__begin = function (json) {
    S = JSON.parse(json);
    kind = S.kind; text = S.text; sels = S.sels.length ? S.sels : [[0, 0]]; effects = [];
    G.tf = tf;
    G.match = S.match;
    G.t = S.fields || [];
  };
  G.__finish = function () {
    var out = JSON.stringify({ effects: effects, sels: sels });
    effects = [];
    return out;
  };
  G.tex = String.raw;
})(globalThis);
`;
