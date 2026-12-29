// src/lib/effects/outline.ts
//
// Tidying the finder's outline of the person before it is used. Pure.

const CELLS = 64;
/** Sure enough to count as the person, 0–255. */
const SURE = 96;
/** A separate patch smaller than this share of the biggest is not a person. */
const SMALL = 0.06;

/**
 * Takes away small patches apart from the person: a chair or a lamp the finder
 * half believed in, which would show a piece of the room. Two people both
 * stay. Changes `mask` in place.
 */
export function dropPatches(mask: Uint8Array, w: number, h: number): void {
  const [cw, ch] = [w / CELLS, h / CELLS];
  const cell = new Uint8Array(CELLS * CELLS);
  for (let y = 0; y < CELLS; y++)
    for (let x = 0; x < CELLS; x++) {
      let top = 0;
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) top = Math.max(top, mask[Math.floor((y + 0.25 + j * 0.5) * ch) * w + Math.floor((x + 0.25 + i * 0.5) * cw)]);
      cell[y * CELLS + x] = top >= SURE ? 1 : 0;
    }
  const patch = new Int16Array(CELLS * CELLS);
  const sizes = [0];
  const stack: number[] = [];
  for (let i = 0; i < cell.length; i++) {
    if (!cell[i] || patch[i]) continue;
    const id = sizes.length;
    sizes.push(0);
    stack.push(i);
    patch[i] = id;
    while (stack.length) {
      const at = stack.pop()!;
      sizes[id]++;
      const x = at % CELLS;
      for (const n of [x > 0 ? at - 1 : -1, x < CELLS - 1 ? at + 1 : -1, at - CELLS, at + CELLS]) {
        if (n < 0 || n >= cell.length || !cell[n] || patch[n]) continue;
        patch[n] = id;
        stack.push(n);
      }
    }
  }
  const biggest = Math.max(...sizes);
  if (!biggest) return;
  const keep = sizes.map((s) => s >= biggest * SMALL);
  if (keep.every((k, i) => k || i === 0)) return;
  for (let y = 0; y < h; y++) {
    const cy = Math.min(CELLS - 1, Math.floor(y / ch));
    for (let x = 0; x < w; x++) {
      const at = cy * CELLS + Math.min(CELLS - 1, Math.floor(x / cw));
      // Its soft edge too, which reaches into the cells round it.
      const near = patch[at] || patch[at + 1] || patch[at - 1] || patch[at + CELLS] || patch[at - CELLS];
      if (near && !keep[near]) mask[y * w + x] = 0;
    }
  }
}

/**
 * Steadies the outline from one picture to the next: a small change at an
 * edge is the finder wavering and is eased; a big one is the person moving
 * and is followed at once. Changes `next` in place.
 */
export function steady(next: Uint8Array, before: Uint8Array): void {
  if (before.length !== next.length) return;
  for (let i = 0; i < next.length; i++) {
    const d = next[i] - before[i];
    if (d) next[i] = before[i] + d * Math.min(1, 0.45 + (Math.abs(d) / 255) * 1.4);
  }
}
