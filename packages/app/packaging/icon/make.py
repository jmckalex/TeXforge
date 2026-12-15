#!/usr/bin/env python3
"""TeXforge icon: a steel anvil, a quiet starburst behind it, and a large capital Sigma (Latin
Modern's, TeX's own) laid over the whole as a separate image. Usage: make.py out.svg [bold|regular] [opacity]"""
import json, math, sys, os
out = sys.argv[1]; weight = sys.argv[2] if len(sys.argv) > 2 else 'bold'; op = float(sys.argv[3]) if len(sys.argv) > 3 else 1.0
sig = json.load(open(os.path.dirname(os.path.abspath(__file__)) + '/sigma.json'))[f'lmroman10-{weight}.otf']
CX, CY = 512, 512
def burst(n, r_long, r_short, half_long, half_short, phase=0.0):
    d = []
    for i in range(2 * n):
        a = phase + i * math.pi / n
        r, h = (r_long, half_long) if i % 2 == 0 else (r_short, half_short)
        x0, y0 = CX + 26 * math.cos(a - h * 9), CY + 26 * math.sin(a - h * 9)
        x1, y1 = CX + 26 * math.cos(a + h * 9), CY + 26 * math.sin(a + h * 9)
        d.append(f'M{x0:.1f} {y0:.1f}L{CX + r * math.cos(a):.1f} {CY + r * math.sin(a):.1f}L{x1:.1f} {y1:.1f}Z')
    return ''.join(d)
rays = burst(10, 600, 430, 0.046, 0.028, phase=math.radians(-9))
DX, DY = 22, -34
def sh(x, y, k=1.0): return f'{x + DX * k:.1f} {y + DY * k:.1f}'
RIGHT = [('M', 716, 464), ('C', 690, 466, 686, 502, 684, 548), ('L', 684, 590), ('C', 688, 644, 742, 672, 786, 692), ('L', 792, 704)]
def seg(parts, k=0.0, first='M'):
    o = []
    for i, p in enumerate(parts):
        o.append((first if i == 0 else p[0]) + ' '.join(f'{p[j] + DX * k:.1f} {p[j + 1] + DY * k:.1f}' for j in range(1, len(p), 2)))
    return ''.join(o)
def rev(parts, k):
    pts = [[(p[j] + DX * k, p[j + 1] + DY * k) for j in range(1, len(p), 2)] for p in parts]
    o = []
    for i in range(len(parts) - 1, 0, -1):
        e = pts[i - 1][-1]
        if parts[i][0] == 'C':
            c1, c2, _ = pts[i]; o.append(f'C{c2[0]:.1f} {c2[1]:.1f} {c1[0]:.1f} {c1[1]:.1f} {e[0]:.1f} {e[1]:.1f}')
        else: o.append(f'L{e[0]:.1f} {e[1]:.1f}')
    return ''.join(o)
front = ('M404 422 L428 422 L428 408 L826 408 L826 464' + seg(RIGHT, first='L') + 'L792 752 L640 752 C618 728 522 728 500 752'
         'L340 752 L340 704 L346 692 C390 672 444 644 448 590 L448 548 C446 510 432 486 404 476Z')
