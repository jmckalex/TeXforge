"""0060 -- expl3's date constants as known readers of the clock, LuaTeX (docs/05-vfs-and-journal.md §5).

What: as pdftex/0060 (engines/src/tf_date_cells.h says the rule in full).  With TF_MODE_CLOCK
and TF_MODE_PREVIEW, a read of \\time, \\day, \\month, \\year or the creation date
(pdf.getcreationdate(), which expl3's \\everyjob calls in \\directlua for \\c_sys_timestamp_str,
and \\pdffeedback creationdate) while main_control fetches its next command, in \\everyjob, is
held back, and absorbed when that command defines one of expl3's six date constants with the
value the date gives; get_next meeting a constant, or string_lookup finding one (the token
library, tex.* by name, \\csname), reports a read.  tf_set_now returns an int, flushes the log and
writes the new date into the constants.

The boot phase ends when get_next first reads from a file level whose name is above 21 (a file:
18 to 20 are pseudo files, 21 is what Lua printed).

Besides, tf_clock_known(), exported: whether the Lua function that called the C function now
reading the wall clock is one whose time cannot reach the output (luaotfload's and lualibs'
timings, lualibs' random seed and time zone, expl3.lua's time zone and \\sys_timer epoch): the
stripped bytecode of the function one level up, hashed as 0015 hashes it, is in a table.
luatex-imports.ts serves those reads engine time and reports none of them; every other read is
served tf.now and reported, as before.

Why: as pdftex/0060.  In LuaLaTeX, besides expl3's constants, \\everyjob loads luaotfload, which
with lualibs reads the wall clock some seventy times, none of which can reach a page but each of
which was a read before the first line.
"""

# --- declarations (tf_luatex.h is included by every file below, or is added) ---

for f in ('luatexdir/tex/textoken.c', 'luatexdir/tex/primitive.c'):
    insert_after(f, '#include "ptexlib.h"', '''
#include "tf_luatex.h"   /* TeXforge 0060 */
''')

# --- the reads 0005 reports, with their kinds ---

edit('luatexdir/tex/scanning.c', '''
            if (m >= int_base + time_code && m <= int_base + year_code && tf_on(TF_MODE_CLOCK))
                tf_clock_read();   /* TeXforge 0005 */''', '''
            if (m >= int_base + time_code && m <= int_base + year_code && tf_on(TF_MODE_CLOCK))
                tf_dc_read(m - (int_base + time_code));   /* TeXforge 0005, 0060 */''')

edit('luatexdir/tex/maincontrol.c', '''
    if (p >= int_base + time_code && p <= int_base + year_code && tf_on(TF_MODE_CLOCK))
        tf_clock_read();   /* TeXforge 0005: so that the host never overwrites a value the document set */''', '''
    if (p >= int_base + time_code && p <= int_base + year_code && tf_on(TF_MODE_CLOCK))
        tf_dc_read(5);   /* TeXforge 0005, 0060: so that the host never overwrites a value the document set */''')

edit('luatexdir/pdf/pdfgen.c', '''
    if (tf_on(TF_MODE_CLOCK))   /* TeXforge 0005: \\pdffeedback creationdate observes the clock */
        tf_clock_read();''', '''
    if (tf_on(TF_MODE_CLOCK))   /* TeXforge 0005, 0060: \\pdffeedback creationdate observes the clock */
        tf_dc_read(4);''')

edit('luatexdir/lua/lpdflib.c', '''
    if (tf_on(TF_MODE_CLOCK))   /* TeXforge 0005: pdf.getcreationdate() observes the clock */
        tf_clock_read();''', '''
    if (tf_on(TF_MODE_CLOCK))   /* TeXforge 0005, 0060: pdf.getcreationdate() observes the clock */
        tf_dc_read(4);''')

# tf_set_now: the date cells too, and the log's buffer out first (its first line has the date).
edit('luatexdir/pdf/pdfgen.c', '''
void tf_set_now(double seconds)
{
    tf_ctl_block.now = (int64_t) seconds;
    if (tf_on(TF_MODE_CLOCK)) {
        fix_date_and_time();
        static_pdf->start_time = 0;
    }
}''', '''
int tf_set_now(double seconds)
{
    tf_ctl_block.now = (int64_t) seconds;
    if (tf_on(TF_MODE_CLOCK)) {
        fix_date_and_time();
        static_pdf->start_time = 0;
        /* TeXforge 0060: what the log holds back goes out now (the same bytes, at the same place,
           as later), so that the host finds the job's date in its first line and rewrites it. */
        if (log_opened_global)
            fflush(log_file);
        return tf_dc_set_now();   /* and the date cells */
    }
    return 0;
}''')

