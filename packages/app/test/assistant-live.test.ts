/**
 * Stage B of the MCP server (docs/23-mcp.md §8): the socket protocol's checks, the project's
 * answer as main keeps it, the handshake both ways, the endpoint file and the assistant folder's
 * guards (the user's profile on Windows, as strings), main's end of the connection, and the MCP
 * server's link to the window.
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ipc = new Map<string, (...a: unknown[]) => void>();
vi.mock('electron', () => ({ ipcMain: { on: (ch: string, f: (...a: unknown[]) => void) => ipc.set(ch, f) } }));

const { checkLiveRequest, checkProject, LIVE_MAX_EDITS, LIVE_MAX_TEXT, LIVE_PROTOCOL, liveParse, liveStringify } = await import('../src/shared/assistant-api.ts');
const { AssistantGrants, consentQuestion } = await import('../src/main/assistant/grants.ts');
const auth = await import('../src/main/assistant/auth.ts');
const sock = await import('../src/main/assistant/socket.ts');
const { AssistantServer, LIVE_MAX_PENDING } = await import('../src/main/assistant/server.ts');
const { LiveLink, livePagePdf } = await import('../src/mcp/live.ts');
const { LineReader } = await import('../src/mcp/jsonrpc.ts');
const { takeSideBarTicket } = await import('../src/mcp/index.ts');
const { createToolHost, serverCommand } = await import('../src/main/ai/tool-host.ts');

/** `tf`, the command line that runs the MCP server in development. */
const TF = fileURLToPath(new URL('../../cli/src/main.ts', import.meta.url));

let dir: string;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tfa-')));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const req = (op: Record<string, unknown>, id = 1): unknown => ({ type: 'request', id, ...op });

