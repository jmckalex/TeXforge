// The MCP server's protocol layer (docs/23-mcp.md §2): JSON-RPC framing, the two eras, strict
// validation of requests and tool arguments, cancellation. No session, no project.
import { describe, expect, test, vi } from 'vitest';

import { classify, LineReader, INVALID_PARAMS, INVALID_REQUEST, METHOD_NOT_FOUND, PARSE_ERROR, UNSUPPORTED_PROTOCOL_VERSION } from '../src/mcp/jsonrpc.ts';
import { McpServer, type ToolDef } from '../src/mcp/server.ts';
import { checkSchema, validate, type Schema } from '../src/mcp/schema.ts';
import { makeTools } from '../src/mcp/tools.ts';
import type { Workspace } from '../src/mcp/workspace.ts';
import { crop, encodePng, inkBox } from '../src/mcp/png.ts';
import { openRequestOf } from '../src/main/open-request.ts';

const MODERN = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };

function harness(extra: ToolDef[] = [], refusal?: () => string | null) {
  const out: Array<Record<string, unknown>> = [];
  const echo: ToolDef = {
    name: 'echo',
    title: 'Echo',
    description: 'echoes',
    inputSchema: { type: 'object', properties: { word: { type: 'string', maxLength: 10 }, n: { type: 'integer', minimum: 1, maximum: 3 } }, required: ['word'], additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run(args) {
      return { content: [{ type: 'text', text: String(args.word) }] };
    },
  };
  const server = new McpServer({ info: { name: 'texforge', title: 'TeXforge', version: 't' }, instructions: 'hi', tools: [echo, ...extra], write: (l) => out.push(JSON.parse(l) as Record<string, unknown>), log: () => undefined, ...(refusal ? { refusal } : {}) });
  const send = async (m: unknown): Promise<void> => {
    server.receive(typeof m === 'string' ? m : JSON.stringify(m));
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  };
  return { server, out, send };
}

const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } };

describe('JSON-RPC framing', () => {
  test('classify: parse errors, batches, versions, ids, notifications, responses', () => {
    expect(classify('{nope')).toMatchObject({ kind: 'invalid', id: null, code: PARSE_ERROR });
    expect(classify('[{"jsonrpc":"2.0","id":1,"method":"ping"}]')).toMatchObject({ kind: 'invalid', code: INVALID_REQUEST });
    expect(classify('{"jsonrpc":"1.0","id":3,"method":"ping"}')).toMatchObject({ kind: 'invalid', id: 3, code: INVALID_REQUEST });
    expect(classify('{"jsonrpc":"2.0","id":null,"method":"ping"}')).toMatchObject({ kind: 'invalid', id: null, code: INVALID_REQUEST });
    expect(classify('{"jsonrpc":"2.0","id":1.5,"method":"ping"}')).toMatchObject({ kind: 'invalid', code: INVALID_REQUEST });
    expect(classify('{"jsonrpc":"2.0","id":"a","method":"ping","params":[1]}')).toMatchObject({ kind: 'invalid', id: 'a', code: INVALID_PARAMS });
    expect(classify('{"jsonrpc":"2.0","method":"x","params":[1]}')).toEqual({ kind: 'ignore' });
    expect(classify('{"jsonrpc":"2.0","id":7,"result":{}}')).toEqual({ kind: 'ignore' });
    expect(classify('{"jsonrpc":"2.0","method":"notifications/initialized"}')).toMatchObject({ kind: 'notification' });
    expect(classify('{"jsonrpc":"2.0","id":"x","method":"tools/list","params":{}}')).toMatchObject({ kind: 'request', request: { id: 'x', method: 'tools/list' } });
  });

  test('LineReader: lines across chunks, CRLF, a line too long dropped whole and reported once', () => {
    const lines: string[] = [];
    let oversize = 0;
    const r = new LineReader((l) => lines.push(l), () => oversize++, 16);
    r.push(Buffer.from('ab'));
    r.push(Buffer.from('c\r\nde'));
    r.push(Buffer.from('f\n\n'));
    r.push(Buffer.from('x'.repeat(10)));
    r.push(Buffer.from('y'.repeat(10)));
    r.push(Buffer.from('zzz\nok\n'));
    r.push(Buffer.from('é'.slice(0, 1)));
    r.end();
    expect(lines).toEqual(['abc', 'def', 'ok', 'é']);
    expect(oversize).toBe(1);
  });

  test('LineReader: a long line in many chunks is copied in linear time, and a chunk reused after it does not change it', () => {
    const real = Buffer.concat;
    let copied = 0;
    const spy = vi.spyOn(Buffer, 'concat').mockImplementation(((list: readonly Uint8Array[], n?: number) => {
      const b = real(list, n);
      copied += b.length;
      return b;
    }) as typeof Buffer.concat);
    const lines: string[] = [];
    try {
      const r = new LineReader((l) => lines.push(l), () => undefined, 8 << 20);
      const chunk = Buffer.alloc(8192, 0x61);
      for (let i = 0; i < 512; i++) {
        r.push(chunk);
        // the stream may hand over the same buffer again with other bytes in it
        if (i === 0) chunk.fill(0x61);
      }
      chunk.fill(0x62);
      r.push(Buffer.from('\n'));
    } finally {
      spy.mockRestore();
    }
    expect(lines).toHaveLength(1);
    expect(lines[0]!.length).toBe(512 * 8192);
    expect(/^a+$/.test(lines[0]!)).toBe(true);
    // each byte of the 4 MiB line copied into a whole line once (no growing copy per chunk)
    expect(copied).toBeLessThanOrEqual(2 * 512 * 8192);
  });
});

