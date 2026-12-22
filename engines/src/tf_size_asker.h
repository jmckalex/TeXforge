/* tf_size_asker.h -- patch 0015: who asked for a file's size (docs/04-engine-abi.md
 * section 4.2, docs/05-vfs-and-journal.md section 5, level 1).
 *
 * Included once per engine, by the patched lib/texmfmp.c (pdfTeX, XeTeX) and
 * luatexdir/tex/expand.c (LuaTeX), after the engine has defined the accessors
 * listed below.  tf_sa_ask() describes a size request to the host through the
 * import tf_size_asker (tf_abi.h has the format) and returns the host's
 * verdict.  It reads TeX's tables and changes nothing in them: the engine
 * computes the same thing whatever the verdict.
 *
 * What the engine provides:
 *   TF_SA_NULL                      the null pointer of token lists
 *   TF_SA_INFO(q), TF_SA_LINK(q)    a token node's token and the next node
 *   TF_SA_CS_FLAG                   a token t >= it is control sequence t - flag
 *   TF_SA_CMD(t), TF_SA_CHR(t)      a character token's command and character
 *   TF_SA_MATCH, TF_SA_END_MATCH, TF_SA_PROTECTED   the parameter-text tokens
 *   TF_SA_EQ_TYPE(p), TF_SA_EQUIV(p), TF_SA_IS_MACRO(type)
 *   TF_SA_MAX_CS                    the largest index a control sequence can have
 *   TF_SA_RECORD, TF_SA_INPUT_PTR, TF_SA_LEVEL(l)   the input stack (a pointer
 *                                   to level l's record, cur_input at the top)
 *   TF_SA_IS_MACRO_FRAME(r), TF_SA_FRAME_START(r), TF_SA_FRAME_NAME(r),
 *   TF_SA_FRAME_PARAMS(r)           a macro's token list: its reference count,
 *                                   the control sequence, its first parameter's
 *                                   place in the parameter stack
 *   TF_SA_PARAM_PTR, TF_SA_PARAM(k) the parameter stack
 *   TF_SA_PUT_CHR(o, c)             append character c of a token as bytes
 *                                   (tf_sa_put_byte or tf_sa_put_utf8)
 *   TF_SA_TRACING_MACROS            the value of \tracingmacros
 *   tf_sa_name(p, &s, &l, &c)       2: p's name is s (l bytes); 1: p has no
 *                                   name but a fixed place c (an active
 *                                   character, a one-character name); 0: neither
 *   tf_sa_lookup(s, l)              the control sequence named s, never making
 *                                   one; 0 if there is none
 * and counts main_control's dispatches in tf_size_commands, and calls
 * tf_size_context() when show_context() or runaway() is about to print.
 *
 * Where else a size's digits can be seen, so that a narrowed request would
 * hide a change from the log (docs/05 section 5): macro_call prints every
 * argument while \tracingmacros is positive, so then the host is not asked
 * (the request is a full stat); and an error's context (show_context(), also
 * LuaTeX's tex.show_context(), and runaway() before it) prints the arguments
 * being read, so a context printed before the next command after a narrowed
 * request makes the engine stat that file again, as a full stat, there.
 */
#ifndef TF_SIZE_ASKER_H
#define TF_SIZE_ASKER_H

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include "tf_abi.h"

/* Commands main_control has dispatched (the engine counts them).  Two size
 * requests with the same count were made in one expansion: nothing could be
 * assigned or a group ended between them. */
int tf_size_commands = 0;

/* All of this is in the engine's memory, so a checkpoint keeps it. */
static int tf_sa_seq, tf_sa_prev_seq, tf_sa_prev_verdict, tf_sa_prev_commands;
static char tf_sa_prev_asked[512], tf_sa_prev_found[1024];

/* The files of the narrowed requests made since the last command (their count
 * was tf_sa_live_commands): until a command is dispatched their digits may
 * still be in the arguments TeX is reading. */
#define TF_SA_LIVE_MAX 8
static int tf_sa_live_commands = -1, tf_sa_live_n = 0;
static char tf_sa_live_found[TF_SA_LIVE_MAX][1024];

typedef unsigned long long tf_sa_hash;
#define TF_SA_BASIS 0xcbf29ce484222325ULL

