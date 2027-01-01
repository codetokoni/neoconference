import 'dart:async';
import 'dart:typed_data';

import 'package:neoconference/src/effects/effects_platform.dart';
import 'package:neoconference/src/effects/effects_settings.dart';
import 'package:neoconference/src/effects/effects_store.dart';

/// Stands in for the phone's camera and drawing. [log] is everything it was
/// asked to do, in order.
class FakeEffects implements EffectsPlatform {
  FakeEffects({this.works = true});

  final bool works;
  final log = <String>[];
  final applied = <Map<String, Object?>>[];
  final previews = <(Map<String, Object?>, bool)>[];
  final _status = StreamController<EffectsStatus>.broadcast();

  /// What the next calls answer.
  Object? applyError;
  Object? cameraError;
  String? pictureProblem;
  Completer<void>? cameraGate;
  Completer<void>? previewGate;

  bool cameraOpen = false;

  void say(EffectsStatus s) => _status.add(s);

  @override
  Stream<EffectsStatus> get status => _status.stream;

  @override
  Future<bool> supported() async => works;

  @override
  Future<void> apply(Map<String, Object?> settings) async {
    if (applyError case final e?) throw e;
    applied.add(settings);
    log.add('apply');
  }

  @override
  Future<void> quality(QualityLevel level) async => log.add('quality ${level.name}');

  @override
  Future<void> retry() async => log.add('retry');

  @override
  Future<int> openPreview() async {
    log.add('openPreview');
    return 7;
  }

  @override
  Future<void> preview(Map<String, Object?> settings, {required bool untouched}) async {
    previews.add((settings, untouched));
    await previewGate?.future;
  }

  @override
  Future<void> closePreview() async => log.add('closePreview');

  @override
  Future<void> openPrivateCamera({required bool front}) async {
    log.add(front ? 'camera front' : 'camera back');
    await cameraGate?.future;
    if (cameraError case final e?) throw e;
    if (cameraOpen) throw StateError('opened twice');
    cameraOpen = true;
  }

  @override
  Future<void> closePrivateCamera() async {
    log.add('camera off');
    cameraOpen = false;
  }

  @override
  Future<Uint8List?> thumbnail(String kind, String id) async => null;

  @override
  Future<String?> addPicture(String from, String id) async => pictureProblem;

  @override
  Future<void> removePicture(String id) async => log.add('remove $id');
}

class FakeStore implements EffectsStore {
  FakeStore([this.memory = const EffectsMemory()]);

  EffectsMemory memory;
  bool keeps = true;

  /// Never answers, as a phone's storage sometimes does not.
  bool silent = false;

  @override
  Future<EffectsMemory> load() => silent ? Completer<EffectsMemory>().future : Future.value(memory);

  @override
  Future<bool> save(EffectsMemory m) async {
    if (keeps) memory = m;
    return keeps;
  }
}
