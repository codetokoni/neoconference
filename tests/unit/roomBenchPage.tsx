/** The room page in the browser, for roomBench.ts: a drawn camera and a drawn screen, and what this person receives. */
import { createRoot } from "react-dom/client";
import { DRAWN, drawPerson, type Drawn } from "./drawnPerson";
import RoomPage from "../../src/app/room/[name]/page";
import { videoEffects } from "../../src/lib/effects/controller";

const q = new URLSearchParams(location.search);
/** With this person's own camera and screen (room-try.manual.ts). */
const real = q.has("real");
document.cookie = `who=${q.get("who")}; path=/`;

/* ---- devices ---- */
const person: Drawn = { ...DRAWN, skin: q.get("skin") ?? DRAWN.skin };
const open: MediaStreamTrack[] = [];
function drawing(w: number, h: number, draw: (c: CanvasRenderingContext2D, n: number) => void): MediaStreamTrack {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const c = canvas.getContext("2d")!;
  let n = 0;
  draw(c, n);
  const t = canvas.captureStream(30).getVideoTracks()[0];
  const timer = setInterval(() => (t.readyState === "ended" ? clearInterval(timer) : draw(c, ++n)), 33);
  open.push(t);
  return t;
}
export const CORNERS = ["#ff0000", "#0000ff", "#ffff00", "#ff8800"];
const screen = () =>
  drawing(1280, 720, (c, n) => {
    c.fillStyle = "#ffffff";
    c.fillRect(0, 0, 1280, 720);
    CORNERS.forEach((k, i) => {
      c.fillStyle = k;
      c.fillRect(i % 2 ? 1200 : 0, i > 1 ? 640 : 0, 80, 80);
    });
    c.fillStyle = "#111827";
    c.font = "48px sans-serif";
    c.fillText(`Quarterly plan ${n % 10}`, 440, 370);
  });
// Given the drawn devices, unless the real ones were asked for.
const md = (real ? {} : navigator.mediaDevices) as MediaDevices;
const fake = { gum: 0, share: 0 };
md.getUserMedia = async (o) => {
  fake.gum++;
  const s = new MediaStream();
  if (o?.video) s.addTrack(drawing(960, 540, (c, n) => drawPerson(c, { ...person, x: person.x + (n % 2) * 0.0004 })));
  if (o?.audio) {
    const a = new AudioContext();
    const osc = a.createOscillator();
    const to = a.createMediaStreamDestination();
    const g = a.createGain();
    g.gain.value = 0.05;
    osc.connect(g).connect(to);
    osc.start();
    s.addTrack(to.stream.getAudioTracks()[0]);
  }
  return s;
};
let shared: MediaStreamTrack | null = null;
/** The browser's picker, open until let go. */
const picker: { hold?: Promise<void>; release?: () => void } = {};
md.getDisplayMedia = async () => {
  fake.share++;
  await picker.hold;
  const t = (shared = screen());
  const settings = t.getSettings.bind(t);
  t.getSettings = () => ({ ...settings(), displaySurface: (window as unknown as { __surface?: string }).__surface ?? "window" }) as MediaTrackSettings;
  return new MediaStream([t]);
};
md.enumerateDevices = async () => [{ kind: "videoinput", deviceId: "cam", label: "Drawn camera", groupId: "1" }, { kind: "videoinput", deviceId: "cam2", label: "Second camera", groupId: "2" }, { kind: "audioinput", deviceId: "mic", label: "Tone", groupId: "1" }].map((d) => ({ ...d, toJSON: () => d })) as MediaDeviceInfo[];

/* ---- what arrives ---- */
interface Seen {
  wall: number;
  corner: number[];
}
const watched = new WeakSet<MediaStreamTrack>();
const seen: Record<string, Seen[]> = {};
const names: Record<string, MediaStreamTrack> = {};
const small = document.createElement("canvas");
small.width = 64;
small.height = 36;
const sc = small.getContext("2d", { willReadFrequently: true })!;
function watch(label: string, t: MediaStreamTrack) {
  if (watched.has(t)) return;
  watched.add(t);
  names[label] = t;
  const list = (seen[label] ??= []);
  const P = (window as unknown as { MediaStreamTrackProcessor: new (o: { track: MediaStreamTrack }) => { readable: ReadableStream<VideoFrame> } }).MediaStreamTrackProcessor;
  const r = new P({ track: t.clone() as MediaStreamTrack }).readable.getReader();
  void (async () => {
    for (;;) {
      const { value: f, done } = await r.read();
      if (done || !f) return;
      sc.drawImage(f, 0, 0, 64, 36);
      f.close();
      const d = sc.getImageData(0, 0, 64, 36).data;
      let wall = 0;
      for (let i = 0; i < d.length; i += 4) {
        const [a, b, c] = [d[i], d[i + 1], d[i + 2]];
        // Looser than in effectsPage.ts: the picture has been through a codec.
        if ((a > 170 && c > 170 && b < 100) || (b > 170 && a < 100 && c < 100)) wall++;
      }
      const at = (3 * 64 + 4) * 4;
      list.push({ wall: wall / (64 * 36), corner: [d[at], d[at + 1], d[at + 2]] });
    }
  })();
}
/** Every camera or screen coming in, from its first picture. */
const PC = window.RTCPeerConnection;
const pcs: RTCPeerConnection[] = [];
window.RTCPeerConnection = class extends PC {
  constructor(c?: RTCConfiguration) {
    super(c);
    pcs.push(this);
    this.addEventListener("track", (e) => !real && e.track.kind === "video" && watch(`${e.streams[0]?.id.split("|")[0]}:${e.track.id}`, e.track));
  }
};

const bench = {
  seen,
  names,
  person,
  open,
  fake,
  videoEffects,
  holdPicker: () => void (picker.hold = new Promise((r) => (picker.release = r))),
  releasePicker: () => picker.release?.(),
  sharedEnded: () => shared?.readyState === "ended",
  /** The computer's own Stop: the track ends and says so. */
  endShare: () => {
    shared?.stop();
    shared?.dispatchEvent(new Event("ended"));
  },
  /** Sent video tracks: their ids and whether this page's effects made them. */
  sending: () => pcs.flatMap((p) => p.getSenders()).filter((s) => s.track?.kind === "video" && s.track.readyState === "live").map((s) => s.track!.id),
};
(window as unknown as { __bench: typeof bench }).__bench = bench;
export type Bench = typeof bench;

createRoot(document.getElementById("app")!).render(<RoomPage params={{ name: location.pathname.split("/").pop()! }} />);
