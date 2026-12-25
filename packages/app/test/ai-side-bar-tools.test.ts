// The tools of the AI side bar in each window (main/ai/side-bar-tools.ts, docs/27 §3): the
// permission, one tools' server a window and when it ends, what a call gives the model and the
// side bar, and what a window is told of its access. The tool host and the assistant server are
// stand-ins; the clock is the test's.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSideBarTools, IDLE_MS, shortened, type SideBarAssistant } from '../src/main/ai/side-bar-tools.ts';
import type { createToolHost, ToolHost } from '../src/main/ai/tool-host.ts';
import type { WindowRecord } from '../src/main/windows.ts';
import { makeTools } from '../src/mcp/tools.ts';
import type { Workspace } from '../src/mcp/workspace.ts';
import { OWN_NOTES } from '../src/shared/ai-tools.ts';
import type { AiToolAnswer, AiToolSpec } from '../src/shared/ai-tool-set.ts';
import type { SideBarAccess } from '../src/shared/assistant-api.ts';

let tmp = '';
let paper = '';
let other = '';

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tfs-')));
  paper = path.join(tmp, '논문');
  other = path.join(tmp, 'other');
  for (const dir of [paper, other]) {
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'main.tex'), 'x\n');
  }
  fs.writeFileSync(path.join(paper, '.env'), 'TOKEN=1\n');
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(() => void vi.useRealTimers());

const SPEC = (name: string): AiToolSpec => ({ name, title: name, description: `About ${name}.`, schema: { type: 'object', properties: {}, additionalProperties: false }, readOnly: true });
const SPECS = ['read_file', 'read_buffer', 'edit_buffer', 'insert_at_cursor', 'replace_selection', 'page_image'].map(SPEC);
const text = (t: string, ok = true): AiToolAnswer => ({ ok, content: [{ type: 'text', text: t }] });
const NOT_ASKED: SideBarAccess = { ok: false, why: 'not-asked', words: 'With your next message TeXforge asks whether the AI may work in this project.' };
const DENIED: SideBarAccess = { ok: false, why: 'denied', words: 'No.' };

interface FakeHost extends ToolHost {
  command(): { env: Record<string, string> };
  started: Array<Record<string, string>>;
  toolsFake: ReturnType<typeof vi.fn>;
  callFake: ReturnType<typeof vi.fn>;
  closed: number;
  /** The process goes: what waits for it hears it. */
  gone(): void;
}

