import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:neoconference/src/design/brand.dart';
import 'package:neoconference/src/design/tokens.dart';
import 'package:neoconference/src/meetings/presenter_view.dart';
import 'package:neoconference/src/meetings/room_view.dart';
import 'package:neoconference/src/room/big_meeting.dart';
import 'package:neoconference/src/screens/meeting_stage.dart';

/// Presenter View on the phone: a shared screen with its presenter's own
/// camera beside it, on the real stage.
void main() {
  Widget pixels(String key) => ColoredBox(key: ValueKey(key), color: Colors.blue);

  /// Someone sharing, as the room screen hands them over: the screen in
  /// [PersonView.video], the face apart.
  PersonView presenter(
    String id, {
    String name = 'Ada',
    bool camera = true,
    bool hidden = false,
    bool isMe = false,
    String role = 'attendee',
    int joinedAt = 0,
  }) =>
      PersonView(
        id: id,
        name: name,
        role: role,
        isMe: isMe,
        sharing: true,
        video: pixels('$id screen'),
        camera: camera && !hidden ? pixels('$id face') : null,
        videoHidden: hidden,
        joinedAt: joinedAt,
      );

  PersonView person(String id, {String name = 'Ben', bool speaking = false, bool isMe = false, String role = 'attendee'}) =>
      PersonView(id: id, name: name, role: role, isMe: isMe, speaking: speaking, video: pixels('$id face'));

  final me = person('me', name: 'Victor', isMe: true);

  RoomView view(List<PersonView> people, {String? pinnedId, bool hideSelf = false, bool sharing = false, bool cameraOn = false, bool camLocked = false}) =>
      RoomView(
        title: 'Weekly prayer meeting',
        people: people,
        link: RoomLinkState.live,
        elapsed: const Duration(minutes: 3),
        pinnedId: pinnedId,
        hideSelf: hideSelf,
        screenSharing: sharing,
        cameraOn: cameraOn,
        camLocked: camLocked,
      );

  late StageMemory memory;
  late List<String> did;
  late ValueNotifier<RoomView> room;

  setUp(() {
    ShownTiles.instance.clear();
    memory = StageMemory();
    did = [];
  });

  void size(WidgetTester tester, Size size) {
    tester.view.physicalSize = size * 3;
    tester.view.devicePixelRatio = 3;
  }

  Future<void> pump(WidgetTester tester, RoomView first, {Size on = const Size(390, 844), bool effects = false}) async {
    size(tester, on);
    addTearDown(tester.view.reset);
    room = ValueNotifier(first);
    Future<void> note(String what) async => did.add(what);
    final actions = RoomActions(
      toggleMic: () => note('mic'),
      toggleCamera: () => note('camera'),
      toggleHand: () async {},
      leave: () async {},
      toggleScreenShare: () => note('share'),
      shareWithCamera: () => note('share with camera'),
      toggleHideSelf: () => did.add('hide me'),
      openPersonMenu: (p) => did.add('menu ${p.id}'),
      openParticipants: () {},
      openVideoEffects: effects ? () => did.add('effects') : null,
      unpin: () => did.add('unpin'),
    );
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: NeoTheme(
          palette: NeoPalette.dark,
          child: ValueListenableBuilder<RoomView>(
            valueListenable: room,
            builder: (_, r, _) => MeetingStage(room: r, actions: actions, memory: memory),
          ),
        ),
      ),
    ));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
  }

  Future<void> now(WidgetTester tester, RoomView next) async {
    room.value = next;
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
  }

  final share = find.byKey(const ValueKey('share'));
  final face = find.byKey(const ValueKey('face'));
  Finder shown(String what) => find.byKey(ValueKey(what));
  Finder inShare(String what) => find.descendant(of: share, matching: shown(what));
  Finder inFace(String what) => find.descendant(of: face, matching: shown(what));

  void expectPresenter(String id) {
    expect(inShare('$id screen'), findsOneWidget);
    expect(inFace('$id face'), findsOneWidget);
    expect(shown('$id face'), findsOneWidget, reason: 'the face once, not also in a strip');
    expect(shown('$id screen'), findsOneWidget);
  }

  group('whose face', () {
    testWidgets('two people with the same name: the presenter, though the other one speaks', (tester) async {
      await pump(tester, view([me, person('ada#2', name: 'Ada', speaking: true), presenter('ada#1')]));
      expectPresenter('ada#1');
      expect(inFace('ada#2 face'), findsNothing);
      await now(tester, view([person('ada#2', name: 'Ada', speaking: true), presenter('ada#1'), me]));
      expectPresenter('ada#1');
    });

    testWidgets('an ordinary attendee presenting has their face beside the screen, with staff in the room', (tester) async {
      await pump(tester, view([me, person('olu#1', name: 'Olu', role: 'host', speaking: true), presenter('ada#1')]));
      expectPresenter('ada#1');
      expect(find.byKey(const ValueKey('pinned-row')), findsNothing);
      expect(shown('olu#1 face'), findsOneWidget, reason: 'the host is in the strip, once');
    });

    testWidgets('camera off: the screen takes the space, nobody takes their place; on again: back', (tester) async {
      final others = [me, person('ben#1', speaking: true)];
      await pump(tester, view([...others, presenter('ada#1')]), on: const Size(844, 390));
      final small = tester.getSize(share);
      await now(tester, view([...others, presenter('ada#1', camera: false)]));
      expect(face, findsNothing);
      expect(tester.getSize(share).width, greaterThanOrEqualTo(small.width));
      expect(ShownTiles.instance.presenters, {'ada#1'}, reason: 'still asked for, or it could never come back');
      await now(tester, view([...others, presenter('ada#1')]));
      expectPresenter('ada#1');
    });

    testWidgets('alone with the presenter, camera off: the screen has the whole stage', (tester) async {
      await pump(tester, view([presenter('ada#1')]));
      final small = tester.getSize(share);
      await now(tester, view([presenter('ada#1', camera: false)]));
      expect(tester.getSize(share).height, greaterThan(small.height + 80));
    });

    testWidgets('a hidden video is not shown and not asked for; the screen stays', (tester) async {
      await pump(tester, view([me, person('ben#1', speaking: true), presenter('ada#1', hidden: true)]));
      expect(inShare('ada#1 screen'), findsOneWidget);
      expect(face, findsNothing);
      expect(ShownTiles.instance.presenters, isEmpty);
    });

    testWidgets('someone who comes in late sees the presenter and the screen at once', (tester) async {
      await pump(tester, view([me]));
      expect(share, findsNothing);
      await now(tester, view([me, person('ben#1', speaking: true), presenter('ada#1')]));
      expectPresenter('ada#1');
    });

    test('by source, and the newest of each; video of no known source is never a face', () {
      ({String? screen, String? camera, String? other}) of(List<String> live) => videoOf(
            live,
            isScreen: (p) => p.startsWith('screen'),
            isCamera: (p) => p.startsWith('camera'),
          );
      expect(of(['camera old', 'screen', 'camera new']), (screen: 'screen', camera: 'camera new', other: null));
      expect(of(['unknown', 'screen']), (screen: 'screen', camera: null, other: 'unknown'));
    });
  });

  group('Hide me', () {
    testWidgets('my tile goes from my screen, the count stays; someone else presenting is unchanged', (tester) async {
      await pump(tester, view([me, person('ben#1'), presenter('ada#1')]));
      expect(shown('me face'), findsOneWidget);
      await now(tester, view([me, person('ben#1'), presenter('ada#1')], hideSelf: true));
      expect(shown('me face'), findsNothing);
      expectPresenter('ada#1');
      expect(find.text('3'), findsWidgets, reason: 'everyone is still counted');
    });

    testWidgets('while I present: my screen stays, my face goes', (tester) async {
      final mine = presenter('me', name: 'Victor', isMe: true);
      await pump(tester, view([mine, person('ben#1')], sharing: true, cameraOn: true));
      expectPresenter('me');
      await now(tester, view([mine, person('ben#1')], sharing: true, cameraOn: true, hideSelf: true));
      expect(inShare('me screen'), findsOneWidget);
      expect(shown('me face'), findsNothing);
    });

    testWidgets('it is in More', (tester) async {
      await pump(tester, view([me, person('ben#1')]));
      await tester.tap(find.text('More'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Hide me'));
      await tester.pumpAndSettle();
      expect(did, ['hide me']);
    });
  });

  group('layouts', () {
    Future<void> pick(WidgetTester tester, String label) async {
      await tester.tap(find.byTooltip('Presenter layout').first);
      await tester.pumpAndSettle();
      await tester.tap(find.text(label));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
    }

    testWidgets('side by side: under the screen on an upright phone, beside it on a wide one', (tester) async {
      final meeting = view([me, person('ben#1'), presenter('ada#1')]);
      await pump(tester, meeting);
      expect(tester.getRect(face).top, greaterThanOrEqualTo(tester.getRect(share).bottom));
      expect(shown('ben#1 face'), findsOneWidget);

      size(tester, const Size(1280, 800));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(tester.getRect(face).left, greaterThanOrEqualTo(tester.getRect(share).right));
      expect(tester.getRect(share).width / 1280, inInclusiveRange(0.75, 0.80));
      expect(shown('ben#1 face'), findsOneWidget);
    });

    testWidgets('content only hides the face and says how to get it back', (tester) async {
      await pump(tester, view([me, person('ben#1'), presenter('ada#1')]));
      await pick(tester, 'Content only');
      expect(shown('ada#1 face'), findsNothing);
      expect(inShare('ada#1 screen'), findsOneWidget);
      expect(ShownTiles.instance.presenters, isEmpty, reason: 'a face nobody sees is not received');
      await tester.tap(find.text('Show presenter'));
      await tester.pumpAndSettle();
      expectPresenter('ada#1');
      expect(ShownTiles.instance.presenters, {'ada#1'});
    });

    testWidgets('presenter focus: the face large, the screen small; a tap on the small one swaps', (tester) async {
      await pump(tester, view([me, presenter('ada#1')]));
      double area(Finder f) => tester.getSize(f).width * tester.getSize(f).height;
      expect(area(share), greaterThan(area(face)));
      await tester.tap(face);
      await tester.pumpAndSettle();
      expect(memory.presenter, PresenterLayout.focus);
      expect(area(face), greaterThan(area(share)));
      expectPresenter('ada#1');
      await tester.tap(share);
      await tester.pumpAndSettle();
      expect(memory.presenter, PresenterLayout.side);
    });

    testWidgets('changing layout keeps both videos running: the same elements, not new ones', (tester) async {
      await pump(tester, view([me, presenter('ada#1')]));
      final screenWas = tester.element(shown('ada#1 screen')), faceWas = tester.element(shown('ada#1 face'));
      for (final layout in [PresenterLayout.floating, PresenterLayout.focus, PresenterLayout.side]) {
        memory.presenter = layout;
        await tester.pumpAndSettle();
        expect(tester.element(shown('ada#1 screen')), same(screenWas), reason: layout.label);
        expect(tester.element(shown('ada#1 face')), same(faceWas), reason: layout.label);
      }
    });

    testWidgets('a clean view: a tap brings the controls back and does not swap', (tester) async {
      await pump(tester, view([me, presenter('ada#1')]));
      await tester.tapAt(tester.getCenter(share));
      await tester.pumpAndSettle();
      expect(find.byTooltip('Presenter layout'), findsNothing);
      await tester.tapAt(tester.getCenter(face));
      await tester.pumpAndSettle();
      expect(find.byTooltip('Presenter layout'), findsOneWidget);
      expect(memory.presenter, PresenterLayout.side);
    });

    testWidgets('floating: dragged, resized and rotated, it is always wholly on the screen', (tester) async {
      await pump(tester, view([me, person('ben#1'), presenter('ada#1')]));
      memory.presenter = PresenterLayout.floating;
      await tester.pumpAndSettle();
      void inside(String when) {
        final a = tester.getRect(share), f = tester.getRect(face);
        expect(a.contains(f.topLeft) && a.contains(f.bottomRight), isTrue, reason: '$when: $f in $a');
      }

      inside('at first');
      expect(memory.float.inCorner.x, 1);
      // Thrown far past the top left corner: it stops there.
      await tester.drag(face, const Offset(-900, -900));
      await tester.pumpAndSettle();
      inside('dragged');
      expect((memory.float.x, memory.float.y), (0, 0));
      // And while the finger is still down, not only once it has let go.
      for (final (by, way) in const [(Offset(-700, -900), 'up and left'), (Offset(900, 900), 'down and right')]) {
        final finger = await tester.startGesture(tester.getCenter(face));
        for (var i = 0; i < 10; i++) {
          await finger.moveBy(by / 10);
          await tester.pump();
          inside('held, going $way');
        }
        await finger.up();
        await tester.pumpAndSettle();
      }
      expect((memory.float.x, memory.float.y), (1, 1));
      // Let go in the middle of nowhere: the nearest corner.
      await tester.drag(face, const Offset(-20, -300));
      await tester.pumpAndSettle();
      expect(memory.float.x, anyOf(0, 1));
      expect(memory.float.y, anyOf(0, 1));
      inside('let go');

      memory.float = memory.float.copyWith(x: 0, y: 0);
      await tester.pumpAndSettle();
      final was = tester.getSize(face).width;
      await tester.timedDrag(find.byKey(const ValueKey('face-resize')), const Offset(100, 0), const Duration(milliseconds: 300));
      await tester.pumpAndSettle();
      expect(tester.getSize(face).width, greaterThan(was + 20));
      inside('larger');
      await tester.timedDrag(find.byKey(const ValueKey('face-resize')), const Offset(900, 0), const Duration(milliseconds: 300));
      await tester.pumpAndSettle();
      inside('as large as it goes');

      memory.float = memory.float.copyWith(x: 1, y: 1);
      for (final turned in const [Size(844, 390), Size(390, 844), Size(320, 568)]) {
        size(tester, turned);
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        inside('$turned');
      }
      for (final shape in FaceShape.values) {
        memory.float = memory.float.copyWith(shape: shape);
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        inside(shape.label);
      }
      final circle = tester.getSize(face);
      expect(circle.width, closeTo(circle.height, 0.1));
    });

    test('every layout, any stage, any place: the face and the screen are inside, and never overlap unless floating', () {
      for (final box in const [Size(390, 600), Size(844, 200), Size(1280, 700), Size(320, 260), Size(200, 90)]) {
        final stage = Offset.zero & box;
        for (final layout in PresenterLayout.values) {
          for (final others in [true, false]) {
            for (final at in [0.0, 0.37, 1.0]) {
              final places = StagePlaces.of(box,
                  layout: layout, face: true, others: others, float: FloatPlace(x: at, y: 1 - at, size: 1.4));
              for (final r in [places.share, ?places.face, ?places.strip]) {
                final why = '$layout on $box: $r';
                expect(r.left >= -0.01 && r.top >= -0.01, isTrue, reason: why);
                expect(r.right <= stage.right + 0.01 && r.bottom <= stage.bottom + 0.01, isTrue, reason: why);
                expect(r.width >= 0 && r.height >= 0, isTrue, reason: why);
              }
              if (places.face != null && layout != PresenterLayout.floating) {
                expect(places.share.deflate(0.01).overlaps(places.face!), isFalse, reason: '$layout on $box');
              }
            }
          }
        }
      }
    });
  });

  group('the gallery and the view before', () {
    testWidgets('back to gallery stays through speakers; the way back to the screen is there', (tester) async {
      await pump(tester, view([me, person('ben#1'), presenter('ada#1')]));
      await tester.tap(find.byTooltip('Presenter layout'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Back to gallery'));
      await tester.pumpAndSettle();
      expect(find.byType(GridView), findsOneWidget);
      expect(ShownTiles.instance.presenters, isEmpty);
      for (final speaking in [true, false, true]) {
        await now(tester, view([me, person('ben#1', speaking: speaking), presenter('ada#1')]));
        expect(find.byType(GridView), findsOneWidget);
      }
      await tester.tap(find.text('Ada is sharing · Show'));
      await tester.pumpAndSettle();
      expectPresenter('ada#1');
    });

    testWidgets('a share takes the stage from the gallery, and its end gives the gallery back', (tester) async {
      await pump(tester, view([me, person('ben#1'), person('ada#1', name: 'Ada')]));
      await tester.tap(find.byTooltip('Grid view'));
      await tester.pumpAndSettle();
      await now(tester, view([me, person('ben#1'), presenter('ada#1')]));
      expectPresenter('ada#1');
      await now(tester, view([me, person('ben#1'), person('ada#1', name: 'Ada')]));
      expect(find.byType(GridView), findsOneWidget);
    });

    testWidgets('and the speaker view, after a share from the speaker view', (tester) async {
      await pump(tester, view([me, person('ben#1', speaking: true), presenter('ada#1')]));
      await now(tester, view([me, person('ben#1', speaking: true), person('ada#1', name: 'Ada')]));
      expect(shown('focus:ben#1'), findsOneWidget);
    });

    test('left for the gallery: the same share dropping and coming back is not news, another one is', () {
      final t = DateTime(2026, 12, 29, 10);
      final sharing = view([me, presenter('ada#1')]), quiet = view([me]);
      final m = StageMemory()..follow(sharing, now: t);
      m.choose(RoomLayout.grid);
      m.follow(quiet, now: t);
      m.follow(sharing, now: t.add(const Duration(seconds: 5)));
      expect(m.layout, RoomLayout.grid);
      m.follow(quiet, now: t);
      m.follow(view([me, presenter('ben#1')]), now: t.add(const Duration(seconds: 5)));
      expect(m.layout, RoomLayout.speaker);
    });

    testWidgets('the choice outlives the stage (Picture in Picture, a rejoin)', (tester) async {
      await pump(tester, view([me, presenter('ada#1')]));
      memory.presenter = PresenterLayout.floating;
      await tester.pumpWidget(const SizedBox());
      expect(ShownTiles.instance.presenters, isEmpty);
      await pump(tester, view([me, presenter('ada#1')]));
      expect(memory.presenter, PresenterLayout.floating);
      expect(find.byKey(const ValueKey('face-resize')), findsOneWidget);
    });
  });

  group('two shares', () {
    final early = presenter('zed#1', name: 'Zed', joinedAt: 1);
    final late_ = presenter('ada#1', joinedAt: 2);

    test('the same first one on every screen: staff, then who came in first, then by id', () {
      final host = presenter('mo#1', name: 'Mo', role: 'host', joinedAt: 9);
      for (final order in [[late_, early, host], [host, early, late_], [early, host, late_]]) {
        expect([for (final p in view(order).sharers) p.id], ['mo#1', 'zed#1', 'ada#1']);
      }
    });

    testWidgets('one is shown with its own face; the viewer switches, and it stays', (tester) async {
      await pump(tester, view([me, late_, early]));
      expect(inShare('zed#1 screen'), findsOneWidget);
      expect(inFace('zed#1 face'), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('watch:ada#1')));
      await tester.pumpAndSettle();
      expect(inShare('ada#1 screen'), findsOneWidget);
      expect(inFace('ada#1 face'), findsOneWidget);
      expect(ShownTiles.instance.presenters, {'ada#1'});
      await now(tester, view([early, person('ben#1', speaking: true), late_, me]));
      expect(inShare('ada#1 screen'), findsOneWidget);
      // It ends: the other one, not nothing.
      await now(tester, view([early, person('ada#1', name: 'Ada'), me]));
      expectPresenter('zed#1');
    });

    testWidgets('a second share does not take the first one away', (tester) async {
      await pump(tester, view([me, late_]));
      await now(tester, view([me, early, late_]));
      expect(inShare('ada#1 screen'), findsOneWidget);
    });
  });

  group('for the person sharing', () {
    final mine = presenter('me', name: 'Victor', isMe: true);

    testWidgets('the bar: stop, camera and microphone, also in the clean view', (tester) async {
      await pump(tester, view([mine, person('ben#1')], sharing: true, cameraOn: true), on: const Size(320, 568));
      final bar = find.byKey(const ValueKey('presenter-bar'));
      Finder inBar(Finder f) => find.descendant(of: bar, matching: f);
      expect(ShownTiles.instance.presenters, isEmpty, reason: 'my own camera is not received');
      await tester.tap(inBar(find.byTooltip('Turn camera off')));
      await tester.tap(inBar(find.byTooltip('Turn microphone on')));
      await tester.tapAt(tester.getCenter(share));
      await tester.pumpAndSettle();
      await tester.tap(inBar(find.text('Stop')));
      expect(did, ['camera', 'mic', 'share']);
      expect(inBar(find.byTooltip('Video effects')), findsNothing, reason: 'nothing to open yet');
      await now(tester, view([me, person('ben#1')]));
      expect(bar, findsNothing);
    });

    Future<void> shareFromMore(WidgetTester tester) async {
      await tester.tap(find.text('More'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Share screen'));
      await tester.pumpAndSettle();
    }

    testWidgets('camera off: asked, and each answer does what it says; closing does nothing', (tester) async {
      await pump(tester, view([me, person('ben#1')]));
      await shareFromMore(tester);
      expect(did, isEmpty);
      await tester.tapAt(const Offset(10, 10));
      await tester.pumpAndSettle();
      expect(did, isEmpty);
      await shareFromMore(tester);
      await tester.tap(find.text('Share screen only'));
      await tester.pumpAndSettle();
      await shareFromMore(tester);
      await tester.tap(find.text('Turn on camera and share'));
      await tester.pumpAndSettle();
      expect(did, ['share', 'share with camera']);
    });

    testWidgets('camera on, or locked: no question', (tester) async {
      await pump(tester, view([me, person('ben#1')], cameraOn: true));
      await shareFromMore(tester);
      await now(tester, view([me, person('ben#1')], camLocked: true));
      await shareFromMore(tester);
      expect(find.text('Turn on camera and share'), findsNothing);
      expect(did, ['share', 'share']);
    });
  });

  testWidgets('large text on a small phone does not overflow', (tester) async {
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    final mine = presenter('me', name: 'Victor', isMe: true);
    for (final on in const [Size(320, 568), Size(568, 320)]) {
      for (final layout in PresenterLayout.values) {
        memory = StageMemory()..presenter = layout;
        await pump(tester, view([mine, presenter('ada#1', name: 'Adaeze Chukwuemeka-Williams'), person('ben#1')], sharing: true),
            on: on, effects: true);
      }
    }
  });
}
