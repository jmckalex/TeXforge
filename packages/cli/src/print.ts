// Printing session messages for a terminal.
import type { Diagnostic, SessionMessage } from '@texforge/protocol';

export function diagnosticLine(d: Diagnostic): string {
  const where = d.file ? `${d.file}${d.line ? `:${d.line}` : ''}: ` : '';
  const page = d.page !== undefined ? ` [page ${d.page + 1}]` : '';
  return `${where}${d.severity}: ${d.message.split('\n')[0]}${page}`;
}

export class Printer {
  readonly quiet: boolean;
  readonly t0 = performance.now();
  #diags: string[] = [];
  #pages = 0;
  constructor(quiet = false) {
    this.quiet = quiet;
  }
  #t(): string {
    return `${((performance.now() - this.t0) / 1000).toFixed(3)}s`.padStart(9);
  }
  receive(m: SessionMessage): void {
    switch (m.type) {
      case 'page': {
        this.#pages++;
        const o = m.output;
        const size = o.kind === 'pdf-file' ? `${o.bytes.length} bytes` : o.kind === 'pdf-objects' ? `${o.own.length} objects, ${o.own.reduce((n, x) => n + x.bytes.length, 0)} bytes, needs ${o.needs.length}` : o.kind;
        if (!this.quiet) console.log(`${this.#t()}  page ${m.index + 1} (epoch ${m.epoch}, ${size}${m.provisional ? ', provisional' : ''})`);
        break;
      }
      case 'structure':
        if (!this.quiet) console.log(`${this.#t()}  structure: ${m.outline.length} headings, ${m.labels.length} labels, ${m.citations.length} citations, reads ${m.inputs.join(' ')}`);
        break;
      case 'status': {
        const ms = m.ms ? ' ' + Object.entries(m.ms).map(([k, v]) => `${k} ${Number(v).toFixed(1)} ms`).join(', ') : '';
        if (!this.quiet || m.phase === 'settled' || m.phase === 'failed')
          console.log(`${this.#t()}  ${m.phase}${m.detail ? ` (${m.detail})` : ''} epoch ${m.epoch}, ${m.current} pages current${m.total !== undefined ? ` of ${m.total}` : ''}${ms}`);
        if (m.phase === 'settled' || m.phase === 'failed') {
          for (const d of this.#diags) console.log(`           ${d}`);
        }
        break;
      }
      case 'diagnostics':
        this.#diags = m.items.map(diagnosticLine);
        break;
      case 'invalidated':
        if (!this.quiet) console.log(`${this.#t()}  invalidated from page ${m.from + 1} (epoch ${m.epoch})`);
        break;
    }
  }
}
