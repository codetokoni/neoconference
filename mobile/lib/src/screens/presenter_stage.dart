import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart' show CustomSemanticsAction;

import '../design/brand.dart';
import '../design/components.dart';
import '../design/tokens.dart';
import '../meetings/presenter_view.dart';
import '../meetings/room_view.dart';
import '../room/big_meeting.dart';
import 'meeting_stage.dart';

/// A shared screen with its presenter's camera beside it.
///
/// The whole shared frame is always visible: nothing is drawn over it but the
/// floating camera, which the viewer asked for and can move. What a tile
/// draws over a face (name, role, menu) is in the line above it here,
/// because on a slide it covered the heading.
///
/// The screen and the face stay the same two children of one Stack in every
/// layout and only their boxes change, so changing layout or rotating does
/// not restart either video.
class PresenterStage extends StatefulWidget {
  const PresenterStage({
    super.key,
    required this.room,
    required this.memory,
    this.controls = true,
    this.onPerson,
    this.onUnpin,
  });

  /// The meeting as the stage sees it; its focus is the presenter.
  final RoomView room;
  final StageMemory memory;

  /// The meeting's controls are showing. Without them this is the clean view:
  /// no line above the screen, and a tap only brings the controls back.
  final bool controls;
  final void Function(PersonView person)? onPerson;
  final VoidCallback? onUnpin;

  @override
  State<PresenterStage> createState() => _PresenterStageState();
}

class _PresenterStageState extends State<PresenterStage> {
  /// Under a finger the camera follows it, with no animation behind.
  bool _held = false;

  @override
  Widget build(BuildContext context) {
    final room = widget.room, memory = widget.memory;
    final who = room.focus!;
    final layout = memory.presenter;
    // Theirs or nobody's: a face that is off, hidden or not here yet leaves
    // the screen the space.
    final face = layout != PresenterLayout.content && who.camera != null ? who.asPinned : null;
    // The pinned row steps aside for a share, so its people come first here.
    final others = rolesFirst(room.others, (o) => o.pinRank);

    return PresenterWanted(
      id: layout == PresenterLayout.content || who.videoHidden || who.isMe ? null : who.id,
      child: Column(
        children: [
          if (room.pinned != null)
            Padding(
              padding: const EdgeInsets.only(top: NeoSpace.sm),
              child: UnpinChip(onUnpin: widget.onUnpin),
            ),
          if (widget.controls)
            _ShareLine(room: room, memory: memory, who: who, onPerson: widget.onPerson),
          Expanded(
            child: LayoutBuilder(
              builder: (context, box) {
                final places = StagePlaces.of(
                  box.biggest,
                  layout: layout,
                  face: face != null,
                  others: others.isNotEmpty,
                  float: memory.float,
                );
                return _stack(context, places, who, face, others, layout);
              },
            ),
          ),
        ],
      ),
    );
  }

  Widget _stack(
    BuildContext context,
    StagePlaces places,
    PersonView who,
    PersonView? face,
    List<PersonView> others,
    PresenterLayout layout,
  ) {
    final memory = widget.memory;
    final floating = layout == PresenterLayout.floating;
    final faceLarge = face != null && layout == PresenterLayout.focus;
    final shape = floating ? memory.float.shape : FaceShape.rounded;
    final duration = _held || MediaQuery.disableAnimationsOf(context) ? Duration.zero : NeoMotion.base;
    // The small one, screen or face, comes forward on a tap. Not in the clean
    // view, where a tap means "show me the controls".
    final swap = widget.controls && face != null && !floating ? memory.swap : null;

    return Stack(
      children: [
        if (places.strip case final strip?)
          Positioned.fromRect(
            key: const ValueKey('others'),
            rect: strip,
            child: Filmstrip(people: others, axis: places.stripAxis, onPerson: widget.onPerson),
          ),
        AnimatedPositioned.fromRect(
          key: const ValueKey('share'),
          rect: places.share,
          duration: duration,
          curve: NeoMotion.curve,
          child: GestureDetector(
            onTap: faceLarge ? swap : null,
            child: _Screen(who: who),
          ),
        ),
        if (face != null)
          AnimatedPositioned.fromRect(
            key: const ValueKey('face'),
            rect: places.face!,
            duration: duration,
            curve: NeoMotion.curve,
            child: _Movable(
              enabled: floating,
              memory: memory,
              area: places.share,
              name: who.isMe ? 'your' : who.name,
              onHeld: (held) => setState(() => _held = held),
              child: GestureDetector(
                onTap: faceLarge ? null : swap,
                child: ParticipantTile(
                  person: face,
                  inWindow: true,
                  centerName: shape == FaceShape.circle,
                  radius: switch (shape) {
                    FaceShape.rectangle => 0,
                    FaceShape.rounded => NeoRadius.md,
                    FaceShape.circle => NeoRadius.pill,
                  },
                  onLongPress: widget.onPerson,
                ),
              ),
            ),
          ),
      ],
    );
  }
}

