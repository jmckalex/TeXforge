#!/usr/bin/env python3
"""The simplified drawing for 16 and 32 px, from the master's geometry. Usage: make-small.py icon.svg icon-small.svg"""
import json, os, re, sys
here = os.path.dirname(os.path.abspath(__file__))
sig = json.load(open(here + '/sigma.json'))['lmroman10-bold.otf']; x0, y0, x1, y1 = sig['bounds']
S_H = 0.80 * 824; k = S_H / (y1 - y0); S_W = (x1 - x0) * k
t = f'translate({512 - S_W / 2 - x0 * k:.2f} {512 + S_H / 2 + y0 * k:.2f}) scale({k:.5f} {-k:.5f})'
front = re.search(r'<clipPath id="frontclip"><path d="([^"]+)"', open(sys.argv[1]).read()).group(1)
horn = 'M166 458 C238 418 336 392 426 388 L404 422 L404 476 C326 478 236 472 166 458Z'
open(sys.argv[2], 'w').write(f'''<?xml version="1.0" encoding="UTF-8"?>
<!--
  TeXforge application icon, simplified for 16 and 32 px (see icon.svg for the master): the same
  anvil as a flat shape and the same capital Sigma over it, drawn heavier and opaque, with no
  starburst, shading or shadows, which only muddy a 16 px image. Same 1024 x 1024 grid as the
  master, so both line up in the .icns.
-->
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <rect x="100" y="100" width="824" height="824" rx="185" ry="185" fill="#f8eedb"/>
  <rect x="112" y="112" width="800" height="800" rx="174" ry="174" fill="none" stroke="#2c2418" stroke-opacity="0.3" stroke-width="24"/>
  <!-- the anvil, flat -->
  <g transform="translate(0 -46)" fill="#3a4048" stroke="#3a4048" stroke-width="14" stroke-linejoin="round">
    <path d="{horn}"/>
    <path d="{front}"/>
    <path d="M428 408 L826 408 L848 374 L450 374Z"/>
  </g>
  <!-- the Sigma, heavier -->
  <path d="{sig['d']}" transform="{t}" fill="#d9660f" stroke="#d9660f" stroke-width="{22 / k:.1f}" stroke-linejoin="round"/>
</svg>
''')
