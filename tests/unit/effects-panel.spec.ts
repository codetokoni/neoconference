import { expect as playwrightExpect, test, type Page } from "@playwright/test";
import { startRoomBench, type RoomBench } from "./roomBench";
import type { Bench } from "./roomBenchPage";

/**
 * The Video Effects panel on the site's real join screen (the room page, with
 * a drawn camera): what is a draft, what is kept, and that nothing turns a
 * camera on by itself. Needs no meeting server; in a meeting it is checked in
 * room-bench.spec.ts, and the drawing in effects-engine.spec.ts.
 */
test.describe.configure({ mode: "parallel", timeout: 120_000 });
// The whole page and the preview, drawn without a graphics card where there is none (GitHub).
const expect = playwrightExpect.configure({ timeout: 20_000 });
test.use({ video: "off", trace: "off" });
type W = { __bench: Bench };
let bench: RoomBench;
test.beforeAll(async () => {
  bench = await startRoomBench();
  bench.people.set("ann", { name: "Ann Lee" });
});
test.afterAll(() => bench?.close());

const panelOf = (p: Page) => p.getByRole("dialog", { name: "Video effects" });
async function joinScreen(page: Page, o: { camera?: boolean; room?: string } = {}) {
  await page.goto(`${bench.url}/room/${o.room ?? "sunday"}?who=ann&name=Ann%20Lee`);
  if (o.camera ?? true) await page.getByRole("switch", { name: "Turn camera on" }).click();
  return panelOf(page);
}
const openPanel = async (page: Page) => {
  await page.getByRole("button", { name: /^Video effects/ }).click();
  await expect(panelOf(page)).toBeVisible();
};
const kept = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.getItem("nc:effects") ?? "null")?.settings ?? null);
const press = (page: Page, name: string) => panelOf(page).getByRole("button", { name, exact: true }).click();
const png = (page: Page, w: number, h: number) =>
  page.evaluate(
    ([x, y]) => {
      const c = document.createElement("canvas");
      c.width = x;
      c.height = y;
      const d = c.getContext("2d")!;
      d.fillStyle = "#b45309";
      d.fillRect(0, 0, x, y);
      return c.toDataURL("image/png").split(",")[1];
    },
    [w, h],
  );

