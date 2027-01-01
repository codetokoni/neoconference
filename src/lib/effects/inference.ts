// src/lib/effects/inference.ts
//
// Finding the person and the face in a camera picture, on this device only
// (Google's MediaPipe, Apache-2.0; see THIRD_PARTY_EFFECTS.md). The library
// and models are served from our own site and fetched when an effect that
// needs them is first turned on; no picture or landmark leaves the browser.
//
// Runs in a worker (effects.worker.ts), or on the page where a browser
// cannot run it in one. One Finder looks for one thing, so the person and the
// face can be looked for at the same time in two workers.

import { FaceLandmarker, FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision';
import { FOUND_FACES, LANDMARKS, MODELS, WASM_BASE, type Finder, type FinderKind, type PersonResult } from './finder';

/** `origin`: the site's address, as a worker's own address may be a blob. */
export async function loadFinder(kind: FinderKind, origin: string): Promise<Finder> {
  const files = await FilesetResolver.forVisionTasks(origin + WASM_BASE);
  const baseOptions = (model: keyof typeof MODELS) => ({ modelAssetPath: origin + MODELS[model], delegate: 'CPU' as const });
  if (kind === 'person') {
    const open = (model: 'person' | 'personWide') =>
      ImageSegmenter.createFromOptions(files, {
        baseOptions: baseOptions(model),
        runningMode: 'VIDEO',
        outputCategoryMask: false,
        outputConfidenceMasks: true,
      });
    // Both at once: a phone that is turned changes from one to the other.
    const [wide, square] = await Promise.all([open('personWide'), open('person')]);
    return {
      find(image, at) {
        let out: PersonResult | null = null;
        (image.width > image.height ? wide : square).segmentForVideo(image, at, (r) => {
          const m = r.confidenceMasks?.[0];
          if (!m) return;
          const f = m.getAsFloat32Array();
          const mask = new Uint8Array(f.length);
          for (let i = 0; i < f.length; i++) mask[i] = f[i] * 255;
          out = { kind: 'person', mask, width: m.width, height: m.height };
        });
        if (!out) throw new Error('no mask');
        return out;
      },
      close: () => {
        wide.close();
        square.close();
      },
    };
  }
  const task = await FaceLandmarker.createFromOptions(files, {
    baseOptions: baseOptions('face'),
    runningMode: 'VIDEO',
    numFaces: FOUND_FACES,
    minFaceDetectionConfidence: 0.5,
    minFacePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  return {
    find(image, at) {
      const faces = task.detectForVideo(image, at).faceLandmarks;
      const points = new Float32Array(faces.length * LANDMARKS * 3);
      faces.forEach((face, f) => {
        for (let i = 0; i < LANDMARKS; i++) {
          const o = (f * LANDMARKS + i) * 3;
          points[o] = face[i].x;
          points[o + 1] = face[i].y;
          points[o + 2] = face[i].z;
        }
      });
      return { kind: 'face', points, faces: faces.length };
    },
    close: () => task.close(),
  };
}
