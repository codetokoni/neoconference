import 'dart:async';

import 'package:flutter/scheduler.dart';
import 'package:flutter/foundation.dart';

/// Where a finished report goes (POST /api/app/join-report). Never awaited
/// by anything the person did.
typedef JoinReportSink = Future<void> Function(Map<String, Object?> report);

/// How many people and received tracks there are as the report closes.
typedef JoinReportCounts = ({int? people, int? tracks}) Function();

/// What this phone saw on one meeting connection, told to the server once.
///
/// Why: in CE SA's meeting of 2026-12-14 two in three app visits ended about
/// 21 s after joining with LiveKit's CONNECTION_TIMEOUT, on every phone and
/// app version, while the browser's drops were spread out. LiveKit gives up
/// on a client about 15 s after its last ping, so the app went quiet about
/// 6 s in. The likeliest cause is this phone's own event loop stalling while
/// it takes in a room of hundreds (pings are sent from the same loop); the
/// other is a network that never carried the media. This records enough to
/// tell them apart: when each join step finished, every stall of the event
/// loop of a second or more, the longest frames, what LiveKit reported and
/// when, and whether the app went to the background.
///
/// One report per connection: sent when the connection ends, or after
/// [stayedAfter] connected ("stayed"), whichever comes first. A drop after
/// that is in the server's attendance journal already.
class JoinReport {
  JoinReport({
    required this.slug,
    required this.rejoin,
    required JoinReportSink send,
    JoinReportCounts? counts,
    int Function()? clock,
    this.tick = const Duration(milliseconds: 250),
    this.stayedAfter = const Duration(minutes: 2),
    bool watchFrames = true,
  })  : _send = send,
        _counts = counts,
        _clock = clock ?? (() => DateTime.now().millisecondsSinceEpoch),
        _watchFrames = watchFrames {
    _start = _clock();
    _last = _start;
  }

  final String slug;
  final bool rejoin;
  final Duration tick;
  final Duration stayedAfter;
  final JoinReportSink _send;
  final JoinReportCounts? _counts;
  final int Function() _clock;
  final bool _watchFrames;

  static const maxEvents = 40;
  static const maxStalls = 8;

  /// A gap this long between ticks is a stall worth listing.
  static const stallMs = 1000;

  /// A frame this long is one the person saw freeze.
  static const longFrameMs = 700;

  late final int _start;
  late int _last;
  Timer? _ticker;
  Timer? _stayed;
  bool _done = false;
  bool _selective = false;
  int? _peopleAtJoin;
  int _maxLag = 0;
  int? _maxLagAt;
  int _maxFrame = 0;
  int _longFrames = 0;
  final _steps = <String, int>{};
  final _events = <List<Object>>[];
  final _stalls = <List<int>>[];

  bool get finished => _done;
  int get _now => _clock() - _start;

  /// Starts watching the event loop (and frames, in the app).
  void start() {
    _ticker = Timer.periodic(tick, (_) => _onTick());
    if (_watchFrames) {
      try {
        SchedulerBinding.instance.addTimingsCallback(_onFrames);
      } catch (_) {
        // No binding (a plain Dart test): frames are not watched.
      }
    }
  }

  void _onTick() {
    final now = _clock();
    final lag = now - _last - tick.inMilliseconds;
    if (lag > _maxLag) {
      _maxLag = lag;
      _maxLagAt = _last - _start;
    }
    if (lag >= stallMs && _stalls.length < maxStalls) {
      _stalls.add([_last - _start, lag]);
    }
    _last = now;
  }

  void _onFrames(List<FrameTiming> timings) {
    for (final f in timings) {
      frame(f.totalSpan.inMilliseconds);
    }
  }

  /// One drawn frame took [ms].
  void frame(int ms) {
    if (_done) return;
    if (ms > _maxFrame) _maxFrame = ms;
    if (ms >= longFrameMs) _longFrames++;
  }

  /// A step of the join finished now (token, connected, defaults, chat).
  void step(String name) {
    if (_done) return;
    _steps[name] ??= _now;
  }

  /// Something happened now: LiveKit's events, the app's own.
  void event(String what) {
    if (_done || _events.length >= maxEvents) return;
    _events.add([_now, what]);
  }

  /// In the meeting. Starts the clock towards "stayed".
  void connected({required int people, required bool selective}) {
    if (_done) return;
    step('connected');
    event('connected');
    _peopleAtJoin = people;
    _selective = selective;
    _stayed ??= Timer(stayedAfter, () => finish('stayed'));
  }

  /// The report as it is sent.
  @visibleForTesting
  Map<String, Object?> build(String outcome) {
    final c = _counts?.call();
    return {
      'slug': slug,
      'outcome': outcome,
      'rejoin': rejoin,
      'selective': _selective,
      'steps': Map<String, int>.of(_steps),
      'durationMs': _now,
      'peopleAtJoin': _peopleAtJoin,
      'peopleAtEnd': c?.people,
      'tracksAtEnd': c?.tracks,
      'maxLagMs': _maxLag,
      'maxLagAtMs': _maxLagAt,
      'stalls': List<List<int>>.of(_stalls),
      'maxFrameMs': _maxFrame,
      'longFrames': _longFrames,
      'events': List<List<Object>>.of(_events),
    };
  }

  /// Ends the report with [outcome] and sends it. Only the first call counts.
  void finish(String outcome) {
    if (_done) return;
    // The tick due now, so a stall that ends with this call is counted.
    _onTick();
    Map<String, Object?> report;
    try {
      report = build(outcome);
    } catch (e) {
      debugPrint('[join-report] build: $e');
      report = {'slug': slug, 'outcome': outcome};
    }
    _done = true;
    _ticker?.cancel();
    _stayed?.cancel();
    if (_watchFrames) {
      try {
        SchedulerBinding.instance.removeTimingsCallback(_onFrames);
      } catch (_) {}
    }
    debugPrint('[join-report] $outcome after ${report['durationMs']} ms, '
        'longest stall ${report['maxLagMs']} ms');
    unawaited(_send(report).catchError((Object e) {
      debugPrint('[join-report] not sent: $e');
    }));
  }
}
