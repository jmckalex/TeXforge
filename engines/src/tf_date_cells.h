/* tf_date_cells.h -- patch 0060: expl3's date constants as known readers of the
 * clock (docs/05-vfs-and-journal.md section 5, "The clock"; docs/04-engine-abi.md
 * section 6).
 *
 * Every LaTeX job reads the date at once: expl3's \everyjob sets
 * \c_sys_minute_int and \c_sys_hour_int from \time, \c_sys_day_int,
 * \c_sys_month_int and \c_sys_year_int from \day, \month and \year (each with
 * \int_const:Nn, a \chardef or \mathchardef), and \c_sys_timestamp_str from
 * the creation date (\str_const:Ne, an \xdef).  Reported as reads, they put
 * the first read of every LaTeX run before its first line, and a checkpoint
 * restored on another day could only be the boot one.
 *
 * Here those six constants are date cells.  A read of the date made while
 * main_control fetches its next command (the expansion before it), in the boot
 * phase (\everyjob: before get_next first takes a token from a file), is held
 * back; it is absorbed only if the command so fetched defines one
 * of the six cells, by name, with exactly the value the date gives (for the
 * timestamp: a macro whose text is the creation date as characters of
 * category 12), and every held read is of the kind that cell is made from
 * (\time for minute and hour, \day, \month, \year, the creation date for the
 * timestamp).  Anything else -- a read inside a command (an \edef, a
 * \message), a second command, a token from a file, a read of another kind, a
 * definition of something else, a value that is not the date's -- reports the
 * held reads as the read they are (tf_clock_read), at that moment, which is
 * before any checkpoint after them.  Between the read and the definition only
 * expansion happened: nothing was assigned, printed or typeset
 * (tf_size_commands, which main_control counts, moved by exactly one: the
 * definition's own command).  What the expansion leaves besides the value
 * would carry the date on unseen; expl3's \int_const:Nn and \str_const:Ne leave
 * nothing, and the names, the boot phase and the timing keep the absorbing to
 * them.
 *
 * After that, the cells are watched: every time get_next meets one of them
 * (to expand, execute, \show, \meaning, \let, \ifx, \the it, or to copy it
 * into a definition), the engine reports a read.  tf_dc_set_now, called by
 * tf_set_now, writes the new date into each cell, as a fresh job on that day
 * would have defined it, after checking that each still has the meaning it
 * was given; it returns nonzero if one does not (the host then restores an
 * earlier checkpoint).  So a checkpoint taken after \everyjob and before the
 * document's first read of the date (\today, \the\year, \pdfcreationdate,
 * Lua's os.date, a cell) is valid on another day once tf_set_now has run.
 *
 * Only with TF_MODE_CLOCK and TF_MODE_PREVIEW; otherwise every read is
 * reported, as before.  Included once per engine, after tf_size_asker.h,
 * whose accessors (TF_SA_*, tf_sa_name) it uses, with these besides:
 *   TF_DC_INT_PAR(k)             \time, \day, \month, \year for k = 0..3
 *   TF_DC_IS_CHARDEF(type)       the command of a \chardef or \mathchardef
 *                                constant whose equiv is its value
 *   TF_DC_MACRO                  the command of a macro without prefixes (call)
 *   TF_DC_SET_EQUIV(p, v), TF_DC_SET_INFO(q, t)
 *   TF_DC_OTHER_TOKEN(c)         character c of category 12 as a token
 *   tf_dc_creation(&s, &l)       the creation date string the engine has now
 *                                (computed if it has none)
 */
#ifndef TF_DATE_CELLS_H
#define TF_DATE_CELLS_H

#define TF_DC_TIME 0
#define TF_DC_DAY 1
#define TF_DC_MONTH 2
#define TF_DC_YEAR 3
#define TF_DC_CREATION 4
#define TF_DC_OTHER 5      /* an assignment to \time..\year, \advance of one: always a read */

#define TF_DC_CELLS 6
static const char *const tf_dc_names[TF_DC_CELLS] = {
    "c_sys_minute_int", "c_sys_hour_int", "c_sys_day_int", "c_sys_month_int", "c_sys_year_int",
    "c_sys_timestamp_str",
};
/* The kind of read each cell is made from. */
static const int tf_dc_from[TF_DC_CELLS] = { TF_DC_TIME, TF_DC_TIME, TF_DC_DAY, TF_DC_MONTH, TF_DC_YEAR, TF_DC_CREATION };

/* All of this is in the engine's memory, so a checkpoint keeps it. */
int tf_dc_boot = 1;                    /* no token taken from a file yet */
int tf_dc_fetch = 0;                   /* main_control is fetching its next command */
int tf_dc_held = 0;                    /* kinds of the reads held back, a bit each */
static int tf_dc_held_commands = 0;    /* tf_size_commands at the first of them */
static int tf_dc_cell[TF_DC_CELLS];    /* each cell's control sequence, 0 before it is defined */
static int tf_dc_value[TF_DC_CELLS];   /* the value it was given (int cells) */
int tf_dc_min = 0x7fffffff, tf_dc_max = -1;   /* the cells' range, get_next's quick test */

static int tf_dc_on(void)
{
    return (tf_ctl_block.mode & (TF_MODE_CLOCK | TF_MODE_PREVIEW)) == (TF_MODE_CLOCK | TF_MODE_PREVIEW);
}

/* The held reads are reads after all. */
static void tf_dc_release(void)
{
    if (tf_dc_held) {
        tf_dc_held = 0;
        tf_clock_read();
    }
}

