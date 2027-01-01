import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

import 'effects_settings.dart';

/// What Video Effects remembers, all on this phone:
///
///   the background                  always, so nobody's room shows because
///                                   the app was closed in between
///   touch up, makeup, lenses, colour  only when "Keep…" is on
///   my looks, favourites, recently used, own pictures, quality
///
/// The same rules as the website (`src/lib/effects/effectsStore.ts`), except
/// that own pictures here are for every meeting: a phone is one person's.

class MyLook {
  const MyLook(this.id, this.name, this.settings);
  final String id;
  final String name;
  final EffectsSettings settings;

  Map<String, Object?> toJson() => {'id': id, 'name': name, 'settings': settings.toJson()};
}

/// The picture itself is a file kept by the app (Pictures.kt); this names it.
class MyPicture {
  const MyPicture(this.id, this.name);
  final String id;
  final String name;

  Map<String, Object?> toJson() => {'id': id, 'name': name};
}

const maxLooks = 20;
const maxPictures = 12;
const maxNameLength = 40;
const lookNames = [
  'My Professional Look',
  'Sunday Service',
  'Business Meeting',
  'Presentation Mode',
  'Casual Meeting',
];

String cleanName(String name) {
  final t = name.trim();
  return t.length > maxNameLength ? t.substring(0, maxNameLength).trim() : t;
}

class EffectsMemory {
  const EffectsMemory({
    this.last = EffectsSettings.off,
    this.keep = false,
    this.looks = const [],
    this.favourites = const [],
    this.recent = const [],
    this.pictures = const [],
    this.mode = PerformanceMode.auto,
  });

  /// The look to start with next time.
  final EffectsSettings last;

  /// "Keep my touch up, makeup, lenses and colour for next time".
  final bool keep;
  final List<MyLook> looks;

  /// "lens:crown", "bg:office", "look:warm", as on the website.
  final List<String> favourites;
  final List<String> recent;
  final List<MyPicture> pictures;
  final PerformanceMode mode;

  EffectsMemory copyWith({
    EffectsSettings? last,
    bool? keep,
    List<MyLook>? looks,
    List<String>? favourites,
    List<String>? recent,
    List<MyPicture>? pictures,
    PerformanceMode? mode,
  }) => EffectsMemory(
    last: last ?? this.last,
    keep: keep ?? this.keep,
    looks: looks ?? this.looks,
    favourites: favourites ?? this.favourites,
    recent: recent ?? this.recent,
    pictures: pictures ?? this.pictures,
    mode: mode ?? this.mode,
  );

  /// Remembers [s] as far as the person asked for.
  EffectsMemory used(EffectsSettings s) =>
      copyWith(last: keep ? s : EffectsSettings(background: s.background));

  /// What a look uses goes to the front, newest first.
  EffectsMemory noteRecent(EffectsSettings s) {
    final b = s.background;
    final now = [
      if (b is PresetBackground) 'bg:${b.key}',
      for (final slot in LensSlot.values)
        if (s.lenses[slot] case final id?) 'lens:$id',
      if (s.look.active) 'look:${s.look.id}',
    ];
    return copyWith(recent: [...now, ...recent.where((x) => !now.contains(x))].take(8).toList());
  }

  EffectsMemory toggleFavourite(String id) => copyWith(
    favourites: favourites.contains(id)
        ? [...favourites.where((x) => x != id)]
        : [id, ...favourites].take(40).toList(),
  );

  /// Saves, or replaces the one of the same name. Null without a name or
  /// when there are [maxLooks] already.
  EffectsMemory? saveLook(String name, EffectsSettings s, {required String newId}) {
    final clean = cleanName(name);
    if (clean.isEmpty) return null;
    final at = looks.indexWhere((l) => l.name.toLowerCase() == clean.toLowerCase());
    if (at < 0 && looks.length >= maxLooks) return null;
    final next = [...looks];
    if (at < 0) {
      next.add(MyLook(newId, clean, s));
    } else {
      next[at] = MyLook(looks[at].id, clean, s);
    }
    return copyWith(looks: next);
  }

  EffectsMemory deleteLook(String id) => copyWith(looks: [...looks.where((l) => l.id != id)]);

  Map<String, Object?> toJson() => {
    'v': 1,
    'last': last.toJson(),
    'keep': keep,
    'looks': [for (final l in looks) l.toJson()],
    'favourites': favourites,
    'recent': recent,
    'pictures': [for (final p in pictures) p.toJson()],
    'mode': mode.name,
  };

  static EffectsMemory clean(Object? raw) {
    final m = raw is Map ? raw : const {};
    List<Object?> list(String key) => m[key] is List ? m[key] as List : const [];
    List<String> ids(String key) => list(key).whereType<String>().toList();
    final keep = m['keep'] == true;
    final last = EffectsSettings.clean(m['last']);
    return EffectsMemory(
      keep: keep,
      last: keep ? last : EffectsSettings(background: last.background),
      looks: [
        for (final l in list('looks').whereType<Map>().take(maxLooks))
          if (l['id'] is String && l['name'] is String)
            MyLook(l['id'] as String, cleanName(l['name'] as String), EffectsSettings.clean(l['settings'])),
      ],
      favourites: ids('favourites'),
      recent: ids('recent'),
      pictures: [
        for (final p in list('pictures').whereType<Map>().take(maxPictures))
          if (p['id'] is String && p['name'] is String)
            MyPicture(p['id'] as String, cleanName(p['name'] as String)),
      ],
      mode: PerformanceMode.values.firstWhere((x) => x.name == m['mode'], orElse: () => PerformanceMode.auto),
    );
  }
}

abstract interface class EffectsStore {
  Future<EffectsMemory> load();

  /// False when the phone would not keep it.
  Future<bool> save(EffectsMemory memory);
}

class PhoneEffectsStore implements EffectsStore {
  const PhoneEffectsStore();
  static const key = 'neo.effects.v1';

  @override
  Future<EffectsMemory> load() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(key);
      return raw == null ? const EffectsMemory() : EffectsMemory.clean(jsonDecode(raw));
    } catch (_) {
      return const EffectsMemory();
    }
  }

  @override
  Future<bool> save(EffectsMemory memory) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      return await prefs.setString(key, jsonEncode(memory.toJson()));
    } catch (_) {
      return false;
    }
  }
}
