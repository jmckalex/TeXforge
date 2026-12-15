#!/usr/bin/env python3
"""Make the package archives the installer tests serve from a local fixture server.

Laid out as TeX Live's archive/<pkg>.tar.xz are: texmf-dist/... and tlpkg/tlpobj/<pkg>.tlpobj,
ustar, xz with CRC64. Deterministic (fixed mtimes, owners). Run: python3 make-fixtures.py
"""
import io, lzma, os, tarfile

HERE = os.path.dirname(os.path.abspath(__file__))

def archive(name, files, extra=None):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w', format=tarfile.USTAR_FORMAT) as t:
        for path, data in files:
            info = tarfile.TarInfo(path)
            info.size = len(data); info.mtime = 1700000000; info.mode = 0o644
            info.uid = info.gid = 0; info.uname = info.gname = 'root'
            t.addfile(info, io.BytesIO(data))
        if extra: extra(t)
    data = lzma.compress(buf.getvalue(), format=lzma.FORMAT_XZ, check=lzma.CHECK_CRC64, preset=6)
    with open(os.path.join(HERE, name + '.tar.xz'), 'wb') as f:
        f.write(data)

archive('tfdemo', [
    ('texmf-dist/tex/latex/tfdemo/tfdemo.sty', b'\\ProvidesPackage{tfdemo}[2025/01/01 v1.0 TeXforge test package]\n\\RequirePackage{tfdemobase}\n\\newcommand\\tfdemo{TeXforge demo}\n'),
    ('texmf-dist/fonts/map/dvips/tfdemo/tfdemo.map', b'tfdemor TfDemo-Regular <tfdemo-regular.pfb\n'),
    ('texmf-dist/fonts/tfm/public/tfdemo/tfdemor.tfm', bytes(range(64))),
    ('texmf-dist/fonts/type1/public/tfdemo/tfdemo-regular.pfb', b'\x80\x01fake type1\n'),
    ('texmf-dist/doc/latex/tfdemo/README.md', b'Test package.\n'),
    ('tlpkg/tlpobj/tfdemo.tlpobj', b'name tfdemo\ncategory Package\nrevision 101\n'),
])
archive('tfdemobase', [
    ('texmf-dist/tex/latex/tfdemobase/tfdemobase.sty', b'\\ProvidesPackage{tfdemobase}[2025/01/01 v1.0]\n'),
    ('tlpkg/tlpobj/tfdemobase.tlpobj', b'name tfdemobase\ncategory Package\nrevision 7\n'),
])
# Unsafe: an entry that climbs out of the tree.
archive('tfevil', [
    ('texmf-dist/tex/latex/tfevil/tfevil.sty', b'\\ProvidesPackage{tfevil}\n'),
    ('texmf-dist/../../escaped.txt', b'should never be written\n'),
])
# A symbolic link pointing out of the tree: skipped, never followed.
def link(t):
    info = tarfile.TarInfo('texmf-dist/tex/latex/tflink/passwd'); info.type = tarfile.SYMTYPE
    info.linkname = '/etc/passwd'; info.mtime = 1700000000
    t.addfile(info)
archive('tflink', [('texmf-dist/tex/latex/tflink/tflink.sty', b'\\ProvidesPackage{tflink}\n')], link)

# The repository's package database for the two well-formed packages, as tlnet has it:
# tlpkg/texlive.tlpdb.xz and tlpkg/texlive.tlpdb.sha512 (of the uncompressed file).
import hashlib
def rec(name, revision, body, runfiles):
    data = open(os.path.join(HERE, name + '.tar.xz'), 'rb').read()
    lines = ['name ' + name, 'category Package', 'revision %d' % revision] + body + [
        'containersize %d' % len(data), 'containerchecksum ' + hashlib.sha512(data).hexdigest(),
        'runfiles size=%d' % len(runfiles)] + [' texmf-dist/' + f for f in runfiles]
    return '\n'.join(lines) + '\n'
db = '\n'.join([
    rec('tfdemo', 101, ['depend tfdemobase', 'execute addMap tfdemo.map'], ['tex/latex/tfdemo/tfdemo.sty', 'fonts/map/dvips/tfdemo/tfdemo.map', 'fonts/tfm/public/tfdemo/tfdemor.tfm', 'fonts/type1/public/tfdemo/tfdemo-regular.pfb']),
    rec('tfdemobase', 7, [], ['tex/latex/tfdemobase/tfdemobase.sty']),
]).encode()
open(os.path.join(HERE, 'texlive.tlpdb.xz'), 'wb').write(lzma.compress(db, format=lzma.FORMAT_XZ, check=lzma.CHECK_CRC64))
open(os.path.join(HERE, 'texlive.tlpdb.sha512'), 'w').write(hashlib.sha512(db).hexdigest() + '  texlive.tlpdb\n')
print('ok')
