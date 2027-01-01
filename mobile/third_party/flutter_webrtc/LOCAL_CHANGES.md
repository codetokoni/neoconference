# Why this copy exists

This is flutter_webrtc 1.6.2+hotfix.3 from pub.dev (without `example/`), with
four changes.

## 1. The app closed while joining

https://github.com/flutter-webrtc/flutter-webrtc/pull/2310,
"stop a peer connection callback from aborting the app".

Without it the Android app closes while joining a meeting. When LiveKit sends
a second batch of streams while the app is still switching on the first,
`onAddTrack` (WebRTC's thread) and `getTransceiversTrack` (the main thread)
both call `peerConnection.getTransceivers()`. Each call disposes what the
previous one returned, so `onAddTrack` throws "RtpReceiver has been disposed",
and WebRTC aborts the whole process. Crashlytics does not see it, because it
is a native abort. LiveKit shows the person silent from that moment and drops
them about 20 seconds later with CONNECTION_TIMEOUT.

Changed files:

- `android/src/main/java/com/cloudwebrtc/webrtc/PeerConnectionObserver.java`
- `android/src/main/java/com/cloudwebrtc/webrtc/SafePeerConnectionObserver.java` (new)
- `android/src/main/java/com/cloudwebrtc/webrtc/MethodCallHandlerImpl.java`
- `lib/src/native/rtc_peerconnection_impl.dart`
- `test/unit/rtc_peerconnection_native_error_test.dart` (new)

In flutter_webrtc 1.8.0 and later.

## 2. A screen share stopped by Android stayed up, frozen

Ours; not from upstream. When Android ends a screen capture (its own "Stop",
the system, or the phone locking on Android 15 and later) it calls
`MediaProjection.Callback.onStop()`, which did nothing here, so the app never
knew and everyone kept looking at the last picture.

Now `onStop()` stops that capturer and sends `onScreenCaptureStopped` with the
track's id on `FlutterWebRTC.Event`, once, from the main thread. It is not sent
when the app stopped the capture. The Dart side calls that track's `onEnded`,
which LiveKit answers by unpublishing it, and sets
`Helper.screenCaptureStopped` for a stop that comes while the track is still
being published (LiveKit does not listen yet then).

Changed files:

- `android/src/main/java/com/cloudwebrtc/webrtc/GetUserMediaImpl.java`
- `lib/src/native/mediadevices_impl.dart`
- `lib/src/helper.dart`

The app's side is `mobile/lib/src/room/share_flow.dart`, and
`mobile/test/share_stopped_by_android_test.dart` holds both in place.

## 3. Video Effects get each camera track before anyone else

Ours; not from upstream. `FlutterWebRTCPlugin.cameraTracks`, when set, is told
of each camera track (never a screen capture) while `getUserMedia` is still
making it, so the app's background effects are on the track before Dart, and
so LiveKit, has it.

LiveKit has a hook of its own for this (`TrackProcessor`), and it does not
protect anybody: in livekit_client 2.13.0 `restartTrack` (turning the camera
on again, switching cameras) hands the new track to the sender before the
processor is put on it, and a mute drops the processor altogether. The room
behind the person would be sent.

Changed files:

- `android/src/main/java/com/cloudwebrtc/webrtc/FlutterWebRTCPlugin.java`
- `android/src/main/java/com/cloudwebrtc/webrtc/MethodCallHandlerImpl.java`

The app's side is `EffectsChannel.kt` in
`mobile/android/app/src/main/kotlin/app/neoconference/effects/`.

## 4. Somebody who joined saw black until the shared screen moved

Ours; not from upstream. Android gives a picture of the screen only when
something on it changes, and a newcomer needs one to start from. With a still
screen that took 31 seconds in a test: until the clock changed.

Now the last picture is sent again every second while nothing moves, with the
time it is sent.

Changed files:

- `android/src/main/java/com/cloudwebrtc/webrtc/StillScreen.java` (new)
- `android/src/main/java/com/cloudwebrtc/webrtc/OrientationAwareScreenCapturer.java`

`StillScreenTest` in `mobile/android/app/src/androidTest` shows what it does.

## When to delete this folder

Delete it, and the `dependency_overrides` entry in `mobile/pubspec.yaml`, once
livekit_client depends on flutter_webrtc 1.8.0 or later (fix 1) **and** that
version also reports a capture ended by Android (fix 2). Check the second one:
with only the first, screen shares freeze again. Changes 3 and 4 have no upstream
version: without it Video Effects need another way to reach a camera track
before it is sent.
