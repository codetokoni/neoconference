import 'dart:async';
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../design/brand.dart';
import '../design/components.dart';
import '../design/tokens.dart';
import 'effects_preview.dart';
import 'effects_settings.dart';
import 'effects_store.dart';
import 'video_effects.dart';

/// Where the sheet is open.
class EffectsPlace {
  const EffectsPlace({this.cameraOn = false, this.front = true, this.sharingScreen = false});

  /// The meeting's own camera is on. While it is off the sheet offers a
  /// private preview and never opens one by itself.
  final bool cameraOn;
  final bool front;

  /// Android shares the whole screen, this sheet included.
  final bool sharingScreen;

  static const beforeJoining = EffectsPlace();
}

/// "On: Background, Makeup", or null while everything is off.
String? effectsOnLabel(VideoEffects effects) {
  final groups = effects.applied.activeGroups;
  return groups.isEmpty ? null : 'On: ${groups.join(', ')}';
}

Future<void> openVideoEffectsSheet(
  BuildContext context,
  VideoEffects effects, {
  required EffectsPlace Function(WidgetRef ref) place,
}) {
  unawaited(effects.start().catchError((_) {}));
  return neoSheet(
    context,
    fullHeight: true,
    builder: (_) => Consumer(
      builder: (_, ref, _) => EffectsSheet(effects: effects, place: place(ref)),
    ),
  );
}

enum _Tab {
  background('Background'),
  touch('Touch up'),
  makeup('Makeup'),
  lenses('Lenses'),
  colour('Colour'),
  looks('My looks');

  const _Tab(this.label);
  final String label;
}

/// Video Effects: one sheet for everything that changes how the camera
/// looks, before joining and in the meeting.
///
/// What is chosen is a draft, seen only in the preview here. "Apply" uses it;
/// closing in any other way forgets it.
class EffectsSheet extends StatefulWidget {
  const EffectsSheet({super.key, required this.effects, required this.place, this.pickPicture});

  final VideoEffects effects;
  final EffectsPlace place;

  /// Path and name of a chosen file. Replaced in tests.
  final Future<({String path, String name})?> Function()? pickPicture;

  @override
  State<EffectsSheet> createState() => _EffectsSheetState();
}

class _EffectsSheetState extends State<EffectsSheet> with SingleTickerProviderStateMixin {
  VideoEffects get fx => widget.effects;
  EffectsSettings get draft => fx.draft;

