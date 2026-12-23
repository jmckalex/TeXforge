/**
 * The table session's messages from its client, checked as they arrive (protocol table.ts): fixed
 * shapes, whole numbers in range, a candidate of at most `TABLE_TEXT_MAX` bytes with its table's
 * place inside it, packages from the fixed list. What does not pass is refused with a reason,
 * never handed to the session.
 */
import type { TableClientMessage } from '@texforge/protocol';
import { TABLE_PACKAGES, TABLE_SESSION_ENVS } from './macros.ts';

/** The longest candidate, in UTF-8 bytes. */
export const TABLE_TEXT_MAX = 1 << 20;
const RESOURCE_MAX = 4096;

const offset = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
const positive = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;

function fileId(x: unknown): x is string {
  if (typeof x !== 'string' || x.length === 0 || x.length > 4096 || x.startsWith('/') || x.includes('\\') || x.includes('\0')) return false;
  return x.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

const keys = (o: object, allowed: string[]): boolean => Object.keys(o).every((k) => allowed.includes(k));

/** The message, or why it is refused. */
export function checkTableMessage(data: unknown): TableClientMessage | string {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return 'not an object';
  const m = data as Record<string, unknown>;
  switch (m.type) {
    case 'table-open':
      if (!keys(m, ['type', 'file', 'version', 'from', 'to'])) return 'table-open: unknown fields';
      if (!fileId(m.file)) return 'table-open: file is not a project path';
      if (!positive(m.version)) return 'table-open: version';
      if (!offset(m.from) || !offset(m.to) || m.from >= m.to) return 'table-open: from and to';
      return { type: 'table-open', file: m.file, version: m.version, from: m.from, to: m.to };
    case 'table-text': {
      if (!keys(m, ['type', 'id', 'text', 'table', 'packages'])) return 'table-text: unknown fields';
      if (!positive(m.id)) return 'table-text: id';
      if (typeof m.text !== 'string') return 'table-text: text';
      if (m.text.length > TABLE_TEXT_MAX / 3 && new TextEncoder().encode(m.text).length > TABLE_TEXT_MAX) return 'table-text: longer than 1 MiB';
      if (m.text.includes('\0')) return 'table-text: a NUL character';
      const t = m.table as Record<string, unknown> | null;
      if (typeof t !== 'object' || t === null || Array.isArray(t) || !keys(t, ['from', 'to', 'env'])) return 'table-text: table';
      if (!offset(t.from) || !offset(t.to) || t.from >= t.to || t.to > m.text.length) return 'table-text: table from and to';
      if (typeof t.env !== 'string' || !TABLE_SESSION_ENVS.has(t.env)) return 'table-text: table env';
      if (!m.text.startsWith('\\begin', t.from)) return 'table-text: the table does not begin there';
      if (!m.text.slice(0, t.to).endsWith('}')) return 'table-text: the table does not end there';
      let packages: string[] | undefined;
      if (m.packages !== undefined) {
        if (!Array.isArray(m.packages) || m.packages.length > TABLE_PACKAGES.size || !m.packages.every((p) => typeof p === 'string' && TABLE_PACKAGES.has(p))) return 'table-text: packages';
        packages = [...new Set(m.packages as string[])];
      }
      return { type: 'table-text', id: m.id, text: m.text, table: { from: t.from, to: t.to, env: t.env }, ...(packages && packages.length > 0 ? { packages } : {}) };
    }
    case 'table-view':
      if (!keys(m, ['type', 'visible']) || typeof m.visible !== 'boolean') return 'table-view: visible';
      return { type: 'table-view', visible: m.visible };
    case 'resource':
      if (!keys(m, ['type', 'objects']) || !Array.isArray(m.objects) || m.objects.length > RESOURCE_MAX || !m.objects.every(positive)) return 'resource: objects';
      return { type: 'resource', objects: [...(m.objects as number[])] };
    default:
      return `unknown message type ${JSON.stringify(String(m.type)).slice(0, 40)}`;
  }
}
