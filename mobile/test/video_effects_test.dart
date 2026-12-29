import 'dart:async';
import 'dart:convert';

import 'package:fake_async/fake_async.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:neoconference/src/effects/effects_platform.dart';
import 'package:neoconference/src/effects/effects_settings.dart';
import 'package:neoconference/src/effects/effects_store.dart';
import 'package:neoconference/src/effects/video_effects.dart';

import 'effects_fakes.dart';

const _office = EffectsSettings(background: PresetBackground('office'));
const owner = 'the test';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late FakeEffects phone;
  late FakeStore store;
  late int now;

  VideoEffects make({FakeEffects? on, EffectsMemory memory = const EffectsMemory()}) {
    phone = on ?? FakeEffects();
    store = FakeStore(memory);
    now = 0;
    return VideoEffects(platform: phone, store: store, clock: () => now);
  }

  group('before a meeting', () {
    test('the remembered background is in place before a camera may open', () async {
      final fx = make(memory: const EffectsMemory(last: _office));
      await fx.prepareForMeeting();
      expect(phone.applied.single['background'], {'type': 'preset', 'key': 'office'});
      expect(fx.applied, _office);
    });

    test('with nothing remembered the camera is told so, or it would stay covered', () async {
      final fx = make();
      await fx.prepareForMeeting();
      expect(phone.applied.single['background'], {'type': 'none'});
    });

    test('a preview camera is let go of for the meeting', () async {
      final fx = make();
      await fx.openPrivateCamera(owner);
      expect(phone.cameraOpen, isTrue);
      await fx.prepareForMeeting();
      expect(phone.cameraOpen, isFalse);
      expect(fx.camera, PrivateCameraState.off);
    });

    test('joining waits a few seconds at most for storage that never answers', () {
      fakeAsync((async) {
        final fx = make();
        store.silent = true;
        var joined = false;
        fx.prepareForMeeting().then((_) => joined = true);
        async.elapse(const Duration(seconds: 4));
        expect(joined, isTrue);
        // Not told yet, so the camera is covered: there may be a background.
        expect(phone.applied, isEmpty);
        async.elapse(const Duration(seconds: 7));
        expect(phone.applied.single['background'], {'type': 'none'});
      });
    });

    test('when the phone would not take it, it is asked again', () async {
      final fx = make(memory: const EffectsMemory(last: _office));
      phone.applyError = StateError('no');
      await fx.prepareForMeeting();
      expect(fx.supported, isFalse);
      phone.applyError = null;
      await fx.prepareForMeeting();
      expect(phone.applied, hasLength(1));
      expect(fx.applied, _office);
    });

    test('where there is no native half, nothing is asked of it', () async {
      final fx = make(on: FakeEffects(works: false));
      await fx.prepareForMeeting();
      expect(fx.supported, isFalse);
      expect(phone.log, isEmpty);
      await expectLater(fx.apply(_office), throwsStateError);
    });
  });

  group('trying things out', () {
    test('a draft reaches the preview and never the camera, until applied', () async {
      final fx = make();
      await fx.openPreview(owner);
      fx.beginDraft();
      fx.setDraft(_office);
      await pumpEventQueue();
      expect(phone.previews.last.$1['background'], {'type': 'preset', 'key': 'office'});
      expect(phone.applied, hasLength(1), reason: 'only the start, with everything off');
      expect(fx.applied, EffectsSettings.off);

      fx.endDraft();
      expect(fx.draft, EffectsSettings.off, reason: 'dropped');

      fx.setDraft(_office);
      expect(await fx.apply(fx.draft), isTrue);
      expect(phone.applied.last['background'], {'type': 'preset', 'key': 'office'});
    });

    test('a look that could not be used is not shown as used', () async {
      final fx = make();
      await fx.start();
      phone.applyError = StateError('no');
      await expectLater(fx.apply(_office), throwsStateError);
      expect(fx.applied, EffectsSettings.off);
      expect(store.memory.last, EffectsSettings.off);
    });

    test('a slider moving fast is told once more when the phone is ready, with the newest', () async {
      final fx = make();
      await fx.openPreview(owner);
      await pumpEventQueue();
      phone.previews.clear();
      phone.previewGate = Completer();
      for (var i = 1; i <= 50; i++) {
        fx.setDraft(EffectsSettings(touchUp: TouchUp.off.withValue(TouchUpKey.smooth, i)));
      }
      phone.previewGate!.complete();
      await pumpEventQueue();
      expect(phone.previews, hasLength(2));
      expect((phone.previews.last.$1['touchUp']! as Map)['smooth'], 50);
    });

    test('holding to compare shows the camera as it is', () async {
      final fx = make();
      await fx.openPreview(owner);
      fx.comparing = true;
      await pumpEventQueue();
      expect(phone.previews.last.$2, isTrue);
      fx.comparing = false;
      await pumpEventQueue();
      expect(phone.previews.last.$2, isFalse);
    });

    test('the preview closes when the last one looking has gone', () async {
      final fx = make();
      final a = Object(), b = Object();
      await fx.openPreview(a);
      await fx.openPreview(b);
      await fx.closePreview(a);
      expect(phone.log.where((x) => x.contains('Preview')), ['openPreview']);
      await fx.closePreview(b);
      expect(phone.log.last, 'closePreview');
      expect(fx.texture, isNull);
    });
  });

  group('the private camera', () {
    test('closed while still opening ends closed', () async {
      final fx = make();
      phone.cameraGate = Completer();
      final opening = fx.openPrivateCamera(owner);
      await pumpEventQueue();
      expect(fx.camera, PrivateCameraState.opening);
      final closing = fx.closePrivateCamera(owner);
      phone.cameraGate!.complete();
      await Future.wait([opening, closing]);
      expect(phone.cameraOpen, isFalse);
      expect(fx.camera, PrivateCameraState.off);
    });

    test('turning round closes one before opening the other', () async {
      final fx = make();
      await fx.openPrivateCamera(owner);
      await fx.flipPrivateCamera();
      expect(phone.log.where((x) => x.startsWith('camera')), ['camera front', 'camera off', 'camera back']);
      expect(fx.front, isFalse);
    });

    test('off while the app is away, back with it', () async {
      final fx = make();
      await fx.openPrivateCamera(owner);
      final app = TestWidgetsFlutterBinding.instance;
      app.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      app.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
      await pumpEventQueue();
      expect(phone.cameraOpen, isFalse);
      app.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      app.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await pumpEventQueue();
      expect(phone.cameraOpen, isTrue);
      await fx.closePrivateCamera(owner);
    });

    test('refused is told, and can be tried again', () async {
      final fx = make();
      phone.cameraError = StateError('permission');
      await fx.openPrivateCamera(owner);
      expect(fx.camera, PrivateCameraState.failed);
      phone.cameraError = null;
      await fx.openPrivateCamera(owner);
      expect(fx.camera, PrivateCameraState.on);
      await fx.closePrivateCamera(owner);
    });
  });

  group('when a part fails', () {
    test('the worst is told, and only the person can uncover the room', () async {
      final fx = make(memory: const EffectsMemory(last: _office));
      await fx.start();
      phone.say(const EffectsStatus(flowing: true, person: PartState.failed, face: PartState.failed));
      await pumpEventQueue();
      expect(fx.trouble, EffectsTrouble.person);
      expect(phone.applied, hasLength(1), reason: 'the background stays until the person says so');
      await fx.retry();
      expect(phone.log.last, 'retry');
      await fx.continueWithoutBackground();
      expect(phone.applied.last['background'], {'type': 'none'});
    });

    test('automatic quality follows the time a picture takes; a chosen one stays', () async {
      final fx = make();
      await fx.start();
      Future<void> slow() async {
        for (final at in [0, 800, 1600]) {
          now += at == 0 ? 0 : 800;
          phone.say(const EffectsStatus(flowing: true, frameMs: 12, analysisMs: 60));
          await pumpEventQueue();
        }
      }

      await slow();
      expect(phone.log.last, 'quality saver');
      await fx.setMode(PerformanceMode.high);
      expect(phone.log.last, 'quality high');
      now += 60000;
      await slow();
      expect(phone.log.last, 'quality high');
    });
  });

  /// Seen on a real phone: 40 ms a picture, from a camera that gives one every
  /// 40 ms. It was put on power saving, at half the pictures, for good.
  group('automatic quality on a phone that takes its time', () {
    Future<void> say(EffectsStatus s, int seconds) async {
      for (var i = 0; i < seconds * 2; i++) {
        now += 500;
        phone.say(s);
        await pumpEventQueue();
      }
    }

    const keepingUp = EffectsStatus(flowing: true, frameMs: 18, analysisMs: 38, missed: 0.02);
    const late = EffectsStatus(flowing: true, frameMs: 18, analysisMs: 38, missed: 0.5);

    test('stays where it is while nothing is missed', () async {
      final fx = make();
      await fx.start();
      await say(keepingUp, 60);
      expect(fx.level, QualityLevel.balanced);
    });

    test('goes down when pictures are missed, and tries again when they are not', () async {
      final fx = make();
      await fx.start();
      await say(late, 3);
      expect(fx.level, QualityLevel.saver);
      await say(keepingUp, 11);
      expect(fx.level, QualityLevel.balanced);
      // Too much after all: down again, and left alone for two minutes.
      await say(late, 3);
      expect(fx.level, QualityLevel.saver);
      await say(keepingUp, 100);
      expect(fx.level, QualityLevel.saver);
      await say(keepingUp, 40);
      expect(fx.level, QualityLevel.balanced);
    });
  });

  group('what is remembered', () {
    test('the background always, the rest only when asked for', () async {
      final fx = make();
      final look = _office.copyWith(look: const ColourLook('warm', 80));
      await fx.apply(look);
      expect(store.memory.last, _office);
      await fx.setKeep(true);
      expect(store.memory.last, look);
      await fx.setKeep(false);
      expect(store.memory.last, _office);
    });

    test('used, but this phone would not keep it', () async {
      final fx = make();
      await fx.start();
      store.keeps = false;
      expect(await fx.apply(_office), isFalse);
      expect(fx.applied, _office);
    });

    test('looks: saved, replaced by name, limited, deleted', () async {
      final fx = make();
      await fx.start();
      fx.setDraft(_office);
      expect(await fx.saveLook('  '), contains('name'));
      expect(await fx.saveLook('Sunday Service'), isNull);
      fx.setDraft(EffectsSettings.off);
      expect(await fx.saveLook('sunday service'), isNull);
      expect(fx.memory.looks.single.settings, EffectsSettings.off);
      for (var i = 1; i < maxLooks; i++) {
        expect(await fx.saveLook('Look $i'), isNull);
      }
      expect(await fx.saveLook('One more'), contains('$maxLooks'));
      await fx.deleteLook(fx.memory.looks.first.id);
      expect(store.memory.looks, hasLength(maxLooks - 1));
    });

    test('recently used: newest first, once each, eight at most', () {
      var m = const EffectsMemory();
      for (final id in ['office', 'library', 'office']) {
        m = m.noteRecent(EffectsSettings(background: PresetBackground(id)));
      }
      expect(m.recent, ['bg:office', 'bg:library']);
      for (final l in looks) {
        m = m.noteRecent(EffectsSettings(look: ColourLook(l.id, 100)));
      }
      expect(m.recent, hasLength(8));
    });

    test('survives being stored, and rubbish in storage is nothing remembered', () {
      final m = const EffectsMemory()
          .toggleFavourite('lens:crown')
          .saveLook('Casual Meeting', _office, newId: 'a')!
          .copyWith(pictures: [const MyPicture('p', 'Logo')], mode: PerformanceMode.saver)
          .used(_office);
      final back = EffectsMemory.clean(jsonDecode(jsonEncode(m.toJson())));
      expect(back.toJson(), m.toJson());
      for (final bad in [null, 3, 'x', <Object?>[], {'looks': 'many', 'pictures': [1, {}], 'mode': 9}]) {
        expect(EffectsMemory.clean(bad).toJson(), const EffectsMemory().toJson());
      }
    });
  });

  group('own pictures', () {
    test('added, named after the file, and tried out', () async {
      final fx = make();
      await fx.start();
      expect(await fx.addPicture('/x/Church logo.png', 'Church logo.png'), isNull);
      final pic = fx.memory.pictures.single;
      expect(pic.name, 'Church logo');
      expect((fx.draft.background as CustomBackground).id, pic.id);
      expect(fx.applied, EffectsSettings.off, reason: 'a draft until it is applied');
    });

    test('refused with a reason', () async {
      final fx = make();
      await fx.start();
      for (final (code, words) in [('type', 'JPG'), ('small', '320'), ('heavy', '15 MB'), ('full', 'room'), ('??', 'opened')]) {
        phone.pictureProblem = code;
        expect(await fx.addPicture('/x', 'x'), contains(words));
      }
      expect(fx.memory.pictures, isEmpty);
    });

    test('deleting the one in use blurs the room, never shows it', () async {
      final fx = make();
      await fx.start();
      await fx.addPicture('/x', 'x.jpg');
      final id = fx.memory.pictures.single.id;
      await fx.saveLook('Mine');
      await fx.apply(fx.draft);
      expect(await fx.removePicture(id), contains('blurred'));
      expect((phone.applied.last['background']! as Map)['type'], 'blur');
      expect(fx.draft.background, isA<BlurBackground>());
      expect(fx.memory.looks.single.settings.background, isA<BlurBackground>());
      expect(phone.log.last, 'remove $id');
    });
  });

  test('shades go to the phone as colours, and no names it would have to know', () {
    final lips = Makeup.off.withShaded(ShadedKey.lipstick, shade: 'rose', amount: 40);
    final native = forNative(
      EffectsSettings(makeup: lips, background: const ColourBackground('#00b140')),
    );
    final rose = shades[ShadedKey.lipstick]!.firstWhere((s) => s.id == 'rose');
    expect((native['makeup']! as Map)['lipstick'], {'color': rose.argb, 'amount': 40});
    expect(native['background'], {'type': 'colour', 'color': 0xFF00B140});
  });

  test('anything but Android says it is not supported', () async {
    // The tests themselves run as Android; the platform is asked for by name.
    expect(await NativeEffectsPlatform().supported(), isFalse, reason: 'no native half answers here');
  });
}
