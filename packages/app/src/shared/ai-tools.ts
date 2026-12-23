/**
 * The five tools of the AI side bar (docs/24-ai-side-bar.md), the same for OpenAI-compatible
 * servers and Claude Code, so that both edit in the same way. The window carries them out.
 * Paths are relative to the project folder; a refusal is an ordinary result in one sentence, so
 * that the model can try again.
 */

import type { Schema } from '../mcp/schema.ts';
import type { AiToolName } from './ai-api.ts';

export interface AiTool {
  name: AiToolName;
  title: string;
  description: string;
  readOnly: boolean;
  schema: Schema;
}

const PATH: Schema = { type: 'string', minLength: 1, maxLength: 1024, description: 'The file, by its path relative to the project folder, such as main.tex or sections/method.tex.' };
/** The longest text one edit takes; one answer of a model is far shorter. */
const MAX_TEXT = 200_000;

export const AI_TOOLS: readonly AiTool[] = [
  {
    name: 'read_file',
    title: 'Read a file',
    description:
      'Read a text file of the project, with its unsaved changes, as numbered lines; the numbers are not part of the file. Use it to see text the message does not show, before you change it: give from_line and to_line to read part of a long file, or neither to start at the top. One call returns at most 1500 lines and 60 000 characters.',
    readOnly: true,
    schema: {
      type: 'object',
      properties: {
        path: PATH,
        from_line: { type: 'integer', minimum: 1, description: 'The first line to read, from 1.' },
        to_line: { type: 'integer', minimum: 1, description: 'The last line to read.' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_files',
    title: 'List project files',
    description: 'List the files of the project with their size and kind. Use it to find the path of a file before you read or change it; it takes no arguments and shows the project folder only.',
    readOnly: true,
    schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'edit_file',
    title: 'Edit a file',
    description:
      'Change a text file of the project by replacing old_text with new_text; the change shows in the editor at once and is one undo step. old_text must be copied exactly from the file, without line numbers, and must occur exactly once in it, so include enough around it to make it unique. If the edit is refused, read the file again and retry.',
    readOnly: false,
    schema: {
      type: 'object',
      properties: {
        path: PATH,
        old_text: { type: 'string', maxLength: MAX_TEXT, description: 'The text to replace, exactly as it stands in the file; empty only for an empty file.' },
        new_text: { type: 'string', maxLength: MAX_TEXT, description: 'The text to put there instead; empty to delete.' },
      },
      required: ['path', 'old_text', 'new_text'],
      additionalProperties: false,
    },
  },
  {
    name: 'insert_at_cursor',
    title: 'Insert at the cursor',
    description:
      'Insert text where the cursor was when the user sent the message, or replace what was selected then. Use it for new text "here" and to rewrite the selection; it needs no old_text, and the place is kept while the user goes on typing. To change text anywhere else, use edit_file. Called again in the same answer, it puts its text behind what it put there before; to change that, use edit_file.',
    readOnly: false,
    schema: {
      type: 'object',
      properties: { text: { type: 'string', maxLength: MAX_TEXT, description: 'The text, exactly as it should stand in the file.' } },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'problems',
    title: 'Problems',
    description:
      'List the errors and warnings of the last typesetting, with their file and line; it takes no arguments. Use it when the user asks about an error or a warning; a change made a moment ago may not be typeset yet.',
    readOnly: true,
    schema: { type: 'object', properties: {}, additionalProperties: false },
  },
];