/// The shared frame, whole, on black. The renderer fits it inside (contain)
/// and LiveKit never mirrors a screen.
class _Screen extends StatelessWidget {
  const _Screen({required this.who});
  final PersonView who;

  @override
  Widget build(BuildContext context) {
    final p = NeoTheme.of(context);
    return Semantics(
      container: true,
      label: who.isMe ? 'Your shared screen' : 'Screen shared by ${who.name}',
      child: ColoredBox(
        color: Colors.black,
        child: SizedBox.expand(
          // Taps are the stage's: the renderer of this phone's own screen
          // would take them for "focus the camera here".
          child: IgnorePointer(
            child: who.video ?? Center(child: Icon(Icons.screen_share_rounded, size: 48, color: p.textFaint)),
          ),
        ),
      ),
    );
  }
}

/// Lets the floating camera be moved, resized and, by a screen reader, sent
/// to a corner. In the other layouts it only holds its place in the tree, so
/// the camera inside is not restarted when the layout changes.
class _Movable extends StatelessWidget {
  const _Movable({
    required this.enabled,
    required this.memory,
    required this.area,
    required this.name,
    required this.onHeld,
    required this.child,
  });

  final bool enabled;
  final StageMemory memory;
  final Rect area;
  final String name;
  final ValueChanged<bool> onHeld;
  final Widget child;

  void _letGo() {
    onHeld(false);
    memory.float = memory.float.inCorner;
  }

