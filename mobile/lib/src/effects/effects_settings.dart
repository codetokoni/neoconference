import 'dart:convert';

/// What someone has chosen in Video Effects: one object for every group
/// (touch up, makeup, lenses, colour look, background), so one pipeline
/// draws all of them and changing one never switches another off.
///
/// A port of `src/lib/effects/settings.ts`: same keys, ranges, ids, presets
/// and JSON, so a look is the same look on the web and here.
/// `test/effects_settings_test.dart` reads that file and fails if the two
/// differ.
///
/// Pure: no camera, no storage, no widgets.

int clampAmount(Object? v, [int fallback = 0]) =>
    v is num && v.isFinite ? v.round().clamp(0, 100) : fallback;

Map<String, Object?> _obj(Object? v) =>
    v is Map ? v.map((k, x) => MapEntry('$k', x)) : const {};

/// 0 to 100 each. Exposure and temperature are centred: 50 leaves the
/// picture alone.
enum TouchUpKey {
  smooth('Skin smoothing', needsFace: true),
  blemish('Blemishes', needsFace: true),
  light('Face light', needsFace: true),
  underEye('Under the eyes', needsFace: true),
  glow('Soft glow'),
  lowLight('Low light'),
  sharpness('Sharpness'),
  exposure('Brightness', off: 50),
  temperature('Cooler or warmer', off: 50);

  const TouchUpKey(this.label, {this.off = 0, this.needsFace = false});
  final String label;
  final int off;

  /// Works on the skin or eyes, so the face has to be found.
  final bool needsFace;
}

class TouchUp {
  const TouchUp([this._values = const {}]);
  final Map<TouchUpKey, int> _values;

  static const off = TouchUp();

  int operator [](TouchUpKey k) => _values[k] ?? k.off;
  TouchUp withValue(TouchUpKey k, int v) => TouchUp({..._values, k: clampAmount(v)});

  bool get active => TouchUpKey.values.any((k) => this[k] != k.off);
  bool get needsFace => TouchUpKey.values.any((k) => k.needsFace && this[k] > 0);

  Map<String, Object?> toJson() => {for (final k in TouchUpKey.values) k.name: this[k]};

  static TouchUp clean(Object? raw) {
    final m = _obj(raw);
    return TouchUp({for (final k in TouchUpKey.values) k: clampAmount(m[k.name], k.off)});
  }
}

class Shade {
  const Shade(this.id, this.label, this.hex);
  final String id;
  final String label;
  final String hex;

  /// 0xFFRRGGBB.
  int get argb => parseHex(hex);
}

int parseHex(String hex) => 0xFF000000 | int.parse(hex.substring(1), radix: 16);

/// The makeup that comes in shades.
enum ShadedKey {
  lipstick('Lipstick'),
  blush('Blush'),
  eyeshadow('Eyeshadow'),
  eyeliner('Eyeliner');

  const ShadedKey(this.label);
  final String label;
}

const shades = <ShadedKey, List<Shade>>{
  ShadedKey.lipstick: [
    Shade('rose', 'Rose', '#b4465a'),
    Shade('nude', 'Nude', '#a9675a'),
    Shade('coral', 'Coral', '#d5584a'),
    Shade('red', 'Classic red', '#b01428'),
    Shade('berry', 'Berry', '#7a1f46'),
    Shade('plum', 'Plum', '#5b1f3d'),
    Shade('cocoa', 'Cocoa', '#6b3428'),
    Shade('pink', 'Pink', '#d2608a'),
  ],
  ShadedKey.blush: [
    Shade('peach', 'Peach', '#e08468'),
    Shade('rose', 'Rose', '#cf5f70'),
    Shade('berry', 'Berry', '#a63a58'),
    Shade('terracotta', 'Terracotta', '#b2563a'),
    Shade('plum', 'Plum', '#8a3a56'),
  ],
  ShadedKey.eyeshadow: [
    Shade('taupe', 'Taupe', '#8a6a58'),
    Shade('bronze', 'Bronze', '#8c5a2c'),
    Shade('gold', 'Gold', '#b88a34'),
    Shade('smoke', 'Smoke', '#3b3842'),
    Shade('plum', 'Plum', '#5f3358'),
    Shade('emerald', 'Emerald', '#1f5c4c'),
    Shade('navy', 'Navy', '#273a66'),
  ],
  ShadedKey.eyeliner: [
    Shade('black', 'Black', '#0c0b0d'),
    Shade('brown', 'Brown', '#38221a'),
    Shade('navy', 'Navy', '#16213f'),
  ],
};

