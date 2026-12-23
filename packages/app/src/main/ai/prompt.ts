/**
 * What the model is told (docs/24-ai-side-bar.md): the system prompt, the same for both kinds of
 * model; in front of each message the state of the editor; and, while its switch is on, the
 * rules of APA 7th. Pure.
 */

import type { AiContext } from '../../shared/ai-api.ts';

export const SYSTEM_PROMPT: string = String.raw`
You are the writing assistant in TeXforge, a LaTeX editor. Each message from the user starts with the state of the editor: the file, the cursor, the selection and the lines around it.
Use the tools to read the project and to change it. A change appears in the editor at once, and the user can undo it.
Change only what the user asked for. Keep their wording, line breaks and LaTeX commands everywhere else.
"Here", "this" and "this sentence" mean the selection, or the place of the cursor if nothing is selected.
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
const fenced = (text: string): string => text.replace(/<(?=\/?(?:editor|selection|lines|style))/gi, '&lt;');

/** The <editor> block; what has no value is left out. The window has cut the texts to size. */
function editorBlock(c: AiContext): string {
  const facts = [c.openFiles.length > 0 && `open: ${c.openFiles.join(', ')}`, c.mainFile && `main file: ${c.mainFile}`, c.engine && `engine: ${c.engine}`, `errors: ${c.errors}`].filter(Boolean).join('; ');
  const out = ['<editor>'];
  if (c.file === null) out.push(fenced(facts));
  else out.push(fenced(`file: ${c.file} (${facts})`), `cursor: line ${c.line}, column ${c.column}${c.section ? `, in section "${fenced(c.section)}"` : ''}`);
  if (c.selection) {
    const { fromLine, toLine, text } = c.selection;
    out.push(fromLine === toLine ? `selected: line ${fromLine}` : `selected: lines ${fromLine} to ${toLine}`, '<selection>', fenced(text), '</selection>');
  }
  if (c.around) out.push('<lines>', fenced(c.around), '</lines>');
  out.push('</editor>');
  return out.join('\n');
}

/** The user's words with the editor's state, and the style's rules, in front of them. */
export function withContext(text: string, context: AiContext, style: 'apa7' | null): string {
  return [editorBlock(context), ...(style === 'apa7' ? [APA7] : []), text].join('\n\n');
}