/* The control sequences whose meaning (with all its macros reach) each description names, comma
 * separated: the same list as SIZE_READERS in packages/engine-wasm/src/size-readers.ts. Not taken
 * from the environment, which a document can read (os.getenv, and kpathsea expands $VAR in a
 * file name). */
#define TF_SA_READERS "__file_full_name_auxii:nn"

typedef struct { char *b; int n, cap, over; } tf_sa_out;

static void tf_sa_put(tf_sa_out *o, const char *s, int l)
{
    if (o->n + l > o->cap) { o->over = 1; return; }
    memcpy(o->b + o->n, s, (size_t) l);
    o->n += l;
}
static void tf_sa_puts(tf_sa_out *o, const char *s) { tf_sa_put(o, s, (int) strlen(s)); }
static void tf_sa_put_hash(tf_sa_out *o, tf_sa_hash h)
{
    char hex[17];
    snprintf(hex, sizeof hex, "%016llx", h);
    tf_sa_put(o, hex, 16);
}
static inline void tf_sa_put_byte(tf_sa_out *o, int c) { char b = (char) c; tf_sa_put(o, &b, 1); }
static inline void tf_sa_put_utf8(tf_sa_out *o, int c)
{
    char b[4];
    int n;
    if (c < 0x80) { b[0] = (char) c; n = 1; }
    else if (c < 0x800) { b[0] = (char) (0xC0 | (c >> 6)); b[1] = (char) (0x80 | (c & 0x3F)); n = 2; }
    else if (c < 0x10000) {
        b[0] = (char) (0xE0 | (c >> 12)); b[1] = (char) (0x80 | ((c >> 6) & 0x3F));
        b[2] = (char) (0x80 | (c & 0x3F)); n = 3;
    } else {
        b[0] = (char) (0xF0 | (c >> 18)); b[1] = (char) (0x80 | ((c >> 12) & 0x3F));
        b[2] = (char) (0x80 | ((c >> 6) & 0x3F)); b[3] = (char) (0x80 | (c & 0x3F)); n = 4;
    }
    tf_sa_put(o, b, n);
}

/* FNV-1a, 64 bits. */
static tf_sa_hash tf_sa_fnv(tf_sa_hash h, const void *p, int l)
{
    const unsigned char *s = (const unsigned char *) p;
    while (l-- > 0) { h ^= *s++; h *= 0x100000001b3ULL; }
    return h;
}
static tf_sa_hash tf_sa_fnv_int(tf_sa_hash h, int v)
{
    unsigned u = (unsigned) v;
    unsigned char b[4];
    b[0] = u & 0xff; b[1] = (u >> 8) & 0xff; b[2] = (u >> 16) & 0xff; b[3] = u >> 24;
    return tf_sa_fnv(h, b, 4);
}

/* A control sequence by its name, which is the same from one run of a format to the next. */
static tf_sa_hash tf_sa_hash_cs(tf_sa_hash h, int p)
{
    const unsigned char *s = NULL;
    int l = 0, c = 0;
    switch (tf_sa_name(p, &s, &l, &c)) {
    case 2: h = tf_sa_fnv(h, "C", 1); h = tf_sa_fnv(h, s, l); return tf_sa_fnv(h, "", 1);
    case 1: h = tf_sa_fnv(h, "K", 1); return tf_sa_fnv_int(h, c);
    default: h = tf_sa_fnv(h, "P", 1); return tf_sa_fnv_int(h, p);
    }
}

static tf_sa_hash tf_sa_hash_token(tf_sa_hash h, int t)
{
    if (t >= TF_SA_CS_FLAG) return tf_sa_hash_cs(h, t - TF_SA_CS_FLAG);
    h = tf_sa_fnv(h, "T", 1);
    h = tf_sa_fnv_int(h, TF_SA_CMD(t));
    return tf_sa_fnv_int(h, TF_SA_CHR(t));
}

#define TF_SA_LIST_MAX 100000

