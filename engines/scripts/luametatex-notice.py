"""luametatex-notice.py SRC CMAKE OUT -- the notice of a tfluametatex build (build-luametatex.sh).

SRC is the unpacked LuaMetaTeX source, CMAKE its CMake build directory, OUT the notice to write:
LuaMetaTeX's licence, then each library the build linked (a source directory of an object file of
the program or of a static library its link names), with its licence as the source carries it (its
licence file, else the comment at the head of the file that states it). Packaging copies it into NOTICES (packages/app/packaging/notices.ts).
Run with python3 -I.
"""
import os, re, sys

src, cmake, out = sys.argv[1:4]
links = open(os.path.join(cmake, 'CMakeFiles', 'luametatex.dir', 'linkLibs.rsp'), encoding='utf-8').read()
targets = ['luametatex'] + re.findall(r'\blib([A-Za-z0-9_]+)\.a\b', links)
found = []
for t in targets:
    top = os.path.join(cmake, 'CMakeFiles', t + '.dir')
    for root, _, files in os.walk(top):
        for f in files:
            if f.endswith('.o'):
                found.append(os.path.relpath(os.path.join(root, f), top))
objs = '\n'.join(found)

def read(rel):
    with open(os.path.join(src, rel), encoding='utf-8', errors='replace') as f:
        return f.read()

def head_comment(rel):
    """The first /* ... */ comment of a C file that states a licence, or the first one."""
    text = read(rel)
    blocks = re.findall(r'/\*.*?\*/', text[:20000], re.S)
    for b in blocks:
        if re.search(r'licen[cs]e|copyright|public domain|permission', b, re.I):
            return b
    return blocks[0] if blocks else ''

def lua_notice(rel):
    """Lua's notice: the copyright block at the end of lua.h."""
    text = read(rel)
    m = re.search(r'/\*{10,}.*?Copyright \(C\).*?\*{10,}/', text, re.S)
    return m.group(0) if m else head_comment(rel)

# name, directory among the objects, terms in short, where the licence is, how to read it
LIBS = [
    ('Lua 5.5', 'source/luacore/lua55/', 'MIT (Lua.org, PUC-Rio)', 'source/luacore/lua55/src/lua.h', lua_notice),
    ('LPeg', 'source/luacore/luapeg/', 'MIT (Lua.org, PUC-Rio; the licence of lpeg.html, as Lua\'s below)', 'source/luacore/luapeg/lptypes.h', head_comment),
    ('LuaSocket', 'source/luacore/luasocket/', 'MIT (Diego Nehab)', 'source/luacore/luasocket/LICENSE', read),
    ('the MetaPost library', 'source/mp/', 'LuaMetaTeX\'s licence (GPL-2.0-or-later, above), derived from MetaPost', None, None),
    ('decNumber', 'source/libraries/decnumber/', 'the ICU License (IBM)', 'source/libraries/decnumber/decNumber.c', head_comment),
    ('avl', 'source/libraries/avl/', 'public domain (pyavl, Richard McGraw)', 'source/libraries/avl/readme.txt', read),
    ('hnjhyphen', 'source/libraries/hnj/', 'LGPL-2.0-or-later or MPL-1.1 (libhnj)', 'source/libraries/hnj/hnjhyphen.c', head_comment),
    ('libcerf', 'source/libraries/libcerf/', 'MIT (MIT; Forschungszentrum Jülich)', 'source/libraries/libcerf/LICENSE', read),
    ('mimalloc', 'source/libraries/mimalloc/', 'MIT (Microsoft)', 'source/libraries/mimalloc/LICENSE', read),
    ('miniz', 'source/libraries/miniz/', 'MIT (Rich Geldreich; RAD Game Tools and Valve Software)', 'source/libraries/miniz/LICENSE', read),
    ('pplib', 'source/libraries/pplib/', 'Pawel Jackowski\'s, as distributed with LuaTeX and LuaMetaTeX', 'source/libraries/pplib/readme.txt', read),
    ('potrace', 'source/libraries/potrace/', 'GPL-2.0-or-later (Peter Selinger)', 'source/libraries/potrace/AUTHORS', read),
    ('QR Code generator', 'source/libraries/qrcodegen/', 'MIT (Project Nayuki)', 'source/libraries/qrcodegen/qrcodegen.c', head_comment),
    ('SoftPosit', 'source/libraries/softposit/', 'BSD-3-Clause (A*STAR; S. H. Leong)', 'source/libraries/softposit/LICENSE', read),
    ('triangles', 'source/libraries/triangles/', 'MIT (Tomas Akenine-Moller)', 'source/libraries/triangles/triangles.c', head_comment),
]

parts = []
parts.append('LuaMetaTeX, as tfluametatex links it\n' + '=' * 36 + '\n')
parts.append(read('source/license.txt').strip() + '\n')
linked = [l for l in LIBS if l[1] in objs]
parts.append('\nThe libraries linked into it, each under its own terms:\n')
for name, _, terms, _, _ in linked:
    parts.append(f'  {name:22} {terms}\n')
for name, _, terms, rel, how in linked:
    if rel is None:
        continue
    parts.append(f'\n{name}\n' + '-' * len(name) + f'\n(from {rel})\n\n' + how(rel).strip() + '\n')
with open(out, 'w', encoding='utf-8') as f:
    f.write(''.join(parts))
