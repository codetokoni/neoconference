import { chromium } from "@playwright/test";
import { openBench, startBench } from "./effectsHarness";
import type { Fx } from "./effectsPage";
import { writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Not a check: draws each kind of effect on the drawn person and saves the
 * pictures to look at. npx tsx tests/unit/effects-look.manual.ts <folder>
 */
const out = process.argv[2] ?? ".";
const T = (o: object) => ({ touchUp: o });
const CASES: [string, object, object?][] = [
  ["off", {}],
  ["touchup", T({ smooth: 80, blemish: 80, light: 60, underEye: 80 })],
  ["glam", { makeup: { lipstick: { shade: "red", amount: 90 }, blush: { shade: "berry", amount: 80 }, eyeshadow: { shade: "emerald", amount: 90 }, eyeliner: { shade: "black", amount: 100 }, gloss: 60, brows: 60, foundation: 50, highlighter: 60 } }],
  ["mouth", { makeup: { lipstick: { shade: "red", amount: 100 } } }, { mouthOpen: 1 }],
  ["dark-glam", { makeup: { lipstick: { shade: "berry", amount: 80 }, blush: { shade: "terracotta", amount: 70 }, eyeshadow: { shade: "gold", amount: 80 }, highlighter: 60 }, touchUp: { light: 60, smooth: 60 } }, { skin: "#5a3826" }],
  ["crown", { lenses: { head: "crown", eyes: "glasses-round" } }],
  ["fedora", { lenses: { head: "fedora", eyes: "aviators" } }, { turn: 0.25 }],
  ["party", { lenses: { head: "party-hat", eyes: "glasses-heart", scene: "confetti" } }],
  ["cat", { lenses: { head: "cat-ears", face: "cat-face", scene: "hearts" } }],
  ["mask", { lenses: { face: "masquerade", scene: "sparkles" } }],
  ["phones", { lenses: { head: "headphones", eyes: "glasses-square", scene: "balloons" } }],
  ["beanie", { lenses: { head: "beanie", eyes: "glasses-half" } }],
  ["sun", { lenses: { eyes: "sunglasses" } }],
  ["blur", { background: { type: "blur", amount: 55 } }],
  ["office", { background: { type: "preset", key: "office" } }],
  ...["modern-office", "boardroom", "studio", "lounge", "conference", "hills", "seaside"].map((key) => [key, { background: { type: "preset", key } }] as [string, object]),
  ...["natural", "studio", "warm", "cool", "cinematic", "portrait", "mono", "vintage", "golden", "contrast", "soft"].map((id) => [`look-${id}`, { look: { id, amount: 100 } }] as [string, object]),
];

(async () => {
  const bench = await startBench();
  const browser = await chromium.launch({ args: ["--use-angle=d3d11", "--enable-gpu"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on("console", (m) => console.log("  page:", m.text().slice(0, 300)));
  const errors = await openBench(page, bench);
  const r = await page.evaluate(async (cases) => {
    const { __fx: f } = window as unknown as { __fx: Fx };
    const room = await f.presetPicture("lounge");
    const cam = f.camera({ room }, 960, 540);
    const engine = new f.EffectsEngine(f.pictures as never);
    const pics: Record<string, string> = {};
    const all = document.createElement("canvas");
    const cols = 5;
    all.width = cols * 480;
    all.height = Math.ceil(cases.length / cols) * 270;
    const a = all.getContext("2d")!;
    a.font = "20px sans-serif";
    engine.setSettings(f.merge({ look: { id: "warm", amount: 1 }, lenses: { eyes: "sunglasses" } as never, background: { type: "blur", amount: 5 } }));
    engine.start(cam.track, { output: true });
    const w = f.watch(engine.output!);
    const t0 = performance.now();
    await f.until(() => engine.status.person === "ready" && engine.status.face === "ready");
    const loaded = performance.now() - t0;
    const times: string[] = [];
    for (let i = 0; i < cases.length; i++) {
      const [name, s, d] = cases[i];
      cam.set({ skin: "#c98f6b", turn: 0, mouthOpen: 0, room: name === 'blur' || name === 'office' ? undefined : room, ...(d ?? {}) });
      engine.setSettings(f.merge(s as never));
      await f.until(() => engine.status.picture !== "loading");
      const n = engine.drawn;
      await f.wait(700);
      a.drawImage(w.last, (i % cols) * 480, Math.floor(i / cols) * 270, 480, 270);
      a.fillStyle = "#fff";
      a.fillText(name, (i % cols) * 480 + 8, Math.floor(i / cols) * 270 + 262);
      times.push(`${name}: ${engine.drawn - n} in 0.7 s, ${engine.ms.toFixed(1)} ms`);
    }
    pics.all = all.toDataURL("image/png");
    return { pics, times, loaded, status: engine.status };
  }, CASES);
  for (const [k, v] of Object.entries(r.pics)) writeFileSync(path.join(out, `${k}.png`), Buffer.from(v.split(",")[1], "base64"));
  console.log(r.times.join("\n"), `\nmodels ready in ${Math.round(r.loaded)} ms`, r.status, errors);
  await browser.close();
  await bench.close();
})();
