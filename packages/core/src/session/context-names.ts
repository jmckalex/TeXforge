/**
 * ConTeXt's commands for completion (docs/20-context.md §5), from the interface file of the
 * user's own ConTeXt (`tex/context/interface/mkiv/context-en.xml`, in the TeX trees), read when
 * a session opens: nothing of it is shipped with TeXforge. Each `<cd:command>` is a command (its
 * instances, when it has them); an environment is its `\start…` and `\stop…`. Arguments in
 * xparse's letters, as the editor's completion takes them: `[…]` required `r[]`, optional `o`,
 * `{…}` `m`. A command with an argument of another kind is offered by name alone.
 */
import type { DefinedName, Names } from '@texforge/protocol';
import type { DiskSource } from '../vfs/disk.ts';

export const CONTEXT_INTERFACE = 'tex/context/interface/mkiv/context-en.xml';

const attr = (tag: string, name: string): string | null => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? null;

function argsOf(body: string): string | undefined {
  const a = /<cd:arguments>([\s\S]*?)<\/cd:arguments>/.exec(body);
  if (!a) return '';
  const out: string[] = [];
  // the arguments' own elements, not what they hold
  for (const m of a[1]!.matchAll(/<cd:(keywords|assignments|content|csname|delimiter|string|position|angles|triplet|dimension|apply|index|template|text|resolve)\b([^>]*)>/g)) {
    const kind = m[1]!;
    const optional = attr(m[2]!, 'optional') === 'yes';
    if (kind === 'keywords' || kind === 'assignments') {
      if (attr(m[2]!, 'delimiters') === 'braces') out.push(optional ? '' : 'm');
      else out.push(optional ? 'o' : 'r[]');
    } else if (kind === 'content') out.push(optional ? '' : 'm');
    else return undefined;
  }
  return out.filter(Boolean).join(' ');
}

/** The commands of an interface file's text. */
export function contextNames(xml: string): DefinedName[] {
  const byName = new Map<string, DefinedName>();
  const add = (name: string, args: string | undefined) => {
    if (!/^[A-Za-z]+$/.test(name) || byName.has(name)) return;
    byName.set(name, { name, kind: 'command', origin: 'format', how: 'macro', ...(args ? { args } : {}) });
  };
  for (const m of xml.matchAll(/<cd:command\b([^>]*?)(\/>|>([\s\S]*?)<\/cd:command>)/g)) {
    const tag = m[1]!;
    const body = m[3] ?? '';
    if (attr(tag, 'level') === 'system') continue;
    const name = attr(tag, 'name');
    if (!name) continue;
    let names = [name];
    const inst = /<cd:instances>([\s\S]*?)<\/cd:instances>/.exec(body);
    if (inst) names = [...inst[1]!.matchAll(/<cd:constant\s+value="([^"]+)"/g)].map((x) => x[1]!);
    else if (/<cd:sequence>/.test(body)) {
      const seq = /<cd:sequence>([\s\S]*?)<\/cd:sequence>/.exec(body)![1]!;
      if (/<cd:variable\b/.test(seq)) continue;
      names = [[...seq.matchAll(/<cd:(?:string|instance)\s+value="([^"]+)"/g)].map((x) => x[1]!).join('')];
    }
    const args = argsOf(body);
    for (const n of names) {
      if (attr(tag, 'type') === 'environment') {
        add(`start${n}`, args);
        add(`stop${n}`, '');
      } else add(n, args);
    }
  }
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The `names` message for the trees' ConTeXt, or null when none of them has its interface file. */
export function contextNamesMessage(disks: readonly DiskSource[]): Names | null {
  for (let i = 1; i < disks.length; i++) {
    let bytes: Uint8Array | null = null;
    try {
      bytes = disks[i]!.read(CONTEXT_INTERFACE);
    } catch {
      bytes = null;
    }
    if (!bytes) continue;
    const names = contextNames(new TextDecoder('utf-8').decode(bytes));
    return names.length > 0 ? { type: 'names', engine: 'luametatex', names, internal: [] } : null;
  }
  return null;
}
