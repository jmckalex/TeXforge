"""0015 -- Three TrueType loops made linear: a glyph found by a table instead of a search (by its
new gid, and by its gid in the font file), and table checksums summed a word at a time
(docs/04-engine-abi.md §7.9).

What:
* tt_get_index(g, gid) (tt_glyf.c) returned the first index of g->gd whose new gid is gid, or 0;
  tt_find_glyph(g, gid) returned the new gid at the first index whose gid in the font (ogid) is
  gid, or 0.  Both searched g->gd from the start.  Each now reads a table of 65,536 entries giving
  the first index of each (new or old) gid, made from g->gd by one pass from its end the first time
  it is asked about g.  A table stays exact while g->gd only grows: tt_add_glyph appends one entry
  and notes it in a table that is for g only where that gid had none (an earlier index stays
  first).  Anything else that changes g->gd forgets both tables: the sort in tt_build_tables,
  tt_build_init (a new g may have a freed one's address) and tt_build_finish.  Nothing outside
  tt_glyf.c writes g->gd (cidtype2.c and truetype.c only read it).  A gid not in g->gd still gives
  0, and a gid whose first entry has new gid 0 still gives 0 from tt_find_glyph.
* sfnt_calc_checksum (sfnt.c) added each byte shifted into its place of a big-endian 32-bit word;
  it now adds the words, four bytes at a time, and the last one to three bytes as before.  The sum
  is the same, modulo 2^32: the old loop's int shifts wrap in WebAssembly as the unsigned ones do.

Why: preview mode writes every glyph of a TrueType font (0010).  add_TTCIDHMetrics asks
tt_get_index about each glyph and tt_build_tables asks tt_find_glyph about each component of each
composite glyph (accented letters), so the searches made writing a font quadratic in its glyphs:
about 6 ms and 7 ms of a keystroke that rewrites a page using Georgia, Baskerville, Hoefler Text,
Helvetica Neue, Menlo or Amiri.  The checksum of the glyf table of such a font took about 2 ms
more.  Stock xdvipdfmx does the same work for a subset, which is why it never showed.

What changes besides time: 256 KB of static tables.  Nothing written changes: the three
functions return what they returned.
"""

# ---- tt_glyf.c ------------------------------------------------------------------------------------

insert_after('tt_glyf.c', '#include "tt_glyf.h"', '''
/* TeXforge 0015: g's new gids (tf_index) and old gids (tf_oindex) to their first index in g->gd. */
static struct tt_glyphs *tf_index_of = NULL;    /* the g each table is for; NULL: none */
static struct tt_glyphs *tf_oindex_of = NULL;
static USHORT            tf_index[65536];        /* 0xFFFF: not in g->gd */
static USHORT            tf_oindex[65536];
#define TF_FORGET_INDEX() (tf_index_of = tf_oindex_of = NULL)

/* g->gd[k] has just been appended: an earlier index of the same gid stays first. */
static void
tf_index_added (struct tt_glyphs *g, USHORT k)
{
  if (tf_index_of == g && tf_index[g->gd[k].gid] == 0xFFFF)
    tf_index[g->gd[k].gid] = k;
  if (tf_oindex_of == g && tf_oindex[g->gd[k].ogid] == 0xFFFF)
    tf_oindex[g->gd[k].ogid] = k;
}
''')

edit('tt_glyf.c', '''
  USHORT idx, new_gid = 0;

  ASSERT(g);

  for (idx = 0; idx < g->num_glyphs; idx++) {
    if (gid == g->gd[idx].ogid) {
      new_gid = g->gd[idx].gid;
      break;
    }
  }

  return new_gid;''', '''
  USHORT idx, new_gid = 0;

  ASSERT(g);

  /* TeXforge 0015: by a table of g->gd, made once (its first index of each old gid). */
  if (tf_oindex_of != g) {
    int i;
    memset(tf_oindex, 0xFF, sizeof(tf_oindex));
    for (i = (int) g->num_glyphs - 1; i >= 0; i--)
      tf_oindex[g->gd[i].ogid] = (USHORT) i;
    tf_oindex_of = g;
  }
  idx = tf_oindex[gid];
  if (idx != 0xFFFF)
    new_gid = g->gd[idx].gid;

  return new_gid;''')

edit('tt_glyf.c', '''
USHORT
tt_get_index (struct tt_glyphs *g, USHORT gid)
{
  USHORT idx;

  ASSERT(g);

  for (idx = 0; idx < g->num_glyphs; idx++) {
    if (gid == g->gd[idx].gid)
      break;
  }
  if (idx == g->num_glyphs)
    idx = 0;

  return idx;
}''', '''
USHORT
tt_get_index (struct tt_glyphs *g, USHORT gid)
{
  USHORT idx;

  ASSERT(g);

  /* TeXforge 0015: by a table of g->gd, made once (its first index of each gid). */
  if (tf_index_of != g) {
    int i;
    memset(tf_index, 0xFF, sizeof(tf_index));
    for (i = (int) g->num_glyphs - 1; i >= 0; i--)
      tf_index[g->gd[i].gid] = (USHORT) i;
    tf_index_of = g;
  }
  idx = tf_index[gid];
  if (idx == 0xFFFF)
    idx = 0;

  return idx;
}''')

# tt_add_glyph appends: the tables for g note the new entry.  Everything else that changes g->gd
# forgets them.
edit('tt_glyf.c', '''
    g->used_slot[new_gid/8] |= (1 << (7 - (new_gid % 8)));
    g->num_glyphs += 1;''', '''
    g->used_slot[new_gid/8] |= (1 << (7 - (new_gid % 8)));
    g->num_glyphs += 1;
    tf_index_added(g, g->num_glyphs - 1);   /* TeXforge 0015 */''')

edit('tt_glyf.c', '''
  g = NEW(1, struct tt_glyphs);

  g->num_glyphs  = 0;''', '''
  g = NEW(1, struct tt_glyphs);
  TF_FORGET_INDEX();   /* TeXforge 0015 */

  g->num_glyphs  = 0;''')

edit('tt_glyf.c', '''
tt_build_finish (struct tt_glyphs *g)
{
  if (g) {''', '''
tt_build_finish (struct tt_glyphs *g)
{
  TF_FORGET_INDEX();   /* TeXforge 0015 */
  if (g) {''')

edit('tt_glyf.c', '''
  qsort(g->gd, g->num_glyphs, sizeof(struct tt_glyph_desc), glyf_cmp);''', '''
  qsort(g->gd, g->num_glyphs, sizeof(struct tt_glyph_desc), glyf_cmp);
  TF_FORGET_INDEX();   /* TeXforge 0015 */''')

# ---- sfnt.c ---------------------------------------------------------------------------------------

edit('sfnt.c', '''
  p      = (BYTE *) data;
  endptr = p + length;
  while (p < endptr) {
    chksum += (p[0] << (8 * ( 3 - count)));
    count   = ((count + 1) & 3);
    p++;
  }

  return chksum;''', '''
  p      = (BYTE *) data;
  endptr = p + length;
  /* TeXforge 0015: whole big-endian words first, then the rest as before (count is 0 there). */
  while (endptr - p >= 4) {
    chksum += ((ULONG) p[0] << 24) | ((ULONG) p[1] << 16) | ((ULONG) p[2] << 8) | (ULONG) p[3];
    p += 4;
  }
  while (p < endptr) {
    chksum += (p[0] << (8 * ( 3 - count)));
    count   = ((count + 1) & 3);
    p++;
  }

  return chksum;''')
