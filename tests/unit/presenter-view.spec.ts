import { test, expect } from "@playwright/test";
import {
  cleanPrefs,
  CORNERS,
  floatKey,
  floatRect,
  FLOAT_DEFAULT,
  FLOAT_MARGIN,
  CLEARED_BY_TILE_MS,
  LET_GO_MS,
  newStageMemory,
  nextStage,
  orderShares,
  placeAt,
  PREFS_DEFAULT,
  presenterCamera,
  SAME_SHARE_MS,
  snapToCorner,
  SPLIT_MAX,
  type FloatPlace,
  type Pin,
  type ShareInfo,
} from "../../src/components/conference/presenterView";

/**
 * Presenter View's rules (components/conference/presenterView.ts), as they
 * are: which share is watched, whose face goes with it, what comes back when
 * it ends, and a floating camera that never leaves the stage.
 */

const md = (role: string, owner = false) => JSON.stringify({ role, ...(owner ? { owner: true } : {}) });
const share = (identity: string, o: Partial<ShareInfo> = {}): ShareInfo => ({ sid: "scr_" + identity, identity, joinedAt: 100, ...o });
const watching = (s: ShareInfo): Pin => ({ identity: s.identity, source: "screen_share", sid: s.sid });
const anyone = () => true;

test("among several shares every screen picks the same one: staff first, then who came in first", () => {
  const guest = share("guest", { joinedAt: 1 });
  const early = share("early", { joinedAt: 5 });
  const mod = share("mod", { joinedAt: 50, metadata: md("cohost") });
  const host = share("host", { joinedAt: 90, metadata: md("host") });
  const ids = (l: ShareInfo[]) => orderShares(l).map((s) => s.identity);
  expect(ids([early, guest, mod, host])).toEqual(["host", "mod", "guest", "early"]);
  // Whatever order a late joiner's browser hears of them in.
  expect(ids([mod, host, early, guest])).toEqual(["host", "mod", "guest", "early"]);
});

test("a late joiner sees the share already on; the one being watched stays when another starts", () => {
  const m = newStageMemory();
  const a = share("a", { joinedAt: 10 });
  const host = share("h", { joinedAt: 20, metadata: md("host") });
  expect(nextStage(m, { shares: [a], focus: null, canShow: anyone, now: 0 })).toEqual({ to: "share", sid: a.sid });
  // A host starts one too: staff first is for choosing, not for taking over.
  expect(nextStage(m, { shares: [a, host], focus: watching(a), canShow: anyone, now: 1 })).toEqual({ to: "stay" });
  // The first ends: hand over to the one still on.
  expect(nextStage(m, { shares: [host], focus: watching(a), canShow: anyone, now: 2 })).toEqual({ to: "share", sid: host.sid });
});

test("when the last share ends, what was enlarged before comes back, if it can still be shown", () => {
  const a = share("a");
  const ben: Pin = { identity: "ben", source: "camera", sid: "cam_ben" };
  for (const [canShow, want] of [
    [anyone, { to: "pin", pin: ben }],
    [() => false, { to: "gallery" }],
  ] as const) {
    const m = newStageMemory();
    nextStage(m, { shares: [], focus: ben, canShow, now: 0 });
    expect(nextStage(m, { shares: [a], focus: ben, canShow, now: 1 })).toEqual({ to: "share", sid: a.sid });
    expect(nextStage(m, { shares: [], focus: watching(a), canShow, now: 2 })).toEqual(want);
  }
});

test("someone who went back to the gallery stays there: other shares, speakers and a reconnect do not pull them out", () => {
  const m = newStageMemory();
  const a = share("a");
  const b = share("b");
  nextStage(m, { shares: [a], focus: null, canShow: anyone, now: 0 });
  // Back to gallery, then anything at all happens.
  expect(nextStage(m, { shares: [a], focus: null, canShow: anyone, now: 1 })).toEqual({ to: "stay" });
  expect(nextStage(m, { shares: [a, b], focus: null, canShow: anyone, now: 2 })).toEqual({ to: "stay" });
  expect(nextStage(m, { shares: [b], focus: null, canShow: anyone, now: 3 })).toEqual({ to: "stay" });
  // B drops with a reconnect and is published again under a new id.
  expect(nextStage(m, { shares: [], focus: null, canShow: anyone, now: 4 })).toEqual({ to: "stay" });
  const again = share("b", { sid: "scr_b2" });
  expect(nextStage(m, { shares: [again], focus: null, canShow: anyone, now: 5000 })).toEqual({ to: "stay" });
  // Ended for good, and much later a new one: that is news.
  nextStage(m, { shares: [], focus: null, canShow: anyone, now: 6000 });
  const later = share("b", { sid: "scr_b3" });
  expect(nextStage(m, { shares: [later], focus: null, canShow: anyone, now: 6000 + SAME_SHARE_MS + 1 })).toEqual({ to: "share", sid: "scr_b3" });
});

