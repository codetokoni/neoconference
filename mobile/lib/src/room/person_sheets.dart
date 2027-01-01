import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:livekit_client/livekit_client.dart';

import '../design/brand.dart';
import '../effects/effects_sheet.dart';
import '../effects/video_effects.dart' show videoEffectsProvider;
import '../meetings/room_view.dart';
import 'room_controller.dart';

/// A person's sheet that follows them while it is open: rebuilt from the
/// room by identity on every change (a new role shows at once), and closed
/// when they leave, so nothing is offered for someone who is gone or for
/// whoever took their place in the grid.
class LivePersonSheet extends ConsumerStatefulWidget {
  const LivePersonSheet({
    super.key,
    required this.slug,
    required this.id,
    required this.lookup,
    required this.builder,
  });

  final String slug;
  final String id;
  final PersonView? Function(String id, RoomState state) lookup;
  final Widget Function(PersonView person) builder;

  @override
  ConsumerState<LivePersonSheet> createState() => _LivePersonSheetState();
}

class _LivePersonSheetState extends ConsumerState<LivePersonSheet> {
  PersonView? _last;
  bool _closing = false;

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(roomControllerProvider(widget.slug));
    final fresh = widget.lookup(widget.id, state);
    if (fresh == null) {
      if (!_closing) {
        _closing = true;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) Navigator.maybePop(context);
        });
      }
      final last = _last;
      return last == null ? const SizedBox.shrink() : IgnorePointer(child: widget.builder(last));
    }
    _last = fresh;
    return widget.builder(fresh);
  }
}

/// What can be done to one person, opened by holding their tile.
///
/// Pin, for everyone. Then the web's tile menu, item for item and with its
/// rules: a host or moderator can mute, turn off a camera, ask to unmute and
/// mute everyone else (moderator rank on the server); only a host gets roles
/// and Remove (host rank) — a host may make another host since 2026-11-05 — and
/// Demote only appears for someone who is a host or moderator. The owner is
/// never offered to be demoted or removed. The server checks the role again
/// on each of them.
class PersonActionsSheet extends ConsumerWidget {
  const PersonActionsSheet({super.key, required this.slug, required this.person});

  final String slug;
  final PersonView person;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final palette = NeoTheme.of(context);
    final provider = roomControllerProvider(slug);
    final state = ref.watch(provider);
    final controller = ref.read(provider.notifier);

    Future<void> run(Future<void> Function() action) async {
      Navigator.pop(context);
      await action();
    }

    Widget item(IconData icon, String label, VoidCallback onTap, {Color? color}) => ListTile(
          leading: Icon(icon, color: color ?? palette.text),
          title: Text(label, style: TextStyle(color: color ?? palette.text)),
          onTap: onTap,
        );

    final label = person.roleLabel;

    return SafeArea(
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 16, 20, 4),
              child: Text(
                person.name,
                style: Theme.of(context).textTheme.titleLarge,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
              child: Text(
                label ?? 'Participant',
                style: TextStyle(color: palette.textMuted),
              ),
            ),
            // For everyone: keep this person on the big tile (only on this
            // screen), or let them go.
            if (state.pinnedId == person.id)
              item(Icons.push_pin_outlined, 'Unpin', () {
                Navigator.pop(context);
                controller.togglePin(null);
              })
            else
              item(Icons.push_pin_rounded, 'Pin to the big screen', () {
                Navigator.pop(context);
                controller.togglePin(person.id);
              }),
            if (state.canManage && !person.isMe) ..._hostActions(context, state, controller, run, item),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
  }

  /// What a host or moderator can do to someone else. Muting and asking are
  /// moderator rank on the server (participant:mute); roles and Remove are
  /// host rank (role:grant, participant:kick), so a moderator is not offered
  /// what would 403.
  List<Widget> _hostActions(
    BuildContext context,
    RoomState state,
    RoomController controller,
    Future<void> Function(Future<void> Function()) run,
    Widget Function(IconData, String, VoidCallback, {Color? color}) item,
  ) {
    final palette = NeoTheme.of(context);
    return [
            const Divider(height: 16),
            item(Icons.mic_off_rounded, 'Mute microphone',
                () => run(() => controller.moderate(person.id, 'muteAudio'))),
            // Participant microphones are locked: let this person unmute, or
            // lock them again. Owners, Hosts and Moderators are never locked.
            if (state.micLockOn && !person.elevated)
              state.micAllowed.contains(person.id.split('#').first)
                  ? item(Icons.lock_rounded, 'Lock microphone again',
                      () => run(() => controller.lockMicrophoneAgain(person.id)))
                  : item(Icons.lock_open_rounded, 'Allow to unmute',
                      () => run(() => controller.allowToUnmute(person.id))),
            item(Icons.videocam_off_rounded, 'Turn off camera',
                () => run(() => controller.moderate(person.id, 'muteVideo'))),
            item(Icons.record_voice_over_rounded, 'Ask to unmute mic',
                () => run(() => controller.moderate(person.id, 'requestUnmuteAudio'))),
            item(Icons.videocam_rounded, 'Ask to turn on camera',
                () => run(() => controller.moderate(person.id, 'requestCameraOn'))),
            item(Icons.volume_off_rounded, 'Mute everyone else',
                () => run(() => controller.muteEveryone(except: person.id))),
            if (state.canModerateOthers && !person.owner) ...[
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 12, 20, 4),
                child: Text(
                  'ROLE',
                  style: Theme.of(context).textTheme.labelSmall?.copyWith(color: palette.textMuted),
                ),
              ),
              if (person.role != 'host')
                item(Icons.star_rounded, 'Make Host',
                    () => run(() => controller.assignRole(person.id, 'host'))),
              if (person.role != 'cohost')
                item(Icons.shield_rounded, 'Make Moderator',
                    () => run(() => controller.assignRole(person.id, 'moderator'))),
              if (person.elevated)
                item(Icons.person_rounded, 'Demote to Participant',
                    () => run(() => controller.assignRole(person.id, 'participant'))),
              const Divider(height: 16),
              item(
                Icons.person_remove_rounded,
                'Remove from room',
                () async {
                  final yes = await confirmRemove(context, person.name);
                  if (!yes || !context.mounted) return;
                  await run(() => controller.moderate(person.id, 'kick'));
                },
                color: palette.danger,
              ),
            ],
    ];
  }
}

