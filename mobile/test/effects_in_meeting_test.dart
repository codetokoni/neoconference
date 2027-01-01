import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:neoconference/src/core/api_client.dart';
import 'package:neoconference/src/effects/effects_platform.dart';
import 'package:neoconference/src/effects/video_effects.dart';
import 'package:neoconference/src/room/room_controller.dart';
import 'package:neoconference/src/room/room_screen.dart';
import 'package:neoconference/src/screens/meeting_stage.dart';

import 'effects_fakes.dart';

class _Room extends RoomController {
  _Room(RoomState initial) : super(api: ApiClient(token: () async => null), slug: 't') {
    state = initial;
  }

  int turnedOn = 0;
  void put(RoomState s) => state = s;

  @override
  Future<void> toggleCamera() async => turnedOn++;
}

/// Video effects from the ▾ beside Camera, driven through the real meeting
/// screen.
void main() {
  late _Room room;
  late FakeEffects phone;
  late VideoEffects fx;

  setUpAll(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('FlutterWebRTC.Method'),
      (call) async => call.method == 'getSources' ? {'sources': <Object>[]} : null,
    );
  });

  Future<void> settle(WidgetTester tester) async {
    await tester.pump();
    await tester.pump(const Duration(seconds: 1));
  }

  Future<void> openEffects(WidgetTester tester, RoomState state) async {
    phone = FakeEffects();
    fx = VideoEffects(platform: phone, store: FakeStore());
    await fx.start();
    await tester.runAsync(() async => room = _Room(state));
    final container = ProviderContainer(
      overrides: [
        roomControllerProvider.overrideWith((ref, slug) => room),
        videoEffectsProvider.overrideWithValue(fx),
      ],
    );
    container.listen(roomControllerProvider('t'), (_, _) {});
    await tester.pumpWidget(UncontrolledProviderScope(
      container: container,
      child: const MaterialApp(home: RoomScreen(slug: 't', title: 'Test')),
    ));
    await tester.pump();
    await tester.tap(find.bySemanticsLabel('Choose camera'));
    await settle(tester);
    expect(find.text('Background, touch up, lenses and more'), findsOneWidget);
    await tester.tap(find.text('Video effects'));
    await settle(tester);
    expect(find.text('Hold to compare').evaluate().isNotEmpty || find.textContaining('Your camera is off').evaluate().isNotEmpty, isTrue);
    expect(find.text('No camera found on this device.'), findsNothing, reason: 'the camera sheet makes way');
  }

  Future<void> close(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 1));
  }

  testWidgets("the presenter's own button opens the same effects, in this meeting", (tester) async {
    await openEffects(tester, const RoomState(phase: JoinPhase.connected));
    Navigator.of(tester.element(find.text('Medium blur'))).pop();
    await settle(tester);
    expect(find.text('Medium blur'), findsNothing);
    // PresenterStage shows the button only when the meeting gives it this.
    tester.widget<MeetingStage>(find.byType(MeetingStage)).actions.openVideoEffects!();
    await settle(tester);
    expect(find.text('Medium blur'), findsOneWidget);
    expect(room.turnedOn, 0);
    await close(tester);
  });

  testWidgets('with the camera off: a look can be used, and nothing turns the camera on', (tester) async {
    final semantics = tester.ensureSemantics();
    await openEffects(tester, const RoomState(phase: JoinPhase.connected));
    await tester.ensureVisible(find.text('Medium blur'));
    await tester.tap(find.text('Medium blur'));
    await settle(tester);
    await tester.tap(find.text('Apply'));
    await settle(tester);
    expect(fx.applied.needsPerson, isTrue);
    expect(find.text('Apply'), findsNothing);
    expect(room.turnedOn, 0);
    expect(phone.log.where((x) => x.startsWith('camera')), isEmpty);
    await close(tester);
    semantics.dispose();
  });

  testWidgets('the sheet follows the meeting: the real camera takes over from the private one', (tester) async {
    final semantics = tester.ensureSemantics();
    await openEffects(tester, const RoomState(phase: JoinPhase.connected));
    await tester.tap(find.text('Preview with my camera'));
    await settle(tester);
    expect(phone.cameraOpen, isTrue);
    room.put(const RoomState(phase: JoinPhase.connected, cameraOn: true));
    await settle(tester);
    expect(phone.cameraOpen, isFalse);
    phone.say(const EffectsStatus(flowing: true, width: 720, height: 1280));
    await settle(tester);
    expect(find.byType(Texture), findsOneWidget);
    await close(tester);
    semantics.dispose();
  });
}
