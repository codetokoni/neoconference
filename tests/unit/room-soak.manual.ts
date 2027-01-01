import { chromium } from "@playwright/test";
import { startRoomBench } from "./roomBench";
import type { Bench } from "./roomBenchPage";

/**
 * Not a check: one long share with the presenter's camera and effects on, in
 * a real room on a LiveKit server on this computer (roomBench.ts says how to
 * start it). Every minute: the pictures B got from each, whether any had A's
 * room in it, and the memory A and B hold.
 *   npx tsx tests/unit/room-soak.manual.ts [minutes, 10]
 */
type W = { __bench: Bench; gc?: () => void };
const minutes = Number(process.argv[2] ?? 10);
(async () => {
  const bench = await startRoomBench();
  const browser = await chromium.launch({
    args: [...(process.platform === "win32" ? ["--use-angle=d3d11", "--enable-gpu"] : []), "--autoplay-policy=no-user-gesture-required", "--enable-precise-memory-info", "--js-flags=--expose-gc"],
  });
  const room = `soak-${Date.now().toString(36)}`;
  const errors: string[] = [];
  const join = async (id: string, name: string, presenter: boolean) => {
    bench.people.set(id, { name, role: "participant" });
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    page.on("pageerror", (e) => errors.push(`${id}: ${String(e).slice(0, 200)}`));
    if (presenter)
      await page.addInitScript((s) => sessionStorage.setItem("nc:effects", s), JSON.stringify({ room, settings: { background: { type: "blur", amount: 85 }, touchUp: { smooth: 40, light: 30 }, lenses: { eyes: "round", head: null, face: null, scene: null } } }));
    await page.goto(`${bench.url}/room/${room}?who=${id}&name=${encodeURIComponent(name)}`);
    if (presenter) await page.getByRole("switch", { name: "Turn camera on" }).click();
    await page.getByRole("button", { name: /Join Room/ }).click();
    await page.locator(".room-shell").waitFor({ timeout: 20_000 });
    await page.evaluate(() => setInterval(() => document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true })), 500));
    return page;
  };
  const a = await join("user_a", "Ann Lee", true);
  const b = await join("user_b", "Ben Lee", false);
  await a.getByRole("button", { name: "Share screen", exact: true }).click();
  await b.locator(".neo-stage-camera video").waitFor({ timeout: 20_000 });
  await b.waitForTimeout(5000);

  const memory = async (p: typeof a) => {
    await p.evaluate(async () => {
      (window as unknown as W).gc?.();
      await new Promise((r) => setTimeout(r, 200));
      (window as unknown as W).gc?.();
    });
    return p.evaluate(() => Math.round((performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize / 1e5) / 10);
  };
  // What the page notes of every picture is emptied each time, so it is not counted as the site's memory.
  const pictures = () =>
    b.evaluate(() => {
      const seen = (window as unknown as W).__bench.seen;
      return Object.values(seen)
        .map((v) => {
          const r = { n: v.length, wall: Math.max(0, ...v.map((x) => x.wall)) };
          v.length = 0;
          return r;
        })
        .filter((r) => r.n);
    });
  await pictures();
  for (let i = 1; i <= minutes; i++) {
    const from = Date.now();
    await b.waitForTimeout(60_000);
    const got = await pictures();
    const s = (Date.now() - from) / 1000;
    const [ma, mb] = await Promise.all([memory(a), memory(b)]);
    console.log(`minute ${i}: ${got.map((g) => `${(g.n / s).toFixed(1)}/s (room showing ${(g.wall * 100).toFixed(1)}%)`).join(", ")}; memory A ${ma} MB, B ${mb} MB; workers ${a.workers().length}; stage ${await b.locator(".neo-stage-share video").count()}+${await b.locator(".neo-stage-camera video").count()}`);
  }
  console.log(`errors: ${errors.length ? errors.slice(0, 5).join(" | ") : "none"}`);
  await browser.close();
  await bench.close();
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
