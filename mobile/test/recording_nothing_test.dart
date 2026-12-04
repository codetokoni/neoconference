import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:neoconference/src/core/api_client.dart';
import 'package:neoconference/src/room/room_controller.dart';

/// LiveKit's recorder only begins once someone sends sound or video; stopped
/// before that, no file is written. The server says so at Record ("notice")
/// and at Stop ("nothingRecorded"), and the app shows the server's words
/// instead of "Recording started." / "Recording stopped." alone.
void main() {
  // A meeting controller starts LiveKit's device list, which asks WebRTC.
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('FlutterWebRTC.Method'),
      (call) async => call.method == 'getSources' ? {'sources': <Object>[]} : null,
    );
  });

  const yet = 'No one has a mic or camera on yet, so nothing is being recorded until someone turns one on.';
  const nothing = 'Nothing was recorded: no one had a mic or camera on while it ran.';

  RoomController controller({required Map<String, Object?> start, required Map<String, Object?> stop}) => RoomController(
        api: ApiClient(
          token: () async => 'jwt',
          http_: MockClient((req) async {
            final body = req.url.path.endsWith('/egress/start') ? start : stop;
            return http.Response(jsonEncode(body), 200);
          }),
        ),
        slug: 'quiet-room',
      );

  test('Record with nobody sending sound or video says nothing is being recorded yet', () async {
    final c = controller(
      start: {'egressId': 'EG_1', 'audioEgressId': 'EG_2', 'filepath': 'recordings/u/quiet-room/x.mp4', 'notice': yet},
      stop: {'ok': true, 'nothingRecorded': true, 'message': nothing, 'downloadUrl': null},
    );
    await c.toggleRecording();
    expect(c.state.message, 'Recording started. $yet');
    expect(c.state.recordingEgressId, 'EG_1');
    await c.toggleRecording();
    expect(c.state.message, nothing);
    expect(c.state.recordingEgressId, isNull);
    c.dispose();
  });

  test('a recording that ran starts and stops as before; a warning and a notice both show', () async {
    var c = controller(
      start: {'egressId': 'EG_3', 'filepath': 'recordings/u/quiet-room/y.mp4'},
      stop: {'ok': true, 'downloadUrl': 'https://r2.test/y.mp4'},
    );
    await c.toggleRecording();
    expect(c.state.message, 'Recording started.');
    await c.toggleRecording();
    expect(c.state.message, 'Recording stopped. It will appear on the event page.');
    c.dispose();

    c = controller(start: {'egressId': 'EG_4', 'warning': '1 hour left this month.', 'notice': yet}, stop: {'ok': true});
    await c.toggleRecording();
    expect(c.state.message, 'Recording started. 1 hour left this month. $yet');
    c.dispose();
  });
}
