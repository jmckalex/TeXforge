# Using TeXforge with an AI assistant (MCP)

An AI assistant that edits your files, such as Claude Code or Claude Desktop, can use TeXforge to typeset a project and look at the result: the errors and warnings with their lines, a page as a picture, where a line was typeset and which line made a place on a page, the outline, labels and citations, and a picture of a diagram or formula it is trying out. It does this through TeXforge’s **MCP server**, a program the assistant starts itself and talks to by the Model Context Protocol, on one project folder you name.

The assistant changes your files with its own tools; TeXforge typesets what is on disk and reports back. Nothing in TeXforge’s window changes unless the assistant asks it to show a file.

This is about programs outside TeXforge. For asking and editing inside TeXforge’s own window, see [The AI side bar](#ai-side-bar).

## Setting it up {#ai-assistant-setup}

The server comes with TeXforge, in the app: `/Applications/TeXforge.app/Contents/Resources/bin/texforge-mcp`. It is given the project’s folder; every path the assistant names is inside it.

**Claude Code.** In a terminal, in the project’s folder:

```
claude mcp add texforge -- /Applications/TeXforge.app/Contents/Resources/bin/texforge-mcp --project "$PWD"
```

Claude Code starts the server when it needs it, and stops it when it ends. `claude mcp remove texforge` takes it away again.

**Claude Desktop.** Add the server to `~/Library/Application Support/Claude/claude_desktop_config.json` (Settings → Developer → Edit Config, in Claude Desktop), with the full path of the project’s folder, then quit and reopen Claude Desktop:

```
{
  "mcpServers": {
    "texforge": {
      "command": "/Applications/TeXforge.app/Contents/Resources/bin/texforge-mcp",
      "args": ["--project", "/Users/you/Papers/my-paper"]
    }
  }
}
```

TeXforge changes neither file: you add the server, and you can remove it. If TeXforge is somewhere other than Applications, use that path. The server is for the Mac only for now.

## What the assistant can do {#ai-assistant-tools}

- **Typeset** the main document, or another document of the project, and wait until the pages are complete: as a complete clean build would give them, the reruns and bibliography done.
- **Diagnostics**: TeX’s errors and warnings with file, line and TeX’s own context, ChkTeX’s hints for a file (as the editor shows them, with your lint settings), and the end of the log.
- **A page as a picture**, whole or a region, at up to 300 dots per inch.
- **Source to page and back**, by SyncTeX, as ⌘-click does in the window.
- **The outline, labels and citations**: each label with its number, where it is defined and referenced; each citation key with its entry, or that it has none.
- **Try out a snippet**: a `tikzpicture`, an equation or a table, typeset with the document’s preamble and returned as a picture cropped to it, with any errors. The snippet is never written to disk.
- **Read files**: the project’s files, listed as the side bar lists them, and their text; and a file of the TeX installation by name, such as `siunitx.sty`. A package’s **documentation**, as Help → Package Documentation… finds it, with the text of its pages.
- **The window’s tabs**: which files are open in TeXforge for the project, which one is shown, and which have unsaved changes.
- **Show a file in TeXforge**, at a line: the project’s window comes forward with the file open there (TeXforge is started if it is not running). This is the only thing the assistant can make the window do.

## What it cannot do {#ai-assistant-limits}

- **Change anything through TeXforge.** No tool writes, renames or deletes a file, edits or saves the text in a tab, closes a tab, or changes a setting or a permission. What the assistant writes, it writes with its own tools, under its own permissions.
- **Reach outside the project.** Every path it gives must be inside the project folder, as its real path: a path that climbs out, a full path elsewhere and a symbolic link that leads out are all refused. Files of the TeX installation it reads by name only.
- **Get permissions.** The document is typeset with the project’s own: if you have confined projects to their folders, a file outside that you have not allowed is not read, and the assistant is told that the document needs it, so that it can ask you. Only you can allow it, in the window ([Files outside the project](#files-outside-the-project)).
- **Run programs.** The server never starts a program installed on your computer, even in a project you have allowed to run them: full shell escape is typeset as restricted, and the biber TeXforge brings is used rather than the installed one. TikZ figures are kept in memory, not saved in the project.
- **See unsaved text.** The server reads the files on disk. Text you have typed in TeXforge’s window and not saved is not there; the tabs say which files have it. Save first if the assistant should see it.

## Privacy {#ai-assistant-privacy}

The MCP server sends nothing anywhere: it talks only to the assistant that started it, through that program’s standard input and output, and it listens on no network port. But what the server answers goes to the assistant, and so to the company that runs the assistant’s model: file text, pages as pictures, the errors and the log. Use it on projects whose contents you are content to share with that company.

The server shares TeXforge’s data folder with the app (the formats and font caches TeXforge makes once), and reads your settings, your permissions for the project and the window’s list of tabs. It changes none of them.
