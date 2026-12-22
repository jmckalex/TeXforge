/* tf_abi.h -- the TeXforge engine interface, shared by the patched engine
 * sources and the glue (docs/04-engine-abi.md).
 *
 * This header must not include <emscripten.h>: it is included by web2c's
 * generated pdftex0.c and by texmfmp.c, where pdfTeX has a variable called
 * `bool` that stdbool.h would turn into a keyword.  The JavaScript imports
 * declared here are defined with EM_JS in tf_glue.c.
 */
#ifndef TF_ABI_H
#define TF_ABI_H

#include <stdint.h>

#define TF_ABI 1

/* tf_ctl_t.mode: which hooks are active.  0 is the stock program. */
#define TF_MODE_SLICED  1   /* main returns before main_control; tf_run yields at quiescent points */
#define TF_MODE_LINES   2   /* TeX source is read through tf_read_line, one line at a time */
#define TF_MODE_CLOCK   4   /* every time the engine is told comes from tf_ctl_t.now and .clock */
#define TF_MODE_DIAG    8   /* errors and box warnings are reported through tf_diag */
#define TF_MODE_PREVIEW 16  /* the preview back end: no compression, object, page and destination
                               hooks, fonts written whole at first use (patches 0007-0011) */

/* tf_ctl_t.event: raised by the engine, cleared by the host. */
#define TF_EV_PAGE 1

/* tf_ctl_t.reason: why tf_run returned. */
#define TF_R_COUNT 1
#define TF_R_PAGE  2
#define TF_R_LINE  3
#define TF_R_END   4

/* tf_run's result. */
#define TF_YIELD 0
#define TF_END   1

/* tf_diag's kind. */
#define TF_DIAG_ERROR          1
#define TF_DIAG_FATAL          2
#define TF_DIAG_OVERFULL_HBOX  3
#define TF_DIAG_UNDERFULL_HBOX 4
#define TF_DIAG_OVERFULL_VBOX  5
#define TF_DIAG_UNDERFULL_VBOX 6

/* The control block (docs/04 §2.1).  One instance, tf_ctl_block, in linear
 * memory, so it is part of every checkpoint.  The host reads and writes it
 * through the memory view at the address tf_ctl() returns; the layout is
 * therefore ABI and only grows at the end.  64 bytes. */
typedef struct tf_ctl_s {
    int32_t abi;        /*  0: TF_ABI */
    int32_t mode;       /*  4: TF_MODE_* */
    int32_t countdown;  /*  8: quiescent points until the next yield */
    int32_t poll;       /* 12: macro expansions until the next tf_poll() */
    int32_t watch;      /* 16: nonzero: yield at line boundaries of real files */
    int32_t event;      /* 20: TF_EV_* raised since the last yield; the host clears it */
    int32_t reason;     /* 24: TF_R_* */
    int32_t pages;      /* 28: pages shipped so far */
    int32_t history;    /* 32: TeX's `history`, as of the last return to the host */
    int32_t line_fd;    /* 36: at TF_R_LINE: the descriptor whose next line is about to be read */
    int32_t line_no;    /* 40: and that line's number */
    int32_t depth;      /* 44: LuaTeX nesting that forbids a yield; always 0 in pdfTeX */
    int64_t clock;      /* 48: quiescent points passed since boot */
    int64_t now;        /* 56: the time the engine is told, seconds since 1970 */
} tf_ctl_t;

extern tf_ctl_t tf_ctl_block;

#define TF_ON(m) ((tf_ctl_block.mode & (m)) != 0)

/* ---- exports defined in the patched engine sources ---- */

/* 0001: run the main loop until a yield (TF_YIELD) or the end (TF_END). */
extern int tf_run(void);
/* 0001: after TF_END, what main_body does after main_control.  Returns history. */
extern int tf_finish(void);
/* 0005: set tf_ctl_block.now, and \time, \day, \month, \year and the PDF start
 * time from it (after restoring a checkpoint taken before the clock was read);
 * 0060: and the date cells.  Nonzero if the checkpoint cannot take the new date. */
extern int tf_set_now(double seconds);

/* ---- imports (JavaScript, defined in tf_glue.c) ---- */

