# 27 — The AI side bar

A panel of a side bar, on the right of the window unless it is moved (docs/11 §5 "Panels"). It
knows the file on screen, the cursor and the selection,
answers questions about the project, and edits its files. Its models come from the list of backends
in Settings (§8): servers that speak OpenAI's API (oMLX on this Mac among them), servers that speak
Anthropic's Messages API, and the Claude Code program installed on this computer. A switch makes
the model follow APA Style, 7th edition. The user's page is the help's
"The AI side bar" (`packages/app/src/help/content/13-ai-side-bar.md`). Its tools are those of
TeXforge's MCP server (`23-mcp.md`), which main starts for the window's project; assistants
running outside TeXforge use the same server.

What holds it together:

- The tools reach the open window through the server's own link (docs/23 §8), so the window has
  the text, the cursor and the editor; main talks to the model. Every edit is one undo step.
- Nothing of a document is sent until the user sends a message, and none before he has allowed the
  AI to work in the project. No server is asked and no program is started until the user sends a
  message, opens the model menu or presses Check in Settings, with one exception (§5): while Claude
  Code answers, the side bar or its part of Settings shown starts it once, to name its models.
- The document and the model's words are untrusted. Main checks every argument that comes from a
  window and from a model, and an answer is shown in text nodes only.
- One answer runs at a time in each window. After Stop nothing is edited any more, not even by a
  call that had already begun.

## 1. The parts

| File (under `packages/`) | What it does |
| --- | --- |
| `app/src/shared/ai-api.ts` | What a window and main say to each other (`window.texforge.ai`, the app events `ai` and `ai-access`), and `AI_LIMITS` |
| `app/src/shared/ai-tools.ts` | `OWN_NOTES`: what stands behind a tool's description while the side bar's own rules hold |
| `app/src/main/ai/service.ts` | Main's side: IPC with sender checks, one answer per window, the permission before it, its tool calls, the words of each conversation, the model server's session, quitting |
| `app/src/main/ai/side-bar-tools.ts`, `own-rules.ts` | The tools of each window (§3): one server a window, the permission, what a call gives the model and the side bar; and what may be read while its own rules hold |
| `app/src/main/ai/tool-host.ts` | The tools' server: started, spoken to and ended (docs/23 §9) |
| `app/src/main/ai/backend.ts` | `AiBackend`, what a backend of any kind is to the service |
| `app/src/main/ai/backend-list.ts`, `app/src/shared/ai-backends.ts` | The list of who can answer (§8): read and checked, old settings brought up to date, entries added, changed and removed; and what main, the side bar and Settings all go by: the limits, the names, whether an entry can answer |
| `app/src/main/ai/openai.ts`, `sse.ts` | OpenAI-compatible servers |
| `app/src/main/ai/anthropic.ts` | Claude at an endpoint (§4a) |
| `app/src/main/ai/endpoint.ts`, `app/src/shared/ai-tool-set.ts` | What the two clients of an endpoint share (limits, errors, tool calls, pictures); a tool and its answer |
| `app/src/main/ai/claude-code.ts`, `claude-stream.ts`, `live-mcp.ts` | Claude Code, its output, and its tools' socket |
| `app/src/main/ai/claude-models.ts`, `app/src/shared/ai-effort.ts` | The versions of Claude Code's models: what is read from the program's list, and the rows made of it; the levels of effort |
| `app/src/main/ai/prompt.ts` | What the model is told, and the words of a conversation for a model that has not heard it (`Transcript`) |
| `app/src/main/ai/address.ts`, `key-store.ts`, `omlx.ts` | The server's address, its key, and oMLX's own settings |
| `app/src/renderer/ai/dock.ts` | The bar's place in the window and what it asks of it; made at the first opening |
| `app/src/renderer/ai/conversation.ts`, `side-bar.ts`, `markdown.ts`, `ai.css` | The conversation (no DOM), its view, and the Markdown it shows |
| `app/src/renderer/ai/context.ts`, `own-edits.ts` | The editor's state sent with a message; the side bar's own rules for the editing tools (both without the DOM) |
| `app/src/renderer/assistant-link.ts` | The window's answers to the tools, as for any assistant (docs/23 §8), and the reviews of edits |
| `editor/src/ai-place.ts`, `pane.ts` | Held places, `applyEdit`, the tint of changed lines |

The other changes are small: `main.ts` registers the service and the key store, `menu.ts` has the
item, `shell.ts` makes an `AiDock`, `preload.ts` exposes `ai`, `mcp-mode.ts` has the `--connect`
relay, `settings.ts` and the Settings window have `ai`, and a project's saved view has `ai.style`
(`project-view.json`).

## 2. A message and its answer

1. The window reads the editor at the moment of sending (`context.ts`): the file, the cursor's line
   and column, the selection (up to 20,000 characters), up to 40 lines either side of the cursor
   with `<cursor>` at its place (12,000 characters), the line of the heading above the cursor (§6),
   the open files, the main file, the engine and the number of errors. It holds the places of the
   cursor and the selection under the turn's ID for the editing tools (§3), and sends the message
   with the turn's ID, the conversation's ID and the APA 7th switch.
2. Main checks IDs, types and sizes (`readMessage`), stops the window's running answer, and starts
   a turn of the backend that answers (`ai.backend`, §8). A window has one conversation: a message with a new ID
   makes main forget the one before it, as New Conversation does. Main keeps its words (the
   user's, the answers, a line for each edit that the window makes, and how an answer ended that
   failed or was stopped) and hands them to each turn (§6). With another entry than last
   time, or a server at another origin, the old backend forgets the conversation and the new one is
   told the words, which hold none of the contents of files that the old one was given. Another
   model of the same server keeps that server's history.
3. Before the model is asked, the project's permission: `access(record)`, and if nobody has been
   asked, the question of docs/23 §9 (`consent`). While it is up the answer counts as running,
   Stop ends it, and the answer to the question is kept all the same. Allowed, the turn gets the
   window's tools (§3); else it gets none, and in place of the editor's state one sentence (§6).
   When the permission has gone since the model read the project, the backend forgets the
   conversation first, and only its words are told on, so that no text of the project is sent
   again. The window's `access()` says whether the model may work in the project now, and if not
   why; `allow()` asks again, also after a Don't Allow; the app event `ai-access` follows each
   change.
4. The backend's text comes to the window as `ai` events, joined into at most about 30 a second
   (`Outgoing`); "thinking" is said once until words or a call come. A `note` says something the
   user should know about the answer.
5. A tool call goes to the tools' server (§3), which reaches the window through the original's link
   (docs/23 §8). The window hears `tool` when the call begins and `tool-result` when it is over.
   Main has no time limit of its own. It adds a line to the conversation's words for each edit that
   the window's answer reports, also when Stop had ended the call meanwhile. A suggestion accepted
   after its call was answered that it still waits (§3, the review) is not reported, so it is not
   among the words; the model was told to read the buffer later.
6. The turn ends with `end` (`done`, `stopped` or `limit`) or `error` (words, and a Terminal command
   where one helps).

**Stop** (the button, Escape, New Conversation, another project) aborts the backend's turn and its
calls; a call that was waiting ends with "Stopped by the user." A request of the side bar's
connection that comes when no answer runs is refused with that and reaches no window (docs/23 §9),
and the window withdraws the suggestion of that answer that waits (`assistant-link.ts`
`withdraw`), whoever stopped it, also when an error ends it. Closing the side bar does not stop an
answer that is running. Stop ends it. So do
Disconnect, a withdrawn answer, and turning off MCP support or the connection.

A window that reloads, closes or opens another project has its answer stopped and its
conversations forgotten. Quitting waits (up to 9 seconds, `holdQuit`) until Claude Code's
processes and the tools' servers have ended; the sockets' folders and the working folder are
removed. Conversations are kept in memory only.

## 3. The tools

