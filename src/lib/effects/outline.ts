// src/lib/effects/outline.ts
//
// Tidying the finder's outline of the person before it is used. Pure.

const CELLS = 64;
const ALL = CELLS * CELLS;
/** Sure enough to count as the person, 0–255. */
const SURE = 96;
/** Sure enough to be the middle of something, rather than a faint bridge between two things. */
const FIRM = 170;
/** A separate shape smaller than this share of the person is not one. */
const SMALL = 0.06;
/** Joined to the person by a thin neck and smaller than this: their own arm or hand. */
const ARM = 0.25;
/** Apart from the person, moving, and smaller than this: a hand held up to the camera. */
const HAND = 0.15;
/** With a face, and at least this share of the biggest shape: this is who is at the camera. */
const MAIN = 0.5;
/** Who was at the camera stays so until something is this much bigger. */
const STICKS = 1.3;
/**
 * The one at the camera fills less of the picture than this, and they are too
 * far away for anybody's face to be found; near again only above the second.
 */
const FAR = 0.16;
const NEAR = 0.19;
/** A hand that has not moved for this long is a thing. */
const STILL_MS = 2500;
/** What was hidden stays so this long after it was last there, so a thing the finder is in two minds about does not blink. */
const HIDDEN_MS = 10_000;
/** Somebody whose face was seen stays this long after, looking down or away. */
const PERSON_MS = 60_000;

/** Where a face was seen: its middle, and how far its person may reach to either side and above, all 0–1 of the picture. */
export type FaceAt = readonly [x: number, y: number, side: number, above: number];
/** That reach, from the height of a face in the picture's own points: shoulders, and hair or a hat. */
export const faceAt = (x: number, y: number, tall: number, width: number, height: number): FaceAt => [x, y, (1.8 * tall) / width, (1.3 * tall) / height];

/**
 * Who stays in the picture. The finder is as sure of a jacket on a chair as of
 * a person, and it often runs the two together, so how sure it is cannot say
 * which is which. What is biggest is the person at the camera and always
 * stays, but for something about as big with a face when that has none. Any
 * other shape stays only when a face has been seen in it: two people at one
 * camera both do, and the things behind them do not. A family across the room
 * is too far away for that, and there nothing of any size is hidden.
 */
export class People {
  /** When each cell was last empty. */
  private emptyAt = new Float64Array(ALL).fill(-Infinity);
  private hiddenAt = new Float64Array(ALL).fill(-Infinity);
  private faceAt = new Float64Array(ALL).fill(-Infinity);
  /** Where the person at the camera was in the last picture. */
  private main = new Uint8Array(ALL);
  private far = false;
  /** Another shape of some size is there, which only a face can keep: worth looking for one. */
  asking = false;

  /**
   * Takes away what is not a person. Changes `mask` in place. `faces` are the
   * ones seen just now; null where faces cannot be looked for at all, and then
   * every shape of some size stays.
   */
  keep(mask: Uint8Array, w: number, h: number, faces: readonly FaceAt[] | null, now: number): void {
    const [cw, ch] = [w / CELLS, h / CELLS];
    const top = new Uint8Array(ALL);
    for (let y = 0; y < CELLS; y++)
      for (let x = 0; x < CELLS; x++)
        for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) top[y * CELLS + x] = Math.max(top[y * CELLS + x], mask[Math.floor((y + 0.25 + j * 0.5) * ch) * w + Math.floor((x + 0.25 + i * 0.5) * cw)]);

    const { shape, sizes, joined } = shapes(top);
    this.asking = false;
    for (let c = 0; c < ALL; c++) if (top[c] < SURE) this.emptyAt[c] = now;
    // Nobody at all: what is left is the finder half believing in things.
    if (sizes.length < 2) return void mask.fill(0);
    for (const [x, y, side, above] of faces ?? []) {
      const s = shape[cellAt(x, y)];
      if (!s) continue;
      // Round the face only: what the finder has run together with them is not theirs.
      const [left, right, top] = [x - side, x + side, y - above].map((v) => Math.round(v * CELLS));
      for (let c = 0; c < ALL; c++) if (shape[c] === s && c % CELLS >= left && c % CELLS < right && c / CELLS >= top) this.faceAt[c] = now;
    }
    // How much of each shape: had a face lately, was hidden lately, has been there a while.
    const [face, hidden, still, before] = [0, 1, 2, 3].map(() => new Float64Array(sizes.length));
    const seen = new Float64Array(sizes.length).fill(-Infinity);
    for (let c = 0; c < ALL; c++) {
      const s = shape[c];
      if (!s) continue;
      if (now - this.faceAt[c] < PERSON_MS) face[s]++;
      seen[s] = Math.max(seen[s], this.faceAt[c]);
      if (now - this.hiddenAt[c] < HIDDEN_MS) hidden[s]++;
      if (now - this.emptyAt[c] > STILL_MS) still[s]++;
      before[s] += this.main[c];
    }
    const biggest = (of: (s: number) => boolean, weight = (_: number) => 1) => sizes.reduce((best, n, s) => (s && of(s) && (!best || n * weight(s) > sizes[best] * weight(best)) ? s : best), 0);
    const size = sizes[biggest(() => true)];
    const main =
      biggest((s) => face[s] > sizes[s] / 2 && sizes[s] >= size * MAIN) ||
      biggest(
        () => true,
        (s) => (before[s] > sizes[s] / 2 ? STICKS : 1),
      );
    for (let c = 0; c < ALL; c++) this.main[c] = shape[c] === main ? 1 : 0;
    this.far = sizes[main] < ALL * (this.far ? NEAR : FAR);
    const keep = sizes.map((n, s) => {
      if (s === main) return true;
      const share = n / sizes[main];
      const [wasHidden, isStill] = [hidden[s] >= n / 2, still[s] >= n * 0.7];
      // A thing just hidden, which the person now leans against, is not their arm.
      if (joined[main].has(s) && share < ARM && !(wasHidden && isStill)) return true;
      if (share < SMALL) return false;
      this.asking = true;
      if (!faces || face[s] > n / 2 || (this.far && share >= ARM)) return true;
      return share < HAND && !wasHidden && !isStill;
    });
    for (let c = 0; c < ALL; c++) {
      const s = shape[c];
      if (!s) continue;
      if (!keep[s]) this.hiddenAt[c] = now;
      // They move about: where they are now is theirs as well, but for no longer than before.
      // Not for the one at the camera, who stays anyway and may have a thing run together with them.
      else if (s !== main && face[s] > sizes[s] / 2) this.faceAt[c] = seen[s];
    }
    only(mask, w, h, shape, keep);
  }

  reset(): void {
    for (const a of [this.emptyAt, this.hiddenAt, this.faceAt]) a.fill(-Infinity);
    this.main.fill(0);
    this.asking = this.far = false;
  }
}

