/**
 * The window's API as the panes and the project tools see it: the project with the document the
 * window typesets as its main file and engine (docs/01 §4). A project may hold several documents;
 * main says which one it opens with, and the shell moves to another when its tab is shown
 * (shell.ts #considerDocument). The shell listens to main's own `project` events and passes on
 * what the window shows with `show`; everything else is the real API.
 */

import type { AppEvents, ProjectInfo, TexforgeApi } from '../shared/api.ts';

export class DocumentApi {
  readonly api: TexforgeApi;
  #listeners = new Set<(p: ProjectInfo) => void>();
  #current: ProjectInfo | null = null;

  constructor(real: TexforgeApi) {
    const on = <K extends keyof AppEvents>(event: K, listener: (payload: AppEvents[K]) => void): (() => void) => {
      if (event !== 'project') return real.on(event, listener);
      const l = listener as (p: ProjectInfo) => void;
      this.#listeners.add(l);
      return () => this.#listeners.delete(l);
    };
    this.api = {
      ...real,
      on,
      project: { ...real.project, current: async () => this.#current ?? (await real.project.current()) },
    };
  }

  /** The project as the window now shows it. */
  get current(): ProjectInfo | null {
    return this.#current;
  }

  show(info: ProjectInfo): void {
    this.#current = info;
    for (const l of this.#listeners) {
      try {
        l(info);
      } catch (err) {
        console.error(err);
      }
    }
  }
}

let instance: DocumentApi | null = null;

/** The window's one DocumentApi over the preload's API. */
export function documentApiOf(real: TexforgeApi): DocumentApi {
  instance ??= new DocumentApi(real);
  return instance;
}
