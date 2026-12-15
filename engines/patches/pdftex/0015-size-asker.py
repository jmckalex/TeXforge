"""0015 -- Say who asked for a file's size (docs/05-vfs-and-journal.md §5, level 1).

What: getfilesize (\\pdffilesize, which expl3 calls \\tex_filesize:D) describes
each request to the host before its stat(), with the import tf_size_asker
(engines/src/tf_size_asker.h makes the description; tf_abi.h has its
format): the name asked about, the file kpathsea found, the innermost macros
being expanded with a hash of each one's token list and its first two
arguments, the hash of the meaning of each control sequence in TF_SA_READERS
(tf_size_asker.h) together with everything its macros reach, the request
before this one, and main_control's count of dispatched commands, which
main_control now keeps.  The host answers whether the size's value can matter
to the run; if it cannot, it serves the stat() as one whose size only matters
for the number of its digits.  getfilemoddate is not described: a date can
only be used as it is.  While \\tracingmacros is positive the host is not
asked (macro_call prints the digits as arguments), and show_context and
runaway, which print the arguments being read, first have the engine stat
again, in full, the files of narrowed requests made since the last command.

Why: LaTeX looks a file up through expl3's \\__file_full_name_aux:n, which asks
for the size only to see whether the file exists and to compare the sizes of
`name` and `name.tex`, one file when kpathsea found `name` by adding `.tex`.
Taken as a full stat, every keystroke in an \\input chapter changes the answer
and the replay starts at the chapter's \\input.  Only the host knows the
kernels it has checked (packages/engine-wasm/src/size-readers.ts); the
engine computes the same thing whatever it answers.  The digits stay: the
engine makes a token of each, and memory statistics in the log count them.

The constants are tex.web's as web2c compiled them into pdftex0.c; the
expect() calls check that the generated code has them.
"""

# min_halfword (the null pointer), hash_prime and hash_base, the frozen primitives' names,
# undefined_control_sequence, eqtb_size, the macro commands, the parameter-text tokens.
expect('pdftex0.c', '''p = avail ;
  if ( p != -268435455L )
  avail = mem [avail ].hh .v.RH ;''')
expect('pdftex0.c', '''while ( h >= 8501 ) h = h - 8501 ;
    }
  while ( k++ < for_end ) ;}
  p = h + 514 ;''')
expect('pdftex0.c', '''else if ( ( ( p >= 26627 ) && ( p <= 30192 ) ) || ( p > eqtbtop ) )
  printesc ( 592 ) ;
  else if ( ( hash [p ].v.RH >= strptr ) )
  printesc ( 593 ) ;
  else {

    if ( ( p >= 15526 ) && ( p < 17626 ) )
    printesc ( prim [p - 15526 ].v.RH - 1 ) ;''')
expect('pdftex0.c', '''if ( ( curcmd >= 114 ) && ( curcmd < 118 ) ) {

      if ( mem [mem [curchr ].hh .v.RH ].hh .v.LH == 3585 )''')
expect('pdftex0.c', '''if ( ( mem [r ].hh .v.LH > 3583 ) || ( mem [r ].hh .v.LH < 3328 ) )''')
expect('pdftex0.c', '''if ( mem [r ].hh .v.LH == 3585 )
  r = mem [r ].hh .v.RH ;
  if ( mem [r ].hh .v.LH != 3584 )''')
expect('pdftex0.c', 'curinput .limitfield = paramptr ;')
# \tracingmacros, as macro_call reads it (tex.web §401).
expect('pdftex0.c', '''refcount = curchr ;
  r = mem [refcount ].hh .v.RH ;
  n = 0 ;
  if ( eqtb [29307 ].cint > 0 )''')

# main_control counts the commands it dispatches (reswitch, tex.web §1031: every command passes
# there, from big_switch or from the character loop).
insert_after('pdftex0.c', 'static int tf_quiescent ( void ) ;', '''
extern int tf_size_commands ;   /* TeXforge 0015: tf_size_asker.h */
extern void tf_size_context ( void ) ;
''')

