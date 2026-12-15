/**
 * Shared objects kept by number *and epoch* (docs/08-preview.md §1): a page of epoch e resolves a
 * number to the newest version not later than e.
 *
 * No Node APIs.
 */
import type { PdfObject } from '@texforge/protocol';

interface Version {
  epoch: number;
  obj: PdfObject;
}

export class ResourceStore {
  readonly #byNum = new Map<number, Version[]>();

  /** Adds objects of one epoch; a second set for the same epoch and number replaces the first. */
  add(epoch: number, objects: readonly PdfObject[]): void {
    for (const obj of objects) {
      let versions = this.#byNum.get(obj.num);
      if (!versions) {
        versions = [];
        this.#byNum.set(obj.num, versions);
      }
      let i = versions.length;
      while (i > 0 && versions[i - 1]!.epoch > epoch) i--;
      if (i > 0 && versions[i - 1]!.epoch === epoch) versions[i - 1] = { epoch, obj };
      else versions.splice(i, 0, { epoch, obj });
    }
  }

  /** The newest version of `num` not later than `epoch`. */
  resolve(num: number, epoch: number): PdfObject | undefined {
    const versions = this.#byNum.get(num);
    if (!versions) return undefined;
    for (let i = versions.length - 1; i >= 0; i--) if (versions[i]!.epoch <= epoch) return versions[i]!.obj;
    return undefined;
  }

  /** Drops every version that no page of the given epochs can reach (the newest ≤ each epoch). */
  prune(liveEpochs: Iterable<number>): void {
    const epochs = [...liveEpochs];
    for (const [num, versions] of this.#byNum) {
      const keep = new Set<Version>();
      for (const e of epochs) {
        for (let i = versions.length - 1; i >= 0; i--) {
          if (versions[i]!.epoch <= e) {
            keep.add(versions[i]!);
            break;
          }
        }
      }
      const kept = versions.filter((v) => keep.has(v));
      if (kept.length === 0) this.#byNum.delete(num);
      else this.#byNum.set(num, kept);
    }
  }

  get size(): number {
    return this.#byNum.size;
  }

  /** Every version held, oldest epoch first within a number (to seed a new or restarted worker). */
  *versions(): IterableIterator<{ epoch: number; obj: PdfObject }> {
    for (const versions of this.#byNum.values()) for (const v of versions) yield { epoch: v.epoch, obj: v.obj };
  }
}
