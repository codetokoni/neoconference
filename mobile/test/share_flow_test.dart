import 'dart:async';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:neoconference/src/room/share_flow.dart';

/// Starting and stopping a shared screen: the order, and that a start which
/// comes to nothing puts back what it changed and nothing else.
void main() {
  late List<String> did;
  late bool camera, sharing, locked, here, stoppedByPhone;
  late int choices;
  late Future<bool> Function() consent, prepare;
  late Future<void> Function() startCamera, startShare;

  setUp(() {
    did = [];
    camera = sharing = locked = stoppedByPhone = false;
    here = true;
    choices = 0;
    consent = () async => true;
    prepare = () async => true;
    startCamera = () async {};
    startShare = () async {};
  });

  ShareFlow flow() => ShareFlow(
        sharing: () => sharing,
        cameraOn: () => camera,
        locked: () => locked,
        here: () => here,
        cameraChoices: () => choices,
        setCamera: (on) async {
          did.add('camera ${on ? 'on' : 'off'}');
          if (on) await startCamera();
          camera = on;
        },
        askConsent: () {
          did.add('consent');
          return consent();
        },
        prepare: () {
          did.add('prepare');
          return prepare();
        },
        release: () async => did.add('release'),
        setShare: (on) async {
          did.add('share ${on ? 'on' : 'off'}');
          if (on) await startShare();
          sharing = on;
        },
        stoppedByPhone: () => stoppedByPhone,
        onLocked: () => did.add('locked'),
        say: (m) => did.add('say: $m'),
      );

  test("screen only: consent, then the service, then the capture; the camera isn't touched", () async {
    await flow().toggle();
    expect(did, ['consent', 'prepare', 'share on']);
    expect((sharing, camera), (true, false));
  });

  test('with the camera: it comes first', () async {
    await flow().toggle(withCamera: true);
    expect(did, ['camera on', 'consent', 'prepare', 'share on']);
  });

  test('a camera that is already on is left alone, also when the share is declined', () async {
    camera = true;
    consent = () async => false;
    await flow().toggle(withCamera: true);
    expect(did, ['consent']);
    expect(camera, isTrue);
  });

  test('declined: the camera this start turned on goes off again; the service was not asked', () async {
    consent = () async => false;
    await flow().toggle(withCamera: true);
    expect(did, ['camera on', 'consent', 'camera off']);
  });

  test('but not when the person pressed the camera button meanwhile', () async {
    consent = () async {
      choices++;
      return false;
    };
    await flow().toggle(withCamera: true);
    expect(camera, isTrue);
  });

  test('the service refuses, or the capture fails: said, and the service type given back', () async {
    prepare = () async => false;
    await flow().toggle();
    expect(did, ['consent', 'prepare', 'release', "say: Screen sharing couldn't start on this phone."]);

    did.clear();
    prepare = () async => true;
    startShare = () async => throw StateError('no capture');
    await flow().toggle(withCamera: true);
    expect(did, [
      'camera on', 'consent', 'prepare', 'share on', 'release', 'camera off',
      "say: Screen sharing couldn't start.",
    ]);
  });

  test("a camera that doesn't start does not stop the share, and is said", () async {
    startCamera = () async => throw StateError('in use');
    await flow().toggle(withCamera: true);
    expect(sharing, isTrue);
    expect(did.last, 'say: $shareCameraFailedMessage');
  });

  test('a second tap while the first is asking does nothing', () async {
    final answer = Completer<bool>();
    consent = () => answer.future;
    final f = flow();
    final first = f.toggle();
    await f.toggle();
    await f.toggle(withCamera: true);
    answer.complete(true);
    await first;
    expect(did, ['consent', 'prepare', 'share on']);
    expect(f.busy, isFalse);
  });

  test('locked before: nothing starts', () async {
    locked = true;
    await flow().toggle(withCamera: true);
    expect(did, ['locked']);
  });

  test('a lock that arrives at any point of the start: no screen, no camera of ours', () async {
    for (final at in ['camera', 'consent', 'prepare', 'share']) {
      did = [];
      camera = sharing = locked = false;
      Future<void> lockIf(String step) async => locked = locked || step == at;
      startCamera = () => lockIf('camera');
      consent = () async {
        await lockIf('consent');
        return true;
      };
      prepare = () async {
        await lockIf('prepare');
        return true;
      };
      startShare = () => lockIf('share');
      await flow().toggle(withCamera: true);
      expect((sharing, camera), (false, false), reason: at);
      expect(did.last, 'locked', reason: at);
      if (did.contains('prepare')) expect(did, contains('release'), reason: at);
    }
  });

  test('the meeting is left while Android asks: nothing is shared', () async {
    consent = () async {
      here = false;
      return true;
    };
    await flow().toggle();
    expect(did, ['consent']);
  });

  test('stopping leaves the camera on, also under a lock', () async {
    camera = sharing = locked = true;
    await flow().toggle();
    expect(did, ['share off', 'release']);
    expect(camera, isTrue);
  });

  group('Android ends the share', () {
    test('the rest goes as from the button, once, and the camera stays on', () async {
      camera = sharing = true;
      final f = flow();
      sharing = false; // LiveKit has taken the picture down
      await f.ended();
      expect(did, ['share off', 'release']);
      expect(camera, isTrue);
      expect(f.busy, isFalse);
    });

    test('our own stop, which also ends in this event, is not done twice', () async {
      sharing = true;
      late ShareFlow f;
      f = ShareFlow(
        sharing: () => sharing,
        cameraOn: () => camera,
        locked: () => locked,
        here: () => here,
        cameraChoices: () => choices,
        setCamera: (_) async => did.add('camera'),
        askConsent: () async => true,
        prepare: () async => true,
        release: () async => did.add('release'),
        setShare: (on) async {
          did.add('share ${on ? 'on' : 'off'}');
          sharing = on;
          await f.ended();
        },
        stoppedByPhone: () => stoppedByPhone,
        onLocked: () {},
        say: did.add,
      );
      await f.toggle();
      expect(did, ['share off', 'release']);
    });

    test('during a reconnect: the frozen one is taken down after it, a running one is not', () async {
      sharing = true;
      await flow().reconnected();
      expect(did, isEmpty);
      stoppedByPhone = true;
      await flow().reconnected();
      expect(did, ['share off', 'release']);
      await flow().reconnected();
      expect(did, hasLength(2));
    });

    test('while it is still being published: taken down, and the camera it asked for stays', () async {
      startShare = () async => stoppedByPhone = true;
      await flow().toggle(withCamera: true);
      expect(did, ['camera on', 'consent', 'prepare', 'share on', 'share off', 'release']);
      expect((sharing, camera), (false, true));
    });
  });

  test("the meeting is wired to it, in Android's order, and hears a share that ended by itself", () {
    final src = File('lib/src/room/room_controller.dart').readAsStringSync();
    expect(src, contains('prepare: MeetingPresence.instance.beginScreenShare,'));
    expect(src, contains('release: MeetingPresence.instance.endScreenShare,'));
    expect(src, contains('await Helper.requestCapturePermission(fullScreenOnly: true)'));
    // A screen on which nothing moves: StillScreenTest shows what it does.
    expect(
      File(
        'third_party/flutter_webrtc/android/src/main/java/com/cloudwebrtc/webrtc/OrientationAwareScreenCapturer.java',
      ).readAsStringSync(),
      allOf(contains('startListening(stillScreen);'), contains('stillScreen.start();'), contains('stillScreen.stop();')),
    );
    // The camera of a covered presenter: tool/share_camera_check.sh shows it.
    expect(
      File('android/app/src/main/AndroidManifest.xml').readAsStringSync(),
      contains('foregroundServiceType="mediaPlayback|microphone|camera|mediaProjection"'),
    );
    expect(src, contains('..on<LocalTrackUnpublishedEvent>('));
    expect(src, contains('unawaited(_shareFlow.ended());'));
    expect(src, contains('_shareFlow.reconnected()'));
    expect(src, contains('stoppedByPhone: () => Helper.screenCaptureStopped,'));
    expect(src, contains('presenters: ShownTiles.instance.presenters,'));
    expect(src, contains("payload['type'] == 'hidden-videos'"));
  });
}
