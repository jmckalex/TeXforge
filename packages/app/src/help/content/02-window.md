# The window

A project’s window has a side bar on the left, the editor with its toolbar, the preview, and a status bar along the bottom. The Log panel opens under the editor and the preview when you ask for it.

![A project’s window: the side bar with the project’s files, the editor and its toolbar, the preview, and the status bar.](window)

## The side bar {#the-side-bar}

The side bar has five tabs:

- **Files**: the project’s folders and files ([The file explorer](#the-file-explorer)). [[View → Files]] shows it.
- **Outline**: the document’s headings; a click goes to the heading, and the current section follows the cursor ([The outline](#the-outline)). While a `.bib` file is shown, its entries ([The entries in the Outline](#bib-outline)). While a MetaPost or PostScript file is shown, its figures or pages ([MetaPost and PostScript files](#graphics-files)). [[View → Outline]] shows it.
- **Problems**: TeX’s errors and warnings, and the mistakes found in `.bib` files, each linked to its line, with their number on the tab ([Problems](#problems)). [[View → Problems]] shows it.
- **Search**: Find in Project, which searches and replaces across the project’s files ([Find in Project](#find-in-project)). [[Edit → Find in Project]] shows it.
- **Notes**: the `TODO:` comments and `\todo{…}` notes in the document’s files ([Notes](#notes)). [[View → Notes]] shows it.

In the Files tab, a right click on a file or a folder, or on the space below the list for the project’s own folder, offers **Reveal in Finder** (on Windows **Show in Explorer**, on Linux **Show in Folder**): it shows that file or folder in the Finder. For a link it shows the link itself, not what it points to. The menu’s other items are under [Renaming, the Trash, new files and folders](#managing-files).

[[View → Toggle Side Bar]] hides and shows it. To make it wider or narrower, drag its right edge. While the edge has the keyboard focus, the arrow keys move it by 10 pixels; a double click gives back the usual width. The side bar never takes more than half the window, and TeXforge remembers its width.

## The editor and its toolbar {#the-editor-pane}

The editor shows a tab for each open file ([Writing in the editor](#editor)). Above the text, a header shows the tabs, a warning about the file itself if it has one (mixed line endings, say), a menu with the way of wrapping in force and where it comes from, in which another can be chosen for this session ([Wrapping: hard or soft](#wrap-modes)), *paused* when hard wrap leaves the file alone, and the file’s encoding and line endings.

Along the top of the pane, a toolbar inserts LaTeX’s constructs, opens the symbol palette, and at its right end shows the log with the number of errors and exports the PDF ([Inserting LaTeX](#inserting)). [[View → Hide Toolbar]] hides it.

## The preview {#the-preview-pane}

The typeset pages, in a column, or two side by side, with page thumbnails if you want them ([The preview](#preview)). The divider between the editor and the preview can be dragged. [[View → Swap Editor and Preview]] puts the preview on the left.

- [[View → Focus Editor]] and [[View → Focus Preview]] move the keyboard between the two.
- [[View → Night Preview]] draws the pages with their colours inverted, for a dark room. The pages themselves, and an exported PDF, are not changed.

## The status bar {#the-status-bar}

At the left, the status bar names the engine and says what it is doing:

| It says | It means |
| --- | --- |
| *Preparing LaTeX for its first use…* | TeXforge is building LaTeX’s format from your TeX Live, once ([Getting started](#opening-a-project)). |
| *Starting the typesetter…* | The engine is starting and reading the format. |
| *Typesetting…* | The engine is running over the text. Hold the pointer over the words to see how many pages are current. |
| *Updating cross-references (pass 2)…* | Another pass, because a pass changed a file a pass reads, such as the `.aux` or `.toc`. |
| *Running BibTeX…*, *Running Biber…*, *Making the index…* | A tool between passes ([Bibliographies and indexes](#bibliographies)). |
| *Up to date · 8 pages* | Every page shown is TeX’s output for the text as it stands, and the cross-references have settled. |
| *pdfTeX stopped: …* | The run ended on an error, in the engine’s own words ([When a run stops](#when-a-run-stops)). |

A keystroke’s quick typesetting does not change the words, so the status bar does not flicker as you type.

At the right, the status bar counts the document’s words, and the words selected. A click opens a table of the words by section ([Word count](#word-count)).

## The Log panel {#the-log-panel-in-brief}

[[Typeset → Show Log]], or the log button at the right of the toolbar, opens TeX’s log and the other tools’ logs in a panel under the panes ([The Log panel](#the-log-panel)).

## Appearance {#appearance}

[[View → Appearance]] chooses [[View → Appearance → Light]], [[View → Appearance → Dark]] or [[View → Appearance → Follow the System]]. The editor follows it at once, with colours of its own for each: commands, environments and mathematics in lighter tones on the dark background, and a selection and search matches that stand out from it. [[View → Bigger Source Text]] and [[View → Smaller Source Text]] change the size of the editor’s text. Other preferences are in TeXforge’s settings file ([Settings](#settings)).

## Colour themes {#colour-themes}

TeXforge can use a VS Code colour theme, such as Dracula, for its windows and the source editor. The typeset pages keep their own looks, Paper and Night ([[View → Night Preview]]).

[[View → Appearance → Install VS Code Theme…]] opens the Settings window at its Themes part ([The Settings window](#settings-window)):

- **From the VS Code Marketplace.** Type in **Search your themes or the VS Code Marketplace…**: it narrows the installed themes, and lists the extensions found in the Marketplace with their publisher and the number of installs. **Install** downloads one. The button of one you have already says **Installed** and uses it; when one of its themes is in use, it says **In use**. A search is sent when you pause typing, or press Return.
- **From a file.** **Install from File…** takes a VS Code extension (`.vsix`) or a theme’s own `.json` or `.jsonc` file.
- A new theme is used at once. An extension can hold several themes (Dracula’s holds Dracula Theme and Dracula Theme Soft): all are installed, and the first is used.
- The installed themes are listed at the top, each with **Use** and **Remove**. **Use** beside **TeXforge’s own colours** goes back to the usual look, as removing the theme in use does.

The installed themes are in [[View → Appearance]] too, after Follow the System, Light and Dark; choosing one of those three goes back to TeXforge’s own colours. A theme is light or dark in itself, so while one is in use it decides which, not the Appearance setting. The theme in use is `ui.colorTheme` in [settings.json](#every-setting), and the installed themes are kept in the `themes` folder beside it.

**What is sent.** Nothing is sent until you search or install. A search sends the words you type to the VS Code Marketplace (`marketplace.visualstudio.com`, run by Microsoft); installing asks it for that extension and downloads it from the Marketplace’s file servers (`gallerycdn.vsassets.io`). The requests name only TeXforge and its version (TeXforge/{{version}}), and carry no cookies and nothing about you or your projects. As with any connection, Microsoft sees your network address and the time. The Settings window’s page never touches the network itself.