describe('the project message', () => {
  const good = { type: 'project', root: '/Users/a/paper', client: { name: 'Claude Code', version: '2.1' } };
  it('takes a well-formed one', () => {
    const r = checkProject(good);
    expect(r.ok && r.value.client.name).toBe('Claude Code');
    expect(checkProject({ ...good, root: 'C:\\Users\\a\\paper' }).ok).toBe(true);
  });
  it('refuses unknown fields, relative roots and other messages', () => {
    expect(checkProject({ ...good, extra: 1 }).ok).toBe(false);
    expect(checkProject({ ...good, protocol: 1 }).ok).toBe(false);
    expect(checkProject({ ...good, root: 'paper' }).ok).toBe(false);
    expect(checkProject({ ...good, type: 'hello' }).ok).toBe(false);
    expect(checkProject({ type: 'request', id: 1, op: 'state' }).ok).toBe(false);
  });
  it('cleans what the assistant calls itself (control characters, length)', () => {
    const r = checkProject({ ...good, client: { name: `Evil\u202e\nname${'x'.repeat(150)}`, version: '1' } });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.client.name).not.toMatch(/[\n\u202e]/);
      expect(r.value.client.name.length).toBeLessThanOrEqual(60);
    }
  });
  it('takes the side bar’s ticket, 64 lower-case hex digits, and nothing else in its place', () => {
    const ticket = '0123456789abcdef'.repeat(4);
    const r = checkProject({ ...good, ticket });
    expect(r.ok && r.value.ticket).toBe(ticket);
    const plain = checkProject(good);
    expect(plain.ok && 'ticket' in plain.value).toBe(false);
    for (const bad of [ticket.slice(1), `${ticket}0`, ticket.toUpperCase(), `${ticket.slice(1)}g`, '', 7, null, [ticket]]) {
      expect(checkProject({ ...good, ticket: bad }).ok, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('the handshake', () => {
  const key = auth.newKey();
  const cn = auth.newNonce();
  const sn = auth.newNonce();
  const hex = (b: Buffer): string => b.toString('hex');
  it('passes both ways with the same key', () => {
    expect(auth.checkAuthHello({ type: 'hello', protocol: LIVE_PROTOCOL, nonce: hex(cn) }, LIVE_PROTOCOL)?.equals(cn)).toBe(true);
    const challenge = { type: 'challenge', nonce: hex(sn), proof: hex(auth.serverProof(key, cn, sn)) };
    expect(auth.checkChallenge(challenge, key, cn)?.equals(sn)).toBe(true);
    expect(auth.checkClientProof({ type: 'proof', proof: hex(auth.clientProof(key, sn, cn)) }, key, sn, cn)).toBe(true);
  });
  it('fails with a wrong key on either side', () => {
    const other = auth.newKey();
    expect(auth.checkChallenge({ type: 'challenge', nonce: hex(sn), proof: hex(auth.serverProof(other, cn, sn)) }, key, cn)).toBeNull();
    expect(auth.checkClientProof({ type: 'proof', proof: hex(auth.clientProof(other, sn, cn)) }, key, sn, cn)).toBe(false);
  });
  it('takes no replayed proof, and neither side’s proof for the other’s', () => {
    // a proof recorded from one connection, against another connection's nonces
    const sn2 = auth.newNonce();
    const cn2 = auth.newNonce();
    expect(auth.checkClientProof({ type: 'proof', proof: hex(auth.clientProof(key, sn, cn)) }, key, sn2, cn)).toBe(false);
    expect(auth.checkChallenge({ type: 'challenge', nonce: hex(sn), proof: hex(auth.serverProof(key, cn, sn)) }, key, cn2)).toBeNull();
    // main's proof sent back as the client's (a reflection)
    expect(auth.checkClientProof({ type: 'proof', proof: hex(auth.serverProof(key, cn, sn)) }, key, sn, cn)).toBe(false);
  });
  it('reads nonces and proofs only at their length, in lowercase hex', () => {
    for (const nonce of [hex(cn).slice(0, 62), `${hex(cn)}00`, hex(cn).toUpperCase(), `${hex(cn).slice(0, 63)}g`, '', 7, null]) {
      expect(auth.checkAuthHello({ type: 'hello', protocol: LIVE_PROTOCOL, nonce }, LIVE_PROTOCOL), String(nonce)).toBeNull();
    }
    const proof = hex(auth.clientProof(key, sn, cn));
    expect(auth.checkClientProof({ type: 'proof', proof: proof.slice(0, 62) }, key, sn, cn)).toBe(false);
    expect(auth.checkClientProof({ type: 'proof', proof: `${proof}00` }, key, sn, cn)).toBe(false);
    expect(auth.checkClientProof({ type: 'proof', proof, extra: 1 }, key, sn, cn)).toBe(false);
    expect(auth.checkAuthHello({ type: 'hello', protocol: 1, nonce: hex(cn) }, LIVE_PROTOCOL)).toBeNull();
    expect(auth.checkAuthHello({ type: 'hello', protocol: LIVE_PROTOCOL, nonce: hex(cn), root: '/x' }, LIVE_PROTOCOL)).toBeNull();
    expect(() => auth.serverProof(key.subarray(1), cn, sn)).toThrow();
  });
  it('stops answering after 20 failures in a minute, for a minute', () => {
    const l = new auth.AuthLimiter();
    const t = 1_000_000;
    for (let i = 0; i < 19; i++) expect(l.fail(t + i)).toBe(false);
    expect(l.locked(t + 19)).toBe(false);
    expect(l.fail(t + 19)).toBe(true);
    expect(l.locked(t + 20)).toBe(true);
    expect(l.locked(t + 19 + 60_000)).toBe(false);
    // failures spread over more than a minute never add up
    const m = new auth.AuthLimiter();
    for (let i = 0; i < 40; i++) expect(m.fail(t + i * 4000)).toBe(false);
  });
});

describe('requests', () => {
  it('takes each operation in its own shape', () => {
    for (const op of [
      { op: 'state' },
      { op: 'read' },
      { op: 'read', file: 'chapters/one.tex' },
      { op: 'edit', file: 'main.tex', version: 3, edits: [{ old: 'a', new: 'b', line: 2 }] },
      { op: 'insert', text: 'x', version: 0, file: 'main.tex', timeoutMs: 1000 },
      { op: 'replace-selection', text: '', expected: 'sel' },
      { op: 'doc', wait: true, timeoutMs: 5000 },
      { op: 'page', index: 0 },
      { op: 'forward', file: 'main.tex', line: 4 },
      { op: 'inverse', page: 0, x: 72.5, y: 100 },
      { op: 'open', file: 'main.tex', line: 1 },
    ]) {
      const r = checkLiveRequest(req(op));
      expect(r.ok, JSON.stringify(op)).toBe(true);
    }
  });
  it('refuses unknown operations and fields, giving the id back for the error', () => {
    const a = checkLiveRequest(req({ op: 'save', file: 'main.tex' }, 7));
    expect(a.ok).toBe(false);
    expect(a.id).toBe(7);
    expect(checkLiveRequest(req({ op: 'state', file: 'x' })).ok).toBe(false);
    expect(checkLiveRequest(req({ op: 'edit', file: 'main.tex', version: 1, edits: [{ old: 'a', new: 'b', at: 0 }] })).ok).toBe(false);
    expect(checkLiveRequest(req({ op: 'state' }, 0)).ok).toBe(false);
  });
  it('confines files to the project', () => {
    for (const file of ['../x.tex', '/etc/passwd', 'a/../../b', '', 'C:\\x']) expect(checkLiveRequest(req({ op: 'read', file })).ok, file).toBe(false);
  });
  it('bounds edits, texts and waits', () => {
    const many = Array.from({ length: LIVE_MAX_EDITS + 1 }, () => ({ old: 'a', new: 'b' }));
    expect(checkLiveRequest(req({ op: 'edit', file: 'm.tex', version: 1, edits: many })).ok).toBe(false);
    expect(checkLiveRequest(req({ op: 'edit', file: 'm.tex', version: 1, edits: [] })).ok).toBe(false);
    expect(checkLiveRequest(req({ op: 'edit', file: 'm.tex', edits: [{ old: 'a', new: 'b' }] })).ok).toBe(false);
    // an empty old reaches the window, which takes it only for a file that has no text yet
    expect(checkLiveRequest(req({ op: 'edit', file: 'm.tex', version: 1, edits: [{ old: '', new: 'b' }] })).ok).toBe(true);
    expect(checkLiveRequest(req({ op: 'edit', file: 'm.tex', version: 1, edits: [{ old: 'x'.repeat(LIVE_MAX_TEXT + 1), new: 'b' }] })).ok).toBe(false);
    expect(checkLiveRequest(req({ op: 'insert', text: 'x'.repeat(LIVE_MAX_TEXT + 1) })).ok).toBe(false);
    expect(checkLiveRequest(req({ op: 'doc', timeoutMs: 10_000_000 })).ok).toBe(false);
    expect(checkLiveRequest(req({ op: 'inverse', page: 0, x: Number.NaN, y: 0 })).ok).toBe(false);
  });
});

describe('bytes on the socket', () => {
  it('carry Uint8Arrays as base64 and back', () => {
    const v = { a: new Uint8Array([0, 1, 255]), b: [{ c: new Uint8Array(0) }], d: 'x' };
    const back = liveParse(liveStringify(v)) as typeof v;
    expect([...back.a]).toEqual([0, 1, 255]);
    expect(back.b[0]!.c).toBeInstanceOf(Uint8Array);
    expect(back.d).toBe('x');
  });
});

describe('the project’s answer', () => {
  it('is kept per project, forgotten on request, and private to the user', () => {
    const g = new AssistantGrants(path.join(dir, 'settings'));
    const project = fs.mkdtempSync(path.join(dir, 'p-'));
    let changes = 0;
    g.onChange(() => changes++);
    expect(g.answer(project)).toBeNull();
    g.set(project, 'allow', 'Claude Code');
    expect(g.answer(project)).toBe('allow');
    expect(fs.statSync(g.file).mode & 0o777).toBe(0o600);
    g.set(project, 'deny', 'Claude Code');
    expect(g.answer(project)).toBe('deny');
    expect(g.forget(project)).toBe(true);
    expect(g.answer(project)).toBeNull();
    expect(g.forget(project)).toBe(false);
    expect(changes).toBe(3);
  });
  it('is never written inside the project it is for', () => {
    const project = fs.mkdtempSync(path.join(dir, 'p-'));
    const g = new AssistantGrants(path.join(project, '.texforge'));
    expect(() => g.set(project, 'allow', 'x')).toThrow();
  });
  it('is never written inside the project, however the paths are spelt (a link on the way, the temporary folder’s own link)', () => {
    // the project by a path that is not its real one (on macOS /var is a link to /private/var)
    const loose = fs.mkdtempSync(path.join(os.tmpdir(), 'tfg-'));
    try {
      expect(() => new AssistantGrants(path.join(loose, '.texforge')).set(loose, 'allow', 'x')).toThrow(/inside the project/);
      expect(() => new AssistantGrants(path.join(fs.realpathSync(loose), 'sub')).set(loose, 'allow', 'x')).toThrow(/inside the project/);
    } finally {
      fs.rmSync(loose, { recursive: true, force: true });
    }
    // the settings folder reached through a linked parent folder that leads into the project
    const project = fs.mkdtempSync(path.join(dir, 'p-'));
    const link = path.join(dir, 'link');
    fs.symlinkSync(project, link);
    expect(() => new AssistantGrants(path.join(link, 'settings')).set(project, 'allow', 'x')).toThrow(/inside the project/);
    expect(() => new AssistantGrants(path.join(dir, 'settings')).set(link, 'allow', 'x')).not.toThrow();
  });
  it('is written through no link put where its temporary file would be', () => {
    const settings = path.join(dir, 'settings');
    fs.mkdirSync(settings);
    const g = new AssistantGrants(settings);
    const proj = fs.mkdtempSync(path.join(dir, 'p-'));
    const victim = path.join(dir, 'victim.txt');
    fs.writeFileSync(victim, 'keep');
    // the name the temporary file had (pid only), made a link to another file
    fs.symlinkSync(victim, `${g.file}.${process.pid}.tmp`);
    g.set(proj, 'allow', 'Test');
    expect(fs.readFileSync(victim, 'utf8')).toBe('keep');
    expect(fs.lstatSync(g.file).isFile()).toBe(true);
    expect(fs.statSync(g.file).mode & 0o777).toBe(0o600);
    expect(g.answer(proj)).toBe('allow');
    expect(fs.readdirSync(settings).filter((n) => n.endsWith('.tmp') && !n.endsWith(`${process.pid}.tmp`))).toEqual([]);
  });
  it('ignores a damaged file', () => {
    const g = new AssistantGrants(dir);
    fs.writeFileSync(g.file, '{"projects": {"relative": {"answer": "allow"}, "/x": {"answer": "yes"}}}');
    expect(g.answer('/x')).toBeNull();
  });
  it('is asked with Don’t Allow as the default', () => {
    const q = consentQuestion('paper', 'Claude Code', false);
    expect(q.buttons[q.defaultId]).toMatch(/Don.t Allow/);
    expect(q.cancelId).toBe(q.defaultId);
    expect(q.detail).toMatch(/Undo/);
    expect(q.detail).toMatch(/save/);
  });
});

describe('the assistant folder and the endpoint file', () => {
  it('is made for the user only, and refuses a link in its place', () => {
    const d = path.join(dir, 'a');
    sock.prepareSocketDir(d, 'darwin');
    expect(fs.statSync(d).mode & 0o777).toBe(0o700);
    fs.chmodSync(d, 0o755);
    sock.prepareSocketDir(d, 'darwin');
    expect(fs.statSync(d).mode & 0o777).toBe(0o700);
    const l = path.join(dir, 'l');
    fs.symlinkSync(d, l);
    expect(() => sock.prepareSocketDir(l, 'darwin')).toThrow(sock.SocketRefused);
  });
  it('replaces a stale socket, and leaves one that answers', async () => {
    const d = path.join(dir, 's');
    sock.prepareSocketDir(d);
    const file = path.join(d, 'x.sock');
    const live = net.createServer().listen(file);
    await new Promise((r) => live.once('listening', r));
    expect(await sock.clearStale(file)).toBe(false);
    expect(fs.existsSync(file)).toBe(true);
    await new Promise((r) => live.close(r));
    fs.writeFileSync(file, '');
    expect(await sock.clearStale(file)).toBe(true);
    expect(fs.existsSync(file)).toBe(false);
    sock.removeSocket(file);
    expect(fs.existsSync(d)).toBe(false);
  });
  it('proves a listener by the old key, not by its answering', async () => {
    const data = path.join(dir, 'd');
    const { server, logs, turnOff } = makeMain(data);
    await server.start();
    const e = sock.readEndpoint(data, 'darwin');
    if (!e.ok) throw new Error(e.why);
    expect(await sock.endpointProves(e.endpoint.endpoint, e.endpoint.key)).toBe(true);
    expect(await sock.endpointProves(e.endpoint.endpoint, auth.newKey().toString('hex'))).toBe(false);
    await tick(100);
    // proved: the listener counted no failed handshake for it
    expect(logs.filter((l) => /wrong proof|did not prove/.test(l)).length).toBe(0);
    turnOff();
    // something that answers without the key: silent, with garbage, and nothing there
    const silent = path.join(dir, 'silent.sock');
    const s1 = net.createServer(() => undefined).listen(silent);
    await new Promise((r) => s1.once('listening', r));
    expect(await sock.endpointProves(silent, e.endpoint.key, 300)).toBe(false);
    const noisy = path.join(dir, 'noisy.sock');
    const s2 = net.createServer((s) => s.on('error', () => undefined).on('data', () => s.write(`${'x'.repeat(10_000)}\n`))).listen(noisy);
    await new Promise((r) => s2.once('listening', r));
    expect(await sock.endpointProves(noisy, e.endpoint.key)).toBe(false);
    expect(await sock.endpointProves(path.join(dir, 'none.sock'), e.endpoint.key)).toBe(false);
    s1.close();
    s2.close();
  });
  it('removes only its own endpoint file, even one renamed into its place while it looks', () => {
    const d = path.join(dir, 'e');
    sock.prepareSocketDir(d);
    const file = path.join(d, 'endpoint.json');
    const mine = 'a'.repeat(64);
    const theirs = 'b'.repeat(64);
    const write = (key: string) => sock.writeEndpoint(file, { endpoint: '/x', key, pid: 1, version: sock.ENDPOINT_VERSION });
    write(mine);
    // another TeXforge renames its file into place just as this one reads
    const real = fs.readFileSync;
    let raced = false;
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, o?: unknown) => {
      const r = real(p, o as never);
      if (!raced) {
        raced = true;
        write(theirs);
      }
      return r;
    }) as typeof fs.readFileSync);
    try {
      sock.removeEndpoint(file, mine);
    } finally {
      spy.mockRestore();
    }
    expect(raced).toBe(true);
    expect((JSON.parse(fs.readFileSync(file, 'utf8')) as { key: string }).key).toBe(theirs);
    // another's is left; its own goes, with the folder
    sock.removeEndpoint(file, mine);
    expect(fs.existsSync(file)).toBe(true);
    sock.removeEndpoint(file, theirs);
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.existsSync(d)).toBe(false);
    // a link in its place, to a file with its key: not followed, and left
    sock.prepareSocketDir(d);
    const elsewhere = path.join(dir, 'elsewhere.json');
    fs.writeFileSync(elsewhere, JSON.stringify({ endpoint: '/x', key: mine, pid: 1, version: 1 }));
    fs.symlinkSync(elsewhere, file);
    sock.removeEndpoint(file, mine);
    expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
    expect(fs.readdirSync(d)).toEqual(['endpoint.json']);
  });
  it('is where the server looks', () => {
    expect(sock.liveSocketPath('/data')).toBe(path.join('/data', 'assistant', 'live.sock'));
    expect(sock.endpointFile('/data')).toBe(path.join('/data', 'assistant', 'endpoint.json'));
    expect(sock.SOCKET_PATH_MAX).toBeLessThanOrEqual(104);
    const a = sock.newPipeName();
    expect(a).toMatch(sock.PIPE_NAME);
    expect(a).not.toBe(sock.newPipeName());
  });
  it('holds the endpoint and the key, mode 0600, written atomically, read back with the checks', () => {
    const data = path.join(dir, 'data');
    const d = sock.liveDir(data);
    sock.prepareSocketDir(d);
    const key = auth.newKey().toString('hex');
    const e = { endpoint: sock.liveSocketPath(data), key, pid: process.pid, version: sock.ENDPOINT_VERSION };
    sock.writeEndpoint(sock.endpointFile(data), e);
    expect(fs.statSync(sock.endpointFile(data)).mode & 0o777).toBe(0o600);
    expect(fs.statSync(d).mode & 0o777).toBe(0o700);
    expect(fs.readdirSync(d)).toEqual(['endpoint.json']);
    expect(JSON.parse(fs.readFileSync(sock.endpointFile(data), 'utf8'))).toEqual(e);
    expect(sock.readEndpoint(data, 'darwin')).toEqual({ ok: true, endpoint: e });
    // written again: replaced whole
    const e2 = { ...e, key: auth.newKey().toString('hex') };
    sock.writeEndpoint(sock.endpointFile(data), e2);
    expect(sock.readEndpoint(data, 'darwin')).toEqual({ ok: true, endpoint: e2 });
    // removed only by its own listener
    sock.removeEndpoint(sock.endpointFile(data), key);
    expect(fs.existsSync(sock.endpointFile(data))).toBe(true);
    sock.removeEndpoint(sock.endpointFile(data), e2.key);
    expect(fs.existsSync(d)).toBe(false);
    expect(sock.readEndpoint(data, 'darwin')).toMatchObject({ ok: false, missing: true });
  });
  it('is not read when it is not private, is a link, or is not as main writes it', () => {
    const data = path.join(dir, 'data');
    const d = sock.liveDir(data);
    sock.prepareSocketDir(d);
    const file = sock.endpointFile(data);
    const e = { endpoint: sock.liveSocketPath(data), key: auth.newKey().toString('hex'), pid: 42, version: 1 };
    sock.writeEndpoint(file, e);
    fs.chmodSync(file, 0o640);
    expect(sock.readEndpoint(data, 'darwin')).toMatchObject({ ok: false, missing: false, why: expect.stringMatching(/not private/) });
    fs.chmodSync(file, 0o600);
    fs.chmodSync(d, 0o750);
    expect(sock.readEndpoint(data, 'darwin')).toMatchObject({ ok: false, why: expect.stringMatching(/not private/) });
    fs.chmodSync(d, 0o700);
    const elsewhere = path.join(dir, 'elsewhere.json');
    fs.renameSync(file, elsewhere);
    fs.symlinkSync(elsewhere, file);
    expect(sock.readEndpoint(data, 'darwin').ok).toBe(false);
    fs.unlinkSync(file);
    const bad = (x: Record<string, unknown>): boolean => {
      fs.writeFileSync(file, JSON.stringify(x), { mode: 0o600 });
      return sock.readEndpoint(data, 'darwin').ok;
    };
    expect(bad(e)).toBe(true);
    expect(bad({ ...e, key: e.key.slice(2) })).toBe(false);
    expect(bad({ ...e, key: `${e.key}00` })).toBe(false);
    expect(bad({ ...e, key: e.key.toUpperCase() })).toBe(false);
    expect(bad({ ...e, endpoint: '/tmp/other.sock' })).toBe(false);
    expect(bad({ ...e, version: 2 })).toBe(false);
    expect(bad({ ...e, pid: -1 })).toBe(false);
    expect(bad({ ...e, extra: true })).toBe(false);
    // on Windows, only a pipe of TeXforge's kind
    const text = (endpoint: string): string => JSON.stringify({ ...e, endpoint });
    expect(sock.parseEndpoint(text('\\\\.\\pipe\\texforge-assistant-0123456789abcdef0123456789abcdef'), 'win32', 'x')).not.toBeNull();
    expect(sock.parseEndpoint(text('\\\\.\\pipe\\texforge-assistant-0123'), 'win32', 'x')).toBeNull();
    expect(sock.parseEndpoint(text('\\\\server\\pipe\\texforge-assistant-0123456789abcdef0123456789abcdef'), 'win32', 'x')).toBeNull();
    expect(sock.parseEndpoint(text('C:\\Users\\a\\x.sock'), 'win32', 'x')).toBeNull();
  });
});

