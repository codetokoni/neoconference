import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:neoconference/src/effects/effects_settings.dart';

/// Reads `export const NAME = <literal>` out of a TypeScript file as JSON.
/// A spread (`...OTHER`) becomes a key of the same name, for [_spread].
Object? _literal(String source, String name) {
  final start = RegExp('(?:export )?const $name\\b[^=]*= ').firstMatch(source)!.end;
  var depth = 0;
  var end = start;
  for (; end < source.length; end++) {
    final c = source[end];
    if ('{['.contains(c)) depth++;
    if ('}]'.contains(c) && --depth == 0) break;
  }
  final json = source
      .substring(start, end + 1)
      .replaceAll(RegExp(r'/\*[\s\S]*?\*/|//[^\n]*'), '')
      .replaceAllMapped(RegExp(r'\.\.\.(\w+)'), (m) => "'...${m[1]}': true")
      .replaceAllMapped(RegExp(r'([{,]\s*)(\w+)\s*:'), (m) => "${m[1]}'${m[2]}':")
      .replaceAll("'", '"')
      .replaceAllMapped(RegExp(r':\s*([A-Z_]+)(?=[,\s}])'), (m) => ': "${m[1]}"')
      .replaceAllMapped(RegExp(r',(\s*[}\]])'), (m) => m[1]!);
  return jsonDecode(json);
}

Map<String, Object?> _spread(Object? value, Map<String, Object?> base) =>
    {...base, ...(value! as Map<String, Object?>)}..removeWhere((k, _) => k.startsWith('...'));

