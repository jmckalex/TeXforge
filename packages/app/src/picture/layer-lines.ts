/**
 * The layers' preamble lines an Apply sends (docs/22 §8 stage 6; packages/tikz layers.ts): for each
 * layer the picture puts items on that the paper's preamble does not have in its order, the
 * `\pgfdeclarelayer` it needs, and one `\pgfsetlayers` with the whole order. The preamble is the
 * paper's, as the window was given it (data, only read here); main checks the lines again
 * (`checkPreambleLines`) and the editor leaves out any the preamble has by then.
 */
import { declareLayer, LAYER_NAME, layersOf, type Layers, type Picture } from '@texforge/tikz';

/** The layers a picture puts items on (`pgfonlayer` blocks), in the order they first come. */
export function layersUsed(pic: Picture): string[] {
  const out: string[] = [];
  const walk = (items: Picture['items']): void => {
    for (const it of items) {
      if (it.kind !== 'scope') continue;
      if (it.env === 'pgfonlayer' && it.arg) {
        const name = pic.text.slice(it.arg.from + 1, it.arg.to - 1).trim();
        if (name !== 'main' && LAYER_NAME.test(name) && !out.includes(name)) out.push(name);
      }
      walk(it.items);
    }
  };
  walk(pic.items);
  return out;
}

/** The paper's layers, from its preamble (cut to what is read: the text before `\begin{document}`). */
export function paperLayers(preamble: string): Layers {
  const end = preamble.search(/\\begin\s*\{document\}/);
  return layersOf(end >= 0 ? preamble.slice(0, end) : preamble);
}

/**
 * The lines for the layers the picture uses that the paper does not order: each declared, put at
 * the back or the front (`placed`: as Send to Back or Bring to Front put it; otherwise
 * `background` at the back, any other at the front), and the order written once, last.
 */
export function preambleLinesFor(preamble: string, pic: Picture, placed: ReadonlyMap<string, 'back' | 'front'> = new Map()): string[] {
  let layers = paperLayers(preamble);
  const declares: string[] = [];
  let order: string | null = null;
  for (const name of layersUsed(pic)) {
    const where = placed.get(name) ?? (name === 'background' ? 'back' : 'front');
    const need = declareLayer(layers, name, where);
    if (!need) continue;
    for (const l of need.lines) {
      if (l.startsWith('\\pgfdeclarelayer')) declares.push(l);
      else order = l;
    }
    const names = /\{([^}]*)\}$/.exec(order ?? '')?.[1]?.split(',') ?? layers.order;
    layers = { ...layers, declared: [...layers.declared, name], order: names };
  }
  return order ? [...declares, order] : declares;
}