describe('the user’s profile (Windows)', () => {
  const home = 'C:\\Users\\Ann';
  it('takes folders inside it, whatever the case', () => {
    expect(sock.insideFolder('C:\\Users\\Ann\\AppData\\Local\\TeXforge\\assistant', home, 'win32')).toBe(true);
    expect(sock.insideFolder('c:\\users\\ann\\appdata\\roaming\\texforge', home, 'win32')).toBe(true);
    expect(sock.insideFolder('\\\\?\\C:\\Users\\Ann\\AppData\\Local\\TeXforge', home, 'win32')).toBe(true);
    expect(sock.insideFolder('C:\\Users\\Ann', home, 'win32')).toBe(true);
  });
  it('refuses folders outside it: another user, another drive, a network share, a look-alike name', () => {
    for (const p of [
      'C:\\Users\\Bob\\AppData\\Local\\TeXforge',
      'C:\\Users\\Ann2\\AppData',
      'C:\\Users\\Ann..\\x',
      'D:\\TeXforge',
      'C:\\texforge-portable\\data',
      'C:\\Users',
      '\\\\server\\share\\Ann\\TeXforge',
      '\\\\?\\UNC\\server\\share\\TeXforge',
      'C:\\Users\\Ann\\..\\Bob',
      'TeXforge',
    ]) expect(sock.insideFolder(p, home, 'win32'), p).toBe(false);
  });
  it('is checked by real path, for the settings folder and the data folder both', () => {
    const profile = path.join(dir, 'profile');
    const data = path.join(profile, 'AppData', 'Local', 'TeXforge', 'assistant');
    const settings = path.join(profile, 'AppData', 'Roaming', 'TeXforge');
    fs.mkdirSync(settings, { recursive: true });
    sock.prepareSocketDir(data, 'win32', { home: profile, userData: settings });
    // a data folder moved out of the profile, reached through a link from inside it: refused
    const out = path.join(dir, 'portable');
    fs.mkdirSync(out);
    const link = path.join(profile, 'linked');
    fs.symlinkSync(out, link);
    expect(() => sock.checkProfile(link, { home: profile, userData: settings })).toThrow(/not inside your user profile/);
    expect(() => sock.prepareSocketDir(path.join(out, 'assistant'), 'win32', { home: profile, userData: settings })).toThrow(/data folder .* not inside your user profile/);
    expect(() => sock.prepareSocketDir(data, 'win32', { home: profile, userData: out })).toThrow(/settings folder .* not inside your user profile/);
  });
});

// ---------------------------------------------------------------- main's end of the connection

/** A main with no windows: the handshake, then the project message (refused: no window). */
function makeMain(data: string, o: { platform?: NodeJS.Platform; home?: string; userData?: string; authMs?: number; stallMs?: number; record?: unknown; records?: unknown[] } = {}) {
  const logs: string[] = [];
  const listeners: Array<(s: { assistant: { mcp: boolean; connect: boolean; reviewEdits: boolean } }) => void> = [];
  const value = { assistant: { mcp: true, connect: true, reviewEdits: false } };
  const settings = { get: () => value, onChange: (f: (typeof listeners)[number]) => listeners.push(f) };
  const listener = (s: typeof value): void => listeners.forEach((f) => f(s));
  const sent: Array<{ record: unknown; event: string; payload: Record<string, unknown> }> = [];
  const open = o.records ?? (o.record ? [o.record] : []);
  let changed: () => void = () => undefined;
  const windows = { all: () => open, onChanged: (f: () => void) => (changed = f), fromSender: () => o.record ?? null, send: (record: unknown, event: string, payload: Record<string, unknown>) => void sent.push({ record, event, payload }) };
  const grants = new AssistantGrants(path.join(data, 'settings'));
  const server = new AssistantServer({
    windows: windows as never,
    settings: settings as never,
    grants,
    dataDir: data,
    userData: o.userData ?? data,
    headless: true,
    log: (l) => logs.push(l),
    ...(o.platform ? { platform: o.platform } : {}),
    ...(o.home ? { home: o.home } : {}),
    ...(o.authMs ? { authMs: o.authMs } : {}),
    ...(o.stallMs ? { stallMs: o.stallMs } : {}),
  });
  const turnOff = (): void => {
    value.assistant.connect = false;
    listener(value);
  };
  /** MCP support on or off (the window's own setting left as it is). */
  const setMcp = (on: boolean): void => {
    value.assistant.mcp = on;
    listener(value);
  };
  return { server, logs, turnOff, setMcp, grants, sent, windows: { open, changed: () => changed() } };
}

/** A raw client on main's endpoint: lines in, lines out, and whether main closed. */
function rawClient(endpoint: string) {
  const s = net.connect(endpoint);
  const lines: Array<Record<string, unknown>> = [];
  let closed = false;
  const r = new LineReader((l) => lines.push(JSON.parse(l) as Record<string, unknown>), () => undefined, 1 << 20);
  s.on('data', (c: Buffer) => r.push(c));
  s.on('close', () => (closed = true));
  s.on('error', () => undefined);
  const send = (v: unknown): void => void s.write(`${JSON.stringify(v)}\n`);
  const until = async (f: () => boolean, ms = 3000): Promise<void> => {
    const end = Date.now() + ms;
    while (!f()) {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((res) => setTimeout(res, 10));
    }
  };
  return { s, lines, send, until, closed: () => closed };
}

/** A client through the handshake and the project message, with the key from `data`'s endpoint file. */
async function liveClient(data: string, root: string, more: { ticket?: string; name?: string } = {}) {
  const e = sock.readEndpoint(data, 'darwin');
  if (!e.ok) throw new Error(e.why);
  const key = Buffer.from(e.endpoint.key, 'hex');
  const c = rawClient(e.endpoint.endpoint);
  const cn = auth.newNonce();
  c.send({ type: 'hello', protocol: LIVE_PROTOCOL, nonce: cn.toString('hex') });
  await c.until(() => c.lines.length === 1);
  c.send({ type: 'proof', proof: auth.clientProof(key, auth.checkChallenge(c.lines[0], key, cn)!, cn).toString('hex') });
  await c.until(() => c.lines.length === 2);
  c.send({ type: 'project', root, client: { name: more.name ?? 'Test', version: '1' }, ...(more.ticket !== undefined ? { ticket: more.ticket } : {}) });
  await c.until(() => c.lines.length === 3);
  return c;
}

const tick = (ms: number): Promise<void> => new Promise((res) => setTimeout(res, ms));

