import { chromium } from "@playwright/test";
import path from "node:path";
import { startRoomBench } from "./roomBench";

/**
 * Not a check: pictures of the join screen, the room, a share and the Video
 * Effects panel, on a computer and a phone, to look at. Needs the LiveKit
 * server in roomBench.ts. npx tsx tests/unit/room-look.manual.ts <folder>
 */
const out = process.argv[2] ?? ".";
(async () => {
  const bench = await startRoomBench();
  console.log("page", Math.round(bench.pageSize() / 1e6), "MB");
  const browser = await chromium.launch({ args: ["--use-angle=d3d11", "--enable-gpu", "--autoplay-policy=no-user-gesture-required"] });
  const room = `look-${Date.now().toString(36)}`;
  const open = async (id: string, name: string, w: number, h: number, phone = false) => {
    bench.people.set(id, { name });
    const c = await browser.newContext({ viewport: { width: w, height: h }, isMobile: phone, hasTouch: phone });
    const p = await c.newPage();
    p.on("pageerror", (e) => console.log(id, String(e).slice(0, 300)));
    p.on("console", (m) => /effects/.test(m.text()) && m.type() !== "log" && console.log(id, m.text().slice(0, 300)));
    await p.goto(`${bench.url}/room/${room}?who=${id}&name=${encodeURIComponent(name)}`);
    return p;
  };
  const shot = (p: import("@playwright/test").Page, name: string) => p.screenshot({ path: path.join(out, `${name}.png`) });
  const enter = async (p: import("@playwright/test").Page) => {
    await p.getByRole("button", { name: /Join Room/ }).click();
    await p.locator(".room-shell").waitFor({ timeout: 15_000 }).catch(() => shot(p, "stuck").then(() => console.log("did not get in")));
    await p.waitForTimeout(1500);
  };
  const [a, b, m] = await Promise.all([open("user_a", "Ann Lee", 1280, 800), open("user_b", "Ben Cole", 1280, 800), open("user_m", "Mia Obi", 390, 844, true)]);
  await a.getByRole("switch", { name: "Turn camera on" }).click();
  await a.getByRole("button", { name: "Video effects", exact: true }).click();
  await a.getByRole("button", { name: "Boardroom", exact: true }).click();
  await a.waitForTimeout(2500);
  await shot(a, "1-join-panel");
  await a.getByRole("button", { name: "Apply", exact: true }).click();
  await a.waitForTimeout(1500);
  await shot(a, "2-join-applied");
  await m.getByRole("switch", { name: "Turn camera on" }).click();
  await Promise.all([a, b, m].map(enter));
  await a.mouse.move(600, 400);
  await a.getByRole("button", { name: "Share screen", exact: true }).click();
  await a.waitForTimeout(3000);
  await a.mouse.move(610, 410);
  await b.mouse.move(610, 410);
  await b.waitForTimeout(300);
  await Promise.all([shot(a, "3-presenter"), shot(b, "4-viewer"), shot(m, "5-phone")]);
  await a.getByRole("button", { name: /^Video effects/ }).first().click();
  for (const [t, n] of [["Touch up", "touch"], ["Makeup", "makeup"], ["Lenses", "lenses"], ["Colour", "colour"], ["My looks", "looks"]]) {
    await a.getByRole("tab", { name: t }).click();
    if (n === "makeup") await a.getByRole("button", { name: "Evening Glam" }).click();
    if (n === "lenses") await a.getByRole("button", { name: "Aviators", exact: true }).click();
    await a.waitForTimeout(900);
    await shot(a, `6-${n}`);
  }
  await m.setViewportSize({ width: 844, height: 390 });
  await m.waitForTimeout(600);
  await shot(m, "7-phone-side");
  await m.evaluate(() => window.dispatchEvent(new CustomEvent("neo:open-effects")));
  await m.waitForTimeout(1500);
  await shot(m, "8-phone-side-panel");
  await m.setViewportSize({ width: 390, height: 844 });
  await m.waitForTimeout(600);
  await shot(m, "9-phone-panel");
  await browser.close();
  await bench.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
