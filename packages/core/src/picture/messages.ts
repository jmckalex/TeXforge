/**
 * The picture session's messages from its client, checked as they arrive (protocol picture.ts):
 * fixed shapes, numbers that are whole and in range, a candidate of at most `PICTURE_TEXT_MAX`
 * bytes. What does not pass is refused with a reason, never handed to the session.
 */
import { PICTURE_FILE_TEXT_MAX, PICTURE_FILES_MAX, type PictureClientMessage, type PictureFile } from '@texforge/protocol';
import { checkPreambleExtra } from '@texforge/tikz';

/** The longest candidate, in UTF-8 bytes (docs/22 §3.2). */
export const PICTURE_TEXT_MAX = 1 << 20;
/** The most objects one `resource` request may name. */
const RESOURCE_MAX = 4096;

const offset = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
const positive = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
/** The most slides a frame may be asked for (beamer counts them in a TeX register; a frame of thousands is a mistake). */
export const SLIDE_MAX = 10_000;
/** A slide of a beamer frame: absent, or whole from 1 to SLIDE_MAX. */
const slide = (x: unknown): boolean => x === undefined || (positive(x) && x <= SLIDE_MAX);

/** A project-relative path as the session protocol has them: '/' separators, no '..', not absolute. */
function fileId(x: unknown): x is string {
  if (typeof x !== 'string' || x.length === 0 || x.length > 4096 || x.startsWith('/') || x.includes('\\') || x.includes('\0')) return false;
  return x.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

const keys = (o: object, allowed: string[]): boolean => Object.keys(o).every((k) => allowed.includes(k));

/** The message, or why it is refused. */
export function checkPictureMessage(data: unknown): PictureClientMessage | string {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return 'not an object';
  const m = data as Record<string, unknown>;
  switch (m.type) {
    case 'picture-open': {
      if (!keys(m, ['type', 'file', 'version', 'from', 'to', 'at', 'slide'])) return 'picture-open: unknown fields';
      if (!slide(m.slide)) return 'picture-open: slide';
      const sl = m.slide !== undefined ? { slide: m.slide as number } : {};
      if (!fileId(m.file)) return 'picture-open: file is not a project path';
      if (!positive(m.version)) return 'picture-open: version';
      const range = m.from !== undefined || m.to !== undefined;
      if (range === (m.at !== undefined)) return 'picture-open: from and to, or at';
      // from = to: a new picture's place (Insert → Picture…), filled by its Apply
      if (range && !(offset(m.from) && offset(m.to) && m.from <= m.to)) return 'picture-open: from and to';
      if (!range && !offset(m.at)) return 'picture-open: at';
      return range
        ? { type: 'picture-open', file: m.file, version: m.version, from: m.from as number, to: m.to as number, ...sl }
        : { type: 'picture-open', file: m.file, version: m.version, at: m.at as number, ...sl };
    }
    case 'picture-text': {
      if (!keys(m, ['type', 'id', 'text', 'slide', 'files', 'preamble'])) return 'picture-text: unknown fields';
      if (!positive(m.id)) return 'picture-text: id';
      if (!slide(m.slide)) return 'picture-text: slide';
      if (m.text !== null && typeof m.text !== 'string') return 'picture-text: text';
      // UTF-16 length bounds the UTF-8 length from below and, times three, from above
      if (typeof m.text === 'string' && m.text.length > PICTURE_TEXT_MAX / 3 && new TextEncoder().encode(m.text).length > PICTURE_TEXT_MAX) {
        return 'picture-text: longer than 1 MiB';
      }
      if (typeof m.text === 'string' && m.text.includes('\0')) return 'picture-text: a NUL character';
      let files: PictureFile[] | undefined;
      if (m.files !== undefined) {
        if (!Array.isArray(m.files) || m.files.length > PICTURE_FILES_MAX) return 'picture-text: files';
        files = [];
        for (const f of m.files as unknown[]) {
          const r = f as Record<string, unknown>;
          if (typeof f !== 'object' || f === null || !keys(r, ['file', 'text']) || !fileId(r.file) || typeof r.text !== 'string' || r.text.length > PICTURE_FILE_TEXT_MAX || r.text.includes('\0')) return 'picture-text: a file';
          files.push({ file: r.file, text: r.text });
        }
      }
      // the named styles' intents and new colours the window's Apply will make (packages/tikz preamble-edits.ts)
      let preamble: ReturnType<typeof checkPreambleExtra> | undefined;
      if (m.preamble !== undefined) {
        const p = m.preamble as Record<string, unknown> | null;
        if (typeof p !== 'object' || p === null || Array.isArray(p) || !keys(p, ['styles', 'colours'])) return 'picture-text: preamble';
        preamble = checkPreambleExtra(p.styles, p.colours);
        if (!preamble) return 'picture-text: preamble styles or colours';
      }
      return {
        type: 'picture-text',
        id: m.id,
        text: m.text,
        ...(m.slide !== undefined ? { slide: m.slide as number } : {}),
        ...(files ? { files } : {}),
        ...(preamble && (preamble.styles.length > 0 || preamble.colours.length > 0) ? { preamble } : {}),
      };
    }
    case 'picture-view':
      if (!keys(m, ['type', 'visible']) || typeof m.visible !== 'boolean') return 'picture-view: visible';
      return { type: 'picture-view', visible: m.visible };
    case 'resource':
      if (!keys(m, ['type', 'objects']) || !Array.isArray(m.objects) || m.objects.length > RESOURCE_MAX || !m.objects.every(positive)) return 'resource: objects';
      return { type: 'resource', objects: [...(m.objects as number[])] };
    default:
      return `unknown message type ${JSON.stringify(String(m.type)).slice(0, 40)}`;
  }
}
