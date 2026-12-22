"""0005 -- Time from tf.now, LuaMetaTeX (docs/04-engine-abi.md §6).

What: with TF_MODE_CLOCK,
  * the job's start time -- \\time, \\day, \\month and \\year
    (aux_get_date_and_time), and texconfig's start time -- is tf_ctl.now,
    read as UTC; SOURCE_DATE_EPOCH and texconfig.start_time do not override
    it;
  * where TeX can observe the date the engine calls tf_clock_read(): reading
    \\time, \\day, \\month or \\year as an internal quantity, and assigning
    to one of them (so that the host never overwrites a value the document
    set);
  * the export tf_set_now(seconds) (engines/src/tf_glue_luametatex.c) sets
    tf_ctl.now and \\time, \\day, \\month and \\year again.

LuaMetaTeX writes no PDF and has no PDF dates of its own: ConTeXt makes them
in Lua (os.date, os.time), and every clock Lua has -- os.time, os.date,
os.clock, os.gettimeofday, socket.gettime, Lua's string-hash seed -- reaches
the host through libc and the Emscripten imports that the host serves from
tf.now and tf.clock in CLOCK mode, reporting a clock read for every
wall-clock read during a run (packages/engine-wasm/src/luatex-imports.ts).
LuaMetaTeX's random seed is Lua's (math.random), served the same way.
"""

insert_after('source/utilities/auxsystem.c', '# include "luametatex.h"', '''
# include "tf_luametatex.h"   /* TeXforge 0005 */
''')

edit('source/utilities/auxsystem.c', '''
static int aux_get_start_time(void) {
    if (start_time < 0) {''', '''
static int aux_get_start_time(void) {
    if (tf_on(TF_MODE_CLOCK)) {   /* TeXforge 0005: the time the host tells */
        return (int) tf_ctl_block.now;
    }
    if (start_time < 0) {''')

edit('source/utilities/auxsystem.c', '''
    time_t myclock = aux_get_start_time();
    struct tm *tmptr ;
    if (*utc) {''', '''
    time_t myclock = aux_get_start_time();
    struct tm *tmptr ;
    if (*utc || tf_on(TF_MODE_CLOCK)) {   /* TeXforge 0005: UTC */''')

insert_after('source/tex/texscanning.c', '# include "luametatex.h"', '''
# include "tf_luametatex.h"   /* TeXforge 0005 */
''')

insert_after('source/tex/texscanning.c', '''
        case internal_integer_cmd:
        case register_integer_cmd:
        case internal_attribute_cmd:
        case register_attribute_cmd:
            cur_val = eq_value(chr);''', '''
            if (cmd == internal_integer_cmd && tf_on(TF_MODE_CLOCK)
                && internal_integer_number(chr) >= time_code && internal_integer_number(chr) <= year_code)
                tf_clock_read();   /* TeXforge 0005 */''')

insert_after('source/tex/texmaincontrol.c', '''
void tex_assign_internal_integer_value(int a, halfword p, int val)
{''', '''
    if (tf_on(TF_MODE_CLOCK) && internal_integer_number(p) >= time_code && internal_integer_number(p) <= year_code)
        tf_clock_read();   /* TeXforge 0005: so that the host never overwrites a value the document set */''')