Every kind of model gets the twenty tools of TeXforge's MCP server (23-mcp.md §4):
`project_info`, `list_files`, `read_file`, `typeset`, `diagnostics`, `page_image`,
`source_to_page`, `page_to_source`, `outline`, `labels`, `citations`, `render_snippet`,
`package_docs`, `list_tabs`, `open_in_app`, `editor_state`, `read_buffer`, `edit_buffer`,
`insert_at_cursor` and `replace_selection`.

**One server a window** (`side-bar-tools.ts`, with `tool-host.ts`; docs/23 §9). Main starts it
for the window's project at the first message that may use it, with a ticket, so that the
question, the review of edits, the status bar's “AI side bar” and Disconnect are the original's
own. It ends when the window closes or shows another project, at Disconnect or a withdrawn
answer, when MCP support or the connection is turned off, 10 minutes after the last answer (its
process takes 200 to 500 MB, and up to 950 once the model has tried out LaTeX), and when TeXforge
quits, which waits for it. The next message
starts another. If it cannot be started, the answer ends with why, and Try Again.

**A call** goes from main to the server, with no time limit of main's (with the review of edits
on, it waits for the user), and Stop aborts it. The model gets the server's answer, pictures
too. The side bar gets a short one (`AiToolResult`): why a call failed or, for the three editing
tools, what became of the edit and the lines of one that was made (long texts of the arguments
are cut for its line).

**The side bar's own rules** (`ai.tools` is `own`, the default) come on top: main checks what a
call reads before it goes on (below), and the window edits by the side bar's rules (further
below), as the notes behind the tools' descriptions say (`OWN_NOTES`). With `mcp` the model works
as any other assistant does. Both offer the same tools, and without the project's permission
(§2) the model gets none.

**Reading** (`own-rules.ts`): every argument that names a file or folder of the project (`path`,
`file`, `folder`, `document`, `lint_file`) is checked. A part that begins with a dot, and a link
that leads to such a part or out of the project (also from inside a linked folder), are refused in
one sentence that says what to do instead. One exception: a `.bib` file that is a link out of the
project, since a bibliography kept in one place for all papers is common, is read by main itself,
in the form of the server's `read_file`; the server follows no link out of the project. The TeX
installation's files (`tex_file`) are read. `read_buffer` without a file and `editor_state` give
text without being told which file, so their answers are looked at when they come.

A refusal is an ordinary result (`ok: false`) with one sentence that says what to do instead, so
that the model can try again. For `read_buffer` and the editing tools a path must be one that
`list_files` gives (a wrong one is answered with similar paths). A name stored in the other Unicode
form (Mac programs keep Korean and accented names decomposed, a model writes them composed) is
found by comparing both composed (NFC), and the call goes on with the listed file's own path, or
with that of a tab opened by the
other form, so that no second buffer of the file comes to be; two files that differ in the form
alone are both named. Refused for editing: a file or folder whose name begins with a
dot (`.texforge.toml` decides what may run), a `latexmkrc`, a file that is not `.tex`, `.bib` or
text, a file reached through a link (where it leads is not known in the window; main refuses such
a name before the call goes on, also for a link that stays in the project: the server follows it
before the window sees the name, and the edit would land in a second buffer), and a change that
adds something that runs programs (`\write18`, `\ShellEscape`, a piped `\input` or `\openin`,
`os.execute`, `io.popen`, expl3's shell commands), counted with comments removed too, so that
uncommenting one is adding it. These are the usual spellings; what the engine may run at all is
the project's shell escape (docs/11 §4).

What TeX reads while it typesets the document is not the tools' doing: by default a document may
read any file the user can (docs/03 "Files outside the project", `outsideFiles: allow`), and an
error message can quote it, which `diagnostics` passes on. That rule stands: what `typeset`,
`diagnostics`, `page_image`, `outline`, `labels` and `citations` tell of the files the document
itself reads, the model sees, hidden or outside too, as the user sees them on the pages; the help
tells the user to set **Files outside a project** to **Only those you allow** for a document he does
not trust. LaTeX that the model tries out is the model's own reading. Under the side bar's own rules
the TeX of `render_snippet`, the document's preamble included, reads only the TeX installation,
TeXforge's own files, of the project what `read_file` gives, and of the files outside the project
only those the user has allowed for it (`outside-grants.json`, as with `outsideFiles: ask`),
whatever the setting says. Any other file is for TeX not there, and a hidden document's preamble is
not used. The server learns whose rules hold from its environment at its start (`serverCommand`),
and gives the snippet's session a view of its own (`mcp/own-reading.ts`, core's
`SessionOptions.outsideAccess`), which asks `own-rules.ts`'s rule about a name of the project
(`main/ai/own-names.ts`). Under TeXforge's MCP server's rules, and for every other assistant,
`render_snippet` reads what the document may (docs/23 §5). Without
the permission to run programs a document cannot put what it read into a file `read_file` gives:
TeX's writes, and its shell escape's, stay in memory (docs/05 §3, docs/10 §6), and the one write
into a project folder, TikZ's figures (`.pdf`, `.dpth`, `.md5`; docs/19 §6), is of kinds it
refuses. A project the user has allowed to run programs runs them with the user's permissions, so
its document can write any file, one of the project included.

**Editing and reading a buffer** (`own-edits.ts`, on the window link's `read`, `edit`, `insert`
and `replace-selection` of the side bar's server; every other request goes the original's way).
`read_buffer` and `edit_buffer` take any text file of the project, open or not: one that is not
open is opened in a tab behind the one on screen, and an edit only once it can be made, so that a
refused one opens nothing (the version does not count for such a file). An edit of several
replacements is made whole or not at all, as one step of Undo. The result is the original's
`{file, outcome, version, unsaved, lines}` with `now_reads`, the changed lines as they now read
with their numbers (8,000 characters at most).

Each replacement's `old` is looked for as the original does (once, or the one that begins on
`line`, carried along when the version has moved on), by Knuth, Morris and Pratt: `indexOf` took
most of a minute for a line of 2 MB and a long text that is not in it. Mac programs keep Korean
and accented letters in pieces (NFD) and a model writes them whole, so a text that is not there as
written is looked for with both sides composed (NFC), in units of a letter with its marks or jamo.
The place is then known in the file's own text, one such place is required as for the exact text,
and only the letters that change are written anew. Where only the white space differs, the refusal
shows the lines to copy.

An edit goes through `TexEditorPane.applyEdit`, which takes a list of changes, each with the text
expected at its place: all are checked before any is made, they are one transaction and one undo
step (`isolateHistory`) with the user event `ai` (not typing, so hard wrap refills nothing), it
goes to the session like any edit, and the changed lines are tinted for 4 seconds. The new text is
also highlighted as the original's edits are, for 2.5 seconds, and scrolled into view when its
file is on screen (`applyOutside`). The side bar's
**Show** goes to them by the version of the text after the edit; once the editor's log has
forgotten that version (it keeps 512, and each key makes one), by the place kept with the edit,
which moves with every change (the last 100 edits of a file). Closing the file's tab drops those
places, and Show then goes to the old line number; after a rename in the meantime it cannot open
the file.

