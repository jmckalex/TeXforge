"""0005 -- Time from tf.now (docs/04-engine-abi.md §6).

What: with TF_MODE_CLOCK, dpx_util_get_unique_time_if_given returns
tf_ctl_block.now, as if SOURCE_DATE_EPOCH were set to it.  Every time
xdvipdfmx uses goes through that function first: the trailer ID
(compute_id_string), the Info dictionary's dates, the seed of the subset
tags (pdf_init_fonts) and the encryption key.  With the time "given",
dpx_util_format_asn_date uses gmtime, so the dates end in Z, as the
engines' PDF dates do in this mode.

Why: the engine's clock is tf.now in this mode, so that a run is a function
of its inputs (a memory image restored tomorrow gives today's output, and a
run with tf.now equal to SOURCE_DATE_EPOCH is byte-identical to the stock
program's).
"""

insert_after('dpxutil.c', '#include "dpxutil.h"', '''
#include "tf_xdv_lib.h"   /* TeXforge 0005 */
''')

edit('dpxutil.c', '''
  time_t ret = INVALID_EPOCH_VALUE;

  source_date_epoch = getenv("SOURCE_DATE_EPOCH");''', '''
  time_t ret = INVALID_EPOCH_VALUE;

  if (TF_ON(TF_MODE_CLOCK))   /* TeXforge 0005 */
    return (time_t) tf_ctl_block.now;

  source_date_epoch = getenv("SOURCE_DATE_EPOCH");''')
