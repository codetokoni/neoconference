import { chromium, expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { startRoomBench, type RoomBench } from "./roomBench";
import type { Bench } from "./roomBenchPage";

/**
 * Two (or three) people in the site's real room page on a LiveKit server on
 * this computer: how to start it is in roomBench.ts. Not run without it.
 */
test.skip(!process.env.LIVEKIT_BENCH, "needs a local LiveKit server (roomBench.ts)");
test.describe.configure({ mode: "parallel", timeout: 75_000 });

type W = { __bench: Bench };
let bench: RoomBench;
let browser: Browser;
test.beforeAll(async () => {
  bench = await startRoomBench();
  browser = await chromium.launch({ args: [...(process.platform === "win32" ? ["--use-angle=d3d11", "--enable-gpu"] : []), "--autoplay-policy=no-user-gesture-required"] });
});
test.afterAll(async () => {
  await browser?.close();
  await bench?.close();
});

const TEAL = { type: "colour", colour: "#0e7490" };
let n = 0;
const newRoom = () => `bench-${process.pid}-${Date.now().toString(36)}-${n++}`;
const contexts: BrowserContext[] = [];
test.afterEach(async ({}, info) => {
  // What each person saw, when something went wrong.
  if (info.status !== info.expectedStatus)
    await Promise.all(contexts.flatMap((c, i) => c.pages().map((p) => p.screenshot({ path: info.outputPath(`person-${i}.png`) }).catch(() => {}))));
  await Promise.all(contexts.splice(0).map((c) => c.close()));
});

async function join(room: string, id: string, name: string, o: { camera?: boolean; background?: object; look?: object; role?: string; phone?: boolean; size?: [number, number] } = {}): Promise<Page> {
  bench.people.set(id, { name, role: o.role ?? "participant" });
  const [width, height] = o.size ?? (o.phone ? [390, 844] : [1280, 800]);
  const c = await browser.newContext({ viewport: { width, height }, hasTouch: !!o.phone, isMobile: !!o.phone });
  contexts.push(c);
  const page = await c.newPage();
  page.setDefaultTimeout(12_000);
  page.on("pageerror", (e) => console.log(`${id}: ${String(e).slice(0, 300)}`));
  if (o.background || o.look)
    await page.addInitScript((s) => sessionStorage.getItem("nc:effects") || sessionStorage.setItem("nc:effects", s), JSON.stringify({ room, settings: { background: o.background, ...o.look } }));
  await page.goto(`${bench.url}/room/${room}?who=${id}&name=${encodeURIComponent(name)}`);
  if (o.camera) await page.getByRole("switch", { name: "Turn camera on" }).click();
  await page.getByRole("button", { name: /Join Room/ }).click();
  await expect(page.locator(".room-shell")).toBeVisible({ timeout: 20_000 });
  // The controls hide while nobody moves.
  await page.evaluate(() => setInterval(() => document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true })), 500));
  await page.mouse.move(400, 300);
  return page;
}
/** Each camera or screen `page` has had pictures from: the worst for the room showing, and the last corner. */
const received = (page: Page) =>
  page.evaluate(() =>
    // The connection also keeps spare, empty places for cameras to come.
    Object.fromEntries(Object.entries((window as unknown as W).__bench.seen).filter(([, v]) => v.length).map(([k, v]) => [k, { n: v.length, wall: Math.max(...v.map((x) => x.wall)), last: v[v.length - 1].corner }])),
  );