# --- get_next: the boot phase ends at a file; meeting a cell is a read ---

edit('luatexdir/tex/textoken.c', '''
    cur_cs = 0;
    if (istate != token_list) {
        /*tex Input from external file, |goto restart| if no input found. */
        if (!get_next_file())''', '''
    cur_cs = 0;
    if (istate != token_list) {
        if (tf_dc_boot && iname > 21)   /* TeXforge 0060: a file, not a pseudo file or Lua's */
            tf_dc_line();
        /*tex Input from external file, |goto restart| if no input found. */
        if (!get_next_file())''')

edit('luatexdir/tex/textoken.c', '''
    if ((cur_cmd == tab_mark_cmd || cur_cmd == car_ret_cmd) && align_state == 0) {
        insert_vj_template();
        goto RESTART;
    }
}''', '''
    if ((cur_cmd == tab_mark_cmd || cur_cmd == car_ret_cmd) && align_state == 0) {
        insert_vj_template();
        goto RESTART;
    }
    tf_dc_seen(cur_cs);   /* TeXforge 0060 */
}''')

# string_lookup: a name looked up (the token library, tex.* by name, \\csname) finds a cell.
edit('luatexdir/tex/primitive.c', '''
                p = insert_id(p, (const unsigned char *) s, (unsigned) l);
            }
            goto FOUND;
        }
        p = cs_next(p);
    }
  FOUND:
    return p;''', '''
                p = insert_id(p, (const unsigned char *) s, (unsigned) l);
            }
            goto FOUND;
        }
        p = cs_next(p);
    }
  FOUND:
    tf_dc_seen(p);   /* TeXforge 0060 */
    return p;''')

# --- main_control: the fetch marked, the dispatch counted ---

edit('luatexdir/tex/maincontrol.c', '''
          tf_resume:
            get_x_token();''', '''
          tf_resume:
            tf_dc_fetch = 1;   /* TeXforge 0060 */
            get_x_token();
            tf_dc_fetch = 0;''')

edit('luatexdir/tex/maincontrol.c', '''
        /*tex run the command */
        tf_size_commands++;   /* TeXforge 0015 */''', '''
        /*tex run the command */
        tf_size_commands++;   /* TeXforge 0015 */
        if (tf_dc_held)   /* TeXforge 0060 */
            tf_dc_dispatch();''')

edit('luatexdir/tex/maincontrol.c', '''
        tf_size_commands++;   /* TeXforge 0015 */
        (jump_table[(abs(mode) + cur_cmd)])();
        if (local_level <= ll) {''', '''
        tf_size_commands++;   /* TeXforge 0015 */
        if (tf_dc_held)   /* TeXforge 0060 */
            tf_dc_dispatch();
        (jump_table[(abs(mode) + cur_cmd)])();
        if (local_level <= ll) {''')

# --- prefixed_command: a macro, \\chardef or \\mathchardef defined ---

insert_after('luatexdir/tex/maincontrol.c', '''
            define(p, call_cmd + (a % 4), def_ref);''', '''
            tf_dc_defined(p);   /* TeXforge 0060 */''')
insert_after('luatexdir/tex/maincontrol.c', '''
                define(p, char_given_cmd, cur_val);''', '''
                tf_dc_defined(p);   /* TeXforge 0060 */''')
insert_after('luatexdir/tex/maincontrol.c', '''
                    define(p, math_given_cmd, cur_val);''', '''
                    tf_dc_defined(p);   /* TeXforge 0060 */''')

# --- expand.c, after 0015's tf_size_asker.h: the cells, and tf_clock_known ---

