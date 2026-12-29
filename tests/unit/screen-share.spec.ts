import { test, expect } from "@playwright/test";
import type { LocalParticipant } from "livekit-client";
import { changeSource, SOURCE_CHANGED_EVENT, screenPermitted, SHARE_BLOCKED_MESSAGE, SHARE_LOCKED_MESSAGE, startShare, stopShare } from "../../src/components/conference/screenShare";

/**
 * Starting, changing and stopping a shared screen (components/conference/
 * screenShare.ts) with a stand-in for LiveKit's participant: what is
 * published, and that a cancelled, failed, refused or called-off start leaves
 * the camera and microphone alone and no capture running.
 */

// Where a changed source is announced (what is shared decides what we warn about).
const page = new EventTarget();
(globalThis as unknown as { window: EventTarget }).window = page;

class Media extends EventTarget {
  readyState: "live" | "ended" = "live";
  stops = 0;
  constructor(readonly surface = "window") {
    super();
  }
  stop() {
    this.stops++;
    this.readyState = "ended";
  }
  /** As the browser's own "Stop sharing" does. */
  endByBrowser() {
    this.readyState = "ended";
    this.dispatchEvent(new Event("ended"));
  }
  getSettings() {
    return { displaySurface: this.surface };
  }
}

type Fake = ReturnType<typeof person>;

function person(o: { audio?: boolean; camera?: boolean; permissions?: { canPublish: boolean; canPublishSources: number[] } } = {}) {
  const track = (source: string, kind: "audio" | "video") => {
    const t = {
      source,
      kind,
      mediaStreamTrack: new Media(),
      stop() {
        t.mediaStreamTrack.stop();
      },
      async replaceTrack(m: Media) {
        t.mediaStreamTrack = m;
      },
    };
    return t;
  };
  type T = ReturnType<typeof track>;
  const pubs = new Map<string, T>();
  const lp = {
    log: [] as string[],
    captures: [] as Media[],
    permissions: o.permissions ?? { canPublish: true, canPublishSources: [] as number[] },
    isCameraEnabled: o.camera ?? false,
    isMicrophoneEnabled: true,
    /** Runs while the picker is open. */
    picker: (async () => {}) as () => Promise<void>,
    publishing: (async () => {}) as (t: T) => Promise<void>,
    cameraWorks: true,
    getTrackPublication: (source: string) => (pubs.has(source) ? { track: pubs.get(source) } : undefined),
    async createScreenTracks() {
      lp.log.push("picker");
      await lp.picker();
      const out = [track("screen_share", "video")];
      if (o.audio !== false) out.push(track("screen_share_audio", "audio"));
      out.forEach((t) => lp.captures.push(t.mediaStreamTrack));
      return out;
    },
    async publishTrack(t: T) {
      await lp.publishing(t);
      pubs.set(t.source, t);
      lp.log.push("+" + t.source);
    },
    async unpublishTrack(t: T) {
      if (pubs.get(t.source) !== t) return;
      pubs.delete(t.source);
      t.stop();
      lp.log.push("-" + t.source);
    },
    async setCameraEnabled(on: boolean) {
      lp.log.push("camera " + on);
      if (!lp.cameraWorks) throw new Error("in use");
      lp.isCameraEnabled = on;
    },
    async setMicrophoneEnabled(on: boolean) {
      lp.log.push("mic " + on);
    },
    live: () => lp.captures.filter((m) => m.readyState === "live").length,
    pubs,
  };
  return lp;
}
const as = (p: Fake) => p as unknown as LocalParticipant;
const denied = (message: string) => Object.assign(new Error(message), { name: "NotAllowedError" });

test.beforeAll(() => {
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { mediaDevices: { getDisplayMedia: () => {} } } });
});

test("a share is two more publications; the camera and microphone are not touched", async () => {
  const p = person({ camera: true });
  expect(await startShare(as(p), { withCamera: true })).toEqual({ ok: true, camera: "untouched" });
  expect(p.log).toEqual(["picker", "+screen_share", "+screen_share_audio"]);
  await stopShare(as(p));
  expect(p.log.slice(3).sort()).toEqual(["-screen_share", "-screen_share_audio"]);
  expect([p.live(), p.isCameraEnabled]).toEqual([0, true]);
});

test("the camera comes on only when asked for, after the share; its failure does not end the share", async () => {
  const only = person();
  await startShare(as(only));
  expect([only.isCameraEnabled, only.log.join()]).toEqual([false, "picker,+screen_share,+screen_share_audio"]);

  const both = person();
  expect(await startShare(as(both), { withCamera: true })).toEqual({ ok: true, camera: "on" });
  expect(both.log.at(-1)).toBe("camera true");

  const broken = person();
  broken.cameraWorks = false;
  expect(await startShare(as(broken), { withCamera: true })).toEqual({ ok: true, camera: "failed" });
  expect(broken.pubs.has("screen_share")).toBe(true);
});

