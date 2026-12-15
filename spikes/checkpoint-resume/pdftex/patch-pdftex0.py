#!/usr/bin/env python3
"""Patch a copy of web2c's generated pdftex0.c for the checkpoint/resume spike.

usage: patch-pdftex0.py <in pdftex0.c> <out pdftex0.c>

Each anchor must match exactly once, or the script stops: the generated C is deterministic for a pinned
TeX Live source, and a silent mismatch would be worse than a failure.

What it adds:
  * a counter and countdown hook at big_switch (label lab60 of maincontrol), the quiescent point;
  * maincontrol split into a wrapper that records the stack pointer and maincontrol_inner;
  * a page hook at the top of ship_out;
  * tf_resume(): re-enter maincontrol_inner without re-inserting \\everyjob, then the tail of mainbody.
"""
import re, sys
src, dst = sys.argv[1], sys.argv[2]
s = open(src).read()

def once(old, new):
    global s
    assert s.count(old) == 1, f"anchor matched {s.count(old)} times:\n{old}"
    s = s.replace(old, new)

# 1. the hook, and an entry that does not repeat \everyjob (eqtb[27165] is every_job_loc in this build)
once("""  if ( eqtb [27165 ].hh .v.RH != -268435455L ) 
  begintokenlist ( eqtb [27165 ].hh .v.RH , 12 ) ;
  lab60: getxtoken () ;""",
"""  if ( ! tf_resuming ) {
  if ( eqtb [27165 ].hh .v.RH != -268435455L ) 
  begintokenlist ( eqtb [27165 ].hh .v.RH , 12 ) ;
  }
  tf_resuming = 0 ;
  lab60: tf_qp_count++ ; if ( --tf_countdown <= 0 ) tf_qp_js () ;
  getxtoken () ;""")
once("void \nmaincontrol ( void ) \n{", "void \nmaincontrol_inner ( void ) \n{")

# 2. a page went out
m = re.search(r"\nzshipout \( halfword p \) \n\{", s); assert m
s = s[:m.end()] + "\n  tf_pages++ ; tf_shipout_js ( tf_pages ) ;" + s[m.end():]

# 3. declarations (emscripten.h stays out of this file: pdfTeX has a variable called `bool`)
inc = '#include "pdftexd.h"'
assert s.count(inc) == 1
s = s.replace(inc, inc + '''
/* ---- TeXforge spike: quiescent-point hook and resume entry (glue in tf_glue.c) ---- */
extern int tf_resuming, tf_countdown, tf_qp_count, tf_pages ;
extern unsigned tf_sp_base ;
extern void tf_qp_js ( void ) ;
extern void tf_shipout_js ( int n ) ;
extern unsigned long emscripten_stack_get_current ( void ) ;
void maincontrol_inner ( void ) ;
''')
s += '''
/* ---- TeXforge spike ---- */
void maincontrol ( void ) { tf_sp_base = (unsigned) emscripten_stack_get_current () ; maincontrol_inner () ; }
__attribute__((used)) void tf_set_countdown ( int n ) { tf_countdown = n ; }
__attribute__((used)) int tf_get_qp ( void ) { return tf_qp_count ; }
__attribute__((used)) unsigned tf_get_sp_base ( void ) { return tf_sp_base ; }
__attribute__((used)) void tf_resume ( void )
{
  tf_resuming = 1 ;
  maincontrol_inner () ;
  finalcleanup () ;
  closefilesandterminate () ;
  fflush ( stdout ) ;
  readyalready = 0 ;
  if ( ( history != 0 ) && ( history != 1 ) ) uexit ( 1 ) ; else uexit ( 0 ) ;
}
'''
open(dst, 'w').write(s)
