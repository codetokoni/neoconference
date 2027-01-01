import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/painting.dart';

import 'room_view.dart';

/// Presenter View: a shared screen with its presenter's own camera beside it.
///
/// The rules, kept apart from the widgets (screens/presenter_stage.dart) and
/// from LiveKit, as the web keeps them in
/// src/components/conference/presenterView.ts:
///
///  * whose face: the camera of the very participant whose screen it is, by
///    identity and source. Never by name (two people may share one), place in
///    the gallery or who is speaking;
///  * which share: one at a time. The one being watched stays until it ends;
///    among several, staff first, then who came in first
///    ([RoomView.sharers]);
///  * the gallery: someone who went back to it during a share stays there,
///    whoever speaks;
///  * after a share: what was on the stage before it comes back.
///
/// The layout is each viewer's own and never leaves their phone.
enum PresenterLayout {
  side('Side by side', 'The screen, with the presenter beside it'),
  floating('Floating camera', 'The screen full size, the presenter in a small window you can move'),
  focus('Presenter focus', 'The presenter large, the screen small'),
  content('Content only', 'Just the screen');

  const PresenterLayout(this.label, this.hint);
  final String label;
  final String hint;
}

enum FaceShape {
  rectangle('Rectangle'),
  rounded('Rounded'),
  circle('Circle');

  const FaceShape(this.label);
  final String label;
}

/// Where the floating camera is.
///
/// [x] and [y] say how far along the free space it is, 0 to 1, not where in
/// points: whatever the stage becomes (rotation, bars hidden, large text), a
/// place between 0 and 1 is inside it.
@immutable
class FloatPlace {
  const FloatPlace({this.x = 1, this.y = 1, this.size = 0.42, this.shape = FaceShape.rounded});

  final double x;
  final double y;

  /// Its width as a part of the stage's shorter side.
  final double size;
  final FaceShape shape;

  double get ratio => shape == FaceShape.circle ? 1 : 4 / 3;

  FloatPlace copyWith({double? x, double? y, double? size, FaceShape? shape}) =>
      FloatPlace(x: x ?? this.x, y: y ?? this.y, size: size ?? this.size, shape: shape ?? this.shape);

  /// The corner it is nearest to.
  FloatPlace get inCorner => copyWith(x: x < 0.5 ? 0 : 1, y: y < 0.5 ? 0 : 1);

  /// Moved by [by] points inside [area].
  FloatPlace moved(Offset by, Rect area) {
    final room = _roomIn(area), at = rectIn(area);
    double part(double now, double start, double free, double old) =>
        free <= 0 ? old : ((now - start) / free).clamp(0.0, 1.0);
    return copyWith(
      x: part(at.left + by.dx, room.left, room.width - at.width, x),
      y: part(at.top + by.dy, room.top, room.height - at.height, y),
    );
  }

  /// Wider (or narrower) by [by] points inside [area].
  FloatPlace widened(double by, Rect area) {
    if (area.shortestSide <= 0) return this;
    // From the width it really has, which its limits may have changed.
    return copyWith(size: ((rectIn(area).width + by) / area.shortestSide).clamp(0.1, 2.0));
  }

  /// Its box: always wholly inside [area].
  Rect rectIn(Rect area) {
    final room = _roomIn(area);
    final most = math.min(room.width, room.height * ratio);
    final width = math.min(math.max(size * area.shortestSide, minWidth), most);
    final height = width / ratio;
    return Rect.fromLTWH(
      room.left + x * (room.width - width),
      room.top + y * (room.height - height),
      width,
      height,
    );
  }

  static const margin = 8.0;
  static const minWidth = 96.0;

  static Rect _roomIn(Rect area) => Rect.fromLTWH(
        area.left + math.min(margin, area.width / 2),
        area.top + math.min(margin, area.height / 2),
        math.max(0, area.width - 2 * margin),
        math.max(0, area.height - 2 * margin),
      );
}

/// Where everything on the stage goes.
@immutable
class StagePlaces {
  const StagePlaces({required this.share, this.face, this.strip, this.stripAxis = Axis.horizontal});

