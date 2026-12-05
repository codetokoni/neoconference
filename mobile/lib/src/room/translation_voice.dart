import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import '../events/languages.dart';

/// Whether a translated caption should be read aloud.
///
/// Not while this device's own microphone is open: the phone's speaker
/// would be picked up by it, transcribed, translated and read out again —
/// the web's LiveTranslation stays silent for the same reason. And never
/// this device's own words, which the person already knows.
bool shouldSpeakTranslation({
  required bool speakOn,
  required bool micOn,
  required bool fromMe,
}) =>
    speakOn && !micOn && !fromMe;

/// The language a caption was spoken in, as the short code the server
/// takes ("en" from "en-US"); null when the caption does not say.
String? captionLanguage(String raw) {
  final short = raw.split('-').first.trim().toLowerCase();
  return RegExp(r'^[a-z]{2,3}$').hasMatch(short) ? short : null;
}

/// Whether a caption needs translating into [target]: not one already
/// spoken in it (the web's LiveTranslation skips those too).
bool needsTranslation(String? source, String target) => source != target.toLowerCase();

/// The translation languages this phone can read aloud, by our code; null
/// when there is no native side to ask (a test). The voices are the phone's
/// own speech engine's, so the answer differs from phone to phone: Google's
/// has none for Igbo, Hausa or Yoruba. Asked once and kept.
Future<Set<String>?> phoneVoices({MethodChannel? channel}) =>
    channel == null ? (_phoneVoices ??= _askPhoneVoices(_voiceChannel)) : _askPhoneVoices(channel);

const _voiceChannel = MethodChannel('app.neoconference/voice');
Future<Set<String>?>? _phoneVoices;

Future<Set<String>?> _askPhoneVoices(MethodChannel channel) async {
  final byLocale = <String, String>{
    for (final l in translationLanguages) speechLocale(l.code): l.code,
  };
  try {
    final answer = await channel.invokeListMethod<String>('speakable', {
      'languages': byLocale.keys.toList(),
    });
    if (answer == null) return null;
    final codes = {for (final locale in answer) ?byLocale[locale]};
    debugPrint('[translation-voice] this phone can speak ${codes.length} of '
        '${translationLanguages.length}: ${codes.toList()..sort()}');
    return codes;
  } on MissingPluginException {
    return null;
  } on PlatformException {
    return null;
  }
}

/// How loud the meeting's own voices play: a tenth while a spoken
/// translation is on, so the listener hears their language over them —
/// but only when the phone can speak it. Kept low for a language it has
/// no voice for (Igbo on build 3182), the meeting was a whisper and the
/// translation silence.
double originalVolumeFor({
  required bool translating,
  required bool speakOn,
  required bool phoneHasVoice,
}) =>
    translating && speakOn && phoneHasVoice ? 0.1 : 1.0;

/// Reads translated captions aloud, one after another, in the listener's
/// language — what the web does with speechSynthesis, so a phone hears the
/// meeting in its language rather than only reading it.
///
/// The speaking is Android's own text-to-speech on the call's audio path
/// (MeetingVoice.kt): at the call's volume and on its route. The first
/// version used the media stream, and on a phone whose media volume was at
/// 0 the translation showed and was never heard.
///
/// While it speaks, [duck] turns the meeting's own sound down (to 15%, as
/// on the web) so the translation is heard over it; it is turned back up
/// once nothing is left to say.
///
/// Where the server has the sentence in a human voice — the speaker's own
/// cloned voice, or a natural one the meeting's owner has switched on —
/// [clips] fetches it and it is played instead, on the same call path; the
/// phone's own voice reads anything it has no clip for.
class TranslationVoice {
  TranslationVoice({required this.duck, this.clips, MethodChannel? channel})
      : _channel = channel ?? const MethodChannel('app.neoconference/voice');

  final Future<void> Function(bool ducked) duck;
  final VoiceClipFetch? clips;
  final MethodChannel _channel;

  Future<void> _chain = Future.value();
  int _queued = 0;
  bool _disposed = false;

  /// How many have been spoken, for logs.
  int spoken = 0;

  /// Of those, how many in a server-made (human) voice.
  int voiced = 0;

  /// Queues [text] to be read in [languageCode]; [speaker] (their meeting
  /// identity) is whose words they are, for a voice of their own.
  void speak(String text, String languageCode, {String? speaker}) {
    if (_disposed || text.trim().isEmpty) return;
    // Asked for now, so it is ready by the time its turn comes.
    final fetch = clips;
    final clip = fetch != null && speaker != null && speaker.isNotEmpty
        ? _quietly(() => fetch(text, languageCode, speaker))
        : Future<Uint8List?>.value(null);
    _queued++;
    _chain = _chain.then((_) => _say(text, languageCode, clip)).catchError((Object e) {
      debugPrint('[translation-voice] failed: $e');
    });
  }

