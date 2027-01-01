// src/lib/effects/finder.ts
//
// What finding a person or a face takes and gives back. Kept apart from
// inference.ts so the page can talk about it without loading the library.

export type FinderKind = 'person' | 'face';

/** Bump with the library: the folder is cached for ever (next.config.mjs). */
export const MEDIAPIPE_VERSION = '0.10.14';
export const WASM_BASE = `/mediapipe/${MEDIAPIPE_VERSION}`;
export const MODELS: Record<FinderKind | 'personWide', string> = {
  person: '/effects/models/v1/selfie_segmenter.tflite',
  /** The same for a picture wider than it is high: surer of what is a person, and quicker. */
  personWide: '/effects/models/v1/selfie_segmenter_landscape.tflite',
  face: '/effects/models/v1/face_landmarker.task',
};

/** Faces drawn on at once. */
export const MAX_FACES = 2;
/** Faces looked for: each one tells a person from a thing in the background. */
export const FOUND_FACES = 4;
/** What the person is looked for in, by the shape of the camera's picture. */
export const personSize = (width: number, height: number) => (width > height ? { width: 256, height: 144 } : { width: 256, height: 256 });
export const LANDMARKS = 478;

export interface PersonResult {
  kind: 'person';
  /** How sure each point is the person, 0–255, row by row. */
  mask: Uint8Array;
  width: number;
  height: number;
}
export interface FaceResult {
  kind: 'face';
  /** x, y, z of every landmark, 0–1 of the picture, one face after another. */
  points: Float32Array;
  faces: number;
}
export type FinderResult = PersonResult | FaceResult;

export interface Finder {
  find(image: ImageBitmap, at: number): FinderResult;
  close(): void;
}

/* ---- between the page and the worker ---- */

export type ToWorker = { type: 'load'; kind: FinderKind; origin: string } | { type: 'find'; image: ImageBitmap; at: number } | { type: 'close' };
export type FromWorker = { type: 'ready' } | { type: 'failed'; message: string } | { type: 'found'; result: FinderResult } | { type: 'missed'; message: string };
