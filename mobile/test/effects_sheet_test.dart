import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:neoconference/src/design/brand.dart';
import 'package:neoconference/src/design/neo_theme.dart';
import 'package:neoconference/src/design/tokens.dart';
import 'package:neoconference/src/effects/effects_platform.dart';
import 'package:neoconference/src/effects/effects_preview.dart';
import 'package:neoconference/src/effects/effects_settings.dart';
import 'package:neoconference/src/effects/effects_sheet.dart';
import 'package:neoconference/src/effects/effects_store.dart';
import 'package:neoconference/src/effects/video_effects.dart';
import 'package:neoconference/src/screens/prejoin_screen.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'effects_fakes.dart';

const _office = EffectsSettings(background: PresetBackground('office'));
const _seen = EffectsStatus(flowing: true, width: 720, height: 1280);

final _place = NotifierProvider<_Place, EffectsPlace>(_Place.new);

class _Place extends Notifier<EffectsPlace> {
  @override
  EffectsPlace build() => const EffectsPlace();
  void put(EffectsPlace p) => state = p;
}

void main() {
  late FakeEffects phone;
  late FakeStore store;
  late VideoEffects fx;
  late ProviderContainer container;

  /// The page the sheet is opened from, with the sheet open.
  Future<void> open(
    WidgetTester tester, {
    EffectsMemory memory = const EffectsMemory(),
    EffectsPlace place = const EffectsPlace(cameraOn: true),
    NeoPalette palette = NeoPalette.dark,
    Size size = const Size(400, 860),
    double text = 1,
    bool works = true,
  }) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = size;
    addTearDown(tester.view.reset);
    phone = FakeEffects(works: works);
    store = FakeStore(memory);
    fx = VideoEffects(platform: phone, store: store);
    await fx.start();
    container = ProviderContainer();
    addTearDown(container.dispose);
    container.read(_place.notifier).put(place);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
          theme: neoThemeData(palette),
          builder: (context, child) => NeoTheme(
            palette: palette,
            child: MediaQuery(
              data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(text)),
              child: Stack(children: [child!, EffectsNotice(effects: fx)]),
            ),
          ),
          home: Builder(
            builder: (context) => Scaffold(
              body: TextButton(
                onPressed: () => openVideoEffectsSheet(context, fx, place: (ref) => ref.watch(_place)),
                child: const Text('open'),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pump();
    await tester.pump(const Duration(seconds: 1));
    phone.say(_seen);
    await tester.pump();
    await tester.pump();
  }

  Future<void> settle(WidgetTester tester) async {
    await tester.pump();
    await tester.pump(const Duration(seconds: 1));
  }

  Future<void> tap(WidgetTester tester, String label) async {
    final f = find.text(label);
    // A list builds only what is near.
    for (var i = 0; i < 60 && f.evaluate().isEmpty; i++) {
      await tester.drag(find.byType(ListView), Offset(0, i < 20 ? -120 : 120));
      await tester.pump();
    }
    await tester.ensureVisible(f.last);
    await tester.pump(const Duration(milliseconds: 300));
    await tester.tap(f.last);
    await settle(tester);
  }

  testWidgets('chosen is seen here only; Apply uses it and closes', (tester) async {
    await open(tester);
    expect(find.byType(Texture), findsOneWidget);
    expect(find.text('Only you see this'), findsOneWidget);
    final apply = find.widgetWithText(FilledButton, 'Apply');
    expect(tester.widget<FilledButton>(apply).onPressed, isNull, reason: 'nothing has changed');

    await tap(tester, 'Medium blur');
    expect((phone.previews.last.$1['background']! as Map)['type'], 'blur');
    expect(phone.applied, hasLength(1), reason: 'the start only');
    expect(find.text('Chosen: Background'), findsOneWidget);

    await tap(tester, 'Apply');
    expect((phone.applied.last['background']! as Map)['type'], 'blur');
    expect(find.text('Video effects'), findsNothing, reason: 'closed');
    expect(fx.hasDraft, isFalse);
    expect(store.memory.last.background, isA<BlurBackground>());
  });

  for (final way in ['Cancel', 'the cross', 'the space above']) {
    testWidgets('$way forgets what was chosen', (tester) async {
      await open(tester);
      await tap(tester, 'Strong blur');
      switch (way) {
        case 'Cancel':
          await tap(tester, 'Cancel');
        case 'the cross':
          await tester.tap(find.byTooltip('Close without applying'));
        default:
          await tester.tapAt(const Offset(200, 10));
      }
      await settle(tester);
      expect(find.text('Video effects'), findsNothing);
      expect(phone.applied, hasLength(1));
      expect(fx.applied, EffectsSettings.off);
      expect(fx.draft, EffectsSettings.off);
      expect(phone.log.last, 'closePreview');
    });
  }

  testWidgets('a camera that is off stays off, until asked for a private preview', (tester) async {
    await open(tester, place: const EffectsPlace());
    expect(find.textContaining('Your camera is off'), findsOneWidget);
    expect(phone.log.where((x) => x.startsWith('camera')), isEmpty);

    await tap(tester, 'Light blur');
    await tap(tester, 'Apply');
    expect(phone.log.where((x) => x.startsWith('camera')), isEmpty, reason: 'applying turns nothing on');
    expect(fx.applied.needsPerson, isTrue);

    await tester.tap(find.text('open'));
    await settle(tester);
    await tap(tester, 'Preview with my camera');
    expect(phone.cameraOpen, isTrue);
    phone.say(_seen);
    await settle(tester);
    expect(find.byType(Texture), findsOneWidget);

    await tap(tester, 'Cancel');
    expect(phone.cameraOpen, isFalse, reason: 'it goes with the sheet');
  });

  testWidgets('the private camera makes way when the real one is turned on', (tester) async {
    await open(tester, place: const EffectsPlace());
    await tap(tester, 'Preview with my camera');
    expect(phone.cameraOpen, isTrue);
    container.read(_place.notifier).put(const EffectsPlace(cameraOn: true));
    await settle(tester);
    expect(phone.cameraOpen, isFalse);
  });

  testWidgets('hold to compare shows the camera as it is, and only while held', (tester) async {
    await open(tester);
    await tap(tester, 'Medium blur');
    final hold = await tester.startGesture(tester.getCenter(find.text('Hold to compare')));
    await tester.pump();
    expect(find.text('Before'), findsOneWidget);
    expect(phone.previews.last.$2, isTrue);
    await hold.up();
    await tester.pump();
    expect(phone.previews.last.$2, isFalse);
  });

  testWidgets('sharing the screen: warned that people see the preview', (tester) async {
    await open(tester, place: const EffectsPlace(cameraOn: true, sharingScreen: true));
    expect(find.textContaining('people can see this preview'), findsOneWidget);
  });

  testWidgets('taking a background away says what that shows', (tester) async {
    await open(tester, memory: const EffectsMemory(last: _office));
    expect(find.text('On'), findsOneWidget);
    await tap(tester, 'Reset all');
    expect(find.text('Applying shows the room behind you.'), findsOneWidget);
    expect(phone.applied, hasLength(1), reason: 'not before Apply');
  });

  testWidgets('makeup, a lens and a colour go on together', (tester) async {
    await open(tester);
    await tap(tester, 'Makeup');
    await tap(tester, makeupPresets.first.label);
    await tap(tester, 'Lenses');
    await tap(tester, lensCatalogue.first.label);
    await tap(tester, 'Colour');
    await tap(tester, looks.last.label);
    await tap(tester, 'Background');
    await tap(tester, 'Medium blur');
    await tap(tester, 'Apply');
    final a = fx.applied;
    expect((a.makeup.active, a.lenses.active, a.look.active, a.background.active), (true, true, true, true));
  });

  testWidgets('a look: saved, used with one tap, deleted', (tester) async {
    await open(tester);
    await tap(tester, 'Medium blur');
    await tap(tester, 'My looks');
    await tap(tester, 'Business Meeting');
    await tap(tester, 'Save look');
    expect(find.text('Look saved.'), findsOneWidget);
    await tap(tester, 'Reset all');
    await tap(tester, 'Business Meeting');
    expect(fx.draft.background, isA<BlurBackground>());
    await tester.ensureVisible(find.byTooltip('Delete Business Meeting'));
    await tester.tap(find.byTooltip('Delete Business Meeting'));
    await settle(tester);
    expect(store.memory.looks, isEmpty);
  });

  testWidgets('cutting the person out failed: said in the sheet, with both ways on', (tester) async {
    await open(tester, memory: const EffectsMemory(last: _office));
    phone.say(const EffectsStatus(flowing: true, width: 720, height: 1280, person: PartState.failed));
    await settle(tester);
    expect(find.textContaining('only the background is shown'), findsOneWidget, reason: 'once, not twice');
    await tap(tester, 'Try again');
    expect(phone.log.last, 'retry');
    await tap(tester, 'Continue without background');
    expect(phone.applied.last['background'], {'type': 'none'});
  });

  testWidgets('and without the sheet, wherever the person is', (tester) async {
    await open(tester, memory: const EffectsMemory(last: _office));
    await tap(tester, 'Cancel');
    expect(find.text('Continue without background'), findsNothing);
    phone.say(const EffectsStatus(flowing: true, person: PartState.failed));
    await settle(tester);
    await tester.tap(find.text('Continue without background'));
    await settle(tester);
    expect(phone.applied.last['background'], {'type': 'none'});
    expect(find.text('Continue without background'), findsNothing);
  });

  testWidgets('not remembered is said, and the look is used all the same', (tester) async {
    await open(tester);
    store.keeps = false;
    await tap(tester, 'Medium blur');
    await tap(tester, 'Apply');
    expect(find.textContaining('could not keep it'), findsOneWidget);
    expect(fx.applied.needsPerson, isTrue);
  });

  testWidgets('where effects cannot run it says so, and nothing else', (tester) async {
    await open(tester, works: false);
    expect(find.text('Not on this device'), findsOneWidget);
    expect(find.text('Apply'), findsNothing);
  });

  for (final (name, palette, size, text) in [
    ('light', NeoPalette.light, const Size(400, 860), 1.0),
    ('a small phone with large words', NeoPalette.dark, const Size(320, 560), 1.6),
    ('a phone on its side', NeoPalette.dark, const Size(860, 400), 1.0),
  ]) {
    testWidgets('$name: every tab fits', (tester) async {
      await open(tester, palette: palette, size: size, text: text, memory: const EffectsMemory(last: _office));
      for (final t in ['Touch up', 'Makeup', 'Lenses', 'Colour', 'My looks', 'Background']) {
        await tap(tester, t);
        final e = tester.takeException();
        expect(e, isNull, reason: '$t: ${e is FlutterError ? e.toStringDeep() : e}');
      }
    });
  }

  testWidgets('sliders and tiles say what they are', (tester) async {
    final semantics = tester.ensureSemantics();
    await open(tester, size: const Size(600, 1600));
    await tap(tester, 'Touch up');
    expect(find.bySemanticsLabel(RegExp('^Skin smoothing')), findsWidgets);
    await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
    semantics.dispose();
  });

  group('the join screen', () {
    Future<void> join(WidgetTester tester, {required bool cameraOff, bool works = true}) async {
      SharedPreferences.setMockInitialValues({'neo.join.cameraOff': cameraOff});
      phone = FakeEffects(works: works);
      store = FakeStore();
      fx = VideoEffects(platform: phone, store: store);
      await tester.pumpWidget(
        ProviderScope(
          overrides: [videoEffectsProvider.overrideWithValue(fx)],
          child: MaterialApp(
            theme: neoThemeData(NeoPalette.dark),
            builder: (_, child) => NeoTheme(palette: NeoPalette.dark, child: child!),
            home: const PreJoinScreen(instant: true),
          ),
        ),
      );
      await tester.pump(const Duration(milliseconds: 500));
      await tester.pump(const Duration(milliseconds: 500));
    }

    testWidgets('joining with the camera off opens none', (tester) async {
      await join(tester, cameraOff: true);
      expect(phone.log.where((x) => x.startsWith('camera')), isEmpty);
      expect(find.text('Video effects'), findsOneWidget, reason: 'a look can be chosen before being seen');
      await tester.tap(find.text('Camera off'));
      await settle(tester);
      expect(phone.cameraOpen, isTrue);
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 1));
      expect(phone.cameraOpen, isFalse, reason: 'closed with the screen');
    });

    testWidgets('a look applied here is remembered and sent to nobody', (tester) async {
      await join(tester, cameraOff: false);
      expect(phone.cameraOpen, isTrue);
      phone.say(_seen);
      await settle(tester);
      expect(find.byType(Texture), findsOneWidget);
      await tester.tap(find.text('Video effects'));
      await settle(tester);
      expect(find.text('Only you see this'), findsOneWidget, reason: 'the camera is open already');
      await tap(tester, 'Medium blur');
      await tap(tester, 'Apply');
      expect(find.text('Effects on'), findsOneWidget);
      expect(store.memory.last.needsPerson, isTrue);
      expect(phone.cameraOpen, isTrue, reason: 'the join screen still shows it');
    });

    testWidgets('where effects cannot run, no camera and no button', (tester) async {
      await join(tester, cameraOff: false, works: false);
      expect(find.text('Camera on'), findsOneWidget);
      expect(find.text('Video effects'), findsNothing);
      expect(phone.log, isEmpty);
    });
  });
}
