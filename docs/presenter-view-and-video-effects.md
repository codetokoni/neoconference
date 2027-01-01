# Presenter View and Video Effects

Built 29 December 2026 on the branch `feat/presenter-view-video-effects`.
Not deployed.

## What it does

**Presenter View.** Share screen keeps a camera that is on. With the camera
off it asks: *Share screen only*, or *Turn on camera and share*. Screen,
screen sound, camera and microphone are sent apart, by the same person.
Everyone else sees the screen with that person's own camera beside it, and
picks a layout for their own screen only: side by side, floating camera,
content only, presenter focus, full screen, or back to the gallery.

**Video Effects.** One panel on the join screen and in the meeting:
backgrounds, touch up, makeup, lenses, colour looks, one-click looks, and
saved looks of your own. Everything runs on the person's device. Nothing is
sent to others until Apply.

## How it is put together

| Part | Web | Android app |
| --- | --- | --- |
| Which share, whose face, layouts | `src/components/conference/presenterView.ts`, `PresenterStage.tsx` | `lib/src/meetings/presenter_view.dart`, `lib/src/screens/presenter_stage.dart` |
| Starting and stopping a share | `src/components/conference/screenShare.ts`, `ShareScreen.tsx` | `lib/src/room/share_flow.dart` |
| Receiving in big meetings | `src/lib/bigMeeting.ts` | `lib/src/room/big_meeting.dart` |
| The one owner of camera effects | `src/lib/effects/controller.ts`, `engine.ts` | `lib/src/effects/video_effects.dart`, `kotlin/.../effects/EffectsEngine.kt` |
| Drawing | `shaders.ts`, `renderer.ts` | `Shaders.kt`, `Painter.kt` |
| Panel | `src/components/effects/` | `lib/src/effects/effects_sheet.dart` |

A protected background is on the camera before the camera is sent. While the
person is not known (loading, lost, failed) only the background goes out,
strongly blurred. If finding the person fails, the presenter is told and can
try again or choose to go on without a background. If finding the face fails,
only makeup and lenses go away.

The finder is as sure of a jacket on a chair as of a person, so what it finds
is sorted once more (`outline.ts`). The biggest shape is the person at the
camera and stays. Anything else stays only once a face has been seen in it,
and for a minute after the last one: somebody beside them does, and things do
not. Somebody well behind them, whose face is too small to be found, is hidden
too. When even the nearest person is that far away (a family across the room),
nothing of any size is hidden, and a thing beside them can show.

## Setting it up

- No new keys, accounts, payments or environment variables.
- `npm install`, then `npm run build` as before. The build first copies
  MediaPipe's browser files to `public/mediapipe/<version>/`
  (`scripts/effects-assets.mjs`); they are not kept in git.
- The middleware lets `.wasm`, `.tflite` and `.task` files through, and
  `next.config.mjs` lets browsers keep them for a year.
- A phone needs a new app version for the Android part.
- Licences: [THIRD_PARTY_EFFECTS.md](../THIRD_PARTY_EFFECTS.md) and
  [mobile/THIRD_PARTY_EFFECTS.md](../mobile/THIRD_PARTY_EFFECTS.md).

## Recording and live streaming

Not changed. Both use LiveKit's own `grid` page, not our screen. While
someone shares, that page switches by itself: the shared screen is large and
cameras are in a strip at the side, whoever speaks first. The presenter's
camera is one of them, but with many cameras on it is not certain to be in
view. Effects are in the recording, because they are part of the camera's
picture. To have Presenter View itself in recordings, LiveKit would need a
recording page of ours: a piece of work of its own.

## Checking it

```
npx tsc --noEmit
npm run test:smoke
npx playwright test tests/unit
```

The room tests need a LiveKit server on this computer
(`tests/unit/roomBench.ts` says how) and `LIVEKIT_BENCH=1`. By hand:

| Command | What it shows |
| --- | --- |
| `npx tsx tests/unit/effects-look.manual.ts <folder>` | a picture of every effect |
| `npx tsx tests/unit/effects-cost.manual.ts 3` | pictures a second and time for each, on this computer |
| `npx tsx tests/unit/room-soak.manual.ts 10` | a ten-minute share in a real room |
| `npx tsx tests/unit/effects-firefox.manual.ts` | the effects in Firefox |
| `mobile/tool/effects_device_test.sh emulator-5554` | the effects on an Android emulator |
| `mobile/tool/share_camera_check.sh emulator-5554` | the camera goes on while another app is shared, and stops with the share |

`npm run test:e2e` goes to the live site unless `PLAYWRIGHT_BASE_URL` is set.
A local site also asks the live media server for its stream list unless
`AMS_REST_BASE` is set.

## Taking it back

Before it is merged: do nothing, or delete the branch. After: revert the
merge commit and deploy; nothing is stored on the server and no data changes.
People's saved looks stay in their own browser, unused. The background chosen
in the old picker is still there, because it was read and not moved.

## A 60-second demonstration

| Time | Do | Say |
| --- | --- | --- |
| 0–10 s | On the join screen open Video effects, choose the partner's picture, press Apply | "Your brand is behind you before anyone sees you." |
| 10–25 s | Join, press Share screen, choose the deck | "My slides are full size, and I am still here beside them." |
| 25–35 s | On the second screen drag the floating camera to a corner | "Every viewer arranges it for themselves." |
| 35–50 s | Open effects, press Professional, then Apply | "I change how I look without leaving or stopping the slides." |
| 50–60 s | Press Stop sharing | "The slides go, I stay, and the meeting carries on." |

Before it: share a window or a tab, not the whole screen, or the effects
preview can be seen by everyone (the panel warns about this).
