/* tf_xdv_test.c -- the driver of tfxdvtest.{mjs,wasm}, libtfxdv.a without
 * XeTeX, for the library's tests (engines/scripts/build-xdvipdfmx.sh).
 *
 * tf_xdv_test_init sets kpathsea up as XeTeX does (program name "xetex",
 * texmf.cnf read, a few search paths computed), so that the library's swap
 * to "dvipdfmx" and back (patch 0001) is exercised as in the XeTeX module.
 */
#include <emscripten.h>
#include <kpathsea/kpathsea.h>
#include "tf_xdv.h"

EMSCRIPTEN_KEEPALIVE int
tf_xdv_test_init (const char *argv0)
{
    char *f;

    kpse_set_program_name(argv0, "xetex");
    f = kpse_find_file("cmr10", kpse_tfm_format, 0);
    if (f)
        free(f);
    f = kpse_find_file("article.cls", kpse_tex_format, 0);
    if (f)
        free(f);
    return 0;
}