describe('main’s end: the handshake before anything else', () => {
  it('writes the endpoint file while it listens, and removes it when turned off', async () => {
    const data = path.join(dir, 'd');
    const { server, turnOff } = makeMain(data);
    await server.start();
    expect(server.status.state).toBe('listening');
    const e = sock.readEndpoint(data, 'darwin');
    expect(e.ok && e.endpoint.endpoint).toBe(server.socketPath);
    expect(fs.statSync(server.endpointFile).mode & 0o777).toBe(0o600);
    expect(fs.statSync(server.socketPath).mode & 0o777).toBe(0o600);
    turnOff();
    await new Promise((res) => setTimeout(res, 50));
    expect(fs.existsSync(server.endpointFile)).toBe(false);
    expect(fs.existsSync(server.socketPath)).toBe(false);
  });
  it('does not listen while MCP support is off, whatever the window’s setting; stops when it is turned off, and starts again when on', async () => {
    const data = path.join(dir, 'd');
    const { server, setMcp, turnOff } = makeMain(data);
    setMcp(false);
    await server.start();
    expect(server.status.state).toBe('off');
    expect(fs.existsSync(server.endpointFile)).toBe(false);
    expect(server.words()).toBe('Off: MCP support is turned off, so no assistant can use TeXforge.');
    setMcp(true);
    for (let i = 0; i < 100 && server.status.state !== 'listening'; i++) await tick(10);
    expect(server.status.state).toBe('listening');
    expect(fs.existsSync(server.endpointFile)).toBe(true);
    // a client connected when it goes is told why
    const e = sock.readEndpoint(data, 'darwin');
    if (!e.ok) throw new Error(e.why);
    const c = rawClient(e.endpoint.endpoint);
    await tick(20);
    setMcp(false);
    for (let i = 0; i < 100 && (fs.existsSync(server.endpointFile) || !c.closed()); i++) await tick(10);
    expect(fs.existsSync(server.endpointFile)).toBe(false);
    expect(fs.existsSync(server.socketPath)).toBe(false);
    expect(c.closed()).toBe(true);
    expect(server.status.state).toBe('off');
    turnOff();
  });
  it('proves itself, takes the client’s proof, and only then hears the project', async () => {
    const data = path.join(dir, 'd');
    const { server, turnOff } = makeMain(data);
    await server.start();
    const e = sock.readEndpoint(data, 'darwin');
    if (!e.ok) throw new Error(e.why);
    const key = Buffer.from(e.endpoint.key, 'hex');
    const c = rawClient(e.endpoint.endpoint);
    const cn = auth.newNonce();
    c.send({ type: 'hello', protocol: LIVE_PROTOCOL, nonce: cn.toString('hex') });
    await c.until(() => c.lines.length === 1);
    const sn = auth.checkChallenge(c.lines[0], key, cn);
    expect(sn).not.toBeNull();
    c.send({ type: 'proof', proof: auth.clientProof(key, sn!, cn).toString('hex') });
    await c.until(() => c.lines.length === 2);
    expect(c.lines[1]).toEqual({ type: 'authenticated' });
    c.send({ type: 'project', root: dir, client: { name: 'Test', version: '1' } });
    await c.until(() => c.lines.length === 3);
    expect(c.lines[2]).toMatchObject({ type: 'refused', reason: 'no-window' });
    turnOff();
  });
  it('says nothing to a client with the wrong key, and nothing before the handshake', async () => {
    const data = path.join(dir, 'd');
    const { server, logs, turnOff } = makeMain(data);
    await server.start();
    const e = sock.readEndpoint(data, 'darwin');
    if (!e.ok) throw new Error(e.why);
    // the project first: closed, nothing said
    const a = rawClient(e.endpoint.endpoint);
    a.send({ type: 'project', root: dir, client: { name: 'Test', version: '1' } });
    await a.until(a.closed);
    expect(a.lines).toEqual([]);
    // a wrong key: the challenge (a nonce and main's proof, nothing more), then closed
    const b = rawClient(e.endpoint.endpoint);
    const cn = auth.newNonce();
    b.send({ type: 'hello', protocol: LIVE_PROTOCOL, nonce: cn.toString('hex') });
    await b.until(() => b.lines.length === 1);
    expect(Object.keys(b.lines[0]!).sort()).toEqual(['nonce', 'proof', 'type']);
    const sn = Buffer.from(String(b.lines[0]!.nonce), 'hex');
    b.send({ type: 'proof', proof: auth.clientProof(auth.newKey(), sn, cn).toString('hex') });
    await b.until(b.closed);
    expect(b.lines.length).toBe(1);
    // a proof replayed from another connection
    const c = rawClient(e.endpoint.endpoint);
    c.send({ type: 'hello', protocol: LIVE_PROTOCOL, nonce: cn.toString('hex') });
    await c.until(() => c.lines.length === 1);
    c.send({ type: 'proof', proof: auth.clientProof(Buffer.from(e.endpoint.key, 'hex'), sn, cn).toString('hex') });
    await c.until(c.closed);
    expect(c.lines.length).toBe(1);
    // a short nonce, and a long one
    for (const nonce of [cn.toString('hex').slice(2), `${cn.toString('hex')}00`]) {
      const d = rawClient(e.endpoint.endpoint);
      d.send({ type: 'hello', protocol: LIVE_PROTOCOL, nonce });
      await d.until(d.closed);
      expect(d.lines).toEqual([]);
    }
    // too much before the handshake
    const f = rawClient(e.endpoint.endpoint);
    f.s.write('x'.repeat(auth.AUTH_MAX_BYTES + 10));
    await f.until(f.closed);
    expect(f.lines).toEqual([]);
    expect(logs.filter((l) => /closed$/.test(l)).length).toBe(6);
    turnOff();
  });
  it('closes a connection that does not prove itself in time', async () => {
    const data = path.join(dir, 'd');
    const { server, logs, turnOff } = makeMain(data, { authMs: 200 });
    await server.start();
    const c = rawClient(server.socketPath);
    const t = Date.now();
    await c.until(c.closed, 3000);
    expect(Date.now() - t).toBeGreaterThanOrEqual(150);
    expect(c.lines).toEqual([]);
    expect(logs.some((l) => /did not prove itself in time/.test(l))).toBe(true);
    turnOff();
  });
  it('stops answering after 20 failed handshakes in a minute, and says so in its log', async () => {
    const data = path.join(dir, 'd');
    const { server, logs, turnOff } = makeMain(data);
    await server.start();
    for (let i = 0; i < auth.AUTH_MAX_FAILURES; i++) {
      const c = rawClient(server.socketPath);
      c.send({ type: 'hello', protocol: LIVE_PROTOCOL, nonce: 'bad' });
      await c.until(c.closed);
    }
    expect(logs.some((l) => /too many failed handshakes/.test(l))).toBe(true);
    // a client with the right key is not answered now either
    const c = rawClient(server.socketPath);
    c.send({ type: 'hello', protocol: LIVE_PROTOCOL, nonce: auth.newNonce().toString('hex') });
    await c.until(c.closed);
    expect(c.lines).toEqual([]);
    turnOff();
  });
  it('forgets the project’s Allow on Disconnect, not when an assistant merely goes', async () => {
    const data = path.join(dir, 'd');
    const proj = fs.mkdtempSync(path.join(dir, 'p-'));
    const record = { project: { root: proj, name: 'paper' }, win: { isDestroyed: () => false, webContents: { on: () => undefined } } };
    const { server, grants, turnOff } = makeMain(data, { record });
    grants.set(proj, 'allow', 'Test');
    await server.start();
    const e = sock.readEndpoint(data, 'darwin');
    if (!e.ok) throw new Error(e.why);
    const key = Buffer.from(e.endpoint.key, 'hex');
    const connect = async () => {
      const c = rawClient(e.endpoint.endpoint);
      const cn = auth.newNonce();
      c.send({ type: 'hello', protocol: LIVE_PROTOCOL, nonce: cn.toString('hex') });
      await c.until(() => c.lines.length === 1);
      c.send({ type: 'proof', proof: auth.clientProof(key, auth.checkChallenge(c.lines[0], key, cn)!, cn).toString('hex') });
      await c.until(() => c.lines.length === 2);
      c.send({ type: 'project', root: proj, client: { name: 'Test', version: '1' } });
      await c.until(() => c.lines.length === 3);
      return c;
    };
    const a = await connect();
    expect(a.lines[2]).toMatchObject({ type: 'welcome', project: 'paper' });
    expect(server.clientsOf(record as never)).toEqual(['Test']);
    // the assistant's process ends: the answer stays
    a.s.destroy();
    await a.until(() => server.clientsOf(record as never).length === 0);
    expect(grants.answer(proj)).toBe('allow');
    // the user's Disconnect (the window's IPC): bye, and the answer forgotten
    const b = await connect();
    expect(b.lines[2]).toMatchObject({ type: 'welcome' });
    ipc.get('assistant:disconnect')!({ sender: {}, senderFrame: { url: '' } });
    await b.until(() => b.lines.length === 4);
    expect(b.lines[3]).toMatchObject({ type: 'bye', reason: 'disconnected' });
    expect(String(b.lines[3]!.message)).toMatch(/ask the user again/);
    expect(grants.answer(proj)).toBeNull();
    turnOff();
  });
  it('shows every edit for review first in a project allowed to run programs, whatever the setting', async () => {
    const data = path.join(dir, 'd');
    const proj = fs.mkdtempSync(path.join(dir, 'p-'));
    const build = { nativePrograms: false };
    const record = { project: { root: proj, name: 'paper', build }, win: { isDestroyed: () => false, webContents: { on: () => undefined } } };
    const { server, grants, turnOff, sent } = makeMain(data, { record });
    grants.set(proj, 'allow', 'Test');
    await server.start();
    const e = sock.readEndpoint(data, 'darwin');
    if (!e.ok) throw new Error(e.why);
    const key = Buffer.from(e.endpoint.key, 'hex');
    const connect = async () => {
      const c = rawClient(e.endpoint.endpoint);
      const cn = auth.newNonce();
      c.send({ type: 'hello', protocol: LIVE_PROTOCOL, nonce: cn.toString('hex') });
      await c.until(() => c.lines.length === 1);
      c.send({ type: 'proof', proof: auth.clientProof(key, auth.checkChallenge(c.lines[0], key, cn)!, cn).toString('hex') });
      await c.until(() => c.lines.length === 2);
      c.send({ type: 'project', root: proj, client: { name: 'Test', version: '1' } });
      await c.until(() => c.lines.length === 3);
      return c;
    };
    const edit = { op: 'insert', text: 'x' };
    const requests = () => sent.filter((s) => s.event === 'assistant-request').map((s) => s.payload);
    // the setting off and no programs: made at once
    const a = await connect();
    expect(a.lines[2]).toMatchObject({ type: 'welcome', review: false });
    a.send(req(edit, 1));
    await a.until(() => requests().length === 1);
    expect(requests()[0]).toMatchObject({ op: 'insert', review: false });
    // the project allowed to run programs while connected: the next edit is for review
    build.nativePrograms = true;
    a.send(req(edit, 2));
    await a.until(() => requests().length === 2);
    expect(requests()[1]).toMatchObject({ op: 'insert', review: true });
    a.s.destroy();
    await a.until(() => server.clientsOf(record as never).length === 0);
    // and an assistant connecting now is told so
    const b = await connect();
    expect(b.lines[2]).toMatchObject({ type: 'welcome', review: true });
    turnOff();
  });
  it('makes its socket 0600 without changing the process’s umask (which every other file main makes would get)', async () => {
    const data = path.join(dir, 'd');
    const { server, turnOff } = makeMain(data);
    const umask = vi.spyOn(process, 'umask');
    try {
      await server.start();
      expect(umask.mock.calls.filter((a) => a.length > 0)).toEqual([]);
    } finally {
      umask.mockRestore();
    }
    expect(server.status.state).toBe('listening');
    expect(fs.statSync(server.socketPath).mode & 0o777).toBe(0o600);
    turnOff();
  });
  it('closes a connection over the number waiting to prove themselves, and takes one again when there is room', async () => {
    const data = path.join(dir, 'd');
    const { server, logs, turnOff } = makeMain(data);
    await server.start();
    const waiting: Array<ReturnType<typeof rawClient>> = [];
    for (let i = 0; i < LIVE_MAX_PENDING; i++) {
      const c = rawClient(server.socketPath);
      await new Promise((res) => c.s.once('connect', res));
      waiting.push(c);
    }
    await tick(100);
    const extra = rawClient(server.socketPath);
    await extra.until(extra.closed, 1000);
    expect(extra.lines).toEqual([]);
    expect(waiting.some((c) => c.closed())).toBe(false);
    expect(logs.some((l) => /waiting to prove themselves/.test(l))).toBe(true);
    // one goes: room for another, which is answered
    waiting.shift()!.s.destroy();
    await tick(100);
    const next = rawClient(server.socketPath);
    next.send({ type: 'hello', protocol: LIVE_PROTOCOL, nonce: auth.newNonce().toString('hex') });
    await next.until(() => next.lines.length === 1);
    expect(next.lines[0]).toMatchObject({ type: 'challenge' });
    for (const c of [...waiting, next]) c.s.destroy();
    turnOff();
  });
  it('reads no more requests from an assistant that does not read its answers, and closes it', async () => {
    const data = path.join(dir, 'd');
    const proj = fs.mkdtempSync(path.join(dir, 'p-'));
    const record = { project: { root: proj, name: 'paper' }, win: { isDestroyed: () => false, webContents: { on: () => undefined } } };
    const { server, grants, logs, sent, turnOff } = makeMain(data, { record, stallMs: 400 });
    grants.set(proj, 'allow', 'Test');
    await server.start();
    const c = await liveClient(data, proj);
    expect(c.lines[2]).toMatchObject({ type: 'welcome' });
    const requests = () => sent.filter((s) => s.event === 'assistant-request').map((s) => s.payload);
    const answer = (nonce: unknown, text: string) => ipc.get('assistant:answer')!({ sender: {}, senderFrame: { url: '' } }, nonce, { ok: true, result: { text } });
    c.send(req({ op: 'read' }, 1));
    c.send(req({ op: 'read' }, 2));
    await c.until(() => requests().length === 2);
    // the assistant stops reading; an answer larger than what may wait unread
    c.s.pause();
    answer(requests()[0]!.nonce, 'x'.repeat(4 << 20));
    await tick(50);
    c.send(req({ op: 'read' }, 3));
    await tick(150);
    expect(requests().length).toBe(2);
    await c.until(() => server.clientsOf(record as never).length === 0, 3000);
    expect(logs.some((l) => /did not read its answers; closed/.test(l))).toBe(true);
    // a late answer for it goes nowhere
    answer(requests()[1]!.nonce, 'late');
    c.s.destroy();
    turnOff();
  });
  it('keeps no answer when the window closes while the question is up, and asks again next time', async () => {
    const data = path.join(dir, 'd');
    const proj = fs.mkdtempSync(path.join(dir, 'p-'));
    let destroyed = false;
    const record = { project: { root: proj, name: 'paper' }, win: { isDestroyed: () => destroyed, webContents: { on: () => undefined } } };
    const { server, grants, turnOff } = makeMain(data, { record });
    await server.start();
    const seams = globalThis as { texforgePromptSeam?: (purpose: string) => number };
    let asked = 0;
    seams.texforgePromptSeam = () => {
      asked++;
      // the window closes while the question is up; the dialog then gives its cancel button
      destroyed = true;
      return 1;
    };
    try {
      const a = await liveClient(data, proj);
      expect(a.lines[2]).toMatchObject({ type: 'refused', reason: 'no-window' });
      expect(grants.answer(proj)).toBeNull();
      // the window again: the question is asked again
      destroyed = false;
      seams.texforgePromptSeam = () => {
        asked++;
        return 0;
      };
      const b = await liveClient(data, proj);
      expect(b.lines[2]).toMatchObject({ type: 'welcome' });
      expect(asked).toBe(2);
      expect(grants.answer(proj)).toBe('allow');
      b.s.destroy();
    } finally {
      delete seams.texforgePromptSeam;
      turnOff();
    }
  });
  it('on Windows, listens on a fresh pipe when the old pipe’s name answers without the old key, and leaves a TeXforge that proves it', async () => {
    const profile = path.join(dir, 'profile');
    const data = path.join(profile, 'data');
    fs.mkdirSync(profile);
    // on this system a pipe name is a socket's name in the current folder: the temporary one
    const cwd = process.cwd();
    process.chdir(dir);
    const squatter = net.createServer((s) => s.on('error', () => undefined).on('data', () => s.write('{"type":"challenge"}\n')));
    try {
      sock.prepareSocketDir(sock.liveDir(data), 'win32', { home: profile, userData: data });
      const old = sock.newPipeName();
      sock.writeEndpoint(sock.endpointFile(data), { endpoint: old, key: auth.newKey().toString('hex'), pid: 1, version: sock.ENDPOINT_VERSION });
      await new Promise<void>((res) => squatter.listen(old, () => res()));
      const first = makeMain(data, { platform: 'win32', home: profile, userData: data });
      await first.server.start();
      expect(first.server.status.state).toBe('listening');
      const e = sock.readEndpoint(data, 'win32', profile);
      expect(e.ok && e.endpoint.endpoint).toMatch(sock.PIPE_NAME);
      expect(e.ok && e.endpoint.endpoint).not.toBe(old);
      // a second TeXforge on the same data folder: the first proves the key, and is left listening
      const second = makeMain(data, { platform: 'win32', home: profile, userData: data });
      await second.server.start();
      expect(second.server.status.state).toBe('unavailable');
      expect(second.server.words()).toMatch(/another TeXforge is listening/);
      expect(first.logs.filter((l) => /closed$/.test(l))).toEqual([]);
      first.turnOff();
    } finally {
      squatter.close();
      process.chdir(cwd);
    }
  });
  it('refuses to listen on Windows when the data folder is outside the user’s profile, and says why', async () => {
    const profile = path.join(dir, 'profile');
    fs.mkdirSync(profile);
    const data = path.join(dir, 'portable');
    const { server } = makeMain(data, { platform: 'win32', home: profile, userData: data });
    await server.start();
    expect(server.status.state).toBe('unavailable');
    expect(server.words()).toMatch(/not inside your user profile/);
    expect(fs.existsSync(server.endpointFile)).toBe(false);
  });
});