/// Asks before removing someone. True to go ahead.
Future<bool> confirmRemove(BuildContext context, String name) async {
  final yes = await showDialog<bool>(
    context: context,
    builder: (context) => AlertDialog(
      title: Text('Remove $name?'),
      content: const Text('They will be disconnected from the meeting.'),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context, false),
          child: const Text('Cancel'),
        ),
        FilledButton(
          style: FilledButton.styleFrom(backgroundColor: NeoTheme.of(context).danger),
          onPressed: () => Navigator.pop(context, true),
          child: const Text('Remove'),
        ),
      ],
    ),
  );
  return yes == true;
}

/// Video effects in the meeting [slug]. Nothing here turns its camera on.
Future<void> openRoomVideoEffects(BuildContext context, WidgetRef ref, String slug) {
  final provider = roomControllerProvider(slug);
  return openVideoEffectsSheet(
    context,
    ref.read(videoEffectsProvider),
    // Read again as the meeting changes: the camera may be turned on, off or
    // round while the sheet is open.
    place: (ref) {
      final state = ref.watch(provider);
      final me = ref.read(provider.notifier).room.localParticipant;
      final track = me?.getTrackPublicationBySource(TrackSource.camera)?.track;
      return EffectsPlace(
        cameraOn: state.cameraOn,
        front: track is! LocalVideoTrack || _facesMe(track),
        sharingScreen: me?.isScreenShareEnabled() ?? false,
      );
    },
  );
}

/// The front camera, decided as LiveKit decides whether to mirror a tile.
bool _facesMe(LocalVideoTrack track) {
  final facing = track.mediaStreamTrack.getSettings()['facingMode'];
  if (facing != null) return facing == 'user';
  final options = track.currentOptions;
  return options is! CameraCaptureOptions || options.cameraPosition == CameraPosition.front;
}

/// Which camera to use: the ▾ beside Camera on the web.
///
/// Lists every camera LiveKit can see — front, back, and anything plugged
/// in — rather than only flipping between two. Choosing one while the
/// camera is off makes it the one the next "Video" opens.
class CameraSheet extends ConsumerWidget {
  const CameraSheet({super.key, required this.slug});

  final String slug;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final palette = NeoTheme.of(context);
    final provider = roomControllerProvider(slug);
    ref.watch(provider);
    final controller = ref.read(provider.notifier);
    final cameras = controller.cameras;
    final current = controller.cameraDeviceId;

    return SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 16, 20, 8),
            child: Text('Camera', style: Theme.of(context).textTheme.titleLarge),
          ),
          if (cameras.isEmpty)
            Padding(
              padding: const EdgeInsets.all(20),
              child: Text(
                'No camera found on this device.',
                style: TextStyle(color: palette.textMuted),
              ),
            )
          else
            for (final (i, camera) in cameras.indexed)
              ListTile(
                leading: Icon(
                  cameraLabel(camera, i).startsWith('Back')
                      ? Icons.photo_camera_back_rounded
                      : Icons.photo_camera_front_rounded,
                  color: palette.text,
                ),
                title: Text(cameraLabel(camera, i), style: TextStyle(color: palette.text)),
                trailing: camera.deviceId == current
                    ? Icon(Icons.check_rounded, color: palette.primary)
                    : null,
                onTap: () async {
                  Navigator.pop(context);
                  await controller.selectCamera(camera);
                },
              ),
          ListTile(
            leading: Icon(Icons.auto_awesome_outlined, color: palette.text),
            title: Text('Video effects', style: TextStyle(color: palette.text)),
            subtitle: Text(
              effectsOnLabel(ref.read(videoEffectsProvider)) ?? 'Background, touch up, lenses and more',
            ),
            onTap: () {
              final here = ModalRoute.of(context)!;
              // Opened from this one, so it has the meeting's colours too.
              openRoomVideoEffects(context, ref, slug);
              Navigator.of(context).removeRoute(here);
            },
          ),
          const SizedBox(height: 8),
        ],
      ),
    );
  }
}

/// A name a person recognises. Android labels cameras "Camera 1, Facing
/// front, Orientation 270"; the facing is the part that matters.
String cameraLabel(MediaDevice camera, int index) {
  final text = camera.label.toLowerCase();
  if (text.contains('front')) return 'Front camera';
  if (text.contains('back') || text.contains('rear')) return 'Back camera';
  if (text.contains('external') || text.contains('usb')) return 'External camera';
  return camera.label.isNotEmpty ? camera.label : 'Camera ${index + 1}';
}