test("a cancelled picker changes nothing, and says nothing; blocked by the computer says how", async () => {
  const p = person();
  p.picker = async () => {
    throw denied("Permission denied");
  };
  expect(await startShare(as(p), { withCamera: true })).toEqual({ ok: false, reason: "cancelled" });
  expect(p.log).toEqual(["picker"]);
  p.picker = async () => {
    throw denied("Permission denied by system");
  };
  expect(await startShare(as(p))).toMatchObject({ reason: "blocked", message: SHARE_BLOCKED_MESSAGE });
  // And the next try works.
  p.picker = async () => {};
  expect(await startShare(as(p))).toMatchObject({ ok: true });
});

test("a second click while the picker is open does nothing", async () => {
  const p = person();
  const [a, b] = await Promise.all([startShare(as(p)), startShare(as(p))]);
  expect([a.ok, b]).toEqual([true, { ok: false, reason: "busy" }]);
  expect(p.captures.length).toBe(2);
  expect(await startShare(as(p))).toEqual({ ok: false, reason: "busy" });
});

test("locked while the picker was open: nothing is sent, the capture ends, and it says why", async () => {
  const p = person();
  p.picker = async () => {
    p.permissions = { canPublish: false, canPublishSources: [] };
  };
  expect(await startShare(as(p), { withCamera: true })).toEqual({ ok: false, reason: "locked", message: SHARE_LOCKED_MESSAGE });
  expect([p.log.join(), p.live()]).toEqual(["picker", 0]);
});

test("refused half way (the sound): the picture is taken back too", async () => {
  const p = person();
  p.publishing = async (t) => {
    if (t.source === "screen_share_audio") throw new Error("no");
  };
  expect(await startShare(as(p), { withCamera: true })).toMatchObject({ ok: false, reason: "failed" });
  expect([p.pubs.size, p.live(), p.isCameraEnabled]).toEqual([0, 0, false]);
});

test("called off while it starts, by our button or the browser's bar: nothing stays on", async () => {
  const ours = person();
  ours.publishing = async (t) => {
    if (t.source === "screen_share_audio") void stopShare(as(ours));
  };
  expect(await startShare(as(ours), { withCamera: true })).toEqual({ ok: false, reason: "cancelled" });
  expect([ours.pubs.size, ours.live(), ours.isCameraEnabled]).toEqual([0, 0, false]);

  const browsers = person();
  browsers.publishing = async (t) => {
    if (t.source === "screen_share") t.mediaStreamTrack.endByBrowser();
  };
  expect(await startShare(as(browsers), { withCamera: true })).toEqual({ ok: false, reason: "cancelled" });
  expect([browsers.pubs.size, browsers.live(), browsers.isCameraEnabled]).toEqual([0, 0, false]);
});

test("stopped from the browser's bar: picture and sound end, each once; the camera stays", async () => {
  const p = person({ camera: true });
  await startShare(as(p));
  p.pubs.get("screen_share")!.mediaStreamTrack.endByBrowser();
  await expect.poll(() => p.pubs.size).toBe(0);
  expect(p.log.filter((l) => l === "-screen_share_audio")).toHaveLength(1);
  expect([p.live(), p.isCameraEnabled]).toEqual([0, true]);
});

test("changing what is shared keeps the one publication; cancelling keeps what was shared", async () => {
  const p = person();
  let told = 0;
  page.addEventListener(SOURCE_CHANGED_EVENT, () => told++);
  await startShare(as(p));
  const pub = p.pubs.get("screen_share");
  const first = pub!.mediaStreamTrack;
  p.picker = async () => {
    throw denied("Permission denied");
  };
  expect(await changeSource(as(p))).toEqual({ ok: false, reason: "cancelled" });
  expect([first.readyState, p.live(), told]).toEqual(["live", 2, 0]);
  p.picker = async () => {};
  expect(await changeSource(as(p))).toMatchObject({ ok: true });
  expect(told).toBe(1);
  expect(p.pubs.get("screen_share")).toBe(pub);
  expect(p.log).not.toContain("-screen_share");
  expect([first.readyState, p.live()]).toEqual(["ended", 2]);
  // The old window closing says nothing about the new share; the new one's end does.
  first.endByBrowser();
  await new Promise((r) => setTimeout(r, 20));
  expect(p.pubs.size).toBe(2);
  pub!.mediaStreamTrack.endByBrowser();
  await expect.poll(() => p.pubs.size).toBe(0);
});

test("who may share: the server's permission, both kinds of lock included", () => {
  expect(screenPermitted(undefined)).toBe(false);
  expect(screenPermitted({ canPublish: true, canPublishSources: [] })).toBe(true);
  expect(screenPermitted({ canPublish: false, canPublishSources: [] })).toBe(false);
  // Allowed to talk while locked: the microphone only.
  expect(screenPermitted({ canPublish: true, canPublishSources: [2] })).toBe(false);
  expect(screenPermitted({ canPublish: true, canPublishSources: [2, 3] })).toBe(true);
});
