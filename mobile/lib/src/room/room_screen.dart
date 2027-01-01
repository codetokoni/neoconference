import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:livekit_client/livekit_client.dart';

import '../core/app_update.dart';
import '../design/brand.dart';
import '../design/neo_theme.dart';
import '../design/components.dart';
import '../design/tokens.dart';
import '../events/languages.dart';
import '../meetings/presenter_view.dart' show videoOf;
import '../meetings/room_view.dart';
import '../meetings/meeting_share.dart';
import '../screens/meeting_stage.dart';
import '../events/event.dart' show apiProvider;
import 'attendance_name.dart';
import 'audio_routes.dart';
import 'audio_sheets.dart';
import 'change_name.dart';
import 'meeting_feedback.dart';
import 'meeting_sheets.dart';
import 'meeting_presence.dart';
import 'meeting_timer.dart';
import 'person_sheets.dart';
import 'room_controller.dart';
import 'room_widgets.dart';

class RoomScreen extends ConsumerStatefulWidget {
  const RoomScreen({super.key, required this.slug, required this.title});

  final String slug;
  final String title;

  @override
  ConsumerState<RoomScreen> createState() => _RoomScreenState();
}

class _RoomScreenState extends ConsumerState<RoomScreen> {
  // Camera and microphone permission is not asked for here. WebRTC asks the
  // moment a capture actually starts, which is when someone taps the mic or
  // camera button — and since a meeting is joined muted with the camera off,
  // nobody is asked for a device they never turn on.

