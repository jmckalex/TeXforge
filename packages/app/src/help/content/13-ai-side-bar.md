# The AI side bar

A panel in a side bar, on the right of the window unless you move it, in which you ask about your document and say what to change. It knows the file on screen, where the cursor is and what is selected; it answers in words and edits the files itself. It works with the Claude Code program installed on your computer, with servers that speak OpenAI’s API, such as oMLX on your Mac, and with servers that speak Anthropic’s Messages API: you choose [who answers](#ai-bar-who). Nothing of your documents is sent until you send a message. A server is asked, and a program started, only when you send a message, open its model menu or press **Check** in Settings, with one exception: while Claude Code is the one that answers, showing the panel or its part of Settings starts it once, to name its models with their versions ([What is sent, and where](#ai-bar-privacy)).

An AI program outside TeXforge can also typeset your project, look at the result and, if you let it, edit in this window: [Using TeXforge with an AI assistant (MCP)](#ai-assistant).

## Opening it {#ai-bar-open}

[[View → AI Side Bar]] opens it, with the keyboard in its input; chosen again while it is in front, it closes it. Its tab, **AI**, is moved like any other: to the left side bar, or below the other panels ([Moving panels](#moving-panels)). Drag the edge of its side bar to change the width. Whether it is open, where it is, and the widths are remembered. The button at its top chooses the model, the one beside it, where the model has levels, its [effort](#ai-bar-effort), and the line under them says where your text goes.

## Who answers {#ai-bar-who}

The list **Who answers**, in [[TeXforge → Settings…]] under **AI Side Bar**, holds your backends: **Claude Code** on this computer, **oMLX** on this Mac, and as many [OpenAI endpoints](#ai-bar-server) and [Claude endpoints](#ai-bar-claude-endpoint) as you like, 20 entries in all. To begin with it has Claude Code, on, and oMLX, off. A settings file from before the list keeps what you had set up.

- Each entry has a switch. Switch on as many as you like.
- The button at the right of an entry unfolds its settings, one entry at a time. **Remove…**, at their end, takes the entry off the list, after asking: with it go its key, if no other entry uses that address, and its favorites.
- **Add** adds another endpoint, or Claude Code or oMLX if you have removed them.

The side bar’s model menu lists the models of every backend that is on, a group for each, in the list’s order. Choose a model from any of them at any message: that backend answers from then on, and is told what was said before. The one that answers is marked **In use** in Settings. Until you choose a model, nobody answers. While nobody does, choosing a model in the settings of a backend that is on also makes that backend answer.

Below the list, **Tools** chooses whose rules the AI works by: with **The side bar’s own**, it leaves linked and hidden files and commands that run programs alone, and takes care of the cursor and the spaces around an edit; with **TeXforge’s MCP server**, it works exactly as another assistant that connects to TeXforge. Under it, **Show the APA 7th Switch** shows or hides the [APA 7th](#ai-bar-apa) switch.

## oMLX on this Mac {#ai-bar-omlx}

1. Start oMLX, with a model that can call tools.
2. Open [[TeXforge → Settings…]], choose **AI Side Bar**, and switch on **oMLX** in the list **Who answers**. Unfold it to see the address found.
3. Choose a model: in the model menu at the top of the side bar, or press **Check** in oMLX’s settings and choose one from the list.

TeXforge reads oMLX’s address and key from oMLX’s own settings file, `~/.omlx/settings.json`, each time it needs them, and keeps no copy: change them in oMLX, and TeXforge follows. If you keep oMLX’s files elsewhere, add oMLX as an [OpenAI endpoint](#ai-bar-server) instead, with its address and key.

## Another server {#ai-bar-server}

A server that speaks OpenAI’s API can be on your computer, on your network or on the internet. In the side bar’s part of Settings, press **Add** and choose **OpenAI Endpoint**:

- **Name**, if you like: what the model menu calls it. Without one, it is called by its host, such as `127.0.0.1:1234`.
- **Address**: the server’s address, such as `http://127.0.0.1:1234/v1`. `https://` goes anywhere; plain `http://` only to this computer, private networks and Tailscale, so that your key and your text do not cross the internet in the open.
- **Key**: only for a server that asks for one. Type it and press **Save**. TeXforge keeps it encrypted in a file of its own, `ai-keys.json`, beside [settings.json](#the-settings-file) (on a Mac, with a secret kept in your Keychain; macOS may ask you to allow it). It is never shown again, and never written to `settings.json` or a log. A key is kept for an address: entries with the same address use the same one. **Remove** deletes it.
- **Model**: press **Check** and choose one from the list, or type its name. Editing needs a model that can call tools. From a list that names no kinds of model, those for embeddings, speech, pictures and the like are left out.

## A Claude endpoint {#ai-bar-claude-endpoint}

A **Claude endpoint** is a server that speaks Anthropic’s Messages API: Anthropic’s own, or a gateway. **It costs money.** What it answers is billed as API use, to the account of the key you give it, and not to your Claude plan. Claude Code, on your plan, may have the same models, so beside Anthropic’s own server the model menu, your favorites and the line under the model button say **billed as API use**.

In the side bar’s part of Settings, press **Add** and choose **Claude Endpoint**:

- **Name**, if you like.
- **Address**: leave it empty for Anthropic’s own, `https://api.anthropic.com`, or enter the server’s.
- **Key**: an API key, kept like a server’s key above.
- **Model** and **Effort**: press **Check** and choose from the list, or type a model’s name.

It is used only while it is on and one of its models is chosen. Switch it off, or remove it, to keep it out of the menu.

## The program on your computer {#ai-bar-claude}

TeXforge can use the Claude Code program installed on your computer, on your Claude plan.

1. Install Claude Code, and sign in in Terminal with `claude auth login`, choosing your Claude plan.
2. In [[TeXforge → Settings…]], under **AI Side Bar**, unfold **Claude Code** in the list **Who answers** (if you removed it, **Add** puts it back), see that it is switched on, and press **Check**. If the program is not found, is too old or is not signed in, it says so, with the command to run where there is one, and **Copy Command**.
3. Choose a model in the side bar’s model menu: Claude Code’s own choice, or any version of Fable, Opus and Sonnet that your Claude Code has, the newest first; **Model** in its settings sets it too. If TeXforge does not find the program, give its full path there.

Each model is named with its version, on the button, in the menu and in Settings. The versions are those your Claude Code lists: newer models can need a newer Claude Code, which `claude update` in Terminal installs. A version you choose stays chosen when a newer one comes.

While Claude Code is the one that answers, TeXforge asks the program which models it has when the side bar or its part of Settings is shown, once while TeXforge runs, so you do not have to open the menu; the menu and **Check** ask it too. That sends nothing to a model and costs nothing. The program’s answer also names your account; TeXforge takes only the models and their levels of effort from it. If the program is missing, too old or signed out, the models keep their plain names, and the menu and **Check** say why. If it does not give its list within five seconds, the names stay plain until you open the menu again or press **Check**. A model you chose before that your Claude Code does not list stays chosen, on a row of its own, until you choose another.

TeXforge never offers a Claude login and never reads or stores a Claude token: you sign in with Claude Code’s own sign-in. It runs the program in an empty folder of its own, with TeXforge’s tools and no others, without your `CLAUDE.md` files, and the program saves no session. The side bar’s model menu lists these models with those of the other backends that are on, so you can change between them at any time.

**Only your plan pays.** TeXforge accepts no other sign-in: one with the Claude Console, an API key, a key helper or a profile would be billed as API use, and is refused. TeXforge passes no key on, and asks Claude Code how it is signed in before every message. Usage credits are billed at API rates, and once a limit of your plan is reached, Claude Code goes on with them without asking, if they are turned on: TeXforge then stops the answer. To rule this out, turn them off on claude.ai, under **Settings > Usage**, in the **Usage credits** section. When you are near a limit, a line above the input says how much of it is used and when it resets.

## Favorites {#ai-bar-favorites}

Each model in the side bar’s model menu has a star at the right end of its row. Click the star and the model is a favorite: it then also stands in a **Favorites** group at the top of the menu, in the order you added it, with where it runs (**Claude Code**, **oMLX**, or your endpoint’s name or host, with **billed as API use** beside Anthropic’s own). Click a filled star to take the model out again. A click on a star chooses no model and leaves the menu open.

The Favorites group is there as soon as the menu opens, before the lists of models have come, so you can choose a favorite at once. A favorite that cannot be used now stays, dim: its backend is switched off, has no address yet or is not ready, or its list no longer has it. Point at it to see why. Its star still takes it out. Removing a backend from the list takes its favorites with it. Favorites are the same in every window, and the effort is not part of one. There can be 50 at most.

With the keyboard, Up and Down go from row to row, Right goes to a row’s star and Left back, and Return or the space bar on a star adds or removes the favorite.

## Effort {#ai-bar-effort}

Effort is how much Claude thinks before it answers. While Claude Code answers, or a Claude endpoint whose model takes levels, the button beside the model’s name sets it, and so does **Effort** in that backend’s settings: **Low**, **Medium**, **High**, **Extra High** or **Max**, as far as the model has them. **Default** is the model’s own level. More effort takes longer, and uses more of your plan or, with a Claude endpoint, costs more. A Claude endpoint says which levels a model has in its list, so its button appears once the menu has listed its models, or once you have chosen a level.

Each backend keeps its own level. It counts from your next message, and stays as it is when you change the model. A model without the level you chose works at the next one below that it has, and the button shows that one.

## Asking and editing {#ai-bar-asking}

**Turning it on.** To read and change your project, the side bar’s AI needs the same two switches as any assistant, in [[TeXforge → Settings…]], *AI Assistant*: **Let AI assistants use TeXforge’s MCP server** (on until you turn it off) and **Let an AI assistant connect to the window** (off until you turn it on). With your first message in a project, TeXforge then asks whether the AI may work in it, **Allow** or **Don’t Allow**, one answer for it and for every assistant ([An assistant in the window](#ai-assistant-window)). While it may not, a line above the input says so, with the button that leads on (**Open Settings**, **Allow…** or **Ask Again…**), and it answers from your words alone. While it works in your project, the status bar says **AI side bar connected**, with **Disconnect**, which also forgets your Allow.

Above the input, the side bar says what your message will be about: the file and the line, or what is selected. Type, and press Return; Shift-Return starts a new line. “Here” and “this” mean the selection, or the place of the cursor if nothing is selected: select a sentence and ask for it to be shorter, or put the cursor after a paragraph and ask for the next one. What counts is where they were when you sent the message, also if you type elsewhere while it answers.

The answer shows each thing the model does in a line of its own: the files it reads, the pages it looks at, a piece of LaTeX it tries out, a package’s documentation it looks up, and each edit, with **Show** to go to it. It works with the tools of TeXforge’s MCP server, as an assistant outside does ([What the assistant can do](#ai-assistant-tools)); a model that cannot read pictures works without them, and the answer says so. An edit goes into the editor as if you had typed it, is highlighted for a moment, and the pages follow: one [[Edit → Undo]] takes back one edit. While the input is empty, the keys of [[Edit → Undo]] and [[Edit → Redo]] work from the side bar too; if the last edit was made in a file that is not on screen, the first press only shows that file. An edit is saved when you save the file, or by autosave if you use it.

With **Review an assistant’s edits first** on (Settings, *AI Assistant*), and always in a project you have allowed to run programs ([Programs](#programs)), an edit is shown in the editor as a suggestion, with **Accept**, **Reject** and **Show**, which brings its file to the front and scrolls to it. Nothing changes until you accept. With the side bar’s own rules, **Accept** puts in exactly the new text you see, in place of the text it was suggested for. If that text has changed meanwhile, if you typed a letter or digit straight against it, or if the edit would now add a command that runs a program, nothing changes and a notice says so. With TeXforge’s MCP server’s rules, **Accept** looks only whether the text that goes is still there, so a letter or digit you typed straight against it can run into the new text. A suggestion waits as long as you like. Besides **Accept** and **Reject**, these take it away: a newer one (a notice says so), **New Conversation**, another project, closing its file, its answer being stopped or ending with an error, and the AI no longer being allowed to work in the project. Saving its file under another name does not.

**Stop**, or Escape, ends an answer: nothing more is changed, and a suggestion that waits is taken away. Escape otherwise takes you back to the editor. Closing the side bar, or moving the panel, does not stop an answer that is running. Stop ends it. **New Conversation** starts afresh. Conversations are not kept: they are gone when you close the window or open another project.

**Tools**, under the list [Who answers](#ai-bar-who), says whose rules the tools follow. With the side bar’s own (the default), the model may also read and change a file of the project that is not open, which is opened behind the one on screen; its edits keep your cursor and the spaces around them; and the limits below hold. With TeXforge’s MCP server’s, it works just as another assistant does: it changes only files that are open, puts new text at the cursor where it is at that moment, and only that server’s limits hold ([What it cannot do](#ai-assistant-limits)).

## What it cannot do {#ai-bar-limits}

With the side bar’s own rules:

- **Change a linked file**, one that is a symbolic link or lies in a linked folder. It can read it, unless the link leads out of the project or to a hidden file of it: of what is out there it reads bibliographies (`.bib`) only.
- **Read or change a file whose name, or whose folder’s name, begins with a dot**, such as `.texforge.toml` or `.latexmkrc`, or change a `latexmkrc`: these can decide what a project may run.
- **Add commands that run programs**, such as `\write18`, `\ShellEscape`, a piped `\input` or Lua’s `os.execute`. Type them yourself if you want them. It looks for the usual spellings; whether TeX may run a program at all is still a matter of the [project’s permission](#programs).
- **Open files outside the project**, apart from a bibliography that a link in the project leads to, and files of the TeX installation, such as a package’s, by name. It names files by their paths in the project, and changes text files only (`.tex`, `.bib` and the like). It cannot save, make, rename or delete files, run programs or change settings. Nor does a piece of LaTeX it tries out read what it may not read itself, except files outside the project that you have allowed the project to read (TeXforge asks you about those only while **Files outside a project** is set to **Only those you allow**). Your documents themselves can read hidden files and files outside the project while they are typeset, and what they read and show the model does see: on their pages, in the log, the outline and the citations. For a document from someone you do not trust, set **Files outside a project** to **Only those you allow** in [[TeXforge → Settings…]] ([Files outside the project](#files-outside-the-project)), and do not allow it to run programs: a document that runs programs can copy such a file into the project, where the model can read it ([Programs](#programs)).

## APA 7th {#ai-bar-apa}

While the **APA 7th** switch above the input is on, the model is asked to follow APA Style, 7th edition, in what it writes and changes: citations through the citation commands your document uses, with keys from your `.bib` files, and numbers, statistics, tense, wording, headings and tables. The rules go with each message, and tell the model never to change or round a reported value. The switch is remembered for each project. If you have no use for it, switch off **Show the APA 7th Switch** in the side bar’s part of Settings: the switch is gone, and no rules are sent, whatever a project had saved. Switched on again, each project has its own choice back. Check the model’s work as you would a co-author’s.

## What is sent, and where {#ai-bar-privacy}

Opening the side bar or Settings sends nothing of your documents. With a model server chosen, it asks no server and starts no program.

- **Showing the side bar, or its part of Settings, while Claude Code answers** starts Claude Code, if it is installed, to see whether it is signed in and which models it has, once while TeXforge runs and with no message to a model. A side bar that is open as a project opens waits until the typesetting has begun.
- **Opening the model menu** asks each server that is on for its list of models, and starts Claude Code, if it is on and installed, to see whether it is signed in and, if it has not said yet, which models it has. Nothing of your documents goes.
- **Check** in a backend’s settings does the same for that backend.
- **Sending a message** sends your words; the names of the file on screen, of the other open files and of the main file; the engine and the number of errors; the cursor’s line and column, and the line of the heading above it; the selection; up to 40 lines either side of the cursor, in whatever file is on screen; the APA 7th rules if the switch is on; and the conversation so far. While it answers, the model can ask to read parts of the project’s files and of the TeX installation’s, the list of the project’s files, its headings, labels and citations, the open tabs and the cursor, the errors and warnings, a package’s documentation, and pictures of pages and of the LaTeX it tries out: what it asks for is sent too.
- **While the model may not work in the project**, because a switch is off or you did not allow it, a message sends only your words, the APA 7th rules if the switch is on, and the conversation so far.

A message and what the model reads go to the server of the backend that answers, with its key if you saved one, or, by the Claude Code program, to Anthropic, under your own sign-in and Anthropic’s terms. Claude Code itself tells the model the e-mail address of your account. TeXforge cannot turn that off. With a server on your own computer, nothing leaves the computer. Use the side bar on a project whose contents you are content to send where it says.
