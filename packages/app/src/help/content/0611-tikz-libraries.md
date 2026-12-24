# Libraries and the preamble

Some of what the window writes needs a TikZ library, or a line in the preamble, that the paper may not have yet. The window takes care of both: the canvas shows the result at once, and Apply adds what is missing to the paper.

## Libraries {#tikz-libraries-list}

| What the picture has | Library |
| --- | --- |
| A tip from arrows.meta, such as `-Stealth`, `-Latex`, `-To` | `arrows.meta` |
| A node placed with `right=of a`, `above=5mm of b` and the like | `positioning` |
| A node shaped as an ellipse, diamond, regular polygon, star, trapezium or isosceles triangle | `shapes.geometric` |
| A rounded rectangle | `shapes.misc` |
| A pattern: `pattern=dots` | `patterns` |
| A snake, zigzag, coil, random steps or bumps | `decorations.pathmorphing` |
| A brace | `decorations.pathreplacing` |
| A calculated point: `($(a)!0.5!(b)$)` | `calc` |

- **In the window, at once.** As soon as the picture needs a library its paper does not load, the window loads it for itself, so the canvas shows the arrow tip or the pattern while you choose it. The window then typesets the paper once from its start, with the library loaded, which takes a little longer ([Speed and memory](#tikz-speed)).
- **In the paper, on Apply.** Apply adds `\usetikzlibrary{…}` with the libraries the picture needs and the paper does not load. Only those the window’s changes brought are added: a library the picture needed before, and the paper lacks, is not added for you.
- **Where it goes.** After the paper’s last `\usetikzlibrary` line, else after `\usepackage{tikz}`, else after its last `\usepackage`, on a line of its own. A main window notice says what was added: *Added \usetikzlibrary{arrows.meta} to main.tex.*
- **One Undo.** When the picture is in the main file, the picture and the libraries are one change, undone together. When it is in another file, such as one the paper reads with `\input`, the libraries are a change of their own in the main file, and are undone there.

## Layers {#tikz-libraries-layers}

**Send to Back** and **Bring to Front** put an item on a layer ([Layers](#tikz-layers)). When the paper does not declare that layer, Apply adds the lines that do, after the paper’s own layer lines, else where libraries go:

```latex
\pgfdeclarelayer{background}
\pgfsetlayers{background,main}
```

A layer the paper declares already is used as it is, in the paper’s order, and so is the background layer of TikZ’s backgrounds library.

## The TikZ package {#tikz-libraries-package}

[[Insert → Figures and Tables → Picture…]] adds `\usepackage{tikz}` to the preamble when the window opens, unless the paper loads TikZ already, or a package that loads it: pgfplots, tikz-cd, circuitikz, forest, tkz-euclide or tikzpeople.

## pgfplots in the preamble {#tikz-pgfplots-preamble}

A picture with a pgfplots axis, such as one made by [[Insert → Figures and Tables → Plot…]], may need lines the paper does not have. The canvas shows it at once all the same, and Apply adds them, after the paper’s last `\usepackage`, in the same change as the picture:

- `\usepackage{pgfplots}` and `\pgfplotsset{compat=1.18}`, when nothing in the paper loads pgfplots. A `compat` the paper sets already is never changed, since another level would change the layout of every axis in the paper.
- `\usepgfplotslibrary{…}` for each library the axes use and the paper does not load: `groupplots` for a `groupplot`, `statistics` for a histogram or a box plot, `fillbetween` for `fill between`, `dateplot` for dates, and `polar`, `ternary` or `smithchart` for those axes.

Insert → Plot… does not add `\usepackage{tikz}` when the window opens: pgfplots loads TikZ itself.

## Your preamble is read {#tikz-libraries-read}

The picture is typeset in the paper, so everything the preamble sets up is there on the canvas: libraries, `\tikzset` styles, colours made with `\definecolor` or `\colorlet`, macros, fonts. Nothing in the preamble is changed, but for the lines above, and only on Apply.
