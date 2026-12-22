# Why this copy exists

This is flutter_webrtc 1.6.2+hotfix.3 from pub.dev (without `example/`), with
one fix added: https://github.com/flutter-webrtc/flutter-webrtc/pull/2310,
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

Delete this folder, and the `dependency_overrides` entry in
`mobile/pubspec.yaml`, once livekit_client depends on flutter_webrtc 1.8.0 or
later, which has the fix.