function setup(access: SideBarAccess = { ok: true }) {
  const hosts: FakeHost[] = [];
  const createHost = ((o: Parameters<typeof createToolHost>[0]) => {
    let running = false;
    let over = (): void => undefined;
    let ended = Promise.resolve();
    const host = {
      command: o.command,
      started: [] as Array<Record<string, string>>,
      toolsFake: vi.fn(async (_signal?: AbortSignal) => SPECS),
      callFake: vi.fn(async (name: string, _args?: Record<string, unknown>, _signal?: AbortSignal): Promise<AiToolAnswer> => text(`called ${name}`)),
      closed: 0,
      async tools(signal?: AbortSignal) {
        if (!running) {
          host.started.push(o.command().env);
          running = true;
          ended = new Promise<void>((r) => (over = r));
        }
        return host.toolsFake(signal) as Promise<AiToolSpec[]>;
      },
      call: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => host.callFake(name, args, signal) as Promise<AiToolAnswer>,
      close: () => void host.closed++,
      busy: () => running,
      ended: () => ended,
      gone: () => {
        running = false;
        over();
      },
    };
    hosts.push(host);
    return host;
  }) as unknown as typeof createToolHost;

  let tickets = 0;
  const disconnected: Array<(record: WindowRecord | null, root: string | undefined) => void> = [];
  const accessed: Array<() => void> = [];
  const state = new Map<number, SideBarAccess>();
  const assistant = {
    access: vi.fn((record: WindowRecord) => state.get(record.id) ?? access),
    consent: vi.fn(async (_record: WindowRecord): Promise<'allow' | 'deny' | null> => 'allow'),
    allow: vi.fn(async (record: WindowRecord) => state.get(record.id) ?? access),
    ticketFor: vi.fn((_record: WindowRecord) => `ticket-${++tickets}`),
    sideBarAnswers: vi.fn(),
    onSideBarEdit: vi.fn(),
    onDisconnected: (f: (record: WindowRecord | null, root: string | undefined) => void) => void disconnected.push(f),
    onAccess: (f: () => void) => void accessed.push(f),
  } satisfies SideBarAssistant;

  const records: WindowRecord[] = [];
  const changed: Array<() => void> = [];
  const sent: Array<[number, string, unknown]> = [];
  let ids = 0;
  const windows = {
    all: () => [...records],
    send: (record: WindowRecord, name: string, payload: unknown) => void sent.push([record.id, name, payload]),
    onChanged: (f: () => void) => void changed.push(f),
  };
  const window = (root: string | null = paper) => {
    const win = Object.assign(new EventEmitter(), { destroyed: false, isDestroyed: () => win.destroyed });
    const record = { id: ++ids, project: root === null ? null : { root, name: path.basename(root) }, win } as unknown as WindowRecord & { win: typeof win; project: { root: string } | null };
    records.push(record);
    return record;
  };
  const lost = vi.fn();
  /** The rules each server was started under. */
  const rules: boolean[] = [];
  const tools = createSideBarTools({
    assistant,
    windows: windows as never,
    command: (root, ticket, own) => (rules.push(own), { command: 'texforge', args: ['--project', root], env: { TICKET: ticket, ROOT: root } }),
    version: '9.9.9',
    log: () => undefined,
    lost,
    createHost,
  });
  const change = (): void => changed.forEach((f) => f());
  const reaccess = (): void => accessed.forEach((f) => f());
  const disconnect = (record: WindowRecord | null, root?: string): void => disconnected.forEach((f) => f(record, root));
  return { tools, assistant, hosts, window, records, windows, sent, lost, state, change, reaccess, disconnect, rules };
}

const never = new AbortController().signal;

describe('permission', () => {
  it('is given, or asked for once nobody has been; anything else is no, without a question', async () => {
    const m = setup();
    const w = m.window();
    expect(await m.tools.permit(w, never)).toBe(true);
    expect(m.assistant.consent).not.toHaveBeenCalled();
    m.state.set(w.id, NOT_ASKED);
    m.assistant.consent.mockImplementationOnce(async () => {
      m.state.set(w.id, { ok: true });
      return 'allow';
    });
    expect(await m.tools.permit(w, never)).toBe(true);
    expect(m.assistant.consent).toHaveBeenCalledTimes(1);
    for (const no of [DENIED, { ok: false, why: 'mcp-off', words: 'm' }, { ok: false, why: 'connect-off', words: 'c' }, { ok: false, why: 'unavailable', words: 'u' }] as SideBarAccess[]) {
      m.state.set(w.id, no);
      expect(await m.tools.permit(w, never), no.ok ? '' : no.why).toBe(false);
    }
    expect(m.assistant.consent).toHaveBeenCalledTimes(1);
  });

  it('is no for Don’t Allow, for a window closed while asked, and for Stop while the question is up', async () => {
    const m = setup(NOT_ASKED);
    const w = m.window();
    for (const answer of ['deny', null] as const) {
      m.assistant.consent.mockResolvedValueOnce(answer);
      expect(await m.tools.permit(w, never)).toBe(false);
    }
    const stop = new AbortController();
    m.assistant.consent.mockReturnValueOnce(new Promise<'allow'>(() => undefined));
    const asked = m.tools.permit(w, stop.signal);
    stop.abort();
    expect(await asked).toBe(false);
    expect(m.assistant.consent).toHaveBeenCalledTimes(3);
    expect(m.hosts).toEqual([]);
  });

  it('is no if the setting went while the question was up', async () => {
    const m = setup(NOT_ASKED);
    const w = m.window();
    m.assistant.consent.mockImplementationOnce(async () => {
      m.state.set(w.id, { ok: false, why: 'connect-off', words: 'c' });
      return 'allow';
    });
    expect(await m.tools.permit(w, never)).toBe(false);
  });
});

