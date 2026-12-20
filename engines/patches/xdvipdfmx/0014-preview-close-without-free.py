"""0014 -- Preview: the font map table is not freed at the end of the document
(docs/04-engine-abi.md §7.9).

What: tf_xdv_close (0001's tf_close_body, preview mode only) no longer calls pdf_close_fontmaps,
which freed every record of the fontmap table one by one (and the subfont records).  Everything
else it does is unchanged: the document is closed (pdf_close_document writes what is left, the
cross-reference table and the trailer), then dvi_close, cleanup and paperdone.

Why: TeX Live's pdftex.map gives about 46,000 records, each with several strings; freeing them
took about 5.5 ms at the end of every run, before XeTeX writes the end of its log and SyncTeX file
(tf_xdv_close is called from close_files_and_terminate).  Nothing uses the table after
pdf_close_document, and after tf_xdv_close the library refuses every further call (its state is
TF_DONE until the module is restored to a memory image taken before), so the records are never
read again: the run's memory is restored or dropped by the host after it ends, as for LuaTeX's
finished Lua state (luatex patch 0024).

Nothing written changes: freeing writes nothing, and the table is not read after the PDF is closed.
"""

edit('dvipdfmx.c', '''
  pdf_close_fontmaps(); /* pdf_font may depend on fontmap. */
  dvi_close();
  cleanup();
  paperdone();
  return 0;
}''', '''
  /* TeXforge 0014: pdf_close_fontmaps() not called: the table is never read again (TF_DONE). */
  dvi_close();
  cleanup();
  paperdone();
  return 0;
}''')
