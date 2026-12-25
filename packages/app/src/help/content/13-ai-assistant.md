# Using TeXforge with an AI assistant (MCP)

An AI assistant that edits your files, such as Claude Code or Claude Desktop, can use TeXforge to typeset a project and look at the result: the errors and warnings with their lines, a page as a picture, where a line was typeset and which line made a place on a page, the outline, labels and citations, and a picture of a diagram or formula it is trying out. It does this through TeXforge’s **MCP server**, a program the assistant starts itself and talks to by the Model Context Protocol, on one project folder you name.

By itself, the assistant changes your files with its own tools; TeXforge typesets what is on disk and reports back, and nothing in TeXforge’s window changes unless the assistant asks it to show a file. If you let it, the assistant can also **work in the project’s open window**: read what you see there, unsaved text included, and edit it as you watch, each edit one step of Undo ([An assistant in the window](#ai-assistant-window)).

This is about programs outside TeXforge. For asking and editing inside TeXforge’s own window, see [The AI side bar](#ai-side-bar). The side bar’s AI works through the same server and the same connection, so what this page says about turning them on and off, about the question for each project and about reviewing edits holds for it too.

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

TeXforge changes neither file: you add the server, and you can remove it. If TeXforge is somewhere other than Applications, use that path.

**On Windows**, the server is TeXforge’s own program started with `TEXFORGE_MCP=1` in its environment. If you installed TeXforge for yourself, the program is `%LOCALAPPDATA%\Programs\TeXforge\TeXforge.exe`. In Claude Code, in a Command Prompt in the project’s folder:

```
claude mcp add texforge -e TEXFORGE_MCP=1 -- "%LOCALAPPDATA%\Programs\TeXforge\TeXforge.exe" --project "%CD%"
```

For Claude Desktop, in `%APPDATA%\Claude\claude_desktop_config.json`, with your own user name and folder, each backslash doubled:

```
{
  "mcpServers": {
    "texforge": {
      "command": "C:\\Users\\you\\AppData\\Local\\Programs\\TeXforge\\TeXforge.exe",
      "args": ["--project", "C:\\Users\\you\\Papers\\my-paper"],
      "env": { "TEXFORGE_MCP": "1" }
    }
  }
}
```

`texforge-mcp.cmd`, in TeXforge’s `resources\bin` folder, does the same from a Command Prompt. On Linux the server has not been tried yet.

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

## An assistant in the window {#ai-assistant-window}

With your permission, the assistant connects to TeXforge’s open window for the project. It then reads the text of the open tabs as you see it, unsaved changes included, and edits it there: a diagram it has tried out appears in the file in front of you, and on the page as TeXforge typesets it.

**Turning it on.** It is off until you turn it on: [[TeXforge → Settings…]], *AI Assistant*, **Let an AI assistant connect to the window** (with **Let AI assistants use TeXforge’s MCP server**, above it, on: [Turning it off](#ai-assistant-off)). While it is on and TeXforge runs, TeXforge listens for its own MCP server on a private connection, and writes a new secret key to a file in its data folder that only your user account can read. Before anything else is said, the MCP server must prove it has the key, and TeXforge proves the same in return, so a program that cannot read the file gets nothing, and the server never talks to anything pretending to be TeXforge. TeXforge listens on no network port. Turn the setting off and the connection is closed and the file removed; both go when TeXforge quits, too. Nothing changes in the assistant’s set-up: the same `texforge-mcp` connects to the window when it can, and works on the files on disk when it cannot (TeXforge not running, the project not open, the setting off), and says which.

**Asking once per project.** The first time an assistant connects to a project’s window, TeXforge asks whether to allow it, naming the assistant and saying what it could do. The answer is kept for the project, Allow or Don’t Allow. **Disconnect**, in the window, withdraws it (below). So does [[Project → Project Settings…]], *Programs and Files*, *AI assistant*, **Forget the Answer**: an assistant connected now is disconnected, and TeXforge asks again next time.

The AI side bar’s AI is asked about in the same way, before your first message in the project, and the one answer counts for both: after **Allow** neither is asked about again, and after **Don’t Allow** the side bar’s AI answers from your words alone, without seeing the project.

![The status bar while an assistant is connected: its name, and Disconnect.](assistant)

**While it is connected**, the status bar says so, with the assistant’s name (the side bar’s AI is *AI side bar*). **Disconnect** lets it go at once, and forgets the project’s Allow: the assistant works on the files on disk from then on, and the next time an assistant, any assistant, connects to this project, TeXforge asks again. An assistant that simply stops (you quit it, or it ends its session) does not lose the Allow. Disconnect also stops an answer of the side bar that is running.

**What it can do there:**

- see the open tabs, which one is in front, which have unsaved changes, the cursor and the selection;
- read a tab’s text as it is now, unsaved changes included;
- replace text in an open tab, insert text at the cursor, or replace the selection. The new text appears at once and is highlighted for a moment. Each edit is **one step of [[Edit → Undo]]**, however many places it changes;
- typeset through the window, as your own typing does: the pages, errors and SyncTeX it sees are those of the text in the tabs (but a paper in a subfolder reads a file outside its folder as it is saved, and the assistant is told which).

An edit is made only where the text is still as the assistant read it. If you have changed that place since, the edit is refused and the assistant must read again; your typing is never overwritten.

**Review first.** With **Review an assistant’s edits first** on (Settings, *AI Assistant*), an edit is shown in the editor as a suggestion, the text it takes away struck through and the text it brings in green, with **Accept** and **Reject**. Nothing changes until you accept. In a project you have allowed to run programs ([Programs](#programs)), every edit is shown this way, whatever the setting, since the window typesets the tabs with the project’s own permissions. The same holds for the edits of the AI side bar.

**What it cannot do there:** save, close, rename, delete or create a file, or change a setting or a permission. Its edits are in the tab, unsaved, like your own typing: you save them (or your autosave setting does, as it would for your typing), or undo them.

**A word of caution.** An assistant reads what is in your files. Text written to mislead it, in a file you were sent or a package’s documentation, could lead it to make edits you did not ask for. The limits above are there for that: it works only in projects you allow, you can see when it is connected, its edits stay in the open tab until you save, and each can be undone.

**On Windows**, the connection is a named pipe with a new random name each time, and the secret key is what keeps it yours, so TeXforge’s settings and data folders must be inside your user profile (`C:\Users\you`), where Windows lets only your account (and administrators) read them. They are, unless you have moved them: a data folder elsewhere, such as a portable copy’s or one your organisation redirects to a network share, is refused, and Settings says why.

## What it cannot do {#ai-assistant-limits}

- **Change files through TeXforge.** No tool writes, renames or deletes a file, saves or closes a tab, or changes a setting or a permission. What the assistant writes to disk, it writes with its own tools, under its own permissions. Connected to the window, it can edit the open tabs’ text, as above.
- **Name files outside the project.** Every path it gives must be inside the project folder, as its real path: a path that climbs out, a full path elsewhere and a symbolic link that leads out are all refused. Files of the TeX installation it reads by name only. Typesetting is another matter: what it typesets reads what any typesetting of the project reads, so with **Files outside the project** set to allow (the default), a document it writes or edits can read a file outside the project, for example through an `\input`, and the assistant sees the result. It cannot write such a file, or start a program, by doing so. To keep an assistant to the project’s own files, set Files outside the project to ask ([Files outside the project](#files-outside-the-project)).
- **Get permissions.** The document is typeset with the project’s own: if you have confined projects to their folders, a file outside that you have not allowed is not read, and the assistant is told that the document needs it, so that it can ask you. Only you can allow it, in the window ([Files outside the project](#files-outside-the-project)).
- **Run programs.** The server never starts a program installed on your computer, even in a project you have allowed to run them: full shell escape is typeset as restricted, and the biber TeXforge brings is used rather than the installed one. TikZ figures are kept in memory, not saved in the project.
- **See unsaved text, unless connected to the window.** Otherwise the server reads the files on disk: text you have typed in TeXforge’s window and not saved is not there, and the tabs say which files have it. Save first, or let the assistant connect to the window.

## Turning it off {#ai-assistant-off}

To keep every assistant outside TeXforge from using it, turn off [[TeXforge → Settings…]], *AI Assistant*, **Let AI assistants use TeXforge’s MCP server** (it is on until you turn it off). The server then opens no project and offers the assistant no tools, only a note that MCP support is off; a server already running refuses every tool from then on; and TeXforge stops listening for assistants, so one connected to a window is disconnected, whatever **Let an AI assistant connect to the window** says. The assistant’s own set-up is left as it is (`claude mcp remove texforge` takes the server out of Claude Code altogether). After turning the setting on again, restart the server in the assistant (in Claude Code, `/mcp`, then reconnect texforge), or restart the assistant.

The switch turns the AI side bar’s tools off too: its AI still answers, from your words alone, and sees and edits nothing of the project until you turn it on again.

## Privacy {#ai-assistant-privacy}

The MCP server sends nothing anywhere: it talks only to the assistant that started it, through that program’s standard input and output, and to TeXforge’s window through the private connection described above; neither listens on a network port. But what the server answers goes to the assistant, and so to the company that runs the assistant’s model: file text, pages as pictures, the errors and the log. Use it on projects whose contents you are content to share with that company. For the AI side bar, TeXforge starts the server itself and passes its answers to the model chosen in the side bar ([What is sent, and where](#ai-bar-privacy)).

The server shares TeXforge’s data folder with the app (the formats and font caches TeXforge makes once), and reads your settings, your permissions for the project and the window’s list of tabs. It changes none of them. The answer you give for a project is kept by TeXforge, beside your settings, not in the project.
