/**
 * Whether the user has turned TeXforge's MCP support off (docs/23-mcp.md §3a; `assistant.mcp` in
 * main/settings.ts, on by default). Read from the user's settings.json, never written: when the
 * server starts (off: it opens no project and offers no tools) and before each request about
 * tools (off: a server already running lists none and refuses every call). A missing or unreadable
 * file, and a value that is not `false`, leave it on, as the app reads them.
 */

import fs from 'node:fs';
import path from 'node:path';

/** What the assistant is told while MCP support is off. */
export const MCP_OFF =
  'TeXforge’s MCP support is turned off in TeXforge’s settings (AI Assistant, “Let AI assistants use TeXforge’s MCP server”), so this server offers no tools. Ask the user to turn it on there if they want you to use TeXforge, then restart this server.';

/** True when settings.json in `userData` turns MCP support off. */
export function mcpTurnedOff(userData: string | null): boolean {
  if (!userData) return false;
  try {
    const v = JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')) as unknown;
    const a = v && typeof v === 'object' ? (v as Record<string, unknown>).assistant : undefined;
    return !!a && typeof a === 'object' && (a as Record<string, unknown>).mcp === false;
  } catch {
    return false;
  }
}