test("a share published again is followed to the same presenter's new one, not to someone else's", () => {
  const m = newStageMemory();
  const a = share("a", { joinedAt: 50 });
  const host = share("h", { joinedAt: 1, metadata: md("host") });
  nextStage(m, { shares: [a], focus: null, canShow: anyone, now: 0 });
  nextStage(m, { shares: [a, host], focus: watching(a), canShow: anyone, now: 1 });
  const again = share("a", { sid: "scr_a2", joinedAt: 50 });
  expect(nextStage(m, { shares: [host, again], focus: watching(a), canShow: anyone, now: 2 })).toEqual({ to: "share", sid: "scr_a2" });
});

test("the face beside a screen is its presenter's own camera, or nobody's", () => {
  const cam = (identity: string, name: string, o: { muted?: boolean; off?: boolean } = {}) => ({
    participant: { identity, name },
    source: "camera",
    ...(o.off ? {} : { publication: { trackSid: "cam_" + identity, isMuted: !!o.muted } }),
  });
  const nobodyHidden = () => false;
  // Two Graces; the other one comes first, as an active speaker does.
  const other = cam("grace#2", "Grace");
  const hers = cam("grace#1", "Grace");
  const screen = { ...cam("grace#1", "Grace"), source: "screen_share" };
  expect(presenterCamera([other, screen, hers], "grace#1", nobodyHidden)).toBe(hers);
  // Off, not sent, hidden or gone: nobody, never the other Grace.
  expect(presenterCamera([other, cam("grace#1", "Grace", { muted: true })], "grace#1", nobodyHidden)).toBeNull();
  expect(presenterCamera([other, cam("grace#1", "Grace", { off: true })], "grace#1", nobodyHidden)).toBeNull();
  expect(presenterCamera([other, hers], "grace#1", (id) => id === "grace#1")).toBeNull();
  expect(presenterCamera([other], "grace#1", nobodyHidden)).toBeNull();
});

test("the floating camera is inside the stage at every size and place", () => {
  const places: FloatPlace[] = [];
  for (const shape of ["rounded", "circle", "rectangle"] as const)
    for (const x of [0, 0.3, 1]) for (const y of [0, 0.7, 1]) for (const w of [0.08, 0.22, 0.6]) places.push({ x, y, w, shape });
  for (const stage of [{ width: 1400, height: 800 }, { width: 800, height: 1400 }, { width: 366, height: 206 }, { width: 200, height: 90 }]) {
    for (const p of places) {
      const r = floatRect(p, stage);
      expect(r.left).toBeGreaterThanOrEqual(FLOAT_MARGIN - 0.01);
      expect(r.top).toBeGreaterThanOrEqual(FLOAT_MARGIN - 0.01);
      expect(r.left + r.width).toBeLessThanOrEqual(stage.width - FLOAT_MARGIN + 0.01);
      expect(r.top + r.height).toBeLessThanOrEqual(stage.height - FLOAT_MARGIN + 0.01);
      if (p.shape === "circle") expect(r.width).toBeCloseTo(r.height, 5);
      else expect(r.width / r.height).toBeCloseTo(16 / 9, 5);
    }
  }
});

test("let go near a corner it goes into it, elsewhere it stays; the keyboard moves and resizes it", () => {
  const stage = { width: 1200, height: 700 };
  const corner = floatRect({ ...FLOAT_DEFAULT, x: CORNERS["top-left"].x, y: CORNERS["top-left"].y }, stage);
  const near = placeAt(FLOAT_DEFAULT, stage, corner.left + 30, corner.top + 30);
  expect(snapToCorner(near, stage)).toMatchObject({ x: 0, y: 0 });
  const middle = placeAt(FLOAT_DEFAULT, stage, 400, 250);
  expect(snapToCorner(middle, stage)).toEqual(middle);
  expect(floatRect(floatKey(middle, stage, "ArrowRight")!, stage).left).toBeCloseTo(424, 3);
  expect(floatRect(floatKey(middle, stage, "+")!, stage).width).toBeGreaterThan(floatRect(middle, stage).width);
  expect(floatKey(middle, stage, "Tab")).toBeNull();
  // Put at an edge, one press back always moves it: the place does not run on outside.
  let p: FloatPlace = middle;
  for (let i = 0; i < 80; i++) p = floatKey(p, stage, "ArrowRight")!;
  const atEdge = floatRect(p, stage).left;
  expect(floatRect(floatKey(p, stage, "ArrowLeft")!, stage).left).toBeCloseTo(atEdge - 24, 3);
});