void main() {
  final ts = File('../src/lib/effects/settings.ts').readAsStringSync();
  final web = File('../src/lib/effects/shaders.ts').readAsStringSync();
  final kotlin = Directory('android/app/src/main/kotlin/app/neoconference/effects');
  List<Map<String, Object?>> list(String name) => (_literal(ts, name)! as List).cast();

  group('the same as the web app', () {
    test('catalogue', () {
      final webShades = _literal(ts, 'SHADES')! as Map<String, Object?>;
      expect({
        for (final e in shades.entries)
          e.key.name: [for (final s in e.value) {'id': s.id, 'label': s.label, 'hex': s.hex}],
      }, webShades);
      expect([
        for (final l in lensCatalogue) {'id': l.id, 'label': l.label, 'slot': l.slot.name, 'category': l.category.name},
      ], list('LENSES'));
      expect([for (final l in looks) {'id': l.id, 'label': l.label}], list('LOOKS'));
      expect([
        for (final b in backgroundPresets) {'key': b.key, 'label': b.label, if (b.photo) 'photo': true},
      ], list('BACKGROUND_PRESETS').map((b) => {...b, if ('${b['photo']}' == 'true') 'photo': true}).toList());
      expect(colourBackgrounds, _literal(ts, 'COLOUR_BACKGROUNDS'));
      expect({
        'light': blurLevels.light,
        'medium': blurLevels.medium,
        'strong': blurLevels.strong,
      }, _literal(ts, 'BLUR_LEVELS'));
    });

    test('everything off, and the presets', () {
      final touchOff = _literal(ts, 'TOUCH_UP_OFF')! as Map<String, Object?>;
      final makeupOff = _literal(ts, 'MAKEUP_OFF')! as Map<String, Object?>;
      expect(TouchUp.off.toJson(), touchOff);
      expect(Makeup.off.toJson(), makeupOff);
      expect(EffectsSettings.off.toJson(), {
        'v': 1,
        'touchUp': touchOff,
        'makeup': makeupOff,
        'lenses': _literal(ts, 'LENSES_OFF'),
        'look': {'id': 'original', 'amount': 100},
        'background': {'type': 'none'},
      });
      expect(
        [for (final p in touchUpPresets) {'id': p.id, 'label': p.label, 'values': p.values.toJson()}],
        [for (final p in list('TOUCH_UP_PRESETS')) {...p, 'values': _spread(p['values'], touchOff)}],
      );
      expect(
        [for (final p in makeupPresets) {'id': p.id, 'label': p.label, 'values': p.values.toJson()}],
        [for (final p in list('MAKEUP_PRESETS')) {...p, 'values': _spread(p['values'], makeupOff)}],
      );
    });

    test('quality levels and when automatic changes between them', () {
      expect({
        for (final q in QualityLevel.slowestFirst) q.name: {'name': q.name, ...q.toChannel()},
      }, _literal(ts, 'QUALITY'));
      for (final rule in ['ms > 33', '>= 1500', '< 15_000', "ms < (this.level === 'saver' ? 24 : 12)", '>= 10_000', '> 120_000']) {
        expect(ts, contains(rule), reason: 'AutoQuality changed on the web: copy the change here');
      }
      final engine = File('../src/lib/effects/engine.ts').readAsStringSync();
      expect(engine, contains('const SAVER_EVERY_MS = ${QualityLevel.saver.pictureEveryMs};'));
      expect(QualityLevel.balanced.pictureEveryMs + QualityLevel.high.pictureEveryMs, 0);
    });

    test('the numbers behind each colour look', () {
      const plain = <String, Object?>{
        'sat': 1, 'contrast': 1, 'gamma': 1, 'gain': [1, 1, 1], 'lift': [0, 0, 0], 'vignette': 0, 'soft': 0, //
      };
      final theirs = _literal(web, 'LOOK_NUMBERS')! as Map<String, Object?>;
      final source = File('${kotlin.path}/Shaders.kt').readAsStringSync();
      final ours = <String, Object?>{'original': plain};
      for (final m in RegExp(r'"(\w+)" to Look\((.*)\),\r?\n').allMatches(source)) {
        final values = {...plain};
        for (final v in RegExp(r'(\w+) = (?:floatArrayOf\(([^)]*)\)|([\d.]+)f)').allMatches(m[2]!)) {
          num n(String s) => num.parse(s.trim().replaceAll('f', ''));
          values[v[1]!] = v[2] != null ? v[2]!.split(',').map(n).toList() : n(v[3]!);
        }
        ours[m[1]!] = values;
      }
      expect(ours.keys.toSet(), looks.map((l) => l.id).toSet());
      expect(ours, {
        for (final e in theirs.entries) e.key: e.value is Map ? _spread(e.value, plain) : plain,
      });
    });
  });

  test('every lens and drawn background has artwork in the native code', () {
    final lens = File('${kotlin.path}/LensArt.kt').readAsStringSync();
    for (final l in lensCatalogue) {
      expect(lens, contains('"${l.id}" ->'), reason: '${l.id} is not drawn');
      if (l.slot != LensSlot.scene) expect(lens, contains('"${l.id}" to Fit('), reason: '${l.id} has no place on the face');
    }
    final back = File('${kotlin.path}/BackgroundArt.kt').readAsStringSync();
    for (final b in backgroundPresets) {
      if (b.photo) {
        expect(File('android/app/src/main/assets/effects/${b.key}.jpg').existsSync(), isTrue);
      } else {
        expect(back, contains('"${b.key}" to ::'), reason: '${b.key} is not drawn');
      }
    }
  });

  group('reading something stored', () {
    test('round trip', () {
      final s = EffectsSettings(
        touchUp: touchUpPresets[5].values,
        makeup: makeupPresets[3].values,
        lenses: Lenses.off.toggled(lensCatalogue[4]).toggled(lensCatalogue[8]),
        look: const ColourLook('golden', 60),
        background: const CustomBackground('abc', contain: true),
      );
      expect(EffectsSettings.clean(jsonDecode(jsonEncode(s.toJson()))), s);
    });

    test('rubbish becomes off, and amounts stay in range', () {
      expect(EffectsSettings.clean(null), EffectsSettings.off);
      expect(EffectsSettings.clean('x'), EffectsSettings.off);
      final s = EffectsSettings.clean({
        'touchUp': {'smooth': 400, 'glow': -3, 'exposure': 'bright', 'light': double.nan},
        'makeup': {'lipstick': {'shade': 'neon', 'amount': 33.4}},
        'lenses': {'eyes': 'crown', 'head': 'crown', 'scene': 'rockets'},
        'look': {'id': 'nope'},
        'background': {'type': 'preset', 'key': '../secret'},
      });
      expect(s.touchUp[TouchUpKey.smooth], 100);
      expect(s.touchUp[TouchUpKey.glow], 0);
      expect(s.touchUp[TouchUpKey.exposure], 50);
      expect(s.touchUp[TouchUpKey.light], 0);
      expect(s.makeup.of(ShadedKey.lipstick).toJson(), {'shade': 'rose', 'amount': 33});
      expect(s.lenses.toJson(), {'eyes': null, 'head': 'crown', 'face': null, 'scene': null});
      expect(s.look.id, 'original');
      expect(s.background, isA<NoBackground>());
      expect(EffectBackground.clean({'type': 'colour', 'colour': 'red'}), isA<NoBackground>());
      expect(EffectBackground.clean({'type': 'colour', 'colour': '#00B140'}).toJson()['colour'], '#00b140');
    });
  });

  test('what each choice needs', () {
    expect(EffectsSettings.off.any, isFalse);
    expect(EffectsSettings.off.activeGroups, isEmpty);
    final glow = EffectsSettings(touchUp: TouchUp.off.withValue(TouchUpKey.glow, 10));
    expect((glow.any, glow.needsFace, glow.needsPerson), (true, false, false));
    final smooth = EffectsSettings(touchUp: TouchUp.off.withValue(TouchUpKey.smooth, 10));
    expect(smooth.needsFace, isTrue);
    expect(const EffectsSettings(background: BlurBackground(0)).any, isFalse);
    expect(const EffectsSettings(background: BlurBackground(5)).needsPerson, isTrue);
    final hearts = EffectsSettings(lenses: Lenses.off.toggled(lensCatalogue.firstWhere((l) => l.id == 'hearts')));
    expect((hearts.any, hearts.needsFace), (true, false));
    expect(const EffectsSettings(look: ColourLook('warm', 0)).any, isFalse);
  });

  test('one lens per place: a hat and glasses together, two hats not', () {
    LensDef lens(String id) => lensCatalogue.firstWhere((l) => l.id == id);
    var worn = Lenses.off.toggled(lens('fedora')).toggled(lens('aviators'));
    expect((worn[LensSlot.head], worn[LensSlot.eyes]), ('fedora', 'aviators'));
    worn = worn.toggled(lens('crown'));
    expect((worn[LensSlot.head], worn[LensSlot.eyes]), ('crown', 'aviators'));
    expect(worn.toggled(lens('crown'))[LensSlot.head], isNull);
  });

  group('automatic quality', () {
    test('steps down after a second and a half too slow, and stops at the lightest', () {
      final q = AutoQuality();
      expect(q.sample(40, 0), isFalse);
      expect(q.sample(40, 1400), isFalse);
      expect(q.sample(40, 1500), isTrue);
      expect(q.level, QualityLevel.saver);
      expect(q.sample(40, 1600), isFalse);
      expect(q.sample(40, 9000), isFalse);
      expect(q.level, QualityLevel.saver);
    });

    test('the lightest goes up again at a pace the next level would lack', () {
      final q = AutoQuality(QualityLevel.saver);
      q.sample(20, 0);
      expect(q.sample(20, 10000), isTrue);
      expect(q.level, QualityLevel.balanced);
      q.sample(20, 10100);
      expect(q.sample(20, 30000), isFalse);
    });

    test('one slow moment changes nothing', () {
      final q = AutoQuality();
      q.sample(40, 0);
      q.sample(20, 1000);
      expect(q.sample(40, 1600), isFalse);
      expect(q.level, QualityLevel.balanced);
    });

    test('goes up only after ten steady seconds, and not again soon after it failed', () {
      final q = AutoQuality(QualityLevel.balanced);
      expect(q.sample(8, 0), isFalse);
      expect(q.sample(8, 9900), isFalse);
      expect(q.sample(8, 10000), isTrue);
      expect(q.level, QualityLevel.high);
      q.sample(40, 12000);
      expect(q.sample(40, 13500), isTrue);
      expect(q.level, QualityLevel.balanced);
      q.sample(8, 14000);
      expect(q.sample(8, 30000), isFalse, reason: 'it was too much a moment ago');
      expect(q.sample(8, 13500 + 120001), isTrue);
    });
  });
}
