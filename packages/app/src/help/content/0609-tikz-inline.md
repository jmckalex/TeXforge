# Inline pictures

An inline picture is a `\tikz` command in a line of text: `A marker \tikz \fill[red] (0,0) circle (2pt); in a line.`, or with braces, `\tikz[baseline]{\draw (0,0) -- (1,0);}`. It opens in a picture window as an environment does.

- **Open it** with the cursor anywhere in it, from `\tikz` to its `;` or its closing brace, and [[Edit → Edit Picture]].
- **It is typeset in its line**, with the paragraph’s font and the picture’s own options, such as `baseline`. The canvas shows the picture.
- **Everything works on it** as on any picture: handles, the tools, the Inspector, Arrange.
- **New items go inside it, on its line**, so that the paragraph around it is not broken. A picture of one statement, written with `;`, gets braces for the second:

```latex
A dot \tikz \fill (0,0) circle (2pt); in a line.
```

becomes, with a node drawn,

```latex
A dot \tikz{\fill (0,0) circle (2pt); \node[draw] at (1,0) {N};} in a line.
```

- **Apply keeps it inline**, in its line, as one change, which one Undo takes back.
- **Deleting** an item takes it away with the space before it. The only statement of a picture written with `;` cannot be deleted: delete the picture itself in the main window.

## Make Display Picture {#tikz-make-display}

**Make Display Picture**, in the Arrange tab, turns an inline picture into a `tikzpicture` environment, in place: `\tikz[o]{…}` becomes `\begin{tikzpicture}[o]…\end{tikzpicture}`, with its options and statements as they were. Its text stays where it was, in the paragraph if it was in one: move it onto lines of its own, or into a figure, in the source pane or in the main window.

## Not opened {#tikz-inline-not-opened}

- A `\tikz` whose braces do not close, or with no `;`: *This \tikz picture is not closed: its braces or its “;” are missing.*
- A `\tikz` inside a macro’s definition, which is typeset where the macro is used.
- A `\tikz` inside another picture’s node belongs to that picture: open the outer one.