test("a draft is forgotten by Cancel, Close and Esc; Apply keeps it; Reset all turns everything off", async ({ page }) => {
  const panel = await joinScreen(page);
  for (const leave of [() => press(page, "Cancel"), () => press(page, "Close without applying"), () => page.keyboard.press("Escape")]) {
    await openPanel(page);
    await press(page, "Boardroom");
    await expect(panel.getByText("Chosen: Background")).toBeVisible();
    await leave();
    await expect(panel).toHaveCount(0);
    expect((await kept(page))?.background ?? { type: "none" }).toEqual({ type: "none" });
  }
  await openPanel(page);
  await expect(panel.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
  await press(page, "Boardroom");
  await panel.getByRole("tab", { name: "Makeup" }).click();
  await press(page, "Business Ready");
  await panel.getByRole("tab", { name: "Lenses" }).click();
  await press(page, "Round glasses");
  await panel.getByRole("tab", { name: "Touch up" }).click();
  await panel.getByLabel("Skin smoothing").fill("35");
  await press(page, "Apply");
  await expect(panel).toHaveCount(0);
  const s = await kept(page);
  expect(s.background).toEqual({ type: "preset", key: "boardroom" });
  expect(s.makeup.lipstick.amount).toBeGreaterThan(0);
  expect(s.lenses.eyes).toBeTruthy();
  expect(s.touchUp.smooth).toBe(35);
  await expect(page.getByRole("button", { name: "Video effects on" })).toBeVisible();
  await expect(page.locator("[data-neo-join-preview]")).toBeVisible();

  await openPanel(page);
  await press(page, "Reset all");
  await expect(panel.getByText("Applying shows the room behind you.")).toBeVisible();
  await press(page, "Apply");
  await expect(page.getByRole("button", { name: "Video effects", exact: true })).toBeVisible();
  expect((await kept(page)).background).toEqual({ type: "none" });
});

test("camera off: the panel does not turn it on; a preview is asked for, and ends with the panel", async ({ page }) => {
  const panel = await joinScreen(page, { camera: false });
  const cameras = () => page.evaluate(() => (window as unknown as W).__bench.open.filter((t) => t.readyState === "live").length);
  await openPanel(page);
  await press(page, "Light blur");
  await expect(panel.getByText("Your camera is off")).toBeVisible();
  expect(await cameras()).toBe(0);
  await press(page, "Preview with my camera");
  await expect(panel.getByText("Only you see this")).toBeVisible();
  expect(await cameras()).toBe(1);
  await press(page, "Apply");
  await expect(panel).toHaveCount(0);
  await expect.poll(cameras).toBe(0);
  await expect(page.getByRole("switch", { name: "Turn camera on" })).toBeVisible();
  expect((await kept(page)).background.type).toBe("blur");
});

test("my own pictures: refused in plain words, used, kept for this meeting only, and blurred when deleted", async ({ page }) => {
  const panel = await joinScreen(page);
  await openPanel(page);
  const file = panel.locator("[data-neo-effects-file]");
  await file.setInputFiles({ name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
  await expect(panel.getByText(/JPG, PNG or WebP/)).toBeVisible();
  await file.setInputFiles({ name: "tiny.png", mimeType: "image/png", buffer: Buffer.from(await png(page, 60, 40), "base64") });
  await expect(panel.getByText(/too small/)).toBeVisible();
  await file.setInputFiles({ name: "broken.png", mimeType: "image/png", buffer: Buffer.from("not a picture") });
  await expect(panel.getByText(/could not be opened as a picture/)).toBeVisible();
  await file.setInputFiles({ name: "church hall.png", mimeType: "image/png", buffer: Buffer.from(await png(page, 1280, 720), "base64") });
  const mine = panel.getByRole("button", { name: /^church hall/ });
  await expect(mine).toHaveAttribute("aria-pressed", "true");
  await press(page, "Show all of it");
  await press(page, "Apply");
  await expect(panel).toHaveCount(0);
  expect(await kept(page)).toMatchObject({ background: { type: "custom", fit: "contain" } });

  // There after a reload, and not in another meeting.
  await joinScreen(page);
  await openPanel(page);
  await expect(mine).toHaveAttribute("aria-pressed", "true");
  await panel.getByRole("button", { name: /^Delete church hall/ }).click();
  await expect(panel.getByText("Your background is now blurred.")).toBeVisible();
  await expect(mine).toHaveCount(0);
  expect((await kept(page)).background.type).toBe("blur");
  await file.setInputFiles({ name: "church hall.png", mimeType: "image/png", buffer: Buffer.from(await png(page, 1280, 720), "base64") });
  await expect(mine).toBeVisible();
  await joinScreen(page, { room: "monday" });
  await openPanel(page);
  await expect(panel.getByRole("button", { name: "Add picture" })).toBeVisible();
  await expect(mine).toHaveCount(0);
});

test("a saved look is one click before joining, and gone when deleted", async ({ page }) => {
  const panel = await joinScreen(page);
  await openPanel(page);
  await press(page, "Library");
  await panel.getByRole("tab", { name: "Colour" }).click();
  await press(page, "Warm");
  await panel.getByRole("tab", { name: "My looks" }).click();
  await press(page, "Save");
  await expect(panel.getByText("Give the look a name first.")).toBeVisible();
  await panel.getByLabel("Save these choices as").fill("Sunday Service");
  await press(page, "Save");
  await expect(panel.getByText("Look saved.")).toBeVisible();
  await press(page, "Cancel");
  const chip = page.getByRole("button", { name: "Sunday Service" });
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  expect(await kept(page)).toMatchObject({ background: { type: "preset", key: "library" }, look: { id: "warm" } });
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "false");
  await openPanel(page);
  await panel.getByRole("tab", { name: "My looks" }).click();
  await panel.getByRole("button", { name: "Delete Sunday Service" }).click();
  await press(page, "Cancel");
  await expect(chip).toHaveCount(0);
});

test("a background saved before this panel existed is still on", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("nc:background-mode", JSON.stringify({ type: "preset", key: "office" })));
  const panel = await joinScreen(page);
  await expect(page.getByRole("button", { name: "Video effects on" })).toBeVisible();
  await openPanel(page);
  await expect(panel.getByRole("button", { name: "Office", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("favourites, recently used, before and after, and the keyboard", async ({ page }) => {
  const panel = await joinScreen(page);
  await openPanel(page);
  await panel.getByRole("tab", { name: "Background" }).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(panel.getByRole("tab", { name: "My looks" })).toBeFocused();
  await expect(panel.getByRole("tab", { name: "My looks" })).toHaveAttribute("aria-selected", "true");
  await panel.getByRole("tab", { name: "Lenses" }).click();
  await panel.getByRole("button", { name: "Add Aviators to favourites" }).click();
  await press(page, "Aviators");
  const compare = panel.getByRole("button", { name: "Hold to compare" });
  await compare.focus();
  await page.keyboard.down("Space");
  await expect(panel.getByRole("button", { name: "Before", exact: true })).toBeVisible();
  await page.keyboard.up("Space");
  await expect(compare).toBeVisible();
  await press(page, "Apply");
  await openPanel(page);
  await panel.getByRole("tab", { name: "My looks" }).click();
  await expect(panel.getByRole("heading", { name: "Favourites" })).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Recently used" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Aviators", exact: true })).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Video effects on" })).toBeFocused();
});

for (const [what, width, height] of [["a phone upright", 390, 844], ["a small phone", 320, 568], ["a phone on its side", 844, 390], ["a computer", 1280, 720]] as const)
  test(`on ${what} everything is in reach`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const panel = await joinScreen(page);
    await openPanel(page);
    await page.waitForTimeout(400);
    const inside = async (name: string) => {
      const b = (await panel.getByRole("button", { name, exact: true }).boundingBox())!;
      expect(b.x, name).toBeGreaterThanOrEqual(0);
      expect(b.y, name).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width, name).toBeLessThanOrEqual(width);
      expect(b.y + b.height, name).toBeLessThanOrEqual(height);
      expect(b.height, name).toBeGreaterThanOrEqual(32);
    };
    for (const b of ["Close without applying", "Hold to compare", "Reset all", "Cancel", "Apply"]) await inside(b);
    for (const t of ["Touch up", "Makeup", "Lenses", "Colour", "My looks", "Background"]) {
      await panel.getByRole("tab", { name: t }).click();
      const body = panel.getByRole("tabpanel");
      const [wide, tall] = await body.evaluate((e) => [e.scrollWidth - e.clientWidth, e.clientHeight]);
      expect(wide, t).toBeLessThanOrEqual(1);
      expect(tall, t).toBeGreaterThan(110);
    }
  });
