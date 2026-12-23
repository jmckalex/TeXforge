/**
 * Entry of the core process: an Electron utility process (Node, no window). One core serves
 * every window (docs/11 §2). Main sends a `connect` control message with one end of a
 * MessageChannel for each window; from then on the window's renderer and its session talk
 * directly and main relays nothing.
 */

import path from 'node:path';
import { createHash } from 'node:crypto';

import type { SessionMessage } from '@texforge/protocol';
import type { CoreControl, CoreReport, SessionMemoryReport } from '../shared/core-control.ts';
import { Connection, PICTURE_CLIENT_TYPES, TABLE_CLIENT_TYPES } from './connection.ts';
import { SendDedup } from './dedup.ts';
import { clearSavedTypesetting, pictureFactory, sessionFactory, setSavedTypesetting, tableFactory } from './session-factory.ts';
import { traceReceived, traceSent, tracing } from './trace.ts';

const parentPort = process.parentPort;
if (!parentPort) {
  console.error('texforge core: not started as an Electron utility process');
  process.exit(2);
}

const dataDir = process.env.TEXFORGE_DATA_DIR ?? process.cwd();
const connections = new Map<number, Connection>();

function report(m: CoreReport): void {
  parentPort.postMessage(m);
}

function cacheDirFor(root: string): string {
  const hash = createHash('sha256').update(root).digest('hex').slice(0, 16);
  return path.join(dataDir, 'cache', hash);
}

async function drop(id: number): Promise<void> {
  const c = connections.get(id);
  if (!c) return;
  connections.delete(id);
  await c.close().catch(() => undefined);
}

parentPort.on('message', (event) => {
  const control = event.data as CoreControl;
  if (control.type === 'connect') {
    const port = event.ports[0];
    if (!port) {
      report({ type: 'connection-error', id: control.id, message: 'connect without a port' });
      return;
    }
    void drop(control.id);
    // A page or Sync the window already holds goes as a marker (core/dedup.ts; the window's
    // session link rebuilds it): one instance per connection, as on the other side.
    const dedup = new SendDedup();
    const post = (m: SessionMessage): void => {
      for (const x of dedup.outgoing(m)) port.postMessage(x);
    };
    const connection = new Connection(
      {
        // MessagePortMain can transfer only ports: byte arrays are copied.
        send: tracing
          ? (m: SessionMessage) => {
              traceSent(control.id, m);
              post(m);
            }
          : post,
        close: () => port.close(),
      },
      { root: control.root, cacheDir: cacheDirFor(control.root), programs: control.programs === true },
      sessionFactory,
    );
    connections.set(control.id, connection);
    port.on('message', (e) => {
      traceReceived(control.id, e.data);
      dedup.incoming(e.data);
      connection.receive(e.data);
    });
    port.on('close', () => {
      if (connections.get(control.id) === connection) void drop(control.id);
    });
    port.start();
  } else if (control.type === 'connect-picture' || control.type === 'connect-table') {
    // A picture window's session (docs/22 §3.2), or a table window's (docs/25 §5.1): derived from the session main named, for one file.
    const table = control.type === 'connect-table';
    const port = event.ports[0];
    if (!port) {
      report({ type: 'connection-error', id: control.id, message: `${control.type} without a port` });
      return;
    }
    void drop(control.id);
    const parent = connections.get(control.parent);
    if (!parent) {
      report({ type: 'connection-error', id: control.id, message: `${control.type}: no connection ${control.parent}` });
      port.postMessage({ type: 'status', phase: 'failed', epoch: 0, current: 0, detail: 'the paper’s session is not open' });
      port.close();
      return;
    }
    const connection = new Connection(
      {
        send: (m: SessionMessage) => {
          if (tracing) traceSent(control.id, m);
          port.postMessage(m);
        },
        close: () => port.close(),
      },
      parent.grant,
      table ? tableFactory(parent.session) : pictureFactory(parent.session),
      table ? { types: TABLE_CLIENT_TYPES, tableFile: control.file } : { types: PICTURE_CLIENT_TYPES, pictureFile: control.file },
    );
    connections.set(control.id, connection);
    port.on('message', (e) => {
      traceReceived(control.id, e.data);
      connection.receive(e.data);
    });
    port.on('close', () => {
      if (connections.get(control.id) === connection) void drop(control.id);
    });
    port.start();
  } else if (control.type === 'grant') {
    const c = connections.get(control.id);
    if (c) c.grant.programs = control.programs === true;
  } else if (control.type === 'disconnect') {
    void drop(control.id);
  } else if (control.type === 'saved-typesetting') {
    if (typeof control.enabled === 'boolean' && Number.isFinite(control.capBytes) && control.capBytes > 0) {
      try {
        setSavedTypesetting({ enabled: control.enabled, capBytes: control.capBytes });
      } catch (e) {
        console.log(`texforge core: saved typesetting: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  } else if (control.type === 'clear-saved-typesetting') {
    try {
      clearSavedTypesetting();
    } catch (e) {
      console.log(`texforge core: saved typesetting not cleared: ${e instanceof Error ? e.message : String(e)}`);
    }
    report({ type: 'saved-typesetting-cleared' });
  } else if (control.type === 'flush') {
    // Quitting: every session closes now, and saves its typesetting as it does (a session's own dispose).
    void Promise.all([...connections.keys()].map((id) => drop(id))).finally(() => report({ type: 'flushed' }));
  } else if (control.type === 'memory') {
    const sessions: SessionMemoryReport[] = [];
    for (const [id, c] of connections) {
      const m = c.memory();
      if (m) sessions.push({ id, engine: m.engine, checkpoints: m.checkpoints });
    }
    report({ type: 'memory', sessions });
  }
});

report({ type: 'ready', pid: process.pid });
