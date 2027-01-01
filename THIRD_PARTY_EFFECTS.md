# What Video Effects uses that others made

Everything here runs on the person's own device. No picture, outline or face
point is sent anywhere, and nothing here needs an account, a key or a payment.

| What | Version | Licence | Where |
| --- | --- | --- | --- |
| MediaPipe Tasks Vision (Google) | 0.10.14 | Apache-2.0 | npm `@mediapipe/tasks-vision`; its browser files are copied to `public/mediapipe/0.10.14/` by `scripts/effects-assets.mjs` |
| Selfie Segmenter model (Google) | `float16/1`, SHA-256 `191ac952…6658b` | Apache-2.0 | `public/effects/models/v1/selfie_segmenter.tflite` |
| Selfie Segmenter model, landscape (Google) | `float16/1`, SHA-256 `490e9ea7…96b8e` | Apache-2.0 | `public/effects/models/v1/selfie_segmenter_landscape.tflite` |
| Face Landmarker model bundle (Google) | `float16/1`, SHA-256 `64184e22…bc9ff` | Apache-2.0 | `public/effects/models/v1/face_landmarker.task` |
| Photo "office" by Nastuh Abootalebi | | Unsplash License | `public/backgrounds/office.jpg` |
| Photo "library" by Robert, Visual Diary | | Unsplash License | `public/backgrounds/library.jpg` |
| Photo "gradient" by Luke Chesser | | Unsplash License | `public/backgrounds/gradient.jpg` |

The full text of Apache-2.0 is at <https://www.apache.org/licenses/LICENSE-2.0>.
The model cards are linked from
<https://ai.google.dev/edge/mediapipe/solutions/vision/image_segmenter> and
<https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker>.

## Made for this app

The other backgrounds, and every lens (glasses, hats, crowns, masks, balloons,
hearts, sparkles, confetti and the rest), are drawn by our own code in
`src/lib/effects/backgroundArt.ts`, `lensArt.ts` and `sceneArt.ts`. The touch
up, makeup and colour looks are our own shader code in
`src/lib/effects/shaders.ts`. None of it copies another product's artwork.

## Changing a model

1. Put the new file in a new folder (`public/effects/models/v2/`): browsers
   keep the old one for a year.
2. Change `MODELS` in `src/lib/effects/finder.ts` and the SHA-256 in
   `scripts/effects-assets.mjs`.
3. Run `npx playwright test tests/unit/effects-engine.spec.ts` and look at
   `npx tsx tests/unit/effects-look.manual.ts <folder>`.