  @override
  Widget build(BuildContext context) {
    final place = memory.float;
    // The handle is on the corner towards the middle of the stage, so
    // pulling it always has somewhere to go.
    final right = place.x >= 0.5, bottom = place.y >= 0.5;
    return Semantics(
      container: true,
      label: enabled ? "${name == 'your' ? 'Your' : "$name's"} floating camera" : null,
      customSemanticsActions: !enabled
          ? null
          : {
              for (final c in corners)
                CustomSemanticsAction(label: 'Move to the ${c.label.toLowerCase()}'): () =>
                    memory.float = memory.float.copyWith(x: c.x, y: c.y),
            },
      child: GestureDetector(
        onPanStart: enabled ? (_) => onHeld(true) : null,
        onPanUpdate: enabled ? (d) => memory.float = memory.float.moved(d.delta, area) : null,
        onPanEnd: enabled ? (_) => _letGo() : null,
        onPanCancel: enabled ? _letGo : null,
        child: Stack(
          fit: StackFit.expand,
          children: [
            child,
            if (enabled)
              Align(
                alignment: Alignment(right ? -1 : 1, bottom ? -1 : 1),
                child: GestureDetector(
                  key: const ValueKey('face-resize'),
                  behavior: HitTestBehavior.opaque,
                  onPanStart: (_) => onHeld(true),
                  onPanUpdate: (d) =>
                      memory.float = memory.float.widened(right ? -d.delta.dx : d.delta.dx, area),
                  onPanEnd: (_) => _letGo(),
                  onPanCancel: _letGo,
                  child: SizedBox.square(
                    dimension: NeoSpace.minTouch,
                    child: Center(
                      child: DecoratedBox(
                        decoration: BoxDecoration(
                          color: Colors.black.withValues(alpha: 0.55),
                          shape: BoxShape.circle,
                        ),
                        child: Padding(
                          padding: const EdgeInsets.all(NeoSpace.xs),
                          child: RotatedBox(
                            quarterTurns: right == bottom ? 1 : 0,
                            child: const Icon(Icons.open_in_full_rounded, size: 14, color: Colors.white),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }

  static const corners = [
    (x: 0.0, y: 0.0, label: 'Top left', icon: Icons.north_west_rounded),
    (x: 1.0, y: 0.0, label: 'Top right', icon: Icons.north_east_rounded),
    (x: 0.0, y: 1.0, label: 'Bottom left', icon: Icons.south_west_rounded),
    (x: 1.0, y: 1.0, label: 'Bottom right', icon: Icons.south_east_rounded),
  ];
}

/// Above the shared screen, never on it: whose it is (or which, when there
/// are several), the way back to a hidden face, and the layouts.
class _ShareLine extends StatelessWidget {
  const _ShareLine({required this.room, required this.memory, required this.who, this.onPerson});

  final RoomView room;
  final StageMemory memory;
  final PersonView who;
  final void Function(PersonView person)? onPerson;

  @override
  Widget build(BuildContext context) {
    final p = NeoTheme.of(context);
    final text = Theme.of(context).textTheme;
    final shares = room.sharers;
    final hidden = memory.presenter == PresenterLayout.content;
    // Only my own screen here: the presenter bar already says so and has the
    // layouts.
    if (shares.length == 1 && who.isMe && !hidden) return const SizedBox.shrink();

    return ConstrainedBox(
      constraints: const BoxConstraints(minHeight: NeoSpace.minTouch),
      child: Padding(
        padding: const EdgeInsets.only(left: NeoSpace.md),
        child: Row(
          children: [
            Icon(Icons.screen_share_rounded, size: 18, color: p.info),
            const SizedBox(width: NeoSpace.sm),
            Expanded(
              child: shares.length == 1
                  ? Text(
                      who.isMe ? 'You are sharing' : '${who.name} is sharing',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: text.labelMedium?.copyWith(color: p.text),
                    )
                  : SingleChildScrollView(
                      scrollDirection: Axis.horizontal,
                      child: Row(
                        children: [
                          // By person, not by name: two people may share one.
                          for (final s in shares)
                            Padding(
                              key: ValueKey('watch:${s.id}'),
                              padding: const EdgeInsets.only(right: NeoSpace.xs),
                              child: ChoiceChip(
                                label: Text(s.isMe ? 'Your screen' : s.name),
                                tooltip: s.isMe ? 'Show your screen' : "Show ${s.name}'s screen",
                                selected: s.id == who.id,
                                onSelected: (_) => memory.watch(s.id),
                              ),
                            ),
                        ],
                      ),
                    ),
            ),
            // Hidden by choice, so the way back is in plain sight, in words.
            if (hidden)
              ConstrainedBox(
                constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * 0.6),
                child: TextButton.icon(
                  onPressed: memory.showFace,
                  icon: const Icon(Icons.person_rounded, size: 18),
                  label: const Text('Show presenter', maxLines: 1, overflow: TextOverflow.ellipsis),
                ),
              )
            else if (onPerson != null && !who.isMe)
              IconButton(
                tooltip: 'Options for ${who.name}',
                onPressed: () => onPerson!(who),
                icon: Icon(Icons.more_vert_rounded, color: p.text),
              ),
            LayoutsButton(memory: memory),
          ],
        ),
      ),
    );
  }
}

/// Opens the presenter layouts.
class LayoutsButton extends StatelessWidget {
  const LayoutsButton({super.key, required this.memory});
  final StageMemory memory;

  @override
  Widget build(BuildContext context) => IconButton(
        tooltip: 'Presenter layout',
        onPressed: () => neoSheet(context, builder: (_) => _LayoutsSheet(memory: memory)),
        padding: EdgeInsets.zero,
        style: IconButton.styleFrom(tapTargetSize: MaterialTapTargetSize.shrinkWrap),
        constraints: const BoxConstraints.tightFor(width: NeoSpace.minTouch, height: NeoSpace.minTouch),
        icon: Icon(layoutIcon(memory.presenter), color: NeoTheme.of(context).text),
      );
}

IconData layoutIcon(PresenterLayout layout) => switch (layout) {
      PresenterLayout.side => Icons.vertical_split_rounded,
      PresenterLayout.floating => Icons.picture_in_picture_alt_rounded,
      PresenterLayout.focus => Icons.co_present_rounded,
      PresenterLayout.content => Icons.slideshow_rounded,
    };

/// The layouts, and the floating camera's shape, corner and size for anyone
/// who would rather press than drag.
class _LayoutsSheet extends StatelessWidget {
  const _LayoutsSheet({required this.memory});
  final StageMemory memory;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: memory,
      builder: (context, _) {
        final p = NeoTheme.of(context);
        final text = Theme.of(context).textTheme;
        final float = memory.float;
        final floating = memory.presenter == PresenterLayout.floating;
        return SafeArea(
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(NeoSpace.lg, NeoSpace.lg, NeoSpace.lg, NeoSpace.xs),
                  child: Text('Presenter layout', style: text.titleLarge),
                ),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: NeoSpace.lg),
                  child: Text('Only on your screen', style: text.bodySmall?.copyWith(color: p.textMuted)),
                ),
                for (final layout in PresenterLayout.values)
                  ListTile(
                    leading: Icon(layoutIcon(layout)),
                    title: Text(layout.label),
                    subtitle: Text(layout.hint),
                    selected: memory.presenter == layout,
                    trailing: memory.presenter == layout ? Icon(Icons.check_rounded, color: p.primary) : null,
                    onTap: () {
                      memory.presenter = layout;
                      // The floating camera has more to choose, right here.
                      if (layout != PresenterLayout.floating) Navigator.pop(context);
                    },
                  ),
                if (floating) ...[
                  Padding(
                    padding: const EdgeInsets.fromLTRB(NeoSpace.lg, NeoSpace.sm, NeoSpace.lg, NeoSpace.sm),
                    child: Wrap(
                      spacing: NeoSpace.sm,
                      children: [
                        for (final shape in FaceShape.values)
                          ChoiceChip(
                            label: Text(shape.label),
                            selected: float.shape == shape,
                            onSelected: (_) => memory.float = float.copyWith(shape: shape),
                          ),
                      ],
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: NeoSpace.sm),
                    child: Wrap(
                      children: [
                        for (final c in _Movable.corners)
                          IconButton(
                            tooltip: c.label,
                            isSelected: float.x == c.x && float.y == c.y,
                            onPressed: () => memory.float = float.copyWith(x: c.x, y: c.y),
                            icon: Icon(c.icon),
                          ),
                        IconButton(
                          tooltip: 'Smaller',
                          onPressed: () => memory.float = float.copyWith(size: (float.size - 0.08).clamp(0.2, 1.0)),
                          icon: const Icon(Icons.remove_rounded),
                        ),
                        IconButton(
                          tooltip: 'Larger',
                          onPressed: () => memory.float = float.copyWith(size: (float.size + 0.08).clamp(0.2, 1.0)),
                          icon: const Icon(Icons.add_rounded),
                        ),
                        IconButton(
                          tooltip: 'Reset the camera window',
                          onPressed: () => memory.float = const FloatPlace(),
                          icon: const Icon(Icons.restart_alt_rounded),
                        ),
                      ],
                    ),
                  ),
                ],
                const Divider(),
                ListTile(
                  leading: const Icon(Icons.grid_view_rounded),
                  title: const Text('Back to gallery'),
                  onTap: () {
                    memory.choose(RoomLayout.grid);
                    Navigator.pop(context);
                  },
                ),
                const SizedBox(height: NeoSpace.sm),
              ],
            ),
          ),
        );
      },
    );
  }
}

/// For the person sharing: that they are, and how to stop, in one place that
/// does not slide away with the other controls. The meeting's own buttons
/// below stay where they are.
class PresenterBar extends StatelessWidget {
  const PresenterBar({super.key, required this.room, required this.actions, required this.memory});

  final RoomView room;
  final RoomActions actions;
  final StageMemory memory;

  @override
  Widget build(BuildContext context) {
    final p = NeoTheme.of(context);
    Widget button(IconData icon, String tooltip, VoidCallback onPressed, {bool on = true}) => IconButton(
          tooltip: tooltip,
          onPressed: onPressed,
          padding: EdgeInsets.zero,
          style: IconButton.styleFrom(tapTargetSize: MaterialTapTargetSize.shrinkWrap),
          constraints: const BoxConstraints.tightFor(width: NeoSpace.minTouch, height: NeoSpace.minTouch),
          icon: Icon(icon, size: 20, color: on ? p.text : p.danger),
        );

    return Container(
      key: const ValueKey('presenter-bar'),
      color: p.surfaceHigh,
      padding: const EdgeInsets.symmetric(horizontal: NeoSpace.sm),
      child: Row(
        children: [
          Expanded(
            child: Semantics(
              label: 'You are sharing your screen',
              excludeSemantics: true,
              // The buttons keep their size on a narrow phone or with large
              // text; then the green sign alone says it.
              child: LayoutBuilder(
                builder: (context, box) => Row(
                  children: [
                    Icon(Icons.screen_share_rounded, size: 18, color: p.success),
                    const SizedBox(width: NeoSpace.xs),
                    if (box.maxWidth >= MediaQuery.textScalerOf(context).scale(80))
                      Expanded(
                        child: Text(
                          'Sharing',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: Theme.of(context).textTheme.labelMedium?.copyWith(color: p.text),
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ),
          LayoutsButton(memory: memory),
          button(
            room.camLocked && !room.cameraOn
                ? Icons.lock_rounded
                : room.cameraOn
                    ? Icons.videocam_rounded
                    : Icons.videocam_off_rounded,
            room.cameraOn ? 'Turn camera off' : 'Turn camera on',
            actions.toggleCamera,
            on: room.cameraOn,
          ),
          button(
            room.micLocked && !room.micOn
                ? Icons.lock_rounded
                : room.micOn
                    ? Icons.mic_rounded
                    : Icons.mic_off_rounded,
            room.micOn ? 'Turn microphone off' : 'Turn microphone on',
            actions.toggleMic,
            on: room.micOn,
          ),
          // The place for Video effects: next to the camera and microphone,
          // there as soon as RoomActions.openVideoEffects is given.
          if (actions.openVideoEffects != null)
            button(Icons.auto_awesome_rounded, 'Video effects', actions.openVideoEffects!),
          const SizedBox(width: NeoSpace.xs),
          if (actions.toggleScreenShare != null)
            Tooltip(
              message: 'Stop sharing',
              child: FilledButton(
                style: FilledButton.styleFrom(
                  backgroundColor: p.danger,
                  foregroundColor: Colors.black,
                  minimumSize: const Size(NeoSpace.minTouch, 36),
                  padding: const EdgeInsets.symmetric(horizontal: NeoSpace.md),
                ),
                onPressed: actions.toggleScreenShare,
                child: const Text(
                  'Stop',
                  semanticsLabel: 'Stop sharing',
                  textScaler: TextScaler.noScaling,
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// Asks someone whose camera is off how they want to share. Nothing starts
/// until they choose, and closing it chooses nothing.
Future<void> askHowToShare(BuildContext context, RoomActions actions) => neoSheet(
      context,
      builder: (sheetContext) => SafeArea(
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.all(NeoSpace.lg),
                child: Text('Your camera is off', style: Theme.of(sheetContext).textTheme.titleLarge),
              ),
              ListTile(
                leading: const Icon(Icons.screen_share_outlined),
                title: const Text('Share screen only'),
                subtitle: const Text('Your camera stays off'),
                onTap: () {
                  Navigator.pop(sheetContext);
                  actions.toggleScreenShare!();
                },
              ),
              ListTile(
                leading: const Icon(Icons.co_present_rounded),
                title: const Text('Turn on camera and share'),
                subtitle: const Text('Everyone sees you beside your screen'),
                onTap: () {
                  Navigator.pop(sheetContext);
                  actions.shareWithCamera!();
                },
              ),
              const SizedBox(height: NeoSpace.md),
            ],
          ),
        ),
      ),
    );
