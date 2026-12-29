import 'package:flutter/widgets.dart';

/// How connected the meeting currently is.
///
/// Separate from whether we joined. A call can be fully joined and silently
/// dead, and the header must never claim otherwise — a stale participant
/// count is worse than none, because people act on it.
/// [weak] is still connected: LiveKit rates this device's own link as poor.
/// The participant count stays up, because it is still true.
enum RoomLinkState { live, weak, reconnecting, lost }

enum RoomLayout { speaker, grid }

/// What the meeting screen needs to draw one person.
///
/// [video] is a built widget rather than a track, because the two sides
/// render differently: production hands over LiveKit's renderer, the
/// showcase a gradient. Null means no video, and the tile shows an avatar.
@immutable
class PersonView {
  const PersonView({
    required this.id,
    required this.name,
    this.video,
    this.muted = true,
    this.speaking = false,
    this.handRaised = false,
    this.sharing = false,
    this.isMe = false,
    this.role,
    this.owner = false,
    this.camera,
    this.videoHidden = false,
    this.joinedAt = 0,
  });

  final String id;
  final String name;
  final Widget? video;
  final bool muted;
  final bool speaking;
  final bool handRaised;
  final bool sharing;
  final bool isMe;

  /// Their role in this meeting as LiveKit carries it in their metadata:
  /// 'host' (the owner is one too), 'cohost' (a moderator), 'attendee',
  /// 'guest'. The server updates it live when someone is promoted.
  final String? role;

  /// The meeting's owner, which the role alone does not say.
  final bool owner;

  /// Their camera, while [video] shows their screen share instead. Null
  /// when [video] is the camera (or there is none).
  final Widget? camera;

  /// An Owner, Host or Moderator hid their video from everyone (the web's
  /// "Hide video"): neither [video] nor [camera] has their face, and it is
  /// not asked for.
  final bool videoHidden;

  /// When they came in (ms), for the order of two shares; 0 when unknown.
  final int joinedAt;

  /// Their place in the row pinned at the top of everyone's meeting: 0 the
  /// Owner, 1 a Host, 2 a Moderator; null for everyone else. From the role
  /// the server puts in their metadata, so every screen agrees.
  int? get pinRank => pinRankOf(role, owner: owner);

  /// This person as their tile in the pinned row: their face, not their
  /// screen, which is the main view below the row.
  PersonView get asPinned => PersonView(
        id: id,
        name: name,
        video: sharing ? camera : (camera ?? video),
        muted: muted,
        speaking: speaking,
        handRaised: handRaised,
        isMe: isMe,
        role: role,
        owner: owner,
      );

  /// This person while they are left out of their own screen ("Hide me") but
  /// share theirs: the screen stays, the face goes.
  PersonView get withoutFace => PersonView(
        id: id,
        name: name,
        video: sharing ? video : null,
        muted: muted,
        speaking: speaking,
        handRaised: handRaised,
        sharing: sharing,
        isMe: isMe,
        role: role,
        owner: owner,
        videoHidden: true,
        joinedAt: joinedAt,
      );

  bool get cameraOn => video != null;

  /// Host or moderator: someone the Demote action applies to.
  bool get elevated => owner || role == 'host' || role == 'cohost';

  /// What their tile says about them, or null for an ordinary participant.
  String? get roleLabel {
    if (owner) return 'Owner';
    if (role == 'host') return 'Host';
    if (role == 'cohost') return 'Moderator';
    return null;
  }
}

/// A role as LiveKit carries it ('host', 'cohost', 'attendee', 'guest'), as
/// people read it. 'cohost' is a Moderator on every screen (#462); spelling
/// the wire value out showed "Cohost".
/// The place of a role in the pinned row and at the top of the people
/// list: 0 the Owner, 1 a Host, 2 a Moderator; null for everyone else.
int? pinRankOf(String? role, {bool owner = false}) => switch (role) {
      'host' => owner ? 0 : 1,
      'cohost' => 2,
      _ => null,
    };

/// Everyone, with the Owner, then Hosts, then Moderators first, then
/// everyone else in the order given (the web's People panel does the same).
List<T> rolesFirst<T>(List<T> people, int? Function(T) rankOf) {
  final ranked = [
    for (var i = 0; i < people.length; i++) (person: people[i], rank: rankOf(people[i]), at: i),
  ];
  // List.sort is not stable: ties go by their place in the list.
  ranked.sort((a, b) {
    final byRank = (a.rank ?? 3).compareTo(b.rank ?? 3);
    return byRank != 0 ? byRank : a.at.compareTo(b.at);
  });
  return [for (final r in ranked) r.person];
}

