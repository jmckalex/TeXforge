"""0061 -- A stat() for the size alone says so (docs/05-vfs-and-journal.md §5).

What: getfilesize (XeTeX's \\filesize) gives tf_stat_hint(2), not 0016's
tf_stat_hint(1): the stat() that follows observes the file's size and not its
time.  (tf_size_asker.h's own full stats, for the same function, give 2 as
well.)

Why: a project file's time, as the host answers it, is the session's date,
so the journal counts a full stat of a project file as a read of the date
(docs/06 §7).  hyperref (rerunfilecheck) asks for the size of the .out file
at \\begin{document}: before this, that size counted as a read of the date,
and a project reopened on another day was typeset again from the end of its
preamble although nothing in it could show the date.
"""

edit('lib/texmfmp.c', '''
    /* get file status */
    if (tf_ctl_block.mode)   /* TeXforge 0016: this stat() observes size and time */
        tf_stat_hint (1);
    if (tf_ctl_block.mode) {   /* TeXforge 0015: who asked for the size */''', '''
    /* get file status */
    if (tf_ctl_block.mode)   /* TeXforge 0016, 0061: this stat() observes the size only */
        tf_stat_hint (2);
    if (tf_ctl_block.mode) {   /* TeXforge 0015: who asked for the size */''')
