# Files outside the project and programs

A TeX document is a program, and TeXforge runs it at every keystroke, often on files someone else wrote: a co-author’s repository, a template, a journal’s class. This section says what a document can reach, and the two permissions that are yours to give.

TeXforge has not had an independent security review.

## In short {#in-short}

A document **can** read any file your account can read, as when you run `pdflatex` on it: its project folder, TeX Live’s trees and your own, and any file it names by a full path or reaches through a symbolic link. It can write files that live only in memory, such as its `.aux`. In a project you have allowed to run programs, it can have the biber installed with TeX Live run on its bibliography.

A document **cannot** write anything to your disk, in its project or outside it, with one exception: the figures TikZ makes of its pictures, which TeXforge saves in the project’s own folder, never over a file TeXforge did not make ([TikZ figures](#tikz-figures)). Nor can it reach the network; start a program installed on your computer unless you have allowed its project to; give itself that permission; or run code in TeXforge’s window.

## Files outside the project {#files-outside-the-project}

By default a project reads what TeX Live would let it read from the command line: files named by a full path, such as `\bibliography{/Users/you/Documents/refs/all}`, by a path that climbs out of the folder with `..`, or through a symbolic link, and your own TeX tree as well as TeX Live’s. So a bibliography kept in one place for every paper, or a linked folder of macros or figures, simply works.

- The side bar lists a linked file, and the contents of a linked folder, with a small arrow. The editor opens them, and saving writes to the file the link points to, leaving the link as it is.
- When a file outside the project that the document reads is changed by another program, the pages are brought up to date.
- Find in Project neither searches nor changes files outside the project.
- A `.bib` file in the project that is a link to a `.bib` file outside it is still a file outside the project for Find in Project, Rename and Add Entry. Your setting **Treat linked bibliographies as part of the project** (off at first) lets them search and change it as one of the project’s own files, writing to the file the link points to ([A linked bibliography](#bib-linked)). A project cannot turn it on, and it does nothing in the confined mode below.
- Reading is all: what TeX writes is kept in memory.

## Confining projects to their folders {#confining-projects}

If you would rather a project read only its own folder, set `"outsideFiles": "ask"` in your settings ([Settings](#settings)). It is your setting, never a project’s. It applies when you save the settings file, and open projects are opened again under it. Then:

- A project reads only its own folder, TeX’s trees (with the font caches where TeX Live and TeXforge keep the fonts they made), and the files and folders outside it that you have allowed one by one. Symbolic links that lead out of the project are not listed, opened or followed.
- A file the document asks for that is not allowed does not exist, as far as TeX can tell, and one notice names each such path, with **Allow This File** and **Allow Its Folder…**. TeXforge then asks in a dialog of its own, which shows the whole path, says that the project may read it but not change it, and has **Don’t Allow** as its default. Your home folder, the folders above it and the whole disk are never offered as a folder. For a file in a folder that often holds keys or passwords, such as `~/.ssh` or any hidden folder in your home folder, the dialog warns you and only the file can be allowed.
- [[Project → Files Outside the Project…]] lists what you have allowed for the project, each with **Remove**.

## Programs {#programs}

pdfTeX, LuaTeX, XeTeX, BibTeX, biber, the CSL styles’ processor, makeindex, dvips, MetaPost and Ghostscript are TeXforge’s own WebAssembly builds. They read only what TeXforge hands them, cannot start a program or reach the network, and never need your permission. BibTeX, biber, CSL and MetaPost read files outside the project only as the engines do, by the rules above. Ghostscript, which makes PDF of a DVI document’s PostScript and draws PostScript files, runs in its safe mode and may read the project’s folder and TeX Live’s folders, and nothing else. A MetaPost drawing’s `runscript` is not carried out, and a drawing that does not finish is stopped ([MetaPost and PostScript files](#graphics-files)).

A program installed on your computer is different: it runs with your permissions and can read and write whatever you can. Such programs are the biber installed with TeX Live, when a project is set to use it ([biber](#biber)), and the programs a document runs through shell escape: TeX Live’s own under `"restricted"`, any command under `"full"` ([Shell escape](#shell-escape)). TeXforge starts none for a project you have not allowed, and on Windows none at all yet ([Windows and Linux](#windows-linux)).

- **It asks once.** When a project needs such a program, the document is typeset without it, the reason is listed in Problems, and one notice offers **Allow for This Project…**. That asks whether the project may run programs on this computer, names the folder, warns that allowing lets the project’s files run programs with your permissions, and has **Don’t Allow** as its default. Allow only projects whose sources you trust.
- **The permission is yours, not the project’s.** It is kept in TeXforge’s own data folder, under the project folder’s real path: a copy of the project is not allowed, and a `.texforge.toml` that asks for permission is ignored, with a warning.
- **You can take it back.** The Project menu says whether the project may run programs. [[Project → Allow Programs for This Project…]] gives the permission, and [[Project → Stop Allowing Programs for This Project]] withdraws it; either opens the project again.
- **One permission covers them all:** the installed biber, and every program a document runs through shell escape.
- **The side bar’s program is another matter.** The [AI side bar](#ai-side-bar) starts Claude Code without a project’s permission, because you start it, not the document: it is given TeXforge’s tools and no others, and runs in an empty folder of TeXforge’s own ([The program on your computer](#ai-bar-claude)).

## The window and the network {#the-window-and-the-network}

- The window is sandboxed, has no access to Node.js, and loads nothing but TeXforge’s own pages. The symbol palette and this help are windows of the same kind.
- TeXforge collects nothing about you: no telemetry, no analytics. The one request it makes by itself asks GitHub whether a newer version is out ([Updates](#updates)), and you can turn it off. [[Insert → References → Add Entry from DOI or arXiv…]] sends a DOI or an arXiv ID you give it, and nothing else, to `doi.org` or arXiv, only when you press Fetch ([Adding an entry from a DOI or arXiv ID](#bib-doi)). On a Mac it downloads a newer version only when you press **Download and Open**. On a Mac, spelling uses the Mac’s own checker. On Windows and Linux the checker is Chromium’s, and its dictionary comes from Google: it is downloaded when you turn spelling on (it is off at first), once for each language, and nothing is asked for while spelling is off. The Themes part of the Settings window asks the VS Code Marketplace only when you search for a colour theme or install one, sending the words you search for or the extension’s name ([Colour themes](#colour-themes)).
- The [AI side bar](#ai-side-bar) sends your documents’ words only when you send a message. Opening its model menu asks the model servers that are on for their lists of models and starts Claude Code, if it is on and installed, to see whether it is signed in and which models it has; **Check** in a backend’s settings does the same for that one; and while Claude Code is the one that answers, showing the side bar or its part of Settings does the same with Claude Code, once, to name its models. A message sends your words, with the text about the cursor and what the model then reads, to the server of the backend that answers or, through Claude Code, to Anthropic ([What is sent, and where](#ai-bar-privacy)). Plain `http://` goes only to this computer, private networks and Tailscale.
- [[Help → Report a Problem…]] sends nothing itself. It shows you a report (versions, the TeX installation, the engine, shell escape, the messages of the errors shown; not your document’s text or its log, and not the names of your project’s folder and files unless you tick the box) for you to copy, or to open as a new GitHub issue in your browser, which you submit yourself ([Reporting a problem](#reporting-a-problem)).
- The preview draws the PDF objects the engine made; a PDF cannot run code in it.
- A link to a web address in your document never opens by itself: a click asks first.
- For the change marks, TeXforge reads the git repository itself and never runs git, so nothing a repository holds, its configuration, hooks or filters, can make it run a program.

## Updates {#updates}

TeXforge asks GitHub, where its releases are published, whether a newer version is out. On a Mac it can also download the newer version’s disk image, check it and open it, but only when you press **Download and Open**. It never installs, replaces or quits anything itself. On Windows and Linux a newer version is offered as its release page, which opens in your browser.

- **What is sent.** One request to GitHub’s public interface for TeXforge’s latest release (`api.github.com/repos/jmckalex/TeXforge/releases/latest`). It names only TeXforge and the version you have (TeXforge/{{version}}), and carries no cookies and nothing about you, your computer or your projects. As with any connection, GitHub sees your network address and the time.
- **When.** When you choose [[TeXforge → Check for Updates…]] (on Windows and Linux, Help → Check for Updates…). And by itself, unless you turn it off: about half a minute after TeXforge starts, then at most once a day, whether TeXforge stays open or is started again.
- **What you see.** The command answers in a dialog: that a newer version is out, with **Download and Open** (on a Mac) and **Open Release Page**; that you are up to date; or that GitHub could not be reached or gave an answer TeXforge did not understand. The automatic check says nothing unless a newer version is out, and then shows a notice at the top of the window in front, with **Download and Open** and **Release Page** on a Mac (on Windows and Linux, **Download**, which opens the release page), and **Skip This Version**, after which the automatic check offers that version no more (the command still names it). It does so whatever is open: with only the welcome window, the notice is shown there, and it stays when you open a project in that window.
- **Turning it off.** Set `"checkForUpdates": false` in your settings ([Settings](#settings)); the command still asks when you choose it. The time of the last automatic check, and a version you skipped, are kept in `updates.json` beside `settings.json`.

### Download and Open {#download-and-open}

On a Mac, the dialog and the notice for a newer version have **Download and Open**. Nothing is downloaded until you press it, and one download runs at a time.

- **What.** The disk image for your Mac, about 130 MB: `TeXforge-<version>-arm64.dmg` on Apple silicon (even if the copy you run is the Intel one), `TeXforge-<version>-x64.dmg` on an Intel Mac. If the release has none for your Mac, the notice says so and offers the release page.
- **From where.** The address GitHub gives for that file, on `github.com`, which GitHub sends on to its file host (`release-assets.githubusercontent.com`, or `objects.githubusercontent.com`). TeXforge lets the download reach those addresses and nothing else, and only while it runs. The request names only TeXforge and its version, as the check does.
- **Where it is saved.** In your Downloads folder, named as a browser would name it (`TeXforge-0.7.2-arm64 (1).dmg` if the name is taken). It is written first as a `.part` file, which gets its name only when every check has passed. A notice shows the progress, with **Cancel**, which deletes the partial file; so does quitting TeXforge. Choosing Check for Updates… again during a download shows its progress.
- **How it is checked.** Its size and its SHA-256 checksum must be the ones GitHub gives for the file. macOS must accept the image as signed by an identified developer and notarised by Apple (Gatekeeper’s own test, `spctl`), and the image must be signed by the same developer as the copy of TeXforge you are running (`codesign`). If any check fails, the file is deleted, and the notice says which check failed and offers the release page ([Troubleshooting](#common-questions)). A development build of TeXforge, which is not signed, cannot make the last two checks, and its notice says that it skipped them.
- **Then.** The image opens in the Finder. Quit TeXforge, drag TeXforge from the image’s window to Applications, replacing the old one, and open it again: the Finder does not replace an app that is open. **Show in Finder** shows the downloaded image.
- **Marked as downloaded.** The image is marked as a file from the Internet, as a browser marks what it downloads. So when you first open the new TeXforge, macOS makes its own checks too (that Apple’s notarisation still stands, and its scan for malicious software) and asks once whether to open an app downloaded from the Internet.
