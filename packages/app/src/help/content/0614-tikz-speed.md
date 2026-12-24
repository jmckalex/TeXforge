# Speed and memory

A picture window typesets the paper up to the picture, then the picture, every time you change it. It is fast because it starts where the paper’s own typesetting already is.

## Opening {#tikz-speed-opening}

- **From the paper’s own state.** TeXforge keeps checkpoints of the paper as it typesets it: TeX’s whole state at points through the document. A picture window starts from the paper’s last checkpoint before the picture, so it typesets only the lines from there. With the cursor in the picture, the paper has usually just taken one a line or two before it.
- **How long.** Measured on an Apple M4 Max, from Edit Picture to the picture on the canvas: about 40 to 60 ms with pdfLaTeX, 70 to 90 ms with LuaLaTeX, 95 to 125 ms with XeLaTeX, and around 65 ms for a picture in a beamer frame. A picture far into a long paper, with no checkpoint near it, takes a little more, about a tenth of a second.
- **Starting from the beginning.** When the paper is still typesetting, the window waits for it up to 300 ms; when the paper is not at rest by then, or has no checkpoint before the picture that the window can use, the window typesets the paper from its start instead: about a quarter to half a second, more for a long paper. The status line says *Starting: the paper is typeset up to the picture…* meanwhile.

## While you work {#tikz-speed-editing}

- **A change** (a drag, a field, a key in the source pane) is typeset from a checkpoint the window keeps just before the picture: about 25 to 55 ms for a picture of a few dozen items. A pgfplots axis takes about a quarter of a second; a hundred nodes of mathematics some hundreds of milliseconds.
- **Dragging feels immediate** whatever TeX takes, since the handle and the outline are drawn at once and TeX’s drawing follows. While TeX works, only the newest position is typeset; the ones in between are skipped.
- **A new library** the picture needs, and the paper does not load yet, makes the window typeset the paper once from its start, with the library loaded; later changes go on from the window’s own checkpoints ([Libraries and the preamble](#tikz-libraries)).
- **A change in the main window** before the picture is typeset again in the window too, from its own checkpoints.

## Memory {#tikz-speed-memory}

Each picture window has a TeX session of its own, which ends when the window closes and gives back its memory:

| Engine | About, for each window |
| --- | --- |
| pdfLaTeX | 200 MB |
| LuaLaTeX | 300 MB |
| XeLaTeX | 550 MB |

A paper typeset with XeLaTeX says so in its window when it opens. Close picture windows you are not using; several can be open at once, but each holds its session.