String wireRoleLabel(String role) => switch (role) {
      'owner' => 'Owner',
      'host' => 'Host',
      'cohost' => 'Moderator',
      'attendee' => 'Attendee',
      'guest' => 'Guest',
      '' => '',
      _ => role[0].toUpperCase() + role.substring(1),
    };

/// The meeting, as the screen sees it.
@immutable
class RoomView {
  const RoomView({
    required this.title,
    required this.people,
    required this.link,
    required this.elapsed,
    this.micOn = false,
    this.micLocked = false,
    this.camLocked = false,
    this.micLockOn = false,
    this.micLockBusy = false,
    this.cameraOn = false,
    this.screenSharing = false,
    this.handRaised = false,
    this.recording = false,
    this.liveOn,
    this.canManage = false,
    this.unreadChat = 0,
    this.waitingCount = 0,
    this.onPhoneCall = false,
    this.callEndedMuted = false,
    this.pinnedId,
    this.timerLabel,
    this.timerUrgent = false,
    this.shareId,
    this.hideSelf = false,
  });

  /// Whose shared screen this viewer is watching, by id; ignored once they
  /// stop sharing. Null: the first of [sharers].
  final String? shareId;

  /// "Hide me": this person is left out of their own screen. Everyone else
  /// sees them as before, and they stay in the count and in People.
  final bool hideSelf;

  /// Everyone sharing a screen, in the one order every screen agrees on (the
  /// web's orderShares): staff first, then who came in first, then by id.
  List<PersonView> get sharers => [for (final p in people) if (p.sharing) p]
    ..sort((a, b) {
      final byRank = (a.pinRank ?? 3).compareTo(b.pinRank ?? 3);
      if (byRank != 0) return byRank;
      final byTime = a.joinedAt.compareTo(b.joinedAt);
      return byTime != 0 ? byTime : a.id.compareTo(b.id);
    });

  /// The meeting as this screen's stage shows it, watching [shareId]'s
  /// screen: without this person when they hid themselves (their shared
  /// screen stays).
  RoomView onStage(String? shareId) => _withPeople(
        !hideSelf
            ? people
            : [
                for (final p in people)
                  if (!p.isMe) p else if (p.sharing) p.withoutFace,
              ],
        shareId: shareId,
      );

  /// The meeting timer as the header shows it ("04:59 left", "Time's up"),
  /// or null when there is none for this person to see.
  final String? timerLabel;

  /// The timer's last stretch, or over: said in the warning colour.
  final bool timerUrgent;

  /// Whom this person pinned to the big tile, by id. Only on their own
  /// screen; ignored once that person has left.
  final String? pinnedId;

  /// The pinned person, while they are still here.
  PersonView? get pinned {
    if (pinnedId == null) return null;
    for (final person in people) {
      if (person.id == pinnedId) return person;
    }
    return null;
  }

  final String title;
  final List<PersonView> people;
  final RoomLinkState link;

  /// How long this device has been in the meeting.
  final Duration elapsed;

  final bool micOn;

  /// An Owner, Host or Moderator locked this person's microphone: the Mic
  /// button shows a lock and says why instead of unmuting.
  final bool micLocked;

  /// The camera is locked: with the microphone, or on its own while this
  /// person is allowed to talk.
  final bool camLocked;

  /// Participant microphones are locked in this meeting (the toolbar's
  /// "Unmute everyone"), as the server last confirmed it.
  final bool micLockOn;
  final bool micLockBusy;
  final bool cameraOn;
  final bool screenSharing;
  final bool handRaised;
  final bool recording;

  /// "Live on YouTube": the meeting is being streamed out. Null when not.
  final String? liveOn;

  /// Whether the server would accept a moderation request from this
  /// person. Showing the controls is a convenience; the server checks the
  /// role again on every one of them.
  final bool canManage;

  final int unreadChat;
  final int waitingCount;

  /// A phone call has this device's microphone. Shown for as long as it
  /// lasts, because a snackbar is gone before anyone looks back at the
  /// meeting.
  final bool onPhoneCall;

