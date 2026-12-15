/**
 * The session over a MessagePort-like channel (docs/03): ClientMessages in, SessionMessages out.
 * Works with a DOM MessagePort, Node's worker_threads MessagePort and Electron's MessagePortMain.
 * Byte arrays are offered for transfer; a port that copies instead (Electron's) is fine, nothing
 * relies on the sender losing them.
 */
import type { ClientMessage, SessionFactory, SessionHost, SessionMessage } from '@texforge/protocol';

/* eslint-disable @typescript-eslint/no-explicit-any -- the three kinds of port differ in their types */
export interface PortLike {
  postMessage(message: any, transfer?: any): void;
  /** DOM ports. */
  addEventListener?(type: 'message', listener: (e: any) => void): void;
  /** Node and Electron ports. */
  on?(type: 'message', listener: (e: any) => void): unknown;
  start?(): void;
  close?(): void;
}

export function serveSession(port: PortLike, factory: SessionFactory, cacheDir: string): { session: SessionHost; dispose(): Promise<void> } {
  const session = factory({
    emit: (m: SessionMessage, transfer?: ArrayBuffer[]) => port.postMessage(m, transfer),
    cacheDir,
  });
  const receive = (data: unknown) => session.receive(data as ClientMessage);
  if (port.on) port.on('message', (e: unknown) => receive(e && typeof e === 'object' && 'data' in e && !('type' in e) ? (e as { data: unknown }).data : e));
  else if (port.addEventListener) port.addEventListener('message', (e) => receive(e.data));
  port.start?.();
  return {
    session,
    async dispose() {
      await session.dispose();
      port.close?.();
    },
  };
}
