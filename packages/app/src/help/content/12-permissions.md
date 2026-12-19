# Files outside the project and programs

A TeX document is a program, and TeXforge runs it at every keystroke, often on files someone else wrote: a co-author’s repository, a template, a journal’s class. This section says what a document can reach, and the two permissions that are yours to give.

TeXforge has not had an independent security review.

## In short {#in-short}

A document **can** read any file your account can read, as when you run `pdflatex` on it: its project folder, TeX Live’s trees and your own, and any file it names by a full path or reaches through a symbolic link. It can write files that live only in memory, such as its `.aux`. In a project you have allowed to run programs, it can have biber run on its bibliography.

A document **cannot** write anything to your disk, in its project or outside it, with one exception: the figures TikZ makes of its pictures, which TeXforge saves in the project’s own folder, never over a file TeXforge did not make ([TikZ figures](#tikz-figures)). Nor can it reach the network; start a program installed on your computer unless you have allowed its project to; give itself that permission; or run code in TeXforge’s window.

## Files outside the project {#files-outside-the-project}

By default a project reads what TeX Live would let it read from the command line: files named by a full path, such as `\bibliography{/Users/you/Documents/refs/all}`, by a path that climbs out of the folder with `..`, or through a symbolic link, and your own TeX tree as well as TeX Live’s. So a bibliography kept in one place for every paper, or a linked folder of macros or figures, simply works.

- The side bar lists a linked file, and the contents of a linked folder, with a small arrow. The editor opens them, and saving writes to the file the link points to, leaving the link as it is.
- When a file outside the project that the document reads is changed by another program, the pages are brought up to date.
- Find in Project neither searches nor changes files outside the project.
- Reading is all: what TeX writes is kept in memory.

## Confining projects to their folders {#confining-projects}

If you would rather a project read only its own folder, set `"outsideFiles": "ask"` in your settings ([Settings](#settings)). It is your setting, never a project’s. It applies when you save the settings file, and open projects are opened again under it. Then:

- A project reads only its own folder, TeX’s trees (with the font caches where TeX Live and TeXforge keep the fonts they made), and the files and folders outside it that you have allowed one by one. Symbolic links that lead out of the project are not listed, opened or followed.
- A file the document asks for that is not allowed does not exist, as far as TeX can tell, and one notice names each such path, with **Allow This File** and **Allow Its Folder…**. TeXforge then asks in a dialog of its own, which shows the whole path, says that the project may read it but not change it, and has **Don’t Allow** as its default. Your home folder, the folders above it and the whole disk are never offered as a folder. For a file in a folder that often holds keys or passwords, such as `~/.ssh` or any hidden folder in your home folder, the dialog warns you and only the file can be allowed.
- [[Project → Files Outside the Project…]] lists what you have allowed for the project, each with **Remove**.

## Programs {#programs}

pdfTeX, LuaTeX, XeTeX, BibTeX, makeindex, dvips and Ghostscript are TeXforge’s own WebAssembly builds. They read only what TeXforge hands them, cannot start a program or reach the network, and never need your permission. Ghostscript, which makes PDF of a DVI document’s PostScript, may read the project’s folder and TeX Live’s folders, and nothing else.

A program installed on your computer is different: it runs with your permissions and can read and write whatever you can. Such programs are biber, and the programs a document runs through shell escape: TeX Live’s own under `"restricted"`, any command under `"full"` ([Shell escape](#shell-escape)). TeXforge starts none for a project you have not allowed, and on Windows none at all yet ([Windows and Linux](#windows-linux)).

- **It asks once.** When a project needs such a program, the document is typeset without it, the reason is listed in Problems, and one notice offers **Allow for This Project…**. That asks whether the project may run programs on this computer, names the folder, warns that allowing lets the project’s files run programs with your permissions, and has **Don’t Allow** as its default. Allow only projects whose sources you trust.
- **The permission is yours, not the project’s.** It is kept in TeXforge’s own data folder, under the project folder’s real path: a copy of the project is not allowed, and a `.texforge.toml` that asks for permission is ignored, with a warning.
- **You can take it back.** The Project menu says whether the project may run programs. [[Project → Allow Programs for This Project…]] gives the permission, and [[Project → Stop Allowing Programs for This Project]] withdraws it; either opens the project again.
- **One permission covers them all:** biber, and every program a document runs through shell escape.

## The window and the network {#the-window-and-the-network}

- The window is sandboxed, has no access to Node.js, and loads nothing but TeXforge’s own pages. The symbol palette and this help are windows of the same kind.
- TeXforge collects nothing about you: no telemetry, no analytics. The one request it makes by itself asks GitHub whether a newer version is out ([Updates](#updates)), and you can turn it off. Spelling uses your computer’s own checker.
- [[Help → Report a Problem…]] sends nothing itself. It shows you a report (versions, the TeX installation, the engine, shell escape, the messages of the errors shown; not your document’s text or its log, and not the names of your project’s folder and files unless you tick the box) for you to copy, or to open as a new GitHub issue in your browser, which you submit yourself ([Reporting a problem](#reporting-a-problem)).
- The preview draws the PDF objects the engine made; a PDF cannot run code in it.
- A link to a web address in your document never opens by itself: a click asks first.
- For the change marks, TeXforge reads the git repository itself and never runs git, so nothing a repository holds, its configuration, hooks or filters, can make it run a program.

## Updates {#updates}

TeXforge asks GitHub, where its releases are published, whether a newer version is out. It downloads and installs nothing itself: a newer version is offered as its release page, which opens in your browser.

- **What is sent.** One request to GitHub’s public interface for TeXforge’s latest release (`api.github.com/repos/jmckalex/TeXforge/releases/latest`). It names only TeXforge and the version you have (TeXforge/{{version}}), and carries no cookies and nothing about you, your computer or your projects. As with any connection, GitHub sees your network address and the time.
- **When.** When you choose [[TeXforge → Check for Updates…]] (on Windows and Linux, Help → Check for Updates…). And by itself, unless you turn it off: about half a minute after TeXforge starts, then at most once a day, whether TeXforge stays open or is started again.
- **What you see.** The command answers in a dialog: that a newer version is out, with **Open Release Page**; that you are up to date; or that GitHub could not be reached or gave an answer TeXforge did not understand. The automatic check says nothing unless a newer version is out, and then shows a notice at the top of the window in front, with **Download**, which opens the release page, and **Skip This Version**, after which the automatic check offers that version no more (the command still names it). It does so whatever is open: with only the welcome window, the notice is shown there, and it stays when you open a project in that window.
- **Turning it off.** Set `"checkForUpdates": false` in your settings ([Settings](#settings)); the command still asks when you choose it. The time of the last automatic check, and a version you skipped, are kept in `updates.json` beside `settings.json`.
