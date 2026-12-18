/**
 * Control messages between main and the core process, over the utility process's parent port.
 * These carry no document data: that goes over the per-window MessagePorts, which main creates
 * and hands over, and is then on no data path (docs/02 §1, docs/11 §2).
 */

/** main → core. */
export type CoreControl =
  /** Accompanied by one MessagePort: the window's end is in its renderer. */
  | { type: 'connect'; id: number; root: string }
  | { type: 'disconnect'; id: number }
  /** Report what each session holds (docs/11 §2, "Memory"). */
  | { type: 'memory' };

/** One connection's session in a `memory` report, in bytes (protocol's `SessionMemory`). */
export interface SessionMemoryReport {
  id: number;
  engine: number;
  checkpoints: number;
}

/** core → main. */
export type CoreReport =
  | { type: 'ready'; pid: number }
  | { type: 'connection-error'; id: number; message: string }
  /** The answer to `memory`: the connections whose session says. */
  | { type: 'memory'; sessions: SessionMemoryReport[] };

/** The process name shown by `app.getAppMetrics()` and in Activity Monitor. */
export const CORE_SERVICE_NAME = 'TeXforge Core';