  @override
  Widget build(BuildContext context) {
    // A meeting is always dark, whatever the app's theme. A white screen in
    // a dark room is unkind and video reads better against black — but a
    // dark theme someone chose on purpose is honoured, so Ocean, Amethyst
    // and Carbon follow you into the room and only the light ones do not.
    final chosen = NeoTheme.of(context);
    final p = chosen.isDark ? chosen : NeoPalette.dark;

    final provider = roomControllerProvider(widget.slug);
    final state = ref.watch(provider);
    final controller = ref.read(provider.notifier);

    ref.listen(provider.select((s) => s.message), (_, message) {
      if (message == null || !state.inRoom) return;
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(message)));
      controller.clearMessage();
    });

    ref.listen(provider.select((s) => s.mediaRequest), (_, request) {
      if (request == null || !state.inRoom || _askingForMedia) return;
      _askForMedia(context, p, request, controller);
    });

    return Theme(
      data: neoThemeData(p),
      child: NeoTheme(
        palette: p,
        // The Builder is what makes the leave confirmation dark.
        //
        // A route captures the themes between the context it is given and
        // the Navigator. This State's own context sits above the two
        // wrappers, so passing it would hand showDialog the app's palette
        // and put a white dialog over the video — which is exactly what it
        // did on the phone before this Builder existed.
        child: Builder(
          builder: (context) => PopScope(
            canPop: false,
            onPopInvokedWithResult: (didPop, _) async {
              if (didPop) return;
              if (!state.inRoom) {
                // The meeting ended under them (not a sign-out): ask how it went.
                final ended = state.drop != null && !state.drop!.signedOut;
                await controller.leave();
                if (context.mounted) _closeAndAsk(context, ask: ended);
                return;
              }
              final choice = await _confirmLeave(context, state);
              if (!context.mounted) return;
              switch (choice) {
                case _LeaveChoice.stay:
                  return;
                case _LeaveChoice.leave:
                  await controller.leave();
                case _LeaveChoice.endForEveryone:
                  String? pin;
                  if (state.endPinRequired) {
                    pin = await _askEndPin(context);
                    if (pin == null || !context.mounted) return;
                  }
                  final problem = await controller.endForEveryone(pin: pin);
                  if (problem != null) {
                    if (context.mounted) {
                      ScaffoldMessenger.of(context)
                        ..hideCurrentSnackBar()
                        ..showSnackBar(SnackBar(content: Text(problem)));
                    }
                    return;
                  }
              }
              if (context.mounted) _closeAndAsk(context, ask: true);
            },
            child: Scaffold(
              backgroundColor: p.bg,
              body: SafeArea(
                child: state.inRoom
                    ? _InMeeting(
                        slug: widget.slug,
                        title: widget.title,
                        state: state,
                        controller: controller,
                      )
                    : state.phase == JoinPhase.confirmName
                    ? AttendanceNameStep(
                        api: ref.read(apiProvider),
                        title: widget.title,
                        slug: widget.slug,
                        error: state.message,
                        onConfirmed: (_) => controller.nameConfirmed(),
                      )
                    : _Gate(
                        title: widget.title,
                        state: state,
                        onRetry: controller.retry,
                      ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  /// A host's "please unmute" or "please turn your camera on" is on screen.
  /// A second one while it is open waits its turn rather than stacking.
  bool _askingForMedia = false;

  /// Asks before switching anything on, as the web does: a host can ask,
  /// never unmute someone themselves.
  Future<void> _askForMedia(
    BuildContext context,
    NeoPalette p,
    MediaRequest request,
    RoomController controller,
  ) async {
    _askingForMedia = true;
    final what = request.video ? 'turn on your camera' : 'unmute your microphone';
    final allow = await showDialog<bool>(
      context: context,
      // This State's context is above the meeting's dark theme (see the
      // Builder below), so the dialog brings it along itself.
      builder: (context) => Theme(
        data: neoThemeData(p),
        child: NeoTheme(
          palette: p,
          child: AlertDialog(
            title: Text(request.video ? 'Turn on your camera?' : 'Unmute your microphone?'),
            content: Text('${request.fromName} is asking you to $what. '
                'Nothing changes unless you allow it.'),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(context, false),
                child: const Text('Not now'),
              ),
              FilledButton(
                onPressed: () => Navigator.pop(context, true),
                child: Text(request.video ? 'Turn on camera' : 'Unmute'),
              ),
            ],
          ),
        ),
      ),
    );
    _askingForMedia = false;
    await controller.answerMediaRequest(request, allow: allow ?? false);
    if (!mounted || !context.mounted) return;
    final now = ref.read(roomControllerProvider(widget.slug));
    final next = now.mediaRequest;
    if (next != null && now.inRoom) {
      await _askForMedia(context, p, next, controller);
    }
  }

  /// Closes the meeting and, when [ask], asks how it went over the screen
  /// underneath (the web's `/feedback/<slug>?after=1`): a tap of the stars,
  /// and words if something did not work. Shown from the navigator, so it
  /// takes the app's own theme rather than the meeting's.
  void _closeAndAsk(BuildContext context, {required bool ask}) {
    final nav = Navigator.of(context);
    nav.pop();
    if (!ask) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (nav.mounted) unawaited(openMeetingFeedback(nav.context, slug: widget.slug, where: 'after'));
    });
  }

  /// Leaving, and for a host, ending it for everyone — offered in the same
  /// place, because Leave is where people look for it.
  Future<_LeaveChoice> _confirmLeave(
    BuildContext context,
    RoomState state,
  ) async {
    // Only a host: the server refuses anyone below that rank, and a button
    // that can only fail is worse than none.
    final canEnd = state.role == 'host';
    final danger = NeoTheme.of(context).danger;
    final result = await showDialog<_LeaveChoice>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Leave the meeting?'),
        content: canEnd
            ? const Text('Ending it for everyone closes the meeting for '
                'all participants.')
            : null,
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, _LeaveChoice.stay),
            child: const Text('Stay'),
          ),
          if (canEnd)
            TextButton(
              style: TextButton.styleFrom(foregroundColor: danger),
              onPressed: () =>
                  Navigator.pop(context, _LeaveChoice.endForEveryone),
              child: const Text('End for everyone'),
            ),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: danger),
            onPressed: () => Navigator.pop(context, _LeaveChoice.leave),
            child: const Text('Leave'),
          ),
        ],
      ),
    );
    return result ?? _LeaveChoice.stay;
  }

  /// The meeting's End Meeting PIN, or null if the host backed out.
  Future<String?> _askEndPin(BuildContext context) async {
    final field = TextEditingController();
    final pin = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('End Meeting PIN'),
        content: TextField(
          controller: field,
          autofocus: true,
          obscureText: true,
          keyboardType: TextInputType.number,
          decoration: const InputDecoration(hintText: 'PIN'),
          onSubmitted: (v) => Navigator.pop(context, v.trim()),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, field.text.trim()),
            child: const Text('End meeting'),
          ),
        ],
      ),
    );
    field.dispose();
    return pin;
  }
}