  final Rect share;

  /// The presenter's camera; null when there is none to show, and then the
  /// share has its room.
  final Rect? face;

  /// Everyone else, as in the speaker view.
  final Rect? strip;
  final Axis stripAxis;

  static const gap = 8.0;

  /// The share's part of the width, side by side on a wide stage.
  static const shareWidth = 0.77;

  static StagePlaces of(
    Size box, {
    required PresenterLayout layout,
    required bool face,
    required bool others,
    FloatPlace float = const FloatPlace(),
  }) {
    final all = Rect.fromLTRB(gap, gap, math.max(gap, box.width - gap), math.max(gap, box.height - gap));
    if (layout == PresenterLayout.content) return StagePlaces(share: all);

    final wide = box.width > box.height;
    final beside = face && layout != PresenterLayout.floating;
    if (!beside) {
      // The share, with everyone else in the strip where the speaker view
      // has it; the floating camera moves over the share.
      const across = 128.0, along = 96.0;
      final share = !others
          ? all
          : wide
              ? Rect.fromLTRB(all.left, all.top, math.max(all.left, all.right - across - gap), all.bottom)
              : Rect.fromLTRB(all.left, all.top, all.right, math.max(all.top, all.bottom - along - gap));
      return StagePlaces(
        share: share,
        face: face ? float.rectIn(share) : null,
        strip: !others
            ? null
            : wide
                ? Rect.fromLTRB(all.right - across, all.top, all.right, all.bottom)
                : Rect.fromLTRB(all.left, all.bottom - along, all.right, all.bottom),
        stripAxis: wide ? Axis.vertical : Axis.horizontal,
      );
    }

    // One large, one small: the screen and the face, or the other way round.
    final faceLarge = layout == PresenterLayout.focus;
    final smallRatio = faceLarge ? 16 / 9 : 4 / 3;
    final Rect large, small;
    Rect? strip;
    if (wide) {
      final split = all.left + box.width * shareWidth;
      large = Rect.fromLTRB(all.left, all.top, split, all.bottom);
      final panel = Rect.fromLTRB(split + gap, all.top, math.max(split + gap, all.right), all.bottom);
      final height = math.min(panel.width / smallRatio, panel.height);
      final left = panel.height - height - gap;
      // Everyone else goes under it when a face fits there. When not, they
      // are in the gallery: squeezing them in would cost the slides.
      if (others && left >= 72) {
        small = Rect.fromLTWH(panel.left, panel.top, panel.width, height);
        strip = Rect.fromLTRB(panel.left, small.bottom + gap, panel.right, panel.bottom);
      } else {
        small = Rect.fromLTWH(panel.left, panel.center.dy - height / 2, panel.width, height);
      }
    } else {
      // A phone held upright: one row under the share, the presenter first,
      // then everyone else.
      final height = math.min((box.height * 0.22).clamp(96.0, 168.0), all.height * 0.4);
      final width = math.min(height * smallRatio, others ? all.width * 0.55 : all.width);
      final row = Rect.fromLTRB(all.left, all.bottom - height, all.right, all.bottom);
      large = Rect.fromLTRB(all.left, all.top, all.right, math.max(all.top, row.top - gap));
      small = Rect.fromLTWH(others ? row.left : row.center.dx - width / 2, row.top, width, height);
      if (others) strip = Rect.fromLTRB(small.right + gap, row.top, row.right, row.bottom);
    }
    return StagePlaces(
      share: faceLarge ? small : large,
      face: faceLarge ? large : small,
      strip: strip,
      stripAxis: wide ? Axis.vertical : Axis.horizontal,
    );
  }
}

/// What this viewer chose to look at, for as long as the meeting lasts.
///
/// Kept by the room controller rather than by the stage: the stage goes away
/// while the meeting floats in Picture in Picture and during a rejoin, and
/// coming back must not have forgotten.
class StageMemory extends ChangeNotifier {
  RoomLayout _layout = RoomLayout.speaker;
  bool _galleryNow = false;
  PresenterLayout _presenter = PresenterLayout.side;
  PresenterLayout _withFace = PresenterLayout.side;
  PresenterLayout _smallFace = PresenterLayout.side;
  FloatPlace _float = const FloatPlace();

