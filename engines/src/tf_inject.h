/* tf_inject.h -- patch 0018's tokeniser, shared by pdfTeX, LuaTeX and XeTeX (docs/04-engine-abi.md §2.5).
 *
 * Turns bytes of TeX source into tokens under one fixed regime, whatever catcodes are in force
 * where the engine is paused (it may be paused inside verbatim):
 *
 *   \  escape            {  }  begin and end group     $  math shift     &  alignment tab
 *   #  parameter         ^  superscript                _  subscript      ~  active
 *   %  comment           space and tab  space          A-Z a-z @  letter
 *   bytes 0x80 and up    pdfTeX: active characters, as pdfLaTeX has them when it reads the .aux;
 *                        LuaTeX, XeTeX: UTF-8, a letter if iswalpha() says so, else other
 *   everything else      other (including ^^@ and DEL)
 *
 * Lines end at LF, CR LF or CR.  As TeX's input_line does, blanks at the end of a line are
 * dropped, and a line that ended with a terminator gets an end-of-line character (13, category
 * 5) after its last character; the text's last line, if it has no terminator, gets none.  The
 * end of a line is a space after a character (state mid_line), nothing after a control word or a
 * space (skip_blanks), and nothing on an empty line (new_line: TeX would make a \par; here it is
 * skipped).  A space is a space token after a character and nothing otherwise.  After a control
 * word, or a control symbol whose character is a space, spaces are skipped.  ^^ forms are
 * reduced as TeX reduces them (^^ followed by two lowercase hex digits, or by one character below
 * 128; LuaTeX and XeTeX also ^^^^ with four and ^^^^^^ with six hex digits).  A \ at the very end of the text
 * is \csname\endcsname, a \ at the end of a terminated line is \^^M, as in TeX.
 *
 * Braces must balance: a } that closes nothing, or a { left open, makes the text malformed.
 *
 * The includer defines, before including this file:
 *   TF_INJ_UTF8              1 to decode UTF-8 (LuaTeX, XeTeX), 0 to take bytes as characters (pdfTeX)
 *   TF_INJ_HIGH_CAT(c)       the category of a character >= 0x80
 *   int tf_inj_char(int cat, int c)                  a character token (category 1-4, 6-8, 10-12)
 *   int tf_inj_active(int c)                         an active character
 *   int tf_inj_cs(const unsigned char *s, int len)   a control sequence by name: len bytes (UTF-8
 *                                                    in LuaTeX), 0 for \csname\endcsname
 * each returning 0 to go on, or a TF_INJ_* code to stop.  tf_inj_scan(text, len, build) calls
 * them only when `build` is nonzero; without it, it only checks the text, changing nothing, so
 * that the engine can refuse a malformed text before it has entered any name in its hash.
 */
#ifndef TF_INJECT_H
#define TF_INJECT_H

#include "tf_abi.h"

typedef struct {
    const unsigned char *s;   /* the line, without its terminator and trailing blanks */
    int n;                    /* its length */
    int eol;                  /* 1: an end-of-line character follows s[n-1] */
    int i;                    /* the next position */
    int bad;                  /* not UTF-8 */
} tf_inj_line;

static unsigned char tf_inj_name[TF_INJ_NAME_MAX + 8];

static int tf_inj_hex(int c)
{
    return (c >= '0' && c <= '9') ? c - '0' : (c >= 'a' && c <= 'f') ? c - 'a' + 10 : -1;
}

static int tf_inj_cat(int c)
{
    switch (c) {
    case '\\': return 0;
    case '{': return 1;
    case '}': return 2;
    case '$': return 3;
    case '&': return 4;
    case 13: return 5;
    case '#': return 6;
    case '^': return 7;
    case '_': return 8;
    case ' ': case '\t': return 10;
    case '@': return 11;
    case '~': return 13;
    case '%': return 14;
    }
    if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')) return 11;
    if (c >= 0x80) return TF_INJ_HIGH_CAT(c);
    return 12;
}

