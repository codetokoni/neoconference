import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../design/brand.dart';
import '../design/components.dart';
import '../design/tokens.dart';
import '../effects/effects_preview.dart';
import '../effects/effects_sheet.dart';
import '../effects/video_effects.dart';
import '../meetings/meeting_share.dart';
import '../meetings/meeting_view.dart';
import '../room/audio_routes.dart';
import '../room/audio_sheets.dart';
import '../settings/meeting_defaults.dart';

/// How a meeting is actually entered.
///
/// Production pushes the real room; the showcase pushes its sample one.
/// The screen below is the same either way, so the pre-join people see
/// while reviewing the design is the pre-join they get.
typedef MeetingLauncher = void Function(
  BuildContext context,
  MeetingView meeting, {
  required bool micOn,
  required bool cameraOn,
  required bool instant,
});

final meetingLauncherProvider = Provider<MeetingLauncher>((ref) {
  throw UnimplementedError(
    'meetingLauncherProvider must be overridden by the entrypoint',
  );
});

/// The room before the room.
///
/// Everything here exists so that nobody discovers a muted microphone or a
/// covered lens in front of eleven colleagues. Mic and camera follow the
/// join defaults from Settings, which start off — arriving already
/// broadcasting is a rude surprise on a device that is usually somewhere
/// personal — and the state chosen here is what the meeting is entered
/// with.
class PreJoinScreen extends ConsumerStatefulWidget {
  const PreJoinScreen({
    super.key,
    this.meeting,
    this.instant = false,
    this.permissionDenied = false,
  });

  /// Null for an instant meeting, which has no title until it exists.
  final MeetingView? meeting;
  final bool instant;

  /// Shown when the OS has refused the camera or microphone. Surfaced as a
  /// state rather than a dead preview, because the fix is in Settings and
  /// the person needs telling.
  final bool permissionDenied;

  @override
  ConsumerState<PreJoinScreen> createState() => _PreJoinScreenState();
}

class _PreJoinScreenState extends ConsumerState<PreJoinScreen> {
  bool _mic = false;
  bool _camera = false;

  late final VideoEffects _effects = ref.read(videoEffectsProvider);

  @override
  void initState() {
    super.initState();
    // Asked for as the app opened; once more here, in case that did not work.
    unawaited(_effects.start().catchError((_) {}));
    _applyDefaults();
  }

  @override
  void dispose() {
    _effects.closePrivateCamera(this);
    super.dispose();
  }

  /// The camera is opened only for the preview here; nobody is sent it.
  Future<void> _showCamera(bool on) async {
    setState(() => _camera = on);
    try {
      await _effects.start();
      if (!_effects.supported || !mounted) return;
      await (_camera ? _effects.openPrivateCamera(this) : _effects.closePrivateCamera(this));
    } catch (_) {
      // No preview; the meeting's own camera is not affected.
    }
  }

  /// Starts from what Settings says, so someone who turned "join muted"
  /// off does not have to turn the microphone on at every door.
  Future<void> _applyDefaults() async {
    final muted = await MeetingDefaults.joinMuted();
    final cameraOff = await MeetingDefaults.joinCameraOff();
    if (!mounted) return;
    setState(() {
      _mic = !muted;
    });
    if (!cameraOff) unawaited(_showCamera(true));
  }

