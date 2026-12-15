/**
 * Plain words for the commonest TeX and LaTeX messages (docs/11 §5c): what the message means and
 * what to try, two sentences each, shown in an expanded Problems row. One table; each entry has
 * a small document that makes the engine produce the message, and test/tex-errors.test.ts
 * typesets each with pdfLaTeX and checks that the pattern matches the message in the log.
 *
 * The patterns match the message as the session gives it (docs/03 §3: TeX's error line without
 * its `! `) and as the log has it (with `! `, `LaTeX Error: `, `LaTeX Warning: `).
 */

export interface Explanation {
  id: string;
  /** Tested against the message (and the log line). */
  pattern: RegExp;
  /** What the message means. */
  meaning: string;
  /** What to do about it. */
  tryThis: string;
  /** A document that makes pdfLaTeX produce the message. */
  sample: string;
}

const doc = (body: string, preamble = ''): string => `\\documentclass{article}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;

export const TEX_ERRORS: readonly Explanation[] = [
  {
    id: 'undefined-control-sequence',
    pattern: /Undefined control sequence/,
    meaning: 'TeX met a command it does not know: a typing mistake in a command name, or a command from a package the document does not load.',
    tryThis: 'Look at the last command before the place shown (the log line ends just after it), fix its spelling, or add the \\usepackage line for the package that defines it.',
    sample: doc('Text \\foobarbaz{} more.'),
  },
  {
    id: 'missing-dollar',
    pattern: /Missing \$ inserted/,
    meaning: 'Something that only works in mathematics (^, _, \\alpha, \\frac …) appeared in ordinary text, or a formula was left open.',
    tryThis: 'Put the mathematics between \\( and \\) (or $ … $), or close the formula that was opened before; an underscore in text is written \\_.',
    sample: doc('An index x_1 in text.'),
  },
  {
    id: 'file-not-found',
    pattern: /(?:LaTeX Error: )?File `[^']+' not found|I can't find file|File `[^']+' not found/,
    meaning: 'The document asks for a file (a package, a class, an \\input or \\include, a graphic) that is neither in the project nor in the TeX installation.',
    tryThis: 'Check the name and the path (relative to the main file’s folder); if it is a package, install it, or remove the line if it is not needed.',
    sample: doc('Text.', '\\usepackage{nosuchpackagehere}\n'),
  },
  {
    id: 'runaway-argument',
    pattern: /Runaway argument|Paragraph ended before .+ was complete|File ended while scanning use of/,
    meaning: 'A command’s argument was never closed: a } is missing, so TeX ran on into a blank line or the end of the file looking for it.',
    tryThis: 'Find the command just before the place shown and close its braces; a blank line is not allowed inside most arguments.',
    sample: doc('\\textbf{bold text\n\nnext paragraph}'),
  },
  {
    id: 'missing-begin-document',
    pattern: /Missing \\begin\{document\}/,
    meaning: 'Text that would be typeset appeared in the preamble, before \\begin{document}; often a stray character or a misspelled preamble command.',
    tryThis: 'Look at the preamble lines above the place shown for text that is not a command, and move it after \\begin{document}.',
    sample: '\\documentclass{article}\nstray words\n\\begin{document}\nText.\n\\end{document}\n',
  },
  {
    id: 'extra-brace',
    pattern: /Too many \}'s|Extra \}, or forgotten/,
    meaning: 'A } closes a group that was never opened (or a formula was ended by a brace before its $).',
    tryThis: 'Remove the extra } near the place shown, or add the { that should open it.',
    sample: doc('Text with one too many} braces.'),
  },
  {
    id: 'environment-undefined',
    pattern: /Environment .+ undefined/,
    meaning: 'The document begins an environment LaTeX does not know: a misspelled name, or one from a package that is not loaded.',
    tryThis: 'Check the spelling in \\begin{…}, or load the package that defines it (align needs amsmath, for example).',
    sample: doc('\\begin{nosuchenv}\nx\n\\end{nosuchenv}'),
  },
  {
    id: 'misplaced-alignment-tab',
    pattern: /Misplaced alignment tab character &/,
    meaning: 'An & appeared outside a table or an alignment, where it has no column to separate.',
    tryThis: 'Write \\& for an ampersand in text, or put the line inside its tabular or align environment.',
    sample: doc('Smith & Jones.'),
  },
  {
    id: 'undefined-reference',
    pattern: /Reference `[^']*' on page \d+ undefined|There were undefined references/,
    meaning: 'A \\ref or \\eqref names a label that no \\label defines (yet), so ?? is printed.',
    tryThis: 'Check that the label is spelled the same in \\label and \\ref; a label just added appears after the next run.',
    sample: doc('See \\ref{nolabel}.'),
  },
  {
    id: 'undefined-citation',
    pattern: /Citation `[^']*' on page \d+ undefined|There were undefined citations/,
    meaning: 'A \\cite names a key that the bibliography does not have, so [?] is printed.',
    tryThis: 'Check the key against the .bib file and that the bibliography is run (BibTeX or biber); a new entry appears after the next run.',
    sample: doc('See \\cite{nokey}.'),
  },
  {
    id: 'overfull-box',
    pattern: /Overfull \\[hv]box/,
    meaning: 'A line (or page) is wider (taller) than the space for it: TeX found no good place to break, so something sticks out into the margin.',
    tryThis: 'Reword the sentence, allow a break in a long word or URL (\\- or \\url), or make a too-wide table or graphic smaller.',
    sample: doc('\\hbox to 10pt{wordwordwordword}'),
  },
  {
    id: 'underfull-box',
    pattern: /Underfull \\[hv]box/,
    meaning: 'A line (or page) has too little in it and its spaces were stretched further than TeX likes; usually only a matter of looks.',
    tryThis: 'Often nothing; otherwise avoid \\\\ at the end of a paragraph and forced line breaks, or reword the line.',
    sample: doc('\\hbox to 100pt{a}'),
  },
  {
    id: 'begin-ended-by',
    pattern: /\\begin\{[^}]*\} on input line \d+ ended by \\end\{[^}]*\}/,
    meaning: 'An environment was closed with the wrong name: the \\end does not match the innermost open \\begin.',
    tryThis: 'Close the inner environment first (Insert → Close Environment writes the right \\end), or fix the misspelled name.',
    sample: doc('\\begin{center}\nx\n\\end{flushleft}'),
  },
  {
    id: 'missing-brace-inserted',
    pattern: /Missing \} inserted/,
    meaning: 'A group or formula was not closed where TeX needed it to be, often a { … } broken across a & or the end of a formula.',
    tryThis: 'Check the braces near the place shown and close each group inside the cell or formula it was opened in.',
    sample: doc('\\( {x \\)'),
  },
  {
    id: 'extra-alignment-tab',
    pattern: /Extra alignment tab has been changed to \\cr/,
    meaning: 'A row of a table has more cells (more &) than the column specification allows.',
    tryThis: 'Remove the extra & or add a column to the specification, as in \\begin{tabular}{lll}.',
    sample: doc('\\begin{tabular}{ll}\na & b & c \\\\\n\\end{tabular}'),
  },
  {
    id: 'missing-number',
    pattern: /Missing number, treated as zero/,
    meaning: 'A command that needs a number or a length got something else (or nothing).',
    tryThis: 'Give the length with its unit (\\vspace{1em}, width=0.5\\linewidth) and check the arguments of the command at the place shown.',
    sample: doc('\\vspace{a}'),
  },
  {
    id: 'illegal-unit',
    pattern: /Illegal unit of measure \(pt inserted\)/,
    meaning: 'A length has a number but no unit TeX knows.',
    tryThis: 'Add a unit: pt, mm, cm, in, em, ex, or a length such as \\linewidth.',
    sample: doc('\\vspace{3}'),
  },
  {
    id: 'no-line-to-end',
    pattern: /There's no line here to end/,
    meaning: 'A \\\\ (or \\newline) came where no line is being built: at the start of a paragraph, or after a blank line.',
    tryThis: 'Remove the \\\\, and use a blank line for a new paragraph or \\vspace for space.',
    sample: doc('\\\\ Text.'),
  },
  {
    id: 'double-script',
    pattern: /Double (?:superscript|subscript)/,
    meaning: 'A symbol has two superscripts (or two subscripts) in a row, which TeX cannot place.',
    tryThis: 'Group them: x^{ab} or {x^a}^b, and x_{ij} for two indices.',
    sample: doc('\\( x^a^b \\)'),
  },
  {
    id: 'missing-item',
    pattern: /Something's wrong--perhaps a missing \\item|Lonely \\item--perhaps a missing list environment/,
    meaning: 'A list environment has text before its first \\item, or an \\item appeared outside any list.',
    tryThis: 'Start each list entry with \\item, inside itemize, enumerate or description.',
    sample: doc('\\begin{itemize}\ntext without item\n\\end{itemize}'),
  },
  {
    id: 'command-already-defined',
    pattern: /Command \\[A-Za-z@]+ already defined/,
    meaning: 'A \\newcommand (or \\newenvironment) names something that exists already, in LaTeX or a loaded package.',
    tryThis: 'Choose another name, or use \\renewcommand if the intent is to change it.',
    sample: doc('Text.', '\\newcommand{\\section}{x}\n'),
  },
  {
    id: 'only-in-preamble',
    pattern: /Can be used only in preamble/,
    meaning: 'A command such as \\usepackage or \\documentclass appeared after \\begin{document}.',
    tryThis: 'Move the line up into the preamble, before \\begin{document}.',
    sample: doc('\\usepackage{amsmath}'),
  },
  {
    id: 'option-clash',
    pattern: /Option clash for package/,
    meaning: 'A package was loaded twice with different options (sometimes once by another package).',
    tryThis: 'Load it once, early, with all the options together; or give the options with \\PassOptionsToPackage before the first loader.',
    sample: doc('Text.', '\\usepackage[draft]{graphicx}\n\\usepackage[final]{graphicx}\n'),
  },
  {
    id: 'emergency-stop',
    pattern: /Emergency stop|job aborted, no legal \\end found/,
    meaning: 'TeX could not go on, usually because of an earlier error, or because the file ended without \\end{document}.',
    tryThis: 'Fix the first error in the list (the others often follow from it), and check that the main file ends with \\end{document}.',
    sample: '\\documentclass{article}\n\\begin{document}\nText.\n',
  },
];

/** The explanation for a message, or null. */
export function explain(message: string): Explanation | null {
  const m = message.replace(/^! /, '');
  return TEX_ERRORS.find((e) => e.pattern.test(m)) ?? null;
}