/* The raw character at byte i of the line and its width in bytes; -1 past the end. */
static int tf_inj_raw(tf_inj_line *L, int i, int *w)
{
    if (i < L->n) {
        int c = L->s[i], k, need;
        *w = 1;
        if (!TF_INJ_UTF8 || c < 0x80) return c;
        if (c >= 0xC2 && c <= 0xDF) { need = 1; c &= 0x1F; }
        else if (c >= 0xE0 && c <= 0xEF) { need = 2; c &= 0x0F; }
        else if (c >= 0xF0 && c <= 0xF4) { need = 3; c &= 0x07; }
        else { L->bad = 1; return c; }
        for (k = 1; k <= need; k++) {
            int d = (i + k < L->n) ? L->s[i + k] : -1;
            if (d < 0x80 || d > 0xBF) { L->bad = 1; return L->s[i]; }
            c = (c << 6) | (d & 0x3F);
        }
        if ((need == 2 && c < 0x800) || (need == 3 && (c < 0x10000 || c > 0x10FFFF))
            || (c >= 0xD800 && c <= 0xDFFF)) {
            L->bad = 1;
            return L->s[i];
        }
        *w = need + 1;
        return c;
    }
    *w = 1;
    if (i == L->n && L->eol) return 13;
    return -1;
}

/* LuaTeX's ^^^^xxxx and ^^^^^^xxxxxx: `count` carets at byte i (one already read at i-1 is not
 * counted), then `digits` lowercase hex digits.  Returns the code point and its bytes, or -1. */
static int tf_inj_long_caret(tf_inj_line *L, int i, int carets, int digits, int *used)
{
    int k, v = 0, w;
    for (k = 0; k < carets; k++)
        if (tf_inj_raw(L, i + k, &w) != '^') return -1;
    for (k = 0; k < digits; k++) {
        int h = tf_inj_hex(tf_inj_raw(L, i + carets + k, &w));
        if (h < 0) return -1;
        v = v * 16 + h;
    }
    if (v > 0x10FFFF) return -1;
    *used = carets + digits;
    return v;
}

/* The next character, with ^^ forms reduced (tex.web §352 and §355), or -1 at the end of the
 * line.  Every character here is one byte wide except decoded UTF-8, which never starts a ^^. */
static int tf_inj_next(tf_inj_line *L)
{
    int w, c = tf_inj_raw(L, L->i, &w);
    if (c < 0) return -1;
    L->i += w;
    while (c == '^') {
        int w2, d, e, used;
        if (tf_inj_raw(L, L->i, &w2) != '^') break;
        if (TF_INJ_UTF8) {
            int v = tf_inj_long_caret(L, L->i + 1, 4, 6, &used);
            if (v < 0) v = tf_inj_long_caret(L, L->i + 1, 2, 4, &used);
            if (v >= 0) { L->i += 1 + used; c = v; continue; }
        }
        d = tf_inj_raw(L, L->i + 1, &w);
        if (d < 0 || d >= 0x80) break;   /* TeX: loc < limit, and the character below 128 */
        e = tf_inj_raw(L, L->i + 2, &w);
        if (tf_inj_hex(d) >= 0 && e >= 0 && tf_inj_hex(e) >= 0) {
            c = tf_inj_hex(d) * 16 + tf_inj_hex(e);
            L->i += 3;
        } else {
            c = d < 0x40 ? d + 0x40 : d - 0x40;
            L->i += 2;
        }
    }
    return c;
}

/* Append character c to the name being collected (UTF-8 in LuaTeX). */
static int tf_inj_put(int *len, int c)
{
    int l = *len;
    if (l + 4 > TF_INJ_NAME_MAX) return TF_INJ_TOO_LONG;
    if (!TF_INJ_UTF8 || c < 0x80) {
        tf_inj_name[l++] = (unsigned char) c;
    } else if (c < 0x800) {
        tf_inj_name[l++] = (unsigned char) (0xC0 | (c >> 6));
        tf_inj_name[l++] = (unsigned char) (0x80 | (c & 0x3F));
    } else if (c < 0x10000) {
        tf_inj_name[l++] = (unsigned char) (0xE0 | (c >> 12));
        tf_inj_name[l++] = (unsigned char) (0x80 | ((c >> 6) & 0x3F));
        tf_inj_name[l++] = (unsigned char) (0x80 | (c & 0x3F));
    } else {
        tf_inj_name[l++] = (unsigned char) (0xF0 | (c >> 18));
        tf_inj_name[l++] = (unsigned char) (0x80 | ((c >> 12) & 0x3F));
        tf_inj_name[l++] = (unsigned char) (0x80 | ((c >> 6) & 0x3F));
        tf_inj_name[l++] = (unsigned char) (0x80 | (c & 0x3F));
    }
    *len = l;
    return TF_INJ_OK;
}

