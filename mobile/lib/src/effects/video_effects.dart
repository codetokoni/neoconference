import 'dart:async';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'effects_platform.dart';
import 'effects_settings.dart';
import 'effects_store.dart';

/// Overridden with a fake in tests.
final videoEffectsProvider = Provider<VideoEffects>((_) => VideoEffects.instance);

/// The camera opened only for trying things out.
enum PrivateCameraState { off, opening, on, failed }

/// What went wrong, worst first. Everything else keeps working.
enum EffectsTrouble {
  /// The person cannot be cut out: others see the background alone.
  person,

  /// The face cannot be followed: touch up, makeup and lenses are left out.
  face,

  /// The background's picture will not open: a plain colour stands in.
  picture,
}

/// Video Effects for the whole app: what is used on the camera ([applied]),
/// what is being tried out ([draft]), and what the phone remembers.
///
/// The two are separate on purpose. A draft is seen only in the private
/// preview; nothing about it reaches anyone until [apply].
///
/// The native side puts [applied] on every camera as it is opened, so there
/// is nothing to attach here. What must be right is the order: [applied] has
/// to be known there before a camera opens, which is what
/// [prepareForMeeting] waits for.
class VideoEffects extends ChangeNotifier {
  VideoEffects({EffectsPlatform? platform, EffectsStore? store, int Function()? clock})
    : _platform = platform ?? NativeEffectsPlatform(),
      _store = store ?? const PhoneEffectsStore(),
      _clock = clock ?? (() => DateTime.now().millisecondsSinceEpoch);

  static final instance = VideoEffects();

  final EffectsPlatform _platform;
  final EffectsStore _store;
  final int Function() _clock;

  bool _supported = false;
  bool get supported => _supported;

  EffectsSettings _applied = EffectsSettings.off;
  EffectsSettings get applied => _applied;

  EffectsSettings? _draft;
  EffectsSettings get draft => _draft ?? _applied;
  bool get hasDraft => _draft != null;

  EffectsMemory _memory = const EffectsMemory();
  EffectsMemory get memory => _memory;

  EffectsStatus _status = const EffectsStatus();
  EffectsStatus get status => _status;

  /* ------------------------------------------------------------------ */
  /* Starting                                                            */
  /* ------------------------------------------------------------------ */

  Future<void>? _started;

  /// Reads what was remembered and hands it to the native side.
  Future<void> start() => _started ??= _start().catchError((Object e) {
    // Asked again next time.
    _started = null;
    throw e;
  });

  Future<void> _start() async {
    if (!await _platform.supported()) return;
    _statuses ??= _platform.status.listen(_onStatus);
    // Storage that will not answer remembers nothing: everything then shows
    // as off, rather than a background shown as on that nobody put there.
    _memory = await _store.load().timeout(const Duration(seconds: 10), onTimeout: () => const EffectsMemory());
    await _platform.quality(level);
    await _platform.apply(forNative(_memory.last));
    _applied = _memory.last;
    _supported = true;
    notifyListeners();
  }

  StreamSubscription<EffectsStatus>? _statuses;

  /// To be awaited before a meeting's camera is opened: the remembered
  /// background is in place, and a camera opened for a preview has let go.
  ///
  /// Never longer than a few seconds, whatever the phone does: someone is
  /// waiting to be seen.
  Future<void> prepareForMeeting() async {
    try {
      await start().timeout(const Duration(seconds: 3));
      await releasePrivateCamera().timeout(const Duration(seconds: 3));
    } catch (e) {
      debugPrint('Video effects: $e');
    }
  }

  /* ------------------------------------------------------------------ */
  /* Using a look                                                        */
  /* ------------------------------------------------------------------ */

  /// Uses [s] on the camera, now or when it is next on. Never turns one on.
  /// False when it is used but the phone could not remember it; throws when
  /// it could not be used at all.
  Future<bool> apply(EffectsSettings s) async {
    await start();
    if (!_supported) throw StateError('Video effects are not supported here');
    await _platform.apply(forNative(s));
    _applied = s;
    _memory = _memory.used(s).noteRecent(s);
    notifyListeners();
    return _store.save(_memory);
  }

  /// The person's own choice, after the background failed: from here on
  /// people see the room.
  Future<void> continueWithoutBackground() async {
    if (_draft case final d?) _draft = d.copyWith(background: const NoBackground());
    await apply(_applied.copyWith(background: const NoBackground()));
    _sendPreview();
  }

  Future<void> retry() => _platform.retry();