test("A shares and stays on camera; B sees all four corners, A's own camera and A's background", async () => {
  const room = newRoom();
  const a = await join(room, "user_a", "Ann Lee", { camera: true, background: TEAL });
  const [b, c] = await Promise.all([join(room, "user_b", "Ben Lee"), join(room, "user_c", "Ann Lee", { camera: true })]);
  await a.getByRole("button", { name: "Share screen", exact: true }).click();
  const share = b.locator(".neo-stage-share video");
  const cam = b.locator(".neo-stage-camera video");
  await expect(share).toBeVisible({ timeout: 20_000 });
  await expect(cam).toBeVisible();
  await expect.poll(() => cam.evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 15_000 }).toBeGreaterThan(0);
  const read = (sel: string) =>
    b.locator(sel).evaluate(async (v: HTMLVideoElement) => {
      const cv = document.createElement("canvas");
      cv.width = 128;
      cv.height = 72;
      const x = cv.getContext("2d")!;
      x.drawImage(v, 0, 0, 128, 72);
      const at = (px: number, py: number) => Array.from(x.getImageData(px, py, 1, 1).data).slice(0, 3);
      const box = v.getBoundingClientRect();
      return { corners: [at(3, 3), at(124, 3), at(3, 68), at(124, 68)], fit: getComputedStyle(v).objectFit, shape: v.videoWidth / v.videoHeight, box: [box.width, box.height] };
    });
  await expect.poll(async () => (await read(".neo-stage-share video")).corners[0][0], { timeout: 15_000 }).toBeGreaterThan(180);
  const s = await read(".neo-stage-share video");
  const near = (got: number[], want: number[]) => got.forEach((v, i) => expect(Math.abs(v - want[i]), `${got} for ${want}`).toBeLessThan(60));
  near(s.corners[0], [255, 0, 0]);
  near(s.corners[1], [0, 0, 255]);
  near(s.corners[2], [255, 255, 0]);
  near(s.corners[3], [255, 136, 0]);
  expect(s.fit).toBe("contain");

  // The camera beside it is the presenter's, not the other Ann Lee's: with her background, and never her room.
  const k = await read(".neo-stage-camera video");
  near(k.corners[0], [14, 116, 144]);
  const got = await received(b);
  expect(Object.keys(got).length).toBeGreaterThanOrEqual(2);
  const raw = Object.values(got).filter((v) => v.wall > 0.3);
  // Only C's, who chose no background.
  expect(raw).toHaveLength(1);

  // C speaks; the camera beside the share is still A's.
  await c.evaluate(() => (window as unknown as W).__bench.fake.gum);
  await b.waitForTimeout(500);
  near((await read(".neo-stage-camera video")).corners[0], [14, 116, 144]);

  // The screen itself has no effect on it, and A's camera, microphone and screen are apart.
  expect((await a.evaluate(() => (window as unknown as W).__bench.sending())).length).toBeGreaterThanOrEqual(2);

  // Stop: the camera stays.
  await a.getByRole("button", { name: "Stop sharing" }).first().click();
  await expect(share).toHaveCount(0);
  await expect(a.getByRole("button", { name: "Share screen", exact: true })).toBeVisible();
  expect(await a.evaluate(() => (window as unknown as W).__bench.videoEffects.rawCamera()?.readyState)).toBe("live");
});

test("a protected background: no picture B ever receives has A's room in it", async () => {
  const room = newRoom();
  const b = await join(room, "user_b", "Ben Lee");
  const a = await join(room, "user_a", "Ann Lee", { camera: true, background: TEAL });
  await expect.poll(async () => Object.values(await received(b))[0]?.n ?? 0, { timeout: 20_000 }).toBeGreaterThan(20);

  // Off and on; then a lost connection; then the effects changed while it is on.
  const camera = a.getByRole("button", { name: /^Camera/ }).first();
  await camera.click();
  await a.waitForTimeout(600);
  await camera.click();
  const total = async () => Object.values(await received(b)).reduce((t, v) => t + v.n, 0);
  let before = await total();
  await expect.poll(total, { timeout: 20_000 }).toBeGreaterThan(before + 15);
  await a.context().setOffline(true);
  await a.waitForTimeout(1500);
  await a.context().setOffline(false);
  before = await total();
  await expect.poll(total, { timeout: 20_000 }).toBeGreaterThan(before + 15);
  await a.evaluate(async () => {
    const f = (window as unknown as W).__bench.videoEffects;
    await f.apply({ ...f.getState().applied, background: { type: "blur", amount: 90 }, look: { id: "warm", amount: 60 } });
  });
  before = await total();
  await expect.poll(total, { timeout: 20_000 }).toBeGreaterThan(before + 15);
  for (const [k, v] of Object.entries(await received(b))) expect(v.wall, k).toBeLessThan(0.06);
});

