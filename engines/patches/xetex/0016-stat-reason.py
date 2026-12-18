"""0016 -- Say when a stat() observes a file's size or time (docs/04-engine-abi.md §4.2), XeTeX.

What: \\pdffilesize and \\pdffilemoddate (getfilesize, getfilemoddate) call
the import tf_stat_hint(1) just before their stat() of the file they found.
The host's file system treats the next getattr as one whose size and time the
document observes; every other stat() -- kpathsea's searches, readability
tests, directory tests -- observes only whether the file exists and whether
it is a directory.

Why: the journal records less for a probe than for a full stat (docs/05 §4):
a file that grows must not invalidate kpathsea's earlier test that it
exists, or every keystroke in an \\input file would roll back to before that
file was opened.  But where a document can see the size or date, a change of
either must invalidate.  Only the engine knows which stat() is which.

Not in the original list of docs/04 §12; added there as 0016.

XeTeX: as pdfTeX's 0016, on the same texmfmp.c: XeTeX's \\filesize and
\\filemoddate (expl3's \\tex_filesize:D) are pdfTeX's \\pdffilesize and
\\pdffilemoddate.
"""

for fn in ['getfilemoddate(integer s)\n{\n    struct stat file_data;\n',
           'getfilesize(integer s)\n{\n    struct stat file_data;\n    int i;\n']:
    insert_after('lib/texmfmp.c', fn + '''
    char *file_name = find_input_file(s);
    if (file_name == NULL) {
        return;                 /* empty string */
    }

    recorder_record_input(file_name);
    /* get file status */''', '''
    if (tf_ctl_block.mode)   /* TeXforge 0016: this stat() observes size and time */
        tf_stat_hint (1);''')