`changes.ts` makes the list from each old text and its new one. The words of the two whole texts
are compared first (a run of letters and digits, or one Chinese or Japanese character; the name of
a LaTeX command is not one), a word that each text has just once counting three times, since it
says best which of several sentences that begin alike stayed. So white space, marks and command
names never outweigh a word. Then, between two words that both have, the names of commands are
compared,
then the marks that end a sentence and the blank lines that end a paragraph (not the stop of an
abbreviation or a number, no mark between brackets), and then all the rest (`diffLines` of
`shared/line-diff.ts`). Where a text is only put in or only
taken away, the same result often comes from several places ('a} \cite{' or '\cite{a} ' taken out
of '\cite{a} \cite{b}'), so the difference is moved to where it begins and ends best: at a
paragraph, else at a line that ends a sentence, at a sentence, at a line broken inside one, at a
word, beside a command. A sentence or command that is added or removed then stays whole. Two
such differences of which one can be moved up to the other are one, where that is cut better. Of
two equal words either the earlier or the later one can be taken as the one that stayed. Both
comparisons are made (not for a long text mostly written anew, which takes time), and where they
differ, the one with fewer changes that run from one sentence into the next, or from inside braces
to outside them, is taken, else the one that takes away and puts in less, else the one cut at
better places. Only inside one difference with text on both sides is what its two texts share at
their ends left out ('recruted' to 'recruited' is the insertion of one letter), and two differences
with nothing but white space between them are one.

What comes out is then refined:

- A footnote put in with more behind it, where the white space behind the footnote is the old
  text's too, is a change of its own (`footnoteApart`): it belongs to the word before it.
- Where a part replaces words of which some are changed and others new ('effect' into 'trust
  effects', another Korean particle), each word found again is a change of its own and each stretch
  between them another (`byWord`), so that places stay beside their word; not where fewer than half
  of the words of the shorter side are found again.
- A text put in, taken away or put in another's place right before the end of a sentence, a table
  row or a BibTeX field, which holds such an end itself, is cut there in two (`keptEnd`), so that
  the old end stays with its sentence ('trust.' into 'trust and loyalty. It was high.').

Past 2,000 differences in the words it compares lines, and past as many lines
it gives one block; a single part that is only added or taken away is exact however long. So the
user's cursor, his selection and the held places in words, commands and sentences
that stay the same stay with them. Where the texts cannot say which of two equal words stayed (a
word doubled, two words swapped), one of them is taken, and a place in text that is moved
elsewhere does not go with it.

**A cursor where text is only put in** follows one rule, the user's cursors and the held places
alike, with `edit_buffer`, `insert_at_cursor` and `replace_selection`: it goes behind the new text
if the change is marked `ahead`, and otherwise stays in front of it. A change is marked where the
cursor stood in front of what follows (in front of a word, no word ending just before it, that the
new text does not run into; or behind a blank or at the start of a line, when the new text ends
with a blank or a line break: a paragraph put in front of one that begins with a quote, `$`, `(`
or `%`), and where the new text is one `\footnote{…}` and nothing else, since what is typed next
does not belong between a word and its footnote. Before a word's new beginning ('trust' to
'distrust') the cursor stays in front of the whole word. The held places have two exceptions
(below).

A file that is not open is opened in a tab behind the one on screen.

**The held places.** When a message is sent, `holdPlace` keeps the selection of the file on
screen in its state (`ai-place.ts`), and a cursor at its end; both move with every change.
`replace_selection` names the first to `applyEdit` as the place its changes fill,
`insert_at_cursor` the second. A filled place is left empty behind the new text, so that a second
insertion follows the first, and a cursor of the user's that stands at the empty place goes behind
the text too, as if he had typed it. The cursor at the end of a selection goes behind what
replaces the selection, and what `replace_selection` adds there, so that `insert_at_cursor` goes
on from the replacement. An `edit_buffer` that adds text at a held cursor leaves it in front (the
rule above). A held selection that an edit replaces, or changes inside, is then what came in its
stead, which `replace_selection` replaces; what an edit only adds at its ends stays outside, so
that the user's selection is replaced and not what was just added. `replace_selection` changes
only what differs between the selected text and its own, as `edit_buffer` does, so a cursor or a
selection of the user's in what stays is left there; a selection of his that is the replaced one,
or takes it in, covers all of the new text afterwards, what was added at its ends too, in the
direction it had.

An edit is also refused, or made to wait, in these cases, each with its sentence for the model:

- `replace_selection` gives the selected text as `expected`: it must be what was selected, white
  space at the ends, the form of letters and the breaks of a hard wrap aside, else the refusal
  says what was selected. With nothing selected it says to use `insert_at_cursor`, and a second
  time "You have already replaced the selection. To change your text, use edit_buffer."; after
  an undo, "The text there has been changed since, so leave those lines as they are and write
  your text in the answer instead." A `file` that is not the held place's is refused, naming the
  one the cursor was in.
- A held selection keeps the text that was selected, and is compared exactly with what stands
  there. What the hard wrap does by itself is no change: where it breaks the selected lines anew
  because the user types elsewhere in the paragraph, or where an undo or a redo changes only
  white space without a blank line in a text the user has not changed, the held text becomes what
  stands there, if it still was as the user had it (`ai-place.ts`; `beforeHardWrap`, `wrap.ts`).
  Once the user has typed over it or into it, deleted it, or changed its white space (code
  indented, a table aligned, a line joined behind a `%`, even where the hard wrap breaks that line
  again, or rewrapped by command), `replace_selection` is refused: "The user has changed the
  selected text since, so leave those lines as they are and write your text in the answer
  instead." (The model is not sent on to
  `edit_buffer`, which could write over the new words.) If only an edit of the side bar's own
  changed it, across an end of the selection, the refusal is "Your own edit has changed the
  selected text since, so read those lines again and use edit_buffer." A held cursor without a
  selection moves with its words; if a change of the side bar's own takes away text on both sides
  of it, its place in the new text would be a guess, and the refusal is "Your own edit has changed
  the text at the cursor since, so read those lines again and use edit_buffer."
- A held cursor whose words somebody else has taken away is refused as well: "The text there has
  been changed since, so leave those lines as they are and write your text in the answer instead."
  That is after a change not the side bar's that takes away text on both sides of it (a file changed
  on disk in two places, a paragraph pasted over; what the hard wrap alone did does not count), and
  after an undo that changes what `insert_at_cursor` has put there, or puts text back at it (more
  than white space without a blank line); a redo does not lift that.
- At the ends of a replaced selection two things are made good and nothing else: where the model's
  text has fewer line breaks there than the selection had (a triple click takes the line break, and
  a model ends no text with one), or no white space where the selection had some, the selection's
  own stands there. Any other difference goes in as the model gives it (two spaces that become one,
  a line break without the indentation that followed it). Nothing is put in front of a text that
  belongs to the word before it, one that begins with a closing mark, bracket or quote, a tie, a
  thin space or a footnote (`, however,`, `~\ref{…}`, `\,kg`), a straight quote only if no letter,
  digit, backslash, `$` or opening bracket follows it, unless the selection began with a blank line,
  or with a line break behind a comment. An empty text stays empty. A text that is then what the
  selection holds would change nothing and is refused: "That text is already there, so go on without
  replacing it.", or, where it differed only in white space that was made good, "Only the white
  space at the ends of the selection differs, and replace_selection keeps that, so use edit_buffer
  to change it."
- `edit_buffer` does not guess: if an `old` begins or ends with a line break and its `new`, not
  empty, does not, it is refused, since two lines would join, and so is an empty `new` for an
  `old` that begins and ends with one: "old begins and ends with a line break, so deleting it
  would join two lines. Leave one of the two line breaks out of old."
- An empty `old` stands for the whole of a file that has no text yet (white space and line ends
  aside), with one replacement only: its `new` becomes the file's text. With `file` naming another
  file than the held one, `insert_at_cursor` and `replace_selection` say to use `edit_buffer`, and
  for a file without text to give an empty `old`; never to leave `file` out.
- What replaces a selection must not bring again the 40 characters directly before or after it, or
  stretches of 30 or more characters from elsewhere in its paragraph that add up to 100. What the
  selection held itself does not count, a run of white space counts as one space, and letters are
  compared composed. The refusal: "The new text repeats what stands around the selection, so give
  only what replaces the selected text." An insertion where nothing was selected is not checked,
  unless `insert_at_cursor` has put text there already: then it must not bring again that, or what
  stands around, and is refused with "The new text repeats what you have already put there. To
  change that, use edit_buffer; call insert_at_cursor again only for further text." With text
  selected, which stays where it is, an insertion that writes it anew is refused: "The new text
  repeats what stands around the place it goes to, so give only the new text. To replace the
  selected text, use replace_selection."