test("effects on, changed and off again: the same camera, without joining again", async () => {
  const room = newRoom();
  const b = await join(room, "user_b", "Ben Lee");
  const a = await join(room, "user_a", "Ann Lee", { camera: true });
  await expect.poll(async () => Object.values(await received(b))[0]?.wall ?? 0, { timeout: 20_000 }).toBeGreaterThan(0.3);
  const opened = await a.evaluate(() => (window as unknown as W).__bench.fake.gum);
  await a.getByRole("button", { name: "Video effects", exact: true }).first().click();
  const panel = a.getByRole("dialog", { name: "Video effects" });
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Teal" }).click();
  // Chosen, not applied: B still sees the room.
  await a.waitForTimeout(700);
  const lastWall = () => b.evaluate(() => Object.values((window as unknown as W).__bench.seen).filter((v) => v.length).at(-1)!.slice(-5).map((x) => x.wall));
  expect(Math.min(...(await lastWall()))).toBeGreaterThan(0.3);
  await panel.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect.poll(async () => Math.max(...(await lastWall())), { timeout: 20_000 }).toBeLessThan(0.06);

  // Cancel forgets a draft.
  await a.getByRole("button", { name: "Video effects (on)" }).click();
  await panel.getByRole("button", { name: "None", exact: true }).click();
  await panel.getByRole("button", { name: "Cancel" }).click();
  await a.waitForTimeout(600);
  expect(Math.max(...(await lastWall()))).toBeLessThan(0.06);

  await a.getByRole("button", { name: "Video effects (on)" }).click();
  await panel.getByRole("button", { name: "Reset all" }).click();
  await panel.getByRole("button", { name: "Apply", exact: true }).click();
  await expect.poll(async () => Math.min(...(await lastWall())), { timeout: 20_000 }).toBeGreaterThan(0.3);
  expect(await a.evaluate(() => (window as unknown as W).__bench.fake.gum)).toBe(opened);
});

test("camera off: opening and applying effects does not turn it on; turned on, it has them from the first picture", async () => {
  const room = newRoom();
  const b = await join(room, "user_b", "Ben Lee");
  const a = await join(room, "user_a", "Ann Lee");
  await a.getByRole("button", { name: "Video effects", exact: true }).first().click();
  const panel = a.getByRole("dialog", { name: "Video effects" });
  await expect(panel.getByText("Your camera is off")).toBeVisible();
  await panel.getByRole("button", { name: "Teal" }).click();
  await panel.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(panel).toHaveCount(0);
  await a.waitForTimeout(500);
  expect(await a.evaluate(() => (window as unknown as W).__bench.fake.gum)).toBe(0);
  expect(Object.keys(await received(b))).toHaveLength(0);
  await a.getByRole("button", { name: /^Camera/ }).first().click();
  await expect.poll(async () => Object.values(await received(b))[0]?.n ?? 0, { timeout: 20_000 }).toBeGreaterThan(20);
  const got = Object.values(await received(b))[0];
  expect(got.wall).toBeLessThan(0.06);
  expect(got.last[2]).toBeGreaterThan(110);
});

test("the person cannot be found: B sees only the background, A is told, and can choose", async () => {
  // Its own files, so no other test's are broken.
  const mine = await startRoomBench();
  mine.broken.push("selfie_segmenter");
  const room = newRoom();
  const b = await join(room, "user_b", "Ben Lee");
  const was = bench;
  try {
    bench = mine;
    const a = await join(room, "user_a", "Ann Lee", { camera: true, background: TEAL });
    const guard = a.locator("[data-neo-effects-guard]");
    await expect(guard).toBeVisible({ timeout: 20_000 });
    const got = Object.values(await received(b))[0];
    expect(got?.wall ?? 0).toBe(0);
    mine.broken.length = 0;
    await guard.getByRole("button", { name: "Try again" }).click();
    await expect(guard).toHaveCount(0, { timeout: 20_000 });
    expect(Object.values(await received(b))[0].wall).toBeLessThan(0.06);
  } finally {
    bench = was;
    await mine.close();
  }
});

