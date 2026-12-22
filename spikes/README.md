# Spikes

Experiments that answered a feasibility question. Kept runnable, not
maintained as product code. Results are recorded in
`docs/15-verified-findings.md`.

## checkpoint-resume

**Question:** can a running TeX engine, compiled to WebAssembly, be paused at
the top of its main loop, have its memory copied, be rolled back or restored
into a fresh instance, and continue to byte-identical output?

**Answer:** yes, for pdfTeX and LuaTeX.

```sh
cd checkpoint-resume
bash pdftex/build.sh && (cd pdftex && node spike.mjs && node delta.mjs)
bash luatex/build.sh && (cd luatex && node spike-lua.mjs all)    # lm | garamond | all
```

Needs Emscripten 6.0.9 (`EMSDK_BIN`, default `~/emsdk/upstream/emscripten`)
and a built `mp-tikz-wasm` checkout (`MPTIKZ_DIR`, default beside this
repository). Nothing there is modified: the build copies the files it
patches into `build/` here and links against mp-tikz-wasm's existing
objects.

| File | Is |
| --- | --- |
| `pdftex/patch-pdftex0.py` | The patch to web2c's generated `pdftex0.c`: hook at `big_switch`, `tf_resume()`, page hook. Anchors must match exactly once. |
| `pdftex/tf_glue.c` | Globals and the JavaScript hooks (kept out of `pdftex0.c`, which cannot include `emscripten.h`) |
| `pdftex/spike.mjs` | Tests A–E: reference, pause and resume, rollback, fresh instance, memory touched per page |
| `pdftex/delta.mjs` | How large a per-page delta is under different encodings |
| `luatex/0001-…patch`, `0002-…patch` | The same hooks for LuaTeX's `maincontrol.c` and `pdfshipout.c`, with the nesting guard |
| `luatex/spike-lua.mjs` | The same tests, with Latin Modern and with fontspec + EB Garamond |

The spikes yield by throwing Emscripten's `'unwind'` from a host call. The
production interface returns from `main_control` instead
(`docs/04-engine-abi.md` §2).

## context

**Question:** can TeXforge typeset ConTeXt: MkIV on its own LuaTeX, LMTX on
LuaMetaTeX compiled to WebAssembly?

**Answer:** both run and give the same pages as the native programs. MkIV
needs two fixed ConTeXt Lua files (TeX Live 2025's MkIV is broken natively
too); LuaMetaTeX compiles with Emscripten unchanged. Results, timings and a
plan: `handover/context-trial.md` (not published; the commands are there).

| File | Is |
| --- | --- |
| `context/hello.tex` | The made-up test document |
| `context/native.sh` | Native ConTeXt from TeX Live, every cache in a scratch folder, timed |
| `context/fix-mkiv.sh` | Fixed copies of MkIV's `trac-vis.lua` and `node-syn.lua` |
| `context/wasm-mkiv.ts` | MkIV on tfluatex through engine-wasm's `Engine` and `DirFs`: file database, format, passes, sliced and preview modes, an error |
| `context/build-lmtx-wasm.sh` | LuaMetaTeX from TeX Live's source zip, built with Emscripten |
| `context/wasm-lmtx.sh` | LMTX on that build: file database, format, passes |
