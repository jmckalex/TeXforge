"""0019 -- Uses: which names with given prefixes \\csname and \\ifcsname made, and when (docs/04 §2.6).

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
"""

insert_before('pdftex0.c', '''if ( j > first + 1 )
	{
	  nonewcontrolsequence = false ;
	  curcs = idlookup ( first , j - first ) ;''', '''if ( tf_uses_block .count )   /* TeXforge 0019: \\csname made a name */
	tf_use ( &buffer [first ], j - first ) ;
	''')

insert_before('pdftex0.c', '''if ( m > first + 1 )
      curcs = idlookup ( first , m - first ) ;''', '''if ( tf_uses_block .count )   /* TeXforge 0019: \\ifcsname made a name */
      tf_use ( &buffer [first ], m - first ) ;
      ''')