/** The colour in the top left of what a video on the page shows. */
const cornerOf = (page: Page, sel: string) =>
  page
    .locator(sel)
    .first()
    .evaluate((v: HTMLVideoElement) => {
      const c = document.createElement("canvas");
      c.width = 64;
      c.height = 36;
      const x = c.getContext("2d")!;
      x.drawImage(v, 0, 0, 64, 36);
      return Array.from(x.getImageData(2, 2, 1, 1).data).slice(0, 3);
    })
    .catch(() => [-1, -1, -1]);
const isColour = (page: Page, sel: string, want: number[]) =>
  expect.poll(async () => Math.max(...(await cornerOf(page, sel)).map((v, i) => Math.abs(v - want[i]))), { timeout: 20_000 }).toBeLessThan(45);
const CAMERA = ".neo-stage-camera video";
const SHARE = ".neo-stage-share video";
const VIOLET = { type: "colour", colour: "#6d28d9" };

test("joining late, the camera off and on, the computer's own Stop, and a presenter who vanishes", async () => {
  const room = newRoom();
  const a = await join(room, "user_a", "Ann Lee", { camera: true, background: TEAL });
  await a.getByRole("button", { name: "Share screen", exact: true }).click();
  await expect(a.getByText("You are sharing a window")).toBeVisible();
  const b = await join(room, "user_b", "Ben Lee");
  await isColour(b, SHARE, [255, 0, 0]);
  await isColour(b, CAMERA, [14, 116, 144]);

  // Camera off: the share takes the room, and nobody stands in for A. Then it comes back.
  const camera = a.getByRole("button", { name: /^Camera/ }).first();
  const wide = () => b.locator(SHARE).evaluate((v) => v.getBoundingClientRect().width);
  const beside = await wide();
  await camera.click();
  await expect(b.locator(CAMERA)).toHaveCount(0);
  await expect(b.locator(SHARE)).toBeVisible();
  await camera.click();
  await isColour(b, CAMERA, [14, 116, 144]);
  expect(Math.abs((await wide()) - beside)).toBeLessThan(8);

  // Stopped from the computer's own bar: the camera goes on.
  await a.evaluate(() => {
    (window as unknown as W).__bench.endShare();
  });
  await expect(b.locator(SHARE)).toHaveCount(0);
  await expect(a.getByText("You are sharing a window")).toHaveCount(0);
  const shown = async () => Object.values(await received(b)).reduce((t, v) => t + v.n, 0);
  const before = await shown();
  await expect.poll(shown).toBeGreaterThan(before + 10);

  // Shares again, and vanishes without a goodbye.
  await a.getByRole("button", { name: "Share screen", exact: true }).click();
  await isColour(b, SHARE, [255, 0, 0]);
  await a.context().close();
  await expect(b.locator(SHARE)).toHaveCount(0, { timeout: 30_000 });
  await expect(b.locator(".room-shell")).toBeVisible();
  for (const [k, v] of Object.entries(await received(b))) expect(v.wall, k).toBeLessThan(0.06);
});

