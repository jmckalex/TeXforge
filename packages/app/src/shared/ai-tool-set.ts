/**
 * The tools of the AI side bar as every kind of model gets them (docs/27-ai-side-bar.md): what the
 * tools' server lists (main/ai/tool-host.ts), and what a call gives back.
 */
import type { Schema } from '../mcp/schema.ts';

export interface AiToolSpec {
  name: string;
  title: string;
  description: string;
  schema: Schema;
  readOnly: boolean;
}

/** As MCP has it; `data` is base64. */
export type AiToolContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

export interface AiToolAnswer {
  ok: boolean;
  content: AiToolContent[];
}
