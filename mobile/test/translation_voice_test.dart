import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:neoconference/src/events/languages.dart';
import 'package:neoconference/src/room/translation_voice.dart';

/// Hearing a meeting in your language on the phone.
///
/// The phone only showed translated captions; the web read them aloud.
void main() {
  group('when a translation is read aloud', () {
    test('someone else speaking, your mic off: read it', () {
      expect(shouldSpeakTranslation(speakOn: true, micOn: false, fromMe: false), isTrue);
    });

    test('not while your microphone is on — it would hear itself and loop', () {
      expect(shouldSpeakTranslation(speakOn: true, micOn: true, fromMe: false), isFalse);
    });

    test('never your own words', () {
      expect(shouldSpeakTranslation(speakOn: true, micOn: false, fromMe: true), isFalse);
    });

    test('not when reading aloud is switched off', () {
      expect(shouldSpeakTranslation(speakOn: false, micOn: false, fromMe: false), isFalse);
    });
  });

  group('languages offered for translation', () {
    test('every DeepL target, once each, Hindi and Arabic included', () {
      final codes = translationLanguages.map((l) => l.code).toList();
      // The server's list (src/lib/translationLanguages.ts) has the same rows.
      expect(codes.length, greaterThanOrEqualTo(110));
      expect(codes.toSet().length, codes.length);
      expect(codes, containsAll(['en', 'es', 'fr', 'de', 'pt', 'zh', 'hi', 'ar', 'sw', 'ha', 'ig', 'pt-br', 'zh-hant']));
      for (final code in codes) {
        // What the server's create route accepts as a meeting language.
        expect(RegExp(r'^[a-z]{2,3}(-[a-z0-9]{2,8})?$').hasMatch(code), isTrue, reason: code);
      }
    });

    test('the popular picks are all real languages', () {
      expect(meetingLanguages.length, greaterThanOrEqualTo(15));
      for (final l in meetingLanguages) {
        expect(languageFor(l.code), same(l));
      }
      expect(languageFor('en-GB')?.code, 'en');
      expect(languageFor('xx'), isNull);
    });

    test('each is read in a proper locale where phones have one', () {
      expect(speechLocale('es'), 'es-ES');
      expect(speechLocale('zh'), 'zh-CN');
      expect(speechLocale('pt-br'), 'pt-BR');
      // The long tail is the language itself; Android finds its voice.
      expect(speechLocale('sw'), 'sw');
    });

    test('search finds a language by either name', () {
      final sw = languageFor('sw')!;
      expect(sw.matches('swa'), isTrue);
      expect(sw.matches('Kiswahili'), isTrue);
      expect(sw.matches('french'), isFalse);
    });
  });

  noVoiceTests();
  phoneVoicesTests();
  voiceClipTests();
}

/// On build 3182 an Igbo listener got captions, silence, and the meeting
/// turned down to a tenth: the phone has no Igbo voice ("language ig not
/// installed" in the log) and nothing said so.
void noVoiceTests() {
  group('a language this phone cannot speak', () {
    test('keeps the meeting at full volume', () {
      expect(originalVolumeFor(translating: true, speakOn: true, phoneHasVoice: true), 0.1);
      expect(originalVolumeFor(translating: true, speakOn: true, phoneHasVoice: false), 1.0);
      expect(originalVolumeFor(translating: true, speakOn: false, phoneHasVoice: true), 1.0);
      expect(originalVolumeFor(translating: false, speakOn: true, phoneHasVoice: true), 1.0);
    });

    test('is asked of the phone in its speech locale', () async {
      TestWidgetsFlutterBinding.ensureInitialized();
      const channel = MethodChannel('test/voice');
      final asked = <Object?>[];
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
        asked.add(call.arguments);
        return (call.arguments as Map)['language'] != 'ig';
      });
      final voice = TranslationVoice(duck: (_) async {}, channel: channel);

      expect(await voice.canSpeak('ig'), isFalse);
      expect(await voice.canSpeak('es'), isTrue);
      expect(asked, [
        {'language': 'ig'},
        {'language': 'es-ES'},
      ]);
    });
  });
}