append('luatexdir/tex/expand.c', r'''
/* ---- TeXforge 0060: expl3's date constants (engines/src/tf_date_cells.h) ---- */
#define TF_DC_INT_PAR(k)        int_par(time_code + (k))
#define TF_DC_IS_CHARDEF(t)     ((t) == char_given_cmd || (t) == math_given_cmd)
#define TF_DC_MACRO             call_cmd
#define TF_DC_SET_EQUIV(p_, x_) (equiv(p_) = (x_))
#define TF_DC_SET_INFO(q_, x_)  set_token_info(q_, x_)
#define TF_DC_OTHER_TOKEN(c)    (other_token + (c))

/* The creation date as getcreationdate gives it, without reporting a read. */
static int tf_dc_creation(const char **s, int *l)
{
    initialize_start_time(static_pdf);
    *s = static_pdf->start_time_str;
    *l = (int) strlen(*s);
    return *l > 0;
}

#include "tf_date_cells.h"

/* The Lua functions (0015's hash of their stripped bytecode) whose wall-clock reads cannot reach
 * the output, in the TeX Live tree TeXforge ships.  A tree with other versions of these files
 * gives other hashes: those reads are then served the date and reported, as any other. */
static const char *const tf_clock_known_callers[] = {
    "3a497320e846f2d8",   /* luaotfload.lua, make_loader's loader: how long a module took */
    "55d604c83e053d70",   /* luaotfload.lua, loaders.initialize: the same, logged at level 4 */
    "6ccdc8e077cac347",   /* luaotfload.lua, main: "initialization completed in %0.3f seconds" */
    "cd9642cc2d5e70e9",   /* luaotfload-init.lua: "fontloader loaded in %0.3f seconds" */
    "25e25451619702e1",   /* luaotfload-database.lua, load_names: how long loading took */
    "29b9edd2cc89f44f",   /* lualibs-basic-merged.lua, its main chunk: math.initialseed, and
                             the start os.runtime() counts from */
    "6560ce872a76e07f",   /* lualibs-basic-merged.lua, os.runtime */
    "dfbd4e54ba047b31",   /* lualibs-basic-merged.lua, os.timezone: 0 in UTC, whatever the time */
    "d622007b24be6c7e",   /* lualibs-extended-merged.lua, statistics.starttiming */
    "6153cbdcc5b83f67",   /* lualibs-extended-merged.lua, statistics.stoptiming */
    "d507fe4b77ce2eae",   /* lualibs-extended-merged.lua, statistics.benchmarktimer */
    "6782d5de498bef80",   /* lualibs-extended-merged.lua, statistics.currenttime */
    "f3be61539e302546",   /* expl3.lua, its main chunk: os.date"%z" ("+0000" in UTC) and the
                             epoch \sys_timer: counts from */
    "059fdf51a23296f4",   /* expl3.lua, \__sys_elapsedtime: (\sys_timer:) */
    NULL
};

/* Functions that only pass a read on (lualibs' os.date, which supplies a default format): the
 * caller is the function above them. */
static const char *const tf_clock_wrappers[] = {
    "718508ef767a4a91",   /* lualibs-basic-merged.lua, os.date */
    NULL
};

static int tf_clock_in(const char *h, const char *const *list)
{
    int i;
    for (i = 0; list[i] != NULL; i++)
        if (strcmp(h, list[i]) == 0) return 1;
    return 0;
}

/* A C function is reading the wall clock (time(), gettimeofday(), CLOCK_REALTIME): 1 if the Lua
 * function that called it (past the wrappers) is in the table.  Every one of those gets engine
 * time, a start and the stop it is compared with alike, so the differences they log are engine
 * time too. */
int tf_clock_known(void)
{
    lua_Debug ar;
    char h[24];
    int i, level;
    if (Luas == NULL || !lua_getstack(Luas, 0, &ar)) return 0;
    lua_getinfo(Luas, "f", &ar);
    i = lua_iscfunction(Luas, -1);
    lua_pop(Luas, 1);
    if (!i) return 0;
    for (level = 1; level < 8; level++) {
        tf_sa_lua_level(Luas, level, h, sizeof h);
        if (!tf_clock_in(h, tf_clock_wrappers)) break;
    }
    /* For a new tree: TF_CLOCK_CALLERS in the engine's environment prints each caller. */
    if (getenv("TF_CLOCK_CALLERS") && lua_getstack(Luas, level, &ar) && lua_getinfo(Luas, "Sl", &ar))
        fprintf(stderr, "tf_clock_known: %s %s:%d\n", h, ar.short_src, ar.currentline);
    return tf_clock_in(h, tf_clock_known_callers);
}
''')
