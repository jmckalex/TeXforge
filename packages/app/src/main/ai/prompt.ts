/**
 * What the model is told (docs/27-ai-side-bar.md): the system prompt, the same for both kinds of
 * model; in front of each message the state of the editor; while its switch is on, the rules of
 * APA 7th; and, for a model that has not heard the conversation, its words so far. Pure.
 */

import type { AiContext, AiToolResult } from '../../shared/ai-api.ts';

export const SYSTEM_PROMPT: string = String.raw`
You are the writing assistant in TeXforge, a LaTeX editor. Each message from the user starts with the state of the editor (the file, the cursor, the selection and the lines around it), or says that you may not see the project.
Use the tools to read the project and to change it. Where the message does not show the text, read it first with read_file or read_buffer. Change it with edit_buffer (the exact old text, and the version you read), with insert_at_cursor for new text at the cursor, or with replace_selection for the selection.
A change is made in the editor, at once or when the user accepts it, and the user can undo it. Nothing is saved by it: the user saves.
Where it matters, check a result with typeset, diagnostics and page_image, or try LaTeX out first with render_snippet.
Change only what the user asked for. Keep their wording, line breaks and LaTeX commands everywhere else.
"Here", "this" and "this sentence" mean the selection, or the place of the cursor if nothing is selected. The selection is only the text between <selection> and </selection>, often one sentence inside a long line: change only that text.
Never invent references, data or results. If a citation key is not in the project's .bib files, say so.
A message can carry a <style> block. Follow it for that message.
Answer in a few plain sentences. After a change, say in one sentence what you changed, without repeating the text.
`.trim();

/** Sent with every message while the APA 7th switch is on. */
export const APA7: string = String.raw`
<style name="APA 7th">
Follow APA Style, 7th edition, in everything you write or change for this message. Leave the rest of the document as it is unless the user asks for it.
Citations: author and year, always through the citation commands this document already uses (\parencite and \textcite with biblatex, \citep and \citet with natbib), and only with keys from the project's .bib files. A direct quotation needs its page: \parencite[12]{key}, \citep[p.~12]{key}. A quotation of 40 words or more is a block without quotation marks.
Only if this document types its citations by hand: "&" in parentheses, "and" in the sentence; for three or more authors the first author and "et al." every time; several works in alphabetical order with semicolons between them.
References: the bibliography style lays out the list. A .bib entry has all authors, year, title, journal, volume, issue, pages and DOI. Put braces around words that must keep their capitals.
Numbers: words for zero to nine and for any number that starts a sentence. Numerals for 10 and above, and always with units, percentages, ages, dates, times, points on a scale and statistics, and after a noun (Table 2, Study 1).
Statistics: symbols in Latin letters are italic (M, SD, t, F, p, r, d, n, N), Greek ones upright, both set the way this document already sets them. Spaces around = and <. No zero before the decimal point if the value cannot be greater than 1 (p = .042, r = .31), a zero if it can (d = 0.45). Exact p values with two or three decimals, and p < .001 below that. Never change or round a reported value.
Tense: past or present perfect for earlier research, method and results, present for what the results mean. "We" only for the authors. Prefer the active voice.
Wording: "participants" or "respondents", not "subjects". Results suggest or show, they do not prove. Specific and respectful words for groups of people, and "they" for a person whose gender is not known. A comma before the last item of a list of three or more.
Abbreviations: spelled out at first use, except statistical symbols. "e.g.", "i.e." and "etc." only in parentheses.
Headings, table titles and figure titles in title case. Their numbers, bold and italics come from the document class. Refer to tables and figures by number with \ref, not by place. Table notes go below the table. No vertical lines.
</style>
`.trim();

/**
 * Text from the document (and the project's file names) must not open or close one of the
 * blocks: the `<` of such a tag is written &lt;. Everything else stays, as LaTeX needs < and &.
 */
const fenced = (text: string): string => text.replace(/<(?=\/?(?:editor|selection|lines|style|earlier))/gi, '&lt;');

/** The <editor> block; what has no value is left out. The window has cut the texts to size. */
function editorBlock(c: AiContext): string {
  const facts = [c.openFiles.length > 0 && `open: ${c.openFiles.join(', ')}`, c.mainFile && `main file: ${c.mainFile}`, c.engine && `engine: ${c.engine}`, `errors: ${c.errors}`].filter(Boolean).join('; ');
  const out = ['<editor>'];
  if (c.file === null) out.push(fenced(facts));
  else out.push(fenced(`file: ${c.file} (${facts})`), `cursor: line ${c.line}, column ${c.column}${c.section ? `, under the heading ${fenced(c.section)}` : ''}`);
  if (c.selection) {
    const { fromLine, toLine, text } = c.selection;
    out.push(`selected: only the text in <selection>, ${fromLine === toLine ? `in line ${fromLine}` : `from line ${fromLine} to line ${toLine}`}`, '<selection>', fenced(text), '</selection>');
  }
  if (c.around) out.push('<lines>', fenced(c.around), '</lines>');
  out.push('</editor>');
  return out.join('\n');
}