describe('the tools of an answer', () => {
  it('come from one server a window, started with a ticket of its own, with the notes while own holds', async () => {
    const m = setup();
    const w = m.window();
    const v = m.window(other);
    const own = await m.tools.forAnswer(w, true, never);
    expect(own.specs.map((s) => s.name)).toEqual(SPECS.map((s) => s.name));
    for (const s of own.specs) {
      const note = OWN_NOTES[s.name];
      expect(s.description, s.name).toBe(note ? `About ${s.name}. ${note}` : `About ${s.name}.`);
    }
    expect(Object.keys(OWN_NOTES).sort()).toEqual(['edit_buffer', 'insert_at_cursor', 'read_buffer', 'replace_selection']);
    own.done();
    await m.tools.forAnswer(w, true, never);
    await m.tools.forAnswer(v, true, never);
    expect(m.hosts).toHaveLength(2);
    expect(m.hosts.map((h) => h.started)).toEqual([[{ TICKET: 'ticket-1', ROOT: paper }], [{ TICKET: 'ticket-2', ROOT: other }]]);
    // a restart of the server asks for a new ticket
    m.hosts[0]!.command();
    expect(m.assistant.ticketFor).toHaveBeenCalledTimes(3);
  });

  it('come from a server started under the rules of the answer: other rules end it and start one that knows them', async () => {
    const m = setup();
    const w = m.window();
    (await m.tools.forAnswer(w, true, never)).done();
    (await m.tools.forAnswer(w, true, never)).done();
    expect(m.hosts).toHaveLength(1);
    // the setting goes to TeXforge’s MCP server’s rules: no notes, and a server without the side bar’s
    const plain = await m.tools.forAnswer(w, false, never);
    expect(plain.specs).toEqual(SPECS);
    expect([m.hosts.length, m.hosts[0]!.closed]).toEqual([2, 1]);
    plain.done();
    // and back
    (await m.tools.forAnswer(w, true, never)).done();
    expect([m.hosts.length, m.hosts[1]!.closed]).toEqual([3, 1]);
    expect(m.rules).toEqual([true, false, true]);
    // a server started again keeps the rules it began with
    m.hosts[2]!.command();
    expect(m.rules).toEqual([true, false, true, true]);
  });

  it('rejects with the host’s words if the server cannot be started', async () => {
    const m = setup();
    const w = m.window();
    m.tools.forAnswer(w, true, never).catch(() => undefined);
    m.hosts[0]!.toolsFake.mockRejectedValueOnce(new Error('TeXforge’s tools could not be started: no.'));
    await expect(m.tools.forAnswer(w, true, never)).rejects.toThrow('TeXforge’s tools could not be started: no.');
  });
});

