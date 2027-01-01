// Puts MediaPipe's browser files where Video Effects asks for them
// (src/lib/effects/finder.ts): public/mediapipe/<version>/. They come with
// the @mediapipe/tasks-vision package, so they are copied before dev and build
// rather than kept in git (19 MB). The models are in git, in
// public/effects/models/, and are checked here: a changed model would be a
// different one from the one that was tested and licensed.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const finder = readFileSync(join(root, "src/lib/effects/finder.ts"), "utf8");
const wanted = finder.match(/MEDIAPIPE_VERSION = '([^']+)'/)[1];

const pkg = dirname(createRequire(import.meta.url).resolve("@mediapipe/tasks-vision"));
const { version } = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
if (version !== wanted) {
  console.error(`[effects-assets] @mediapipe/tasks-vision is ${version} but finder.ts asks for ${wanted}. Change both together.`);
  process.exit(1);
}

const MODELS = {
  "public/effects/models/v1/selfie_segmenter.tflite": "191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b",
  "public/effects/models/v1/selfie_segmenter_landscape.tflite": "490e9ea734313e0de10fa0cd9e3c6133e36ea4db2b7a49bde9ef019f72796b8e",
  "public/effects/models/v1/face_landmarker.task": "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff",
};
for (const [file, sha] of Object.entries(MODELS)) {
  const is = createHash("sha256").update(readFileSync(join(root, file))).digest("hex");
  if (is !== sha) {
    console.error(`[effects-assets] ${file} is not the model that was tested (${is}).`);
    process.exit(1);
  }
}

const to = join(root, "public/mediapipe", wanted);
mkdirSync(to, { recursive: true });
let copied = 0;
for (const f of ["vision_wasm_internal.js", "vision_wasm_internal.wasm", "vision_wasm_nosimd_internal.js", "vision_wasm_nosimd_internal.wasm"]) {
  const from = join(pkg, "wasm", f);
  const dest = join(to, f);
  if (existsSync(dest) && statSync(dest).size === statSync(from).size) continue;
  copyFileSync(from, dest);
  copied++;
}
console.log(`[effects-assets] MediaPipe ${wanted} ready${copied ? ` (${copied} files copied)` : ""}`);