  late final _tabs = TabController(length: _Tab.values.length, vsync: this)
    ..addListener(() => setState(() {}));
  final _name = TextEditingController();
  String _say = '';
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    // Not during this build: others are listening too.
    scheduleMicrotask(fx.beginDraft);
    fx.addListener(_onChange);
  }

  @override
  void didUpdateWidget(EffectsSheet old) {
    super.didUpdateWidget(old);
    // The real one is on: the private one has nothing left to do.
    if (widget.place.cameraOn && !old.place.cameraOn) fx.closePrivateCamera(this);
  }

  @override
  void dispose() {
    fx.removeListener(_onChange);
    _tabs.dispose();
    _name.dispose();
    fx.closePrivateCamera(this);
    scheduleMicrotask(fx.endDraft);
    super.dispose();
  }

  void _onChange() {
    if (mounted) setState(() {});
  }

  void _set(EffectsSettings s) {
    _say = '';
    fx.setDraft(s);
  }

  void _tell(String? message) {
    if (mounted) setState(() => _say = message ?? '');
  }

  Future<void> _apply() async {
    setState(() => _busy = true);
    try {
      final kept = await fx.apply(draft);
      if (!mounted) return;
      if (kept) return Navigator.of(context).pop();
      _tell('Used now. This phone could not keep it for next time.');
    } catch (_) {
      _tell('That could not be put on your camera. Try again, or turn your camera off and on.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final media = MediaQuery.of(context);
    return Padding(
      // The keyboard, while a look is being named.
      padding: EdgeInsets.only(bottom: media.viewInsets.bottom),
      child: SizedBox(
        height: media.size.height * 0.92,
        child: SafeArea(
          top: false,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _header(context),
              if (!fx.supported)
                const Expanded(
                  child: NeoEmptyState(
                    icon: Icons.auto_awesome_outlined,
                    title: 'Not on this device',
                    message: 'Video effects need a phone that can draw them. Your camera works as before.',
                  ),
                )
              else
                Expanded(
                  child: LayoutBuilder(
                    builder: (context, box) {
                      // A phone on its side: the picture beside the choices.
                      final wide = box.maxWidth > 600 && box.maxWidth > box.maxHeight * 1.2;
                      if (wide) {
                        return Row(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            SizedBox(width: box.maxWidth * 0.42, child: _preview(context)),
                            Expanded(child: _choices(context)),
                          ],
                        );
                      }
                      return Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          SizedBox(height: (box.maxHeight * 0.36).clamp(0.0, 340.0), child: _preview(context)),
                          Expanded(child: _choices(context)),
                        ],
                      );
                    },
                  ),
                ),
              if (fx.supported) _footer(context),
            ],
          ),
        ),
      ),
    );
  }

  Widget _header(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(NeoSpace.xl, NeoSpace.md, NeoSpace.sm, NeoSpace.sm),
    child: Row(
      children: [
        Expanded(child: Text('Video effects', style: Theme.of(context).textTheme.titleLarge)),
        if (fx.applied.any) ...[
          NeoPill('On', color: NeoTheme.of(context).success, dot: true),
          const SizedBox(width: NeoSpace.xs),
        ],
        IconButton(
          tooltip: 'Close without applying',
          icon: const Icon(Icons.close_rounded),
          onPressed: () => Navigator.of(context).pop(),
        ),
      ],
    ),
  );

  /* ---------------------------------------------------------------- */
  /* The preview                                                        */
  /* ---------------------------------------------------------------- */

  Widget _preview(BuildContext context) {
    final p = NeoTheme.of(context);
    final text = Theme.of(context).textTheme;
    final real = widget.place.cameraOn;
    final private = fx.camera == PrivateCameraState.on;
    final seeing = real || private;
    final loading =
        seeing &&
        fx.trouble == null &&
        ((draft.needsPerson && fx.status.person.name != 'on') || (draft.needsFace && fx.status.face.name == 'starting'));

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: NeoSpace.xl),
      child: Container(
        clipBehavior: Clip.antiAlias,
        decoration: BoxDecoration(
          color: p.surfaceAlt,
          borderRadius: BorderRadius.circular(NeoRadius.xl),
          border: Border.all(color: p.border),
        ),
        child: !seeing
            ? _cameraOff(context)
            : Stack(
                fit: StackFit.expand,
                children: [
                  EffectsPreview(effects: fx, mirrored: real ? widget.place.front : fx.front),
                  Positioned(
                    left: NeoSpace.sm,
                    top: NeoSpace.sm,
                    child: _Chip(fx.comparing ? 'Before' : 'Only you see this'),
                  ),
                  if (loading)
                    const Positioned(
                      left: NeoSpace.sm,
                      bottom: NeoSpace.sm,
                      child: _Chip('Getting effects ready…'),
                    ),
                  if (!real)
                    Positioned(
                      right: NeoSpace.xs,
                      top: NeoSpace.xs,
                      child: IconButton(
                        // Over a picture of any colour, like the chips beside it.
                        style: IconButton.styleFrom(
                          backgroundColor: const Color(0xB3000000),
                          foregroundColor: Colors.white,
                        ),
                        tooltip: 'Turn the camera round',
                        onPressed: fx.flipPrivateCamera,
                        icon: const Icon(Icons.cameraswitch_outlined, size: 20),
                      ),
                    ),
                  Positioned(right: NeoSpace.sm, bottom: NeoSpace.sm, child: _compare(text)),
                ],
              ),
      ),
    );
  }

  Widget _cameraOff(BuildContext context) {
    final p = NeoTheme.of(context);
    final text = Theme.of(context).textTheme;
    final failed = fx.camera == PrivateCameraState.failed;
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(NeoSpace.md),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              failed
                  ? 'Your camera could not be opened. Check that NeoLinguaMeet may use it and that no other app is using it.'
                  : 'Your camera is off. Applying a look does not turn it on.',
              textAlign: TextAlign.center,
              style: text.bodyMedium,
            ),
            const SizedBox(height: NeoSpace.sm),
            OutlinedButton.icon(
              onPressed: fx.camera == PrivateCameraState.opening ? null : () => fx.openPrivateCamera(this),
              icon: const Icon(Icons.videocam_outlined, size: 18),
              label: Text(failed ? 'Try again' : 'Preview with my camera'),
            ),
            Text('Only you will see it.', style: text.bodySmall?.copyWith(color: p.textMuted)),
          ],
        ),
      ),
    );
  }

  Widget _compare(TextTheme text) => Semantics(
    button: true,
    toggled: fx.comparing,
    label: 'Show the camera without effects',
    // Holding is not possible with a screen reader: there it switches.
    onTap: () => fx.comparing = !fx.comparing,
    excludeSemantics: true,
    child: Listener(
      onPointerDown: (_) => fx.comparing = true,
      onPointerUp: (_) => fx.comparing = false,
      onPointerCancel: (_) => fx.comparing = false,
      child: const SizedBox(
        height: NeoSpace.minTouch,
        child: Align(alignment: Alignment.bottomRight, widthFactor: 1, child: _Chip('Hold to compare')),
      ),
    ),
  );

  /* ---------------------------------------------------------------- */
  /* The choices                                                        */
  /* ---------------------------------------------------------------- */

  bool _isOn(_Tab t) => switch (t) {
    _Tab.background => draft.background.active,
    _Tab.touch => draft.touchUp.active,
    _Tab.makeup => draft.makeup.active,
    _Tab.lenses => draft.lenses.active,
    _Tab.colour => draft.look.active,
    _Tab.looks => false,
  };

  Widget _choices(BuildContext context) {
    final p = NeoTheme.of(context);
    final tab = _Tab.values[_tabs.index];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        TabBar(
          controller: _tabs,
          isScrollable: true,
          tabAlignment: TabAlignment.start,
          padding: const EdgeInsets.symmetric(horizontal: NeoSpace.sm),
          tabs: [
            for (final t in _Tab.values)
              Tab(
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(t.label),
                    if (_isOn(t))
                      Semantics(
                        label: 'on',
                        child: Container(
                          margin: const EdgeInsets.only(left: 6),
                          width: 6,
                          height: 6,
                          decoration: BoxDecoration(color: p.success, shape: BoxShape.circle),
                        ),
                      ),
                  ],
                ),
              ),
          ],
        ),
        Expanded(
          child: ListView(
            // Each tab starts at its top.
            key: ValueKey(tab),
            padding: const EdgeInsets.fromLTRB(NeoSpace.xl, NeoSpace.md, NeoSpace.xl, NeoSpace.lg),
            children: [
              if (widget.place.sharingScreen)
                const Padding(
                  padding: EdgeInsets.only(bottom: NeoSpace.md),
                  child: NeoBanner(
                    icon: Icons.screen_share_outlined,
                    tone: NeoBannerTone.warning,
                    message: 'You are sharing your screen, so people can see this preview.',
                  ),
                ),
              if (fx.trouble case final t? when widget.place.cameraOn || fx.camera == PrivateCameraState.on)
                Padding(
                  padding: const EdgeInsets.only(bottom: NeoSpace.md),
                  child: EffectsTroubleCard(effects: fx, trouble: t),
                ),
              ...switch (tab) {
                _Tab.background => _background(),
                _Tab.touch => _touch(),
                _Tab.makeup => _makeup(),
                _Tab.lenses => _lenses(),
                _Tab.colour => _colour(),
                _Tab.looks => _looks(),
              },
            ],
          ),
        ),
      ],
    );
  }

  Widget _heading(String s) => Padding(
    padding: const EdgeInsets.only(top: NeoSpace.lg, bottom: NeoSpace.sm),
    child: Semantics(header: true, child: Text(s, style: Theme.of(context).textTheme.titleSmall)),
  );

  Widget _note(String s) => Padding(
    padding: const EdgeInsets.only(bottom: NeoSpace.sm),
    child: Text(
      s,
      style: Theme.of(context).textTheme.bodySmall?.copyWith(color: NeoTheme.of(context).textMuted),
    ),
  );

  /// One tile for a "lens:crown", "bg:office" or "look:warm", wherever it is
  /// shown. Null for one this version does not have.
  Widget? _tile(String id) {
    final at = id.indexOf(':');
    if (at < 0) return null;
    final kind = id.substring(0, at);
    final key = id.substring(at + 1);
    final (String, bool, String, VoidCallback)? found = switch (kind) {
      'bg' => switch (backgroundPresets.where((b) => b.key == key).firstOrNull) {
        final b? => (
          b.label,
          draft.background is PresetBackground && (draft.background as PresetBackground).key == key,
          'background',
          () => _set(draft.copyWith(background: PresetBackground(key))),
        ),
        null => null,
      },
      'lens' => switch (lensCatalogue.where((l) => l.id == key).firstOrNull) {
        final l? => (
          l.label,
          draft.lenses.isWorn(key),
          'lens',
          () => _set(draft.copyWith(lenses: draft.lenses.toggled(l))),
        ),
        null => null,
      },
      'look' => switch (looks.where((l) => l.id == key).firstOrNull) {
        final l? => (
          l.label,
          draft.look.id == key,
          'look',
          () => _set(draft.copyWith(look: ColourLook(key, draft.look.active ? draft.look.amount : 100))),
        ),
        null => null,
      },
      _ => null,
    };
    if (found == null) return null;
    final (label, on, art, tap) = found;
    return EffectTile(
      label: label,
      on: on,
      onTap: tap,
      star: fx.memory.favourites.contains(id),
      onStar: () => fx.toggleFavourite(id),
      child: _Thumb(fx.thumbnail(art, key), contain: kind == 'lens'),
    );
  }

  Widget _tiles(Iterable<String> ids) => _Tiles([for (final id in ids) ?_tile(id)]);

  List<Widget> _background() {
    final p = NeoTheme.of(context);
    final b = draft.background;
    void use(EffectBackground next) => _set(draft.copyWith(background: next));
    final other = b is ColourBackground && !colourBackgrounds.contains(b.colour);
    return [
      _Tiles([
        EffectTile(
          label: 'None',
          on: !b.active,
          onTap: () => use(const NoBackground()),
          child: Icon(Icons.block_rounded, color: p.textMuted),
        ),
        for (final (label, amount) in [
          ('Light blur', blurLevels.light),
          ('Medium blur', blurLevels.medium),
          ('Strong blur', blurLevels.strong),
        ])
          EffectTile(
            label: label,
            on: b is BlurBackground && b.amount == amount,
            onTap: () => use(BlurBackground(amount)),
            child: Icon(Icons.blur_on_rounded, size: 18 + amount / 5, color: p.primary),
          ),
      ]),
      if (b is BlurBackground)
        // At nothing there is no background at all, and the room would show.
        EffectSlider(label: 'Blur', value: b.amount, min: 5, onChanged: (v) => use(BlurBackground(v))),
      _heading('Places'),
      _tiles(backgroundPresets.map((x) => 'bg:${x.key}')),
      _heading('Your pictures'),
      _note('Kept on this phone. Your organisation’s branded picture goes here.'),
      _Tiles([
        for (final pic in fx.memory.pictures)
          EffectTile(
            label: pic.name,
            on: b is CustomBackground && b.id == pic.id,
            onTap: () => use(CustomBackground(pic.id, contain: b is CustomBackground && b.contain)),
            onDelete: () async => _tell(await fx.removePicture(pic.id)),
            child: _Thumb(fx.thumbnail('picture', pic.id)),
          ),
        EffectTile(
          label: 'Add picture',
          on: false,
          onTap: _addPicture,
          child: Icon(Icons.add_photo_alternate_outlined, color: p.primary),
        ),
      ]),
      if (b is CustomBackground) ...[
        const SizedBox(height: NeoSpace.md),
        SegmentedButton<bool>(
          segments: const [
            ButtonSegment(value: false, label: Text('Fill the frame')),
            ButtonSegment(value: true, label: Text('Show all of it')),
          ],
          selected: {b.contain},
          onSelectionChanged: (v) => use(CustomBackground(b.id, contain: v.first)),
        ),
        const SizedBox(height: NeoSpace.sm),
        _note('Your preview is mirrored. Other people see words the right way round.'),
      ],
      _heading('Plain colour'),
      Wrap(
        children: [
          for (final c in colourBackgrounds)
            _Swatch(
              color: Color(parseHex(c)),
              label: _colourNames[c] ?? c,
              on: b is ColourBackground && b.colour == c,
              onTap: () => use(ColourBackground(c)),
            ),
          if (other)
            _Swatch(color: Color(parseHex(b.colour)), label: 'Your colour ${b.colour}', on: true, onTap: _ownColour),
          TextButton(onPressed: _ownColour, child: const Text('Other')),
        ],
      ),
    ];
  }

  Future<void> _addPicture() async {
    final pick = widget.pickPicture ?? _pick;
    try {
      final file = await pick();
      if (file == null || !mounted) return;
      _tell(await fx.addPicture(file.path, file.name));
    } catch (_) {
      _tell('That file could not be opened as a picture.');
    }
  }

  static Future<({String path, String name})?> _pick() async {
    final file = (await FilePicker.pickFiles(type: FileType.image)).firstOrNull;
    final path = file?.path;
    return file == null || path == null ? null : (path: path, name: file.name);
  }

  Future<void> _ownColour() async {
    final now = draft.background;
    final chosen = await showDialog<String>(
      context: context,
      builder: (_) => _ColourDialog(start: now is ColourBackground ? now.colour : '#0e7490'),
    );
    if (chosen != null && mounted) _set(draft.copyWith(background: ColourBackground(chosen)));
  }

  List<Widget> _touch() {
    final t = draft.touchUp;
    void use(TouchUp next) => _set(draft.copyWith(touchUp: next));
    bool same(TouchUp o) => TouchUpKey.values.every((k) => t[k] == o[k]);
    return [
      _Choices([
        ('Off', !t.active, () => use(TouchUp.off)),
        for (final x in touchUpPresets) (x.label, same(x.values), () => use(x.values)),
      ]),
      for (final k in TouchUpKey.values)
        EffectSlider(
          label: k.label,
          hint: k == TouchUpKey.smooth ? 'Keeps the texture of your skin' : null,
          value: t[k],
          centred: k.off == 50,
          onChanged: (v) => use(t.withValue(k, v)),
        ),
    ];
  }

  List<Widget> _makeup() {
    final m = draft.makeup;
    void use(Makeup next) => _set(draft.copyWith(makeup: next));
    bool same(Makeup o) =>
        ShadedKey.values.every((k) => m.of(k).amount == o.of(k).amount && m.of(k).shade == o.of(k).shade) &&
        PlainMakeupKey.values.every((k) => m.amount(k) == o.amount(k));
    return [
      _Choices([
        ('Off', !m.active, () => use(Makeup.off)),
        for (final x in makeupPresets) (x.label, same(x.values), () => use(x.values)),
      ]),
      for (final k in ShadedKey.values) ...[
        EffectSlider(label: k.label, value: m.of(k).amount, onChanged: (v) => use(m.withShaded(k, amount: v))),
        Semantics(
          container: true,
          label: '${k.label} shade',
          child: Wrap(
            children: [
              for (final s in shades[k]!)
                _Swatch(
                  color: Color(s.argb),
                  label: s.label,
                  on: m.of(k).amount > 0 && m.of(k).shade == s.id,
                  // Picking a shade shows it: at nothing there is nothing to see.
                  onTap: () => use(m.withShaded(k, shade: s.id, amount: m.of(k).amount == 0 ? 50 : null)),
                ),
            ],
          ),
        ),
      ],
      for (final k in PlainMakeupKey.values)
        EffectSlider(label: k.label, value: m.amount(k), onChanged: (v) => use(m.withAmount(k, v))),
    ];
  }

  List<Widget> _lenses() => [
    _note('Wear one of each kind together: glasses, a hat, a mask and something in the air.'),
    _Choices([
      ('Take everything off', !draft.lenses.active, () => _set(draft.copyWith(lenses: Lenses.off))),
    ]),
    for (final c in LensCategory.values) ...[
      _heading(c.label),
      _tiles(lensCatalogue.where((l) => l.category == c).map((l) => 'lens:${l.id}')),
    ],
  ];

  List<Widget> _colour() => [
    if (draft.look.id != 'original')
      EffectSlider(
        label: 'Strength',
        value: draft.look.amount,
        onChanged: (v) => _set(draft.copyWith(look: ColourLook(draft.look.id, v))),
      ),
    _tiles(looks.map((l) => 'look:${l.id}')),
  ];

  List<Widget> _looks() {
    final p = NeoTheme.of(context);
    final memory = fx.memory;
    return [
      if (memory.looks.isEmpty)
        _note('Save what you have chosen, and use it again with one tap before you join.'),
      for (final l in memory.looks)
        ListTile(
          contentPadding: EdgeInsets.zero,
          selected: l.settings == draft,
          leading: Icon(l.settings == draft ? Icons.check_circle_rounded : Icons.auto_awesome_outlined),
          title: Text(l.name),
          subtitle: Text(l.settings.any ? l.settings.activeGroups.join(', ') : 'Everything off'),
          onTap: () => _set(l.settings),
          trailing: IconButton(
            tooltip: 'Delete ${l.name}',
            icon: const Icon(Icons.delete_outline_rounded),
            onPressed: () => fx.deleteLook(l.id),
          ),
        ),
      const SizedBox(height: NeoSpace.sm),
      TextField(
        controller: _name,
        maxLength: maxNameLength,
        textCapitalization: TextCapitalization.words,
        decoration: const InputDecoration(labelText: 'Save these choices as'),
      ),
      _Choices([
        for (final n in lookNames)
          if (!memory.looks.any((l) => l.name == n)) (n, false, () => setState(() => _name.text = n)),
      ]),
      const SizedBox(height: NeoSpace.sm),
      FilledButton.tonal(
        onPressed: () async {
          final problem = await fx.saveLook(_name.text);
          if (!mounted) return;
          if (problem == null) _name.clear();
          _tell(problem ?? 'Look saved.');
        },
        child: const Text('Save look'),
      ),
      if (memory.favourites.isNotEmpty) ...[_heading('Favourites'), _tiles(memory.favourites)],
      if (memory.recent.isNotEmpty) ...[_heading('Recently used'), _tiles(memory.recent)],
      _heading('On this phone'),
      SwitchListTile(
        contentPadding: EdgeInsets.zero,
        value: memory.keep,
        onChanged: fx.setKeep,
        title: const Text('Keep my touch up, makeup, lenses and colour for next time'),
        subtitle: const Text('Your background is always kept.'),
      ),
      _heading('Quality'),
      RadioGroup<PerformanceMode>(
        groupValue: memory.mode,
        onChanged: (m) => fx.setMode(m!),
        child: Column(
          children: [
            for (final m in PerformanceMode.values)
              RadioListTile<PerformanceMode>(
                contentPadding: EdgeInsets.zero,
                value: m,
                title: Text(m.label),
                subtitle: Text(
                  m == PerformanceMode.auto && memory.mode == m
                      ? 'Using ${_levelWords[fx.level.name]} now'
                      : m.note,
                  style: TextStyle(color: p.textMuted),
                ),
              ),
          ],
        ),
      ),
    ];
  }

  /* ---------------------------------------------------------------- */
  /* The end                                                            */
  /* ---------------------------------------------------------------- */

  Widget _footer(BuildContext context) {
    final p = NeoTheme.of(context);
    final text = Theme.of(context).textTheme;
    final groups = draft.activeGroups;
    final bare = fx.applied.needsPerson && !draft.needsPerson;
    return Container(
      padding: const EdgeInsets.fromLTRB(NeoSpace.xl, NeoSpace.sm, NeoSpace.xl, NeoSpace.sm),
      decoration: BoxDecoration(border: Border(top: BorderSide(color: p.border))),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Semantics(
            liveRegion: true,
            child: Text(
              _say.isNotEmpty
                  ? _say
                  : bare
                  ? 'Applying shows the room behind you.'
                  : groups.isEmpty
                  ? 'Everything is off'
                  : 'Chosen: ${groups.join(', ')}',
              maxLines: 3,
              overflow: TextOverflow.ellipsis,
              style: text.bodySmall?.copyWith(color: bare && _say.isEmpty ? p.warning : p.textMuted),
            ),
          ),
          const SizedBox(height: NeoSpace.xs),
          // Two lines where the words are large.
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            children: [
              TextButton(
                onPressed: draft == EffectsSettings.off ? null : () => _set(EffectsSettings.off),
                child: const Text('Reset all'),
              ),
              Wrap(
                spacing: NeoSpace.sm,
                children: [
                  TextButton(onPressed: () => Navigator.of(context).pop(), child: const Text('Cancel')),
                  FilledButton(
                    // The app's own is as wide as it can be.
                    style: FilledButton.styleFrom(minimumSize: const Size(104, NeoSpace.minTouch)),
                    onPressed: _busy || draft == fx.applied ? null : _apply,
                    child: Text(_busy ? 'Applying…' : 'Apply'),
                  ),
                ],
              ),
            ],
          ),
        ],
      ),
    );
  }
}

