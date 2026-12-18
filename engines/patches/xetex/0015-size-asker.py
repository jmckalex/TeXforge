"""0015 -- Say who asked for a file's size (docs/05-vfs-and-journal.md §5, level 1), XeTeX.

What: as pdfTeX's 0015 (engines/patches/pdftex, which says why).  getfilesize
(XeTeX's \\filesize, which expl3 calls \\tex_filesize:D) describes each request
to the host before its stat(), with the import tf_size_asker
(engines/src/tf_size_asker.h makes the description); main_control counts the
commands it dispatches; while \\tracingmacros is positive the host is not
asked; show_context and runaway first stat again, in full, the files of
narrowed requests made since the last command.

XeTeX differs from pdfTeX in what the description reads:
  * tokens are cmd * 0x200000 + chr, and a control sequence is
    cs_token_flag (0x1FFFFFF) + p;
  * characters are Unicode (macro arguments are written as UTF-8), and the
    string pool holds UTF-16 units, numbered from 65536: names are converted
    to UTF-8 for the description, and the name asked about is gettexstring's;
  * active characters (1..0x110000), single-character names of the BMP and
    the null control sequence lie below hash_base 1179650; id_lookup hashes
    code points;
  * a macro's token list is token-list type 6 (XeTeX has backed_up_char, so
    inserted is 5 and macro 6).

The constants are xetex.web's as web2c compiled them into xetex0.c; the
expect() calls check that the generated code has them.
"""

# min_halfword, hash_prime and hash_base, the impossible and frozen ranges of print_cs, the
# macro commands, the parameter-text tokens, the macro token-list type, \tracingmacros.
expect('xetex0.c', '''p = avail ;
  if ( p != -268435455L )
  avail = mem [avail ].hh .v.RH ;''')
expect('xetex0.c', '''while ( h >= 8501 ) h = h - 8501 ;
    }
  while ( k++ < for_end ) ;}
  p = h + 1179650L ;''')
expect('xetex0.c', '''else if ( ( ( p >= 1205763L ) && ( p <= 9006998L ) ) || ( p > eqtbtop ) )
  printesc ( 65820L ) ;
  else if ( ( hash [p ].v.RH >= strptr ) )
  printesc ( 65821L ) ;
  else {

    if ( ( p >= 1194662L ) && ( p < 1196762L ) )
    printesc ( prim [p - 1194662L ].v.RH - 1 ) ;''')
expect('xetex0.c', '''if ( ( curcmd >= 114 ) && ( curcmd < 118 ) ) {

      if ( mem [mem [curchr ].hh .v.RH ].hh .v.LH == 29360129L )''')
expect('xetex0.c', '''if ( ( mem [r ].hh .v.LH >= 29360128L ) || ( mem [r ].hh .v.LH <
      27262976L ) )''')
expect('xetex0.c', '''if ( mem [r ].hh .v.LH == 29360129L )
  r = mem [r ].hh .v.RH ;
  if ( mem [r ].hh .v.LH != 29360128L )''')
expect('xetex0.c', 'curinput .limitfield = paramptr ;')
expect('xetex0.c', 'begintokenlist ( refcount , 6 ) ;')   # macro_call: the macro's list is type 6
expect('xetex0.c', '''refcount = curchr ;
  r = mem [refcount ].hh .v.RH ;
  n = 0 ;
  if ( eqtb [7892294L ].cint > 0 )''')

insert_after('xetex0.c', 'static int tf_quiescent ( void ) ;', '''
extern int tf_size_commands ;   /* TeXforge 0015: tf_size_asker.h */
extern void tf_size_context ( void ) ;
''')

# show_context (tex.web §311) and runaway (§306), as in pdfTeX's 0015.
edit('xetex0.c', '''
  halfword p  ;
  if ( scannerstatus > 1 )
  {
    switch ( scannerstatus ) ''', '''
  halfword p  ;
  if ( tf_ctl_block .mode )   /* TeXforge 0015: a narrowed size may be printed */
  tf_size_context () ;
  if ( scannerstatus > 1 )
  {
    switch ( scannerstatus ) ''')
edit('xetex0.c', '''
  baseptr = inputptr ;
  inputstack [baseptr ]= curinput ;
  nn = -1 ;
  bottomline = false ;''', '''
  if ( tf_ctl_block .mode )   /* TeXforge 0015: a narrowed size may be printed */
  tf_size_context () ;
  baseptr = inputptr ;
  inputstack [baseptr ]= curinput ;
  nn = -1 ;
  bottomline = false ;''')
edit('xetex0.c', '''
  tf_resume: getxtoken () ;
  lab21: if ( interrupt != 0 ) {''', '''
  tf_resume: getxtoken () ;
  lab21: tf_size_commands++ ;   /* TeXforge 0015: one more command dispatched */
  if ( interrupt != 0 ) {''')

