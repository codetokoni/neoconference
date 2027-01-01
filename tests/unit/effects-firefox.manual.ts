import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { startBench } from "./effectsHarness";
import type { Fx } from "./effectsPage";

/**
 * Not part of the suite: Video Effects in the Firefox installed on this
 * computer. The page checks itself and says what it found, so nothing has to
 * drive the browser. Firefox has none of Chrome's track processors: this is
 * the way pictures go in it (and in Safari).
 *   npx tsx tests/unit/effects-firefox.manual.ts [path to firefox]
 */
const firefox = process.argv[2] ?? "C:/Program Files/Mozilla Firefox/firefox.exe";

/** Runs in Firefox. */
async function check() {
  const f = (window as unknown as { __fx: Fx }).__fx;
  const show = async (track: MediaStreamTrack) => {
    const v = document.createElement("video");
    v.muted = true;
    v.srcObject = new MediaStream([track]);
    document.body.append(v);
    await v.play();
    const c = document.createElement("canvas");
    const seen: number[] = [];
    const id = setInterval(() => {
      if (!v.videoWidth) return;
      if (c.width !== v.videoWidth) Object.assign(c, { width: v.videoWidth, height: v.videoHeight });
      const x = c.getContext("2d", { willReadFrequently: true })!;
      x.drawImage(v, 0, 0);
      const d = x.getImageData(0, 0, c.width, c.height).data;
      let wall = 0, n = 0;
      for (let i = 0; i < d.length; i += 4 * 37, n++) {
        const [r, g, b] = [d[i], d[i + 1], d[i + 2]];
        if ((r > 200 && b > 200 && g < 70) || (g > 200 && r < 70 && b < 70)) wall++;
      }
      seen.push(wall / n);
    }, 60);
    let shown = 0;
    const count = () => (shown++, v.requestVideoFrameCallback(count));
    v.requestVideoFrameCallback(count);
    return { c, seen, frames: () => shown, stop: () => clearInterval(id) };
  };
  const cam = f.camera();
  const e = new f.EffectsEngine(f.pictures as never);
  const teal = { type: "colour", colour: "#0e7490" } as never;
  e.setSettings(f.merge({ background: teal }));
  e.start(cam.track, { output: true });
  const from = performance.now();
  const w = await show(e.output!);
  await f.until(() => e.status.person === "ready", 40_000).catch((err) => {
    const g = document.createElement("canvas").getContext("webgl2");
    throw new Error(`${err}; status ${JSON.stringify(e.status)}; webgl2 ${!!g}; pictures ${w.frames()}, seen ${w.seen.length}; errors ${JSON.stringify((window as unknown as { __said: string[] }).__said)}`);
  });
  const readyMs = Math.round(performance.now() - from);
  const before = w.seen.length;
  await f.wait(2500);
  const first = Math.max(0, ...w.seen.slice(0, before)), after = Math.max(...w.seen.slice(before));
  const corner = f.average(w.c, 0.05, 0.1), face = f.average(w.c, 0.5, 0.42);
  const [n, t] = [w.frames(), performance.now()];
  await f.wait(3000);
  const fps = ((w.frames() - n) * 1000) / (performance.now() - t);
  const bare = f.average(w.c, 0.5, 0.45 + 0.23 * 0.5, 0.004);
  e.setSettings(f.merge({ background: teal, makeup: { lipstick: { shade: "red", amount: 100 } } as never, lenses: { eyes: "aviator", head: null, face: null, scene: null } as never }));
  await f.until(() => e.status.face === "ready", 40_000);
  await f.wait(1500);
  const made = f.average(w.c, 0.5, 0.45 + 0.23 * 0.5, 0.004);
  const all = { person: e.status.person, face: e.status.face, supported: e.status.supported, level: e.status.level, ms: +e.ms.toFixed(1) };
  w.stop();
  e.stop();
  // Automatic quality: a finder needing 45 ms, with a slow camera and then a quick one.
  const automatic: string[] = [];
  for (const every of [150, 33]) {
    const slow = f.camera({}, 320, 180, every);
    const a = new f.EffectsEngine(f.pictures as never);
    Object.assign(a, { warm: () => {}, finders: { person: { state: "ready", close: () => {} } }, findPerson: () => f.wait(45) });
    a.setSettings(f.merge({ background: teal }));
    a.start(slow.track, { output: true });
    await f.until(() => a.drawn > 45 || a.status.level === "saver");
    automatic.push(`a picture every ${every} ms: ${a.status.level}, ${Math.round(a.ms)} ms each, ${Math.round(a.missed * 100)}% missed`);
    a.stop();
    slow.stop();
  }
  return { automatic, agent: navigator.userAgent.split(" ").pop(), chromePath: "MediaStreamTrackProcessor" in window, readyMs, picturesASecond: +fps.toFixed(1), roomWhileLoading: +first.toFixed(4), roomAfter: +after.toFixed(4), corner: corner.map(Math.round), faceColour: face.map(Math.round), lips: { bare: bare.map(Math.round), made: made.map(Math.round) }, ...all };
}