#define TF_INJ_N 0   /* new_line */
#define TF_INJ_M 1   /* mid_line */
#define TF_INJ_S 2   /* skip_blanks */

#define TF_INJ_EMIT(call) do { if (build) { int r_ = (call); if (r_) return r_; } } while (0)

static int tf_inj_scan(const unsigned char *src, int len, int build)
{
    int braces = 0, i = 0, bad = 0;
    while (i < len) {
        tf_inj_line L;
        int start = i, end, state = TF_INJ_N;
        while (i < len && src[i] != '\n' && src[i] != '\r') i++;
        end = i;
        L.eol = i < len;
        if (i < len) i += (src[i] == '\r' && i + 1 < len && src[i + 1] == '\n') ? 2 : 1;
        while (end > start && (src[end - 1] == ' ' || src[end - 1] == '\t')) end--;
        L.s = src + start;
        L.n = end - start;
        L.i = 0;
        L.bad = 0;
        for (;;) {
            int c = tf_inj_next(&L), cat;
            if (c < 0) break;
            cat = tf_inj_cat(c);
            if (cat == 0) {   /* a control sequence (tex.web §354-356) */
                int nlen = 0, r, at, d = tf_inj_next(&L);
                if (d < 0) {   /* \ at the end of the text: \csname\endcsname */
                    TF_INJ_EMIT(tf_inj_cs(tf_inj_name, 0));
                    state = TF_INJ_M;
                    continue;
                }
                if ((r = tf_inj_put(&nlen, d))) return r;
                if (tf_inj_cat(d) == 11) {
                    for (;;) {
                        at = L.i;
                        d = tf_inj_next(&L);
                        if (d < 0 || tf_inj_cat(d) != 11) { L.i = at; break; }
                        if ((r = tf_inj_put(&nlen, d))) return r;
                    }
                    state = TF_INJ_S;
                } else {
                    state = tf_inj_cat(d) == 10 ? TF_INJ_S : TF_INJ_M;
                }
                TF_INJ_EMIT(tf_inj_cs(tf_inj_name, nlen));
                continue;
            }
            switch (cat) {
            case 5:    /* end of line: a space after a character; the rest of the line is gone */
                if (state == TF_INJ_M) TF_INJ_EMIT(tf_inj_char(10, ' '));
                L.i = L.n + 1;
                break;
            case 14:   /* comment */
                L.i = L.n + 1;
                break;
            case 10:
                if (state == TF_INJ_M) {
                    TF_INJ_EMIT(tf_inj_char(10, ' '));
                    state = TF_INJ_S;
                }
                break;
            case 13:
                TF_INJ_EMIT(tf_inj_active(c));
                state = TF_INJ_M;
                break;
            case 1:
                braces++;
                TF_INJ_EMIT(tf_inj_char(1, c));
                state = TF_INJ_M;
                break;
            case 2:
                if (--braces < 0) return TF_INJ_UNBALANCED;
                TF_INJ_EMIT(tf_inj_char(2, c));
                state = TF_INJ_M;
                break;
            default:
                TF_INJ_EMIT(tf_inj_char(cat, c));
                state = TF_INJ_M;
                break;
            }
        }
        bad |= L.bad;
        if (bad) return TF_INJ_NOT_UTF8;
    }
    return braces == 0 ? TF_INJ_OK : TF_INJ_UNBALANCED;
}

#endif /* TF_INJECT_H */
