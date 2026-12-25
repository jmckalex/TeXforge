/**
 * The tools of the AI side bar are those of TeXforge's MCP server (mcp/tools.ts, docs/27 §3).
 * While its own rules hold (`ai.tools` is `own`), main puts these words behind a tool's
 * description (main/ai/side-bar-tools.ts): what the window does for the side bar that it does not
 * do for another assistant (renderer/assistant-link.ts).
 */
export const OWN_NOTES: Record<string, string> = {
  edit_buffer: 'A text file of the project that is not open yet is opened in the background; give version 0 for it.',
  read_buffer: 'A text file of the project that is not open yet is opened in the background.',
  insert_at_cursor: 'The place is the cursor as it was when the user sent the message, or the end of what was selected then; it is kept while the user types. Called again in the same answer, it puts its text behind what it put there before.',
  replace_selection: 'The selection is the one of the moment the user sent the message.',
};
