/**
 * One open file as the session sees it: the document it has (the last one sent), the version
 * of that document, the byte table of its lines, and the log of earlier versions for mapping
 * positions. The editor's state may be ahead of what was sent when the text cannot be written
 * in the file's encoding (a character outside Latin-1); the changes since then are kept
 * composed and sent together once the text can be written again.
 */

import type { ChangeSet, Text } from '@codemirror/state';
import type { FileChange, FileId } from '@texforge/protocol';
import { LineBytes, VersionLog, byteEdits } from './adapter.ts';
import { describeFormat, encodable, encodeText, UnencodableError, type TextFormat } from './bytes.ts';

export class FileBuffer {
  readonly file: FileId;
  format: TextFormat;
  /** The last version sent (0: as read from disk). */
  version: number;
  /** Why the current text is not sent, if it is not. */
  problem: string | null = null;
  readonly log: VersionLog;
  private sentDoc: Text;
  private table: LineBytes;
  /** The changes from `sentDoc` to the editor's document, when it is ahead. */
  private unsent: ChangeSet | null = null;

  /**
   * `version`: the version the session already has of this text (0: as read from disk; more when
   * the app sent the session a new text of the file before it was opened, as Find in Project's
   * Replace does for files not open).
   */
  constructor(file: FileId, doc: Text, format: TextFormat, version = 0) {
    this.file = file;
    this.format = format;
    this.version = version;
    this.sentDoc = doc;
    this.table = LineBytes.of(doc, format);
    this.log = new VersionLog(version, doc);
  }

  /** The document the session has. */
  get sent(): Text {
    return this.sentDoc;
  }

  /** The whole text as a change, at the next version (for a file the session read differently). */
  whole(doc: Text): FileChange | null {
    if (!encodable(doc.toString(), this.format.encoding)) return null;
    this.version++;
    this.sentDoc = doc;
    this.table = LineBytes.of(doc, this.format);
    this.unsent = null;
    this.log.push(this.version, doc, null);
    return { file: this.file, version: this.version, text: encodeText(doc.toString(), this.format) };
  }

  /**
   * The editor's document went from `oldDoc` to `newDoc` by `changes`. Returns the change to
   * send, or null when there is nothing to send or the text cannot be written.
   */
  change(oldDoc: Text, changes: ChangeSet, newDoc: Text): FileChange | null {
    if (changes.empty) return null;
    const all = this.unsent === null ? changes : this.unsent.compose(changes);
    if (this.unsent === null && oldDoc !== this.sentDoc && !oldDoc.eq(this.sentDoc)) throw new Error(`${this.file}: change from a document the session does not have`);
    if (all.empty) {
      this.unsent = null;
      this.problem = null;
      return null;
    }
    let edits;
    try {
      edits = byteEdits(this.sentDoc, newDoc, all, this.table);
    } catch (err) {
      if (!(err instanceof UnencodableError)) throw err;
      this.unsent = all;
      this.problem = `cannot write ${err.message.replace(/ cannot be written in .*/, '')} in ${describeFormat(this.format).encoding}`;
      return null;
    }
    this.unsent = null;
    this.problem = null;
    this.version++;
    this.table = this.table.map(this.sentDoc, all, newDoc);
    this.sentDoc = newDoc;
    this.log.push(this.version, newDoc, all.desc);
    return { file: this.file, version: this.version, edits };
  }

  /** Byte offset in the sent document of a position in it. */
  offset(pos: number): number {
    return this.table.offset(this.sentDoc, Math.min(pos, this.sentDoc.length));
  }

  /** Map a position of the editor's document to the sent document (identity unless it is ahead). */
  toSent(pos: number): number {
    if (this.unsent === null) return pos;
    return this.unsent.desc.invertedDesc.mapPos(pos, -1);
  }

  /** The table of the sent document (tests). */
  get lineBytes(): LineBytes {
    return this.table;
  }

  /** The changes not yet sent, composed (tests). */
  get pending(): ChangeSet | null {
    return this.unsent;
  }

  /** Same document now saved: a mixed-EOL file is written with one ending. */
  saved(): void {
    if (this.format.mixedEol) this.format = { ...this.format, mixedEol: false };
  }
}