/* One line of a TeX input stream, without its terminator (LF, CRLF or CR),
 * nothing read ahead.  Returns the byte count, -1 at end of file, -2 if the
 * line does not fit in `cap` bytes (nothing consumed), or -3 if `fd` is not a
 * stream the host reads by lines (the caller then reads it itself). */
extern int tf_read_line(int fd, unsigned char *buf, int cap);

/* The next open() is (1) or is not (0) of a file read as TeX source. */
extern void tf_open_hint(int texinput);

/* The next stat() calls observe size and time (1), the size only (2, patch
 * 0061: a project file's time is the session's date, docs/05 §5), or only
 * existence (0). */
extern void tf_stat_hint(int full);

/* 0015: who asked for the size that the next stat() serves (docs/04 §4.2,
 * docs/05 §5, level 1), made by tf_size_asker.h: `len` bytes, not terminated,
 * of lines
 *   seq <n>                 the engine's count of size requests
 *   commands <n>            main_control's count of dispatched commands
 *   prev <seq> <verdict> <commands>   the request before, and the answer
 *   prevasked <name>        the name it asked about
 *   prevfound <path>        the file it found
 *   asked <name>            the name the document asked about
 *   found <path>            the file kpathsea found for it
 *   lua <hash> <hash> <hash>   LuaTeX: the Lua functions one, two and three
 *                           levels up (luatex-core's lfs.attributes, expl3's
 *                           filesize, \tex_filesize:D); `asked` is then the
 *                           first local two levels up
 *   frame <hash> <name>\t<arg1>\t<arg2>   a macro being expanded, innermost
 *                           first, at most four: a hash of its token list and
 *                           its first two arguments (`\name` for one control
 *                           sequence, `=chars` for a string, `-` otherwise)
 *   named <hash> <name>     for each name in TF_SA_READERS (tf_size_asker.h): a hash
 *                           of its meaning and of all its macros reach (but
 *                           not through expl3's msg_ functions), or -
 * or, if it would not fit or a name has a tab or a newline, `seq <n>` and
 * `unreadable`.  Hashes are 16 hex digits of FNV-1a.  Returns the host's
 * verdict: 0 if the size's value may be depended on, else the code of the rule
 * by which only the number of its digits is (the next stat() is then served as
 * one with reason 'digits').  A host without the import answers 0.  The
 * engine does not call it while \tracingmacros is positive (the stat is then
 * full), and before show_context() or runaway() prints, within the expansion
 * of a narrowed request, it stats that file again, in full. */
extern int tf_size_asker(const char *desc, int len);

/* Called every tf_ctl_block.poll macro expansions.  Returns the number of
 * expansions until the next call, or does not return (the host throws). */
extern int tf_poll(void);

/* The document observed the date or the time. */
extern void tf_clock_read(void);

/* An error or a box warning, as TeX prints it (docs/04 §8). */
extern void tf_diag(int kind, const char *msg, int len, int fd, int line,
                    int line_to, const char *help, int hlen);

/* ---- 0018: inject (docs/04 §2.5) ---- */

/* tf_inject's result.  Anything but TF_INJ_OK leaves the engine as it was. */
#define TF_INJ_OK         0   /* the tokens are at the front of the input (or there were none) */
#define TF_INJ_NOT_PAUSED 1   /* not paused at a quiescent point: not sliced, before the first
                                 tf_run, or after the end */
#define TF_INJ_UNBALANCED 2   /* a } without its {, or a { without its } */
#define TF_INJ_NOT_UTF8   3   /* LuaTeX, XeTeX: the text is not UTF-8 */
#define TF_INJ_TOO_LONG   4   /* a control sequence name longer than TF_INJ_NAME_MAX bytes */
#define TF_INJ_NAME_MAX   4096

/* 0018, defined in the patched engine (pdftex0.c; LuaTeX maincontrol.c): while the engine is
 * paused at a quiescent point, tokenise `len` bytes of TeX source under the fixed regime of
 * docs/04 §2.5 (engines/src/tf_inject.h) and put the token list at the front of the input
 * (begin_token_list(p, inserted)), so that the next tf_run() reads it first.  Returns TF_INJ_*. */
extern int tf_inject(const unsigned char *text, int len);

/* ---- 0019: uses (docs/04 §2.6) ---- */