(async () => {
  const bench = await startBench();
  const profile = mkdtempSync(path.join(tmpdir(), "neo-fx-"));
  // A real, small window: without one Firefox has no WebGL at all.
  const prefs = { "media.autoplay.default": 0, "browser.shell.checkDefaultBrowser": false, "datareporting.policy.dataSubmissionEnabled": false, "toolkit.telemetry.enabled": false, "app.update.enabled": false };
  writeFileSync(path.join(profile, "user.js"), Object.entries(prefs).map(([k, v]) => `user_pref("${k}", ${JSON.stringify(v)});`).join("\n"));
  let done: (v: string) => void;
  const answer = new Promise<string>((r) => (done = r));
  const server = createServer((req, res) => {
    if (req.url === "/ff")
      return void res
        .writeHead(200, { "content-type": "text/html" })
        // esbuild (tsx) names functions with a helper the page does not have.
        .end(`<!doctype html><meta charset="utf8"><body><script>var __name=(f)=>f,__said=[];for(const k of["error","warn"]){const o=console[k];console[k]=(...a)=>{__said.push(a.map(String).join(" ").slice(0,300));o(...a)}}addEventListener("error",(e)=>__said.push("page: "+e.message));const W0=Worker;window.Worker=class extends W0{constructor(...a){super(...a);this.addEventListener("error",(e)=>__said.push("worker: "+e.message+" "+e.filename+":"+e.lineno));this.addEventListener("message",(e)=>{const d=JSON.stringify(e.data,(k,v)=>ArrayBuffer.isView(v)?"["+v.length+"]":v);if(__said.length<12)__said.push("from worker: "+String(d).slice(0,200))})}}</script><script type="module">import "/page.js";const say=(v)=>fetch("/said",{method:"POST",body:JSON.stringify(v,null,1)});(${check})().then(say,(e)=>say({error:String(e),stack:e.stack}))</script>`);
    if (req.url === "/said") {
      let b = "";
      return void req.on("data", (d) => (b += d)).on("end", () => (res.end(), done(b)));
    }
    req.pipe(request(bench.url.replace(/\/$/, "") + req.url, { method: req.method }, (r) => (res.writeHead(r.statusCode!, r.headers), r.pipe(res))));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const browser = spawn(firefox, ["--no-remote", "--width", "480", "--height", "360", "--profile", profile, `http://127.0.0.1:${(server.address() as AddressInfo).port}/ff`], { stdio: "ignore" });
  const late = setTimeout(() => done('{"error":"no answer in 90 s"}'), 90_000);
  console.log(await answer);
  clearTimeout(late);
  browser.kill();
  // Firefox hands over to a process of its own: close the ones of this profile, and no other.
  if (process.platform === "win32")
    execFileSync("powershell", ["-NoProfile", "-Command", `Get-CimInstance Win32_Process -Filter "Name='firefox.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(profile)}*' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`], { stdio: "ignore" });
  await bench.close();
  server.closeAllConnections();
  server.close();
  setTimeout(() => {
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      /* Firefox still has it open; it is in the temporary folder */
    }
    process.exit(0);
  }, 1500);
})();
