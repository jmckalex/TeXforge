"""0005 -- Time from tf.now, LuaTeX (docs/04-engine-abi.md §6).

What: with TF_MODE_CLOCK,
  * the job's start time -- \\time, \\day, \\month and \\year
    (get_date_and_time), the PDF's /CreationDate, /ModDate and /ID, and
    \\pdffeedback creationdate -- is tf_ctl.now, read as UTC (as --utc), and
    PDF dates are written in UTC; SOURCE_DATE_EPOCH, which the stock program
    prefers, does not override it;
  * get_seconds_and_micros, whose only use is the initial \\randomseed, gives
    engine time, one microsecond per quiescent point since boot, as in
    pdfTeX, so the seed does not depend on the date;
  * where TeX can observe the date the engine calls tf_clock_read(): reading
    \\time, \\day, \\month or \\year as an internal quantity
    (short_scan_something_internal, which serves TeX and Lua's tex.year and
    its siblings alike), assigning to one of them (assign_internal_value: an
    assignment from TeX, the result of \\advance, \\multiply or \\divide, or
    tex.year = ... from Lua), and \\pdffeedback creationdate or
    pdf.getcreationdate();
  * the export tf_set_now(seconds) sets tf_ctl.now, runs fix_date_and_time
    again and makes the PDF start time be computed again at its next use.

Lua's own clocks (os.time, os.date, os.clock, os.gettimeofday,
socket.gettime, Lua's string-hash seed, luaotfload's timestamps) all reach the
host through libc and four of Emscripten's imports; the host serves those from
tf.now and tf.clock in CLOCK mode and reports a clock read for every
wall-clock read during a run (packages/engine-wasm/src/luatex-imports.ts).
"""

# --- luatex.c (tf_luatex.h is included by 0004) ---

edit('luatexdir/luatex.c', '''
int get_start_time(void) {
    if (start_time < 0) {''', '''
int get_start_time(void) {
    if (tf_on(TF_MODE_CLOCK))   /* TeXforge 0005: the time the host tells */
        return (int) tf_ctl_block.now;
    if (start_time < 0) {''')

edit('luatexdir/luatex.c', '''
    time_t myclock = get_start_time();
    struct tm *tmptr ;
    if (utc_option) {''', '''
    time_t myclock = get_start_time();
    struct tm *tmptr ;
    if (utc_option || tf_on(TF_MODE_CLOCK)) {   /* TeXforge 0005: UTC */''')

insert_after('luatexdir/luatex.c', '''
void get_seconds_and_micros(int *seconds, int *micros)
{''', '''
    if (tf_on(TF_MODE_CLOCK)) {   /* TeXforge 0005: engine time, one microsecond per quiescent point */
        *seconds = (int) (tf_ctl_block.clock / 1000000);
        *micros = (int) (tf_ctl_block.clock % 1000000);
        return;
    }''')

# --- pdfgen.c ---

insert_after('luatexdir/pdf/pdfgen.c', '#include "md5.h"', '''
#include "tf_luatex.h"   /* TeXforge 0005 */
''')

edit('luatexdir/pdf/pdfgen.c', '''
    char *time_str = pdf->start_time_str;
    /*tex Get the time. */
    if (utc_option) {''', '''
    char *time_str = pdf->start_time_str;
    /*tex Get the time. */
    if (utc_option || tf_on(TF_MODE_CLOCK)) {   /* TeXforge 0005: UTC */''')

edit('luatexdir/pdf/pdfgen.c', '''
char *getcreationdate(PDF pdf)
{
    initialize_start_time(pdf);
    return pdf->start_time_str;
}''', '''
char *getcreationdate(PDF pdf)
{
    if (tf_on(TF_MODE_CLOCK))   /* TeXforge 0005: \\pdffeedback creationdate observes the clock */
        tf_clock_read();
    initialize_start_time(pdf);
    return pdf->start_time_str;
}

/* TeXforge 0005: the host tells a new time, after restoring a checkpoint taken
   before the document read the clock.  \\time, \\day, \\month, \\year follow at
   once; the PDF start time is computed again at its next use. */
void tf_set_now(double seconds)
{
    tf_ctl_block.now = (int64_t) seconds;
    if (tf_on(TF_MODE_CLOCK)) {
        fix_date_and_time();
        static_pdf->start_time = 0;
    }
}''')

# --- lpdflib.c: pdf.getcreationdate() observes the clock as \\pdffeedback creationdate does ---

insert_after('luatexdir/lua/lpdflib.c', '#include "pdf/pdftables.h"', '''
#include "tf_luatex.h"   /* TeXforge 0005 */
''')

edit('luatexdir/lua/lpdflib.c', '''
static int getpdfcreationdate(lua_State * L)
{
    initialize_start_time(static_pdf);''', '''
static int getpdfcreationdate(lua_State * L)
{
    if (tf_on(TF_MODE_CLOCK))   /* TeXforge 0005: pdf.getcreationdate() observes the clock */
        tf_clock_read();
    initialize_start_time(static_pdf);''')

# --- scanning.c: \\time, \\day, \\month, \\year read (TeX, and tex.year from Lua) ---

insert_after('luatexdir/tex/scanning.c', '#include "ptexlib.h"', '''
#include "tf_luatex.h"   /* TeXforge 0005 */
''')

edit('luatexdir/tex/scanning.c', '''
        case assign_int_cmd:
            scanned_result(eqtb[m].cint, int_val_level);
            break;
        case assign_attr_cmd:''', '''
        case assign_int_cmd:
            if (m >= int_base + time_code && m <= int_base + year_code && tf_on(TF_MODE_CLOCK))
                tf_clock_read();   /* TeXforge 0005 */
            scanned_result(eqtb[m].cint, int_val_level);
            break;
        case assign_attr_cmd:''')

# --- maincontrol.c: an assignment to one of them counts as a read ---

insert_after('luatexdir/tex/maincontrol.c', '''
void assign_internal_value(int a, halfword p, int val)
{
    halfword n;''', '''
    if (p >= int_base + time_code && p <= int_base + year_code && tf_on(TF_MODE_CLOCK))
        tf_clock_read();   /* TeXforge 0005: so that the host never overwrites a value the document set */''')