describe('schemas', () => {
  const s: Schema = {
    type: 'object',
    properties: { a: { type: 'string', maxLength: 3, pattern: '^[a-z]+$' }, n: { type: 'integer', minimum: 1, maximum: 5 }, e: { type: 'string', enum: ['x', 'y'] }, r: { type: 'object', properties: { x: { type: 'number', minimum: 0, maximum: 9 } }, required: ['x'], additionalProperties: false } },
    required: ['a'],
    additionalProperties: false,
  };
  test('validate: each rule, with the path in its words', () => {
    expect(validate(s, { a: 'ab' })).toBeNull();
    expect(validate(s, {})).toBe('arguments.a is required');
    expect(validate(s, { a: 'ab', z: 1 })).toMatch(/unknown property "z"/);
    expect(validate(s, { a: 'abcd' })).toMatch(/at most 3/);
    expect(validate(s, { a: 'A' })).toMatch(/wrong form/);
    expect(validate(s, { a: 'a', n: 1.5 })).toMatch(/whole number/);
    expect(validate(s, { a: 'a', n: 9 })).toMatch(/at most 5/);
    expect(validate(s, { a: 'a', e: 'z' })).toMatch(/one of "x", "y"/);
    expect(validate(s, { a: 'a', r: {} })).toBe('arguments.r.x is required');
    expect(validate(s, { a: 'a', r: { x: Infinity } })).toMatch(/must be a number/);
    expect(validate(s, [])).toMatch(/must be an object/);
  });

  test('every tool’s schema uses only what the validator knows, and bounds every string', () => {
    const tools = makeTools({} as Workspace, { appCommand: null, chktex: { dir: null, workerFile: null } });
    expect(tools.map((t) => t.name)).toEqual(['project_info', 'list_files', 'read_file', 'typeset', 'diagnostics', 'page_image', 'source_to_page', 'page_to_source', 'outline', 'labels', 'citations', 'render_snippet', 'package_docs', 'list_tabs', 'open_in_app', 'editor_state', 'read_buffer', 'edit_buffer', 'insert_at_cursor', 'replace_selection']);
    for (const t of tools) {
      expect(checkSchema(t.inputSchema), t.name).toEqual([]);
      expect(t.name).toMatch(/^[a-z_]{1,64}$/);
      expect(t.annotations.destructiveHint).toBe(false);
    }
    // beyond reading: open_in_app, and the edits of an open window's buffers (stage B), none of them destructive
    expect(tools.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name)).toEqual(['open_in_app', 'edit_buffer', 'insert_at_cursor', 'replace_selection']);
  });
});

