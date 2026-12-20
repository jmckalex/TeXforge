/* tf_xdv_stub.c -- stands in for xdvipdfmx in a tfxetex.wasm built for tests
 * (engines/src/tf_xdv.h; engines/scripts/build-xetex.sh, TF_XDV_LIB).  The
 * preview calls do nothing and return 0; tf_xdv_convert writes nothing and
 * returns 1.
 */
#include "tf_xdv.h"

int tf_xdv_prepare(void) { return 0; }
int tf_xdv_open(const char *pdf_name) { (void) pdf_name; return 0; }
int tf_xdv_pre(const unsigned char *pre, int len) { (void) pre; (void) len; return 0; }
int tf_xdv_page(const unsigned char *page, int len) { (void) page; (void) len; return 0; }
int tf_xdv_close(void) { return 0; }
int tf_xdv_convert(const char *xdv, const char *pdf) { (void) xdv; (void) pdf; return 1; }
