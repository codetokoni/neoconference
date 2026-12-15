import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:neoconference/src/room/join_report.dart';

void main() {
  group('JoinReport', () {
    late List<Map<String, Object?>> sent;

    JoinReport make(FakeAsync async, {int people = 3, int tracks = 2}) {
      sent = [];
      return JoinReport(
        slug: 'saregionalmeeting',
        rejoin: false,
        send: (r) async => sent.add(r),
        counts: () => (people: people, tracks: tracks),
        clock: () => async.elapsed.inMilliseconds,
        watchFrames: false,
      )..start();
    }

    test('times each step from the ask to join, and sends once', () {
      fakeAsync((async) {
        final r = make(async);
        async.elapse(const Duration(milliseconds: 600));
        r.step('token');
        async.elapse(const Duration(milliseconds: 1500));
        r.connected(people: 611, selective: true);
        async.elapse(const Duration(milliseconds: 400));
        r.step('defaults');
        r.step('defaults'); // the first time counts
        async.elapse(const Duration(seconds: 19));
        r.event('reconnecting');
        async.elapse(const Duration(seconds: 2));
        r.finish('disconnected:connectionTimeout');
        r.finish('left');
        async.flushMicrotasks();

        expect(sent, hasLength(1));
        final s = sent.single;
        expect(s['outcome'], 'disconnected:connectionTimeout');
        expect(s['steps'], {'token': 600, 'connected': 2100, 'defaults': 2500});
        expect(s['peopleAtJoin'], 611);
        expect(s['peopleAtEnd'], 3);
        expect(s['tracksAtEnd'], 2);
        expect(s['selective'], true);
        expect(s['durationMs'], 23500);
        expect(s['events'], [
          [2100, 'connected'],
          [21500, 'reconnecting'],
        ]);
        expect(s['stalls'], isEmpty);
        expect(r.finished, isTrue);
      });
    });

    test('a stalled event loop is measured: when it began and how long', () {
      fakeAsync((async) {
        final r = make(async);
        async.elapse(const Duration(seconds: 6));
        // The isolate is busy for 14.8 s: no timer runs meanwhile.
        async.elapseBlocking(const Duration(milliseconds: 14800));
        async.elapse(const Duration(seconds: 1));
        r.finish('disconnected:connectionTimeout');
        async.flushMicrotasks();

        final s = sent.single;
        expect(s['maxLagMs'], greaterThanOrEqualTo(14500));
        expect(s['maxLagAtMs'], inInclusiveRange(5750, 6000));
        final stalls = s['stalls'] as List;
        expect(stalls, hasLength(1));
        expect((stalls.single as List)[1], greaterThanOrEqualTo(14500));
      });
    });

    test('a loop that keeps up reports no stall', () {
      fakeAsync((async) {
        final r = make(async);
        async.elapse(const Duration(seconds: 30));
        r.finish('left');
        async.flushMicrotasks();
        expect(sent.single['maxLagMs'], lessThan(JoinReport.stallMs));
        expect(sent.single['stalls'], isEmpty);
      });
    });

    test('still in after two minutes: "stayed", and nothing more is sent', () {
      fakeAsync((async) {
        final r = make(async);
        r.connected(people: 10, selective: false);
        async.elapse(const Duration(minutes: 2, seconds: 1));
        expect(sent.single['outcome'], 'stayed');
        r.finish('disconnected:connectionTimeout');
        async.flushMicrotasks();
        expect(sent, hasLength(1));
        expect(async.pendingTimers, isEmpty);
      });
    });

    test('long frames are counted', () {
      fakeAsync((async) {
        final r = make(async);
        r.frame(16);
        r.frame(900);
        r.frame(15020);
        r.finish('left');
        async.flushMicrotasks();
        expect(sent.single['maxFrameMs'], 15020);
        expect(sent.single['longFrames'], 2);
      });
    });

    test('events stop at the cap', () {
      fakeAsync((async) {
        final r = make(async);
        for (var i = 0; i < 100; i++) {
          r.event('e$i');
        }
        r.finish('left');
        async.flushMicrotasks();
        expect(sent.single['events'] as List, hasLength(JoinReport.maxEvents));
      });
    });

    test('a failed send is swallowed', () {
      fakeAsync((async) {
        final r = JoinReport(
          slug: 's',
          rejoin: true,
          send: (_) async => throw Exception('offline'),
          clock: () => async.elapsed.inMilliseconds,
          watchFrames: false,
        )..start();
        r.finish('left');
        async.flushMicrotasks();
        expect(r.finished, isTrue);
        expect(async.pendingTimers, isEmpty);
      });
    });
  });
}
