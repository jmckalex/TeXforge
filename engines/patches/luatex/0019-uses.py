"""0019 -- Uses, LuaTeX: which names with given prefixes were made from characters, and when (docs/04 §2.6).

What: as pdfTeX's 0019, a name made from characters is offered to tf_use (engines/src/tf_glue.c)
when the host has set a prefix (tf_uses_block.count); tf_use records tf.clock and the name's
UTF-8 bytes when the name starts with a prefix.  The routes:
  * string_lookup (tex/primitive.c), which every lookup of a name held as a C string goes
    through: \\csname...\\endcsname and \\begincsname...\\endcsname (manufacture_csname in
    expand.c), and Lua's by-name functions: token.create (a string), token.is_defined,
    token.get_macro, token.get_meaning, token.set_macro, token.set_char, token.set_lua,
    token.get_csname_id (lnewtokenlib.c); tex.count["name"], tex.setcount("name", ...) and the
    other register accessors by name, tex.box["name"] and node.direct's box lookup by name,
    tex.set("name", ...), tex.definefont, tex.enableprimitives (ltexlib.c, lnodelib.c),
    font.id (lfontlib.c); the names token.set_macro finds in a body it scans with a catcode
    table, and str_scan_toks's; also active characters (their hash names start with U+FFFF, so no
    prefix of the host's matches them) and primitive definitions at ini time;
  * \\ifcsname...\\endcsname (test_for_cs, tex/conditional.c), which looks the name up in buffer.
(lua/luatoken.c also has an id_lookup of a token table's `name`, get_cur_cs, but it is inside a
comment: dead code.)
Names that get_next reads from the source, from a \\scantokens or \\scantextokens pseudo-file or
from what tex.print and tex.sprint put in the input, are looked up through id_lookup by get_next
and are not recorded.

Why: as for pdfTeX: the record says which stretches of a run depended on which labels and
citations.  With no prefix set the cost is a load and a branch per lookup.  Recording reads the
name and writes only tf_uses_block and its buffer, so LuaTeX computes the same either way.
"""

insert_after('luatexdir/tex/primitive.c', '#include "ptexlib.h"', '''
#include "tf_luatex.h"   /* TeXforge 0019 */
''')
edit('luatexdir/tex/primitive.c', '''
    pointer p;
    h = compute_hash(s, (unsigned) l, hash_prime);''', '''
    pointer p;
    if (tf_uses_block.count)   /* TeXforge 0019: a name made from characters */
        tf_use((const unsigned char *) s, (int) l);
    h = compute_hash(s, (unsigned) l, hash_prime);''')

insert_after('luatexdir/tex/conditional.c', '#include "ptexlib.h"', '''
#include "tf_luatex.h"   /* TeXforge 0019 */
''')
insert_before('luatexdir/tex/conditional.c', '''if (m > first) {
        /*tex |no_new_control_sequence| is |true| */
        cur_cs = id_lookup(first, m - first);''', '''if (tf_uses_block.count)   /* TeXforge 0019: \\ifcsname made a name */
        tf_use(buffer + first, m - first);
    ''')