/* A token list from its first node. */
static tf_sa_hash tf_sa_hash_list(int q)
{
    tf_sa_hash h = TF_SA_BASIS;
    int n = 0;
    for (; q != TF_SA_NULL && n < TF_SA_LIST_MAX; q = TF_SA_LINK(q), n++) h = tf_sa_hash_token(h, TF_SA_INFO(q));
    return q == TF_SA_NULL ? h : tf_sa_fnv(h, "+", 1);
}

/* ---- the meaning of a control sequence and of everything its macros name ---- */

#define TF_SA_SET 16384           /* a power of two */
#define TF_SA_MAX_VISIT 6000
static int tf_sa_keys[TF_SA_SET];
static unsigned tf_sa_gens[TF_SA_SET];
static unsigned tf_sa_gen;
static int tf_sa_queue[TF_SA_MAX_VISIT];

/* 1 if p was not yet in the set (it is now). */
static int tf_sa_mark(int p)
{
    unsigned i = ((unsigned) p * 2654435761u) & (TF_SA_SET - 1);
    while (tf_sa_gens[i] == tf_sa_gen) {
        if (tf_sa_keys[i] == p) return 0;
        i = (i + 1) & (TF_SA_SET - 1);
    }
    tf_sa_gens[i] = tf_sa_gen;
    tf_sa_keys[i] = p;
    return 1;
}

/* expl3's message functions (msg_..., __msg_..., __kernel_msg_...): reached only from the kernel's
 * guards (\__seq_item:n outside a mapping, a misused \exp_end_continue_f:w), which the hashed state
 * never takes, they lead into LaTeX macros that change all the time (\protect, the current file).
 * The closure takes their own meaning and does not follow it. */
static int tf_sa_leaf(int p)
{
    const unsigned char *s = NULL;
    int l = 0, c = 0;
    if (tf_sa_name(p, &s, &l, &c) != 2) return 0;
    return (l > 4 && memcmp(s, "msg_", 4) == 0) || (l > 6 && memcmp(s, "__msg_", 6) == 0)
        || (l > 13 && memcmp(s, "__kernel_msg_", 13) == 0);
}

/* p's meaning; for a macro, its token list, and in turn the meaning of every control sequence
 * reached that way, in the order first named (breadth first), but for tf_sa_leaf's. A macro is
 * the same tomorrow only if everything it can expand to is. */
static tf_sa_hash tf_sa_closure(int root)
{
    tf_sa_hash h = TF_SA_BASIS;
    int head = 0, tail = 0;
    if (++tf_sa_gen == 0) { memset(tf_sa_gens, 0, sizeof tf_sa_gens); tf_sa_gen = 1; }
    tf_sa_mark(root);
    tf_sa_queue[tail++] = root;
    while (head < tail) {
        int p = tf_sa_queue[head++], type, v, q, n = 0;
        h = tf_sa_hash_cs(h, p);
        if (p <= 0 || p > TF_SA_MAX_CS) { h = tf_sa_fnv(h, "?", 1); continue; }
        type = TF_SA_EQ_TYPE(p);
        v = TF_SA_EQUIV(p);
        h = tf_sa_fnv_int(h, type);
        if (!TF_SA_IS_MACRO(type)) { h = tf_sa_fnv_int(h, v); continue; }
        for (q = TF_SA_LINK(v); q != TF_SA_NULL && n < TF_SA_LIST_MAX; q = TF_SA_LINK(q), n++) {
            int t = TF_SA_INFO(q);
            h = tf_sa_hash_token(h, t);
            if (t >= TF_SA_CS_FLAG && !(p != root && tf_sa_leaf(p)) && tf_sa_mark(t - TF_SA_CS_FLAG)) {
                if (tail == TF_SA_MAX_VISIT) return tf_sa_fnv(h, "+", 1);
                tf_sa_queue[tail++] = t - TF_SA_CS_FLAG;
            }
        }
        h = tf_sa_fnv(h, q == TF_SA_NULL ? "." : "+", 1);
    }
    return h;
}

/* ---- the macros being expanded ---- */

static void tf_sa_put_name(tf_sa_out *o, int p)
{
    const unsigned char *s = NULL;
    int l = 0, c = 0;
    if (tf_sa_name(p, &s, &l, &c) == 2 && !memchr(s, '\n', (size_t) l) && !memchr(s, '\t', (size_t) l))
        tf_sa_put(o, (const char *) s, l);
    else
        tf_sa_puts(o, "?");
}