/// Which languages a phone can read aloud is asked once, in its speech
/// locales, and answered in our codes — what the language lists mark.
void phoneVoicesTests() {
  test('the phone is asked in speech locales and answers in our codes', () async {
    TestWidgetsFlutterBinding.ensureInitialized();
    const channel = MethodChannel('test/voices');
    List<Object?>? asked;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
      asked = (call.arguments as Map)['languages'] as List<Object?>;
      // A phone with Spanish, Brazilian Portuguese and Swahili voices.
      return ['es-ES', 'pt-BR', 'sw'];
    });

    final voices = await phoneVoices(channel: channel);

    expect(asked, hasLength(translationLanguages.length));
    expect(asked, containsAll(['es-ES', 'pt-BR', 'ig', 'sw']));
    expect(voices, {'es', 'pt-br', 'sw'});
  });

  test('no native side means unknown, not "none"', () async {
    TestWidgetsFlutterBinding.ensureInitialized();
    expect(await phoneVoices(channel: const MethodChannel('test/absent')), isNull);
  });
}

/// A sentence in a human voice — the speaker's own, or a natural one the
/// meeting's owner has — played from the server's clip, as the web room
/// does, and the phone's own voice for anything without one.
void voiceClipTests() {
  final mp3 = Uint8List.fromList([0x49, 0x44, 0x33, 1]);

  group('asking the server for a clip', () {
    late List<Map<String, String>> asked;
    late VoiceClipAnswer Function(Map<String, String>) answer;
    late VoiceClips clips;
    setUp(() {
      asked = [];
      answer = (_) => (status: 200, why: 'made', bytes: mp3);
      clips = VoiceClips((body) async {
        asked.add(body);
        return answer(body);
      });
    });

    test('a clip comes back as its bytes, asked by speaker, language and words', () async {
      expect(await clips.fetch('Bonjour.', 'fr', 'user_a#1'), mp3);
      expect(asked.single, {'identity': 'user_a#1', 'lang': 'fr', 'text': 'Bonjour.'});
    });

    test('a speaker with no voice is not asked about again; others still are', () async {
      answer = (b) => b['identity'] == 'user_a#1' ? (status: 204, why: 'no_voice', bytes: Uint8List(0)) : (status: 200, why: 'made', bytes: mp3);
      expect(await clips.fetch('Un.', 'fr', 'user_a#1'), isNull);
      expect(await clips.fetch('Deux.', 'fr', 'user_a#1'), isNull);
      expect(await clips.fetch('Trois.', 'fr', 'user_b#1'), mp3);
      expect(asked.map((b) => b['text']), ['Un.', 'Trois.']);
    });

    test('a language with no voice is not asked about again; others still are', () async {
      answer = (b) => b['lang'] == 'sw' ? (status: 204, why: 'language', bytes: Uint8List(0)) : (status: 200, why: 'made', bytes: mp3);
      expect(await clips.fetch('Habari.', 'sw', 'user_a#1'), isNull);
      expect(await clips.fetch('Karibu.', 'sw', 'user_b#1'), isNull);
      expect(await clips.fetch('Hola.', 'es', 'user_a#1'), mp3);
      expect(asked.map((b) => b['text']), ['Habari.', 'Hola.']);
    });

    for (final why in ['capped', 'not_configured']) {
      test('$why: the meeting has none, so nothing more is asked', () async {
        answer = (_) => (status: 204, why: why, bytes: Uint8List(0));
        expect(await clips.fetch('Un.', 'fr', 'user_a#1'), isNull);
        expect(await clips.fetch('Deux.', 'es', 'user_b#1'), isNull);
        expect(asked, hasLength(1));
      });
    }

    test('signed out: nothing more is asked', () async {
      answer = (_) => (status: 401, why: null, bytes: Uint8List(0));
      await clips.fetch('Un.', 'fr', 'user_a#1');
      await clips.fetch('Deux.', 'fr', 'user_b#1');
      expect(asked, hasLength(1));
    });

    test('a refusal with a body (429 rate_limited) is not taken for a clip', () async {
      answer = (_) => (status: 429, why: null, bytes: Uint8List.fromList('{"error":"rate_limited"}'.codeUnits));
      expect(await clips.fetch('Un.', 'fr', 'user_a#1'), isNull);
    });

    test('a failure (or a network error) is for that sentence only', () async {
      answer = (_) => (status: 204, why: 'failed', bytes: Uint8List(0));
      expect(await clips.fetch('Un.', 'fr', 'user_a#1'), isNull);
      answer = (_) => throw Exception('offline');
      expect(await clips.fetch('Deux.', 'fr', 'user_a#1'), isNull);
      answer = (_) => (status: 200, why: 'made', bytes: mp3);
      expect(await clips.fetch('Trois.', 'fr', 'user_a#1'), mp3);
      expect(asked, hasLength(3));
    });
  });

  group('reading a translation aloud with clips', () {
    const channel = MethodChannel('test/voice-clips');
    late List<MethodCall> calls;
    late String playAnswer;
    setUp(() {
      TestWidgetsFlutterBinding.ensureInitialized();
      calls = [];
      playAnswer = 'done';
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
        calls.add(call);
        if (call.method == 'play') return {'status': playAnswer};
        if (call.method == 'speak') return {'status': 'done'};
        return null;
      });
    });

    Future<void> settle(TranslationVoice v) async {
      for (var i = 0; i < 20; i++) {
        await Future<void>.delayed(Duration.zero);
      }
    }

    test('a clip is played on the call path, and the phone does not read it too', () async {
      final v = TranslationVoice(duck: (_) async {}, channel: channel, clips: (t, l, s) async => mp3);
      v.speak('Bonjour.', 'fr', speaker: 'user_a#1');
      await settle(v);
      expect(calls.map((c) => c.method), ['play']);
      expect((calls.single.arguments as Map)['bytes'], mp3);
      expect([v.spoken, v.voiced], [1, 1]);
    });

    test('no clip: the phone reads it', () async {
      final v = TranslationVoice(duck: (_) async {}, channel: channel, clips: (t, l, s) async => null);
      v.speak('Bonjour.', 'fr', speaker: 'user_a#1');
      await settle(v);
      expect(calls.map((c) => c.method), ['speak']);
      expect([v.spoken, v.voiced], [1, 0]);
    });

    test('a clip that will not play: the phone reads it instead', () async {
      playAnswer = 'error';
      final v = TranslationVoice(duck: (_) async {}, channel: channel, clips: (t, l, s) async => mp3);
      v.speak('Bonjour.', 'fr', speaker: 'user_a#1');
      await settle(v);
      expect(calls.map((c) => c.method), ['play', 'speak']);
    });

    test('a clip stopped part-way is not then read out again', () async {
      playAnswer = 'stopped';
      final v = TranslationVoice(duck: (_) async {}, channel: channel, clips: (t, l, s) async => mp3);
      v.speak('Bonjour.', 'fr', speaker: 'user_a#1');
      await settle(v);
      expect(calls.map((c) => c.method), ['play']);
    });

    test('a clip fetch that fails: the phone reads it', () async {
      final v = TranslationVoice(duck: (_) async {}, channel: channel, clips: (t, l, s) async => throw Exception('offline'));
      v.speak('Bonjour.', 'fr', speaker: 'user_a#1');
      await settle(v);
      expect(calls.map((c) => c.method), ['speak']);
    });

    test('sentences play in the order they were said, each asked for at once', () async {
      final asked = <String>[];
      final slow = Completer<Uint8List?>();
      final v = TranslationVoice(
        duck: (_) async {},
        channel: channel,
        clips: (t, l, s) {
          asked.add(t);
          return t == 'Un.' ? slow.future : Future.value(Uint8List.fromList([2]));
        },
      );
      v.speak('Un.', 'fr', speaker: 'user_a#1');
      v.speak('Deux.', 'fr', speaker: 'user_a#1');
      await settle(v);
      expect(asked, ['Un.', 'Deux.']);
      expect(calls, isEmpty);
      slow.complete(Uint8List.fromList([1]));
      await settle(v);
      expect(calls.map((c) => (c.arguments as Map)['bytes']), [
        [1],
        [2],
      ]);
    });

    test('without a speaker or a fetcher, it is the phone voice as before', () async {
      final v = TranslationVoice(duck: (_) async {}, channel: channel);
      v.speak('Bonjour.', 'fr', speaker: 'user_a#1');
      final w = TranslationVoice(duck: (_) async {}, channel: channel, clips: (t, l, s) async => mp3);
      w.speak('Salut.', 'fr');
      await settle(v);
      expect(calls.map((c) => c.method), ['speak', 'speak']);
    });
  });
}