describe('a call', () => {
  const call = async (m: ReturnType<typeof setup>, w: WindowRecord, name: string, args: Record<string, unknown> = {}, own = true) =>
    (await m.tools.forAnswer(w, own, never)).call(name, args, never);

  it('reaches the server and gives the model its answer, pictures too, and the side bar a short result', async () => {
    const m = setup();
    const w = m.window();
    const picture: AiToolAnswer = { ok: true, content: [{ type: 'image', data: 'iVBOR', mimeType: 'image/png' }, { type: 'text', text: '{"page": 2}' }] };
    const tools = await m.tools.forAnswer(w, true, never);
    m.hosts[0]!.callFake.mockResolvedValueOnce(picture);
    const got = await tools.call('page_image', { page: 2 }, never);
    expect(got.model).toEqual(picture);
    expect(got.shown).toEqual({ ok: true, text: '' });
    expect(m.hosts[0]!.callFake).toHaveBeenCalledWith('page_image', { page: 2 }, never);
    m.hosts[0]!.callFake.mockResolvedValueOnce(text(`main.tex has 3 lines.${'!'.repeat(3000)}`, false));
    const no = await tools.call('read_file', { path: 'main.tex', from_line: 9 }, never);
    expect(no.shown.ok).toBe(false);
    expect(no.shown.text).toHaveLength(2000);
    expect(no.shown.text.startsWith('main.tex has 3 lines.')).toBe(true);
  });

  it('tells an edit that was made, from its first to its last line, and no edit where nothing changed', async () => {
    const m = setup();
    const w = m.window();
    const tools = await m.tools.forAnswer(w, true, never);
    const answered = (result: object) => m.hosts[0]!.callFake.mockResolvedValueOnce(text(JSON.stringify(result, null, 1)));
    answered({ file: 'main.tex', outcome: 'applied', version: 4, unsaved: true, lines: [{ from: 9, to: 9 }, { from: 2, to: 3 }], now_reads: '2  a', note: 'n' });
    expect((await tools.call('edit_buffer', {}, never)).shown).toEqual({ ok: true, text: 'applied', edit: { file: 'main.tex', fromLine: 2, toLine: 9, version: 4 } });
    answered({ file: '장/서론.tex', outcome: 'accepted by the user', version: 7, lines: [{ from: 5, to: 6 }] });
    expect((await tools.call('replace_selection', {}, never)).shown).toEqual({ ok: true, text: 'accepted by the user', edit: { file: '장/서론.tex', fromLine: 5, toLine: 6, version: 7 } });
    for (const outcome of ['rejected by the user: nothing was changed', 'withdrawn: a newer suggestion took its place', 'still waiting for the user: the suggestion is shown in the editor; read the buffer later to see whether it was accepted']) {
      answered({ file: 'main.tex', outcome, version: 4, lines: [{ from: 1, to: 1 }] });
      expect((await tools.call('insert_at_cursor', {}, never)).shown, outcome).toEqual({ ok: true, text: outcome });
    }
    // an answer of another shape, and the same JSON from a tool that does not edit
    answered({ outcome: 'applied', file: 'main.tex', lines: 'all' });
    expect((await tools.call('edit_buffer', {}, never)).shown).toEqual({ ok: true, text: 'applied' });
    answered({ file: 'main.tex', outcome: 'applied', lines: [{ from: 1, to: 1 }] });
    expect((await tools.call('read_file', { path: 'main.tex' }, never)).shown).toEqual({ ok: true, text: '' });
  });

  it('is checked by the side bar’s own rules first while they hold, and not at all with mcp', async () => {
    const m = setup();
    const w = m.window();
    const got = await call(m, w, 'read_file', { path: '.env' });
    expect(got.model).toEqual(text('.env is hidden, so the side bar does not read it; tell the user.', false));
    expect(got.shown).toEqual({ ok: false, text: '.env is hidden, so the side bar does not read it; tell the user.' });
    expect(m.hosts[0]!.callFake).not.toHaveBeenCalled();
    // and what comes back unnamed
    m.hosts[0]!.callFake.mockResolvedValueOnce(text('.env (version 1): lines 1–1 of 1\n1  TOKEN=1'));
    expect((await call(m, w, 'read_buffer')).model.ok).toBe(false);
    expect((await call(m, w, 'read_file', { path: '.env' }, false)).model).toEqual(text('called read_file'));
  });

  it('that the server cannot take is answered with why; a stopped one with Stopped by the user', async () => {
    const m = setup();
    const w = m.window();
    const tools = await m.tools.forAnswer(w, true, never);
    m.hosts[0]!.callFake.mockRejectedValueOnce(new Error('TeXforge’s tools stopped: it ended (exit code 1). It is not known whether the call was done.'));
    expect((await tools.call('read_file', { path: 'main.tex' }, never)).shown).toEqual({ ok: false, text: 'TeXforge’s tools stopped: it ended (exit code 1). It is not known whether the call was done.' });
    const stop = new AbortController();
    m.hosts[0]!.callFake.mockImplementationOnce((_n: string, _a: unknown, signal: AbortSignal) => new Promise((_r, reject) => signal.addEventListener('abort', () => reject(signal.reason))));
    const waiting = tools.call('edit_buffer', {}, stop.signal);
    await vi.waitFor(() => expect(m.hosts[0]!.callFake).toHaveBeenCalledTimes(2));
    // a review takes as long as the user takes: no time limit of main's
    const got = vi.fn();
    void waiting.then(got);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(got).not.toHaveBeenCalled();
    stop.abort();
    expect((await waiting).model).toEqual(text('Stopped by the user.', false));
    expect((await tools.call('read_file', { path: 'main.tex' }, stop.signal)).model).toEqual(text('Stopped by the user.', false));
    expect(m.hosts[0]!.callFake).toHaveBeenCalledTimes(2);
  });

  it('reaches no new server once its own has ended', async () => {
    const m = setup();
    const w = m.window();
    const tools = await m.tools.forAnswer(w, true, never);
    m.disconnect(w);
    expect((await tools.call('read_file', { path: 'main.tex' }, never)).model).toEqual(text('TeXforge’s tools were stopped, so this was not done.', false));
    expect(m.hosts).toHaveLength(1);
    expect(m.hosts[0]!.callFake).not.toHaveBeenCalled();
    tools.done();
  });
});