- New text at a cursor is kept from running into its neighbours. Running text begins, white space
  aside, with a letter, a digit, an opening quote or bracket, `$`, or a command for citing, for a
  reference, `\emph`, `\enquote` or `\text…`; a sentence ends with `.`, `!`, `?` or `…`, closing
  quotes and brackets behind it. Directly behind a sentence's end on its line, a text that begins
  with a letter or such a command is refused: "Your text would follow the end of a sentence without
  a space. Begin it with a space to go on in this paragraph, or with a blank line to begin a new
  one." A text that ends a sentence is refused where a letter or a command other than `\footnote`
  stands directly behind the cursor: "The words behind the cursor would follow your text without a
  space. End it with a space, or with a blank line to begin a new paragraph there." Where what
  stands before the cursor is what `insert_at_cursor` has put there, the first of the two says:
  "Your text would follow what you have already put there without a space. To change that, use
  edit_buffer. To go on from it, begin with a space, or with a blank line for a new paragraph." On
  an empty line, or with nothing but white space and a line break selected, running text that ends a
  sentence becomes a paragraph of its own: toward each line directly before or behind it that is
  running text or a comment (TeX takes the line end with a comment, so it keeps no paragraphs
  apart), what is missing of a blank line is added. Anything else (a table, an equation, an item)
  goes in as it is.
- While a macro, a snippet or a script holds a group of steps open, an edit would join its undo
  step, so `applyEdit` gives null: "The editor is carrying out another command, so try again."
- While the user composes a character (Korean input) in a file, an edit of that file waits until the
  composition has ended, at most 5 seconds, and is then refused: "The user is typing there, so try
  again."

**The review** (“Review an assistant's edits first”, or a project allowed to run programs). The
same changes are shown as the original's suggestion (`suggestOutside`), with the notice "The AI
side bar suggests an edit in <file>.", **Accept**, **Reject** and **Show**, which brings the file
to the front and scrolls to the suggestion.

While it waits, under the side bar's own rules, the window holds the whole of what the call is
about (each `old`, the whole selection, the place of an insertion) and the character on each side
of it (`holdStretches` in `own-edits.ts`, `holdStretch` in `pane.ts`). Accept puts in exactly the
new text that was shown, in place of exactly the text it was shown for: the changes are made
afresh from the text as it is then, the side bar's way (one step of Undo, the held place filled),
so that lines the hard wrap has broken anew are no hindrance. Nothing is changed, and a notice
that goes by itself says why, if one of those texts no longer reads as it did (one changed and put
back does, as long as the characters beside it stayed), if the words around an insertion's place
were taken away, if something was typed at an end that a word or a number of the old or new text
runs into, if a file that an empty `old` was to fill has text now, or if the new text would now make
a command that runs programs. While a syllable is composed the suggestion stays for another try. The
held place of an insertion stays in front of what is typed at it, as without a review. Under `mcp`,
as for any other assistant, Accept is the original's (`outsideEditSpec`): each change is made if the
text it takes out is still there, so that a letter typed straight against it can run into the new
text.

After Accept or Reject with a key or by VoiceOver the keyboard is in the editor, since the button
that had it is gone; a click leaves it where it is (`keepsKeyboard` in `notices.ts`): the user may
be writing in the side bar.

The suggestion goes with Accept, Reject, a newer one (a notice says whose place it took), a new
conversation and another project
(`withdraw`); when its answer is stopped, by whomever, or ends with an error (`withdraw(turn)`);
when the AI may not work in the project any more (the event `ai-access`); and when its file is
closed (`tabsChanged`; the model hears "withdrawn: the user closed the file"). Save As and a
rename move it. The end of the tools' server does not take it away: Accept needs none. After 300
seconds (or the request's time) the call is answered that it still waits, and the suggestion
stays.

A tool answers in words and pictures (`AiToolAnswer`, `shared/ai-tool-set.ts`); `page_image` and
`render_snippet` answer with pictures. The two clients that speak to an endpoint (§4, §4a) get
the tools with each turn (`AiTurn.tools`, none while the AI may not work in the project), name
them to the model and check every call against the tool's schema. Claude Code gets the pictures
as MCP pictures (§5). A picture from a tool goes to an endpoint like this:

- Claude's API takes it in the tool's result. OpenAI's takes only words there, so the result says
  that the picture follows, and one message of the user, after all the results of that round, holds
  the pictures as data URLs, each named by its tool.
- A picture of more than 5 MB as base64, or of a kind other than PNG, JPEG, GIF and WebP, is not
  sent; the model reads why in its place.
- A model that reads no pictures gets, in a picture's place, "A picture was here, but this model
  cannot see pictures: use the tools that answer in words.", and the user gets one note in a
  conversation (`onNote`, the `note` event, shown in the side bar): "This model does not read
  pictures, so it works without them." This is known beforehand where the server says so
  (Claude's list of models; oMLX's type `llm`, and with oMLX on the list is asked before a model's
  first picture if it has not been). Else it is found out: a request with a new picture that the
  server refuses (400, 415, 422, or words about pictures; not for the length of the conversation)
  is made again without the newest ones. If that goes through and no picture is left in it, the
  model at that address gets none as long as TeXforge runs.
- In the history a picture counts as 6,000 characters. It stays for the turn in which it came; when
  the next message comes, a sentence takes its place: "A picture was here; it is not kept. Call the
  tool again to see it."

## 4. OpenAI-compatible servers

- **The address** (`address.ts`): `https` anywhere; `http` only to this Mac, private networks,
  `.local`, Tailscale (`100.64/10`, `.ts.net`). A pasted `…/chat/completions` or `…/models` is cut
  back, and `/v1` is added to a bare origin. User names, queries and fragments are refused.
- **Address and key** of the oMLX entry (§8) come from oMLX's `~/.omlx/settings.json`
  (`omlx.ts`), those of an OpenAI endpoint from the entry's `address` and the key store, read anew
  for each message. The oMLX entry has no rows for them in Settings, so the errors that would send
  the user there say "oMLX does not answer. Is it running?", "oMLX refused the key from its own
  settings." and "oMLX sent no list of models."
- **The session:** requests go through an in-memory session of its own (`texforge-ai`), without
  cookies, whose `webRequest` lock allows the origins of the answers now running and of the request
  being made, and nothing else. Chromium's network stack, not Node's `fetch`, which gives up after
  300 seconds without data, and a local model can take longer to begin. Redirects are refused.
  Each request has an abort signal of its own, aborted when TeXforge is done with it, because
  `net.fetch` ends a request only through its signal.
- **The protocol:** `GET /models` (5 seconds), with oMLX's `/models/status` for the loaded ones
  and the kind of each (an `llm` reads no pictures, §3); of a list that names no kinds, as
  OpenAI's own, the names that say a model does not chat (embeddings, speech, pictures and the
  like) are left out. An endpoint without the list (404) is not ready, and the model menu offers
  the model that Settings name for it. `POST /chat/completions`, streamed, `max_tokens` 16,384; a
  server that refuses `max_tokens` and names `max_completion_tokens`, as OpenAI's newer models
  do, is asked again with that, and so is that address and model from then on. The calls of a
  reply are run and the model asked again, at most 25 rounds. A piece of a call with another ID
  than the call of its number begins a new call, because some servers number every call 0.
  `maxLength` is left out of the schemas sent, because llama.cpp makes a grammar of a long one and
  then refuses it; the arguments are still checked against the whole schema.
- **Limits:** an answer of more than 4 million characters, its thinking and the arguments of its
  tools among them, is ended ("The answer was too long, so TeXforge ended it."), and a reply of
  more than 64 tool calls is refused ("The model called too many tools at once."). One event of
  the stream may have 8 MB. Of an error's body 64 KB are read, and of a list of models 4 MB.
- **The history** is kept in main, for one server: at another origin it begins anew, with the words
  so far (§6). Above 400,000 characters the oldest turns are dropped, down to 300,000 (a server
  keeps what it has read only while the front of a request is the same, so the front must not move
  with every message; the last exchange stays, though, as long as it and the new message are not
  over the limit by themselves), and what is left then begins with the line
  "[The beginning of this conversation was left out.]". Every turn
  in it ends with words of the assistant, because some templates refuse roles that do not alternate.
  Where the model did not end with some, the history alone (not the window) gets them: after Stop
  "Stopped by the user.", after a limit "The answer was cut off at its limit.", after a failure or an
  answer without a word or a call "The answer failed.", else "Done.". A message sent with the APA 7th switch off
  takes the blocks out of the earlier messages too; while the switch stays on, the history is sent as
  before, so that the server can reuse what it has read.
- A server's own error words are shown (300 characters at most) with the key taken out.

## 4a. Claude at an endpoint

`anthropic.ts` speaks Anthropic's Messages API, at Anthropic's own address
(`https://api.anthropic.com`, used while the address is empty) or at a gateway's. A Claude
endpoint of Settings' list (§8) uses it. What it answers is billed as API use, to the account of
the key and not to a Claude plan, so beside Anthropic's own host the model menu, the favorites and
the line under the model button say "billed as API use". It keeps the promises of the client above: nothing is sent before a
message or a check, no message to the user holds the key, redirects are refused, one answer runs
at a time, Stop ends the request at once and leaves a history that is still valid, and the limits
are the same. What the two share is in `endpoint.ts`.

- **The address** is checked as any server's is (`address.ts`), and may end in `/v1` or
  `/v1/messages`. Requests carry `x-api-key` and `anthropic-version: 2026-10-21`; to any address
  but Anthropic's the key goes in `Authorization: Bearer` too, because gateways ask for it there.
  Anthropic's own needs a key.
- **The models** are those of `GET /v1/models`, in its order and with its names, over as many pages
  as it has, up to 200. Its capabilities say which levels of effort a model takes and whether it
  reads pictures. A server without the list (404) is ready only if a model is named. A name that
  the list does not have, such as an alias, is asked for by itself (`/v1/models/{id}`) before its
  first message.
- **A request** is `POST /v1/messages`, streamed. `max_tokens` is what the list says the model can
  write, but at most 64,000, and 16,384 where nothing is known. Thinking is adaptive where the model
  takes that, else it gets a budget (4,096 tokens, or half of `max_tokens` if that is less, and no
  budget under 1,024), else none; the user sees only that it thinks. Effort goes as
  `output_config.effort`, only when a level is chosen; a level the model does not take becomes the
  next lower one it takes.
- **Prompt caching**, because each token is paid for: the system prompt has a mark, which takes in
  the tools before it, and so have the message that began the turn before and the last message. A
  further round of tools then reads what came before from the cache.
- **Thinking blocks** go back unchanged with the results of their tools, because the server checks
  their signature against all that came before them. When a turn is over its thinking is taken
  out, as later turns change what it was signed over (pictures, the style's rules, the history's
  beginning). While a turn that has thought is running, the history is not cut.
- **Stop reasons:** a reply that stopped for `tool_use` has its calls run (a call of a reply that
  stopped for anything else is not run). `max_tokens`, `model_context_window_exceeded` and
  `server_timeout` end the answer at its limit; a `pause_turn` reply goes back as it is. After a
  `refusal` the whole turn leaves the history, as Anthropic's documentation has it: "Claude
  declined to answer this, so the message was left out of what it remembers."
  `schema_enforcement_failed` runs nothing: "The model's tool call did not fit the tool, so nothing
  was run." Any other reason ends the answer.
- **Errors** are one sentence. A request refused as overloaded or for its rate, before anything of
  the answer has come, is tried again twice, after the time the server names (at most 30 seconds),
  else after 1 and then 4 seconds; Stop ends that wait. A spending limit and `x-should-retry: false`
  are not tried again.

## 5. Claude Code

- **The program:** the Claude Code entry's `path` (§8), else `claude` in `PATH` (passing over
  folders that lie in an open project), `~/.local/bin`, `/opt/homebrew/bin` or `/usr/local/bin`.
  Its `--help` must list every option used ("too old": `claude update`), and `claude auth status`
  must say signed in with a Claude plan (`claude auth login`). Signing in happens in Terminal:
  TeXforge offers no login and reads and keeps no token.