  @override
  Widget build(BuildContext context) {
    final p = NeoTheme.of(context);
    final text = Theme.of(context).textTheme;

    return Scaffold(
      backgroundColor: p.bg,
      appBar: AppBar(
        leading: IconButton(
          icon: const Icon(Icons.close_rounded),
          onPressed: () => Navigator.of(context).maybePop(),
        ),
        title: Text(widget.instant ? 'Start a meeting' : 'Ready to join?'),
      ),
      body: SafeArea(
        child: Column(
          children: [
            Expanded(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: NeoSpace.xl),
                child: Column(
                  children: [
                    Expanded(
                      child: _Preview(
                        cameraOn: _camera,
                        effects: _effects,
                        openCamera: () => _showCamera(true),
                        openEffects: () => openVideoEffectsSheet(
                          context,
                          _effects,
                          place: (_) => EffectsPlace.beforeJoining,
                        ),
                      ),
                    ),
                    const SizedBox(height: NeoSpace.lg),
                    if (widget.permissionDenied)
                      NeoBanner(
                        icon: Icons.videocam_off_rounded,
                        tone: NeoBannerTone.warning,
                        message:
                            'Camera and microphone are blocked for '
                            'NeoLinguaMeet.',
                        actionLabel: 'Settings',
                        action: () {},
                      ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: NeoSpace.lg),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: NeoSpace.xl),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                    children: [
                      NeoControlButton(
                        icon: _mic ? Icons.mic_rounded : Icons.mic_off_rounded,
                        label: _mic ? 'Mic on' : 'Mic off',
                        active: _mic,
                        enabled: !widget.permissionDenied,
                        onPressed: () => setState(() => _mic = !_mic),
                      ),
                      NeoControlButton(
                        icon: _camera
                            ? Icons.videocam_rounded
                            : Icons.videocam_off_rounded,
                        label: _camera ? 'Camera on' : 'Camera off',
                        active: _camera,
                        enabled: !widget.permissionDenied,
                        onPressed: () => _showCamera(!_camera),
                      ),
                      NeoControlButton(
                        icon: audioRouteIcon(
                          AudioRoutes.instance.selectedOutput == null
                              ? AudioRouteKind.speaker
                              : AudioRoutes.routeKind(
                                  AudioRoutes.instance.selectedOutput!,
                                ),
                        ),
                        label: _routeLabel,
                        onPressed: _pickRoute,
                      ),
                      NeoControlButton(
                        icon: Icons.tune_rounded,
                        label: 'Checks',
                        onPressed: _deviceChecks,
                      ),
                    ],
                  ),
                  const SizedBox(height: NeoSpace.xl),
                  Text(
                    widget.meeting?.title ?? 'Instant meeting',
                    textAlign: TextAlign.center,
                    style: text.titleMedium,
                  ),
                  if (_subtitle case final line?) ...[
                    const SizedBox(height: NeoSpace.xs),
                    Text(
                      line,
                      textAlign: TextAlign.center,
                      style: text.bodySmall?.copyWith(color: p.textMuted),
                    ),
                  ],
                  const SizedBox(height: NeoSpace.xl),
                  FilledButton(
                    onPressed: () => ref.read(meetingLauncherProvider)(
                      context,
                      widget.meeting ?? _instantMeeting,
                      micOn: _mic,
                      cameraOn: _camera,
                      instant: widget.instant,
                    ),
                    child: Text(
                      widget.instant
                          ? 'Start meeting'
                          : _reopens
                              ? 'Reopen and join'
                              : 'Join now',
                    ),
                  ),
                  if (_reopens) ...[
                    const SizedBox(height: NeoSpace.sm),
                    Text(
                      'This meeting has ended. Reopening starts it again '
                      'for everyone with the link.',
                      textAlign: TextAlign.center,
                      style: text.bodySmall?.copyWith(color: p.textMuted),
                    ),
                  ],
                  // Send the link while getting ready. Not for an instant
                  // meeting: it has no link until it has been started.
                  if (_invite case final m?) ...[
                    const SizedBox(height: NeoSpace.sm),
                    OutlinedButton.icon(
                      onPressed: () => shareMeeting(
                        m.title,
                        m.code,
                        when: m.status == MeetingStatus.scheduled ||
                                m.status == MeetingStatus.startingSoon
                            ? m.startsAt
                            : null,
                      ),
                      icon: const Icon(Icons.person_add_alt_1_rounded, size: 18),
                      label: const Text('Invite people'),
                    ),
                  ],
                  const SizedBox(height: NeoSpace.md),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  /// What is known about the meeting, and nothing more.
  ///
  /// The host and the invited count come from sample data in the showcase
  /// and are absent from /api/events/mine, so a real meeting shows its
  /// code rather than "null · 0 invited".
  String? get _subtitle {
    if (widget.instant) return 'You are the host';
    final m = widget.meeting;
    if (m == null) return null;
    final parts = <String>[
      if (m.host != null) m.host!,
      if (m.knownParticipants case final n?) '$n invited',
    ];
    if (parts.isNotEmpty) return parts.join(' · ');
    // A real meeting is usually named after its code, and printing the
    // code under a title that already is the code says nothing twice.
    return m.code == m.title ? null : m.code;
  }

  /// The meeting whose link can be shared from here, if any.
  MeetingView? get _invite {
    final m = widget.meeting;
    if (widget.instant || m == null || m.code.trim().isEmpty) return null;
    return m;
  }

  /// An ended meeting of the user's own: joining it reopens it first (the
  /// launcher does, with the event id), as "Restart event" does on the web.
  bool get _reopens => !widget.instant && widget.meeting?.isPast == true;

  MeetingView get _instantMeeting => const MeetingView(
        title: 'Instant meeting',
        code: '',
        status: MeetingStatus.live,
        canJoin: true,
      );

  /// The real current route, not one of three invented options.
  String get _routeLabel {
    final device = AudioRoutes.instance.selectedOutput;
    if (device == null) return 'Audio';
    final name = AudioRoutes.label(device);
    // "Galaxy Buds2 Pro" does not fit under a 44pt button.
    return name.length > 12 ? '${name.substring(0, 11)}…' : name;
  }

  Future<void> _pickRoute() async {
    await neoSheet(context, builder: (_) => const AudioOutputSheet());
    if (mounted) setState(() {});
  }

  void _deviceChecks() {
    neoSheet(context, builder: (_) => const DeviceChecksSheet());
  }
}

class _Preview extends StatelessWidget {
  const _Preview({
    required this.cameraOn,
    required this.effects,
    required this.openCamera,
    required this.openEffects,
  });
  final bool cameraOn;
  final VideoEffects effects;
  final VoidCallback openCamera;
  final VoidCallback openEffects;

  /// The real camera, where there is one to show. Elsewhere a gradient
  /// rather than a fake face.
  Widget _camera(BuildContext context) {
    final p = NeoTheme.of(context);
    if (!effects.supported) {
      return DecoratedBox(
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [
              p.primary.withValues(alpha: 0.35),
              p.accent.withValues(alpha: 0.45),
            ],
          ),
        ),
      );
    }
    return switch (effects.camera) {
      PrivateCameraState.on => EffectsPreview(effects: effects, mirrored: effects.front),
      PrivateCameraState.opening => const Center(child: CircularProgressIndicator()),
      // Off: a meeting opened over this page has taken the camera.
      PrivateCameraState.failed || PrivateCameraState.off => Center(
        child: Padding(
          padding: const EdgeInsets.all(NeoSpace.xl),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (effects.camera == PrivateCameraState.failed)
                Text(
                  'Your camera could not be opened. Check that NeoLinguaMeet may use it and that no other app is using it.',
                  textAlign: TextAlign.center,
                  style: Theme.of(context).textTheme.bodyMedium,
                ),
              TextButton(onPressed: openCamera, child: const Text('Show my camera')),
            ],
          ),
        ),
      ),
    };
  }

  @override
  Widget build(BuildContext context) =>
      ListenableBuilder(listenable: effects, builder: (context, _) => _picture(context));

  Widget _picture(BuildContext context) {
    final p = NeoTheme.of(context);
    return AnimatedContainer(
      duration: NeoMotion.base,
      curve: NeoMotion.curve,
      width: double.infinity,
      decoration: BoxDecoration(
        color: p.surfaceAlt,
        borderRadius: BorderRadius.circular(NeoRadius.xl),
        border: Border.all(color: p.border),
      ),
      clipBehavior: Clip.antiAlias,
      child: Stack(
        fit: StackFit.expand,
        children: [
          if (cameraOn)
            _camera(context)
          else
            Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const NeoAvatar(name: 'You', size: 84),
                  const SizedBox(height: NeoSpace.lg),
                  Text(
                    'Camera is off',
                    style: Theme.of(context)
                        .textTheme
                        .bodyMedium
                        ?.copyWith(color: p.textMuted),
                  ),
                ],
              ),
            ),
          Positioned(
            left: NeoSpace.md,
            bottom: NeoSpace.md,
            child: NeoPill('Preview', color: p.info),
          ),
          if (effects.supported)
            Positioned(
              right: NeoSpace.md,
              bottom: NeoSpace.md,
              child: FilledButton.tonalIcon(
                style: FilledButton.styleFrom(
                  minimumSize: const Size(0, NeoSpace.minTouch),
                  padding: const EdgeInsets.symmetric(horizontal: NeoSpace.lg),
                ),
                onPressed: openEffects,
                icon: Icon(
                  effects.applied.any ? Icons.check_circle_rounded : Icons.auto_awesome_outlined,
                  size: 18,
                ),
                label: Text(effects.applied.any ? 'Effects on' : 'Video effects'),
              ),
            ),
        ],
      ),
    );
  }
}
