"""0019 -- Uses: which names with given prefixes \\csname and \\ifcsname made, and when (docs/04 §2.6), XeTeX.

What: where \\csname...\\endcsname (tex.web §374) and \\ifcsname...\\endcsname (e-TeX's
if_cs_code) have put the name they made from characters in buffer[first..j), and before they look
it up, the name is offered to tf_use (engines/src/tf_glue.c) if the host has set any prefix
(tf_uses_block.count).  tf_use appends a record (tf.clock and the name's bytes) to the buffer in
linear memory when the name starts with one of the prefixes, or counts it as lost when the buffer
is full.  With no prefix set the cost is one load and one branch per \\csname.

Names typed in the source (\\r@foo under \\makeatletter) are found by get_next, not here, and are
not recorded; nor are names that \\scantokens reads from its pseudo-file.

Why: a label or a citation is looked up as \\csname r@<key>\\endcsname or b@<key> (\\ref,
\\pageref, \\cite, \\@ifundefined, expl3's \\cs_if_exist:c...).  The record says which stretches
of a run depended on which names, so that a changed \\newlabel line invalidates only those.

Recording reads the buffer and writes only to tf_uses_block and its buffer: TeX computes the
same with prefixes set or not.

XeTeX: as pdfTeX's 0019, but buffer holds code points, so the name is offered to tf_use as UTF-8
(tf_use_chars below); a name longer than the conversion buffer is not offered.
"""

expect('xetex0.c', 'buffer [j ]= mem [p ].hh .v.LH % 2097152L ;')
expect('xetex0.c', 'buffer [m ]= mem [p ].hh .v.LH % 2097152L ;')

insert_after('xetex0.c', 'static int tf_quiescent ( void ) ;', """
static void tf_use_chars ( const UnicodeScalar * b , int n ) ;   /* TeXforge 0019 */
""")

insert_before('xetex0.c', """if ( ( j > first + 1 ) || ( buffer [first ]> 65535L ) )
	{
	  nonewcontrolsequence = false ;
	  curcs = idlookup ( first , j - first ) ;""", """if ( tf_uses_block .count )   /* TeXforge 0019: \\csname made a name */
	tf_use_chars ( &buffer [first ], j - first ) ;
	""")

insert_before('xetex0.c', """if ( m > first + 1 )
      curcs = idlookup ( first , m - first ) ;""", """if ( tf_uses_block .count )   /* TeXforge 0019: \\ifcsname made a name */
      tf_use_chars ( &buffer [first ], m - first ) ;
      """)

append('xetex0.c', """
/* ---- TeXforge 0019: a name made of code points, as UTF-8 for tf_use ---- */
static void
tf_use_chars ( const UnicodeScalar * b , int n )
{
  static unsigned char s [4096 ];
  int k , l = 0 ;
  for ( k = 0 ; k < n ; k++ ) {
    unsigned c = (unsigned) b [k ];
    if ( l + 4 > (int) sizeof s ) return ;
    if ( c < 0x80 ) s [l++ ]= c ;
    else if ( c < 0x800 ) { s [l++ ]= 0xC0 | ( c >> 6 ) ; s [l++ ]= 0x80 | ( c & 0x3F ) ; }
    else if ( c < 0x10000 ) { s [l++ ]= 0xE0 | ( c >> 12 ) ; s [l++ ]= 0x80 | ( ( c >> 6 ) & 0x3F ) ; s [l++ ]= 0x80 | ( c & 0x3F ) ; }
    else { s [l++ ]= 0xF0 | ( c >> 18 ) ; s [l++ ]= 0x80 | ( ( c >> 12 ) & 0x3F ) ; s [l++ ]= 0x80 | ( ( c >> 6 ) & 0x3F ) ; s [l++ ]= 0x80 | ( c & 0x3F ) ; }
  }
  tf_use ( s , l ) ;
}
""")