/* Which control sequence names with given prefixes the run manufactured from characters, and
 * when.  One instance, tf_uses_block, in linear memory (so a checkpoint keeps the prefixes and
 * the records not yet taken); the host reads and writes it at the address tf_uses() returns.
 * With count == 0 nothing is recorded.  Each record is
 *   uint32 clock_lo, int32 clock_hi   tf_ctl_block.clock when the name was made
 *   int32 len                         bytes of the name (UTF-8 in LuaTeX, bytes in pdfTeX)
 *   the name, padded with zeros to a multiple of 4
 * The host takes the records at a yield and sets fill to 0.  When a record does not fit, or
 * overflow is already nonzero, the record is not stored and overflow counts it: the records
 * stored are then all the records up to the first lost one.  The host clears overflow. */
#define TF_USES_PREFIXES   4
#define TF_USES_PREFIX_MAX 32
#define TF_USES_BYTES      (256 * 1024)
typedef struct tf_uses_s {
    int32_t count;                                       /*  0: prefixes in use, 0..4 */
    int32_t fill;                                        /*  4: bytes of records in the buffer */
    int32_t overflow;                                    /*  8: records lost since cleared */
    int32_t cap;                                         /* 12: bytes usable, <= TF_USES_BYTES */
    int32_t buf;                                         /* 16: address of the buffer */
    int32_t len[TF_USES_PREFIXES];                       /* 20: length of each prefix */
    uint8_t prefix[TF_USES_PREFIXES][TF_USES_PREFIX_MAX]; /* 36: the prefixes; 164 bytes in all */
} tf_uses_t;

extern tf_uses_t tf_uses_block;

/* Record the name s[0..len) if it starts with one of the prefixes.  Callers test
 * tf_uses_block.count first, so that with no prefix the hook is one branch. */
extern void tf_use(const unsigned char *s, int len);

/* ---- the preview back end (TF_MODE_PREVIEW, docs/04 §7) ---- */

/* tf_pdf_object's kind: which writer began the object. */
#define TF_OBJ_PLAIN 0   /* pdf_begin_obj: any value */
#define TF_OBJ_DICT  1   /* pdf_begin_dict: a dictionary, perhaps followed by a stream */

/* What tf_page reports about a page (docs/04 §7.3).  Read by the host
 * through the memory view at the address it is given; 72 bytes. */
typedef struct tf_page_info_s {
    int32_t box[4];        /*  0: media box in scaled points, before \mag: 0 0 width height, as
                                  pdfTeX writes it when \pdfpageattr gives none */
    int32_t counts[10];    /* 16: \count0 ... \count9 at shipout */
    int32_t max_object;    /* 56: the highest object number allocated so far */
    int32_t inherited;     /* 60: address of \pdfpagesattr as PDF source (what pdfTeX will put on the
                                  root of its page tree), or 0 */
    int32_t inherited_len; /* 64: its length in bytes */
    int32_t mag;           /* 68: \mag */
} tf_page_info;

/* 0008: object `num` begins at byte `offset` of the PDF stream; the bytes up to the next
 * call (or the next page hook) are that object.  A double, to keep the import free of
 * 64-bit integers; exact up to 2^53. */
extern void tf_pdf_object(int num, int kind, double offset);

/* 0009: page `index` (0-based) has been shipped and every byte of it is in the PDF stream:
 * its Page dictionary is object `page_obj`, which names `parent_obj` as /Parent. */
extern void tf_page(int index, int page_obj, int parent_obj, const tf_page_info *info);

/* 0011: the named destination `name` (len bytes, not terminated) was placed on page
 * `page_index` at (x, y): PDF coordinates in scaled points before \mag, from the page's
 * lower left corner (docs/04 §7.6). */
extern void tf_dest(const char *name, int len, int page_index, int x, int y);

/* 0020 (pdfTeX, a page shipped as DVI): page `index` (0-based) has been written to the DVI
 * file; `page` is its bytes, bop to eop with the fnt_defs written in it, and with the first
 * page `pre` is the DVI preamble (pre_len 0 otherwise).  The preamble and the pages, in
 * order, are the DVI file up to its postamble.  Valid during the call only (docs/04 §7.10). */
extern void tf_dvi_page(int index, const unsigned char *pre, int pre_len,
                        const unsigned char *page, int page_len);

#endif /* TF_ABI_H */