- **Only the plan, never an API key:** TeXforge accepts only a sign-in of which it knows that it is
  a Claude plan, and refuses everything else before anything is sent. Claude Code would take a key
  or another provider before the plan, with `-p` without asking, so no start of the program
  (`--help`, `auth status`, a conversation) gets a variable of TeXforge's environment whose name
  begins with `ANTHROPIC_` or `CLAUDE_CODE_USE_`; `CLAUDE_CODE_OAUTH_TOKEN` and `CLAUDE_CONFIG_DIR`
  pass. `auth status` is asked before every message (0.15 s), as a process runs for hours and a
  sign-in can change meanwhile. It must say `loggedIn` with `authMethod` `claude.ai`, or
  `oauth_token` where the program gets a `CLAUDE_CODE_OAUTH_TOKEN` that is not empty (a token of
  `claude setup-token`); `apiKeySource` must be missing, null or `none`, and `apiProvider` missing,
  null or `firstParty`. So a sign-in with the Console is refused (one without a key, a profile,
  is reported as `oauth_token` too), as are a key, a key helper and another provider: the process
  of the conversation is ended and nothing is sent. An answer that does not say whether it is
  signed in is an error of the program, not "signed out". The first line of an answer names
  `apiKeySource` too, and anything but `none` ends the process. The user reads "Claude Code is not
  signed in with a Claude plan. …", with `claude auth login`.
- **Usage credits** are billed at API rates, and Claude Code goes on with them without asking once
  a limit is reached, if the account has them turned on (claude.ai, Settings > Usage). A
  `rate_limit_event` line with `isUsingOverage` ends the process at once; edits already made stay,
  each to be undone.
- **The plan's limits:** the same lines come with the answers. With status `allowed_warning` the
  window gets an `AiEvent` of its own (`limit`), also after a Stop; main passes on only what is
  sound of it (`claude-stream.ts`). The side bar shows it above the input (`limitText`) until an
  answer brings another status, a server answers instead, or the limit starts again. A limit that
  is reached comes as an error in the program's own words.
- **The account's e-mail address:** Claude Code tells the model itself; no option turns this off.
- **Its `PATH`:** every start gets first the folder the program was found in, then the folders of
  `PATH` that are absolute and lie in no open project. Installed with npm, `claude` begins with
  `#!/usr/bin/env node`, and opened from the Finder, TeXforge has only the system's folders in
  `PATH`; a project's folder there could offer a `node` of its own.
- **The models and their versions** (`claude-models.ts`): the program lists its models in its
  answer to one line on its standard input, `{"type":"control_request","request_id":"1",
  "request":{"subtype":"initialize"}}`, with no message to a model and so at no cost. It is started
  for that alone with the options that keep a conversation closed (`MODEL_ARGS`: `--restricted`,
  `--strict-mcp-config` with no servers, `--tools ''`, no session kept) and the environment of
  `auth status`, only after a check has found a plan sign-in, and never for a message. The check
  is the model menu's, Settings' **Check** or the **quiet look**: the side bar asks for it
  (`ai:look`, `AiDock`) when it is seen (its panel in front, in a side bar that is shown) and
  Claude Code answers, and main does the same while the Settings window shows its AI Side Bar part
  (`settings-window.ts`: the part shown, or a setting changed while it is). Main looks only while
  the entry that answers is Claude Code (`service.ts` `look`), once for each program while the app
  runs, also if it finds no plan sign-in, and says nothing; the menu and Check say why. A side bar
  open as a project opens asks only after the window has asked for its first typesetting, so that
  the start is not slower. The check waits for the list, so that the rows come once, with all
  versions. A program (path, size and change time of the file) is asked once while the app runs.
  One that answers with an error or without models, or not within 5 s, is ended and leaves the
  plain names, without a message; the next check asks it again.
