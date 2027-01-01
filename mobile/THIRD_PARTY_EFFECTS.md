# Video Effects: what it uses from others

Everything here runs on the phone. No account, key or payment is needed, no
picture leaves the phone for it, and nothing about a face is stored.

## Library

| What | Version | Licence | From |
| --- | --- | --- | --- |
| MediaPipe Tasks Vision (`com.google.mediapipe:tasks-vision`, with `tasks-core`) | 0.10.29 | Apache License 2.0 | Google's Maven repository. Source: https://github.com/google-ai-edge/mediapipe |

MediaPipe is Copyright The MediaPipe Authors. The licence's full text:
https://www.apache.org/licenses/LICENSE-2.0

**Changed by our build:** as published, the library reports to Google how
often each model runs, with the app's name and version. `NoMediaPipeReports`
in `android/app/build.gradle.kts` points it at the library's own do-nothing
logger instead. `EffectsPrivacyTest` checks that in the built app. Check it
again when the version changes.

## Models

Bundled in `android/app/src/main/assets/effects/`, unchanged. The model cards,
published by Google, state Apache License 2.0 for each.

| File | Version | Bytes | SHA-256 |
| --- | --- | --- | --- |
| `selfie_segmenter.tflite` | float16/1 | 249,537 | `191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b` |
| `selfie_segmenter_landscape.tflite` | float16/1 | 250,177 | `490e9ea734313e0de10fa0cd9e3c6133e36ea4db2b7a49bde9ef019f72796b8e` |
| `face_landmarker.task` | float16/1 | 3,758,596 | `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff` |

- Selfie segmenter:
  https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite
  Card: https://huggingface.co/litert-community/MediaPipe-ImageSegmenter-Selfie-Square
- Selfie segmenter, landscape:
  https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter_landscape/float16/1/selfie_segmenter_landscape.tflite
- Face landmarker (BlazeFace short range, Face Mesh V2, Blendshape V2):
  https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task
  Cards: https://huggingface.co/litert-community/MediaPipe-FaceLandmarker

The cards rule out surveillance, recognising who somebody is, and decisions
people's lives depend on. None of those is done here: the outline and the
points of the face are used for the picture being drawn and then dropped.

## Pictures

The three background photos are the ones the website uses
(`public/backgrounds`), under the Unsplash licence
(https://unsplash.com/license), which allows free commercial use.

| File | By | From |
| --- | --- | --- |
| `office.jpg` | Nastuh Abootalebi | https://unsplash.com/photos/rSpMla5RItA |
| `library.jpg` | Robert \| Visual Diary | https://unsplash.com/photos/grand-library-interior-with-tall-bookshelves-and-arched-windows-I9lIqAQGnu0 |
| `gradient.jpg` | Luke Chesser | https://unsplash.com/photos/blue-to-purple-gradient-eICUFSeirc0 |

The other backgrounds (`BackgroundArt.kt`) and every lens (`LensArt.kt`) are
drawn by our own code. They copy nobody's artwork.

## Test pictures

`tool/effects_device_test.sh` fetches two of MediaPipe's own published test
pictures (`portrait.jpg`, `business-person.png`) to a build folder. They are
not in this repository or in the app.
