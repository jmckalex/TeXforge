# A figure as a script makes it: matplotlib's PDF (Type 3 fonts, indirect stream lengths).
# usage: python3 curve.py out.pdf [variant]
import sys
import matplotlib
matplotlib.use('pdf')
import matplotlib.pyplot as plt
import numpy as np
out = sys.argv[1]
variant = int(sys.argv[2]) if len(sys.argv) > 2 else 0
plt.rcParams.update({'font.size': 9, 'svg.hashsalt': 'tf', 'pdf.compression': 6})
x = np.linspace(0, 12, 200)
fig, ax = plt.subplots(figsize=(4.2, 2.4) if variant == 0 else (4.6, 2.2))
ax.plot(x, np.sin(x) * np.exp(-x / (8 if variant == 0 else 5)), label='damped')
ax.plot(x, 0.5 * np.cos(1.5 * x), '--', label='forcing')
ax.set_xlabel('time (h)')
ax.set_ylabel('height (m)')
ax.legend(loc='upper right', frameon=False)
fig.tight_layout()
fig.savefig(out, metadata={'CreationDate': None, 'Producer': None, 'Creator': None})