class Shaded {
  const Shaded(this.shade, this.amount);
  final String shade;
  final int amount;
  Map<String, Object?> toJson() => {'shade': shade, 'amount': amount};
}

/// The makeup that is only an amount.
enum PlainMakeupKey {
  gloss('Lip gloss'),
  brows('Eyebrows'),
  foundation('Foundation'),
  highlighter('Highlighter');

  const PlainMakeupKey(this.label);
  final String label;
}

class Makeup {
  const Makeup({this.shaded = const {}, this.plain = const {}});
  final Map<ShadedKey, Shaded> shaded;
  final Map<PlainMakeupKey, int> plain;

  static const off = Makeup();
  static const _firstShade = {
    ShadedKey.lipstick: 'rose',
    ShadedKey.blush: 'peach',
    ShadedKey.eyeshadow: 'taupe',
    ShadedKey.eyeliner: 'black',
  };

  Shaded of(ShadedKey k) => shaded[k] ?? Shaded(_firstShade[k]!, 0);
  int amount(PlainMakeupKey k) => plain[k] ?? 0;

  Makeup withShaded(ShadedKey k, {String? shade, int? amount}) => Makeup(
    shaded: {...shaded, k: Shaded(shade ?? of(k).shade, clampAmount(amount ?? of(k).amount))},
    plain: plain,
  );
  Makeup withAmount(PlainMakeupKey k, int v) =>
      Makeup(shaded: shaded, plain: {...plain, k: clampAmount(v)});

  bool get active =>
      ShadedKey.values.any((k) => of(k).amount > 0) || PlainMakeupKey.values.any((k) => amount(k) > 0);

  Map<String, Object?> toJson() => {
    for (final k in ShadedKey.values) k.name: of(k).toJson(),
    for (final k in PlainMakeupKey.values) k.name: amount(k),
  };

  static Makeup clean(Object? raw) {
    final m = _obj(raw);
    return Makeup(
      shaded: {
        for (final k in ShadedKey.values)
          k: Shaded(
            shades[k]!.any((s) => s.id == _obj(m[k.name])['shade'])
                ? '${_obj(m[k.name])['shade']}'
                : _firstShade[k]!,
            clampAmount(_obj(m[k.name])['amount']),
          ),
      },
      plain: {for (final k in PlainMakeupKey.values) k: clampAmount(m[k.name])},
    );
  }
}

/// One lens per place, so a hat and glasses can be worn together.
enum LensSlot { eyes, head, face, scene }

enum LensCategory {
  professional('Professional'),
  lifestyle('Lifestyle'),
  fun('Fun'),
  celebration('Celebration');

  const LensCategory(this.label);
  final String label;
}

class LensDef {
  const LensDef(this.id, this.label, this.slot, this.category);
  final String id;
  final String label;
  final LensSlot slot;
  final LensCategory category;
}

/// All drawn by our own code (LensArt.kt): no third-party artwork.
const lensCatalogue = [
  LensDef('glasses-round', 'Round glasses', LensSlot.eyes, LensCategory.professional),
  LensDef('glasses-square', 'Square glasses', LensSlot.eyes, LensCategory.professional),
  LensDef('glasses-half', 'Half-rim glasses', LensSlot.eyes, LensCategory.professional),
  LensDef('sunglasses', 'Sunglasses', LensSlot.eyes, LensCategory.lifestyle),
  LensDef('aviators', 'Aviators', LensSlot.eyes, LensCategory.lifestyle),
  LensDef('glasses-heart', 'Heart glasses', LensSlot.eyes, LensCategory.fun),
  LensDef('fedora', 'Fedora', LensSlot.head, LensCategory.lifestyle),
  LensDef('beanie', 'Beanie', LensSlot.head, LensCategory.lifestyle),
  LensDef('crown', 'Crown', LensSlot.head, LensCategory.celebration),
  LensDef('party-hat', 'Birthday hat', LensSlot.head, LensCategory.celebration),
  LensDef('cat-ears', 'Cat ears', LensSlot.head, LensCategory.fun),
  LensDef('headphones', 'Headphones', LensSlot.head, LensCategory.fun),
  LensDef('masquerade', 'Masquerade mask', LensSlot.face, LensCategory.fun),
  LensDef('cat-face', 'Cat whiskers', LensSlot.face, LensCategory.fun),
  LensDef('hearts', 'Floating hearts', LensSlot.scene, LensCategory.celebration),
  LensDef('sparkles', 'Sparkles', LensSlot.scene, LensCategory.celebration),
  LensDef('confetti', 'Confetti', LensSlot.scene, LensCategory.celebration),
  LensDef('balloons', 'Birthday balloons', LensSlot.scene, LensCategory.celebration),
];