describe('the handshake era (2025-11-25 and before)', () => {
  test('nothing but ping before initialize; the version is negotiated; a second initialize is refused', async () => {
    const h = harness();
    await h.send({ jsonrpc: '2.0', id: 'p', method: 'ping' });
    await h.send({ jsonrpc: '2.0', id: 0, method: 'tools/list' });
    await h.send({ ...init, params: { capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    await h.send({ ...init, params: { ...init.params, protocolVersion: '2024-01-01' } });
    await h.send({ ...init, id: 2 });
    expect(h.out[0]).toEqual({ jsonrpc: '2.0', id: 'p', result: {} });
    expect(h.out[1]).toMatchObject({ id: 0, error: { code: INVALID_REQUEST } });
    expect(h.out[2]).toMatchObject({ id: 1, error: { code: INVALID_PARAMS } });
    expect(h.out[3]).toMatchObject({ id: 1, result: { protocolVersion: '2025-11-25', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'texforge' }, instructions: 'hi' } });
    expect(h.out[4]).toMatchObject({ id: 2, error: { code: INVALID_REQUEST } });
  });

  test('a client’s handshake version is kept when supported', async () => {
    const h = harness();
    await h.send({ ...init, params: { ...init.params, protocolVersion: '2025-06-18' } });
    expect(h.out[0]).toMatchObject({ result: { protocolVersion: '2025-06-18' } });
    expect(h.server.legacyVersion).toBe('2025-06-18');
  });

  test('tools: list, call, unknown tool, bad arguments as a tool error, unknown method and parameter, notifications unanswered', async () => {
    const h = harness();
    await h.send(init);
    await h.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    await h.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    await h.send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'echo', arguments: { word: 'hi' } } });
    await h.send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'nope', arguments: {} } });
    await h.send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'echo', arguments: { word: 'hi', n: 7 } } });
    await h.send({ jsonrpc: '2.0', id: 6, method: 'resources/list' });
    await h.send({ jsonrpc: '2.0', id: 7, method: 'tools/list', params: { extra: 1 } });
    await h.send({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'echo', arguments: 'word' } });
    await h.send({ jsonrpc: '2.0', id: 9, method: 'tools/list', params: { cursor: 'x' } });
    await h.send({ jsonrpc: '2.0', id: 10, method: 'server/discover' });
    const byId = new Map(h.out.map((m) => [m.id, m]));
    expect(h.out).toHaveLength(10);
    expect((byId.get(2) as { result: { tools: Array<{ name: string; inputSchema: unknown; annotations: unknown }> } }).result.tools[0]).toMatchObject({ name: 'echo', annotations: { readOnlyHint: true } });
    expect(byId.get(3)).toEqual({ jsonrpc: '2.0', id: 3, result: { content: [{ type: 'text', text: 'hi' }] } });
    expect(byId.get(4)).toMatchObject({ error: { code: INVALID_PARAMS, message: 'Unknown tool: nope' } });
    expect(byId.get(5)).toMatchObject({ result: { isError: true, content: [{ type: 'text', text: 'Invalid arguments: arguments.n must be at most 3.' }] } });
    expect(byId.get(6)).toMatchObject({ error: { code: METHOD_NOT_FOUND } });
    expect(byId.get(7)).toMatchObject({ error: { code: INVALID_PARAMS } });
    expect(byId.get(8)).toMatchObject({ error: { code: INVALID_PARAMS } });
    expect(byId.get(9)).toMatchObject({ error: { code: INVALID_PARAMS } });
    expect(byId.get(10)).toMatchObject({ error: { code: METHOD_NOT_FOUND } });
  });

  test('MCP support turned off: no tools listed, every call refused with the reason (an unknown tool too); on again, served', async () => {
    let off: string | null = 'MCP support is turned off.';
    const h = harness([], () => off);
    await h.send(init);
    await h.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    await h.send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'echo', arguments: { word: 'hi' } } });
    await h.send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'nope', arguments: {} } });
    await h.send({ jsonrpc: '2.0', id: 5, method: 'ping' });
    off = null;
    await h.send({ jsonrpc: '2.0', id: 6, method: 'tools/list' });
    await h.send({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'echo', arguments: { word: 'hi' } } });
    const byId = new Map(h.out.map((m) => [m.id, m]));
    expect(byId.get(1)).toMatchObject({ result: { serverInfo: { name: 'texforge' } } });
    expect(byId.get(2)).toEqual({ jsonrpc: '2.0', id: 2, result: { tools: [] } });
    for (const id of [3, 4]) expect(byId.get(id)).toMatchObject({ result: { isError: true, content: [{ type: 'text', text: 'MCP support is turned off.' }] } });
    expect(byId.get(5)).toMatchObject({ result: {} });
    expect((byId.get(6) as { result: { tools: unknown[] } }).result.tools).toHaveLength(1);
    expect(byId.get(7)).toMatchObject({ result: { content: [{ type: 'text', text: 'hi' }] } });
  });

  test('a line too long is answered without an id; the next one is served', async () => {
    const h = harness();
    h.server.oversize();
    await h.send(init);
    expect(h.out[0]).toMatchObject({ id: null, error: { code: INVALID_REQUEST } });
    expect(h.out[1]).toMatchObject({ id: 1, result: {} });
  });
});

