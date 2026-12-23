# Pictures on beamer slides

A picture in a beamer frame opens as any other: put the cursor in it and choose [[Edit → Edit Picture]]. It is typeset in the frame, with the theme’s fonts and colours, in a `fragile` frame or not.

## Which slide {#tikz-beamer-slide}

beamer typesets a frame once for each of its slides, and a picture with overlays differs from slide to slide. The window opens on **the first slide the picture is on**, and the canvas bar has a slide control for the others:

- **‹ and ›** go to the slide before and the slide after; the list between them, *Slide 1 of 3*, goes to any slide of the frame. While the window is still finding out how many slides the frame has, the list says *Slide 1 of …*.
- **The slide stays chosen** while you edit: each change is typeset on the slide shown. A change that leaves the frame fewer slides than the one shown goes to the last slide.
- The control is there only for a picture in a frame.

![A picture in a beamer frame on slide 2 of 3: the node Learn, from slide 2 on, selected, its Inspector saying On slides 2- and On slide 2; the arrow of slide 3 listed faint, with slide 3 beside it.](tikz-slides)

## Items on other slides {#tikz-beamer-items}

- **An item with its own overlay specification**, such as `\draw<2-> (0,0) -- (1,0);` or `\node<3>`, is not typeset at all on the slides it is not on. On those slides it is listed faint in the structure list, with its slides beside it: *slide 2*, or *slides 2–3, 5*. Selected, it has no handles; go to one of its slides to drag it.
- **Covered items.** `\uncover`, `\visible` and their like typeset their argument on every slide, hidden on some. On a slide where it is hidden, such an item’s outline is drawn faint and dashed, over nothing.
- **`\only`, `\uncover`, `\visible`, `\invisible` and `\onslide`** with an argument, in a picture, are each one shown item, whatever their argument holds.
- When the editor cannot tell an item’s slides, as for a `+` after a command that holds a `\pause`, the list says *slides not told*, with the reason, and the item is not drawn faint.

## On slides {#tikz-beamer-on-slides}

In a frame, the Inspector has a **Slides** section for the selected item. **On slides** is its overlay specification, as beamer reads it, without the angle brackets: `2-` (from slide 2 on), `1,3`, `2-4`. Empty means every slide.

- Type one and the item gets it: `\fill[blue] (0,0) circle (2pt);` with `2-` becomes `\fill<2->[blue] (0,0) circle (2pt);`. Brackets you type are dropped. Emptying the field takes the specification away. Each is one change, which ⌘Z takes back, and Apply puts it in the paper as one Undo.
- Under the field, the item’s place on the slide shown: *On slide 2*, or *Not on slide 1: on slide 2*.
- An item that takes no specification of its own, such as a scope or a `\foreach`, says so instead.
- **New items** are on every slide: they get no specification until you give one.

## Errors on a slide {#tikz-beamer-errors}

beamer reads the body of a frame before it typesets it: in a frame that is not `fragile`, TeX reports every error at the frame’s `\end{frame}` line, and in a `fragile` one at a line of the copy beamer writes of it (the `.vrb` file). TeXforge finds the error’s own line instead.

- **In the paper**, an error in a frame is marked at its line in the editor and listed there in Problems, not at `\end{frame}` or in the `.vrb` file. Its details (**More**) say where TeX put it ([Errors and the log](#the-problems-tab)).
- **In the picture window**, it is marked at its line in the source pane, and the status line gives it as for any picture: *Line 4: Undefined control sequence*.
- **When its place cannot be found.** In the paper, an error that names nothing to look for, such as a missing semicolon, is marked at the frame’s first picture, with a note saying so; one in a frame with no picture keeps TeX’s line, and its note gives the frame’s lines. In the window, such an error is marked at the picture’s first line, and pointing at the mark shows, under TeX’s message, *(beamer reads a frame before typesetting it, and TeX reported the frame’s end, line 14: where in the frame the error is could not be found.)*
- **In the paper, an undefined command used twice** in a frame has both its errors marked at its first use.

## What beamer changes {#tikz-beamer-limits}

- **`\againframe`** typesets a frame again later in the talk; the window shows the frame where it first is.
- **Opening** takes a little longer than for an article when the paper has not been typeset up to the frame yet, since every slide of the frame up to the picture is typeset ([Speed and memory](#tikz-speed)).
