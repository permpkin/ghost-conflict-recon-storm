/** A label on screen: centre, bottom edge, width and height. */
export interface LabelBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Bottom edge that keeps a label off those already placed. It goes above them, or below when that would leave the screen.
 * Each label is passed once, so rounding can't keep two of them pushing at each other forever.
 */
export function stackLabel(box: LabelBox, taken: readonly LabelBox[]): number {
  const beside = taken.filter((o) => Math.abs(o.x - box.x) < (o.w + box.w) / 2);
  const clashes = (o: LabelBox, y: number) => y > o.y - o.h && o.y > y - box.h;
  let y = box.y;
  for (const o of [...beside].sort((a, b) => b.y - a.y)) if (clashes(o, y)) y = o.y - o.h;
  if (y - box.h >= 0) return y;
  y = box.y;
  for (const o of beside.sort((a, b) => a.y - a.h - (b.y - b.h))) if (clashes(o, y)) y = o.y + box.h;
  return y;
}
