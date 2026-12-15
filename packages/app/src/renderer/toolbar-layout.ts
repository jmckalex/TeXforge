/**
 * Which toolbar controls fit (docs/11 §5a): one row, the left groups in order, the typeset side
 * at the right end. When the row is too narrow, controls leave from the end of the left side
 * (whole groups' dropdowns last of their group) into the "more" popover. Pure arithmetic: the
 * widths are measured once, the layout is computed for each width.
 */

export interface LayoutItem {
  id: string;
  group: string;
  width: number;
}

export interface Layout {
  shown: Set<string>;
  /** In toolbar order. */
  overflow: string[];
}

/**
 * @param left the left side's controls in order
 * @param right the width of the right end (always shown)
 * @param available the toolbar's inner width
 * @param more the "more" button's width
 * @param separator the gap a group boundary costs
 */
export function layoutToolbar(left: readonly LayoutItem[], right: number, available: number, more: number, separator: number): Layout {
  const width = (items: readonly LayoutItem[]): number => {
    let w = 0;
    let group: string | null = null;
    for (const it of items) {
      if (group !== null && it.group !== group) w += separator;
      group = it.group;
      w += it.width;
    }
    return w;
  };
  const room = available - right - (right > 0 ? separator : 0);
  if (width(left) <= room) return { shown: new Set(left.map((i) => i.id)), overflow: [] };
  let n = left.length;
  while (n > 0 && width(left.slice(0, n)) + separator + more > room) n--;
  return { shown: new Set(left.slice(0, n).map((i) => i.id)), overflow: left.slice(n).map((i) => i.id) };
}