test("two people share: each screen has its own presenter's camera, and the other takes over when one stops", async () => {
  const room = newRoom();
  const [a, c, b] = await Promise.all([
    join(room, "user_a", "Ann Lee", { camera: true, background: TEAL }),
    join(room, "user_c", "Ann Lee", { camera: true, background: VIOLET }),
    join(room, "user_b", "Ben Lee"),
  ]);
  await a.getByRole("button", { name: "Share screen", exact: true }).click();
  await isColour(b, CAMERA, [14, 116, 144]);
  await c.getByRole("button", { name: "Share screen", exact: true }).click();
  await expect(c.getByText("You are sharing a window")).toBeVisible();
  // Whoever is shown, the camera beside the screen is one of the two presenters', and only one.
  await expect(b.locator(SHARE).first()).toBeVisible();
  await a.getByRole("button", { name: "Stop sharing" }).first().click();
  await isColour(b, CAMERA, [109, 40, 217]);
  await isColour(b, SHARE, [255, 0, 0]);
  await expect(b.locator(CAMERA)).toHaveCount(1);
  await c.getByRole("button", { name: "Stop sharing" }).first().click();
  await expect(b.locator(SHARE)).toHaveCount(0);
});

test("on a phone: a protected background, and the share with the presenter under it", async () => {
  const room = newRoom();
  const m = await join(room, "user_m", "Mia Obi", { phone: true, camera: true, background: VIOLET });
  const a = await join(room, "user_a", "Ann Lee", { camera: true, background: TEAL });
  await a.getByRole("button", { name: "Share screen", exact: true }).click();
  await isColour(m, SHARE, [255, 0, 0]);
  await isColour(m, CAMERA, [14, 116, 144]);
  const box = (s: string) => m.locator(s).first().evaluate((e) => e.getBoundingClientRect().toJSON());
  const [s, p] = [await box(SHARE), await box(CAMERA)];
  expect(p.top).toBeGreaterThanOrEqual(s.bottom - 1);
  await m.setViewportSize({ width: 844, height: 390 });
  await expect.poll(async () => (await box(CAMERA)).left >= (await box(SHARE)).right - 1).toBe(true);
  await expect.poll(async () => Object.values(await received(a)).reduce((t, v) => t + v.n, 0), { timeout: 20_000 }).toBeGreaterThan(20);
  for (const [k, v] of Object.entries(await received(a))) expect(v.wall, k).toBeLessThan(0.06);
});

test("sharing the whole screen: the panel warns that its preview can be seen; full screen keeps the panel in view", async () => {
  const room = newRoom();
  const a = await join(room, "user_a", "Ann Lee", { camera: true });
  await a.evaluate(() => void ((window as unknown as { __surface: string }).__surface = "monitor"));
  await a.getByRole("button", { name: "Share screen", exact: true }).click();
  await expect(a.getByText("You are sharing your whole screen")).toBeVisible();
  await a.getByRole("toolbar", { name: "You are presenting" }).getByRole("button", { name: "Video effects" }).click();
  const panel = a.getByRole("dialog", { name: "Video effects" });
  await expect(panel.getByText("so people can see this preview")).toBeVisible();
  await a.evaluate(() => void ((window as unknown as { __surface: string }).__surface = "window"));
  await panel.getByRole("button", { name: "Share a window or tab instead" }).click();
  await expect(panel.getByText("so people can see this preview")).toHaveCount(0);
  await expect(a.getByText("You are sharing a window")).toBeVisible();
  // A draft survives going full screen, where only what is inside the stage shows.
  await panel.getByRole("button", { name: "Teal" }).click();
  // The panel lies over that end of the bar: from the keyboard.
  await a.locator(".neo-stage-toolbar, .neo-focus-bar").getByRole("button", { name: /full ?screen/i }).first().press("Enter");
  await expect.poll(() => a.evaluate(() => !!document.fullscreenElement?.querySelector("[data-neo-effects]"))).toBe(true);
  await expect(panel.getByText("Chosen: Background")).toBeVisible();
});

