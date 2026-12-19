// Run: npx tsx src/lib/__tests__/heldFrame.smoke.ts
//
// The queue screen keeps a participant's last good picture up when their
// phone sends black (locked, or the join page in the background), 19 Dec
// 2026. isPicture() decides what counts as a picture.

import assert from "node:assert/strict";
import { isPicture } from "../../components/video/useHeldFrame";

let n = 0;
const t = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ok  ${name}`);
};

const frame = (px: (i: number) => [number, number, number]) => {
  const d = new Uint8ClampedArray(32 * 24 * 4);
  for (let i = 0; i < 32 * 24; i++) {
    const [r, g, b] = px(i);
    d[i * 4] = r;
    d[i * 4 + 1] = g;
    d[i * 4 + 2] = b;
    d[i * 4 + 3] = 255;
  }
  return d;
};

t("black is not a picture", () => {
  assert.equal(isPicture(frame(() => [0, 0, 0])), false);
  assert.equal(isPicture(frame((i) => (i % 7 ? [3, 3, 3] : [9, 9, 9]))), false);
});

t("one flat grey is not a picture", () => {
  assert.equal(isPicture(frame(() => [40, 40, 40])), false);
  assert.equal(isPicture(frame(() => [200, 120, 160])), false);
});

t("a face against a wall is a picture", () => {
  assert.equal(isPicture(frame((i) => ((i % 32) > 18 ? [90, 60, 50] : [230, 190, 200]))), true);
});

t("a dim room with some detail is still a picture", () => {
  assert.equal(isPicture(frame((i) => ((i >> 3) % 2 ? [30, 28, 26] : [12, 12, 12]))), true);
});

t("nothing at all is not a picture", () => {
  assert.equal(isPicture(new Uint8ClampedArray(0)), false);
});

console.log(`heldFrame: ${n} checks passed`);
