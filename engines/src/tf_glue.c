/* tf_glue.c -- the control block and the JavaScript imports of the TeXforge
 * engine interface (docs/04-engine-abi.md).
 *
 * Kept apart from the engine sources: <emscripten.h> cannot be included where
 * pdfTeX's variable `bool` is declared.  Each import forwards to the object
 * the host installs as Module.tfHost (packages/engine-wasm/src/engine.ts).
 */
#include <emscripten.h>
#include <emscripten/heap.h>
#include <stdint.h>
#include <string.h>
#include "tf_abi.h"

tf_ctl_t tf_ctl_block = {
    .abi = TF_ABI,
    .mode = 0,
    .countdown = 0x7fffffff,
    .poll = 0x7fffffff,
    .line_fd = -1,
};

EMSCRIPTEN_KEEPALIVE tf_ctl_t *tf_ctl(void) { return &tf_ctl_block; }

/* 0019: the record of names made from characters (docs/04 §2.6). */
static unsigned char tf_uses_buf[TF_USES_BYTES] __attribute__((aligned(8)));

tf_uses_t tf_uses_block = {
    .cap = TF_USES_BYTES,
    .buf = 0,   /* set by tf_uses(): a static initializer cannot hold a wasm address as int32 */
};

EMSCRIPTEN_KEEPALIVE tf_uses_t *tf_uses(void)
{
    tf_uses_block.buf = (int32_t) (intptr_t) tf_uses_buf;
    return &tf_uses_block;
}

void tf_use(const unsigned char *s, int len)
{
    int k, need, at, n = tf_uses_block.count;
    if (n > TF_USES_PREFIXES) n = TF_USES_PREFIXES;
    for (k = 0; k < n; k++) {
        int l = tf_uses_block.len[k];
        if (l > 0 && l <= TF_USES_PREFIX_MAX && l <= len) {
            int i = 0;
            while (i < l && s[i] == tf_uses_block.prefix[k][i]) i++;
            if (i == l) break;
        }
    }
    if (k == n) return;
    need = 12 + ((len + 3) & ~3);
    at = tf_uses_block.fill;
    if (tf_uses_block.overflow || at < 0 || need > tf_uses_block.cap - at
        || tf_uses_block.cap > TF_USES_BYTES) {
        tf_uses_block.overflow++;
        return;
    }
    {
        unsigned char *r = tf_uses_buf + at;
        uint64_t clock = (uint64_t) tf_ctl_block.clock;
        uint32_t w[3];
        w[0] = (uint32_t) clock;
        w[1] = (uint32_t) (clock >> 32);
        w[2] = (uint32_t) len;
        memcpy(r, w, 12);
        memcpy(r + 12, s, (size_t) len);
        for (k = 12 + len; k < need; k++) r[k] = 0;
    }
    tf_uses_block.fill = at + need;
}

/* Make linear memory at least `bytes` long, through Emscripten so that its
 * views of the memory are renewed.  Returns 1 on success. */
EMSCRIPTEN_KEEPALIVE int tf_ensure_memory(double bytes)
{
    size_t have = __builtin_wasm_memory_size(0) * (size_t) 65536;
    if (bytes <= (double) have) return 1;
    return emscripten_resize_heap((size_t) bytes);
}

EM_JS(int, tf_read_line, (int fd, unsigned char *buf, int cap), {
    return Module['tfHost'].readLine(fd, buf, cap);
});

EM_JS(void, tf_open_hint, (int texinput), {
    Module['tfHost'].openHint(texinput);
});

EM_JS(void, tf_stat_hint, (int full), {
    Module['tfHost'].statHint(full);
});

EM_JS(int, tf_size_asker, (const char *desc, int len), {
    var h = Module['tfHost'];
    return h.sizeAsker ? h.sizeAsker(desc, len) : 0;
});

EM_JS(int, tf_poll, (void), {
    return Module['tfHost'].poll();
});

EM_JS(void, tf_clock_read, (void), {
    Module['tfHost'].clockRead();
});

EM_JS(void, tf_diag, (int kind, const char *msg, int len, int fd, int line, int line_to,
                      const char *help, int hlen), {
    Module['tfHost'].diag(kind, msg, len, fd, line, line_to, help, hlen);
});

/* The preview back end (M5, patches 0008, 0009, 0011). */

EM_JS(void, tf_pdf_object, (int num, int kind, double offset), {
    Module['tfHost'].pdfObject(num, kind, offset);
});

EM_JS(void, tf_page, (int index, int page_obj, int parent_obj, const tf_page_info *info), {
    Module['tfHost'].page(index, page_obj, parent_obj, info);
});

EM_JS(void, tf_dest, (const char *name, int len, int page_index, int x, int y), {
    Module['tfHost'].dest(name, len, page_index, x, y);
});

/* 0020: a page shipped as DVI in preview mode (pdfTeX only; the other engines never call it,
 * so their modules do not import it). */
EM_JS(void, tf_dvi_page, (int index, const unsigned char *pre, int pre_len,
                          const unsigned char *page, int page_len), {
    Module['tfHost'].dviPage(index, pre, pre_len, page, page_len);
});
