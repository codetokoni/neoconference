// The Android app used to close while joining a busy meeting, inside
// flutter_webrtc (see third_party/flutter_webrtc/LOCAL_CHANGES.md). Nothing in
// a Dart test can run that Java, so this holds the fix in place: the app must
// build with a flutter_webrtc that has it.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  late final Directory plugin;

  setUpAll(() {
    final configFile = File('.dart_tool/package_config.json').absolute;
    final config = jsonDecode(configFile.readAsStringSync()) as Map<String, dynamic>;
    final entry = (config['packages'] as List)
        .cast<Map<String, dynamic>>()
        .singleWhere((p) => p['name'] == 'flutter_webrtc');
    plugin = Directory.fromUri(configFile.uri.resolve('${entry['rootUri']}/'));
  });

  String java(String name) => File(
        '${plugin.path}/android/src/main/java/com/cloudwebrtc/webrtc/$name.java',
      ).readAsStringSync();

  test('a new stream never re-reads the shared stream list on WebRTC\'s thread', () {
    final source = java('PeerConnectionObserver');
    final start = source.indexOf('public void onAddTrack(RtpReceiver');
    final end = source.indexOf('public void onRemoveTrack(', start);
    expect(start, greaterThan(0));
    expect(end, greaterThan(start));
    final code = source
        .substring(start, end)
        .split('\n')
        .where((line) => !line.trimLeft().startsWith('//'))
        .join('\n');
    expect(code, isNot(contains('getTransceivers()')));
    expect(code, contains('trackTransceivers.remove(receiver.id())'));
    expect(source, contains('trackTransceivers.put(receiver.id(), transceiver)'));
  });

  test('an error in a WebRTC callback cannot close the app', () {
    expect(java('MethodCallHandlerImpl'), contains('new SafePeerConnectionObserver(observer)'));
    expect(java('SafePeerConnectionObserver'), contains('catch (Throwable'));
  });

  test('a crash inside native code is reported', () {
    expect(
      File('android/app/build.gradle.kts').readAsStringSync(),
      contains('implementation("com.google.firebase:firebase-crashlytics-ndk")'),
    );
  });
}
