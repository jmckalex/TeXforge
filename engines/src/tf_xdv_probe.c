/* tf_xdv_probe.c -- a back end of engines/src/tf_xdv.h for tests: every call is handed, with a
 * copy of its bytes, to globalThis.tfXdvProbe(what, bytes) if the host has set it:
 * what 0 open (the PDF's name, UTF-8), 1 pre, 2 page, 3 close (no bytes).  tf_xdv_convert
 * writes nothing and returns 1.
 *
 *   TF_OUT=<dir> TF_XDV_LIB=engines/src/tf_xdv_probe.c bash engines/scripts/build-xetex.sh
 *
 * builds a tfxetex with it (packages/engine-wasm/test/xetex-preview.test.ts looks for one in
 * engines/build/xdv-probe).
 */
#include <string.h>
#include <emscripten.h>
#include "tf_xdv.h"

EM_JS(void, tf_xdv_probe_call, (int what, const unsigned char *p, int len), {
  var f = globalThis.tfXdvProbe;
  if (f) f(what, HEAPU8.slice(p, p + len));
});

int tf_xdv_prepare(void) { return 0; }   /* not handed over: nothing for the host to see */
int tf_xdv_open(const char *pdf_name) { tf_xdv_probe_call(0, (const unsigned char *) pdf_name, (int) strlen(pdf_name)); return 0; }
int tf_xdv_pre(const unsigned char *pre, int len) { tf_xdv_probe_call(1, pre, len); return 0; }
int tf_xdv_page(const unsigned char *page, int len) { tf_xdv_probe_call(2, page, len); return 0; }
int tf_xdv_close(void) { tf_xdv_probe_call(3, (const unsigned char *) "", 0); return 0; }
int tf_xdv_convert(const char *xdv, const char *pdf) { (void) xdv; (void) pdf; return 1; }
