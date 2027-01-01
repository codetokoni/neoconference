// A share stopped from Android's own "Stop" (or by the phone locking) used to
// stay up, frozen: flutter_webrtc's Java heard of it and told nobody. See
// third_party/flutter_webrtc/LOCAL_CHANGES.md, fix 2.
//
// Here the message the Java now sends goes through the real plugin's Dart and
// LiveKit's own track. What Android itself does only a phone can show.
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart' show Helper;
import 'package:livekit_client/livekit_client.dart';
// The event LiveKit itself unpublishes a track on; there is no public one.
// ignore_for_file: invalid_use_of_internal_member
// ignore: implementation_imports
import 'package:livekit_client/src/internal/events.dart' show TrackEndedEvent;

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  late List<String> calls;
  var next = 0;

  Map<String, Object?> track(String id) =>
      {'id': id, 'label': 'video', 'kind': 'video', 'enabled': true, 'settings': <String, Object?>{}};

  setUp(() {
    calls = [];
    messenger.setMockMethodCallHandler(const MethodChannel('FlutterWebRTC.Method'), (call) async {
      calls.add(call.method);
      return switch (call.method) {
        'getDisplayMedia' || 'getUserMedia' => {
            'streamId': 'stream$next',
            'audioTracks': <Object>[],
            'videoTracks': [track('${call.method == 'getUserMedia' ? 'camera' : 'screen'}${next++}')],
          },
        _ => null,
      };
    });
  });

  Future<void> androidStopped(String trackId) async {
    await messenger.handlePlatformMessage(
      'FlutterWebRTC.Event',
      const StandardMethodCodec()
          .encodeSuccessEnvelope({'event': 'onScreenCaptureStopped', 'trackId': trackId}),
      (_) {},
    );
    await pumpEventQueue();
  }

  Future<(LocalVideoTrack, List<Object>)> listened(LocalVideoTrack t) async {
    final ended = <Object>[];
    t.createListener().on<TrackEndedEvent>(ended.add);
    return (t, ended);
  }

  test('the shared screen ends, once; the camera does not', () async {
    final (camera, cameraEnded) = await listened(await LocalVideoTrack.createCameraTrack());
    final (screen, screenEnded) = await listened(await LocalVideoTrack.createScreenShareTrack());
    expect(Helper.screenCaptureStopped, isFalse);

    await androidStopped(screen.mediaStreamTrack.id!);
    expect(screenEnded, hasLength(1));
    expect(Helper.screenCaptureStopped, isTrue, reason: 'for a share still being published');
    await androidStopped(screen.mediaStreamTrack.id!);
    expect(screenEnded, hasLength(1));
    expect(cameraEnded, isEmpty);
    expect(calls, isNot(contains('trackDispose')), reason: 'nothing touched the camera');
    expect(camera.mediaStreamTrack.enabled, isTrue);
  });

  test('a late word about the capture before this one does not end this one', () async {
    final (old, _) = await listened(await LocalVideoTrack.createScreenShareTrack());
    final (_, ended) = await listened(await LocalVideoTrack.createScreenShareTrack());
    expect(Helper.screenCaptureStopped, isFalse, reason: 'a new capture starts clean');
    await androidStopped(old.mediaStreamTrack.id!);
    expect(ended, isEmpty);
    expect(Helper.screenCaptureStopped, isFalse);
  });

  test('the Java sends it, on the main thread, and not for a capture the app stopped', () {
    final source = File(
      'third_party/flutter_webrtc/android/src/main/java/com/cloudwebrtc/webrtc/GetUserMediaImpl.java',
    ).readAsStringSync();
    expect(source, contains('new Handler(Looper.getMainLooper()).post(() -> onScreenCaptureStopped(trackId));'));
    final body = source.substring(source.indexOf('private void onScreenCaptureStopped('));
    final forgotten = body.indexOf('if (info == null) return;');
    final sent = body.indexOf('sendEvent(');
    expect(forgotten, greaterThan(0));
    expect(sent, greaterThan(forgotten));
    expect(body, contains('params.putString("event", "onScreenCaptureStopped");'));
  });
}