class Lenses {
  const Lenses([this._worn = const {}]);
  final Map<LensSlot, String> _worn;

  static const off = Lenses();

  String? operator [](LensSlot s) => _worn[s];
  bool isWorn(String id) => _worn.containsValue(id);

  /// Puts [lens] on, or takes it off if it is already worn.
  Lenses toggled(LensDef lens) => _worn[lens.slot] == lens.id
      ? without(lens.slot)
      : Lenses({..._worn, lens.slot: lens.id});
  Lenses without(LensSlot s) => Lenses({..._worn}..remove(s));

  bool get active => _worn.isNotEmpty;

  Map<String, Object?> toJson() => {for (final s in LensSlot.values) s.name: _worn[s]};

  static Lenses clean(Object? raw) {
    final m = _obj(raw);
    return Lenses({
      for (final l in lensCatalogue)
        if (m[l.slot.name] == l.id) l.slot: l.id,
    });
  }
}

/// Colour looks; their numbers are in Shaders.kt (`Look`).
const looks = <({String id, String label})>[
  (id: 'original', label: 'Original'),
  (id: 'natural', label: 'Natural'),
  (id: 'studio', label: 'Studio lighting'),
  (id: 'warm', label: 'Warm'),
  (id: 'cool', label: 'Cool'),
  (id: 'cinematic', label: 'Cinematic'),
  (id: 'portrait', label: 'Portrait'),
  (id: 'mono', label: 'Monochrome'),
  (id: 'vintage', label: 'Vintage'),
  (id: 'golden', label: 'Golden hour'),
  (id: 'contrast', label: 'High contrast'),
  (id: 'soft', label: 'Soft focus'),
];

class ColourLook {
  const ColourLook([this.id = 'original', this.amount = 100]);
  final String id;
  final int amount;
  bool get active => id != 'original' && amount > 0;
  Map<String, Object?> toJson() => {'id': id, 'amount': amount};
  static ColourLook clean(Object? raw) {
    final m = _obj(raw);
    return ColourLook(looks.any((l) => l.id == m['id']) ? '${m['id']}' : 'original', clampAmount(m['amount'], 100));
  }
}

const backgroundPresets = <({String key, String label, bool photo})>[
  (key: 'office', label: 'Office', photo: true),
  (key: 'library', label: 'Library', photo: true),
  (key: 'gradient', label: 'Gradient', photo: true),
  (key: 'modern-office', label: 'Modern office', photo: false),
  (key: 'boardroom', label: 'Boardroom', photo: false),
  (key: 'studio', label: 'Studio', photo: false),
  (key: 'lounge', label: 'Lounge', photo: false),
  (key: 'conference', label: 'Conference room', photo: false),
  (key: 'hills', label: 'Hills', photo: false),
  (key: 'seaside', label: 'Seaside', photo: false),
];

const blurLevels = (light: 25, medium: 55, strong: 90);
const colourBackgrounds = ['#0b1d2a', '#f4f6f8', '#0e7490', '#1d4d3a', '#4c1d5f', '#7f1d1d', '#00b140'];

sealed class EffectBackground {
  const EffectBackground();
  bool get active => true;
  Map<String, Object?> toJson();

  static final _hex = RegExp(r'^#[0-9a-f]{6}$', caseSensitive: false);