/** What stays is the kept shapes and their soft edge, two cells wide; nothing else, however faint. */
function only(mask: Uint8Array, w: number, h: number, shape: Int16Array, keep: boolean[]): void {
  const on = new Float32Array(ALL);
  for (let y = 0; y < CELLS; y++)
    for (let x = 0; x < CELLS; x++) {
      const s = shape[y * CELLS + x];
      if (!s || !keep[s]) continue;
      for (let j = Math.max(0, y - 2); j <= Math.min(CELLS - 1, y + 2); j++)
        for (let i = Math.max(0, x - 2); i <= Math.min(CELLS - 1, x + 2); i++) {
          const other = shape[j * CELLS + i];
          if (!other || keep[other]) on[j * CELLS + i] = 1;
        }
    }
  // Between the cells, so that a cut is a slope and not a staircase.
  const between = (n: number, size: number): [number, number, number] => {
    const at = Math.max(0, Math.min(CELLS - 1, ((n + 0.5) * CELLS) / size - 0.5));
    const low = Math.floor(at);
    return [low, Math.min(CELLS - 1, low + 1), at - low];
  };
  const across = Array.from({ length: w }, (_, x) => between(x, w));
  for (let y = 0; y < h; y++) {
    const [a, b, t] = between(y, h);
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!mask[p]) continue;
      const [l, r, u] = across[x];
      const top = on[a * CELLS + l] * (1 - u) + on[a * CELLS + r] * u;
      const low = on[b * CELLS + l] * (1 - u) + on[b * CELLS + r] * u;
      mask[p] *= top * (1 - t) + low * t;
    }
  }
}

const cellAt = (x: number, y: number) => {
  const on = (v: number) => Math.max(0, Math.min(CELLS - 1, Math.floor(v * CELLS)));
  return on(y) * CELLS + on(x);
};

/**
 * The separate shapes in the outline, numbered from 1, cut apart where only a
 * thin or a faint neck joins them: what is left after taking a cell off every
 * edge is the middles, and every other cell goes with the nearest middle.
 */
function shapes(top: Uint8Array): { shape: Int16Array; sizes: number[]; joined: Set<number>[] } {
  const round = (c: number) => {
    const x = c % CELLS;
    return [x > 0 ? c - 1 : -1, x < CELLS - 1 ? c + 1 : -1, c - CELLS, c + CELLS].filter((n) => n >= 0 && n < ALL);
  };
  const shape = new Int16Array(ALL);
  const sizes = [0];
  const fill = (from: number, id: number, of: (c: number) => boolean): number[] => {
    const cells = [from];
    shape[from] = id;
    for (let i = 0; i < cells.length; i++)
      for (const n of round(cells[i]))
        if (!shape[n] && of(n)) {
          shape[n] = id;
          cells.push(n);
        }
    return cells;
  };
  const middle = (c: number) => top[c] >= FIRM && round(c).every((n) => top[n] >= FIRM);
  let edge: number[] = [];
  for (let c = 0; c < ALL; c++) {
    if (shape[c] || !middle(c)) continue;
    sizes.push(0);
    edge.push(...fill(c, sizes.length - 1, middle));
  }
  // Outwards from all of them at once.
  while (edge.length) {
    const next: number[] = [];
    for (const c of edge)
      for (const n of round(c))
        if (!shape[n] && top[n] >= SURE) {
          shape[n] = shape[c];
          next.push(n);
        }
    edge = next;
  }
  // Too thin or too faint to have a middle.
  for (let c = 0; c < ALL; c++) {
    if (shape[c] || top[c] < SURE) continue;
    sizes.push(0);
    fill(c, sizes.length - 1, (n) => top[n] >= SURE);
  }
  const joined = sizes.map(() => new Set<number>());
  for (let c = 0; c < ALL; c++) {
    if (!shape[c]) continue;
    sizes[shape[c]]++;
    // A wrist is as sure as the arm; a faint bridge is two things beside each other.
    if (top[c] >= FIRM) for (const n of round(c)) if (shape[n] && shape[n] !== shape[c] && top[n] >= FIRM) joined[shape[c]].add(shape[n]);
  }
  return { shape, sizes, joined };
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