- **That answer also names the account**, with its e-mail address and organization. Of each model
  `readModelList` takes the value `--model` takes, the model it stands for, its name and its levels
  of effort, each checked for its form and length; nothing else of the answer is kept, logged or
  sent to a window, and the program's error output is not read. The tests' stand-in puts a marker in
  the account and the descriptions, which must appear nowhere.
- **The rows** (`claudeRows`): Claude Code's choice, with the version of what it stands for, then
  every version of Fable, Opus and Sonnet in the list, the newest first (by the version in the full
  name, so that 5.10 is after 5.9). A version is saved by its full name, `claude-opus-5-5`, and so
  stays: short names move with the program (`opus`, `sonnet`), or behind it (2.1.310 has Fable 5.2,
  and `fable` is 5.1 there). Haiku is not offered. The model in the settings is never changed: a
  short name takes the row of the model it stands for, one that has no row gets its own, at the end,
  and no two rows name one model. Before the list is there the rows have their family's name alone.
  No version is written down in the code. Main works the rows out (`knownRows`) for the windows'
  settings (the Claude Code entry's `models`) and the Settings window; when a list comes, the
  windows get the app event `claude-models`.
- **Effort** (`shared/ai-effort.ts`): `ai.efforts`, by entry, none for the model's own level, or
  `low`, `medium`, `high`, `xhigh`, `max`, given to the program as `--effort`. A model takes the
  levels its entry in the list names (`supportedEffortLevels`); while they are not known all are
  offered, and a model with none has no button. The level is kept when the model is changed: a
  model that does not take it works at the next one below that it takes, as Claude Code does it,
  and the button and Settings show that one (`effortInForce`). The program takes
  `CLAUDE_CODE_EFFORT_LEVEL` before `--effort`, so a conversation's process does not get that
  variable when a level is chosen here.
- **A process per conversation**, and so one per window at most: `claude -p` with JSON lines in and
  out, in `texforge-claude-<process number>` in the temporary folder: each TeXforge that runs has
  its own, and removes it as it quits, so that none takes another's away. It is empty, and it lies
  outside the home folder, so that no `AGENTS.md` above it is read; `CLAUDE_CODE_DISABLE_CLAUDE_MDS`
  and `CLAUDE_CODE_DISABLE_AUTO_MEMORY` keep out the user's own instructions. On Linux the temporary
  folder is the shared `/tmp`, where another account can put a file above the working folder; this
  is left as it is. `--restricted`, `--strict-mcp-config`, `--tools ''` (no tools of its own) with
  only the tools of the answer allowed (`--allowedTools`; with none, no MCP server at all),
  `--no-session-persistence`, TeXforge's system prompt (`claudeArgs`). It ends after 10 idle
  minutes. A new process is first told the conversation so far (§6). A message also gets a new
  process after a Stop, if another model or effort is chosen or Settings names another program, if
  its list of tools is another (permission given or gone, `ai.tools` changed), or if it goes
  without the APA 7th block to a process that was told it.
- **`@` in a message:** `CLAUDE_CODE_DISABLE_FILE_MENTIONS=1` keeps an `@path`, which may be the
  document's own text, from attaching that file. The variable needs Claude Code 2.1.299; an older
  one still leaves out files from outside the working folder, because it runs with `--restricted`.
- **Limits:** `--help` and `auth status` may write 1 MB each, then they are ended and count as
  failed. An answer of more than 4 million characters, its thinking and the arguments of its tools
  among them, or a line of more than 16 MB, ends the process ("The answer was too long, so TeXforge
  ended it."); the next message starts a new one.
- **Stop:** SIGINT; SIGTERM after 2 seconds without a result, and SIGKILL 5 seconds after that.
  Claude Code ends soon after an interrupted answer (0.4 s after its result line in a trial), so
  that process gets no further message: the next one starts another.
- **The tools:** `live-mcp.ts` listens on a Unix socket in a new folder that only the user can
  read, takes one connection, serves the tools of the answer with `mcp/server.ts`, and passes each
  call to main (§3). It removes the folder as soon as that connection has come, so that none is left
  behind however the link, Claude Code or TeXforge ends. Results may be up to 500,000 characters,
  so that Claude Code does not put a long one into a file it cannot read. Claude Code is not given
  `texforge-mcp` to start itself, with `ai.tools` `mcp` neither: main runs the server and passes
  it on, because only so does the side bar see each call; the server is the same.
- **Long calls and pictures:** an edit can wait for the user's review (the server's `timeout_seconds`,
  up to 10 minutes), and a page's picture is large. The server's entry in the MCP configuration has
  `timeout` 30 minutes, so that neither an `MCP_TOOL_TIMEOUT` nor an idle limit of the user's cuts
  a call short; a conversation's process gets `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0`, so that no
  call moves to the background, and `MAX_MCP_OUTPUT_TOKENS=200000`, since pictures count against
  that limit (the default is 25,000). Claude Code cuts the description of a tool loaded at the
  start after 4,096 characters; all of TeXforge's, notes included, are shorter.
- **The link** is what the MCP configuration names, a program that passes lines between its standard
  streams and the socket and sends nothing of its own (`linkToWindow` in `live-mcp.ts`). On a Mac it
  is `/usr/bin/nc -U <socket>`, with no variables of TeXforge's: it starts in a few milliseconds,
  makes no folder, and macOS does not take it for an application, so no icon shows in the Dock.
  `test/ai-live-mcp.test.ts` runs the real one. It ends, with 0, when either side closes, and with
  1, saying nothing, when the socket is not there; Claude Code then reports that the server failed,
  and the user reads "Claude Code could not start TeXforge's tools."
- **Elsewhere,** and on a Mac where `/usr/bin/nc` is missing or cannot be run, the link is
  TeXforge's own binary with `TEXFORGE_MCP=1` and `--connect <socket>` (docs/23 §1). It quits a
  moment (200 ms) after Chromium is ready: quit at once, Chromium writes its "Local State" back into
  the folder of its own that the link has just removed. Claude Code in print mode ends a server of
  its own with SIGINT, SIGTERM 100 ms later and SIGKILL 400 ms after that; Electron takes each of
  the first two for a wish to quit, which would leave the folder behind, so the link holds the quit
  back (`before-quit`) and leaves by the same way. On a Mac it is, for under a tenth of a second at
  its start, an application with an icon in the Dock, until its main script has run.

## 6. What the model is told

The system prompt (`prompt.ts`) is the same for every kind, and the same for every message, so
that it can be cached: it says how to edit with the tools, how to check a result, and that nothing
is saved. In front of each message goes an `<editor>` block with what §2 reads, or, without the
project's permission, one sentence that the model may not see or change the project (§2); a
selection is announced as "selected: only the text in
`<selection>`, in line 26" (or "from line 3 to line 5"), and the system prompt says that only that
text is meant, so that a model does not rewrite the whole line or paragraph. While the APA 7th
switch is on, a `<style name="APA 7th">` block follows, with each message, and nothing about style
goes otherwise (§4, §5).

After the cursor's place the block names the heading above it: "under the heading
`\section{Method}\label{sec:method}`". That is a line of the source as it stands in the buffer,
without white space at its ends and at most 200 characters. The outline of the last typesetting
gives only its number (`sectionAbove`: the last heading of the same file at or above the cursor's
line); if no sectioning command stands on that line any more, no heading is named. The outline's
titles are never sent: they are what TeX wrote, so a document can put into them whatever it
reads, from outside the project too.

A model that has not heard the conversation (a new process of Claude Code, another entry's model
after a switch, or a server at another address) gets an `<earlier>` block in front of the message:
the user's words, the answers, a line for each edit, and "The answer failed." or "Stopped by the
user." after an answer that failed, ended without a word or a call, or was stopped; at most 60,000
characters, the newest. It begins at the start of a message; if anything was left out, its first
line is "[The beginning of this conversation was left out.]". In the document's text and file names,
a `<` that would open or close one of the blocks' tags (`<editor>`, `<selection>`, `<lines>`,
`<style>`, `<earlier>`) is written `&lt;`; in the words of the conversation only that of
`<earlier>` is.