  static EffectBackground clean(Object? raw) {
    final b = _obj(raw);
    switch (b['type']) {
      case 'blur':
        return BlurBackground(clampAmount(b['amount'], blurLevels.medium));
      case 'preset' when backgroundPresets.any((p) => p.key == b['key']):
        return PresetBackground('${b['key']}');
      case 'custom' when b['id'] is String && (b['id'] as String).isNotEmpty:
        final id = b['id'] as String;
        return CustomBackground(id.length > 80 ? id.substring(0, 80) : id, contain: b['fit'] == 'contain');
      case 'colour' when b['colour'] is String && _hex.hasMatch(b['colour'] as String):
        return ColourBackground((b['colour'] as String).toLowerCase());
    }
    return const NoBackground();
  }
}

class NoBackground extends EffectBackground {
  const NoBackground();
  @override
  bool get active => false;
  @override
  Map<String, Object?> toJson() => {'type': 'none'};
}

class BlurBackground extends EffectBackground {
  const BlurBackground(this.amount);
  final int amount;
  @override
  bool get active => amount > 0;
  @override
  Map<String, Object?> toJson() => {'type': 'blur', 'amount': amount};
}

class PresetBackground extends EffectBackground {
  const PresetBackground(this.key);
  final String key;
  @override
  Map<String, Object?> toJson() => {'type': 'preset', 'key': key};
}

/// The picture itself is a file on this phone (effects_store.dart), never in here.
class CustomBackground extends EffectBackground {
  const CustomBackground(this.id, {this.contain = false});
  final String id;

  /// The whole picture with room around it (a logo), or filling the frame.
  final bool contain;
  @override
  Map<String, Object?> toJson() => {'type': 'custom', 'id': id, 'fit': contain ? 'contain' : 'cover'};
}

class ColourBackground extends EffectBackground {
  const ColourBackground(this.colour);
  final String colour;
  @override
  Map<String, Object?> toJson() => {'type': 'colour', 'colour': colour};
}

class EffectsSettings {
  const EffectsSettings({
    this.touchUp = TouchUp.off,
    this.makeup = Makeup.off,
    this.lenses = Lenses.off,
    this.look = const ColourLook(),
    this.background = const NoBackground(),
  });
  final TouchUp touchUp;
  final Makeup makeup;
  final Lenses lenses;
  final ColourLook look;
  final EffectBackground background;

  static const off = EffectsSettings();

  EffectsSettings copyWith({
    TouchUp? touchUp,
    Makeup? makeup,
    Lenses? lenses,
    ColourLook? look,
    EffectBackground? background,
  }) => EffectsSettings(
    touchUp: touchUp ?? this.touchUp,
    makeup: makeup ?? this.makeup,
    lenses: lenses ?? this.lenses,
    look: look ?? this.look,
    background: background ?? this.background,
  );

  Map<String, Object?> toJson() => {
    'v': 1,
    'touchUp': touchUp.toJson(),
    'makeup': makeup.toJson(),
    'lenses': lenses.toJson(),
    'look': look.toJson(),
    'background': background.toJson(),
  };

  /// Always complete and in range: unknown keys dropped, missing ones off.
  static EffectsSettings clean(Object? raw) {
    final m = _obj(raw);
    return EffectsSettings(
      touchUp: TouchUp.clean(m['touchUp']),
      makeup: Makeup.clean(m['makeup']),
      lenses: Lenses.clean(m['lenses']),
      look: ColourLook.clean(m['look']),
      background: EffectBackground.clean(m['background']),
    );
  }

  /// The person must be cut out: the background is protected.
  bool get needsPerson => background.active;

  /// The face must be found.
  bool get needsFace =>
      touchUp.needsFace ||
      makeup.active ||
      lenses[LensSlot.eyes] != null ||
      lenses[LensSlot.head] != null ||
      lenses[LensSlot.face] != null;

  /// Something is on, so frames go through the pipeline at all.
  bool get any => needsPerson || needsFace || touchUp.active || lenses.active || look.active;

  /// A few words for the button and the active list: "Background, Makeup".
  List<String> get activeGroups => [
    if (background.active) 'Background',
    if (touchUp.active) 'Touch up',
    if (makeup.active) 'Makeup',
    if (lenses.active) 'Lenses',
    if (look.active) 'Colour look',
  ];

