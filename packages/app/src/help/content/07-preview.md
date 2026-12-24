# The preview

The preview shows the pages TeX made. This section says how to read it, how to move around it, and how to go between a page and its source.

## What the pages show {#what-the-pages-show}

Every page in the preview is a page TeX made: for the text as it stands or, for a moment after an edit, for the text as it was. When you type, the engine goes back to just before the change and runs forward. Until it reaches a page again, that page’s image is from before the change. It is not wrong, only not yet confirmed, and for most edits it is exactly the page that will be confirmed a moment later, so TeXforge keeps showing it rather than leave the preview blank, and replaces it when the engine sends the page again. The status bar says *Up to date* when every page is current and the cross-references have settled.

- **Provisional pages.** Some pages refer to things written only at the end of the document: pgf and TikZ, for one, write their transparency and pattern resources at `\end{document}`. Such a page is drawn as well as it can be until then, and sent again, complete, when the resources arrive.
- **A failed run.** When a run stops on an error, the first page it could not replace keeps its last image and gets a red badge; hold the pointer over the badge to read TeX’s message.
- **A steady picture.** A page’s new image replaces the old one only when it is completely drawn, so the preview never flashes white or shows half a page. When pages above the one you are reading grow or shrink, the preview keeps the line you were reading where it was.

## Before the first page {#before-the-first-page}

