# About TeXforge

You are running TeXforge {{version}}. [[TeXforge → About TeXforge]] shows the version too, and [[TeXforge → Check for Updates…]] asks GitHub whether a newer one is out; on a Mac, **Download and Open** then saves its disk image in your Downloads folder, checks it and opens it, for you to drag to Applications ([Download and Open](#download-and-open)).

## Licence {#licence}

TeXforge is free software, under the GNU Affero General Public License, version 3 or later (AGPL-3.0-or-later). Its source is public: TeXforge’s own code, and the numbered patches and build scripts from which its engines are made. The application carries the full licence texts and notices of everything it includes, in the files `LICENSE`, `NOTICES` and `LICENSES.chromium.html` in its resources.

## What it is made of {#components}

| Component | Used for | Licence |
| --- | --- | --- |
| pdfTeX, LuaTeX and the web2c library, from TeX Live | The engines, with TeXforge’s patches | GPL-2.0-or-later |
| xpdf, as in TeX Live | Reading PDF figures, inside pdfTeX | GPL-2.0-only or GPL-3.0-only |
| kpathsea | Finding TeX’s files | LGPL-2.1-or-later |
| Lua | Inside LuaTeX | MIT |
| makeindex, and TeX Live’s BibTeX | Indexes; BibTeX kept beside biblify for this release | Their own permissive terms, as in TeX Live |
| biblify | Bibliographies: BibTeX’s, biber’s and CSL’s jobs | GPL-3.0-or-later; the material it contains, its own terms (NOTICES) |
| Metafont and GFtoPK, from TeX Live, with plain Metafont and `modes.mf` | Making the bitmaps and metrics of fonts that exist only as Metafont source | Knuth’s terms (copying and redistribution unlimited, the files unchanged); GFtoPK and `modes.mf` free to use, as in TeX Live |
| MuPDF | Drawing the preview’s pages | AGPL-3.0-or-later |
| CodeMirror, with its Emacs and Vim bindings | The editor | MIT |
| Electron, with Chromium, V8 and Node.js | The application | MIT, and its components’ own licences |
| Material Icon Theme | The file explorer’s icons | MIT |
| TeXcount’s counting rules | The word count, in TeXforge’s own version | TeXcount is under the LaTeX Project Public Licence |
| The TeX tree | LaTeX’s packages and fonts, read from your TeX Live | Each package its own |

## Thanks {#thanks}

TeXforge would be impossible without Donald Knuth’s TeX; the pdfTeX and LuaTeX teams; the TeX Live project, whose sources and distribution everything here is built from; BibTeX, makeindex, biber and citeproc-lua; xpdf; TeXcount; MuPDF; CodeMirror; and the Material Icon Theme.