  @override
  bool operator ==(Object other) =>
      other is EffectsSettings && jsonEncode(toJson()) == jsonEncode(other.toJson());
  @override
  int get hashCode => jsonEncode(toJson()).hashCode;
}

/* ------------------------------------------------------------------ */
/* The ready-made looks                                                */
/* ------------------------------------------------------------------ */

typedef TouchUpPreset = ({String id, String label, TouchUp values});
typedef MakeupPreset = ({String id, String label, Makeup values});

const touchUpPresets = <TouchUpPreset>[
  (id: 'natural', label: 'Natural', values: TouchUp({TouchUpKey.smooth: 25, TouchUpKey.blemish: 20, TouchUpKey.light: 15, TouchUpKey.underEye: 20})),
  (id: 'professional', label: 'Professional', values: TouchUp({TouchUpKey.smooth: 35, TouchUpKey.blemish: 35, TouchUpKey.light: 30, TouchUpKey.underEye: 35, TouchUpKey.sharpness: 20})),
  (id: 'studio-glow', label: 'Studio Glow', values: TouchUp({TouchUpKey.smooth: 45, TouchUpKey.blemish: 40, TouchUpKey.light: 50, TouchUpKey.underEye: 40, TouchUpKey.glow: 35})),
  (id: 'soft-touch', label: 'Soft Touch', values: TouchUp({TouchUpKey.smooth: 55, TouchUpKey.blemish: 45, TouchUpKey.light: 20, TouchUpKey.underEye: 30, TouchUpKey.glow: 25})),
  (id: 'executive', label: 'Executive', values: TouchUp({TouchUpKey.smooth: 20, TouchUpKey.blemish: 30, TouchUpKey.light: 35, TouchUpKey.underEye: 40, TouchUpKey.sharpness: 35})),
  (id: 'radiant', label: 'Radiant', values: TouchUp({TouchUpKey.smooth: 40, TouchUpKey.blemish: 35, TouchUpKey.light: 45, TouchUpKey.underEye: 35, TouchUpKey.glow: 50, TouchUpKey.temperature: 56})),
  (id: 'low-light', label: 'Low Light', values: TouchUp({TouchUpKey.smooth: 25, TouchUpKey.blemish: 15, TouchUpKey.light: 40, TouchUpKey.underEye: 25, TouchUpKey.lowLight: 70})),
];

const makeupPresets = <MakeupPreset>[
  (
    id: 'natural-look',
    label: 'Natural Look',
    values: Makeup(
      shaded: {ShadedKey.lipstick: Shaded('nude', 35), ShadedKey.blush: Shaded('peach', 25)},
      plain: {PlainMakeupKey.brows: 20, PlainMakeupKey.foundation: 20},
    ),
  ),
  (
    id: 'business-ready',
    label: 'Business Ready',
    values: Makeup(
      shaded: {
        ShadedKey.lipstick: Shaded('rose', 45),
        ShadedKey.blush: Shaded('rose', 25),
        ShadedKey.eyeshadow: Shaded('taupe', 25),
        ShadedKey.eyeliner: Shaded('brown', 30),
      },
      plain: {PlainMakeupKey.brows: 30, PlainMakeupKey.foundation: 30},
    ),
  ),
  (
    id: 'soft-glam',
    label: 'Soft Glam',
    values: Makeup(
      shaded: {
        ShadedKey.lipstick: Shaded('pink', 55),
        ShadedKey.blush: Shaded('rose', 40),
        ShadedKey.eyeshadow: Shaded('bronze', 45),
        ShadedKey.eyeliner: Shaded('brown', 45),
      },
      plain: {PlainMakeupKey.gloss: 40, PlainMakeupKey.brows: 35, PlainMakeupKey.foundation: 35, PlainMakeupKey.highlighter: 35},
    ),
  ),
  (
    id: 'evening-glam',
    label: 'Evening Glam',
    values: Makeup(
      shaded: {
        ShadedKey.lipstick: Shaded('red', 75),
        ShadedKey.blush: Shaded('berry', 40),
        ShadedKey.eyeshadow: Shaded('smoke', 60),
        ShadedKey.eyeliner: Shaded('black', 70),
      },
      plain: {PlainMakeupKey.gloss: 30, PlainMakeupKey.brows: 45, PlainMakeupKey.foundation: 40, PlainMakeupKey.highlighter: 45},
    ),
  ),
  (
    id: 'executive-look',
    label: 'Executive Look',
    values: Makeup(
      shaded: {
        ShadedKey.lipstick: Shaded('berry', 40),
        ShadedKey.blush: Shaded('terracotta', 20),
        ShadedKey.eyeliner: Shaded('black', 30),
      },
      plain: {PlainMakeupKey.brows: 35, PlainMakeupKey.foundation: 30, PlainMakeupKey.highlighter: 15},
    ),
  ),
];