While the preview has no page to show yet, as when a project opens or another document is shown for the first time, it says what TeXforge is doing, under a turning circle: *Starting the typesetter*, *Preparing LaTeX for its first use*, *Preparing LuaLaTeX’s fonts for their first use*, *Making the font bbm10 with Metafont*, *Running BibTeX*, *Making TikZ figures*, *Typesetting*. The words are the status bar’s. A step that happens only once, such as preparing LaTeX the first time, says so and about how long it takes, and after five seconds the seconds are counted. TeXforge takes those steps by itself, in the background, soon after it first starts (LaTeX first, then LuaLaTeX and its fonts, XeLaTeX’s fonts and DVI output, each when your Mac is not busy), so a document seldom has to wait for them; one that does waits only for what it needs, and other windows go on typesetting. The words go as the first page is drawn. A quick start shows none of this, and a document opened again usually comes back live at once, from its [saved typesetting](#saved-typesetting); when it must be typeset from the beginning, the preview shows the pages of its last session meanwhile ([The last session’s pages](#last-session-pages)).

![The preview while LaTeX is prepared for its first use: what is happening, how long it takes, and the seconds so far.](preview-progress)

- **The run stops before its first page.** The preview says why, with the first error and where it is, and offers **Show Problems** and **Show Log** ([Errors and the log](#problems)). Fix the text and the page comes.
- **No pages.** A document that makes no page says *No pages of output*. A project with no document to typeset says *No document to typeset* ([The main file](#the-main-file)).
- **The engine’s process stops.** The preview says it is being started again. Your text is safe.
- **Reduce Motion** (System Settings → Accessibility → Display) shows three still dots in place of the circle. VoiceOver reads the words as they change, but not the seconds.

## References as you type {#references-as-you-type}

LaTeX learns what a reference says from the `.aux` file, so on the command line a new reference shows `??` until the next run. TeXforge runs that next pass for you, in the background. For the page you are editing it does better: a reference to a label you have just written, or a citation of an entry not cited before (with BibTeX), comes right on that page within a fraction of a second, and the rest of the document follows a little later. Some changes wait for the ordinary passes, such as removing a label or a citation, and citations with biblatex and biber ([Bibliographies and indexes](#bibliographies)).

## Page to source, and back {#page-to-source}

- **From a page to the source:** ⌘-click anywhere on a page, and the editor opens the file, in a tab of its own if need be, at the line that made what you clicked. Edits made since the page was typeset are taken into account.
- **From words on a page to the same words in the source:** hold ⌘, press on the page and drag over the words ([below](#drag-to-select)).
<!-- tikz-editor -->
- **A picture’s window:** right-click a TikZ picture on a page and choose **Edit Picture** to open it in its window ([Opening and closing](#tikz-opening)).
<!-- /tikz-editor -->
- **From a link to its target’s source:** ⌘-click a link inside the document, such as a cross-reference or an entry of the table of contents, and the editor goes to the source of what it points to.
- **From the source to the page:** [[Typeset → Show Cursor in Preview]] scrolls the preview to the cursor’s place and marks it briefly. With [[Typeset → Follow Cursor]] on (or **Follow** on the preview’s toolbar), the preview does this by itself as you type and as the cursor moves, so the page you are changing stays in view.

These use SyncTeX, which the engine writes as TeXforge typesets. It knows the source’s line, not the place in the line: a source line that runs across a page break, as a paragraph typed on one long line may, is shown on the first of its pages. Hard wrap avoids this.

### Selecting by dragging on the page {#drag-to-select}

Hold ⌘ and drag over words on a page. They are highlighted as you go, and when you let go of the button the editor has the same words selected, in the file that holds them (opened if need be), with the keyboard. The cursor is at the end where you let go, so ⇧ and the arrow keys carry on from there. The page does not move by itself; drag past its top or bottom edge to scroll it, and press Esc to call the drag off. The highlight stays on the page until your next press there, or until the page is typeset anew; a page typeset anew while you are still dragging ends the drag, and nothing changes. A drag without ⌘ selects the page’s own text, to copy, as before.

- What stands in your file as it is, is selected letter by letter, also half a word.
- What is written another way there is taken whole: `\%`, `\&`, `--`, `---`, quotation marks, `~`, accents and `\ldots`.
- A command that makes text that is not in your file is taken whole too: a citation, a number from `\ref`, a list’s bullet or number, a heading’s number, a footnote’s mark, a symbol. A drag that ends in a formula takes the whole formula.
- The selection then takes in a command or brace around it if that makes its braces pair up, as with `\textit{Journal of X} published`. Where that would take in printed words or marks you did not highlight, it stays as you highlighted it.
- Edits made since the page was typeset are followed: you get the words the page shows, with whatever you typed between them. If you have since deleted or replaced the first or last of them, the words are looked for in the text as it is now. When they are not found, as with text a macro makes, the whole lines are selected, and the status bar says so.
- Where the page shows text in another order than your file holds it, as from a paragraph into its footnote at the foot of the page, only the part where you began is selected, and the status bar says so.
- Where whole lines, or a table or figure set far from its place in your file, would take in much more than you highlighted, only the part where you began is selected; the status bar says so, and it also tells you when one end is inside a footnote, or when the text has changed since the page was typeset and your words were found at another place.
- If you drag from one file’s text into another’s, the selection is made in the file you began in, and the status bar names the other.
- A drag that begins on text with no place of its own in your files (a running head, a page number, an entry of the reference list or of the table of contents, a picture’s own text) does what ⌘-click does there, and selects nothing.

## The preview’s toolbar {#the-preview-toolbar}

| Control | What it does |
| --- | --- |
| − and + | Zoom out and in. |
| 100% | Shows the zoom; click for actual size. |
| Width | Fit the page’s width to the pane. |
| Page | Fit a whole page in the pane. |
| Lock ↔ | Lock the horizontal position, so a zoomed page scrolls only up and down ([below](#horizontal-lock)). |
| Two-up | Two pages side by side. |
| Pages | Show or hide the page thumbnails. |
| Follow | Keep the cursor’s place in view as you type. |
| p. iv · 4 of 212 | The page at the top of the pane: its printed number, as the document sets it, and its position. |
| Find | Search the typeset text ([below](#find-in-the-preview)). |

## Zoom {#zoom}

[[View → Zoom In]], [[View → Zoom Out]], [[View → Actual Size]], [[View → Fit Width]] and [[View → Fit Page]] do what the toolbar does. A pinch on the trackpad, or scrolling with ⌃ held, zooms around the pointer. While you zoom, the current images are scaled, and sharp ones replace them when you stop. With Fit Width or Fit Page chosen, the pages are fitted again whenever the pane changes size.

## The horizontal lock {#horizontal-lock}

On a small screen, a page zoomed wider than the pane scrolls sideways as easily as up and down, and a trackpad drifts. [[View → Lock Horizontal Scrolling]], or **Lock ↔** on the toolbar, fixes the horizontal position: the trackpad, the mouse wheel, the arrow keys and the scroll bar then move the pages only up and down. Links, find, thumbnails and Back and Forward keep the horizontal position too. A zoom still keeps the point under the pointer where it is, and the view is locked where that leaves it. The menu item is ticked while the lock is on. The lock, and the horizontal position it holds, come back when the project is [opened again](#opening-again).

## Spreads and thumbnails {#spreads-and-thumbnails}

- [[View → Two-Page Spread]] shows pages 1 and 2 side by side, then 3 and 4.
- [[View → Two-Page Spread, First Page Alone]] lays the pages out as a printed book: page 1 by itself on the right, then 2 and 3, with odd pages on the right.
- [[View → Page Thumbnails]] opens a strip of small pages beside the preview. The pages on screen are outlined, a click goes to a page, and a thumbnail is drawn again when its page changes. Thumbnails are drawn only when the preview has nothing else to do, so they do not slow typing.

![The preview with its page thumbnails: the pages on screen are outlined.](preview)

Fit Width and Fit Page fit the whole spread. The menu items are ticked while their layout is shown. The zoom, the layout, the strip and the lock are remembered for each project, and so is the place in the document ([Opening a project again](#opening-again)).

## Links, Back and Forward {#links}

Links inside the document are followed with a click: those that hyperref makes for the table of contents, cross-references, citations and footnotes, and links to a page. They go to the right place on the pages as they stand, even while you edit.

After following a link, [[View → Go Back]] returns to where you were, and [[View → Go Forward]] goes forward again. These keys work while the preview has the keyboard, as it does after a click on a link; in the editor, ⌘[ and ⌘] indent instead.

A link to a web address is never opened by itself: a click asks whether to open it in your browser, and a `mailto:` link whether to write an email. Only http, https and mailto links are opened at all.

## Find in the preview {#find-in-the-preview}

**Find** on the toolbar, or [[Edit → Find in Preview…]], searches the typeset text, not the source: what you read is what you search. It ignores case and accents, so *resume* finds *résumé*, and it finds a word that TeX hyphenated across a line break. Return goes to the next match and ⇧Return to the previous.

The text of a page can be selected and copied, as in a PDF viewer.

## The session inspector {#the-session-inspector}

[[View → Session Inspector]] shows or hides a panel that shows what the preview holds and why: each page’s version and whether it is current, unconfirmed or provisional, and the messages from the engine as they arrive. It is there for the curious and for bug reports; you never need it.
