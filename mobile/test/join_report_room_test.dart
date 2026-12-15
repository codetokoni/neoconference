import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:livekit_client/livekit_client.dart' show DisconnectReason, RoomDisconnectedEvent;
import 'package:neoconference/src/core/api_client.dart';
import 'package:neoconference/src/room/room_controller.dart';

/// The meeting screen's controller tells the server what each join saw
/// (join_report.dart), through POST /api/app/join-report: once per ask, with
/// how it ended.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('FlutterWebRTC.Method'),
      (call) async => call.method == 'getSources' ? {'sources': <Object>[]} : null,
    );
  });

  late List<Map<String, dynamic>> reports;

  ApiClient api({required http.Response Function() token}) => ApiClient(
        token: () async => 'jwt',
        http_: MockClient((req) async {
          switch (req.url.path) {
            case '/api/app/join-report':
              reports.add((jsonDecode(req.body) as Map).cast<String, dynamic>());
              return http.Response('{"ok":true}', 200);
            case '/api/livekit/capacity':
              return http.Response(jsonEncode({'full': false}), 200);
            case '/api/events/role':
              return http.Response(jsonEncode({'role': 'attendee'}), 200);
            case '/api/livekit/token':
              return token();
          }
          return http.Response('{}', 404);
        }),
      );

  Future<void> reported(int n) async {
    for (var i = 0; i < 100 && reports.length < n; i++) {
      await Future<void>.delayed(const Duration(milliseconds: 50));
    }
  }

  setUp(() => reports = []);

  test('let in, and the connection fails: one report, with the token step and the failure', () async {
    final c = RoomController(
      api: api(token: () => http.Response(jsonEncode({'token': 'lk', 'wsUrl': 'ws://127.0.0.1:9'}), 200)),
      slug: 'big',
    );
    await c.nameConfirmed();
    await reported(1);
    c.dispose();
    await Future<void>.delayed(const Duration(milliseconds: 200));
    expect(reports, hasLength(1), reason: 'closing the screen after does not send a second');
    final r = reports.single;
    expect(r['slug'], 'big');
    expect(r['outcome'], startsWith('failed:'));
    expect((r['steps'] as Map).containsKey('token'), isTrue);
    expect((r['steps'] as Map).containsKey('connected'), isFalse);
    expect(r['rejoin'], false);
  });

  test('refused outright (the meeting has ended): reported as refused', () async {
    final c = RoomController(
      api: api(token: () => http.Response(jsonEncode({'error': 'event_ended', 'message': 'This meeting has ended.'}), 410)),
      slug: 'over',
    );
    await c.nameConfirmed();
    await reported(1);
    c.dispose();
    expect(reports.single['outcome'], 'refused:event_ended');
  });

  test('dropped by LiveKit: the report says how, and only once', () async {
    final c = RoomController(
      api: api(token: () => http.Response(jsonEncode({'error': 'wait_for_host'}), 403)),
      slug: 'dropped',
    );
    await c.nameConfirmed();
    c.receiveDisconnect(RoomDisconnectedEvent(reason: DisconnectReason.stateMismatch));
    await reported(1);
    c.dispose();
    await Future<void>.delayed(const Duration(milliseconds: 200));
    expect(reports, hasLength(1));
    expect(reports.single['outcome'], 'disconnected:stateMismatch');
  });

  test('waiting for the host keeps the report open; closing the screen sends it, saying so', () async {
    final c = RoomController(
      api: api(token: () => http.Response(jsonEncode({'error': 'wait_for_host'}), 403)),
      slug: 'early',
    );
    await c.nameConfirmed();
    await Future<void>.delayed(const Duration(milliseconds: 300));
    expect(reports, isEmpty);
    c.dispose();
    await reported(1);
    final r = reports.single;
    expect(r['outcome'], 'closed');
    expect((r['events'] as List).map((e) => (e as List)[1]), contains('refused:wait_for_host'));
  });
}