horn = 'M166 458 C238 418 336 392 426 388 L404 422 L404 476 C326 478 236 472 166 458Z'
horn_light = 'M196 449 C262 424 340 408 412 402 L410 414 C338 420 262 434 196 449Z'
face_top = f'M428 408 L826 408 L{sh(826, 408)} L{sh(428, 408)}Z'
step_top = f'M404 422 L428 422 L{sh(428, 422)} L{sh(404, 422)}Z'
heel_end = f'M826 408 L{sh(826, 408)} L{sh(826, 464)} L826 464Z'
foot_end = f'M792 704 L{sh(792, 704)} L{sh(792, 752)} L792 752Z'
side = seg(RIGHT) + f'L{sh(792, 704)}' + rev(RIGHT, 1.0) + 'Z'
ANVIL_DY = -46                      # the anvil sits a little below the tile's centre
# the Sigma: centred on the tile, 80% of the tile's height
x0, y0, x1, y1 = sig['bounds']
S_H = 0.80 * 824; k = S_H / (y1 - y0); S_W = (x1 - x0) * k
sigma_t = f'translate({CX - S_W / 2 - x0 * k:.2f} {CY + S_H / 2 + y0 * k:.2f}) scale({k:.5f} {-k:.5f})'
svg = f'''<?xml version="1.0" encoding="UTF-8"?>
<!--
  TeXforge application icon, master drawing (rendered at 64 px and up; the 16 and 32 px images
  come from icon-small.svg). Drawn for TeXforge; not derived from any other product's artwork.

  A steel anvil with a quiet starburst behind it, and over the whole a capital Sigma, a separate
  image laid on top: centred on the tile and 80% of its height. The Sigma's outline is the glyph
  of Latin Modern Roman 10 {weight.capitalize()} (TeX's own type; GUST Font License).

  Canvas 1024 x 1024 on the macOS icon grid: the tile is 824 x 824 at (100, 100) with a 185 px
  corner radius and a soft shadow below it. Rendered by packaging/make-icon.ts.
-->
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <radialGradient id="paper" gradientUnits="userSpaceOnUse" cx="{CX}" cy="{CY}" r="620">
      <stop offset="0" stop-color="#fffaf0"/><stop offset="0.45" stop-color="#f8eedb"/><stop offset="1" stop-color="#e9d6b4"/>
    </radialGradient>
    <radialGradient id="rayfade" gradientUnits="userSpaceOnUse" cx="{CX}" cy="{CY}" r="560">
      <stop offset="0" stop-color="#d9861f" stop-opacity="0.50"/><stop offset="0.35" stop-color="#d9861f" stop-opacity="0.26"/>
      <stop offset="0.8" stop-color="#c9741a" stop-opacity="0.08"/><stop offset="1" stop-color="#c9741a" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="halo" gradientUnits="userSpaceOnUse" cx="{CX}" cy="{CY}" r="330">
      <stop offset="0" stop-color="#ffd58a" stop-opacity="0.85"/><stop offset="0.5" stop-color="#ffc468" stop-opacity="0.30"/><stop offset="1" stop-color="#ffc468" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="steel" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#808995"/><stop offset="0.16" stop-color="#565e69"/><stop offset="0.55" stop-color="#383d46"/><stop offset="1" stop-color="#1b1e22"/>
    </linearGradient>
    <linearGradient id="horn" gradientUnits="userSpaceOnUse" x1="318" y1="392" x2="306" y2="478">
      <stop offset="0" stop-color="#8d96a1"/><stop offset="0.24" stop-color="#c7ced6"/><stop offset="0.52" stop-color="#6a727d"/><stop offset="1" stop-color="#22262b"/>
    </linearGradient>
    <linearGradient id="steelside" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3a4048"/><stop offset="1" stop-color="#15171b"/></linearGradient>
    <linearGradient id="facetop" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#b9c1cb"/><stop offset="0.35" stop-color="#eef2f6"/><stop offset="0.6" stop-color="#c3cad3"/><stop offset="1" stop-color="#9aa3ae"/>
    </linearGradient>
    <linearGradient id="sheen" gradientUnits="userSpaceOnUse" x1="380" y1="470" x2="560" y2="760">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.20"/><stop offset="0.5" stop-color="#ffffff" stop-opacity="0.05"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="sigma" x1="0" y1="1" x2="0" y2="0">
      <stop offset="0" stop-color="#f6a531"/><stop offset="0.5" stop-color="#e67a17"/><stop offset="1" stop-color="#b8470c"/>
    </linearGradient>
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="125%">
      <feGaussianBlur in="SourceAlpha" stdDeviation="12"/><feOffset dy="12" result="blur"/>
      <feComponentTransfer><feFuncA type="linear" slope="0.30"/></feComponentTransfer>
      <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
    <filter id="lift" x="-15%" y="-15%" width="130%" height="135%">
      <feGaussianBlur in="SourceAlpha" stdDeviation="9"/><feOffset dy="10" result="blur"/>
      <feComponentTransfer><feFuncA type="linear" slope="0.42"/></feComponentTransfer>
      <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
    <filter id="hl" x="-10%" y="-60%" width="120%" height="220%"><feGaussianBlur stdDeviation="2.5"/></filter>
    <filter id="ground" x="-30%" y="-200%" width="160%" height="500%"><feGaussianBlur stdDeviation="14"/></filter>
    <clipPath id="tile"><rect x="100" y="100" width="824" height="824" rx="185" ry="185"/></clipPath>
    <clipPath id="frontclip"><path d="{front}"/></clipPath>
  </defs>

  <!-- the tile -->
  <rect x="100" y="100" width="824" height="824" rx="185" ry="185" fill="url(#paper)" filter="url(#shadow)"/>

  <g clip-path="url(#tile)">
    <!-- the starburst, and a halo where it starts -->
    <path d="{rays}" fill="url(#rayfade)"/>
    <circle cx="{CX}" cy="{CY}" r="330" fill="url(#halo)"/>

    <!-- the anvil -->
    <g transform="translate(0 {ANVIL_DY})">
      <ellipse cx="582" cy="758" rx="270" ry="20" fill="#2a1c08" opacity="0.40" filter="url(#ground)"/>
      <path d="{side}" fill="url(#steelside)"/>
      <path d="{heel_end}" fill="url(#steelside)"/>
      <path d="{foot_end}" fill="url(#steelside)"/>
      <path d="{horn}" fill="url(#horn)"/>
      <path d="{horn_light}" fill="#ffffff" opacity="0.55" filter="url(#hl)"/>
      <path d="{step_top}" fill="#aeb6c0"/>
      <path d="{face_top}" fill="url(#facetop)"/>
      <path d="M{764 + DX * 0.34:.1f} {408 + DY * 0.34:.1f} l22 0 l{DX * 0.34:.1f} {DY * 0.34:.1f} l-22 0Z" fill="#1a1d21"/>
      <ellipse cx="{730 + DX * 0.5:.1f}" cy="{408 + DY * 0.5:.1f}" rx="7" ry="4.2" fill="#1a1d21"/>
      <path d="{front}" fill="url(#steel)"/>
      <g clip-path="url(#frontclip)">
        <path d="M340 752 L340 704 L346 692 C390 672 444 644 448 590 L448 548 C446 510 432 486 404 476 L404 422 L540 422 L600 752Z" fill="url(#sheen)"/>
        <rect x="404" y="408" width="424" height="20" fill="#ffffff" opacity="0.10"/>
        <rect x="404" y="427" width="424" height="2" fill="#0d0f11" opacity="0.45"/>
        <rect x="340" y="704" width="452" height="48" fill="#000000" opacity="0.20"/>
      </g>
      <path d="M428 408 L826 408" stroke="#f4f7fa" stroke-width="3" stroke-opacity="0.9" fill="none"/>
      <path d="M404 422 L428 422" stroke="#e6ebf0" stroke-width="2.5" stroke-opacity="0.8" fill="none"/>
      <path d="M346 692 C390 672 444 644 448 590 L448 548" stroke="#b9c1cb" stroke-width="2" stroke-opacity="0.38" fill="none"/>
      <path d="M340 704 L792 704" stroke="#0d0f11" stroke-width="2" stroke-opacity="0.35" fill="none"/>
    </g>

    <!-- the Sigma, laid over everything -->
    <g opacity="{op}" filter="url(#lift)">
      <path d="{sig['d']}" transform="{sigma_t}" fill="url(#sigma)" stroke="#7a2e06" stroke-width="{5 / k:.1f}" stroke-linejoin="round"/>
    </g>
  </g>
</svg>
'''
open(out, 'w').write(svg); print('wrote', out, weight, op, 'sigma', round(S_W), 'x', round(S_H))
