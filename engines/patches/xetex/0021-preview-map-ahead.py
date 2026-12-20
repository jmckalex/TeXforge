"""0021 -- Preview: the back end's default map file parsed at boot, before any checkpoint
(docs/04-engine-abi.md §7.9; xdvipdfmx patch 0012).

What: with TF_MODE_PREVIEW, at the end of boot (main_body, after the format and the first line,
before the main loop and before 0001's sliced-run return) XeTeX calls tf_xdv_prepare()
(engines/src/tf_xdv.h): the xdvipdfmx linked into the module parses pdftex.map ahead into a table
of its own, prints nothing and touches nothing else.  tf_xdv_open, at the first page, uses that
parse in place of its own only when it is exactly what it would parse then (xdvipdfmx 0012 says
when); otherwise it parses as before.

Why: every keystroke on a document's first page restores a checkpoint taken before the first
shipout, where xdvipdfmx is opened and reads dvipdfmx.cfg, whose `f pdftex.map` parsed TeX Live's
5.5 MB map file again (about 60 ms).  Made at boot, the parse is in every checkpoint.

XeTeX's own state is not touched: the call returns nothing XeTeX uses, and its return value is
ignored.  The test back ends (tf_xdv_stub.c, tf_xdv_probe.c) do nothing.
"""

insert_after('xetexini.c', '#include "tf_abi.h"   /* TeXforge 0001 */', '''
#include "tf_xdv.h"   /* TeXforge 0021 */''')

edit('xetexini.c', '''
  synctexinitcommand () ;
  if ( TF_ON ( TF_MODE_SLICED ) ) {''', '''
  synctexinitcommand () ;
  if ( TF_ON ( TF_MODE_PREVIEW ) )   /* TeXforge 0021: the back end's default map file, parsed before any checkpoint */
    tf_xdv_prepare () ;
  if ( TF_ON ( TF_MODE_SLICED ) ) {''')