  Future<void> _say(String text, String languageCode, Future<Uint8List?> clip) async {
    try {
      if (_disposed) return;
      if (_queued == 1) await duck(true);
      final bytes = await clip;
      if (_disposed) return;
      if (bytes != null && bytes.isNotEmpty && await _play(bytes)) {
        spoken++;
        voiced++;
        debugPrint('[translation-voice] played a ${bytes.length}-byte clip in $languageCode (#$spoken, $voiced voiced)');
        return;
      }
      final result = await _channel.invokeMapMethod<String, dynamic>('speak', {
        'text': text,
        'language': speechLocale(languageCode),
      });
      final status = result?['status'];
      if (status == 'done') {
        spoken++;
        debugPrint('[translation-voice] spoke ${text.length} chars in $languageCode (#$spoken)');
      } else {
        debugPrint('[translation-voice] $status: ${result?['message']}');
      }
    } on MissingPluginException {
      // No native side (a test, or a platform without it): text only.
    } finally {
      _queued--;
      if (_queued == 0 && !_disposed) await duck(false);
    }
  }

  /// The clip, or null when fetching it failed: the phone's voice reads it.
  static Future<Uint8List?> _quietly(Future<Uint8List?> Function() fetch) async {
    try {
      return await fetch();
    } catch (e) {
      debugPrint('[translation-voice] no clip: $e');
      return null;
    }
  }

  /// Plays a clip on the call's audio path. True once it has played — or
  /// was stopped, which must not then be read out again by the phone.
  Future<bool> _play(Uint8List bytes) async {
    try {
      final result = await _channel.invokeMapMethod<String, dynamic>('play', {'bytes': bytes});
      final status = result?['status'];
      if (status == 'done' || status == 'stopped') return true;
      debugPrint('[translation-voice] clip $status: ${result?['message']}');
    } on MissingPluginException {
      // No native player: the phone's voice reads it.
    } on PlatformException catch (e) {
      debugPrint('[translation-voice] clip failed: ${e.message}');
    }
    return false;
  }

  /// Whether this phone can speak [languageCode] at all. Google's engine
  /// has no Igbo, Hausa or Yoruba voice, and none to download; on build
  /// 3182 an Igbo listener got captions and silence with no word why.
  /// True when there is no native side to ask (a test).
  Future<bool> canSpeak(String languageCode) async {
    try {
      final ok = await _channel.invokeMethod<bool>('canSpeak', {
        'language': speechLocale(languageCode),
      });
      return ok ?? true;
    } on MissingPluginException {
      return true;
    } on PlatformException {
      return true;
    }
  }

  /// Stops speaking and forgets what was queued.
  Future<void> stop() async {
    _queued = 0;
    _chain = Future.value();
    try {
      await _channel.invokeMethod('stop');
    } on MissingPluginException {
      // Nothing was speaking.
    }
    await duck(false);
  }

  Future<void> dispose() async {
    _disposed = true;
    try {
      await _channel.invokeMethod('stop');
    } on MissingPluginException {
      // Nothing was speaking.
    }
  }
}

/// A translated sentence as MP3 in a voice the server has for its speaker,
/// or null to read it with the phone's own voice.
typedef VoiceClipFetch = Future<Uint8List?> Function(String text, String languageCode, String speaker);

/// What /api/voice/speak answered: its status, why there is no clip
/// (X-Voice-Status), and the clip.
typedef VoiceClipAnswer = ({int status, String? why, Uint8List bytes});

/// Asks the server for each sentence in a human voice, as the web room does
/// (LiveTranslation.tsx): the speaker's own cloned voice, or a natural one
/// where the meeting's owner has it. Remembers what will not change, so those
/// sentences go straight to the phone's voice without asking again: a speaker
/// with no voice, a language with none, and a meeting with none at all (past
/// its daily cap, or no voices set up).
class VoiceClips {
  VoiceClips(this._ask);

  /// Posts `{identity, lang, text}` to /api/voice/speak for this meeting.
  final Future<VoiceClipAnswer> Function(Map<String, String> body) _ask;

  final _noVoice = <String>{};
  final _noLanguage = <String>{};
  bool _none = false;

  Future<Uint8List?> fetch(String text, String languageCode, String speaker) async {
    if (_none || _noVoice.contains(speaker) || _noLanguage.contains(languageCode)) return null;
    final VoiceClipAnswer a;
    try {
      a = await _ask({'identity': speaker, 'lang': languageCode, 'text': text});
    } catch (e) {
      debugPrint('[translation-voice] no clip: $e');
      return null;
    }
    if (a.status == 200 && a.bytes.isNotEmpty) return a.bytes;
    switch (a.why) {
      case 'no_voice':
        _noVoice.add(speaker);
      case 'language':
        _noLanguage.add(languageCode);
      case 'capped' || 'not_configured':
        _none = true;
    }
    if (a.status == 401 || a.status == 403) _none = true;
    return null;
  }
}