// ---------------------------------------------------------------- the AI side bar's own connection

describe('the side bar’s own connection (docs/23 §9)', () => {
  const seams = globalThis as { texforgePromptSeam?: (purpose: string, options: { message: string; detail?: string }) => number | Promise<number> };
  afterEach(() => {
    delete seams.texforgePromptSeam;
  });

  /** A window with a project folder of its own, and its name. */
  const windowOf = (name: string) => {
    const win = { destroyed: false, isDestroyed: () => win.destroyed, webContents: { on: () => undefined } };
    return { project: { root: fs.mkdtempSync(path.join(dir, `${name}-`)), name } as { root: string; name: string } | null, win };
  };
  type Win = ReturnType<typeof windowOf>;

  /** Main, listening, with two projects open (논문 and paper), both allowed unless `answer` is null. */
  async function sideBarMain(answer: 'allow' | 'deny' | null = 'allow') {
    const data = path.join(dir, 'd');
    const a = windowOf('논문');
    const b = windowOf('paper');
    const m = makeMain(data, { record: a, records: [a, b] });
    if (answer) for (const w of [a, b]) m.grants.set(w.project!.root, answer, 'Test');
    const told: Array<[unknown, string | undefined]> = [];
    m.server.onDisconnected((record, root) => told.push([record, root]));
    // the answer that runs in a window, as the side bar says it (service.ts)
    let running: { turn: string; own: boolean } | null = { turn: 'turn-1', own: true };
    m.server.sideBarAnswers(() => running);
    const answering = (now: typeof running): void => void (running = now);
    await m.server.start();
    const connect = (w: Win, more: { ticket?: string; name?: string } = {}) => liveClient(data, w.project!.root, more);
    const ticket = (w: Win): string => m.server.ticketFor(w as never);
    const clients = (w: Win): string[] => m.server.clientsOf(w as never);
    return { ...m, data, a, b, told, connect, ticket, clients, answering };
  }

  it('takes a ticket once, for the window and project it was made for, and calls that connection “AI side bar”', async () => {
    const m = await sideBarMain();
    const t = m.ticket(m.a);
    expect(t).toMatch(/^[0-9a-f]{64}$/);
    const c = await m.connect(m.a, { ticket: t, name: 'Claude Code' });
    expect(c.lines[2]).toMatchObject({ type: 'welcome', project: '논문' });
    expect(m.clients(m.a)).toEqual(['AI side bar']);
    expect(m.sent.findLast((s) => s.event === 'assistant-state')).toEqual({ record: m.a, event: 'assistant-state', payload: { clients: ['AI side bar'] } });
    const refused = async (w: Win, ticket: string, why: string): Promise<void> => {
      const d = await m.connect(w, { ticket });
      expect(d.lines[2], why).toMatchObject({ type: 'refused', reason: 'ticket' });
      expect(String(d.lines[2]!.message), why).toMatch(/ticket/);
    };
    await refused(m.a, t, 'used already');
    await refused(m.a, '0'.repeat(64), 'never made');
    const u = m.ticket(m.a);
    await refused(m.b, u, 'for another project');
    await refused(m.a, u, 'shown elsewhere once');
    const v = m.ticket(m.a);
    m.server.takeBackTicket(v);
    await refused(m.a, v, 'taken back');
    const first = m.ticket(m.a);
    const second = m.ticket(m.a);
    expect(second).not.toBe(first);
    await refused(m.a, first, 'a newer one was made');
    expect((await m.connect(m.a, { ticket: second })).lines[2]).toMatchObject({ type: 'welcome' });
    expect(m.clients(m.b)).toEqual([]);
    m.turnOff();
  });

  it('refuses the ticket of a window that has gone, or that shows another project by now', async () => {
    const m = await sideBarMain();
    const t = m.ticket(m.a);
    const root = m.a.project!.root;
    // the window shows another project, and then the first one again
    m.a.project = { root: m.b.project!.root, name: 'paper' };
    m.windows.changed();
    m.a.project = { root, name: '논문' };
    m.windows.changed();
    expect((await m.connect(m.a, { ticket: t })).lines[2]).toMatchObject({ type: 'refused', reason: 'ticket' });
    const u = m.ticket(m.a);
    m.a.win.destroyed = true;
    m.windows.open.splice(0, 1);
    m.windows.changed();
    expect((await liveClient(m.data, root, { ticket: u })).lines[2]).toMatchObject({ type: 'refused', reason: 'no-window' });
    expect(() => m.ticket(m.a)).toThrow(/no project/);
    m.turnOff();
  });

  it('marks each request of the side bar’s connection with the answer that runs, and no other’s', async () => {
    const m = await sideBarMain();
    const side = await m.connect(m.a, { ticket: m.ticket(m.a) });
    const other = await m.connect(m.a, { name: 'Claude Code' });
    const requests = () => m.sent.filter((s) => s.event === 'assistant-request').map((s) => s.payload);
    side.send(req({ op: 'read' }, 1));
    await side.until(() => requests().length === 1);
    other.send(req({ op: 'read' }, 1));
    await side.until(() => requests().length === 2);
    m.answering({ turn: '둘째', own: false });
    side.send(req({ op: 'insert', text: '둘째 문장' }, 2));
    await side.until(() => requests().length === 3);
    expect(requests().map((r) => r.sideBar)).toEqual([{ turn: 'turn-1', own: true }, undefined, { turn: '둘째', own: false }]);
    expect('sideBar' in requests()[1]!).toBe(false);
    m.turnOff();
  });

  it('refuses what the side bar’s connection asks while no answer runs, and sends the window nothing', async () => {
    const m = await sideBarMain();
    const side = await m.connect(m.a, { ticket: m.ticket(m.a) });
    const other = await m.connect(m.a, { name: 'Claude Code' });
    fs.writeFileSync(path.join(m.a.project!.root, 'main.tex'), 'x');
    m.answering(null);
    side.send(req({ op: 'insert', text: 'after the stop' }, 1));
    side.send(req({ op: 'open', file: 'main.tex' }, 2));
    await side.until(() => side.lines.length === 5);
    expect(side.lines.slice(3)).toEqual([
      { type: 'answer', id: 1, ok: false, error: 'Stopped by the user.' },
      { type: 'answer', id: 2, ok: false, error: 'Stopped by the user.' },
    ]);
    expect(m.sent.filter((s) => s.event === 'assistant-request' || s.event === 'reveal-file')).toEqual([]);
    // another assistant is not the side bar
    other.send(req({ op: 'read' }, 1));
    await side.until(() => m.sent.some((s) => s.event === 'assistant-request'));
    m.turnOff();
  });

  it('tells of each edit the window made for the side bar, also after the answer is over, and of no other’s', async () => {
    const m = await sideBarMain();
    const edits: unknown[] = [];
    m.server.onSideBarEdit((record, turn, edit) => void edits.push([record === (m.a as never), turn, edit]));
    const side = await m.connect(m.a, { ticket: m.ticket(m.a) });
    const other = await m.connect(m.a, { name: 'Claude Code' });
    const requests = () => m.sent.filter((s) => s.event === 'assistant-request').map((s) => s.payload);
    const answer = (i: number, result: unknown): void => ipc.get('assistant:answer')!({ sender: {}, senderFrame: { url: '' } }, requests()[i]!.nonce, { ok: true, result });
    const ask = async (client: typeof side, id: number): Promise<void> => {
      const before = requests().length;
      client.send(req({ op: 'insert', text: 'x' }, id));
      await client.until(() => requests().length > before);
    };
    await ask(side, 1);
    m.answering(null); // stopped meanwhile: what the window still does is told all the same
    answer(0, { file: 'main.tex', outcome: 'applied', version: 2, unsaved: true, lines: [{ from: 3, to: 4 }] });
    m.answering({ turn: 'turn-2', own: false });
    await ask(side, 2);
    answer(1, { file: 'main.tex', outcome: 'rejected by the user: nothing was changed' });
    await ask(other, 1);
    answer(2, { file: 'main.tex', outcome: 'applied', version: 3, lines: [{ from: 1, to: 1 }] });
    await ask(side, 3);
    answer(3, { file: '장.tex', outcome: 'accepted by the user', version: 9, lines: [{ from: 8, to: 8 }, { from: 2, to: 2 }] });
    expect(edits).toEqual([
      [true, 'turn-1', { file: 'main.tex', fromLine: 3, toLine: 4, version: 2 }],
      [true, 'turn-2', { file: '장.tex', fromLine: 2, toLine: 8, version: 9 }],
    ]);
    m.turnOff();
  });

  it('does not let another assistant pass for the side bar by its name', async () => {
    const m = await sideBarMain();
    await m.connect(m.a, { name: 'AI side bar' });
    await m.connect(m.a, { name: ' ai SIDE bar ' });
    expect(m.clients(m.a)).toEqual(['An AI assistant', 'An AI assistant']);
    m.turnOff();
  });

  it('asks about the side bar in words of its own, and about others in the original’s', () => {
    const side = consentQuestion('논문', 'AI side bar', false, true);
    expect(side.message).toBe('Allow the AI side bar to work in “논문”?');
    expect(side.detail).toBe(
      'If you allow it, the AI side bar can read the files of this project and those open in this window, including changes you have not saved, and what its documents read when they are typeset, see where the cursor and the selection are, ' +
        'typeset the project and look at its pages, and edit the text in the editor. What it reads goes to the model chosen in the side bar, and with it to whoever runs that model.\n\n' +
        'Each edit appears at once and is one step of Edit → Undo. It cannot save, close, rename, delete or create files, or change settings or permissions. While it is connected the window says so, with Disconnect.\n\n' +
        'TeXforge remembers your answer for this project folder, and it also counts for other AI assistants that connect to this window. You can withdraw it in Project Settings.',
    );
    expect(side).toMatchObject({ buttons: ['Allow', 'Don’t Allow'], defaultId: 1, cancelId: 1 });
    expect(consentQuestion('paper', 'x', true, true).detail).toContain('Each edit is shown as a suggestion for you to accept or reject.');
    const other = consentQuestion('paper', 'Claude Code', false);
    expect(other.message).toBe('Allow an AI assistant to work in “paper”?');
    expect(other.detail).toBe(
      'An assistant that calls itself “Claude Code” is asking to connect to this window through TeXforge’s MCP server.\n\n' +
        'If you allow it, it can read the files open in this window, including changes you have not saved, see where the cursor and the selection are, ' +
        'typeset with the window, and edit the text in the editor. Each edit appears at once and is one step of Edit → Undo. ' +
        'It cannot save, close, rename, delete or create files, or change settings or permissions. While it is connected the window says so, with Disconnect.\n\n' +
        'TeXforge remembers your answer for this project folder. You can withdraw it in Project Settings.',
    );
  });

  it('asks once for two callers, and shares the question with another assistant’s connection', async () => {
    const m = await sideBarMain(null);
    const asked: string[] = [];
    let answer: (button: number) => void = () => undefined;
    seams.texforgePromptSeam = (_purpose, options) => {
      asked.push(options.message);
      return new Promise<number>((resolve) => (answer = resolve));
    };
    const one = m.server.consent(m.a as never);
    const two = m.server.consent(m.a as never);
    const outside = m.connect(m.a, { name: 'Claude Code' });
    await tick(100);
    expect(asked).toEqual(['Allow the AI side bar to work in “논문”?']);
    answer(0);
    expect(await one).toBe('allow');
    expect(await two).toBe('allow');
    expect((await outside).lines[2]).toMatchObject({ type: 'welcome' });
    expect(m.grants.answer(m.a.project!.root)).toBe('allow');
    expect(await m.server.consent(m.a as never)).toBe('allow');
    expect((await m.connect(m.a, { ticket: m.ticket(m.a) })).lines[2]).toMatchObject({ type: 'welcome' });
    expect(asked).toHaveLength(1);
    // the other project: another assistant asks first, the side bar shares its question
    const first = m.connect(m.b, { name: 'Claude Code' });
    await tick(100);
    const second = m.server.consent(m.b as never);
    answer(1);
    expect((await first).lines[2]).toMatchObject({ type: 'refused', reason: 'denied' });
    expect(await second).toBe('deny');
    expect(asked).toEqual(['Allow the AI side bar to work in “논문”?', 'Allow an AI assistant to work in “paper”?']);
    m.turnOff();
  });

  it('asks the side bar’s own connection with the side bar’s words when nobody has asked yet', async () => {
    const m = await sideBarMain(null);
    const asked: string[] = [];
    seams.texforgePromptSeam = (_purpose, options) => {
      asked.push(options.message);
      return 0;
    };
    expect((await m.connect(m.a, { ticket: m.ticket(m.a), name: 'x' })).lines[2]).toMatchObject({ type: 'welcome' });
    expect(asked).toEqual(['Allow the AI side bar to work in “논문”?']);
    m.turnOff();
  });

  it('says whether the side bar’s AI may work in a window, and why not in words for the side bar’s line', async () => {
    const m = await sideBarMain(null);
    let asked = 0;
    seams.texforgePromptSeam = () => {
      asked++;
      return 0;
    };
    const access = (w: Win = m.a) => m.server.access(w as never);
    const no = (why: string, words: string) => expect(access()).toEqual({ ok: false, why, words });
    no('not-asked', 'With your next message TeXforge asks whether the AI may work in this project.');
    m.grants.set(m.a.project!.root, 'deny', 'x');
    no('denied', 'The AI answers without seeing this project, because you chose Don’t Allow.');
    expect(await m.server.consent(m.a as never)).toBe('deny');
    m.grants.set(m.a.project!.root, 'allow', 'x');
    expect(access()).toEqual({ ok: true });
    const none = { project: null, win: m.a.win };
    expect(m.server.access(none as never)).toEqual({ ok: false, why: 'unavailable', words: 'The AI answers without seeing your project: this window has no project open.' });
    m.setMcp(false);
    no('mcp-off', 'The AI answers without seeing your project, because MCP support is turned off in Settings (AI Assistant).');
    m.setMcp(true);
    m.turnOff();
    no('connect-off', 'The AI answers without seeing your project. To let it read and edit, turn on “Let an AI assistant connect to the window” in Settings (AI Assistant).');
    expect(asked).toBe(0);
    // no question while it cannot connect: nothing is kept either
    m.grants.forget(m.a.project!.root);
    expect(await m.server.consent(m.a as never)).toBeNull();
    expect(asked).toBe(0);
    expect(m.grants.answer(m.a.project!.root)).toBeNull();
  });

  it('asks again for the side bar’s button: a Don’t Allow is taken back and asked anew, and nothing else changes', async () => {
    const m = await sideBarMain('deny');
    const asked: string[] = [];
    let button = 1;
    seams.texforgePromptSeam = (_purpose, options) => {
      asked.push(options.message);
      return button;
    };
    const allow = () => m.server.allow(m.a as never);
    expect(await allow()).toMatchObject({ ok: false, why: 'denied' });
    expect(asked).toEqual(['Allow the AI side bar to work in “논문”?']);
    button = 0;
    expect(await allow()).toEqual({ ok: true });
    expect(m.grants.answer(m.a.project!.root)).toBe('allow');
    expect(await allow()).toEqual({ ok: true }); // allowed already: no question
    expect(asked).toHaveLength(2);
    // nobody asked yet: the question
    m.grants.forget(m.a.project!.root);
    expect(await allow()).toEqual({ ok: true });
    expect(asked).toHaveLength(3);
    // while MCP support or the connection is off nothing is asked, and a No stays
    m.grants.set(m.a.project!.root, 'deny', 'x');
    m.setMcp(false);
    expect(await allow()).toMatchObject({ ok: false, why: 'mcp-off' });
    m.setMcp(true);
    m.turnOff();
    expect(await allow()).toMatchObject({ ok: false, why: 'connect-off' });
    expect(m.grants.answer(m.a.project!.root)).toBe('deny');
    expect(asked).toHaveLength(3);
  });

  it('asks for the button three times a minute at most in one window, and then changes nothing', async () => {
    const m = await sideBarMain('deny');
    let asked = 0;
    seams.texforgePromptSeam = () => {
      asked++;
      return 1;
    };
    const clock = vi.spyOn(Date, 'now').mockReturnValue(5_000_000);
    try {
      for (let i = 0; i < 7; i++) expect(await m.server.allow(m.a as never), `call ${i}`).toMatchObject({ ok: false, why: 'denied' });
      expect(asked).toBe(3);
      expect(m.grants.answer(m.a.project!.root)).toBe('deny');
      // the other window has three of its own
      await m.server.allow(m.b as never);
      expect(asked).toBe(4);
      // the question before a message is asked as before
      m.grants.forget(m.a.project!.root);
      expect(await m.server.consent(m.a as never)).toBe('deny');
      expect(asked).toBe(5);
      clock.mockReturnValue(5_000_000 + 59_999);
      await m.server.allow(m.a as never);
      expect(asked).toBe(5);
      clock.mockReturnValue(5_000_000 + 60_000);
      await m.server.allow(m.a as never);
      expect(asked).toBe(6);
    } finally {
      clock.mockRestore();
    }
  });

  it('counts no call that joins a question already up', async () => {
    const m = await sideBarMain(null);
    const answers: Array<(n: number) => void> = [];
    seams.texforgePromptSeam = () => new Promise<number>((r) => answers.push(r));
    const calls = Array.from({ length: 6 }, () => m.server.allow(m.a as never));
    for (let i = 0; i < 100 && answers.length === 0; i++) await tick(10);
    expect(answers).toHaveLength(1);
    answers[0]!(1);
    for (const c of calls) expect(await c).toMatchObject({ ok: false, why: 'denied' });
    // two more questions in the same minute
    let more = 0;
    seams.texforgePromptSeam = () => {
      more++;
      return 1;
    };
    for (let i = 0; i < 4; i++) await m.server.allow(m.a as never);
    expect(more).toBe(2);
  });

  it('says when the side bar’s access may have changed: a setting, an answer given or withdrawn, the connection', async () => {
    const m = await sideBarMain(null);
    let times = 0;
    m.server.onAccess(() => void times++);
    const changes = async (what: string, f: () => void): Promise<void> => {
      const before = times;
      f();
      await tick(30);
      expect(times, what).toBeGreaterThan(before);
    };
    await changes('an answer', () => m.grants.set(m.a.project!.root, 'allow', 'x'));
    await changes('an answer forgotten', () => void m.grants.forget(m.a.project!.root));
    await changes('MCP support off', () => m.setMcp(false));
    await changes('MCP support on', () => m.setMcp(true));
    await changes('the connection off', () => m.turnOff());
    // also when the connection turns out to be unavailable
    const long = makeMain(path.join(dir, 'd'.repeat(120)));
    let told = 0;
    long.server.onAccess(() => void told++);
    await long.server.start();
    expect(long.server.status.state).toBe('unavailable');
    expect(told).toBeGreaterThan(0);
    long.server.stop();
  });

  it('says that the side bar cannot connect while main cannot listen', async () => {
    const data = path.join(dir, 'd'.repeat(120));
    const w = windowOf('p');
    const { server, grants } = makeMain(data, { record: w });
    grants.set(w.project!.root, 'allow', 'x');
    await server.start();
    expect(server.status.state).toBe('unavailable');
    expect(server.access(w as never)).toMatchObject({ ok: false, why: 'unavailable', words: expect.stringMatching(/^The AI answers without seeing your project: the data folder’s path is too long for a socket.*\.$/) });
    server.stop();
  });

  it('tells a listener when Disconnect or a withdrawn answer ends connections, and when main ends the side bar’s own', async () => {
    const m = await sideBarMain();
    const root = m.a.project!.root;
    await m.connect(m.a, { name: 'Claude Code' });
    ipc.get('assistant:disconnect')!({ sender: {}, senderFrame: { url: '' } });
    await tick(50);
    expect(m.told).toEqual([[m.a, undefined]]);
    m.grants.set(root, 'allow', 'x');
    const side = await m.connect(m.a, { ticket: m.ticket(m.a) });
    m.server.disconnect(null, 'withdrawn', root);
    await side.until(side.closed);
    expect(m.told).toEqual([[m.a, undefined], [null, root]]);
    // the side bar's server goes by itself: main ends nothing, and says nothing
    const gone = await m.connect(m.a, { ticket: m.ticket(m.a) });
    gone.s.destroy();
    await gone.until(() => m.clients(m.a).length === 0);
    expect(m.told).toHaveLength(2);
    // another assistant's ends for another reason: nothing about the side bar
    await m.connect(m.b, { name: 'Claude Code' });
    const own = await m.connect(m.a, { ticket: m.ticket(m.a) });
    m.turnOff();
    await own.until(own.closed);
    expect(m.told).toEqual([[m.a, undefined], [null, root], [m.a, root]]);
  });

  it('keeps the ticket of a refused connection for the server’s next try, and tells no listener', async () => {
    const m = await sideBarMain('deny');
    const t = m.ticket(m.a);
    const no = await m.connect(m.a, { ticket: t });
    expect(no.lines[2]).toMatchObject({ type: 'refused', reason: 'denied' });
    await no.until(no.closed);
    // the server tries again at its next call, with the same ticket: the same reason, not “ticket”
    expect((await m.connect(m.a, { ticket: t })).lines[2]).toMatchObject({ type: 'refused', reason: 'denied' });
    m.grants.set(m.a.project!.root, 'allow', 'x');
    expect((await m.connect(m.a, { ticket: t })).lines[2]).toMatchObject({ type: 'welcome' });
    expect((await m.connect(m.a, { ticket: t })).lines[2]).toMatchObject({ type: 'refused', reason: 'ticket' });
    expect(m.clients(m.a)).toEqual(['AI side bar']);
    expect(m.told).toEqual([]);
    m.turnOff();
  });

  it('lets one connection at a time wait for the answer with a ticket, and none with one taken back meanwhile', async () => {
    const m = await sideBarMain(null);
    let answer: (button: number) => void = () => undefined;
    seams.texforgePromptSeam = () => new Promise<number>((resolve) => (answer = resolve));
    const t = m.ticket(m.a);
    const first = m.connect(m.a, { ticket: t });
    await tick(100);
    expect((await m.connect(m.a, { ticket: t })).lines[2]).toMatchObject({ type: 'refused', reason: 'ticket' });
    answer(0);
    expect((await first).lines[2]).toMatchObject({ type: 'welcome' });
    const u = m.ticket(m.b);
    const late = m.connect(m.b, { ticket: u });
    await tick(100);
    m.server.takeBackTicket(u);
    answer(0);
    expect((await late).lines[2]).toMatchObject({ type: 'refused', reason: 'ticket' });
    expect(m.clients(m.b)).toEqual([]);
    expect(m.told).toEqual([]);
    m.turnOff();
  });

  it('takes the ticket out of the server’s environment, once', () => {
    const env: NodeJS.ProcessEnv = { TEXFORGE_SIDE_BAR: 'ab'.repeat(32), PATH: '/bin' };
    expect(takeSideBarTicket(env)).toBe('ab'.repeat(32));
    expect(env).toEqual({ PATH: '/bin' });
    expect(takeSideBarTicket(env)).toBeNull();
  });

  it('knows the server its own host starts by the ticket: named in the window, its requests marked', async () => {
    const data = path.join(dir, 'd');
    const proj = fs.mkdtempSync(path.join(dir, 'p-'));
    fs.writeFileSync(path.join(proj, 'main.tex'), '\\documentclass{article}\n\\begin{document}\n가나다.\n\\end{document}\n');
    const record = { project: { root: proj, name: 'paper' }, win: { isDestroyed: () => false, webContents: { on: () => undefined } } };
    const { server, grants, sent, turnOff } = makeMain(data, { record });
    grants.set(proj, 'allow', 'Test');
    server.sideBarAnswers(() => ({ turn: 'turn-9', own: true }));
    await server.start();
    const env = { ...process.env, TEXFORGE_USER_DATA: data };
    const host = createToolHost({
      command: () => serverCommand({ app: { command: process.execPath, args: ['--no-warnings', TF, 'mcp'] }, root: proj, ticket: server.ticketFor(record as never), env }),
      client: { name: 'AI side bar', version: 'test' },
      log: () => undefined,
    });
    try {
      const reading = host.call('read_buffer', {});
      reading.catch(() => undefined); // awaited below; not left unhandled if a check before fails
      const requests = () => sent.filter((s) => s.event === 'assistant-request').map((s) => s.payload);
      for (let i = 0; i < 3000 && requests().length === 0; i++) await tick(10);
      expect(requests()[0]).toMatchObject({ op: 'read', sideBar: { turn: 'turn-9', own: true } });
      expect(server.clientsOf(record as never)).toEqual(['AI side bar']);
      ipc.get('assistant:answer')!({ sender: {}, senderFrame: { url: '' } }, requests()[0]!.nonce, { ok: false, error: 'the stand-in window says no' });
      const answer = await reading;
      expect(answer.ok).toBe(false);
      expect(JSON.stringify(answer.content)).toContain('the stand-in window says no');
    } finally {
      host.close();
      await host.ended();
      turnOff();
    }
  });

  it('lets no edit of a stopped answer arrive, also with the next message sent at once', async () => {
    const data = path.join(dir, 'd');
    const proj = fs.mkdtempSync(path.join(dir, 'p-'));
    fs.writeFileSync(path.join(proj, 'main.tex'), '\\documentclass{article}\n\\begin{document}\n가나다.\n\\end{document}\n');
    const record = { project: { root: proj, name: 'paper' }, win: { isDestroyed: () => false, webContents: { on: () => undefined } } };
    const { server, grants, sent, turnOff } = makeMain(data, { record });
    grants.set(proj, 'allow', 'Test');
    let running = { turn: 'turn-1', own: true };
    server.sideBarAnswers(() => running);
    await server.start();
    const env = { ...process.env, TEXFORGE_USER_DATA: data };
    const host = createToolHost({
      command: () => serverCommand({ app: { command: process.execPath, args: ['--no-warnings', TF, 'mcp'] }, root: proj, ticket: server.ticketFor(record as never), env, own: true }),
      client: { name: 'AI side bar', version: 'test' },
      log: () => undefined,
    });
    const requests = () => sent.filter((s) => s.event === 'assistant-request').map((s) => s.payload);
    try {
      // the first answer reads the buffer: the server is connected from here on
      const read = host.call('read_buffer', {});
      read.catch(() => undefined);
      for (let i = 0; i < 3000 && requests().length === 0; i++) await tick(10);
      ipc.get('assistant:answer')!({ sender: {}, senderFrame: { url: '' } }, requests()[0]!.nonce, { ok: true, result: { file: 'main.tex', version: 1, unsaved: false, shown: true, text: '가나다.\n', lines: 1 } });
      await read;
      // it edits, and the user sends the next message while the call is on its way: the answer is
      // stopped and the next one runs at once
      const stop = new AbortController();
      const edit = host.call('edit_buffer', { file: 'main.tex', version: 1, edits: [{ old: '가나다', new: 'STALE' }] }, stop.signal);
      edit.catch(() => undefined);
      await new Promise((r) => setImmediate(r));
      stop.abort();
      running = { turn: 'turn-2', own: true };
      await expect(edit).rejects.toMatchObject({ name: 'AbortError' });
      await tick(3000);
      expect(requests().filter((r) => r.op === 'edit')).toEqual([]);
    } finally {
      host.close();
      await host.ended();
      turnOff();
    }
  });

  it('says which open files the window typeset as they are saved: those outside the document’s folder', async () => {
    const data = path.join(dir, 'd');
    const proj = fs.mkdtempSync(path.join(dir, 'p-'));
    fs.mkdirSync(path.join(proj, 'papers', 'one'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'papers', 'one', 'main.tex'), '\\documentclass{article}\n\\begin{document}\nx\n\\end{document}\n');
    const record = { project: { root: proj, name: 'papers' }, win: { isDestroyed: () => false, webContents: { on: () => undefined } } };
    const { server, grants, sent, turnOff } = makeMain(data, { record });
    grants.set(proj, 'allow', 'Test');
    server.sideBarAnswers(() => ({ turn: 'turn-1', own: true }));
    await server.start();
    const host = createToolHost({
      command: () => serverCommand({ app: { command: process.execPath, args: ['--no-warnings', TF, 'mcp'] }, root: proj, ticket: server.ticketFor(record as never), env: { ...process.env, TEXFORGE_USER_DATA: data }, own: true }),
      client: { name: 'AI side bar', version: 'test' },
      log: () => undefined,
    });
    let asSaved: string[] | undefined;
    let seen = 0;
    const window = setInterval(() => {
      const requests = sent.filter((s) => s.event === 'assistant-request').map((s) => s.payload);
      for (; seen < requests.length; seen++) {
        const r = requests[seen]!;
        const doc = { document: 'papers/one/main.tex', engine: 'pdflatex', outcome: 'settled', pages: 1, diagnostics: [], structure: null, ...(asSaved ? { as_saved: asSaved } : {}) };
        ipc.get('assistant:answer')!({ sender: {}, senderFrame: { url: '' } }, r.nonce, r.op === 'doc' ? { ok: true, result: doc } : { ok: false, error: 'not here' });
      }
    }, 5);
    /** What `typeset` and `diagnostics` both say typeset the document. */
    const by = async (files: string[] | undefined): Promise<string> => {
      asSaved = files;
      const said = [];
      for (const tool of ['typeset', 'diagnostics']) {
        const [first] = (await host.call(tool, {})).content;
        said.push((JSON.parse((first as { text: string }).text) as { typeset_by: string }).typeset_by);
      }
      expect(said[1]).toBe(said[0]);
      return said[0]!;
    };
    const words = 'TeXforge’s window: the open buffers, unsaved changes included';
    try {
      expect(await by(undefined)).toBe(words);
      expect(await by(['shared/common.tex'])).toBe(`${words}, but shared/common.tex as it is saved: it lies outside the document’s folder, so its unsaved changes are typeset once the user saves it`);
      expect(await by(['shared/common.tex', 'shared/refs.bib'])).toBe(`${words}, but shared/common.tex and shared/refs.bib as they are saved: they lie outside the document’s folder, so their unsaved changes are typeset once the user saves them`);
      expect(await by(['a.sty', 'shared/공통.tex', 'b.bib'])).toBe(`${words}, but a.sty, shared/공통.tex, and b.bib as they are saved: they lie outside the document’s folder, so their unsaved changes are typeset once the user saves them`);
    } finally {
      clearInterval(window);
      host.close();
      await host.ended();
      turnOff();
    }
  });

  it('tries LaTeX out with the preamble of the window’s document, also when the project’s main one is another', async () => {
    const data = path.join(dir, 'd');
    const proj = fs.mkdtempSync(path.join(dir, 'p-'));
    // a folder of two papers, of which only the second has \paperword
    for (const [name, preamble] of [['one', ''], ['two', '\\newcommand{\\paperword}{TWO 둘}\n']] as const) {
      fs.mkdirSync(path.join(proj, 'papers', name), { recursive: true });
      fs.writeFileSync(path.join(proj, 'papers', name, 'main.tex'), `% !TeX program = lualatex\n\\documentclass{article}\n${preamble}\\begin{document}\nx\n\\end{document}\n`);
    }
    const record = { project: { root: proj, name: 'papers' }, win: { isDestroyed: () => false, webContents: { on: () => undefined } } };
    const { server, grants, sent, turnOff } = makeMain(data, { record });
    grants.set(proj, 'allow', 'Test');
    server.sideBarAnswers(() => ({ turn: 'turn-1', own: true }));
    await server.start();
    const host = createToolHost({
      command: () => serverCommand({ app: { command: process.execPath, args: ['--no-warnings', TF, 'mcp'] }, root: proj, ticket: server.ticketFor(record as never), env: { ...process.env, TEXFORGE_USER_DATA: data }, own: true }),
      client: { name: 'AI side bar', version: 'test' },
      log: () => undefined,
    });
    // the window shows the second paper, and answers as requests come
    let seen = 0;
    const window = setInterval(() => {
      const requests = sent.filter((s) => s.event === 'assistant-request').map((s) => s.payload);
      for (; seen < requests.length; seen++) {
        const r = requests[seen]!;
        ipc.get('assistant:answer')!({ sender: {}, senderFrame: { url: '' } }, r.nonce, r.op === 'doc' ? { ok: true, result: { document: 'papers/two/main.tex', outcome: 'settled' } } : { ok: false, error: 'not open' });
      }
    }, 5);
    try {
      const drawn = await host.call('render_snippet', { latex: '\\paperword' });
      expect(drawn.content.map((c) => (c.type === 'text' ? c.text : c.type))).toEqual(['image', expect.stringContaining('"errors": []')]);
    } finally {
      clearInterval(window);
      host.close();
      await host.ended();
      turnOff();
    }
  }, 240_000);
});

