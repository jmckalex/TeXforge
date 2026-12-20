/**
 * Timestamps of the core's side of the keystroke path, for the measurements of the beta
 * (packages/app/test/measure): with TEXFORGE_TRACE=<file> in the environment, each message the
 * core receives from a window and each it sends is written to the file as a JSON line, with the
 * time in milliseconds since the Unix epoch at sub-millisecond resolution
 * (performance.timeOrigin + performance.now(), the same clock the renderer's recorder uses).
 * Lines are buffered and written every 200 ms, off the keystroke path. Without the variable,
 * nothing is done.
 */

import { appendFileSync } from 'node:fs';

import type { SessionMessage } from '@texforge/protocol';

const file = process.env.TEXFORGE_TRACE;
let lines: string[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;

const now = (): number => performance.timeOrigin + performance.now();

function flush(): void {
  timer = null;
  if (!file || lines.length === 0) return;
  const out = lines.join('\n') + '\n';
  lines = [];
  try {
    appendFileSync(file, out);
  } catch {
    /* measuring must not break the core */
  }
}

function push(entry: Record<string, unknown>): void {
  lines.push(JSON.stringify(entry));
  timer ??= setTimeout(flush, 200);
}

export const tracing = file !== undefined && file !== '';

export function traceReceived(connection: number, data: unknown): void {
  if (!tracing) return;
  const m = data as { type?: string; changes?: Array<{ file: string; version: number }> };
  const at = now();
  push({ d: 'recv', c: connection, at, type: m?.type, ...(m?.type === 'files' ? { versions: m.changes?.map((c) => [c.file, c.version]) } : {}) });
}

export function traceSent(connection: number, m: SessionMessage): void {
  if (!tracing) return;
  const at = now();
  const e: Record<string, unknown> = { d: 'send', c: connection, at, type: m.type };
  if ('epoch' in m) e.epoch = m.epoch;
  if (m.type === 'page') {
    e.index = m.index;
    e.versions = m.versions;
    e.provisional = m.provisional === true;
  } else if (m.type === 'status') {
    e.phase = m.phase;
    if (m.ms) e.ms = m.ms;
    if (m.detail) e.detail = m.detail;
  } else if (m.type === 'resources') e.objects = m.objects.length;
  push(e);
}

process.on('exit', flush);
