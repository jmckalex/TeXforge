// The window's side of the tools' socket in a process of its own, for ai-live-mcp.test.ts, which
// kills it: opens the socket as main does, prints its path and waits.
import { openLiveMcp } from '../../src/main/ai/live-mcp.ts';
import { AI_TOOLS } from './five-tools.ts';

const live = await openLiveMcp({ version: '0', tools: AI_TOOLS, run: async () => ({ ok: true, content: [{ type: 'text', text: 'ran' }] }), log: () => undefined });
process.stdout.write(`${live.socket}\n`);
setInterval(() => undefined, 1000);
