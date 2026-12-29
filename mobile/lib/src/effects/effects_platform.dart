import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:livekit_client/livekit_client.dart' as lk;

import 'effects_settings.dart';

/// How one part is doing.
enum PartState { off, starting, on, none, failed }

/// What the native side says about itself, about twice a second while
/// effects run (`EffectsEngine.status`).
class EffectsStatus {
  const EffectsStatus({
    this.flowing = false,
    this.person = PartState.off,
    this.face = PartState.off,
    this.backgroundBroken = false,
    this.frameMs = 0,
    this.analysisMs = 0,
    this.missed = 1,
    this.width = 0,
    this.height = 0,
  });

  /// Camera pictures are arriving.
  final bool flowing;

  /// Cutting the person out. Failed: only the background is being sent.
  final PartState person;

  /// Following the face. None: running, with nobody in view.
  final PartState face;

  /// The background's picture would not open; a plain colour stands in.
  final bool backgroundBroken;
  final double frameMs;
  final double analysisMs;

  /// Of the camera's pictures, how many the effects could not keep up with,
  /// 0 to 1 (Missed.kt).
  final double missed;

  /// The camera's picture, upright.
  final int width;
  final int height;

  static EffectsStatus from(Object? raw) {
    final m = raw is Map ? raw : const {};
    PartState part(String key) =>
        PartState.values.firstWhere((s) => s.name == m[key], orElse: () => PartState.off);
    double ms(String key) => (m[key] as num?)?.toDouble() ?? 0;
    return EffectsStatus(
      flowing: m['flowing'] == true,
      person: part('person'),
      face: part('face'),
      backgroundBroken: m['backgroundBroken'] == true,
      frameMs: ms('frameMs'),
      analysisMs: ms('analysisMs'),
      missed: (m['missed'] as num?)?.toDouble() ?? 1,
      width: (m['width'] as num?)?.toInt() ?? 0,
      height: (m['height'] as num?)?.toInt() ?? 0,
    );
  }

  /// The same for anyone looking at a screen: the timings are left out.
  bool looksLike(EffectsStatus o) =>
      flowing == o.flowing &&
      person == o.person &&
      face == o.face &&
      backgroundBroken == o.backgroundBroken &&
      width == o.width &&
      height == o.height;
}

/// The native half of Video Effects. Only settings, status and small
/// pictures pass through here, never video.
abstract interface class EffectsPlatform {
  /// False where there is no native half (anything but Android, for now).
  Future<bool> supported();

  /// Uses [settings] on the camera, now and for every camera opened later.
  Future<void> apply(Map<String, Object?> settings);
  Future<void> quality(QualityLevel level);

  /// Tries again after a part failed.
  Future<void> retry();
  Stream<EffectsStatus> get status;

  /// A texture showing the camera with whatever [preview] says.
  Future<int> openPreview();
  Future<void> preview(Map<String, Object?> settings, {required bool untouched});
  Future<void> closePreview();

  /// A camera nobody is sent. Opening it twice is an error.
  Future<void> openPrivateCamera({required bool front});
  Future<void> closePrivateCamera();

  /// [kind]: lens, background, look or picture.
  Future<Uint8List?> thumbnail(String kind, String id);

  /// Null when it was kept, or why not: type, small, large, heavy, full, read.
  Future<String?> addPicture(String from, String id);
  Future<void> removePicture(String id);
}

/// The settings with the names of shades turned into colours, which is all
/// the native side needs to know of the catalogue.
Map<String, Object?> forNative(EffectsSettings s) {
  final b = s.background;
  return {
    'touchUp': s.touchUp.toJson(),
    'makeup': {
      for (final k in ShadedKey.values)
        k.name: {
          'color': shades[k]!.firstWhere((x) => x.id == s.makeup.of(k).shade).argb,
          'amount': s.makeup.of(k).amount,
        },
      for (final k in PlainMakeupKey.values) k.name: s.makeup.amount(k),
    },
    'lenses': s.lenses.toJson(),
    'look': s.look.toJson(),
    'background': b is ColourBackground ? {'type': 'colour', 'color': parseHex(b.colour)} : b.toJson(),
  };
}

class NativeEffectsPlatform implements EffectsPlatform {
  NativeEffectsPlatform();

  static const _channel = MethodChannel('app.neoconference/effects');
  final _status = StreamController<EffectsStatus>.broadcast();
  lk.LocalVideoTrack? _camera;

  @override
  Stream<EffectsStatus> get status => _status.stream;

  @override
  Future<bool> supported() async {
    if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) return false;
    try {
      final yes = await _channel.invokeMethod<bool>('supported') ?? false;
      if (yes) {
        _channel.setMethodCallHandler((call) async {
          if (call.method == 'status') _status.add(EffectsStatus.from(call.arguments));
        });
      }
      return yes;
    } catch (_) {
      return false;
    }
  }

  @override
  Future<void> apply(Map<String, Object?> settings) => _channel.invokeMethod('apply', {'settings': settings});

  @override
  Future<void> quality(QualityLevel level) => _channel.invokeMethod('quality', {
    ...level.toChannel(),
    'pictureEveryMs': level.pictureEveryMs,
  });

  @override
  Future<void> retry() => _channel.invokeMethod('retry');

  @override
  Future<int> openPreview() async => (await _channel.invokeMethod<int>('openPreview'))!;

  @override
  Future<void> preview(Map<String, Object?> settings, {required bool untouched}) =>
      _channel.invokeMethod('preview', {'settings': settings, 'untouched': untouched});

  @override
  Future<void> closePreview() => _channel.invokeMethod('closePreview');

  @override
  Future<void> openPrivateCamera({required bool front}) async {
    final track = await lk.LocalVideoTrack.createCameraTrack(
      lk.CameraCaptureOptions(
        cameraPosition: front ? lk.CameraPosition.front : lk.CameraPosition.back,
        params: lk.VideoParametersPresets.h720_169,
      ),
    );
    _camera = track;
    // The native side has it already, as it has every camera.
    await _channel.invokeMethod('trial');
  }

  @override
  Future<void> closePrivateCamera() async {
    final track = _camera;
    _camera = null;
    await track?.stop();
    await track?.dispose();
  }

  @override
  Future<Uint8List?> thumbnail(String kind, String id) =>
      _channel.invokeMethod<Uint8List>('thumbnail', {'kind': kind, 'id': id});

  @override
  Future<String?> addPicture(String from, String id) =>
      _channel.invokeMethod<String>('addPicture', {'from': from, 'id': id});

  @override
  Future<void> removePicture(String id) => _channel.invokeMethod('removePicture', {'id': id});
}