  EffectsTrouble? get trouble {
    final seen = _draft ?? _applied;
    if (_status.person == PartState.failed) return EffectsTrouble.person;
    if (_status.face == PartState.failed) return EffectsTrouble.face;
    if (_status.backgroundBroken && seen.background.active) return EffectsTrouble.picture;
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* Quality                                                             */
  /* ------------------------------------------------------------------ */

  final _auto = AutoQuality();
  QualityLevel get level => QualityLevel.of(_memory.mode) ?? _auto.level;

  Future<void> setMode(PerformanceMode mode) async {
    await _remember(_memory.copyWith(mode: mode));
    await _platform.quality(level);
  }

  void _onStatus(EffectsStatus s) {
    final before = _status;
    _status = s;
    if (_memory.mode == PerformanceMode.auto && s.flowing && s.frameMs > 0) {
      // Drawing and looking run side by side, so the slower one sets the pace.
      var ms = max(s.frameMs, s.analysisMs);
      // Taking long is not being late: a phone with little to do takes its
      // time, and a camera in a dim room gives fewer pictures. With none
      // missed it does not go down, and from the lightest it tries the next
      // one (AutoQuality waits two minutes if that was too much).
      if (s.missed < 0.1) ms = min(ms, level == QualityLevel.saver ? 20 : 33);
      if (_auto.sample(ms, _clock())) {
        unawaited(_platform.quality(level));
        notifyListeners();
        return;
      }
    }
    if (!s.looksLike(before)) notifyListeners();
  }

  /* ------------------------------------------------------------------ */
  /* Trying things out                                                   */
  /* ------------------------------------------------------------------ */

  bool _comparing = false;

  /// "Hold to compare": the preview shows the camera as it is.
  bool get comparing => _comparing;
  set comparing(bool on) {
    if (on == _comparing) return;
    _comparing = on;
    notifyListeners();
    _sendPreview();
  }

  void beginDraft() {
    _draft = _applied;
    notifyListeners();
  }

  void setDraft(EffectsSettings s) {
    _draft = s;
    notifyListeners();
    _sendPreview();
  }

  /// Applied or not, the draft is over.
  void endDraft() {
    _draft = null;
    _comparing = false;
    notifyListeners();
    _sendPreview();
  }

  final _previewOwners = <Object>{};
  int? _texture;

  /// The preview's picture, once there is one.
  int? get texture => _texture;
  Future<void> _previewWork = Future.value();

  Future<void> openPreview(Object owner) {
    _previewOwners.add(owner);
    return _syncPreview();
  }

  Future<void> closePreview(Object owner) {
    _previewOwners.remove(owner);
    return _syncPreview();
  }

  Future<void> _syncPreview() => _previewWork = _previewWork.then((_) async {
    await start();
    if (!_supported) return;
    final want = _previewOwners.isNotEmpty;
    if (want == (_texture != null)) return;
    try {
      if (want) {
        _texture = await _platform.openPreview();
        _sendPreview();
      } else {
        _texture = null;
        // Off the screen before the picture behind it is let go of.
        notifyListeners();
        await _platform.closePreview();
      }
    } catch (e) {
      debugPrint('Video effects preview: $e');
    }
    notifyListeners();
  });

  bool _sending = false;
  bool _again = false;

  /// A slider moves faster than it is worth telling: the newest wins.
  Future<void> _sendPreview() async {
    if (_texture == null) return;
    if (_sending) {
      _again = true;
      return;
    }
    _sending = true;
    try {
      do {
        _again = false;
        await _platform.preview(forNative(draft), untouched: _comparing);
      } while (_again && _texture != null);
    } catch (e) {
      debugPrint('Video effects preview: $e');
    } finally {
      _sending = false;
    }
  }

  /* ------------------------------------------------------------------ */
  /* The private camera                                                  */
  /* ------------------------------------------------------------------ */

  PrivateCameraState _cameraState = PrivateCameraState.off;
  PrivateCameraState get camera => _cameraState;

  /// Which one: the front camera unless the person turned it round.
  bool get front => _front;
  bool _front = true;

  final _cameraOwners = <Object>{};
  bool _open = false;
  bool _openFront = true;
  bool _away = false;
  Future<void> _cameraWork = Future.value();
  AppLifecycleListener? _life;

  /// Only ever from the person's own tap or their camera switch on the join
  /// screen. Open for as long as any owner wants it and the app is in front.
  Future<void> openPrivateCamera(Object owner) {
    _life ??= AppLifecycleListener(
      onHide: () {
        _away = true;
        _syncCamera();
      },
      onShow: () {
        _away = false;
        _syncCamera();
      },
    );
    _cameraOwners.add(owner);
    return _syncCamera();
  }

  Future<void> closePrivateCamera(Object owner) {
    _cameraOwners.remove(owner);
    return _syncCamera();
  }

  Future<void> releasePrivateCamera() {
    _cameraOwners.clear();
    return _syncCamera();
  }

  Future<void> flipPrivateCamera() {
    _front = !_front;
    return _syncCamera();
  }

  void _setCamera(PrivateCameraState s) {
    if (_cameraState == s) return;
    _cameraState = s;
    notifyListeners();
  }

  // One step after another: a camera asked to close while it is still
  // opening must end up closed.
  Future<void> _syncCamera() => _cameraWork = _cameraWork.then((_) async {
    bool want() => _cameraOwners.isNotEmpty && !_away;
    if (_open && (!want() || _openFront != _front)) {
      _open = false;
      try {
        await _platform.closePrivateCamera();
      } catch (e) {
        debugPrint('Private camera: $e');
      }
    }
    if (!want()) return _setCamera(PrivateCameraState.off);
    if (_open) return;
    _setCamera(PrivateCameraState.opening);
    await start();
    try {
      _openFront = _front;
      await _platform.openPrivateCamera(front: _front);
      _open = true;
      _setCamera(PrivateCameraState.on);
    } catch (e) {
      debugPrint('Private camera: $e');
      _setCamera(PrivateCameraState.failed);
    }
  });

  /* ------------------------------------------------------------------ */
  /* What is remembered                                                  */
  /* ------------------------------------------------------------------ */

  Future<bool> _remember(EffectsMemory m) {
    _memory = m;
    notifyListeners();
    return _store.save(m);
  }

  Future<bool> setKeep(bool keep) => _remember(_memory.copyWith(keep: keep).used(_applied));
  Future<bool> toggleFavourite(String id) => _remember(_memory.toggleFavourite(id));
  Future<bool> deleteLook(String id) => _remember(_memory.deleteLook(id));

  /// Null when saved, or why not.
  Future<String?> saveLook(String name) async {
    final next = _memory.saveLook(name, draft, newId: _newId('look'));
    if (next == null) {
      return cleanName(name).isEmpty
          ? 'Give the look a name first.'
          : 'You can keep $maxLooks looks. Delete one first.';
    }
    return await _remember(next) ? null : 'This phone could not keep the look.';
  }

  /// Keeps a copy of the picture at [path] and tries it out. Null when that
  /// worked, or why not.
  Future<String?> addPicture(String path, String name) async {
    if (_memory.pictures.length >= maxPictures) {
      return 'You can keep $maxPictures pictures. Delete one first.';
    }
    final id = _newId('pic');
    String? problem;
    try {
      problem = await _platform.addPicture(path, id);
    } catch (_) {
      problem = 'read';
    }
    if (problem != null) {
      return switch (problem) {
        'type' => 'Choose a JPG, PNG or WebP picture.',
        'small' => 'That picture is too small. It needs to be at least 320 × 180.',
        'large' => 'That picture is too large to open here. Choose a smaller one.',
        'heavy' => 'That picture is over 15 MB. Choose a smaller one.',
        'full' => 'There was no room on this phone to keep the picture.',
        _ => 'That file could not be opened as a picture.',
      };
    }
    final dot = name.lastIndexOf('.');
    final title = cleanName(dot > 0 ? name.substring(0, dot) : name);
    final kept = await _remember(
      _memory.copyWith(pictures: [..._memory.pictures, MyPicture(id, title.isEmpty ? 'Picture' : title)]),
    );
    final b = draft.background;
    setDraft(draft.copyWith(background: CustomBackground(id, contain: b is CustomBackground && b.contain)));
    return kept ? null : 'Added, but this phone will not remember it for next time.';
  }

  /// Returns something to say when the picture was in use.
  Future<String?> removePicture(String id) async {
    bool uses(EffectsSettings s) => s.background is CustomBackground && (s.background as CustomBackground).id == id;
    // Deleted means gone from the camera too, but never to the bare room.
    final blurred = BlurBackground(blurLevels.strong);
    if (_draft != null && uses(_draft!)) setDraft(_draft!.copyWith(background: blurred));
    final inUse = uses(_applied);
    if (inUse) await apply(_applied.copyWith(background: blurred));
    await _remember(
      _memory.copyWith(
        pictures: [..._memory.pictures.where((p) => p.id != id)],
        looks: [
          for (final l in _memory.looks)
            uses(l.settings) ? MyLook(l.id, l.name, l.settings.copyWith(background: blurred)) : l,
        ],
      ),
    );
    _thumbnails.remove('picture:$id');
    await _platform.removePicture(id);
    return inUse ? 'That picture was your background. Your background is now blurred.' : null;
  }

  final _random = Random();
  String _newId(String kind) =>
      '$kind-${_clock().toRadixString(36)}-${_random.nextInt(1000000).toRadixString(36)}';

  final _thumbnails = <String, Future<Uint8List?>>{};

  Future<Uint8List?> thumbnail(String kind, String id) =>
      _thumbnails['$kind:$id'] ??= _platform.thumbnail(kind, id).catchError((_) => null);
}