// ---------------------------------------------------------------- the MCP server's side

/**
 * A stand-in for main's end: an endpoint file and a socket in `data`, the handshake with `key`
 * (main's own; `serverKey` to play an impostor that does not have it), then answers as given.
 */
async function fakeMain(data: string, reply: (m: Record<string, unknown>, send: (v: unknown) => void, sock: net.Socket) => void, o: { serverKey?: Buffer } = {}): Promise<{ server: net.Server; seen: string[] }> {
  const key = auth.newKey();
  const serverKey = o.serverKey ?? key;
  sock.prepareSocketDir(sock.liveDir(data));
  const file = sock.liveSocketPath(data);
  const seen: string[] = [];
  const server = net.createServer((s) => {
    let cn: Buffer | null = null;
    let sn: Buffer | null = null;
    let ok = false;
    const r = new LineReader((line) => {
      seen.push(line);
      const m = JSON.parse(line) as Record<string, unknown>;
      if (!ok) {
        if (!cn) {
          cn = auth.checkAuthHello(m, LIVE_PROTOCOL);
          if (!cn) return void s.destroy();
          sn = auth.newNonce();
          s.write(`${JSON.stringify({ type: 'challenge', nonce: sn.toString('hex'), proof: auth.serverProof(serverKey, cn, sn).toString('hex') })}\n`);
          return;
        }
        if (!auth.checkClientProof(m, serverKey, sn!, cn)) return void s.destroy();
        ok = true;
        s.write(`${JSON.stringify({ type: 'authenticated' })}\n`);
        return;
      }
      reply(m, (v) => s.write(`${liveStringify(v)}\n`), s);
    }, () => undefined, 1 << 20);
    s.on('data', (c: Buffer) => r.push(c));
  });
  await new Promise<void>((resolve) => server.listen(file, () => resolve()));
  sock.writeEndpoint(sock.endpointFile(data), { endpoint: file, key: key.toString('hex'), pid: process.pid, version: sock.ENDPOINT_VERSION });
  return { server, seen };
}