/* A read of the date or time, of `kind` (TF_DC_*), where patch 0005 reported one. */
void tf_dc_read(int kind)
{
    if (!(tf_ctl_block.mode & TF_MODE_CLOCK)) return;
    if (tf_dc_boot && tf_dc_fetch && kind < TF_DC_OTHER && tf_dc_on()) {
        if (!tf_dc_held) tf_dc_held_commands = tf_size_commands;
        tf_dc_held |= 1 << kind;
        return;
    }
    tf_dc_release();
    tf_clock_read();
}

/* main_control dispatched a command while reads are held: the second one since releases them. */
void tf_dc_dispatch(void)
{
    if (tf_dc_held && tf_size_commands - tf_dc_held_commands > 1) tf_dc_release();
}

/* get_next takes a token from a file (the main file's first, after \everyjob): the boot phase is
 * over. */
void tf_dc_line(void)
{
    tf_dc_release();
    tf_dc_boot = 0;
}

/* get_next met a cell. */
void tf_dc_touch(int p)
{
    int k;
    for (k = 0; k < TF_DC_CELLS; k++)
        if (tf_dc_cell[k] == p) {
            tf_dc_release();
            tf_clock_read();
            return;
        }
}

/* The value cell k has from the date the engine has now (int cells). */
static int tf_dc_expected(int k)
{
    switch (k) {
    case 0: return TF_DC_INT_PAR(0) % 60;
    case 1: return TF_DC_INT_PAR(0) / 60;
    case 2: return TF_DC_INT_PAR(1);
    case 3: return TF_DC_INT_PAR(2);
    case 4: return TF_DC_INT_PAR(3);
    default: return -1;
    }
}

/* Whether macro p's text is exactly s (l characters of category 12, no parameters). */
static int tf_dc_text_is(int p, const char *s, int l)
{
    int q = TF_SA_LINK(TF_SA_EQUIV(p)), i;
    if (q == TF_SA_NULL || TF_SA_INFO(q) != TF_SA_END_MATCH) return 0;
    for (i = 0, q = TF_SA_LINK(q); i < l; i++, q = TF_SA_LINK(q))
        if (q == TF_SA_NULL || TF_SA_INFO(q) != TF_DC_OTHER_TOKEN((unsigned char) s[i])) return 0;
    return q == TF_SA_NULL;
}

/* Which cell p's name is, or -1. */
static int tf_dc_which(int p)
{
    const unsigned char *s = NULL;
    int l = 0, c = 0, k;
    if (tf_sa_name(p, &s, &l, &c) != 2) return -1;
    for (k = 0; k < TF_DC_CELLS; k++)
        if ((int) strlen(tf_dc_names[k]) == l && memcmp(tf_dc_names[k], s, (size_t) l) == 0) return k;
    return -1;
}

/* prefixed_command has just defined p (\chardef, \mathchardef, a macro). */
void tf_dc_defined(int p)
{
    int k, ok = 0;
    if (!tf_dc_held) return;
    k = tf_dc_which(p);
    if (k >= 0 && tf_dc_cell[k] == 0 && tf_dc_held == (1 << tf_dc_from[k])
        && tf_size_commands - tf_dc_held_commands == 1) {
        if (k < 5) {
            ok = TF_DC_IS_CHARDEF(TF_SA_EQ_TYPE(p)) && TF_SA_EQUIV(p) == tf_dc_expected(k);
        } else {
            const char *s = NULL;
            int l = 0;
            ok = TF_SA_EQ_TYPE(p) == TF_DC_MACRO && tf_dc_creation(&s, &l) && tf_dc_text_is(p, s, l);
        }
    }
    if (!ok) {
        tf_dc_release();
        return;
    }
    tf_dc_held = 0;
    tf_dc_cell[k] = p;
    tf_dc_value[k] = k < 5 ? TF_SA_EQUIV(p) : 0;
    if (p < tf_dc_min) tf_dc_min = p;
    if (p > tf_dc_max) tf_dc_max = p;
}

/* tf_set_now has set the new date (\time..\year, the creation date to be computed again): write
 * it into the cells.  0 if all of them now have what a job started on that day gives them. */
int tf_dc_set_now(void)
{
    int k, bad = tf_dc_held != 0;   /* a read in flight carries the old date */
    for (k = 0; k < TF_DC_CELLS; k++) {
        int p = tf_dc_cell[k];
        if (p == 0) continue;
        if (k < 5) {
            if (!TF_DC_IS_CHARDEF(TF_SA_EQ_TYPE(p)) || TF_SA_EQUIV(p) != tf_dc_value[k]) { bad = 1; continue; }
            tf_dc_value[k] = tf_dc_expected(k);
            TF_DC_SET_EQUIV(p, tf_dc_value[k]);
        } else {
            const char *s = NULL;
            int l = 0, i, q;
            /* The text it has is the old date's: as long as the new one, every character of
             * category 12. */
            if (TF_SA_EQ_TYPE(p) != TF_DC_MACRO || !tf_dc_creation(&s, &l)) { bad = 1; continue; }
            q = TF_SA_LINK(TF_SA_EQUIV(p));
            if (q == TF_SA_NULL || TF_SA_INFO(q) != TF_SA_END_MATCH) { bad = 1; continue; }
            for (i = 0, q = TF_SA_LINK(q); i < l && q != TF_SA_NULL; i++, q = TF_SA_LINK(q))
                if (TF_SA_INFO(q) < TF_DC_OTHER_TOKEN(0) || TF_SA_INFO(q) > TF_DC_OTHER_TOKEN(255)) break;
            if (i != l || q != TF_SA_NULL) { bad = 1; continue; }
            for (i = 0, q = TF_SA_LINK(TF_SA_LINK(TF_SA_EQUIV(p))); i < l; i++, q = TF_SA_LINK(q))
                TF_DC_SET_INFO(q, TF_DC_OTHER_TOKEN((unsigned char) s[i]));
        }
    }
    return bad;
}

#endif
