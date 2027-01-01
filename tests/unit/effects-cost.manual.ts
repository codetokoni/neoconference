import { chromium } from "@playwright/test";
import { startBench } from "./effectsHarness";
import type { Fx } from "./effectsPage";

/**
 * Not a check: what Video Effects costs on this computer. Pictures a second
 * and time for each picture with effects off, a background, and everything
 * on, at each quality; then on and off many times, for anything left behind.
 *   npx tsx tests/unit/effects-cost.manual.ts [seconds each, 5]
 * "software" as a second argument draws without a graphics card.
 */
const seconds = Number(process.argv[2] ?? 5);
const software = process.argv[3] === "software";
(async () => {
  const bench = await startBench();
  const browser = await chromium.launch({ args: [...(software ? [] : ["--use-angle=d3d11", "--enable-gpu"]), "--enable-precise-memory-info", "--js-flags=--expose-gc"] });
  const page = await browser.newPage();
  await page.goto(bench.url);
  await page.waitForFunction(() => !!(window as never as { __fx?: unknown }).__fx);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const cpu = async () => (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "TaskDuration")!.value;
  console.log(await page.evaluate(() => {
    const g = document.createElement("canvas").getContext("webgl2")!;
    const e = g.getExtension("WEBGL_debug_renderer_info");
    return `drawn by ${e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : "?"}; ${navigator.hardwareConcurrency} threads`;
  }));

  const rows: Record<string, unknown>[] = [];
  for (const mode of ["high", "balanced", "saver", "auto"] as const)
    for (const what of ["off", "blur", "everything"] as const) {
      const before = await cpu();
      const r = await page.evaluate(
        async ([m, w, s]) => {
          const f = (window as never as { __fx: Fx }).__fx;
          const cam = f.camera({}, m === "high" ? 1920 : 1280, m === "high" ? 1080 : 720);
          const e = new f.EffectsEngine(f.pictures as never);
          e.setMode(m as never);
          e.setSettings(
            f.merge(
              (w === "off" ? {} : w === "blur" ? { background: { type: "blur", amount: 55 } } : { background: { type: "preset", key: "boardroom" }, touchUp: { smooth: 50, blemish: 40, light: 40, underEye: 30, glow: 20 }, makeup: { lipstick: { shade: "rose", amount: 50 }, blush: { shade: "rose", amount: 40 } }, lenses: { eyes: "round", head: null, face: null, scene: "sparkles" }, look: { id: "warm", amount: 60 } }) as never,
            ) as never,
          );
          e.start(cam.track, { output: true });
          const out = f.watch(e.output!).seen;
          await f.until(() => out.length > 25 || (w === "off" && out.length > 5), 20_000);
          const [n, t] = [out.length, performance.now()];
          await f.wait((s as number) * 1000);
          const fps = ((out.length - n) * 1000) / (performance.now() - t);
          const res = { "out/s": +fps.toFixed(1), "ms a picture": +e.ms.toFixed(1), level: e.status.level };
          e.stop();
          cam.stop();
          return res;
        },
        [mode, what, seconds] as const,
      );
      const page_s = (await cpu()) - before;
      rows.push({ quality: mode, effects: what, ...r, "page CPU s": +page_s.toFixed(1) });
    }
  console.table(rows);

  // On and off, over and over: memory and workers after must be as before.
  const cycle = (n: number) =>
    page.evaluate(async (times) => {
      const f = (window as never as { __fx: Fx }).__fx;
      for (let i = 0; i < times; i++) {
        const cam = f.camera({});
        const e = new f.EffectsEngine(f.pictures as never);
        e.setSettings(f.merge({ background: { type: "blur", amount: 50 }, lenses: { eyes: "round", head: null, face: null, scene: null } }) as never);
        e.start(cam.track, { output: true });
        const out = f.watch(e.output!).seen;
        await f.until(() => out.length > 3, 10_000);
        e.stop();
        cam.stop();
      }
      (window as never as { gc?: () => void }).gc?.();
      await f.wait(300);
      (window as never as { gc?: () => void }).gc?.();
      return (performance as never as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize / 1e6;
    }, n);
  const heap: string[] = [];
  for (let i = 0; i < 4; i++) heap.push(`${(await cycle(5)).toFixed(1)} MB, ${page.workers().length} workers`);
  console.log("after each 5 times on and off:", heap.join(" | "));
  await browser.close();
  await bench.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
