"""0016 -- The preview's subset tags do not depend on the date (docs/05-vfs-and-journal.md §5).

What: in preview mode (tf_xdv_open), pdf_init_fonts seeds rand(), which makes the six letters
of each font's subset tag (pdf_font_make_uniqueTag), with 0 instead of the time.  The export
(tf_xdv_convert, never in preview mode) seeds it with the time as before, so the exported PDF is
still the stock program's.

Why: the seed was tf.now (0005), so the font names in every page the preview made depended on
the date, and no engine read of the date showed it.  Saved typesetting reopened on another day
reuses the pages and checkpoints made before the document read the date (0060); with the seed
the date, those pages differed from a fresh run's on the new day.  With 0 they are the same.
The tags only have to differ between the fonts of one document, which the sequence of rand()
still gives.
"""

edit('pdffont.c', '''
    current_time = dpx_util_get_unique_time_if_given();
    if (current_time == INVALID_EPOCH_VALUE)
      current_time = time(NULL);
    srand(current_time);''', '''
    current_time = dpx_util_get_unique_time_if_given();
    if (current_time == INVALID_EPOCH_VALUE)
      current_time = time(NULL);
    if (tf_xdv_preview)   /* TeXforge 0016: the preview's tags do not depend on the date */
      current_time = 0;
    srand(current_time);''')