describe('the current era (2026-07-28)', () => {
  test('server/discover, tools with resultType and the server’s identity, no handshake', async () => {
    const h = harness();
    await h.send({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: MODERN } });
    await h.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: { word: 'yo' }, _meta: MODERN } });
    expect(h.out[0]).toMatchObject({ id: 1, result: { resultType: 'complete', supportedVersions: ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'], capabilities: { tools: {} }, instructions: 'hi', _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'texforge', version: 't' } } } });
    expect(h.out[1]).toMatchObject({ id: 2, result: { resultType: 'complete', content: [{ type: 'text', text: 'yo' }] } });
    expect(h.server.legacyVersion).toBeNull();
  });

  test('an unsupported version, a missing capability field, a bad _meta', async () => {
    const h = harness();
    await h.send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { ...MODERN, 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } } });
    await h.send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } } });
    await h.send({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: { _meta: 'x' } });
    await h.send({ jsonrpc: '2.0', id: 4, method: 'server/discover' });
    expect(h.out[0]).toMatchObject({ id: 1, error: { code: UNSUPPORTED_PROTOCOL_VERSION, data: { supported: ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'], requested: '1900-01-01' } } });
    expect(h.out[1]).toMatchObject({ id: 2, error: { code: INVALID_PARAMS } });
    expect(h.out[2]).toMatchObject({ id: 3, error: { code: INVALID_PARAMS } });
    expect(h.out[3]).toMatchObject({ id: 4, error: { code: INVALID_PARAMS } });
  });

  test('a cancelled request gets no answer, and its tool is told; an id in flight cannot be reused', async () => {
    let aborted = false;
    let release!: () => void;
    const slow: ToolDef = {
      name: 'slow',
      title: 'Slow',
      description: 'waits',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      run: (_a, ctx) =>
        new Promise((resolve) => {
          ctx.signal.addEventListener('abort', () => (aborted = true));
          release = () => resolve({ content: [{ type: 'text', text: 'done' }] });
        }),
    };
    const h = harness([slow]);
    await h.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'slow', _meta: MODERN } });
    await h.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'slow', _meta: MODERN } });
    await h.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1, reason: 'test' } });
    release();
    await h.send({ jsonrpc: '2.0', id: 2, method: 'ping', params: { _meta: MODERN } });
    expect(aborted).toBe(true);
    expect(h.out.map((m) => m.id)).toEqual([1, 2]);
    expect(h.out[0]).toMatchObject({ id: 1, error: { code: INVALID_REQUEST } });
  });
});

describe('pictures and the open request', () => {
  test('PNG: signature, size, the ink box and a crop', () => {
    const img = { width: 4, height: 3, data: new Uint8Array(36).fill(255) };
    img.data.set([0, 0, 0], (1 * 4 + 2) * 3);
    expect(inkBox(img)).toEqual({ x: 2, y: 1, width: 1, height: 1 });
    const c = crop(img, inkBox(img)!, 1);
    expect([c.width, c.height]).toEqual([3, 3]);
    const png = encodePng(c);
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(Buffer.from(png).readUInt32BE(16)).toBe(3);
    expect(inkBox({ width: 2, height: 2, data: new Uint8Array(12).fill(255) })).toBeNull();
  });

  test('openRequestOf: an absolute file and a line from 1, nothing else', () => {
    expect(openRequestOf(['/app', '--texforge-project=/p', '--texforge-open=/p/main.tex', '--texforge-line=12'])).toEqual({ file: '/p/main.tex', line: 12, root: '/p' });
    expect(openRequestOf(['/app', '--texforge-project=p', '--texforge-open=/p/main.tex', '--texforge-line=0'])).toEqual({ file: '/p/main.tex', line: null, root: null });
    expect(openRequestOf(['/app', '--texforge-open=main.tex'])).toBeNull();
    expect(openRequestOf(['/app', '/p/main.tex'])).toBeNull();
  });
});
