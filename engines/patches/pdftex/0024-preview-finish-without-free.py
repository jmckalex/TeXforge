"""0024 -- Preview: the end of a run gives the font map's trees back to nobody, pdfTeX
(docs/04-engine-abi.md §7.4).  The counterpart of LuaTeX's 0024, which closes its Lua state
without freeing its blocks.

What: with TF_MODE_PREVIEW, fm_free (mapfile.c) returns without destroying tfm_tree, ps_tree and
ff_tree and their entries.  Its only caller is libpdffinish, at the very end of the job: the PDF
has been written, and what follows (closing the PDF file, the log's PDF statistics, closing the
log) reads none of the trees.  Everything else libpdffinish frees is freed as before, and a run
in another mode (the export) frees the trees the stock way.

Why it is safe: after tf_finish the instance never runs again on that memory.  A finished engine
cannot be booted again (Engine.boot wants a new one) nor run (EngineHost.slice wants a host that
is 'ready', which only a boot of a new engine or a checkpoint's restore makes), and a restore
writes the whole memory back.  So the entries are never handed out again, and nothing reads the
allocator's lists before they are replaced.  Nothing more is allocated than before (the entries
were already there), so the most memory a run used does not change; it is only not given back to
an allocator that would be thrown away.  Nothing is printed either way.

Why: TeX Live's pdftex.map makes trees of 46,000 entries, and freeing them one by one took about
3 ms at the end of every run, time in which the engine could not take the next keystroke.  Since
0022 those entries are the parse made at boot, held in every checkpoint, so the frees also wrote
to pages all over the parse that the next restore then had to copy back.
"""

# ---------------------------------------------------------------- mapfile.c (0022 includes tf_abi.h)

edit('pdftexdir/mapfile.c', '''
void fm_free(void)
{
    if (tfm_tree != NULL) {''', '''
void fm_free(void)
{
    if (TF_ON(TF_MODE_PREVIEW))   /* TeXforge 0024: an instance that has finished is only ever restored */
        return;
    if (tfm_tree != NULL) {''')