describe('the MCP server’s link to the window', () => {
  it('says why when TeXforge is not listening', async () => {
    const link = new LiveLink({ dataDir: path.join(dir, 'none'), root: dir, log: () => undefined });
    expect(await link.ensure(1000)).toBe(false);
    expect(link.why).toMatch(/not running|setting/);
  });
  it('proves itself, says which project with the client’s name, then asks and is answered', async () => {
    const data = path.join(dir, 'd');
    let project: Record<string, unknown> | null = null;
    const { server } = await fakeMain(data, (m, send) => {
      if (m.type === 'project') {
        project = m;
        send({ type: 'welcome', protocol: LIVE_PROTOCOL, project: 'paper', review: true });
      } else if (m.type === 'request') send({ type: 'answer', id: m.id, ok: m.op === 'state', ...(m.op === 'state' ? { result: { bytes: new Uint8Array([9]) } } : { error: 'Refused: stale' }) });
    });
    const link = new LiveLink({ dataDir: data, root: dir, log: () => undefined });
    link.setClient('Claude Code', '2.1');
    expect(await link.ensure(2000)).toBe(true);
    expect(link.review).toBe(true);
    expect((project as unknown as { client: { name: string }; root: string }).client.name).toBe('Claude Code');
    const r = (await link.request({ op: 'state' })) as { bytes: Uint8Array };
    expect([...r.bytes]).toEqual([9]);
    await expect(link.request({ op: 'read' })).rejects.toThrow(/stale/);
    link.close();
    await new Promise((r2) => server.close(r2));
  });
  it('tells an impostor nothing: no project, no name, once its proof fails', async () => {
    const data = path.join(dir, 'd');
    let asked = false;
    const { server, seen } = await fakeMain(data, () => (asked = true), { serverKey: auth.newKey() });
    const link = new LiveLink({ dataDir: data, root: dir, log: () => undefined });
    link.setClient('Claude Code', '2.1');
    expect(await link.ensure(2000)).toBe(false);
    expect(link.why).toMatch(/could not prove it is TeXforge/);
    expect(asked).toBe(false);
    expect(seen.length).toBe(1);
    expect(Object.keys(JSON.parse(seen[0]!) as object).sort()).toEqual(['nonce', 'protocol', 'type']);
    expect(seen.join('')).not.toContain(dir);
    expect(seen.join('')).not.toContain('Claude');
    await new Promise((r2) => server.close(r2));
  });
  it('does not use an endpoint file that others could read', async () => {
    const data = path.join(dir, 'd');
    const { server } = await fakeMain(data, () => undefined);
    fs.chmodSync(sock.endpointFile(data), 0o644);
    const link = new LiveLink({ dataDir: data, root: dir, log: () => undefined });
    expect(await link.ensure(2000)).toBe(false);
    expect(link.why).toMatch(/not private/);
    await new Promise((r2) => server.close(r2));
  });
  it('writes nothing of a call that was cancelled before it got here', async () => {
    const data = path.join(dir, 'd');
    const asked: unknown[] = [];
    const { server } = await fakeMain(data, (m, send) => {
      if (m.type === 'project') send({ type: 'welcome', protocol: LIVE_PROTOCOL, project: 'paper', review: false });
      else if (m.type === 'request') (asked.push(m.op), send({ type: 'answer', id: m.id, ok: true, result: {} }));
    });
    const link = new LiveLink({ dataDir: data, root: dir, log: () => undefined });
    expect(await link.ensure(2000)).toBe(true);
    const stopped = new AbortController();
    stopped.abort();
    await expect(link.request({ op: 'edit', file: 'main.tex', version: 3, edits: [{ old: '가나다', new: 'STALE' }] }, stopped.signal)).rejects.toThrow('Cancelled.');
    // (a later one reaches main, and is all it has seen)
    await link.request({ op: 'state' }, new AbortController().signal);
    expect(asked).toEqual(['state']);
    link.close();
    await new Promise((r) => server.close(r));
  });
  it('takes no for an answer, and never comes back after Disconnect', async () => {
    const data = path.join(dir, 'd');
    let n = 0;
    const { server } = await fakeMain(data, (m, send, s) => {
      if (m.type !== 'project') return;
      n++;
      if (n === 1) send({ type: 'refused', reason: 'denied', message: 'The user did not allow an assistant in this project.' });
      else {
        send({ type: 'welcome', protocol: LIVE_PROTOCOL, project: 'paper', review: false });
        setTimeout(() => {
          send({ type: 'bye', reason: 'disconnected', message: 'The user pressed Disconnect.' });
          s.end();
        }, 50);
      }
    });
    const link = new LiveLink({ dataDir: data, root: dir, log: () => undefined });
    expect(await link.ensure(2000)).toBe(false);
    expect(link.why).toMatch(/did not allow/);
    expect(await link.ensure(2000)).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    expect(link.live).toBe(false);
    expect(link.why).toMatch(/Disconnect/);
    expect(await link.ensure(2000)).toBe(false);
    expect(n).toBe(2);
    await new Promise((r) => server.close(r));
  });
  it('sends the side bar’s ticket with its project message, and none when it has none', async () => {
    const data = path.join(dir, 'd');
    const projects: Array<Record<string, unknown>> = [];
    const { server } = await fakeMain(data, (m, send) => {
      if (m.type !== 'project') return;
      projects.push(m);
      send({ type: 'welcome', protocol: LIVE_PROTOCOL, project: 'paper', review: false });
    });
    const ticket = 'fe'.repeat(32);
    for (const t of [ticket, null]) {
      const link = new LiveLink({ dataDir: data, root: dir, log: () => undefined, ticket: t });
      expect(await link.ensure(2000)).toBe(true);
      link.close();
    }
    expect(projects.map((p) => p.ticket)).toEqual([ticket, undefined]);
    expect('ticket' in projects[1]!).toBe(false);
    await new Promise((r) => server.close(r));
  });
  it('draws a page the window sent as a file of its own', () => {
    const bytes = new Uint8Array([37, 80, 68, 70]);
    expect(livePagePdf({ label: '1', epoch: 1, output: { kind: 'pdf-file', bytes, pageInFile: 0 }, resources: [] }).pdf).toBe(bytes);
    expect(() => livePagePdf({ output: { kind: 'svg' } })).toThrow();
  });
});