  /// A call that muted this device has ended; the microphone is still off.
  final bool callEndedMuted;

  /// Whoever this person pinned, else whoever is sharing, else whoever is
  /// speaking, else the first person who is not this device.
  ///
  /// Falls back to this device only when nobody else is here, so a meeting
  /// of one shows something rather than an empty stage.
  PersonView? get focus {
    if (people.isEmpty) return null;
    final pin = pinned;
    if (pin != null) return pin;
    final shares = sharers;
    if (shares.isNotEmpty) {
      return shares.firstWhere((p) => p.id == shareId, orElse: () => shares.first);
    }
    for (final person in people) {
      if (person.speaking && !person.isMe) return person;
    }
    for (final person in people) {
      if (!person.isMe) return person;
    }
    return people.first;
  }

  List<PersonView> get others =>
      [for (final person in people) if (person != focus) person];

  /// The Owner, then Hosts, then Moderators, pinned in a row at the top
  /// for everyone. People of one role keep their order in [people] (the
  /// order they came in), so the row does not shuffle as people speak.
  List<PersonView> get rolePinned {
    final at = <String, int>{for (var i = 0; i < people.length; i++) people[i].id: i};
    final pins = [for (final person in people) if (person.pinRank != null) person];
    // List.sort is not stable: ties go by their place in the meeting.
    pins.sort((a, b) {
      final byRank = a.pinRank!.compareTo(b.pinRank!);
      return byRank != 0 ? byRank : at[a.id]!.compareTo(at[b.id]!);
    });
    return pins;
  }

  /// Who the main area shows while the row is up: everyone not in it, and
  /// from the row whoever is sharing (the share is the main view) and
  /// whoever this person pinned to the big tile.
  List<PersonView> get _mainPeople => [
        for (final person in people)
          if (person.pinRank == null || person.sharing || person.id == pinnedId) person,
      ];

  /// Whether the pinned row is shown: when there is someone to pin and the
  /// main area would still show someone other than this device, or a
  /// share. With only this device left there (a host alone, or a host and
  /// you in a call of two) the row would shrink the host to a strip above
  /// your own face; the ordinary layout shows everyone instead.
  ///
  /// The stage also leaves it out while a shared screen is the big view
  /// ([shareOnStage]): the row took a band off the top of the share.
  bool get showsPinnedRow =>
      rolePinned.isNotEmpty && _mainPeople.any((p) => !p.isMe || p.sharing);

  /// A shared screen is the big tile of the speaker view: someone is
  /// sharing and nobody else is pinned to the big tile on this screen.
  bool get shareOnStage => focus?.sharing ?? false;

  /// The meeting as the main area below the pinned row sees it.
  RoomView get mainArea => showsPinnedRow ? _withPeople(_mainPeople) : this;

  RoomView _withPeople(List<PersonView> people, {String? shareId}) => RoomView(
        title: title,
        people: people,
        link: link,
        elapsed: elapsed,
        micOn: micOn,
        cameraOn: cameraOn,
        screenSharing: screenSharing,
        handRaised: handRaised,
        recording: recording,
        liveOn: liveOn,
        canManage: canManage,
        unreadChat: unreadChat,
        waitingCount: waitingCount,
        onPhoneCall: onPhoneCall,
        callEndedMuted: callEndedMuted,
        pinnedId: pinnedId,
        timerLabel: timerLabel,
        timerUrgent: timerUrgent,
        shareId: shareId ?? this.shareId,
        hideSelf: hideSelf,
      );

  /// mm:ss, or h:mm:ss once it has been going that long.
  String get clock {
    final m = elapsed.inMinutes.remainder(60).toString().padLeft(2, '0');
    final s = elapsed.inSeconds.remainder(60).toString().padLeft(2, '0');
    final h = elapsed.inHours;
    return h > 0 ? '$h:$m:$s' : '$m:$s';
  }
}

