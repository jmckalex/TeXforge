/* TeXforge spike glue: state and the two host calls. Kept out of pdftex0.c, where `bool` is a variable. */
#include <emscripten.h>
int tf_resuming = 0 ;
int tf_countdown = 0x7fffffff ;
int tf_qp_count = 0 ;
int tf_pages = 0 ;
unsigned tf_sp_base = 0 ;
EM_JS(void, tf_qp_js, (void), { Module['tfQP'](); });
EM_JS(void, tf_shipout_js, (int n), { if (Module['tfShipout']) Module['tfShipout'](n); });