insert_before('lib/texmfmp.c', '''void
getfilesize(integer s)
{''', r'''/* TeXforge 0015: who asked for a file's size (docs/05-vfs-and-journal.md section 5), XeTeX. */
#define TF_SA_NULL               (-268435455L)   /* min_halfword */
#define TF_SA_INFO(q)            zmem[q].hh.v.LH
#define TF_SA_LINK(q)            zmem[q].hh.v.RH
#define TF_SA_CS_FLAG            0x1FFFFFF
#define TF_SA_CMD(t)             ((t) / 0x200000)
#define TF_SA_CHR(t)             ((t) % 0x200000)
#define TF_SA_MATCH              27262976L       /* match_token: 13 * 0x200000 */
#define TF_SA_END_MATCH          29360128L       /* end_match_token */
#define TF_SA_PROTECTED          29360129L       /* protected_token */
#define TF_SA_EQ_TYPE(p)         zeqtb[p].hh.b0
#define TF_SA_EQUIV(p)           zeqtb[p].hh.v.RH
#define TF_SA_IS_MACRO(type)     ((type) >= 114 && (type) <= 117)   /* call .. long_outer_call */
#define TF_SA_MAX_CS             eqtbtop
#define TF_SA_RECORD             instaterecord
#define TF_SA_INPUT_PTR          inputptr
#define TF_SA_LEVEL(l)           ((l) == inputptr ? &curinput : &inputstack[l])
#define TF_SA_IS_MACRO_FRAME(r)  ((r)->statefield == 0 && (r)->indexfield == 6)   /* token_list, macro */
#define TF_SA_FRAME_START(r)     (r)->startfield
#define TF_SA_FRAME_NAME(r)      (r)->namefield
#define TF_SA_FRAME_PARAMS(r)    (r)->limitfield
#define TF_SA_PARAM_PTR          paramptr
#define TF_SA_PARAM(k)           paramstack[k]
#define TF_SA_PUT_CHR(o, c)      tf_sa_put_utf8(o, c)
#define TF_SA_TRACING_MACROS     (zeqtb[7892294L].cint)   /* int_base + tracing_macros_code */

/* A pool string (UTF-16 units) as UTF-8, in a buffer that holds it until the next call. */
static unsigned char tf_sa_name_buf[4 * 4096];
static int tf_sa_utf8_of(strnumber t)
{
    poolpointer j = strstart[t - 65536L], e = strstart[t + 1 - 65536L];
    int n = 0;
    for (; j < e; j++) {
        unsigned c = strpool[j];
        if (c >= 0xD800 && c <= 0xDBFF && j + 1 < e && strpool[j + 1] >= 0xDC00 && strpool[j + 1] <= 0xDFFF) {
            c = 0x10000 + (c - 0xD800) * 1024 + (strpool[j + 1] - 0xDC00);
            j++;
        }
        if (n + 4 > (int) sizeof tf_sa_name_buf) return -1;
        if (c < 0x80) tf_sa_name_buf[n++] = (unsigned char) c;
        else if (c < 0x800) {
            tf_sa_name_buf[n++] = (unsigned char) (0xC0 | (c >> 6));
            tf_sa_name_buf[n++] = (unsigned char) (0x80 | (c & 0x3F));
        } else if (c < 0x10000) {
            tf_sa_name_buf[n++] = (unsigned char) (0xE0 | (c >> 12));
            tf_sa_name_buf[n++] = (unsigned char) (0x80 | ((c >> 6) & 0x3F));
            tf_sa_name_buf[n++] = (unsigned char) (0x80 | (c & 0x3F));
        } else {
            tf_sa_name_buf[n++] = (unsigned char) (0xF0 | (c >> 18));
            tf_sa_name_buf[n++] = (unsigned char) (0x80 | ((c >> 12) & 0x3F));
            tf_sa_name_buf[n++] = (unsigned char) (0x80 | ((c >> 6) & 0x3F));
            tf_sa_name_buf[n++] = (unsigned char) (0x80 | (c & 0x3F));
        }
    }
    return n;
}

/* As print_cs finds a name: active characters, one-character names and the null control sequence
 * (below hash_base) have none; the frozen primitives keep theirs in prim. */
static int tf_sa_name(int p, const unsigned char **s, int *l, int *c)
{
    strnumber t;
    if (p < 1179650L) { *c = p; return 1; }
    if ((p >= 1205763L && p <= 9006998L) || p > eqtbtop) return 0;
    t = (p >= 1194662L && p < 1196762L) ? prim[p - 1194662L].v.RH - 1 : hash[p].v.RH;
    if (t < 65536L || t >= strptr) return 0;
    if ((*l = tf_sa_utf8_of(t)) < 0) return 0;
    *s = tf_sa_name_buf;
    return 2;
}

/* id_lookup's search (xetex.web: the hash of the name's code points) for a name of two or more
 * characters, never inserting; s is UTF-8. */
static int tf_sa_lookup(const char *s, int l)
{
    integer h = 0;
    int k, p, nchars = 0;
    for (k = 0; k < l; ) {   /* the names asked for (TF_SA_READERS) are ASCII; decode anyway */
        unsigned c = (unsigned char) s[k++];
        int more = c >= 0xF0 ? 3 : c >= 0xE0 ? 2 : c >= 0xC0 ? 1 : 0;
        if (more) c &= 0x3F >> more;
        while (more-- > 0 && k < l) c = (c << 6) | ((unsigned char) s[k++] & 0x3F);
        h = h + h + (integer) c;
        while (h >= 8501) h = h - 8501;
        nchars++;
    }
    if (nchars < 2) return 0;
    for (p = h + 1179650L;; p = hash[p].v.LH) {
        strnumber t = hash[p].v.RH;
        if (t >= 65536L && t < strptr && tf_sa_utf8_of(t) == l && memcmp(tf_sa_name_buf, s, (size_t) l) == 0) return p;
        if (hash[p].v.LH == 0) return 0;
    }
}

#include "tf_size_asker.h"

''')

# After `/* get file status */`. 0016, applied next, puts its tf_stat_hint(1) at the same place,
# so before this: the host hears the hint, then who asked, then the stat() itself.
insert_after('lib/texmfmp.c', '''getfilesize(integer s)
{
    struct stat file_data;
    int i;

    char *file_name = find_input_file(s);
    if (file_name == NULL) {
        return;                 /* empty string */
    }

    recorder_record_input(file_name);
    /* get file status */''', '''
    if (tf_ctl_block.mode) {   /* TeXforge 0015: who asked for the size */
        char *asked = gettexstring(s);
        tf_sa_ask(asked, (int) strlen(asked), file_name, NULL);
        free(asked);
    }''')