## 7. In the window

- **View → AI Side Bar** (⌃⇧⌘I on a Mac, since ⌃⌘I is Insert → `\item`; Ctrl+Alt+Shift+I
  elsewhere), checked while the bar is seen, off without a project. It switches the bar on and
  brings it to the front with the cursor in its input, or, when it is in front, switches it off.
- The bar is the AI panel of a side bar, made at its first showing: on the right at first, with
  its own tab, and moved like any panel (docs/11 §5 "Panels"); moving it keeps the conversation,
  a running answer, the input's text and the place in the conversation, and closes an open model
  menu. Its side bar's edge is dragged (arrow keys move it by 10; a double click gives the usual
  width back); the right side bar is 240 to 700 px (`ui.aiBarWidth`), a left one with the AI
  panel at least 240 px, never more than half the window. `ui.aiBar` in `settings.json` says
  whether it is on.
- The model menu lists the favorites, then a group for each entry of Settings' list (§8) that is
  on, in the list's order (`shared/ai-backends.ts`, `groupName`): Claude Code's models under
  "Runs the Claude Code program", its own choice as "Claude Code’s choice", each with its version
  (§5); oMLX's under "oMLX" with "On this Mac" beside; an endpoint's under the user's name for it
  with its host beside, or under its host alone; beside Anthropic's own host stands "billed as API
  use". A server's rows have the loaded models first, and its list can be long. Each entry is
  asked on its own as the menu opens, and a group waits for those above it, 1.5 s at most in all
  (`ModelMenu`), so that their rows do not push it away from the pointer. A model of any group can
  be chosen at any message (§2). Rows that get other names while the menu is open are filled anew,
  so that nothing jumps and the keyboard stays on the model it was on. A group that is not ready
  says why, with its command, **Copy Command** and **Check Again**. An OpenAI endpoint without an
  address has no group. While nobody answers, the button says "Choose a Model", and Return in the
  input opens the menu.
  Beside the button, while Claude Code answers, or a Claude endpoint whose model takes levels,
  stands that of its effort ("Effort: Default", in a narrow bar the level alone), with a menu of
  the levels the model takes. Under them stands where the text goes: "On this Mac", the server's
  host (Anthropic's own with "billed as API use"), or "Anthropic, through Claude Code". A long
  model name is cut on the button, whose title has it whole; one of Claude Code's, which ends in
  the version, takes the line when the others do not fit beside it. The menu's rows arrive after
  it opens and the button may stand low, so this popover is placed again whenever its size changes
  (`renderer/popover.ts`, `fillsLater`): below the button if it fits, else on the side with more
  room, no higher than that room, so that it scrolls. After a star is clicked, a new placing keeps the
  keyboard's row in view only if it was: the menu does not go back to it from where the user has
  scrolled. The toolbar's popovers are placed once, as before.
- **Favorites** (`shared/ai-favorites.ts`, `ai.favorites`). Every model's row in the menu has a star
  at its right end, an item of its own (a `menuitemcheckbox`, "Add Opus 5.5 to Favorites" or
  "Remove …"), and the favorite models stand in a group of their own, "Favorites", at the top of the
  menu, in the order they were added; without one there is no group. A click on a star changes the
  list and nothing else: no model is chosen and the menu stays open. A row there shows the name its
  own group shows and where it runs (the entry's name, with "billed as API use" beside Anthropic's
  own host), and choosing it does what choosing that row does (`favoriteRows` in
  `renderer/ai/conversation.ts`).
  - The group is there as soon as the menu opens, with the names saved with the favorites, and
    its rows do not move as the lists come in: where the menu opens above its button and grows
    upward, it takes its whole height at once (`keepTop`), so that with few models there is room
    left under them.
  - A favorite whose entry is off, has no address or is not ready, or whose list is without it,
    stays, dim, and says why in its title; choosing it does nothing, and its star takes it out.
    Those of an entry that is removed from the list go with it.
  - Claude Code's own choice is saved without a version, another model by its full name once the
    program has listed it, and found by any name the program has for it (a row's `names`): the row
    of the model in use may have the short one (`opus`).
  - A star clicked in a group below leaves its row where it is: the menu scrolls by as much as the
    group above has grown or shrunk, as far as it can. All stars lie in one column, so where it
    cannot, a second click meets a star, never a model.
  - With the keyboard, Up and Down go from row to row, Right goes to a row's star and Left back,
    and Return and Space on a star do what a click does. Opened with the keyboard, the menu stands
    on the model in use, in Favorites if it is there. The effort is no part of a favorite.
- Return sends, Shift-Return starts a line, Escape closes the menu, else stops a running answer,
  else goes to the editor. A menu opened with the mouse, as the toolbar's, leaves the keyboard
  where it was: Escape closes it while that is in the bar.
- In the bar, with the input empty and nothing being composed, ⌘Z and ⇧⌘Z (Ctrl elsewhere) go to the
  editor as if the keyboard were there, and the keyboard stays in the bar. If the conversation's
  last edit was made in a file that is not on screen, that press only shows the file; if that file
  cannot be shown any more, for example because it was renamed, the press does nothing.
- "Thinking…" counts the seconds after 5 ("Thinking… 12 s"); VoiceOver does not hear them. It is
  not shown while an edit waits for the user's Accept or Reject.
- An answer is shown as far as `markdown.ts` reads it (paragraphs, headings, lists, tables, bold,
  italics, code, code blocks with Copy): no HTML and no links. A table wider than the bar scrolls
  sideways in a box of its own, which the keyboard can reach and VoiceOver can name; the bar itself
  never scrolls sideways.
- In a colour theme the bar's text takes the editor's foreground or the side bar's own, whichever
  reads better on the side bar (`--text-side`, `shared/color-theme.ts`).
- The APA 7th switch is kept for each project, off in a new one, as `ai.style` of the project's view
  (`SessionView`, `project-view.json`). With `ai.apa7Switch` off (§8) it is hidden and no style is
  sent, whatever a project had saved; on again, each project has its own choice back.
- **The line about access** (`accessLine` in `conversation.ts`): above the input, where the line
  about a limit of the plan stands, while the model may not work in the project: main's words and
  one button, **Open Settings** (at AI Assistant) where MCP support or the connection is off,
  **Allow…** before anyone was asked, **Ask Again…** after Don't Allow, none where it is not
  possible. It follows the app event `ai-access`, is said to VoiceOver as it comes, and takes at
  most four lines in a bar of 260 px. In a low panel it gives way, and scrolls, after the model's
  line and before the input and Send (`ai.css`). The empty conversation promises reading and
  editing only while the model may.
- **A tool call** is one line (`toolLine`), in plain words for each of the server's tools: while it
  runs, when it is done, when it failed (the reason as its title) and when Stop ended it. An edit
  says its lines, with **Show**; one that was rejected, replaced or withdrawn says so; one that was
  still waiting when the answer went on says "Suggested an edit in <file>",
  and while its review is up the line is "Waiting for you to accept or reject an edit in <file>".
  Main carries the calls out; the window only shows them. A `note` of main's stands in the answer
  as a dim line, once.
- The status bar's line and **Disconnect** are the original's (docs/23 §8): "AI side bar
  connected", its title "The AI side bar is connected to this window: …", and with another
  assistant connected both are counted.

## 8. Settings and keys

`ai` in `settings.json` holds the list of backends and the choices for them:

- `backends`, at most 20 entries `{id, kind, on, name, address, omlx, path}` (`AiBackendEntry`):
  `kind` is `claude-code`, `openai` or `claude`; an empty `name` is worked out from the entry;
  an empty `address` is Anthropic's own for a Claude endpoint and none yet for an OpenAI one;
  `omlx` marks the OpenAI entry that takes its address and key from oMLX's settings; `path` is
  Claude Code's program. Claude Code is there once (ID `claude-code`) and oMLX once (`omlx`, or
  `openai` in a file upgraded from before the list); others are `openai-1`, `claude-1` and so on,
  the lowest free number. A new user has Claude Code, on, and oMLX, off.
- `backend`, the ID of the entry that answers, or '' for nobody (a new user, until a model is
  chosen). Nobody answers either where its entry is gone, off, without an address or without a
  model where it needs one (`hasModel`, `shared/ai-backends.ts`, which the side bar's button and
  Settings' **In use** mark go by). While nobody does, a model chosen in Settings makes its entry
  the one that answers, if it is on (`setEntry`); afterwards it changes that model only.
- `models` and `efforts`, by entry ID; `favorites`; `tools` (`own` or `mcp`); and `apa7Switch`,
  true at first.

`main/ai/backend-list.ts` checks each entry as the file is read (`readEntry`): one with a wrong ID,
kind or address is left out and reported, the others are kept; another wrong field has its
default. `upgradeAi` makes the list from a file without `backends` (`omlx`, `address`, `model`,
`claudeModel`, `claudeEffort`, `claudePath`): Claude Code, on, with its path; then the server set
up before, on, with the ID `openai`, so that favorites and conversations keep it, else the
ready-made oMLX, off. Models, effort, who answers and favorites stay what they were. The old
fields are not written any more.

A window's settings patch can change `backend`, `models`, `efforts` and `favorites` only, for IDs
of the list (`mergeChoices`); where the text goes and which program runs change in the Settings
window (its **AI Side Bar** part) or in the file. A window is told `backends` as `{id, kind, name,
where, models}`, only the entries that are on and have somewhere to go (`backendViews`), and no
address, path or key; a favorite of an entry that is on and has no address is marked `noAddress`,
for the menu to say so.

`service.ts` makes a backend for each entry at its first use (`backendOf`) and throws it away when
the entry goes, is switched off or sends elsewhere, or its key changes; a message to another entry
than the last one is told the conversation so far (§6). Keys are in `ai-keys.json` beside
`settings.json` (mode 0600), encrypted with Electron's `safeStorage` (on a Mac with a secret in the
Keychain, which macOS may ask about), by the server's address, Anthropic's own for a Claude
endpoint without one; they never go to a window or a log. On Linux without a keyring
(safeStorage's `basic_text`, a password every copy of Chromium knows) no key is saved. Headless,
the store stays in memory, so that no test touches the Keychain.

`favorites` is a list of `{backend, model, label}`, at most 50 and empty at first: `backend` an
entry's ID, `model` as its kind takes it ('' for Claude Code's own choice), `label` the name shown
until the list is there. It is checked entry by entry (`readFavorites`): a wrong one, a second one
for the same model, or one of no entry of the list is left out and reported, the others are kept.
It is changed as a whole, and a window shows its own list until main has answered its last write of
it, so that stars clicked quickly lose none.

The Settings window's part (`settings/ai-part.ts`, without a page `ai-model.ts`) has the list **Who
answers**, a row per entry with its switch and a button that unfolds its settings, one at a time;
**Add** (Claude Code and oMLX only while they are not listed, two kinds of endpoint); **Remove**,
which main asks about first, naming what goes with the entry (its key, if no other entry uses that
address, and its favorites); and below, **Tools** and **Show the APA 7th Switch**. Text still being
typed in Name, Address, Model or Program's path is taken when the window closes or TeXforge quits (a
quit waits, at most 2 seconds, until `settings.json` is written: `holdQuit` in `main.ts`); the
result of a Check scrolls into view; Check comes before Copy Command in the order of Tab; and Remove
of a key is off while the address is refused. A check of an entry that is off is asked of a backend
made for it alone and thrown away.