/* ------------------------------------------------------------------ */
/* Performance                                                         */
/* ------------------------------------------------------------------ */

enum PerformanceMode {
  auto('Automatic', 'Adjusts to this phone'),
  high('High', 'Sharpest picture, uses more battery'),
  balanced('Balanced', 'Good on most phones'),
  saver('Power saving', 'Lighter, for slower phones');

  const PerformanceMode(this.label, this.note);
  final String label;
  final String note;
}

class QualityLevel {
  const QualityLevel(this.name, {required this.maxHeight, required this.faceEveryMs, required this.fullSkin});
  final String name;

  /// Tallest picture processed; a bigger camera picture is drawn at this.
  final int maxHeight;

  /// Least time between looks for the face. The person has none: every
  /// picture sent with a background has its own outline.
  final int faceEveryMs;

  /// Skin smoothing at full quality, or a lighter version.
  final bool fullSkin;

  /// Power saving sends about 15 pictures a second (SAVER_EVERY_MS in
  /// engine.ts): least time from one picture's beginning to the next.
  int get pictureEveryMs => name == 'saver' ? 55 : 0;

  static const high = QualityLevel('high', maxHeight: 1080, faceEveryMs: 0, fullSkin: true);
  static const balanced = QualityLevel('balanced', maxHeight: 720, faceEveryMs: 45, fullSkin: true);
  static const saver = QualityLevel('saver', maxHeight: 360, faceEveryMs: 100, fullSkin: false);
  static const slowestFirst = [saver, balanced, high];

  static QualityLevel? of(PerformanceMode m) => switch (m) {
    PerformanceMode.high => high,
    PerformanceMode.balanced => balanced,
    PerformanceMode.saver => saver,
    PerformanceMode.auto => null,
  };

  Map<String, Object?> toChannel() => {
    'maxHeight': maxHeight,
    'faceEveryMs': faceEveryMs,
    'fullSkin': fullSkin,
  };
}

/// Automatic mode: from how long frames take, step down quickly when they do
/// not fit, and up again only after a long steady stretch, so it does not
/// swing. The background stays protected at every level: only sizes and how
/// often the face is looked for change, never whether.
class AutoQuality {
  AutoQuality([this.level = QualityLevel.balanced]);
  QualityLevel level;
  int? _slowSince;
  int? _fastSince;
  int? _failedUpAt;
  int? _steppedUpAt;

  /// [ms]: a smoothed time to process one frame. True when the level changed.
  bool sample(double ms, int now) {
    const order = QualityLevel.slowestFirst;
    final i = order.indexOf(level);
    // Slower than 30 pictures a second; and room to spare for the next level up.
    if (ms > 33) {
      _fastSince = null;
      final since = _slowSince ??= now;
      if (now - since >= 1500 && i > 0) {
        // Going back down soon after going up: do not try that again for a while.
        if (_steppedUpAt != null && now - _steppedUpAt! < 15000) _failedUpAt = now;
        level = order[i - 1];
        _slowSince = null;
        return true;
      }
    } else if (ms < (level == QualityLevel.saver ? 24 : 12)) {
      _slowSince = null;
      final since = _fastSince ??= now;
      if (now - since >= 10000 && i < order.length - 1 && (_failedUpAt == null || now - _failedUpAt! > 120000)) {
        level = order[i + 1];
        _fastSince = null;
        _steppedUpAt = now;
        return true;
      }
    } else {
      _slowSince = null;
      _fastSince = null;
    }
    return false;
  }
}