describe('the server ends', () => {
  async function started(m: ReturnType<typeof setup>, root = paper) {
    const w = m.window(root);
    const tools = await m.tools.forAnswer(w, true, never);
    return { w, tools, host: m.hosts.at(-1)! };
  }
  /** The next answer of the window starts another server, with another ticket. */
  async function again(m: ReturnType<typeof setup>, w: WindowRecord): Promise<void> {
    const before = m.hosts.length;
    (await m.tools.forAnswer(w, true, never)).done();
    expect(m.hosts).toHaveLength(before + 1);
    expect(m.hosts.at(-1)!.started[0]!['TICKET']).not.toBe(m.hosts.at(-2)!.started[0]!['TICKET']);
  }

  it('when the window closes', async () => {
    const m = setup();
    const { w, host } = await started(m);
    (w.win as unknown as EventEmitter).emit('closed');
    expect(host.closed).toBe(1);
  });

  it('when the window shows another project, and says the answer is to end', async () => {
    const m = setup();
    const { w, host } = await started(m);
    const { host: kept } = await started(m, other);
    (w as { project: { root: string } }).project = { root: other };
    m.change();
    expect([host.closed, kept.closed]).toEqual([1, 0]);
    expect(m.lost.mock.calls).toEqual([[w]]);
    await again(m, w);
    expect(m.hosts.at(-1)!.started[0]!['ROOT']).toBe(other);
  });

  it('on Disconnect, and on a withdrawn answer for the project', async () => {
    const m = setup();
    const a = await started(m);
    const b = await started(m, other);
    const c = await started(m);
    m.disconnect(a.w);
    expect([a.host.closed, b.host.closed, c.host.closed]).toEqual([1, 0, 0]);
    m.disconnect(null, path.join(paper, '.'));
    expect([a.host.closed, b.host.closed, c.host.closed]).toEqual([1, 0, 1]);
    // (told for the window whose server had ended too: its model may hold what it read)
    expect(m.lost.mock.calls.map(([r]) => r)).toEqual([a.w, a.w, c.w]);
    await again(m, a.w);
  });

  it('when main ends the connection for another reason, without ending the answer unless the permission went', async () => {
    const m = setup();
    const a = await started(m);
    m.disconnect(a.w, paper);
    expect(a.host.closed).toBe(1);
    expect(m.lost).not.toHaveBeenCalled();
    await again(m, a.w);
    m.state.set(a.w.id, { ok: false, why: 'connect-off', words: 'w' });
    m.disconnect(a.w, paper);
    expect(m.lost.mock.calls).toEqual([[a.w]]);
  });

  it.each(['mcp-off', 'connect-off', 'denied', 'not-asked'] as const)('when the access becomes %s', async (why) => {
    const m = setup();
    const { w, host } = await started(m);
    m.reaccess();
    expect(host.closed).toBe(0);
    m.state.set(w.id, { ok: false, why, words: 'w' });
    m.reaccess();
    expect(host.closed).toBe(1);
    expect(m.lost.mock.calls).toEqual([[w]]);
  });

  it('10 minutes after the last answer, not while one runs, and then starts again', async () => {
    const m = setup();
    const { w, tools, host } = await started(m);
    await vi.advanceTimersByTimeAsync(3 * IDLE_MS);
    expect(host.closed).toBe(0);
    tools.done();
    tools.done();
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
    expect(host.closed).toBe(0);
    const next = await m.tools.forAnswer(w, true, never);
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(host.closed).toBe(0);
    next.done();
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(host.closed).toBe(1);
    expect(IDLE_MS).toBe(600_000);
    await again(m, w);
  });

  it('when TeXforge quits, which waits for every process still ending', async () => {
    const m = setup();
    const a = await started(m);
    const b = await started(m, other);
    (a.w.win as unknown as EventEmitter).emit('closed');
    m.tools.dispose();
    expect([a.host.closed, b.host.closed]).toEqual([1, 1]);
    expect(m.tools.busy()).toBe(true);
    let over = false;
    void m.tools.ended().then(() => (over = true));
    b.host.gone();
    await vi.advanceTimersByTimeAsync(0);
    expect(over).toBe(false);
    a.host.gone();
    await vi.advanceTimersByTimeAsync(0);
    expect(over).toBe(true);
    expect(m.tools.busy()).toBe(false);
  });
});