## 9. Tests

- Unit (`packages/app/test/`): `ai-service`, `ai-openai`, `ai-anthropic` (against a stand-in server
  whose events are the documentation's), `ai-sse`, `ai-claude` (with the stand-in
  program `fixtures/fake-claude.mjs`, whose header lists its switches), `ai-claude-models`,
  `ai-favorites`, `ai-backends`, `ai-live-mcp`, `ai-tool-host`, `ai-side-bar-tools`, `ai-own-rules`,
  `ai-own-edits`, `ai-own-review` (the window link's review), `ai-changes`, `ai-places`,
  `ai-conversation`, `ai-context`, `ai-prompt`, `ai-markdown`, `ai-address`, `ai-omlx`,
  `ai-key-store`, `ai-settings-page`, `ai-settings-window`, and `ai` in `settings` and
  `settings-form`; `packages/editor/test/ai-edit.test.ts`.
- `npm run e2e:ai -w @texforge/app`: the app headless with a small server and the stand-in
  program, which starts the link the app names (nc on a Mac). Nothing leaves the Mac and the real
  `claude` is never started. `test/smoke/ai-tools.e2e.ts` covers the tools in the running app, the
  real tools' server and all: off as after an update, the permission, Disconnect, the review,
  pictures to a model that reads them and to one that does not, a file that is not open, a Korean
  syllable, one ⌘Z for a whole edit, the side bar's own rules beside `mcp`, and no process left.
  `test/smoke/ai-kinds.e2e.ts` runs each kind of backend with the tools under both choices of them,
  and without the permission.
  `ai.e2e.ts` covers among other things ⌘Z pressed in the bar, an edit that comes
  while a Korean syllable is being composed, words typed over the selection while the model works, a
  server's redirect, and text still being typed in Settings when its window closes or TeXforge
  quits; and of the favorites, the stars and the group, a new start, a server that has stopped, the
  keyboard, a long menu under the pointer, a menu above its button and two windows. With
  `TEXFORGE_AI_PICTURES=<dir>` it takes pictures of the bar instead, and with
  `TEXFORGE_AI_PICTURES_THEME=<.vsix>` some in that colour theme too;
  `TEXFORGE_AI_PICTURES_THEMES=<theme files>` takes the same scenes without a theme and in each of
  them, lists what the computed colours say cannot be read well, and takes the model menu with
  favorites at the side bar's widths 260 and 552.
- `npm run smoke:packaged-ai -w @texforge/app`, after `npm run package`: the same ground in the
  packaged app (`packaging/test/packaged-ai.e2e.ts`): a theme from its file
  (`TEXFORGE_PACKAGED_THEME=<.vsix>`), an edit and ⌘Z, the stand-in program and nc as LaunchServices
  sees it, the help page and the Settings part, quitting, and the app of the release build as the
  link: ending on a closed stream and on SIGINT with SIGTERM, and as LaunchServices sees it.

## 10. What only a real model shows

Whether a model keeps to the system prompt and the APA 7th rules, how well a local model quotes
`old`, whether it takes `replace_selection` for what is selected and `insert_at_cursor` for new
text, what it makes of a page's picture and of the refusals, how oMLX and Claude Code behave
beyond what the stand-ins copy (2.1.308 for Claude
Code; the list of models as 2.1.308 and 2.1.310 give it), how Claude's API and gateways answer
beyond what the stand-in server copies from the documentation of December 2026, and whether
`--restricted` works with a
plan sign-in.
