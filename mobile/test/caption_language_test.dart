import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:neoconference/src/core/api_client.dart';
import 'package:neoconference/src/room/room_controller.dart';
import 'package:neoconference/src/room/translation_voice.dart';

/// The caption's language goes with it to be translated.
///
/// Every caption says which language it was spoken in. The web sent it;
/// the app did not, so Neo Translate had to guess, and for a short sentence
/// it could not ("We couldn't tell which language your text is in") and
/// DeepL translated it instead.
class _Room extends RoomController {
  _Room(ApiClient api, RoomState initial) : super(api: api, slug: 'victor4christ') {
    state = initial;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('FlutterWebRTC.Method'),
      (call) async => call.method == 'getSources' ? {'sources': <Object>[]} : null,
    );
    // The controller's LiveKit room listens for device changes. With no
    // native side that listen fails some time later, and the failure lands
    // on whichever test is running then (it failed one here on CI).
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockStreamHandler(
      const EventChannel('FlutterWebRTC.Event'),
      MockStreamHandler.inline(onListen: (_, _) {}),
    );
  });

  group('the language a caption says it is in', () {
    test('the short code the server takes', () {
      expect(captionLanguage('en-US'), 'en');
      expect(captionLanguage('fr'), 'fr');
      expect(captionLanguage(' PT-br '), 'pt');
      expect(captionLanguage('fil'), 'fil');
    });
    test('nothing when it does not say, or says something else', () {
      expect(captionLanguage(''), isNull);
      expect(captionLanguage('multi'), isNull);
      expect(captionLanguage('e'), isNull);
    });
    test('one already in the chosen language is not translated', () {
      expect(needsTranslation('fr', 'fr'), isFalse);
      expect(needsTranslation('fr', 'FR'), isFalse);
      expect(needsTranslation('en', 'fr'), isTrue);
      expect(needsTranslation(null, 'fr'), isTrue);
      // Simplified to Traditional Chinese is a real translation.
      expect(needsTranslation('zh', 'zh-hant'), isTrue);
    });
  });

  group('a caption arriving while a language is chosen', () {
    late List<Map<String, dynamic>> sent;
    late _Room room;

    ApiClient api() => ApiClient(
          token: () async => 'jwt',
          http_: MockClient((req) async {
            if (req.url.path == '/api/translate') sent.add(jsonDecode(req.body) as Map<String, dynamic>);
            return http.Response(jsonEncode({'translated': 'Dieu est bon.', 'engine': 'neo'}), 200);
          }),
        );

    setUp(() {
      sent = [];
    });
    tearDown(() => room.dispose());

    Future<void> settle() => Future<void>.delayed(const Duration(milliseconds: 20));

    testWidgets('is sent with the language it was spoken in', (tester) async {
      await tester.runAsync(() async {
        room = _Room(api(), const RoomState(translateTo: 'fr'));
        room.receiveCaption('God is good.', language: 'en-US', speaker: 'user_1#a');
        await settle();
      });
      expect(sent, hasLength(1));
      expect(sent.single['text'], 'God is good.');
      expect(sent.single['targetLang'], 'fr');
      expect(sent.single['sourceLang'], 'en');
      expect(sent.single['room'], 'victor4christ');
      expect(room.state.translatedCaption, 'Dieu est bon.');
    });

    testWidgets('one that does not say its language is still translated, without one', (tester) async {
      await tester.runAsync(() async {
        room = _Room(api(), const RoomState(translateTo: 'fr'));
        room.receiveCaption('God is good.');
        await settle();
      });
      expect(sent, hasLength(1));
      expect(sent.single.containsKey('sourceLang'), isFalse);
    });

    testWidgets('one already in the chosen language is shown as it is', (tester) async {
      await tester.runAsync(() async {
        room = _Room(api(), const RoomState(translateTo: 'fr'));
        room.receiveCaption('Dieu est bon.', language: 'fr');
        await settle();
      });
      expect(sent, isEmpty);
      expect(room.state.caption, 'Dieu est bon.');
      expect(room.state.translatedCaption, isNull);
    });

    testWidgets('choosing a language translates the caption on screen, with its language', (tester) async {
      await tester.runAsync(() async {
        room = _Room(api(), const RoomState());
        room.receiveCaption('God is good.', language: 'en');
        await settle();
        expect(sent, isEmpty);
        room.setTranslation('fr');
        await settle();
      });
      expect(sent, hasLength(1));
      expect(sent.single['sourceLang'], 'en');
    });

    testWidgets('choosing the language the caption on screen is in asks for nothing', (tester) async {
      await tester.runAsync(() async {
        room = _Room(api(), const RoomState());
        room.receiveCaption('Dieu est bon.', language: 'fr');
        await settle();
        room.setTranslation('fr');
        await settle();
      });
      expect(sent, isEmpty);
    });
  });
}