describe('what a window is told of its access', () => {
  it('is sent when it has changed, and only then', () => {
    const m = setup(NOT_ASKED);
    const a = m.window();
    const b = m.window(other);
    expect(m.tools.access(a)).toEqual(NOT_ASKED);
    m.change();
    m.reaccess();
    expect(m.sent).toEqual([[b.id, 'ai-access', NOT_ASKED]]);
    m.sent.length = 0;
    m.state.set(a.id, { ok: true });
    m.reaccess();
    m.reaccess();
    expect(m.sent).toEqual([[a.id, 'ai-access', { ok: true }]]);
    m.sent.length = 0;
    m.state.set(a.id, DENIED);
    m.disconnect(a);
    expect(m.sent).toEqual([[a.id, 'ai-access', DENIED]]);
  });

  it('allow() asks through the server and returns what came of it', async () => {
    const m = setup(DENIED);
    const w = m.window();
    m.assistant.allow.mockImplementationOnce(async () => {
      m.state.set(w.id, { ok: true });
      return { ok: true };
    });
    expect(await m.tools.allow(w)).toEqual({ ok: true });
    expect(m.sent).toEqual([[w.id, 'ai-access', { ok: true }]]);
  });
});

it('puts its notes behind tools the server has, and each still fits what Claude Code keeps of a description', () => {
  // Claude Code cuts the description of a tool that loads upfront after 4,096 characters
  const served = makeTools({} as Workspace, { appCommand: null, chktex: { dir: null, workerFile: null } });
  const names = served.map((t) => t.name);
  for (const name of Object.keys(OWN_NOTES)) expect(names).toContain(name);
  for (const t of served) expect(`${t.description} ${OWN_NOTES[t.name] ?? ''}`.trim().length, t.name).toBeLessThanOrEqual(4096);
});

it('cuts the long texts of the arguments that the side bar shows', () => {
  const long = '가'.repeat(400);
  const emoji = `${'a'.repeat(298)}😀😀`;
  const got = shortened({ file: 'main.tex', version: 3, edits: [{ old: long, new: emoji }], flag: true, none: null }) as { edits: Array<{ old: string; new: string }> };
  expect(got).toMatchObject({ file: 'main.tex', version: 3, flag: true, none: null });
  expect(got.edits[0]!.old).toBe(`${'가'.repeat(299)}…`);
  expect(got.edits[0]!.new).toBe(`${'a'.repeat(298)}…`);
  expect(shortened('x'.repeat(300))).toBe('x'.repeat(300));
});