/* A macro argument: `\name` if it is one control sequence with a name; `=` and its characters
 * if it is nothing but spaces and characters of category 12 (a string, as expl3 makes them);
 * otherwise `-`. */
static void tf_sa_put_param(tf_sa_out *o, int q)
{
    static char tmp[600];
    tf_sa_out s = { tmp, 0, sizeof tmp, 0 };
    int t;
    if (q != TF_SA_NULL && TF_SA_INFO(q) >= TF_SA_CS_FLAG && TF_SA_LINK(q) == TF_SA_NULL) {
        tf_sa_put(&s, "\\", 1);
        tf_sa_put_name(&s, TF_SA_INFO(q) - TF_SA_CS_FLAG);
        if (s.n == 2 && tmp[1] == '?') s.over = 1;
    } else {
        tf_sa_put(&s, "=", 1);
        for (; q != TF_SA_NULL && !s.over; q = TF_SA_LINK(q)) {
            t = TF_SA_INFO(q);
            if (t >= TF_SA_CS_FLAG) { s.over = 1; break; }
            if (TF_SA_CMD(t) == 12 && TF_SA_CHR(t) != '\n' && TF_SA_CHR(t) != '\t' && TF_SA_CHR(t) != '\r')
                TF_SA_PUT_CHR(&s, TF_SA_CHR(t));
            else if (TF_SA_CMD(t) == 10 && TF_SA_CHR(t) == ' ')
                tf_sa_put(&s, " ", 1);
            else
                s.over = 1;
        }
    }
    if (s.over) tf_sa_puts(o, "-");
    else tf_sa_put(o, tmp, s.n);
}

/* The innermost macros being expanded, at most four: the hash of the token list each is reading
 * (all of it, parameter text and body), its name, its first two arguments. */
static void tf_sa_put_frames(tf_sa_out *o)
{
    int lvl, frames = 0;
    for (lvl = TF_SA_INPUT_PTR; lvl >= 0 && frames < 4; lvl--) {
        TF_SA_RECORD *r = TF_SA_LEVEL(lvl);
        int first, q, t, nparams = 0, base, k;
        if (!TF_SA_IS_MACRO_FRAME(r)) continue;
        first = TF_SA_LINK(TF_SA_FRAME_START(r));
        tf_sa_puts(o, "\nframe ");
        tf_sa_put_hash(o, tf_sa_hash_list(first));
        tf_sa_puts(o, " ");
        tf_sa_put_name(o, TF_SA_FRAME_NAME(r));
        /* the parameter text: an optional \protected mark, then match tokens and delimiters */
        q = first;
        if (q != TF_SA_NULL && TF_SA_INFO(q) == TF_SA_PROTECTED) q = TF_SA_LINK(q);
        for (; q != TF_SA_NULL && (t = TF_SA_INFO(q)) != TF_SA_END_MATCH; q = TF_SA_LINK(q))
            if (t >= TF_SA_MATCH && t < TF_SA_END_MATCH) nparams++;
        base = TF_SA_FRAME_PARAMS(r);
        for (k = 0; k < 2; k++) {
            tf_sa_puts(o, "\t");
            if (k < nparams && base >= 0 && base + k < TF_SA_PARAM_PTR) tf_sa_put_param(o, TF_SA_PARAM(base + k));
            else tf_sa_puts(o, "-");
        }
        frames++;
    }
}

static int tf_sa_clean(const char *s, int l)
{
    return l >= 0 && !memchr(s, '\n', (size_t) l) && !memchr(s, '\t', (size_t) l) && !memchr(s, '\0', (size_t) l);
}

static void tf_sa_keep(char *into, int cap, const char *s, int l)
{
    if (l < cap && tf_sa_clean(s, l)) { memcpy(into, s, (size_t) l); into[l] = 0; }
    else into[0] = 0;
}

/* A size request: the document asked about `asked` (alen bytes) and the engine is about to stat()
 * `found`. `extra` is one more line for the description, or NULL. Returns the host's verdict:
 * 0 if the size's value may be depended on, else the code of the rule that showed it is not. */
