/**
 * The session's side of fonts made from Metafont (docs/10 §1a; host/font-maker.ts): a run, or a
 * dvips page, missed a font that exists only as Metafont source; the conductor stops there (the
 * run has stopped or ended anyway), has it made, and runs again from the checkpoint before the
 * font was looked for, as after any change to a file it read. Each font is tried once per session.
 *
 * While a font is asked for or being made, what the run said of it is not shown; once made, the
 * run that follows finds it and says nothing; if Metafont failed, the diagnostic says so.
 */
import type { Diagnostic } from '@texforge/protocol';
import type { FontMaker } from '../host/font-maker.ts';
import { fontKey } from '../host/metafont.ts';
import type { MissingFont } from '../host/metafont.ts';

type Attempt = { state: 'making' } | { state: 'made'; files: string[]; ms: number } | { state: 'failed'; message: string; help: string };

export class FontWork {
  readonly maker: FontMaker;
  readonly #words: (f: MissingFont, why: string, log: string) => { message: string; help: string };
  readonly #attempts = new Map<string, Attempt>();
  /** The fonts being made: resolves to whether any was made. */
  busy: Promise<boolean> | null = null;

  constructor(maker: FontMaker, words: (f: MissingFont, why: string, log: string) => { message: string; help: string }) {
    this.maker = maker;
    this.#words = words;
  }

  /** The own font cache's root (host path). */
  get root(): string {
    return this.maker.trees.cache;
  }

  /** Start making the fonts of `asked` not tried before; their names, or null when there are none. */
  start(asked: Iterable<MissingFont>): string[] | null {
    const fresh = new Map<string, MissingFont>();
    for (const f of asked) {
      const k = fontKey(f);
      if (!this.#attempts.has(k) && !fresh.has(k)) fresh.set(k, f);
    }
    if (fresh.size === 0) return null;
    for (const k of fresh.keys()) this.#attempts.set(k, { state: 'making' });
    const work = (async () => {
      let made = false;
      for (const [k, f] of fresh) {
        try {
          const o = await this.maker.make(f);
          if (o.ok) {
            made = true;
            this.#attempts.set(k, { state: 'made', files: o.files, ms: o.ms });
          } else this.#attempts.set(k, { state: 'failed', ...this.#words(f, o.why, o.log) });
        } catch (e) {
          this.#attempts.set(k, { state: 'failed', ...this.#words(f, (e as Error).message, '') });
        }
      }
      return made;
    })();
    this.busy = work;
    return [...new Set([...fresh.values()].map((f) => f.name))];
  }

  /**
   * A diagnostic about a missed font as the client sees it: none while the font is asked for or
   * being made (the run after it is made says nothing of it), Metafont's failure if it failed.
   */
  shown(d: Diagnostic, f: MissingFont): Diagnostic | null {
    const a = this.#attempts.get(fontKey(f));
    if (!a || a.state === 'making') return null;
    if (a.state === 'failed') return { ...d, message: a.message, help: a.help };
    return {
      ...d,
      message: `Font ${f.name} was made from its Metafont source, but the run did not find it`,
      help: `TeXforge's Metafont made ${a.files.join(', ') || 'it'}, in TeXforge's own font cache, which the engines search after TeX Live's; the run that followed still did not find it.\n\n${d.help ?? ''}`.trim(),
    };
  }

  /** The words of the status line while fonts are made. */
  static detail(names: string[]): string {
    return `Making the font${names.length > 1 ? 's' : ''} ${names.join(', ')} (Metafont)`;
  }
}