/// What the screen can ask the meeting to do.
///
/// Callbacks rather than a controller interface, so the screen has no
/// opinion about whether it is driving LiveKit or a sample.
@immutable
class RoomActions {
  const RoomActions({
    required this.toggleMic,
    required this.toggleCamera,
    required this.toggleHand,
    required this.leave,
    this.switchCamera,
    this.toggleScreenShare,
    this.shareWithCamera,
    this.toggleHideSelf,
    this.openVideoEffects,
    this.react,
    this.enterPip,
    this.openAudioOutput,
    this.audioOutputLabel,
    this.openTranslation,
    this.translationLabel,
    this.setCaptions,
    this.toggleRecording,
    this.isRecording = false,
    this.recordingNote,
    this.recordingSubtitle,
    this.captionsOn = false,
    this.openDetails,
    this.invite,
    this.openFeedback,
    this.openChangeName,
    this.dismissCallEnded,
    this.openChat,
    this.openParticipants,
    this.openHostControls,
    this.openWaitingRoom,
    this.openPersonMenu,
    this.unpin,
    this.openCameraPicker,
    this.openMicPicker,
    this.muteAll,
    this.toggleMicLock,
  });

  final Future<void> Function() toggleMic;
  final Future<void> Function() toggleCamera;
  final Future<void> Function() toggleHand;
  final Future<void> Function() leave;

  /// "Mute all": mutes everyone but the Owner, Hosts and Moderators once;
  /// they can unmute themselves. "Lock mics" / "Unlock mics": keeps them
  /// muted until unlocked. Null for anyone but the Owner, a Host or a
  /// Moderator (the server checks again).
  final Future<void> Function()? muteAll;
  final Future<void> Function()? toggleMicLock;

  /// Null where the action is not available, which is how the screen knows
  /// to leave the control out rather than show one that does nothing.
  final Future<void> Function()? switchCamera;
  final Future<void> Function()? toggleScreenShare;

  /// Share the screen and turn the camera on with it, for someone who chose
  /// that in so many words. [toggleScreenShare] never touches the camera.
  final Future<void> Function()? shareWithCamera;

  /// "Hide me" / "Show me": this person's own tile, on their own screen only.
  final VoidCallback? toggleHideSelf;

  /// Opens Video effects. While null the presenter bar has no button for it.
  final VoidCallback? openVideoEffects;
  final void Function(String key)? react;

  /// Float the meeting into a Picture in Picture window. Null where the
  /// platform has no such thing, so the control is absent rather than
  /// present and inert.
  final Future<bool> Function()? enterPip;

  /// Open the audio output picker. Null where the platform does not let an
  /// app move the audio.
  final VoidCallback? openAudioOutput;

  /// What the sound is currently coming out of, for the row's subtitle.
  final String? audioOutputLabel;

  /// Open the live-translation picker, and what it currently reads.
  final VoidCallback? openTranslation;
  final String? translationLabel;

  /// Switch the meeting's live captions (CC) on or off for everyone; null
  /// for someone who is not a host, who is only told whether they are on.
  final Future<void> Function(bool on)? setCaptions;

  /// Record or stop, in More, for anyone who may record: the owner, a Host,
  /// a Moderator, or someone added to the meeting by name. Null when they
  /// may not, or may but cannot now (see [recordingNote]).
  final Future<void> Function()? toggleRecording;
  final bool isRecording;

  /// Why someone who may record cannot right now (the owner's plan, or a
  /// recording already running from another device). The Record row shows
  /// greyed out with this under it, rather than not at all.
  final String? recordingNote;

  /// The line under an offered Record row.
  final String? recordingSubtitle;

  /// The meeting's live captions are on.
  final bool captionsOn;

  /// Open the meeting's details.
  final VoidCallback? openDetails;

  /// Share the meeting's link through the phone's share menu.
  final VoidCallback? invite;

  /// Tell the organiser about a problem ("Send feedback").
  final VoidCallback? openFeedback;

  /// The name everyone in the meeting sees ("Change my name").
  final VoidCallback? openChangeName;

  /// Put away the call-ended reminder.
  final VoidCallback? dismissCallEnded;

  final VoidCallback? openChat;
  final VoidCallback? openParticipants;
  final VoidCallback? openHostControls;
  final VoidCallback? openWaitingRoom;

  /// What can be done to one person, opened by a long press on their tile:
  /// Pin for everyone, and the host actions (mute, camera off, roles,
  /// remove) for a host.
  final void Function(PersonView person)? openPersonMenu;

  /// Lets the pinned person go, from the "Pinned" chip on the big tile.
  final VoidCallback? unpin;

  /// Which camera, and which microphone-and-speaker, to use: the ▾ beside
  /// those buttons on the web.
  final VoidCallback? openCameraPicker;
  final VoidCallback? openMicPicker;
}