static int tf_sa_ask(const char *asked, int alen, const char *found, const char *extra)
{
    static char buf[16384];
    tf_sa_out o = { buf, 0, sizeof buf, 0 };
    char num[128];
    const char *names = TF_SA_READERS;
    int flen = (int) strlen(found), verdict;
    int live = tf_sa_live_n > 0 && tf_sa_live_commands == tf_size_commands;
    tf_sa_seq++;
    /* Not asked, so a full stat: while \tracingmacros is positive (macro_call
     * prints the digits as arguments; changing it takes a command), or if the
     * file could not be stat()ed again for tf_size_context(). */
    if (TF_SA_TRACING_MACROS > 0 || flen >= (int) sizeof tf_sa_live_found[0]
        || (live && tf_sa_live_n == TF_SA_LIVE_MAX)) {
        tf_stat_hint(0);   /* no reason left over: the stat that follows is full */
        tf_stat_hint(2);   /* 0061: of the size only */
        verdict = 0;
        goto record;
    }
    snprintf(num, sizeof num, "seq %d\ncommands %d\nprev %d %d %d\nprevasked ",
             tf_sa_seq, tf_size_commands, tf_sa_prev_seq, tf_sa_prev_verdict, tf_sa_prev_commands);
    tf_sa_puts(&o, num);
    tf_sa_puts(&o, tf_sa_prev_asked);
    tf_sa_puts(&o, "\nprevfound ");
    tf_sa_puts(&o, tf_sa_prev_found);
    tf_sa_puts(&o, "\nasked ");
    tf_sa_put(&o, asked, alen);
    tf_sa_puts(&o, "\nfound ");
    tf_sa_put(&o, found, flen);
    if (extra) { tf_sa_puts(&o, "\n"); tf_sa_puts(&o, extra); }
    tf_sa_put_frames(&o);
    while (names && *names) {
        const char *e = strchr(names, ',');
        int l = e ? (int) (e - names) : (int) strlen(names), p = tf_sa_lookup(names, l);
        tf_sa_puts(&o, "\nnamed ");
        if (p) tf_sa_put_hash(&o, tf_sa_closure(p));
        else tf_sa_puts(&o, "-");
        tf_sa_puts(&o, " ");
        tf_sa_put(&o, names, l);
        names = e ? e + 1 : NULL;
    }
    if (o.over || !tf_sa_clean(asked, alen) || !tf_sa_clean(found, flen)) {
        o.n = 0;
        o.over = 0;
        snprintf(num, sizeof num, "seq %d\nunreadable", tf_sa_seq);
        tf_sa_puts(&o, num);
    }
    verdict = tf_size_asker(buf, o.n);
    if (verdict != 0) {
        if (!live) tf_sa_live_n = 0;
        tf_sa_live_commands = tf_size_commands;
        memcpy(tf_sa_live_found[tf_sa_live_n++], found, (size_t) flen + 1);
    }
record:
    tf_sa_prev_seq = tf_sa_seq;
    tf_sa_prev_verdict = verdict;
    tf_sa_prev_commands = tf_size_commands;
    tf_sa_keep(tf_sa_prev_asked, sizeof tf_sa_prev_asked, asked, alen);
    tf_sa_keep(tf_sa_prev_found, sizeof tf_sa_prev_found, found, flen);
    if (!tf_sa_prev_asked[0] || !tf_sa_prev_found[0]) tf_sa_prev_verdict = 0;
    return verdict;
}

/* show_context() is about to print the input stack (an error, a fatal
 * overflow, LuaTeX's tex.show_context()), or runaway() the argument being
 * scanned.  If no command has been dispatched since a narrowed request, that
 * file's digits may be in an argument it prints: stat it again, as a full
 * stat, so that the journal records the size itself here, before the print. */
void tf_size_context(void)
{
    struct stat st;
    int i;
    if (tf_sa_live_n > 0 && tf_sa_live_commands == tf_size_commands) {
        for (i = 0; i < tf_sa_live_n; i++) {
            tf_stat_hint(2);   /* 0061: the size only */
            stat(tf_sa_live_found[i], &st);
            tf_stat_hint(0);
        }
    }
    tf_sa_live_n = 0;
}

#endif /* TF_SIZE_ASKER_H */
