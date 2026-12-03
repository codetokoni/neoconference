import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:neoconference/src/core/api_client.dart';
import 'package:neoconference/src/room/room_controller.dart';
import 'package:neoconference/src/room/room_screen.dart';

/// "On phone app I don't see record button" (3 Dec 2026).
///
/// The web shows Record in the meeting's toolbar. The app offered it in More
/// only to someone added by name; a Host or Moderator had it two taps
/// further in, under More → Host controls, so a host looking in More saw no
/// Record at all. Driven through the real meeting screen.
class _Room extends RoomController {
  _Room(RoomState initial) : super(api: ApiClient(token: () async => null), slug: 't') {
    state = initial;
  }

  int recorded = 0;

  @override
  Future<void> toggleRecording() async => recorded++;
}

void main() {
  late _Room room;

  setUpAll(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('FlutterWebRTC.Method'),
      (call) async => call.method == 'getSources' ? {'sources': <Object>[]} : null,
    );
  });

  Future<void> openMore(WidgetTester tester, RoomState state) async {
    await tester.runAsync(() async => room = _Room(state));
    final container = ProviderContainer(
      overrides: [roomControllerProvider.overrideWith((ref, slug) => room)],
    );
    container.listen(roomControllerProvider('t'), (_, _) {});
    await tester.pumpWidget(UncontrolledProviderScope(
      container: container,
      child: const MaterialApp(home: RoomScreen(slug: 't', title: 'Test')),
    ));
    await tester.pump();
    await tester.tap(find.text('More'));
    await tester.pumpAndSettle();
  }

  Future<void> close(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
  }

  Finder recordRow() => find.widgetWithText(ListTile, 'Record');

  for (final role in ['host', 'cohost']) {
    testWidgets('a ${role == 'host' ? 'Host' : 'Moderator'} finds Record in More, and it records', (tester) async {
      await openMore(tester, RoomState(phase: JoinPhase.connected, role: role));
      await tester.ensureVisible(recordRow());
      await tester.pumpAndSettle();
      expect(find.text('Saved to your recordings'), findsOneWidget);
      await tester.tap(recordRow());
      await tester.pumpAndSettle();
      expect(room.recorded, 1);
      await close(tester);
    });
  }

  testWidgets('someone added by name still finds it, with their reason', (tester) async {
    await openMore(tester, const RoomState(phase: JoinPhase.connected, role: 'attendee', addedMayRecord: true));
    await tester.ensureVisible(recordRow());
    await tester.pumpAndSettle();
    expect(find.text('You were added to this meeting, so you can record it'), findsOneWidget);
    await tester.tap(recordRow());
    await tester.pumpAndSettle();
    expect(room.recorded, 1);
    await close(tester);
  });

  testWidgets('an attendee who was not added: no Record', (tester) async {
    await openMore(tester, const RoomState(phase: JoinPhase.connected, role: 'attendee'));
    expect(recordRow(), findsNothing);
    await close(tester);
  });

  testWidgets("the owner's plan has no recording: Record shows, greyed, with why", (tester) async {
    await openMore(tester, const RoomState(phase: JoinPhase.connected, role: 'host', recordingAllowed: false));
    await tester.ensureVisible(recordRow());
    await tester.pumpAndSettle();
    expect(find.textContaining('Recording is on the Pro plan and above'), findsOneWidget);
    await tester.tap(recordRow());
    await tester.pumpAndSettle();
    expect(room.recorded, 0);
    await close(tester);
  });

  testWidgets('recording from another device: shown, greyed, not a second one', (tester) async {
    await openMore(tester, const RoomState(phase: JoinPhase.connected, role: 'host', roomRecording: true));
    await tester.ensureVisible(recordRow());
    await tester.pumpAndSettle();
    expect(find.text('Someone else is recording this meeting'), findsOneWidget);
    await tester.tap(recordRow());
    await tester.pumpAndSettle();
    expect(room.recorded, 0);
    await close(tester);
  });

  testWidgets('on a small phone the whole of More can be reached, down to Host controls', (tester) async {
    // A host's More has a dozen rows; it did not scroll, and Host controls
    // (the last row) was cut off the bottom of the phone.
    tester.view.physicalSize = const Size(360, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await openMore(tester, const RoomState(phase: JoinPhase.connected, role: 'host'));
    final hostControls = find.widgetWithText(ListTile, 'Host controls');
    await tester.scrollUntilVisible(hostControls, 200, scrollable: find.byType(Scrollable).last);
    await tester.tap(hostControls);
    await tester.pumpAndSettle();
    expect(find.text('Mute everyone'), findsOneWidget);
    await close(tester);
  });

  testWidgets('recording from this phone: Stop recording, which stops it', (tester) async {
    await openMore(tester, const RoomState(phase: JoinPhase.connected, role: 'host', recordingEgressId: 'EG_1'));
    final stop = find.widgetWithText(ListTile, 'Stop recording');
    await tester.ensureVisible(stop);
    await tester.pumpAndSettle();
    await tester.tap(stop);
    await tester.pumpAndSettle();
    expect(room.recorded, 1);
    await close(tester);
  });
}