# show_context (tex.web §311) prints the input stack: the arguments TeX is reading, a size's
# digits among them if a narrowed request was made since the last command; runaway (§306) prints
# the argument being scanned, before the error's show_context.
edit('pdftex0.c', '''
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
edit('pdftex0.c', '''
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
edit('pdftex0.c', '''
  tf_resume: getxtoken () ;
  lab21: if ( interrupt != 0 ) {''', '''
  tf_resume: getxtoken () ;
  lab21: tf_size_commands++ ;   /* TeXforge 0015: one more command dispatched */
  if ( interrupt != 0 ) {''')

insert_before('lib/texmfmp.c', '''void
getfilesize(integer s)
{''', r'''/* TeXforge 0015: who asked for a file's size (docs/05-vfs-and-journal.md section 5). */
#define TF_SA_NULL               (-268435455L)   /* min_halfword */
#define TF_SA_INFO(q)            zmem[q].hh.v.LH
#define TF_SA_LINK(q)            zmem[q].hh.v.RH
#define TF_SA_CS_FLAG            4095
#define TF_SA_CMD(t)             ((t) / 256)
#define TF_SA_CHR(t)             ((t) % 256)
#define TF_SA_MATCH              3328
#define TF_SA_END_MATCH          3584
#define TF_SA_PROTECTED          3585
#define TF_SA_EQ_TYPE(p)         zeqtb[p].hh.b0
#define TF_SA_EQUIV(p)           zeqtb[p].hh.v.RH
#define TF_SA_IS_MACRO(type)     ((type) >= 114 && (type) <= 117)   /* call .. long_outer_call */
#define TF_SA_MAX_CS             eqtbtop
#define TF_SA_RECORD             instaterecord
#define TF_SA_INPUT_PTR          inputptr
#define TF_SA_LEVEL(l)           ((l) == inputptr ? &curinput : &inputstack[l])
#define TF_SA_IS_MACRO_FRAME(r)  ((r)->statefield == 0 && (r)->indexfield == 5)   /* token_list, macro */
#define TF_SA_FRAME_START(r)     (r)->startfield
#define TF_SA_FRAME_NAME(r)      (r)->namefield
#define TF_SA_FRAME_PARAMS(r)    (r)->limitfield
#define TF_SA_PARAM_PTR          paramptr
#define TF_SA_PARAM(k)           paramstack[k]
#define TF_SA_PUT_CHR(o, c)      tf_sa_put_byte(o, c)
#define TF_SA_TRACING_MACROS     (zeqtb[29307].cint)   /* int_base + tracing_macros_code */

/* As print_cs finds a name: active characters (1..256), one-character names (257..512) and the
 * null control sequence (513) have none; the frozen primitives keep theirs in prim. */
static int tf_sa_name(int p, const unsigned char **s, int *l, int *c)
{
    strnumber t;
    if (p < 514) { *c = p; return 1; }
    if ((p >= 26627 && p <= 30192) || p > eqtbtop) return 0;
    t = (p >= 15526 && p < 17626) ? prim[p - 15526].v.RH - 1 : hash[p].v.RH;
    if (t <= 0 || t >= strptr) return 0;
    *s = &strpool[strstart[t]];
    *l = strstart[t + 1] - strstart[t];
    return 2;
}

/* id_lookup's search (tex.web §259) for a name of two or more characters, never inserting. */
static int tf_sa_lookup(const char *s, int l)
{
    integer h;
    int k, p;
    if (l < 2) return 0;
    h = (unsigned char) s[0];
    for (k = 1; k < l; k++) {
        h = h + h + (unsigned char) s[k];
        while (h >= 8501) h = h - 8501;
    }
    for (p = h + 514;; p = hash[p].v.LH) {
        strnumber t = hash[p].v.RH;
        if (t > 0 && t < strptr && strstart[t + 1] - strstart[t] == l
            && memcmp(&strpool[strstart[t]], s, (size_t) l) == 0) return p;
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
    if (tf_ctl_block.mode)   /* TeXforge 0015: who asked for the size */
        tf_sa_ask((const char *) &strpool[strstart[s]], strstart[s + 1] - strstart[s], file_name, NULL);''')