const _levelWords = {'high': 'high quality', 'balanced': 'balanced', 'saver': 'power saving'};
const _colourNames = {
  '#0b1d2a': 'Midnight',
  '#f4f6f8': 'White',
  '#0e7490': 'Teal',
  '#1d4d3a': 'Forest',
  '#4c1d5f': 'Purple',
  '#7f1d1d': 'Wine',
  '#00b140': 'Green screen',
};

/// Words over the picture, readable on any of them.
class _Chip extends StatelessWidget {
  const _Chip(this.label);
  final String label;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
    decoration: BoxDecoration(color: const Color(0xB3000000), borderRadius: BorderRadius.circular(NeoRadius.pill)),
    child: Text(label, style: Theme.of(context).textTheme.labelSmall?.copyWith(color: Colors.white)),
  );
}

/// 0 to 100, with its number. [centred]: 50 is "leave it alone" and reads 0.
class EffectSlider extends StatelessWidget {
  const EffectSlider({
    super.key,
    required this.label,
    required this.value,
    required this.onChanged,
    this.hint,
    this.centred = false,
    this.min = 0,
  });

  final String label;
  final String? hint;
  final int value;
  final bool centred;
  final int min;
  final ValueChanged<int> onChanged;

  @override
  Widget build(BuildContext context) {
    final p = NeoTheme.of(context);
    final text = Theme.of(context).textTheme;
    String words(int v) => centred ? (v > 50 ? '+${v - 50}' : '${v - 50}') : '$v';
    return Padding(
      padding: const EdgeInsets.only(top: NeoSpace.sm),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          ExcludeSemantics(
            child: Row(
              children: [
                Expanded(child: Text(label, style: text.bodyMedium)),
                Text(words(value), style: text.labelMedium?.copyWith(color: p.textMuted)),
              ],
            ),
          ),
          if (hint != null) Text(hint!, style: text.bodySmall?.copyWith(color: p.textMuted)),
          // One thing to a screen reader: the slider with its name.
          MergeSemantics(
            child: Semantics(
              label: label,
              child: Slider(
                padding: const EdgeInsets.symmetric(vertical: NeoSpace.md),
                value: value.clamp(min, 100).toDouble(),
                min: min.toDouble(),
                max: 100,
                semanticFormatterCallback: (v) => words(v.round()),
                onChanged: (v) => onChanged(v.round()),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// A row of words, one of them chosen.
class _Choices extends StatelessWidget {
  const _Choices(this.items);
  final List<(String, bool, VoidCallback)> items;

  @override
  Widget build(BuildContext context) => Wrap(
    spacing: NeoSpace.sm,
    children: [
      for (final (label, on, tap) in items)
        ChoiceChip(label: Text(label), selected: on, onSelected: (_) => tap()),
    ],
  );
}

class _Swatch extends StatelessWidget {
  const _Swatch({required this.color, required this.label, required this.on, required this.onTap});
  final Color color;
  final String label;
  final bool on;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final p = NeoTheme.of(context);
    return Tooltip(
      message: label,
      excludeFromSemantics: true,
      child: Semantics(
        button: true,
        selected: on,
        label: label,
        child: InkResponse(
          onTap: onTap,
          radius: 24,
          child: SizedBox.square(
            dimension: NeoSpace.minTouch,
            child: Center(
              child: Container(
                width: 32,
                height: 32,
                decoration: BoxDecoration(
                  color: color,
                  shape: BoxShape.circle,
                  border: Border.all(color: on ? p.primary : p.borderStrong, width: on ? 3 : 1),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Tiles in even columns that fit the width.
class _Tiles extends StatelessWidget {
  const _Tiles(this.children);
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, box) {
      const gap = NeoSpace.sm;
      final n = (box.maxWidth / 104).floor().clamp(2, 8);
      final w = (box.maxWidth - gap * (n - 1)) / n;
      return Wrap(
        spacing: gap,
        runSpacing: gap,
        children: [for (final c in children) SizedBox(width: w - 0.01, child: c)],
      );
    },
  );
}

class EffectTile extends StatelessWidget {
  const EffectTile({
    super.key,
    required this.label,
    required this.on,
    required this.onTap,
    required this.child,
    this.star,
    this.onStar,
    this.onDelete,
  });

  final String label;
  final bool on;
  final VoidCallback onTap;
  final Widget child;
  final bool? star;
  final VoidCallback? onStar;
  final VoidCallback? onDelete;

  @override
  Widget build(BuildContext context) {
    final p = NeoTheme.of(context);
    final starred = star ?? false;
    return Stack(
      children: [
        Semantics(
          button: true,
          selected: on,
          label: label,
          excludeSemantics: true,
          onTap: onTap,
          child: InkWell(
            onTap: onTap,
            borderRadius: BorderRadius.circular(NeoRadius.md),
            child: Column(
              children: [
                AspectRatio(
                  aspectRatio: 4 / 3,
                  child: Container(
                    clipBehavior: Clip.antiAlias,
                    decoration: BoxDecoration(
                      color: p.surfaceAlt,
                      borderRadius: BorderRadius.circular(NeoRadius.md),
                    ),
                    // Over the picture, so choosing does not move it.
                    foregroundDecoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(NeoRadius.md),
                      border: Border.all(color: on ? p.primary : p.border, width: on ? 2.5 : 1),
                    ),
                    alignment: Alignment.center,
                    child: child,
                  ),
                ),
                const SizedBox(height: NeoSpace.xs),
                Text(
                  label,
                  maxLines: 2,
                  textAlign: TextAlign.center,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.labelSmall?.copyWith(color: on ? p.primary : p.textMuted),
                ),
              ],
            ),
          ),
        ),
        if (onStar != null || onDelete != null)
          Positioned(
            right: 0,
            top: 0,
            child: Semantics(
              button: true,
              label: onDelete != null
                  ? 'Delete $label'
                  : starred
                  ? 'Remove $label from favourites'
                  : 'Add $label to favourites',
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: onDelete ?? onStar,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 6, 6, 12),
                  child: Container(
                    padding: const EdgeInsets.all(4),
                    decoration: const BoxDecoration(color: Color(0x99000000), shape: BoxShape.circle),
                    child: Icon(
                      onDelete != null
                          ? Icons.delete_outline_rounded
                          : starred
                          ? Icons.star_rounded
                          : Icons.star_border_rounded,
                      size: 16,
                      color: starred ? const Color(0xFFFFD54F) : Colors.white,
                    ),
                  ),
                ),
              ),
            ),
          ),
      ],
    );
  }
}

class _Thumb extends StatelessWidget {
  const _Thumb(this.picture, {this.contain = false});
  final Future<Uint8List?> picture;
  final bool contain;

  @override
  Widget build(BuildContext context) => FutureBuilder(
    future: picture,
    builder: (context, snap) {
      final bytes = snap.data;
      if (bytes == null) {
        return Icon(Icons.image_outlined, color: NeoTheme.of(context).textFaint);
      }
      final image = Image.memory(
        bytes,
        fit: contain ? BoxFit.contain : BoxFit.cover,
        width: double.infinity,
        height: double.infinity,
        gaplessPlayback: true,
        excludeFromSemantics: true,
        errorBuilder: (_, _, _) => const SizedBox.shrink(),
      );
      return contain ? Padding(padding: const EdgeInsets.all(NeoSpace.sm), child: image) : image;
    },
  );
}

/// A company's own colour, by the code its designers gave out.
class _ColourDialog extends StatefulWidget {
  const _ColourDialog({required this.start});
  final String start;

  @override
  State<_ColourDialog> createState() => _ColourDialogState();
}

class _ColourDialogState extends State<_ColourDialog> {
  late final _code = TextEditingController(text: widget.start);

  @override
  void dispose() {
    _code.dispose();
    super.dispose();
  }

  String? get _clean {
    final t = _code.text.trim().replaceFirst('#', '').toLowerCase();
    return RegExp(r'^[0-9a-f]{6}$').hasMatch(t) ? '#$t' : null;
  }

  @override
  Widget build(BuildContext context) {
    final c = _clean;
    return AlertDialog(
      title: const Text('Your colour'),
      content: TextField(
        controller: _code,
        autofocus: true,
        maxLength: 7,
        onChanged: (_) => setState(() {}),
        decoration: InputDecoration(
          labelText: 'Colour code',
          hintText: '#0e7490',
          errorText: c == null ? 'Six letters or numbers, like #0e7490' : null,
          suffixIcon: c == null ? null : Icon(Icons.circle, color: Color(parseHex(c))),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(
          style: FilledButton.styleFrom(minimumSize: const Size(88, NeoSpace.minTouch)),
          onPressed: c == null ? null : () => Navigator.pop(context, c),
          child: const Text('Use it'),
        ),
      ],
    );
  }
}
