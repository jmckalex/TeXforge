# Regenerate src/width-table.ts:  python3 packages/wrap/bin/gen-width-table.py > packages/wrap/src/width-table.ts
import unicodedata, sys
def ranges(pred):
    out=[]; start=None
    for cp in range(0x110000):
        ok = pred(cp)
        if ok and start is None: start=cp
        if not ok and start is not None: out.append((start,cp-1)); start=None
    if start is not None: out.append((start,0x10FFFF))
    return out
def wide(cp):
    if 0xD800 <= cp <= 0xDFFF: return False
    return unicodedata.east_asian_width(chr(cp)) in ('W','F')
def zero(cp):
    if 0xD800 <= cp <= 0xDFFF: return False
    c = chr(cp)
    cat = unicodedata.category(c)
    if cat in ('Mn','Me'): return True
    if cp in (0x200B,0x200C,0x200D,0x2060,0xFEFF): return True
    if 0x1160 <= cp <= 0x11FF: return True  # Hangul medial vowels and final consonants
    return False
def fmt(name, rs):
    flat=[]
    for a,b in rs: flat += [a,b]
    lines=[]; cur=''
    for i,v in enumerate(flat):
        s='0x%X,' % v
        if len(cur)+len(s) > 76: lines.append(cur); cur=''
        cur += s
    lines.append(cur)
    return 'export const %s: readonly number[] = [\n%s\n];\n' % (name, '\n'.join('  '+l for l in lines))
w=ranges(wide); z=ranges(zero)
print('// Generated from the Unicode Character Database %s (Python unicodedata) by' % unicodedata.unidata_version)
print('// packages/wrap/bin/gen-width-table.py. Pairs of inclusive [first, last] code points.')
print('// WIDE: East_Asian_Width W or F (two cells). ZERO: categories Mn and Me, zero-width')
print('// spaces and joiners, Hangul medial vowels and final consonants (no cells).')
print()
print(fmt('WIDE', w))
print(fmt('ZERO', z))
sys.stderr.write('wide %d zero %d\n' % (len(w), len(z)))