test("another camera, and a camera locked and allowed again: the background is on every one from its first picture", async () => {
  const room = newRoom();
  const b = await join(room, "user_b", "Ben Lee");
  const a = await join(room, "user_a", "Ann Lee", { camera: true, background: TEAL });
  const total = async () => Object.values(await received(b)).reduce((t, v) => t + v.n, 0);
  await expect.poll(total, { timeout: 20_000 }).toBeGreaterThan(15);
  const opened = () => a.evaluate(() => (window as unknown as W).__bench.fake.gum);
  const first = await opened();
  await a.locator(".lk-button-group", { has: a.getByRole("button", { name: /^Camera/ }) }).locator(".lk-button-menu").click();
  await a.getByRole("button", { name: "Second camera" }).click();
  await expect.poll(opened).toBeGreaterThan(first);
  let before = await total();
  await expect.poll(total, { timeout: 20_000 }).toBeGreaterThan(before + 15);

  await bench.allow(room, "user_a", ["microphone", "screen"]);
  await expect(a.getByRole("button", { name: /^Video effects/ })).toHaveCount(0);
  await expect.poll(() => a.evaluate(() => (window as unknown as W).__bench.sending().length)).toBe(0);
  await bench.allow(room, "user_a", ["camera", "microphone", "screen"]);
  await expect(a.getByRole("button", { name: "Video effects (on)" })).toBeVisible();
  await a.getByRole("button", { name: /^Camera/ }).first().click();
  before = await total();
  await expect.poll(total, { timeout: 20_000 }).toBeGreaterThan(before + 15);
  for (const [k, v] of Object.entries(await received(b))) expect(v.wall, k).toBeLessThan(0.06);
});

test("sharing taken away while the picker is open: nothing is sent and the capture ends; while sharing: it stops, the camera stays", async () => {
  const room = newRoom();
  const b = await join(room, "user_b", "Ben Lee");
  const a = await join(room, "user_a", "Ann Lee", { camera: true, background: TEAL });
  const share = a.getByRole("button", { name: "Share screen", exact: true });
  await a.evaluate(() => (window as unknown as W).__bench.holdPicker());
  await share.click();
  await share.click();
  await expect.poll(() => a.evaluate(() => (window as unknown as W).__bench.fake.share)).toBe(1);
  await bench.allow(room, "user_a", ["camera", "microphone"]);
  await expect(share).toHaveCount(0);
  await a.evaluate(() => (window as unknown as W).__bench.releasePicker());
  await expect.poll(() => a.evaluate(() => (window as unknown as W).__bench.sharedEnded())).toBe(true);
  await expect(b.locator(SHARE)).toHaveCount(0);

  await bench.allow(room, "user_a", ["camera", "microphone", "screen"]);
  await share.click();
  await isColour(b, SHARE, [255, 0, 0]);
  await isColour(b, CAMERA, [14, 116, 144]);
  await bench.allow(room, "user_a", ["camera", "microphone"]);
  await expect(b.locator(SHARE)).toHaveCount(0);
  await expect.poll(() => a.evaluate(() => (window as unknown as W).__bench.sharedEnded())).toBe(true);
  const total = async () => Object.values(await received(b)).reduce((t, v) => t + v.n, 0);
  const before = await total();
  await expect.poll(total).toBeGreaterThan(before + 10);
});

test("started and stopped fast, many times: it ends as last asked, and nothing is left behind", async () => {
  const room = newRoom();
  const b = await join(room, "user_b", "Ben Lee");
  const a = await join(room, "user_a", "Ann Lee", { camera: true, background: TEAL });
  const bar = a.locator('button[data-lk-source="screen_share"]');
  for (let i = 0; i < 6; i++) {
    await bar.click();
    await a.waitForTimeout([0, 40, 150, 400, 20, 250][i]);
  }
  await a.waitForTimeout(1500);
  if ((await bar.getAttribute("aria-pressed")) === "true") await bar.click();
  await expect(bar).toHaveAttribute("aria-pressed", "false");
  await expect(b.locator(SHARE)).toHaveCount(0);
  // The camera (its own capture, and what effects make of it) and nothing else.
  expect(await a.evaluate(() => (window as unknown as W).__bench.open.filter((t) => t.readyState === "live").length)).toBe(1);
  await bar.click();
  await isColour(b, SHARE, [255, 0, 0]);
  await isColour(b, CAMERA, [14, 116, 144]);
});