/** The user's words with the editor's state, and the style's rules, in front of them. */
export function withContext(text: string, context: AiContext, style: 'apa7' | null): string {
  return [editorBlock(context), ...(style === 'apa7' ? [APA7] : []), text].join('\n\n');
}

/** What stands in place of the editor's state while the user has not allowed the model to work in the project. */
export const NO_PROJECT = 'The user has not allowed you to see or change the project, so answer from their words alone, and say so when the question needs the text.';

/** The user's words for a model that may not see the project: nothing of the editor goes with them. */
export function withoutProject(text: string, style: 'apa7' | null): string {
  return [`<editor>\n${NO_PROJECT}\n</editor>`, ...(style === 'apa7' ? [APA7] : []), text].join('\n\n');
}

/** A message that went with the APA 7th block, without it: for a history once the switch is off. */
export const withoutStyle = (message: string): string => message.replace(`</editor>\n\n${APA7}\n\n`, '</editor>\n\n');

// ---------------------------------------------------------------------------- the conversation so far

/** The most the <earlier> block holds (characters). */
const EARLIER_CHARS = 60_000;
/** The first line of what is left of a conversation whose beginning was cut off. */
export const LEFT_OUT = '[The beginning of this conversation was left out.]';
/** What a history, and the words of a conversation, say of an answer that did not come whole. */
export const FAILED = 'The answer failed.';
export const STOPPED_BY_USER = 'Stopped by the user.';

/**
 * The words of a conversation, for a model that has not heard it (a new process of Claude Code,
 * the other kind of model, or another server): what the user wrote, what was answered, a line for
 * each edit, and how an answer ended that failed or was stopped. The oldest go first, whole
 * messages only.
 */
export class Transcript {
  /** Each message, and each line that belongs to the one before it: what is told may begin at a message only. */
  #entries: Array<{ text: string; message: boolean }> = [];
  /** The answer being written. */
  #answer = '';
  /** How the answer ended, if it failed or was stopped: told after all else of it. */
  #end = '';
  /** Whether anything was dropped for good. */
  #cut = false;

  user(words: string): void {
    this.#close();
    this.#add(`User: ${words}`, true);
  }

  say(words: string): void {
    this.#answer += words;
  }

  /** What is said from here on is another message: a call of a tool comes between. */
  pause(): void {
    const answer = this.#answer.trim();
    this.#answer = '';
    if (answer) this.#add(`Assistant: ${answer}`, true);
  }

  edit({ file, fromLine, toLine }: NonNullable<AiToolResult['edit']>): void {
    this.pause();
    this.#add(`Edited ${file}, ${fromLine === toLine ? `line ${fromLine}` : `lines ${fromLine} to ${toLine}`}.`, false);
  }

  /** The answer failed or was stopped: `words` say which. */
  ended(words: string): void {
    this.#end = words;
  }

  /** The <earlier> block that goes in front of a message; '' if nothing was said. */
  block(): string {
    this.#close();
    if (this.#entries.length === 0) return '';
    const whole = this.#from(0);
    if (!this.#cut && whole.length <= EARLIER_CHARS) return `<earlier>\n${whole}\n</earlier>\n`;
    const room = EARLIER_CHARS - LEFT_OUT.length - 1;
    const start = this.#start(room);
    let kept = this.#from(start);
    const leftOut = this.#cut || start > 0;
    const most = leftOut ? room : EARLIER_CHARS;
    // the newest message alone is too long: its end goes, and not half a character stays
    if (kept.length > most) kept = `${kept.slice(0, most - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
    return `<earlier>\n${leftOut ? `${LEFT_OUT}\n` : ''}${kept}\n</earlier>\n`;
  }

  /** All of the last answer is in: what it said last, and how it ended. */
  #close(): void {
    this.pause();
    if (this.#end) this.#add(`Assistant: ${this.#end}`, false);
    this.#end = '';
  }

  #add(text: string, message: boolean): void {
    // no word of the conversation can close the block
    this.#entries.push({ text: text.replace(/<(?=\/?earlier)/gi, '&lt;'), message });
    const start = this.#start(EARLIER_CHARS);
    if (start === 0) return;
    this.#entries.splice(0, start); // could never be told again
    this.#cut = true;
  }

  #from(start: number): string {
    return this.#entries
      .slice(start)
      .map((e) => e.text)
      .join('\n');
  }

  /** The oldest message from which all that follows fits in `room`; else the newest message. */
  #start(room: number): number {
    let start = 0;
    let found = false;
    let size = -1;
    for (let i = this.#entries.length - 1; i >= 0; i--) {
      size += this.#entries[i]!.text.length + 1;
      if (size > room && found) break;
      if (!this.#entries[i]!.message) continue;
      start = i;
      found = true;
      if (size > room) break;
    }
    return start;
  }
}