  /// The shares watched, the current one last.
  final _watched = <String>[];
  Set<String> _sharing = const {};
  final _dismissed = <String, DateTime>{};

  /// How long a dropped share may take to come back and still be the one
  /// this viewer left for the gallery (the web's SAME_SHARE_MS).
  static const sameShare = Duration(seconds: 20);

  /// Speaker view or gallery now. A share has its own answer: it takes the
  /// stage when it starts, and the choice from before it is kept for after.
  RoomLayout get layout =>
      _sharing.isEmpty ? _layout : (_galleryNow ? RoomLayout.grid : RoomLayout.speaker);

  void choose(RoomLayout layout) {
    if (_sharing.isEmpty) {
      _layout = layout;
    } else {
      _galleryNow = layout == RoomLayout.grid;
    }
    notifyListeners();
  }

  PresenterLayout get presenter => _presenter;

  set presenter(PresenterLayout next) {
    _presenter = next;
    if (next != PresenterLayout.content) _withFace = next;
    if (next == PresenterLayout.side || next == PresenterLayout.floating) _smallFace = next;
    notifyListeners();
  }

  /// Out of "Content only", to the layout before it.
  void showFace() => presenter = _withFace;

  /// The small one large: the screen and the face change places.
  void swap() => presenter = _presenter == PresenterLayout.focus ? _smallFace : PresenterLayout.focus;

  FloatPlace get float => _float;

  set float(FloatPlace next) {
    _float = next;
    notifyListeners();
  }

  /// The share on this screen's stage, when someone is sharing.
  String? get shareId => _watched.isEmpty ? null : _watched.last;

  void watch(String id) {
    if (!_sharing.contains(id)) return;
    _watched
      ..remove(id)
      ..add(id);
    _galleryNow = false;
    notifyListeners();
  }

  /// Follows who is sharing. Called before each build with the meeting as it
  /// is, so it tells nobody.
  void follow(RoomView room, {DateTime? now}) {
    final at = now ?? DateTime.now();
    final sharers = room.sharers;
    final ids = {for (final person in sharers) person.id};
    // Ended while this viewer was in the gallery: if the same person's share
    // comes straight back (their connection restarted), it is not news.
    if (_galleryNow) {
      for (final id in _sharing.difference(ids)) {
        _dismissed[id] = at.add(sameShare);
      }
    }
    if (ids.isEmpty && _sharing.isNotEmpty) {
      // A gallery chosen during the share was chosen: it stays.
      if (_galleryNow) _layout = RoomLayout.grid;
      _galleryNow = false;
    } else if (ids.isNotEmpty && _sharing.isEmpty) {
      _dismissed.removeWhere((_, until) => until.isBefore(at));
      _galleryNow = ids.every(_dismissed.containsKey);
      _dismissed.clear();
    }
    _sharing = ids;
    // One that ended gives way to the one watched before it, and after that
    // to the first in the order every screen agrees on.
    _watched.removeWhere((id) => !ids.contains(id));
    if (_watched.isEmpty && sharers.isNotEmpty) _watched.add(sharers.first.id);
  }
}

/// Which of a person's video publications is what: their screen, and their
/// own camera. By source only, and the newest of each: while a camera is
/// being published again (a reconnect, another camera) the old publication
/// can still be there. [other] is video that does not say what it is, which
/// may fill a person's own tile but is never taken for a presenter's face.
({T? screen, T? camera, T? other}) videoOf<T>(
  Iterable<T> live, {
  required bool Function(T) isScreen,
  required bool Function(T) isCamera,
}) {
  T? screen, camera, other;
  for (final p in live) {
    if (isScreen(p)) {
      screen = p;
    } else if (isCamera(p)) {
      camera = p;
    } else {
      other ??= p;
    }
  }
  return (screen: screen, camera: camera, other: other);
}