/// Everything before the meeting: connecting, waiting, or refused.
class _Gate extends StatelessWidget {
  const _Gate({required this.title, required this.state, required this.onRetry});

  final String title;
  final RoomState state;
  final Future<void> Function() onRetry;

  @override
  Widget build(BuildContext context) {
    final p = NeoTheme.of(context);
    // Getting back in by itself: the tries in between are failures by
    // phase, but to the person it is one wait, not a string of errors.
    final rejoining = state.rejoining;
    final waiting = rejoining ||
        state.phase == JoinPhase.connecting ||
        state.phase == JoinPhase.knocking ||
        state.phase == JoinPhase.waitingForHost;

    // A meeting that ended under this person is not a join that failed.
    final drop = state.phase == JoinPhase.failed ? state.drop : null;
    final message = rejoining
        ? "The connection to the meeting was lost. You'll be back in as "
            'soon as it returns, with your microphone off.'
        : drop?.message ?? state.message;

    final (icon, headline) = rejoining
        ? (Icons.link_off_rounded, 'Rejoining…')
        : drop != null
        ? (Icons.link_off_rounded, drop.headline)
        : switch (state.phase) {
          JoinPhase.connecting => (Icons.wifi_tethering, 'Joining $title'),
          JoinPhase.knocking => (Icons.door_front_door_outlined, 'In the waiting room'),
          JoinPhase.waitingForHost => (Icons.hourglass_empty, 'Waiting for the host'),
          JoinPhase.denied => (Icons.block, 'Not admitted'),
          JoinPhase.locked => (Icons.lock_outline, 'Meeting locked'),
          JoinPhase.full => (Icons.groups, 'Meeting full'),
          _ => (Icons.error_outline, 'Could not join'),
        };

    return Stack(
      children: [
        Align(
          alignment: Alignment.topLeft,
          child: BackButton(onPressed: () => Navigator.of(context).maybePop()),
        ),
        Center(
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 32),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (waiting)
                  const SizedBox(
                    height: 48,
                    width: 48,
                    child: CircularProgressIndicator(strokeWidth: 3),
                  )
                else
                  Icon(icon, size: 48, color: p.textMuted),
                const SizedBox(height: 24),
                Text(
                  headline,
                  textAlign: TextAlign.center,
                  style: TextStyle(
                    fontSize: 20,
                    fontWeight: FontWeight.w600,
                    color: p.text,
                  ),
                ),
                if (message != null) ...[
                  const SizedBox(height: 10),
                  Text(
                    message,
                    textAlign: TextAlign.center,
                    style: TextStyle(color: p.textMuted),
                  ),
                ],
                if (!waiting) ...[
                  const SizedBox(height: 28),
                  if (drop == null && state.updateRequired) ...[
                    FilledButton.icon(
                      onPressed: openAppUpdate,
                      icon: const Icon(Icons.system_update_rounded),
                      label: const Text('Update'),
                    ),
                    const SizedBox(height: 8),
                    TextButton(onPressed: onRetry, child: const Text('Try again')),
                  ] else if (drop == null)
                    FilledButton(
                      onPressed: onRetry,
                      child: const Text('Try again'),
                    )
                  else if (drop.canRejoin)
                    FilledButton(
                      onPressed: onRetry,
                      child: const Text('Rejoin'),
                    )
                  else
                    FilledButton(
                      onPressed: () => Navigator.of(context).maybePop(),
                      child: const Text('Back'),
                    ),
                ],
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class _InMeeting extends ConsumerStatefulWidget {
  const _InMeeting({
    required this.slug,
    required this.title,
    required this.state,
    required this.controller,
  });

  final String slug;
  final String title;
  final RoomState state;
  final RoomController controller;

  @override
  ConsumerState<_InMeeting> createState() => _InMeetingState();
}

class _InMeetingState extends ConsumerState<_InMeeting> {
  /// How long this device has been in the meeting.
  ///
  /// Counted here rather than taken from the event's start time: the
  /// header is telling you how long *you* have been in the call, and on
  /// this account meetings are routinely still marked live months later.
  final _joinedAt = DateTime.now();
  Timer? _tick;

  @override
  void initState() {
    super.initState();
    _tick = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final state = widget.state;
    final controller = widget.controller;
    final room = controller.room;

    return ValueListenableBuilder<bool>(
      valueListenable: MeetingPresence.instance.inPip,
      builder: (context, inPip, _) {
        final view = _view(state, room);
        // In a window a few centimetres wide the control bar is unusable
        // and the filmstrip is a row of smudges. Show the one thing worth
        // seeing: whoever is talking.
        if (inPip) return PipView(room: view.onStage(controller.stageMemory.shareId));
        return _stage(context, state, controller, room, view);
      },
    );
  }

  Widget _stage(
    BuildContext context,
    RoomState state,
    RoomController controller,
    Room room,
    RoomView view,
  ) {
    return Stack(
      children: [
        MeetingStage(
          room: view,
          memory: controller.stageMemory,
          captions: (state.translatedCaption ?? state.caption) == null
              ? null
              : CaptionStrip(state: state),
          actions: RoomActions(
            toggleMic: controller.toggleMic,
            muteAll: state.canManage ? () => controller.muteEveryone() : null,
            toggleMicLock: state.canManage ? controller.toggleMicLock : null,
            dismissCallEnded: controller.dismissCallEnded,
            toggleCamera: controller.toggleCamera,
            toggleHand: controller.toggleHand,
            switchCamera: state.cameraOn ? controller.switchCamera : null,
            toggleScreenShare: controller.toggleScreenShare,
            shareWithCamera: () => controller.toggleScreenShare(withCamera: true),
            openVideoEffects: () => openRoomVideoEffects(context, ref, widget.slug),
            toggleHideSelf: controller.toggleHideSelf,
            react: controller.react,
            enterPip: MeetingPresence.instance.pipAvailable
                ? MeetingPresence.instance.enterPip
                : null,
            openAudioOutput: AudioRoutes.instance.canRoute
                ? () => neoSheet(
                      context,
                      builder: (_) => const AudioOutputSheet(),
                    )
                : null,
            // On Android the microphone follows the sound: choosing the
            // headset, the earbuds or the phone chooses both. So the ▾ on
            // the microphone opens the same list as Audio output.
            openMicPicker: AudioRoutes.instance.canRoute
                ? () => neoSheet(
                      context,
                      builder: (_) => const AudioOutputSheet(
                        title: 'Microphone and speaker',
                      ),
                    )
                : null,
            openCameraPicker: () => neoSheet(
              context,
              builder: (_) => CameraSheet(slug: widget.slug),
            ),
            // Everyone can pin; the sheet adds the host actions for a host.
            // The sheet reads the person afresh from the room by identity,
            // so a role changed while it is open shows, and it closes if
            // they leave rather than offering actions for someone gone.
            openPersonMenu: (person) => neoSheet(
              context,
              builder: (_) => LivePersonSheet(
                slug: widget.slug,
                id: person.id,
                lookup: (id, roomState) {
                  for (final other in controller.room.remoteParticipants.values) {
                    if (other.identity == id) return _person(other, roomState);
                  }
                  return null;
                },
                builder: (fresh) => PersonActionsSheet(slug: widget.slug, person: fresh),
              ),
            ),
            unpin: () => controller.togglePin(null),
            audioOutputLabel: switch (AudioRoutes.instance.selectedOutput) {
              final device? => AudioRoutes.label(device),
              null => null,
            },
            openTranslation: () => neoSheet(
              context,
              fullHeight: true,
              builder: (_) => TranslationSheet(slug: widget.slug),
            ),
            setCaptions: state.role == 'host' ? controller.setCaptions : null,
            // Everyone who may record finds Record in More (recordEntry).
            toggleRecording: recordEntry(state).offered ? controller.toggleRecording : null,
            isRecording: state.recordingEgressId != null,
            recordingNote: recordEntry(state).note,
            recordingSubtitle: recordEntry(state).subtitle,
            captionsOn: state.captionsOn,
            translationLabel: switch (state.translateTo) {
              final code? => languageFor(code)?.label ?? code,
              null => 'Off',
            },
            openDetails: () => neoSheet(
              context,
              builder: (_) => MeetingDetailsSheet(
                slug: widget.slug,
                title: widget.title,
              ),
            ),
            invite: () => shareMeeting(widget.title, widget.slug),
            openFeedback: () => openMeetingFeedback(context, slug: widget.slug, where: 'room'),
            openChangeName: () => openChangeName(
              context,
              current: room.localParticipant?.name ?? '',
              room: room.name,
            ),
            openChat: () => _openChat(context, controller, state),
            openParticipants: () => _openParticipants(context, controller),
            openHostControls: state.canManage
                ? () => _openHostControls(context, controller, state, room)
                : null,
            openWaitingRoom: state.canManage
                ? () => _openWaitingRoom(context, controller, state)
                : null,
            leave: () async => Navigator.of(context).maybePop(),
          ),
        ),
        // Reactions float over the whole stage, including the chrome, so
        // they are not clipped by whichever layout is showing.
        Positioned.fill(
          child: IgnorePointer(
            child: ReactionOverlay(reactions: state.reactions),
          ),
        ),
      ],
    );
  }

  /// LiveKit's objects, in the shape the screen reads.
  ///
  /// Built fresh on every frame rather than cached: LiveKit mutates its
  /// participants in place, so a remembered list goes stale without ever
  /// looking like it has.
  RoomView _view(RoomState state, Room room) {
    final people = <PersonView>[];
    final now = DateTime.now().millisecondsSinceEpoch;

    final me = room.localParticipant;
    if (me != null) {
      people.add(_person(me, state, label: 'You', isMe: true));
    }
    for (final other in room.remoteParticipants.values) {
      // The captions worker joins the room as a participant and was
      // getting a tile and a place in the header count, so a meeting of
      // two read as three with a green "A" sitting in the filmstrip. The
      // web client does not show it either.
      if (other.kind == ParticipantKind.AGENT) continue;
      people.add(_person(other, state));
    }

    return RoomView(
      title: widget.title,
      people: people,
      link: switch (state.link) {
        // Weak only while otherwise live: reconnecting and lost say more.
        RoomLink.live =>
          state.weakLink ? RoomLinkState.weak : RoomLinkState.live,
        RoomLink.reconnecting => RoomLinkState.reconnecting,
        RoomLink.lost => RoomLinkState.lost,
      },
      elapsed: DateTime.now().difference(_joinedAt),
      micOn: state.micOn,
      micLocked: state.micLocked,
      camLocked: state.camLocked,
      micLockOn: state.micLockOn,
      micLockBusy: state.micLockBusy,
      cameraOn: state.cameraOn,
      screenSharing: state.screenSharing,
      handRaised: state.handRaised,
      recording: state.isRecording,
      liveOn: state.liveOnLine,
      canManage: state.canManage,
      unreadChat: state.unreadChat,
      waitingCount: state.canManage ? state.waitingRoom.length : 0,
      onPhoneCall: state.onPhoneCall,
      callEndedMuted: state.callEndedMuted,
      pinnedId: state.pinnedId,
      hideSelf: state.hideSelf,
      timerLabel: timerLabel(state.timer, manager: state.canManage, now: now),
      timerUrgent: state.timer != null &&
          state.timer!.visibleTo(manager: state.canManage) &&
          (state.timer!.expired || state.timer!.urgent(now)),
    );
  }

  PersonView _person(
    Participant participant,
    RoomState state, {
    String? label,
    bool isMe = false,
  }) {
    // A screen share is what the meeting is looking at, so it wins over a
    // face — and the tile says so, rather than silently showing a slide
    // where a person was a moment ago.
    final published = participant.videoTrackPublications.where(
      (p) => p.subscribed && !p.muted && p.track != null,
    );
    final (:screen, :camera, :other) = videoOf(
      published,
      isScreen: (p) => p.source == TrackSource.screenShareVideo,
      isCamera: (p) => p.source == TrackSource.camera,
    );
    // Hidden from everyone by a moderator: no face on any tile, but their own
    // phone still shows them theirs, as the web does. A screen they share is
    // not their face, and stays.
    final hidden = participant is! LocalParticipant && state.hiddenVideos.contains(participant.identity);
    final publication = screen ?? (hidden ? null : camera ?? other);
    final track = publication?.track;
    // Their face as well while they share: beside the share on the stage
    // (Presenter View), and in the pinned row, which shows the person, not
    // the share. This participant's own camera or nothing.
    final cameraTrack = screen == null || hidden ? null : camera?.track;

    final name = label ??
        (participant.name.isNotEmpty ? participant.name : participant.identity);

    return PersonView(
      id: participant.identity,
      name: name,
      video: track is VideoTrack
          // Keyed by the track: a renderer never switches to someone
          // else's track when tiles move, it moves with its own.
          ? VideoTrackRenderer(track, key: ObjectKey(track), fit: VideoViewFit.contain)
          : null,
      muted: participant.isMuted,
      speaking: participant.isSpeaking,
      handRaised: state.raisedHands.containsKey(participant.identity),
      sharing: screen != null,
      isMe: isMe,
      // This device knows its own role from the role lookup (and the owner
      // flag, which only the lookup gives it); everyone else's is in their
      // LiveKit metadata, kept current by the server.
      role: isMe ? state.role : participantRole(participant.metadata),
      owner: isMe ? state.isOwner : participantIsOwner(participant.metadata),
      camera: cameraTrack is VideoTrack
          ? VideoTrackRenderer(cameraTrack, key: ObjectKey(cameraTrack), fit: VideoViewFit.cover)
          : null,
      videoHidden: hidden,
      joinedAt: participant.joinedAt.millisecondsSinceEpoch,
    );
  }

  void _openParticipants(BuildContext context, RoomController controller) {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (_) => ParticipantsSheet(slug: widget.slug, title: widget.title),
    );
  }


  void _openChat(BuildContext context, RoomController controller, RoomState state) {
    controller.markChatRead();
    controller.chatOpen(true);
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (_) => ChatSheet(slug: widget.slug),
    ).whenComplete(() => controller.chatOpen(false));
  }

  void _openWaitingRoom(
    BuildContext context,
    RoomController controller,
    RoomState state,
  ) {
    controller.refreshWaitingRoom();
    showModalBottomSheet<void>(
      context: context,
      builder: (_) => WaitingRoomSheet(slug: widget.slug),
    );
  }

  void _openHostControls(
    BuildContext context,
    RoomController controller,
    RoomState state,
    Room room,
  ) {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (_) => HostControlsSheet(slug: widget.slug),
    );
  }
}

enum _LeaveChoice { stay, leave, endForEveryone }