test("a stored layout that makes no sense is the ordinary one", () => {
  expect(cleanPrefs(null)).toEqual(PREFS_DEFAULT);
  expect(cleanPrefs({ layout: "sideways", split: 9, float: { x: "a", w: -1, shape: "star" } })).toEqual({
    layout: "side",
    split: SPLIT_MAX,
    float: { x: 1, y: 1, w: 0.08, shape: "rounded" },
  });
});

test("LiveKit letting go of a share that ended is not this viewer going back to the gallery", () => {
  // The enlarged tile is cleared as the share goes: `focus` is null before or together with it.
  const [a, b] = [share("a"), share("b")];
  const ben = { identity: "ben", source: "camera" as const };
  const m = newStageMemory();
  nextStage(m, { shares: [a], focus: ben, canShow: anyone, now: 0 });
  nextStage(m, { shares: [a, b], focus: watching(a), canShow: anyone, now: 1 });
  expect(nextStage(m, { shares: [b], focus: null, canShow: anyone, now: 2 })).toEqual({ to: "share", sid: b.sid });
  nextStage(m, { shares: [b], focus: watching(b), canShow: anyone, now: 3 });
  expect(nextStage(m, { shares: [b], focus: null, canShow: anyone, now: 1000 })).toEqual({ to: "stay" });
  expect(nextStage(m, { shares: [], focus: null, canShow: anyone, now: 1040 })).toEqual({ to: "pin", pin: ben });
  // Dropped and back with a reconnect: watched again.
  const n = newStageMemory();
  nextStage(n, { shares: [a], focus: watching(a), canShow: anyone, now: 0 });
  expect(nextStage(n, { shares: [], focus: null, canShow: anyone, now: 1 })).toEqual({ to: "gallery" });
  const again = { ...a, sid: "scr_a2" };
  expect(nextStage(n, { shares: [again], focus: null, canShow: anyone, now: 2000 })).toEqual({ to: "share", sid: "scr_a2" });
  // Gone back to the gallery, and the share ends later: the gallery stays.
  const g = newStageMemory();
  nextStage(g, { shares: [a, b], focus: watching(a), canShow: anyone, now: 0 });
  nextStage(g, { shares: [a, b], focus: null, canShow: anyone, now: 10 });
  expect(nextStage(g, { shares: [b], focus: null, canShow: anyone, now: 10 + LET_GO_MS + 1 })).toEqual({ to: "stay" });
});

test("the ended share's tile clearing the stage does not undo what took over; a person going back to the gallery does", () => {
  const [a, b] = [share("a"), share("b")];
  const m = newStageMemory();
  nextStage(m, { shares: [a, b], focus: watching(a), canShow: anyone, now: 0 });
  expect(nextStage(m, { shares: [b], focus: watching(a), canShow: anyone, now: 100 })).toEqual({ to: "share", sid: b.sid });
  expect(nextStage(m, { shares: [b], focus: watching(b), canShow: anyone, now: 105 })).toEqual({ to: "stay" });
  expect(nextStage(m, { shares: [b], focus: null, canShow: anyone, now: 111 })).toEqual({ to: "share", sid: b.sid });
  nextStage(m, { shares: [b], focus: watching(b), canShow: anyone, now: 115 });
  // Once, and only in that instant.
  expect(nextStage(m, { shares: [b], focus: null, canShow: anyone, now: 130 })).toEqual({ to: "stay" });
  const g = newStageMemory();
  nextStage(g, { shares: [a, b], focus: watching(a), canShow: anyone, now: 0 });
  nextStage(g, { shares: [b], focus: watching(a), canShow: anyone, now: 100 });
  nextStage(g, { shares: [b], focus: watching(b), canShow: anyone, now: 105 });
  expect(nextStage(g, { shares: [b], focus: null, canShow: anyone, now: 100 + CLEARED_BY_TILE_MS + 1 })).toEqual({ to: "stay" });
});
