import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart' show AppLifecycleListener, AppLifecycleState;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart' show Helper;
import 'package:livekit_client/livekit_client.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../auth/auth_controller.dart' show authProvider;
import '../core/api_client.dart';
import '../core/client_info.dart';
import '../core/load_error.dart';
import '../events/event.dart';
import '../events/languages.dart' show languageFor;
import '../groups/presence_heartbeat.dart';
import '../meetings/presenter_view.dart' show StageMemory;
import 'audio_routes.dart';
import 'auto_rejoin.dart';
import 'chat_poller.dart';
import 'headset_keeper.dart';
import 'join_report.dart';
import 'meeting_drop.dart';
import 'meeting_presence.dart';
import 'phone_call_policy.dart';
import 'live_stream.dart';
import 'meeting_timer.dart';
import 'plan_limit.dart';
import 'reconnect_watchdog.dart';
import 'big_meeting.dart';
import 'service_full.dart';
import 'share_flow.dart';
import 'translation_voice.dart';
import 'weak_link.dart';
import '../settings/meeting_defaults.dart';

/// Data-channel topics, matching the web client exactly.
///
/// These strings are the wire protocol between this app and every browser
/// already in the room, so they are copied from the components that define
/// them (ChatPanel.tsx, ReactionsBar.tsx, RaiseHandButton.tsx) rather than
/// invented here. Changing one in isolation would split the room in two.
class Topics {
  const Topics._();
  static const chat = 'neo-chat';
  static const typing = 'neo-typing';
  static const moderation = 'neo-mod';
  static const reactions = 'neo-reactions';
  static const hand = 'neo-hand';
}

/// Whether the app still has a working link to the meeting.
///
/// Separate from [JoinPhase], which is about getting in. This is about
/// staying in: a call can be fully joined and silently dead.
enum RoomLink { live, reconnecting, lost }

/// Why the app is not in the room yet.
enum JoinPhase {
  /// The "Full name for attendance" step (attendance_name.dart): shown before
  /// the first join of this meeting, and again if the server asks for it.
  confirmName,

  connecting,

  /// The host has not arrived. The room exists; nobody may publish into an
  /// empty meeting until someone hosts it.
  waitingForHost,

  /// Knocked at the waiting room, waiting on a host to admit.
  knocking,

  /// A host said no.
  denied,
  locked,
  full,
  failed,
  connected,
}

@immutable
class ChatLine {
  const ChatLine({
    required this.id,
    required this.name,
    required this.text,
    required this.at,
    this.isDirect = false,
    this.attachments = const [],
  });

  final String id;
  final String name;
  final String text;
  final DateTime at;
  final bool isDirect;

  /// Files sent with the message: a picture shown in place, anything else
  /// as a card that opens it.
  final List<ChatAttachment> attachments;

  factory ChatLine.fromJson(Map<String, dynamic> json) => ChatLine(
        id: json['id'] as String? ?? '${json['ts']}-${json['userId']}',
        name: json['name'] as String? ?? 'Someone',
        text: json['text'] as String? ?? '',
        at: DateTime.tryParse(json['ts'] as String? ?? '')?.toLocal() ??
            DateTime.now(),
        isDirect: json['toUserId'] != null,
        attachments: [
          for (final a in (json['attachments'] as List? ?? const []))
            if (a is Map<String, dynamic>) ?ChatAttachment.fromJson(a),
        ],
      );
}

/// A file in a chat message, as the web's ChatAttachment
/// (src/types/event.ts): uploaded to /api/chat/upload, which answers with
/// this, then sent in the message's `attachments`.
@immutable
class ChatAttachment {
  const ChatAttachment({
    required this.url,
    required this.name,
    required this.mimeType,
    required this.size,
    required this.isImage,
  });

  final String url;
  final String name;
  final String mimeType;
  final int size;
  final bool isImage;

  static ChatAttachment? fromJson(Map<String, dynamic> json) {
    final url = json['url'];
    if (url is! String || url.isEmpty) return null;
    final size = json['size'];
    return ChatAttachment(
      url: url,
      name: json['name'] as String? ?? 'file',
      mimeType: json['mimeType'] as String? ?? 'application/octet-stream',
      size: size is num ? size.toInt() : 0,
      isImage: json['kind'] == 'image',
    );
  }

  Map<String, dynamic> toJson() => {
        'url': url,
        'name': name,
        'mimeType': mimeType,
        'size': size,
        'kind': isImage ? 'image' : 'file',
      };

  /// "2.4 MB", "830 KB".
  String get sizeLabel {
    if (size >= 1024 * 1024) return '${(size / (1024 * 1024)).toStringAsFixed(1)} MB';
    return '${(size / 1024).ceil()} KB';
  }
}

/// The largest file the chat accepts: the upload route's own limit.
const chatFileLimit = 10 * 1024 * 1024;

/// The type the upload route expects for a file, from its name. Only what
/// the route accepts; anything else is null and refused before uploading.
String? chatMimeType(String filename) {
  final dot = filename.lastIndexOf('.');
  final ext = dot < 0 ? '' : filename.substring(dot + 1).toLowerCase();
  return const {
    'jpg': 'image/jpeg',
    'jpeg': 'image/jpeg',
    'png': 'image/png',
    'gif': 'image/gif',
    'webp': 'image/webp',
    'heic': 'image/heic',
    'heif': 'image/heif',
    'pdf': 'application/pdf',
    'doc': 'application/msword',
    'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'xls': 'application/vnd.ms-excel',
    'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'ppt': 'application/vnd.ms-powerpoint',
    'pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'txt': 'text/plain',
    'csv': 'text/csv',
    'json': 'application/json',
    'zip': 'application/zip',
  }[ext];
}

Map<String, dynamic>? _metadata(String? metadata) {
  if (metadata == null || metadata.isEmpty) return null;
  try {
    final decoded = jsonDecode(metadata);
    return decoded is Map<String, dynamic> ? decoded : null;
  } catch (_) {
    return null;
  }
}

/// A participant's role in the meeting, from the metadata the token route
/// writes and the roles route rewrites: 'host', 'cohost', 'attendee',
/// 'guest'. Null when it says nothing, e.g. an agent.
String? participantRole(String? metadata) {
  final role = _metadata(metadata)?['role'];
  return role is String && role.isNotEmpty ? role : null;
}

/// Whether the metadata marks the meeting's owner.
bool participantIsOwner(String? metadata) => _metadata(metadata)?['owner'] == true;

/// What to tell a host when the waiting list changes from [before] to
/// [after], or null when nobody new is waiting.
///
/// Only arrivals are announced. Someone admitted, refused, or giving up is
/// not news, and a list that merely reappears after a failed poll must not
/// re-announce everyone in it — so this compares ids, not counts.
String? newKnockMessage(
  List<Map<String, dynamic>> before,
  List<Map<String, dynamic>> after,
) {
  final known = {for (final e in before) e['id']};
  final arrived = after.where((e) => !known.contains(e['id'])).toList();
  if (arrived.isEmpty) return null;
  if (arrived.length > 1) return '${arrived.length} people are waiting to join.';
  final name = (arrived.single['name'] as String?)?.trim();
  return '${name == null || name.isEmpty ? 'Someone' : name} is waiting to join.';
}

@immutable
class Reaction {
  const Reaction(this.emoji, this.at);
  final String emoji;
  final DateTime at;
}

@immutable
class RoomState {
  const RoomState({
    this.phase = JoinPhase.connecting,
    this.message,
    this.updateRequired = false,
    this.role = 'guest',
    this.micOn = false,
    this.cameraOn = false,
    this.screenSharing = false,
    this.handRaised = false,
    this.chat = const [],
    this.reactions = const [],
    this.raisedHands = const {},
    this.waitingRoom = const [],
    this.waitingRoomEnabled,
    this.recordingEgressId,
    this.recordingAudioEgressId,
    this.recordingFilepath,
    this.unreadChat = 0,
    this.chatError,
    this.chatUploading = 0,
    this.chatPacketsSeen = 0,
    this.dataPacketsSeen = 0,
    this.lastDataTopic,
    this.lastDataError,
    this.link = RoomLink.live,
    this.translateTo,
    this.caption,
    this.translatedCaption,
    this.transcriptionsSeen = 0,
    this.translationError,
    this.captionsOn = false,
    this.speakTranslations = true,
    this.noVoiceForTranslation = false,
    this.pinnedId,
    this.timer,
    this.timerError,
    this.onPhoneCall = false,
    this.mutedByPhoneCall = false,
    this.weakLink = false,
    this.drop,
    this.rejoining = false,
    this.callEndedMuted = false,
    this.endPinRequired = false,
    this.roomRecording = false,
    this.isOwner = false,
    this.recordingAllowed = true,
    this.streamingAllowed = true,
    this.translationAllowed = true,
    this.addedMayRecord = false,
    this.liveStream,
    this.liveOn,
    this.mediaRequest,
    this.micLocked = false,
    this.camLocked = false,
    this.micLockOn = false,
    this.micAllowed = const {},
    this.micLockBusy = false,
    this.hiddenVideos = const {},
    this.hideSelf = false,
  });

  final JoinPhase phase;

  /// Whose video an Owner, Host or Moderator hid from everyone (the web's
  /// "Hide video", /api/events/hide-video), by identity. Their camera stays
  /// on; no screen shows it.
  final Set<String> hiddenVideos;

  /// "Hide me": this person is left out of their own screen.
  final bool hideSelf;

  /// This person's microphone is locked by an Owner, Host or Moderator:
  /// LiveKit lets them publish, but not the microphone (the server's
  /// src/lib/micLock.ts). The Mic button shows a lock and says why.
  final bool micLocked;

  /// This person's camera (and screen) is locked: with the microphone, or on
  /// its own while they are allowed to talk (src/lib/micLock.ts "mic").
  final bool camLocked;

  /// Participant microphones are locked in this meeting, and whose account
  /// ids may unmute anyway — as a host or moderator's menus show it (from
  /// /api/livekit/mic-lock and the server's "mic_lock" message).
  final bool micLockOn;
  final Set<String> micAllowed;

  /// The toolbar's "Mute everyone" is waiting for the server.
  final bool micLockBusy;

  /// A host or moderator asking this person to unmute or turn their camera
  /// on, waiting for an answer. Null when nobody is asking.
  final MediaRequest? mediaRequest;
  final String? message;

  /// The server refused this join until the app is updated (426
  /// app_update_required): the failure screen offers Update.
  final bool updateRequired;

  /// host | cohost | speaker | viewer | attendee | guest
  final String role;
  final bool micOn;
  final bool cameraOn;
  final bool screenSharing;
  final bool handRaised;
  final List<ChatLine> chat;
  final List<Reaction> reactions;

  /// identity -> display name, for everyone currently raising a hand.
  final Map<String, String> raisedHands;
  final List<Map<String, dynamic>> waitingRoom;

  /// Whether this meeting has a waiting room, as the server last said.
  /// Null until a host's first look at the queue answers; others never
  /// learn it, and never need to.
  final bool? waitingRoomEnabled;
  final String? recordingEgressId;

  /// The audio-only recording the server starts beside the video one, and
  /// the video's file path. Both go back on Stop, as the web sends them.
  /// The app used to keep only [recordingEgressId], so Stop ended the video
  /// and left the audio recording running: LiveKit still reported the room
  /// as recorded fifteen minutes later, until the room was closed.
  final String? recordingAudioEgressId;
  final String? recordingFilepath;
  final int unreadChat;

  /// Why the chat is empty, when it is empty for a reason.
  final String? chatError;

  /// Files on their way to the chat right now.
  final int chatUploading;

  /// How many `neo-chat` packets have arrived over the data channel.
  ///
  /// Shown in the chat sheet because "nobody has typed" and "messages are
  /// arriving but not being displayed" look identical otherwise, and they
  /// need opposite fixes.
  final int chatPacketsSeen;

  /// Every data packet that reached the app, whatever its topic and whether
  /// or not it could be decoded, plus what the last one looked like.
  final int dataPacketsSeen;
  final String? lastDataTopic;
  final String? lastDataError;

  /// Whether the meeting is still actually reachable.
  final RoomLink link;

  /// The language captions are being translated into, or null for off.
  final String? translateTo;

  /// The most recent final caption, as spoken.
  final String? caption;

  /// That caption in [translateTo]. Null while it is being fetched.
  final String? translatedCaption;

  /// How many transcription segments have arrived from LiveKit.
  ///
  /// Kept because "nobody is speaking" and "captions are not reaching this
  /// device" look identical on screen and need opposite fixes — the same
  /// reason the chat packet counters exist. Transcriptions travel the same
  /// path as data packets, which failed entirely on one bad network
  /// (livekit/client-sdk-flutter#1221) and worked on the next.
  final int transcriptionsSeen;

  /// Why a translation did not appear, when it did not.
  final String? translationError;

  /// The meeting's live captions are on, as the host last announced them
  /// ({type: 'captions', enabled} on the data channel, the web's message).
  /// Translation has nothing to translate without them.
  final bool captionsOn;

  /// Read translations aloud, not only show them. On by default: hearing
  /// the meeting in your language is the point.
  final bool speakTranslations;

  /// This phone has no voice for the chosen language (Google's has none
  /// for Igbo, Hausa or Yoruba): the translation can only be read, and
  /// the meeting is not turned down for a voice that will never speak.
  final bool noVoiceForTranslation;

  /// Whom this device pinned to the big tile (a participant identity).
  /// Local only: nobody else's screen changes.
  final String? pinnedId;

  /// The meeting's countdown, as the server last said; null until asked.
  final MeetingTimerState? timer;

  /// Why a host's timer change did not happen.
  final String? timerError;

  /// A phone call is ringing or in progress on this device.
  final bool onPhoneCall;

  /// The microphone is off because of that call rather than by choice, so
  /// hanging up knows there is something to tell the person.
  final bool mutedByPhoneCall;

  /// LiveKit rates this device's own connection as poor. Separate from
  /// [link]: a weak meeting is still connected, and its participant count
  /// is still true.
  final bool weakLink;

  /// Set when a meeting this device was in ended under it — as opposed
  /// to a join that never got in, which keeps using [message].
  final MeetingDrop? drop;

  /// The app is getting back into a meeting the network dropped, by
  /// itself. The screen says so instead of offering a button.
  final bool rejoining;

  /// A phone call that muted this device has ended and the microphone is
  /// still off. Shown until the person unmutes or puts it away.
  final bool callEndedMuted;

  /// Ending this meeting for everyone needs its End Meeting PIN. From the
  /// role lookup, so the app can ask before trying rather than after.
  final bool endPinRequired;

  /// LiveKit says the room is being recorded, whoever started it. Sent to
  /// every participant by the server; [recordingEgressId] is only known to
  /// the device that started the recording.
  final bool roomRecording;

  /// Whether the meeting owner's plan includes recording (Pro and above).
  /// Record is not offered otherwise; the server refuses it anyway. True
  /// until the plan is known, so an older token hides nothing it shouldn't.
  final bool recordingAllowed;

  /// Whether the owner's plan includes Go Live (Enterprise). True until
  /// the plan is known; the server refuses it anyway.
  final bool streamingAllowed;

  /// Live translation is on the meeting owner's plan (Pro and above).
  final bool translationAllowed;

  /// Added to the meeting by name: may record though not a host.
  final bool addedMayRecord;

  /// The livestream this host is running, as the server last reported it.
  final LiveStreamView? liveStream;

  /// "Live on YouTube", told by whichever host started it — this device's
  /// own stream, or another's data packet. Null when not streaming.
  final String? liveOn;

  /// What the header says about streaming, from either source.
  String? get liveOnLine => liveStream?.liveOn ?? liveOn;

  /// This person owns the meeting. Only the owner may make someone a host
  /// (FRS §1.1), as on the web.
  final bool isOwner;

  bool get canManage => role == 'host' || role == 'cohost';

  /// Roles and Remove: host rank on the server (role:grant, participant:kick),
  /// as the web's menus have it. A moderator is not offered what would 403.
  /// Muting someone is moderator rank (participant:mute), so it is
  /// [canManage].
  bool get canModerateOthers => role == 'host';
  /// Whether the meeting is being recorded, as far as anyone can tell.
  ///
  /// Used to be only [recordingEgressId], which is set on the device that
  /// pressed Record and nowhere else: on the phone, a recording started
  /// from another device ran for over two minutes with no sign of it in
  /// the header. Everyone in a recorded meeting is entitled to know.
  bool get isRecording => recordingEgressId != null || roomRecording;

  /// Whether this device started the recording, and so can stop it: the
  /// server's stop route needs the egress id, which only it has.
  bool get recordingHere => recordingEgressId != null;
  bool get inRoom => phase == JoinPhase.connected;

  RoomState copyWith({
    JoinPhase? phase,
    String? message,
    bool? updateRequired,
    String? role,
    bool? micOn,
    bool? cameraOn,
    bool? screenSharing,
    bool? handRaised,
    List<ChatLine>? chat,
    List<Reaction>? reactions,
    Map<String, String>? raisedHands,
    List<Map<String, dynamic>>? waitingRoom,
    bool? waitingRoomEnabled,
    String? recordingEgressId,
    String? recordingAudioEgressId,
    String? recordingFilepath,
    int? unreadChat,
    String? chatError,
    int? chatUploading,
    int? chatPacketsSeen,
    int? dataPacketsSeen,
    String? lastDataTopic,
    String? lastDataError,
    RoomLink? link,
    String? translateTo,
    String? caption,
    String? translatedCaption,
    int? transcriptionsSeen,
    String? translationError,
    bool? captionsOn,
    bool? speakTranslations,
    bool? noVoiceForTranslation,
    String? pinnedId,
    bool clearPin = false,
    MeetingTimerState? timer,
    String? timerError,
    bool clearTimerError = false,
    bool? onPhoneCall,
    bool? mutedByPhoneCall,
    bool? weakLink,
    MeetingDrop? drop,
    bool? rejoining,
    bool? callEndedMuted,
    bool? endPinRequired,
    bool? roomRecording,
    bool? isOwner,
    bool? recordingAllowed,
    bool? streamingAllowed,
    bool? translationAllowed,
    bool? addedMayRecord,
    LiveStreamView? liveStream,
    bool clearLiveStream = false,
    String? liveOn,
    bool clearLiveOn = false,
    MediaRequest? mediaRequest,
    bool clearMediaRequest = false,
    bool? micLocked,
    bool? camLocked,
    bool? micLockOn,
    Set<String>? micAllowed,
    bool? micLockBusy,
    Set<String>? hiddenVideos,
    bool? hideSelf,
    bool clearMessage = false,
    bool clearRecording = false,
    bool clearChatError = false,
    bool clearTranslation = false,
    bool clearTranslatedCaption = false,
    bool clearTranslationError = false,
    bool clearDrop = false,
  }) =>
      RoomState(
        phase: phase ?? this.phase,
        message: clearMessage ? null : (message ?? this.message),
        updateRequired: updateRequired ?? this.updateRequired,
        role: role ?? this.role,
        micOn: micOn ?? this.micOn,
        cameraOn: cameraOn ?? this.cameraOn,
        screenSharing: screenSharing ?? this.screenSharing,
        handRaised: handRaised ?? this.handRaised,
        chat: chat ?? this.chat,
        reactions: reactions ?? this.reactions,
        raisedHands: raisedHands ?? this.raisedHands,
        waitingRoom: waitingRoom ?? this.waitingRoom,
        waitingRoomEnabled: waitingRoomEnabled ?? this.waitingRoomEnabled,
        recordingEgressId:
            clearRecording ? null : (recordingEgressId ?? this.recordingEgressId),
        recordingAudioEgressId: clearRecording
            ? null
            : (recordingAudioEgressId ?? this.recordingAudioEgressId),
        recordingFilepath: clearRecording
            ? null
            : (recordingFilepath ?? this.recordingFilepath),
        unreadChat: unreadChat ?? this.unreadChat,
        chatError: clearChatError ? null : (chatError ?? this.chatError),
        chatUploading: chatUploading ?? this.chatUploading,
        chatPacketsSeen: chatPacketsSeen ?? this.chatPacketsSeen,
        dataPacketsSeen: dataPacketsSeen ?? this.dataPacketsSeen,
        lastDataTopic: lastDataTopic ?? this.lastDataTopic,
        lastDataError: lastDataError ?? this.lastDataError,
        link: link ?? this.link,
        translateTo: clearTranslation ? null : (translateTo ?? this.translateTo),
        caption: caption ?? this.caption,
        translatedCaption: clearTranslatedCaption
            ? null
            : (translatedCaption ?? this.translatedCaption),
        transcriptionsSeen: transcriptionsSeen ?? this.transcriptionsSeen,
        translationError: clearTranslationError
            ? null
            : (translationError ?? this.translationError),
        captionsOn: captionsOn ?? this.captionsOn,
        speakTranslations: speakTranslations ?? this.speakTranslations,
        noVoiceForTranslation: noVoiceForTranslation ?? this.noVoiceForTranslation,
        pinnedId: clearPin ? null : (pinnedId ?? this.pinnedId),
        timer: timer ?? this.timer,
        timerError: clearTimerError ? null : (timerError ?? this.timerError),
        onPhoneCall: onPhoneCall ?? this.onPhoneCall,
        mutedByPhoneCall: mutedByPhoneCall ?? this.mutedByPhoneCall,
        weakLink: weakLink ?? this.weakLink,
        drop: clearDrop ? null : (drop ?? this.drop),
        rejoining: rejoining ?? this.rejoining,
        callEndedMuted: callEndedMuted ?? this.callEndedMuted,
        endPinRequired: endPinRequired ?? this.endPinRequired,
        roomRecording: roomRecording ?? this.roomRecording,
        isOwner: isOwner ?? this.isOwner,
        recordingAllowed: recordingAllowed ?? this.recordingAllowed,
        streamingAllowed: streamingAllowed ?? this.streamingAllowed,
        translationAllowed: translationAllowed ?? this.translationAllowed,
        addedMayRecord: addedMayRecord ?? this.addedMayRecord,
        liveStream: clearLiveStream ? null : (liveStream ?? this.liveStream),
        liveOn: clearLiveOn ? null : (liveOn ?? this.liveOn),
        mediaRequest: clearMediaRequest ? null : (mediaRequest ?? this.mediaRequest),
        micLocked: micLocked ?? this.micLocked,
        camLocked: camLocked ?? this.camLocked,
        micLockOn: micLockOn ?? this.micLockOn,
        micAllowed: micAllowed ?? this.micAllowed,
        micLockBusy: micLockBusy ?? this.micLockBusy,
        hiddenVideos: hiddenVideos ?? this.hiddenVideos,
        hideSelf: hideSelf ?? this.hideSelf,
      );
}

/// What a locked microphone says, word for word as on the web.
const kMicLockedMessage = 'Your microphone and camera are locked. An Owner, Host, or Moderator can allow you to turn them on.';
const kMicAllowedMessage = 'You can now turn your microphone and camera on.';
/// Allowed to talk while the meeting stays locked: the microphone only.
const kMicOnlyAllowedMessage = 'You can now unmute. Your camera stays locked.';
const kCamLockedMessage = 'Your camera is locked. An Owner, Host, or Moderator can unlock it.';

/// Whether LiveKit's permission locks the camera: in the meeting, nothing may
/// be published, or a list without the camera — someone allowed to talk while
/// the meeting is locked has the microphone only. Before joining, not a lock.
bool camLockedBy(ParticipantPermissions? perms, {bool joined = true}) {
  if (perms == null) return false;
  if (!perms.canPublish) return joined;
  final sources = perms.canPublishSources;
  return sources.isNotEmpty && !sources.any((s) => s.value == 1); // 1 = CAMERA
}

/// Whether LiveKit's permission locks this person: in the meeting, nothing
/// may be published (the lock takes microphone, camera and screen), or the
/// earlier lock's list without the microphone. Before joining, LiveKit
/// reports no publishing at all; that is not a lock ([joined] false).
bool micLockedBy(ParticipantPermissions? perms, {bool joined = true}) {
  if (perms == null) return false;
  if (!perms.canPublish) return joined;
  final sources = perms.canPublishSources;
  return sources.isNotEmpty && !sources.any((s) => s.value == 2); // 2 = MICROPHONE
}

/// "Please unmute" or "please turn your camera on", from a host or moderator
/// (`/api/livekit/moderate` → `{type: 'media_request', kind, to, fromName}`).
@immutable
class MediaRequest {
  const MediaRequest({required this.video, required this.fromName});

  /// Camera; false for the microphone.
  final bool video;
  final String fromName;

  /// The request in a data packet, or null if it is not one for [myIdentity]
  /// (the server addresses it to one person; the web checks `to` as well).
  static MediaRequest? fromPayload(Map<String, dynamic> p, {String? myIdentity}) {
    if (p['type'] != 'media_request') return null;
    final kind = p['kind'];
    if (kind != 'audio' && kind != 'video') return null;
    final to = p['to'];
    if (to is String && to.isNotEmpty && myIdentity != null && to != myIdentity) return null;
    final from = p['fromName'];
    return MediaRequest(video: kind == 'video', fromName: from is String && from.trim().isNotEmpty ? from.trim() : 'The host');
  }
}

/// Joining a meeting and everything that happens inside it.
///
/// The server decides who may do what; this asks and reports. Nothing here
/// grants a permission locally — a viewer's microphone button is absent
/// because LiveKit refuses the publish, not because the app hid it.
class RoomController extends StateNotifier<RoomState> {
  RoomController({required this.api, required this.slug, this.signedOutReason})
      : super(const RoomState()) {
    // Lifecycle tracing (debug only). A meeting that keeps restarting looks
    // identical from outside whether this app is throwing the connection
    // away and rebuilding it, or the SDK is reconnecting underneath a
    // controller that never moved. Those have opposite owners.
    debugPrint('[neo-room] controller created for $slug');
    MeetingPresence.instance.networkReturns.addListener(_onNetworkBack);
    // A fresh count of attempts for each meeting.
    AudioRoutes.instance.headsetKeeper = HeadsetKeeper();
    MeetingPresence.instance.callAudio.addListener(_onCallAudio);
  }

  /// Android moved the call's audio. Keeps a meeting on the Bluetooth
  /// headset once it has been there (see HeadsetKeeper).
  void _onCallAudio() {
    if (_disposed) return;
    final audio = MeetingPresence.instance.callAudio.value;
    if (audio == null) return;
    debugPrint('[neo-audio] route ${audio.route}, headset ${audio.headset}');
    final action = AudioRoutes.instance.headsetKeeper.changed(
      audio,
      DateTime.now(),
      speakerChosen: AudioRoutes.instance.speakerPreferred,
    );
    switch (action) {
      case HeadsetAction.reclaim:
        // A moment's grace: a route that flickers on its own comes back by
        // itself, and asking into the middle of that only adds a switch.
        Future<void>.delayed(const Duration(seconds: 2), () async {
          if (_disposed) return;
          if (MeetingPresence.instance.callAudio.value?.onHeadset ?? false) return;
          final ok = await MeetingPresence.instance.useHeadset();
          debugPrint('[neo-audio] asked for the headset back: $ok');
        });
      case HeadsetAction.giveUp:
        debugPrint('[neo-audio] headset taken again at once; leaving it');
        state = state.copyWith(
          message: 'Another app keeps taking your earbuds for calls. '
              'Choose them in Audio output to switch back.',
        );
      case HeadsetAction.none:
        break;
    }
  }

  final ApiClient api;
  final String slug;

  /// Why this phone was signed out, if it was (AuthController
  /// .signedOutReason). Asked when the server removes this person: a
  /// signed-out device is taken out of its meetings too, and LiveKit calls
  /// that "participant removed", the same as a host doing it.
  final Future<String?> Function()? signedOutReason;

  static Room _newRoom() => Room(
        roomOptions: const RoomOptions(
          adaptiveStream: true,
          // A phone on mobile data should send fewer layers, not choke.
          dynacast: true,
        ),
      );

  Room _room = _newRoom();
  bool _roomUsed = false;

  /// The current meeting connection. Replaced on every connect after the
  /// first, so read it fresh rather than holding on to it.
  Room get room => _room;

  EventsListener<RoomEvent>? _listener;
  Timer? _knockTimer;
  Timer? _hostTimer;
  late final _chatPoller =
      ChatPoller(poll: () => _loadChatHistory(merge: true));
  late final _waitingPoller = ChatPoller(
    poll: () => refreshWaitingRoom(announce: true),
    cadence: waitingPollInterval,
  );

  /// Whether the meeting is in front of the person: the app in the
  /// foreground, or floating in Picture in Picture. Drives how often chat
  /// is polled.
  AppLifecycleListener? _lifecycle;
  AppLifecycleState? _appState;
  bool _disposed = false;

  /// What this connection saw, for the server (join_report.dart). One per
  /// ask to join; null once sent.
  JoinReport? _joinReport;

  JoinReport _newJoinReport({required bool rejoin}) {
    final r = JoinReport(
      slug: slug,
      rejoin: rejoin,
      send: (report) async {
        final client = await clientDescription()
            .timeout(const Duration(seconds: 2), onTimeout: () => null);
        await api.post('/api/app/join-report', {...report, 'client': ?client});
      },
      counts: () {
        if (!_roomUsed) return (people: null, tracks: null);
        final people = room.remoteParticipants.values;
        return (
          people: people.length,
          tracks: people.expand((p) => p.trackPublications.values).where((t) => t.subscribed).length,
        );
      },
    )..start();
    return r;
  }

  /// Sends the report, if one is open, with how it ended.
  void _endJoinReport(String outcome) {
    _joinReport?.finish(outcome);
    _joinReport = null;
  }

  late final _reconnectWatchdog = ReconnectWatchdog(onGiveUp: _giveUpReconnecting);

  late final _timeLimit = MeetingTimeLimit(
    onWarn: (left) {
      if (_disposed) return;
      state = state.copyWith(
        message: 'This meeting ends in $left minute${left == 1 ? '' : 's'}: '
            "the owner's plan limits how long it runs.",
      );
    },
    onEnd: (minutes) => unawaited(_endForTimeLimit(minutes)),
  );

  /// The owner's plan ran out of minutes: leave, and say why rather than
  /// "you were disconnected".
  Future<void> _endForTimeLimit(int minutes) async {
    if (_disposed) return;
    debugPrint('[neo-room] plan time limit reached ($minutes min)');
    await leave();
    if (_disposed) return;
    _onDropped(timeLimitDrop(minutes));
  }

  late final _autoRejoin = AutoRejoin(
    attempt: _rejoinAttempt,
    onExpired: _rejoinExpired,
  );

  /// What the last drop was, so the screen can go back to it if getting
  /// back in automatically runs out of time — join() clears it per try.
  MeetingDrop? _lastDrop;

  /// The next connect keeps the microphone and camera off, whatever the
  /// join defaults say. Set for an automatic rejoin: nobody chose to go
  /// live again, so nothing goes live by itself.
  bool _joinMuted = false;

  /// This device got into the meeting since the person last asked to
  /// join. A disconnect only counts as a drop if it did: on a real phone
  /// a first join that never connected ("joinFailure") was shown as
  /// "Rejoining… the connection to the meeting was lost" — to someone
  /// who had never been in it.
  bool _wasIn = false;

  /// This device asked the server to end the meeting for everyone. The
  /// disconnect that follows is the host's own doing, not a drop.
  bool _endingForAll = false;

  late final _weakLink = WeakLinkPolicy(onChange: (weak) {
    if (_disposed) return;
    debugPrint('[neo-room] connection ${weak ? 'weak' : 'recovered'}');
    state = state.copyWith(weakLink: weak);
  });

  /// The attendance name was confirmed for this meeting. Automatic rejoins
  /// after a drop keep it; only opening the meeting again asks again.
  bool _nameConfirmed = false;

  /// The join step accepted a name (the server has it): join now.
  Future<void> nameConfirmed() {
    _nameConfirmed = true;
    return join();
  }

  Future<void> join() async {
    debugPrint('[neo-room] join() called for $slug');
    if (!_nameConfirmed) {
      state = state.copyWith(phase: JoinPhase.confirmName);
      return;
    }
    // An automatic rejoin is the same meeting carrying on; anything else
    // is a fresh ask, and has to get in before it can be dropped.
    if (!_autoRejoin.active) _wasIn = false;
    _endJoinReport('replaced');
    _joinReport = _newJoinReport(rejoin: _autoRejoin.active);
    state = state.copyWith(
      phase: JoinPhase.connecting,
      clearMessage: true,
      clearDrop: true,
      updateRequired: false,
    );
    try {
      await _resolveRole();
      final creds = await _token();
      _joinReport?.step('token');
      if (creds == null) return; // A gate answered; the timer will retry.
      await _connect(creds['token'] as String, creds['wsUrl'] as String);
    } on ApiException catch (e) {
      // A gate that lets them in later (waiting for the host, the waiting
      // room) keeps the report open for the connection that follows.
      const gates = {'wait_for_host', 'waiting_room', 'meeting_locked', 'room_full'};
      final why = 'refused:${e.code}';
      if (gates.contains(e.code)) {
        _joinReport?.event(why);
      } else {
        _endJoinReport(why);
      }
      _handleJoinRefusal(e);
    } catch (e) {
      _endJoinReport('failed:${e.runtimeType}');
      // While rejoining by itself a failed try is expected, and one pop-up
      // per try every few seconds would be noise. The log keeps it.
      if (_autoRejoin.active) {
        debugPrint('[neo-room] rejoin try failed: $e');
        state = state.copyWith(phase: JoinPhase.failed);
      } else {
        await _connectFailed(e);
      }
    }
  }

  /// A connection LiveKit refused: the meeting full when the server says the
  /// whole service is (its count lags a few seconds behind, so LiveKit can
  /// turn away someone the token route let in), otherwise could not join.
  Future<void> _connectFailed(Object e) async {
    _endJoinReport('failed:${e.runtimeType}');
    final full = await serviceFullMessage(api);
    if (_disposed) return;
    state = full != null
        ? state.copyWith(phase: JoinPhase.full, message: full)
        : state.copyWith(
            phase: JoinPhase.failed,
            message: 'Could not join. ${describeActionError(e)}',
          );
  }

  /// Rejoin or Try again, from the screen. The person asked, so the join
  /// defaults apply as usual.
  Future<void> retry() {
    _autoRejoin.stop();
    state = state.copyWith(rejoining: false);
    return join();
  }

  /// Distinguishes this phone from the same person's other devices.
  ///
  /// The token route sets the LiveKit identity to the Clerk user id, plus
  /// `#nonce` when one is given. LiveKit disconnects the older participant
  /// when a duplicate identity joins, so without a nonce a person signed in
  /// on both their phone and a browser kicks themselves out of the meeting —
  /// each client alone in the room, publishing to nobody, with no error. The
  /// web client sends a per-tab nonce for exactly this reason.
  ///
  /// Kept in storage rather than generated per join, so that rejoining
  /// replaces this phone's own stale participant instead of piling up
  /// ghosts beside it.
  String? _nonce;

  Future<String?> _ensureNonce() async {
    if (_nonce != null) return _nonce;
    try {
      final prefs = await SharedPreferences.getInstance();
      var value = prefs.getString(_nonceKey);
      if (value == null || value.isEmpty) {
        // The token route accepts [A-Za-z0-9_-]{1,32}.
        const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
        final rng = Random.secure();
        value = List.generate(16, (_) => alphabet[rng.nextInt(alphabet.length)])
            .join();
        await prefs.setString(_nonceKey, value);
      }
      _nonce = value;
    } catch (_) {
      // Storage refused. A nonce that lasts only this run is still far
      // better than none, which would collide with the person's browser.
      const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
      final rng = Random.secure();
      _nonce =
          List.generate(16, (_) => alphabet[rng.nextInt(alphabet.length)]).join();
    }
    return _nonce;
  }

  static const _nonceKey = 'neo.livekit.nonce';

  /// The LiveKit room to join, which is not always the slug.
  ///
  /// An event carries its own `livekitRoom`, and middleware sends a browser
  /// to `/room/<livekitRoom>?event=<slug>`. Joining by the slug instead puts
  /// this app in a different room: it connects, publishes happily, and hears
  /// nobody — no error anywhere, because an empty room is a valid room.
  String? _livekitRoom;

  Future<void> _resolveRole() async {
    try {
      final body = await api.get('/api/events/role', {'slug': slug});
      if (body is! Map) return;
      final role = body['role'] as String?;
      if (role != null) state = state.copyWith(role: role);
      state = state.copyWith(
        endPinRequired: body['endPinRequired'] == true,
        isOwner: body['isOwner'] == true,
      );
      final room = body['livekitRoom'] as String?;
      if (room != null && room.isNotEmpty) _livekitRoom = room;
    } on ApiException {
      // Role is a convenience for showing host controls; the server checks
      // it again on every action. The room name is not a convenience, so if
      // this failed the join below falls back to the slug and says as much
      // rather than silently landing somewhere else.
    }
  }

  /// Asks for a LiveKit token. Returns null when a gate answered instead,
  /// having already moved the state to the right waiting screen.
  Future<Map<String, dynamic>?> _token() async {
    // `event` stays the slug — that is what the gating and role lookups key
    // on — while `room` is the LiveKit room the browser also joins.
    final nonce = await _ensureNonce();
    // Which app and phone, for the attendance journal. Never holds up the
    // join: a phone slow to answer simply joins without it.
    final client = await clientDescription()
        .timeout(const Duration(seconds: 2), onTimeout: () => null);
    CrashReports.inMeeting(slug);
    final body = await api.get('/api/livekit/token', {
      'room': _livekitRoom ?? slug,
      'event': slug,
      'nonce': ?nonce,
      'client': ?client,
      // This app asks for the attendance name, so the server requires it.
      'attendance': '1',
    });
    if (body is! Map || body['token'] is! String || body['wsUrl'] is! String) {
      throw const ApiException(
        status: 500,
        message: 'The server did not return a way to connect.',
      );
    }
    final creds = body.cast<String, dynamic>();
    // Big-meeting receiving (big_meeting.dart): how to connect and join.
    _receive = ReceiveMode.of(creds);
    return creds;
  }

  /// What the token route said about receiving, for the connection it gave.
  ReceiveMode _receive = const ReceiveMode();
  final _spokeAt = <String, int>{};
  final _liveAt = <String, int>{};
  Timer? _planTimer;

  final _applier = ReceiveApplier();

  /// Re-plans what this phone receives, once a burst of changes settles.
  void _schedulePlan() {
    if (_disposed || !_receive.selective || _planTimer != null) return;
    _planTimer = Timer(const Duration(milliseconds: 150), () {
      _planTimer = null;
      _applyReceivePlan();
    });
  }

  static PubSource _sourceOf(TrackSource s) => switch (s) {
        TrackSource.microphone => PubSource.microphone,
        TrackSource.camera => PubSource.camera,
        TrackSource.screenShareVideo => PubSource.screenShare,
        TrackSource.screenShareAudio => PubSource.screenShareAudio,
        _ => PubSource.unknown,
      };

  void _applyReceivePlan() {
    if (_disposed || !_receive.selective) return;
    final targets = <PlanTarget>[];
    final priority = <String>{};
    for (final p in room.remoteParticipants.values) {
      final role = participantRole(p.metadata);
      if (role == 'host' || role == 'cohost') priority.add(p.identity);
      for (final pub in p.trackPublications.values) {
        targets.add(PlanTarget(
          info: PubInfo(
            key: '${p.identity}/${pub.sid}',
            identity: p.identity,
            audio: pub.kind == TrackType.AUDIO,
            source: _sourceOf(pub.source),
            muted: pub.muted,
          ),
          subscribed: pub.subscribed,
          set: (want) => want ? pub.subscribe() : pub.unsubscribe(),
        ));
      }
    }
    final plan = receivePlan(
      [for (final t in targets) t.info],
      spokeAt: _spokeAt,
      liveAt: _liveAt,
      shown: ShownTiles.instance.ids,
      priority: priority,
      // Whoever's screen is on this phone's stage: their face comes first.
      presenters: ShownTiles.instance.presenters,
    );
    _applier.apply(targets, plan);
  }

  void _handleJoinRefusal(ApiException e) {
    switch (e.code) {
      case 'attendance_name_required':
        _nameConfirmed = false;
        state = state.copyWith(
          phase: JoinPhase.confirmName,
          message: e.message.isNotEmpty ? e.message : 'Enter your full name for attendance',
        );
      case 'waiting_room':
        _beginKnocking(e.body['status'] as String?);
      case 'wait_for_host':
        state = state.copyWith(
          phase: JoinPhase.waitingForHost,
          message: 'Waiting for the host to start the meeting.',
        );
        _hostTimer ??= Timer.periodic(const Duration(seconds: 5), (_) => _retry());
      case 'meeting_locked':
        state = state.copyWith(
          phase: JoinPhase.locked,
          message: e.message.isNotEmpty
              ? e.message
              : 'This meeting is locked. Ask the host to let you in.',
        );
      case 'room_full':
        state = state.copyWith(
          phase: JoinPhase.full,
          message: e.message.isNotEmpty ? e.message : 'This meeting is full.',
        );
      case 'app_update_required':
        state = state.copyWith(
          phase: JoinPhase.failed,
          updateRequired: true,
          message: 'A new version of NeoLinguaMeet is needed to join. Tap Update, sign in to '
              'the LoveWorld AppStore with KingsChat and tap Download.',
        );
      default:
        state = state.copyWith(phase: JoinPhase.failed, message: e.message);
    }
  }

  void _beginKnocking(String? status) {
    if (status == 'denied') {
      state = state.copyWith(
        phase: JoinPhase.denied,
        message: 'The host did not admit you.',
      );
      return;
    }
    state = state.copyWith(
      phase: JoinPhase.knocking,
      message: 'Waiting for the host to let you in.',
    );
    unawaited(_knock());
    // Same cadence as the web room, so a host sees one queue, not two.
    _knockTimer ??= Timer.periodic(const Duration(seconds: 4), (_) => _knock());
  }

  /// One knock or host check at a time.
  ///
  /// Both run off a periodic timer that does not wait for the last request.
  /// On the emulator's slow link each knock took 4–8 s, so several were in
  /// flight at once; when the host admitted, three came back "admitted" and
  /// each started its own join. The joins fought over the room and the
  /// person landed on "Could not join" having just been let in.
  bool _gateInFlight = false;

  /// Counts the host's flips of the waiting-room switch; see
  /// refreshWaitingRoom.
  int _waitingSwitchFlips = 0;

  Future<void> _knock() async {
    if (_disposed || _gateInFlight) return;
    _gateInFlight = true;
    try {
      final body = await api.post('/api/waiting-room', {'op': 'knock', 'slug': slug});
      final status = (body is Map ? body['status'] : null) as String?;
      if (_disposed) return;
      if (status == 'admitted') {
        _knockTimer?.cancel();
        _knockTimer = null;
        await join();
      } else if (status == 'denied') {
        _knockTimer?.cancel();
        _knockTimer = null;
        state = state.copyWith(
          phase: JoinPhase.denied,
          message: 'The host did not admit you.',
        );
      }
    } catch (e) {
      // Transient — a refusal, or no network at all; the next tick tries
      // again. Only ApiException used to be caught, and a dropped
      // connection escaped as an unhandled error on every tick.
      if (e is! ApiException) debugPrint('[neo-room] knock failed: $e');
    } finally {
      _gateInFlight = false;
    }
  }

  Future<void> _retry() async {
    if (_disposed || _gateInFlight || state.phase == JoinPhase.connected) {
      return;
    }
    _gateInFlight = true;
    try {
      final Map<String, dynamic>? creds;
      try {
        creds = await _token();
      } on ApiException catch (e) {
        // Still no host: leave the waiting screen as it is. Any other gate
        // is a different screen. The waiting room is checked before the
        // host, so once a host arrived and turned it on, every check came
        // back "waiting_room" — and was thrown away as "still no host":
        // the person sat on "Waiting for the host" beside a host who could
        // not see them, and never knocked.
        // Only real gates move the screen; a passing server error is
        // retried like being offline.
        const gates = {'waiting_room', 'meeting_locked', 'room_full'};
        if (gates.contains(e.code)) {
          _hostTimer?.cancel();
          _hostTimer = null;
          _handleJoinRefusal(e);
        } else if (e.code != 'wait_for_host') {
          debugPrint('[neo-room] host check failed: ${e.status} ${e.code}');
        }
        return;
      } catch (e) {
        // Offline. The next tick tries again.
        debugPrint('[neo-room] host check failed: $e');
        return;
      }
      if (creds == null || _disposed) return;
      _hostTimer?.cancel();
      _hostTimer = null;
      try {
        await _connect(creds['token'] as String, creds['wsUrl'] as String);
      } catch (e) {
        // Let in, and the connection itself failed. The timer is gone, so
        // staying on the waiting screen would wait forever; say so, as
        // join() does.
        await _connectFailed(e);
      }
    } finally {
      _gateInFlight = false;
    }
  }

  Future<void> _connect(String token, String wsUrl) async {
    // A retry after a dropped meeting comes back through here on the same
    // controller. Without disposing the old listener every room event was
    // handled twice from then on — seen as each connection-quality report
    // logged twice at the same millisecond.
    await _listener?.dispose();
    // And a fresh Room. Rejoining on the one that had been given up on
    // mid-reconnect never got in: LiveKit threw TimeoutExceptions from
    // its participant updates and the screen sat on "Joining" for minutes.
    if (_roomUsed) {
      final old = _room;
      _room = _newRoom();
      unawaited(old.disconnect().then((_) => old.dispose()));
    }
    _roomUsed = true;
    _listener = room.createListener();
    _wireEvents();
    // Let in after waiting for a host: the report that was open is still
    // this ask's; one that was sent already gets a successor.
    _joinReport ??= _newJoinReport(rejoin: false);
    // Big-meeting receiving: this phone subscribes by itself
    // (_applyReceivePlan) to the people speaking and the tiles on screen.
    await room.connect(
      wsUrl,
      token,
      connectOptions: ConnectOptions(autoSubscribe: !_receive.selective),
    );
    _wasIn = true;
    _joinReport?.connected(
      people: room.remoteParticipants.length,
      selective: _receive.selective,
    );
    // A new connection has its own subscriptions.
    _applier.reset();
    ShownTiles.instance.removeListener(_schedulePlan);
    if (_receive.selective) {
      ShownTiles.instance.addListener(_schedulePlan);
      _schedulePlan();
    }
    // Joining a meeting that is already being recorded: the status event
    // may have fired before this listener existed, so read it directly.
    if (room.isRecording) {
      state = state.copyWith(
        roomRecording: true,
        message: 'This meeting is being recorded.',
      );
    }
    // link: a rejoin after a drop comes through here with the link still
    // marked lost, and the header would go on saying "Connection lost"
    // over a working meeting.
    state = state.copyWith(
      phase: JoinPhase.connected,
      link: RoomLink.live,
      clearMessage: true,
    );
    // Tells the server this phone is in this meeting, so a group meeting
    // does not ring someone who is already here or busy in another.
    MeetingHeartbeat.instance.start(api, slug);
    // Joined while participant microphones were locked: say so, and a host
    // or moderator's menus learn the state.
    syncMicLock();
    if (state.canManage) unawaited(refreshMicLock());
    unawaited(refreshHiddenVideos());

    // The owner's plan, from this device's own token: whether Record is
    // offered, and how long the meeting may run (Free 60 minutes, Starter
    // 120), counted from joining as the web counts it.
    final limits = MeetingPlanLimits.fromMetadata(room.localParticipant?.metadata);
    state = state.copyWith(addedMayRecord: addedCanRecord(room.localParticipant?.metadata));
    if (limits != null) {
      state = state.copyWith(
        recordingAllowed: limits.recording,
        streamingAllowed: limits.livestream,
        translationAllowed: limits.translation,
      );
      // A host rejoining a meeting that is already going out sees it so.
      if (state.canManage) unawaited(refreshStream());
      _timeLimit.start(limits.meetingMinutes);
    }
    // The meeting timer, for everyone: a late joiner sees the countdown a
    // host already started.
    _startTimerSync();

    // The foreground service starts here rather than at join, because
    // Android 14 only allows a microphone-type service to be started while
    // the app is in the foreground, and only once there is actually a
    // meeting to keep alive. Without it the process is descheduled within
    // seconds of the phone being pocketed and the audio stops.
    //
    // The slug rather than the meeting's name: the controller is keyed by
    // slug and never receives the name, and on this account most meetings
    // are named after their slug anyway.
    unawaited(() async {
      await MeetingPresence.instance.begin(title: slug);
      // Where the audio starts out, so a later drop is recognised as one.
      await MeetingPresence.instance.readCallAudio();
    }());

    // Asked here because this is where it is needed and where the reason
    // is obvious: without BLUETOOTH_CONNECT, Android routes the call to
    // the earpiece even with earbuds connected.
    unawaited(MeetingPresence.instance.ensureBluetooth());

    // And for the same reason, READ_PHONE_STATE: without it a phone call
    // takes the microphone and the meeting never finds out.
    // Removed first for the same retry: ValueNotifier keeps duplicates, and
    // a call would then be handled twice.
    MeetingPresence.instance.onPhoneCall
      ..removeListener(_onPhoneCall)
      ..addListener(_onPhoneCall);
    unawaited(MeetingPresence.instance.ensurePhoneState());

    // Join muted with the camera off unless Settings says otherwise.
    // Arriving already broadcasting is a rude surprise on a phone, which is
    // likely to be somewhere personal, so that stays the default — but a
    // switch that only claims to change this would be worse than not
    // offering it, so the preference is honoured here.
    await _applyJoinDefaults();
    _joinReport?.step('defaults');

    await _loadChatHistory();
    _joinReport?.step('chat');
    _startChatPolling();
    // Said out loud: a host arriving to a queue should hear about it, as the
    // web room chimes for it.
    unawaited(refreshWaitingRoom(announce: true));
  }

  /// Turns on whatever the person asked to join with.
  ///
  /// Failures are swallowed on purpose: a camera another app is holding, or
  /// a microphone permission that has just been revoked, should not turn a
  /// successful join into a failed one. The meeting is already connected by
  /// this point, and the controls are right there to try again.
  Future<void> _applyJoinDefaults() async {
    final forceOff = _joinMuted;
    _joinMuted = false;
    final me = room.localParticipant;
    if (me == null) return;
    if (forceOff) {
      // Still sync. Returning here left the buttons showing the mic as it
      // was before the drop: after an automatic rejoin the other side saw
      // this person muted while their own button read "Mute" — one tap
      // from going live while believing they were muting.
      if (!_disposed) _syncLocalMedia();
      return;
    }
    try {
      // A big meeting (big_meeting.dart): everyone comes in muted.
      if (_receive.joinMuted) {
        state = state.copyWith(message: joinedMutedMessage);
      } else if (!await MeetingDefaults.joinMuted() && !micLockedBy(me.permissions)) {
        await me.setMicrophoneEnabled(true);
      }
      if (!await MeetingDefaults.joinCameraOff()) {
        await me.setCameraEnabled(true);
      }
    } catch (_) {
      // Joined muted, which is the safe end to fail towards.
    }
    if (_disposed) return;
    _syncLocalMedia();
  }

  void _wireEvents() {
    // Big-meeting receiving: every change in what is published, muted,
    // spoken or who is here re-plans what this phone receives.
    void live(Participant p, TrackPublication pub) {
      if (p is RemoteParticipant) _liveAt['${p.identity}/${pub.sid}'] = DateTime.now().millisecondsSinceEpoch;
      _schedulePlan();
    }

    _listener!
      ..on<TrackPublishedEvent>((e) => live(e.participant, e.publication))
      ..on<TrackUnmutedEvent>((e) => live(e.participant, e.publication))
      ..on<TrackMutedEvent>((_) => _schedulePlan())
      ..on<TrackUnpublishedEvent>((_) => _schedulePlan())
      ..on<ParticipantConnectedEvent>((_) => _schedulePlan())
      ..on<ParticipantDisconnectedEvent>((_) => _schedulePlan())
      ..on<ParticipantMetadataUpdatedEvent>((_) => _schedulePlan())
      ..on<RoomReconnectedEvent>((_) => _schedulePlan())
      ..on<ActiveSpeakersChangedEvent>((e) {
        final t = DateTime.now().millisecondsSinceEpoch;
        for (final sp in e.speakers) {
          _spokeAt[sp.identity] = t;
        }
        _schedulePlan();
      })
      ..on<DataReceivedEvent>(_onData)
      // Locked or allowed by an Owner, Host or Moderator (src/lib/micLock.ts).
      ..on<ParticipantPermissionsUpdatedEvent>((e) {
        if (_disposed || !identical(e.participant, room.localParticipant)) return;
        syncMicLock();
      })
      // A meeting that has quietly died must not keep claiming it is live.
      //
      // Found on a real phone: the signal socket dropped and retried every
      // five seconds for minutes while the header still read "2 in the
      // meeting" and the tiles still showed everyone. Someone who pockets
      // their phone falls out of the call and the screen tells them they
      // are still in it, which is worse than showing nothing.
      ..on<RoomReconnectingEvent>((_) {
        if (_disposed) return;
        _joinReport?.event('reconnecting');
        _reconnectWatchdog.reconnecting();
        state = state.copyWith(link: RoomLink.reconnecting);
      })
      ..on<RoomResumingEvent>((_) {
        if (_disposed) return;
        _joinReport?.event('resuming');
        _reconnectWatchdog.reconnecting();
        state = state.copyWith(link: RoomLink.reconnecting);
      })
      ..on<RoomReconnectedEvent>((_) {
        if (_disposed) return;
        _joinReport?.event('reconnected');
        _reconnectWatchdog.settled();
        state = state.copyWith(link: RoomLink.live);
        // The lock as it is now, which may have changed while away.
        syncMicLock();
        if (state.canManage) unawaited(refreshMicLock());
        unawaited(refreshHiddenVideos());
        unawaited(_shareFlow.reconnected().whenComplete(() {
          if (!_disposed) _syncLocalMedia();
        }));
        // Anything published while the link was down never arrived, so the
        // history is the only way back to a correct chat.
        unawaited(_loadChatHistory(merge: true));
      })
      ..on<RoomDisconnectedEvent>(_onDisconnected)
      // Mute events arrive for everyone, not just this device. Syncing our
      // own buttons is enough to redraw someone else's microphone icon too:
      // every state write is a new object, and StateNotifier notifies on
      // identity, so the participant list rebuilds from the same write.
      ..on<TranscriptionEvent>(_onTranscription)
      ..on<RoomRecordingStatusChanged>((e) {
        if (_disposed) return;
        debugPrint('[neo-rec] LiveKit says recording=${e.activeRecording}');
        final started = e.activeRecording && !state.roomRecording;
        state = state.copyWith(
          roomRecording: e.activeRecording,
          // Said out loud, not only shown in the header: this is the moment
          // someone would want to know, and the header is easy to miss.
          message: started && !state.recordingHere
              ? 'This meeting is being recorded.'
              : null,
        );
      })
      // Only this device's own rating. Someone else's poor link is theirs
      // to see; showing it here would tell this person their meeting is
      // breaking up when it is not.
      ..on<ParticipantConnectionQualityUpdatedEvent>((e) {
        if (_disposed || e.participant is! LocalParticipant) return;
        // Every report, not just the transitions: when "weak" never shows,
        // this says whether the server rated the link at all.
        debugPrint('[neo-room] connection quality ${e.connectionQuality.name}');
        if (e.connectionQuality == ConnectionQuality.poor ||
            e.connectionQuality == ConnectionQuality.lost) {
          _joinReport?.event('quality:${e.connectionQuality.name}');
        }
        _weakLink.report(e.connectionQuality);
      })
      ..on<TrackMutedEvent>((_) => _syncLocalMedia())
      ..on<TrackUnmutedEvent>((_) => _syncLocalMedia())
      ..on<ParticipantConnectedEvent>((e) {
        // The captions agent joins a few seconds after it is dispatched and
        // misses the "enabled" already sent; the web re-sends it when the
        // agent appears, and so does this, if this device turned them on.
        if (e.participant.kind == ParticipantKind.AGENT &&
            _captionsRequestedHere &&
            state.captionsOn) {
          unawaited(_broadcastCaptions(true));
        }
        _bump();
      })
      ..on<ParticipantDisconnectedEvent>((e) {
        final hands = Map<String, String>.from(state.raisedHands)
          ..remove(e.participant.identity);
        // Someone pinned who leaves takes the pin with them: it used to
        // linger and snap back when they rejoined (their own reconnect
        // included), holding this screen on them again.
        final pinLeft = state.pinnedId == e.participant.identity;
        state = state.copyWith(raisedHands: hands, clearPin: pinLeft);
      })
      ..on<TrackSubscribedEvent>((_) {
        // Someone who starts speaking after a language was chosen is kept
        // low like everyone else.
        if (originalVolume < 1.0) unawaited(_applyOriginalVolume());
        _bump();
      })
      ..on<TrackUnsubscribedEvent>((_) => _bump())
      // This phone's own share ended without its button: Android's own Stop
      // or the phone locking (third_party/flutter_webrtc/LOCAL_CHANGES.md),
      // or a moderator's lock. The rest goes as it does from the button.
      ..on<LocalTrackUnpublishedEvent>((e) {
        if (_disposed || e.publication.source != TrackSource.screenShareVideo) return;
        _syncLocalMedia();
        unawaited(_shareFlow.ended());
      })
      ..on<TrackPublishedEvent>((_) => _bump())
      ..on<TrackUnpublishedEvent>((_) => _bump())
      ..on<ActiveSpeakersChangedEvent>((_) => _bump())
      // A role changed mid-meeting: the server rewrites the participant's
      // metadata (POST /api/events/<id>/roles). Redraws the badges, and when
      // it is this device, what it may do.
      ..on<ParticipantMetadataUpdatedEvent>((e) {
        if (e.participant is LocalParticipant) {
          final role = participantRole(e.participant.metadata);
          if (role != null && role != state.role) {
            state = state.copyWith(role: role);
            // Made a host or moderator while microphones were locked: their
            // menus learn the lock now, not at its next change.
            if (state.canManage) unawaited(refreshMicLock());
            return;
          }
        }
        _bump();
      });
  }

  /// The reconnect has taken too long to be coming back. Treated as a
  /// drop: the person gets Rejoin rather than a spinner that never ends.
  ///
  /// The disconnect that follows reports itself as client-initiated, which
  /// describes nothing, so the drop is set here first and the handler
  /// keeps it.
  void _giveUpReconnecting() {
    if (_disposed || state.link != RoomLink.reconnecting) return;
    debugPrint('[neo-room] gave up reconnecting after '
        '${_reconnectWatchdog.timeout.inSeconds}s');
    _joinReport?.event('gave-up');
    _onDropped(describeDrop(DisconnectReason.reconnectAttemptsExceeded)!);
    unawaited(room.disconnect());
  }

  void _onDisconnected(RoomDisconnectedEvent e) {
    if (_disposed) return;
    _reconnectWatchdog.settled();
    debugPrint('[neo-room] disconnected: ${e.reason}');
    _endJoinReport('disconnected:${e.reason?.name ?? 'unknown'}');
    // Out of the meeting, however it happened. The controller lives on
    // behind "The meeting has ended" (or a rejoin), and its heartbeat
    // went on telling the server this phone was in the meeting — so
    // other group calls skipped it as busy. A rejoin starts it again.
    MeetingHeartbeat.instance.stop(slug);
    // The host who ended it gets no "The meeting has ended" screen:
    // they are leaving, and the screen closes behind them.
    final drop = _endingForAll ? null : describeDrop(e.reason);
    if (drop != null && (_wasIn || _autoRejoin.active)) {
      if (e.reason == DisconnectReason.participantRemoved && signedOutReason != null) {
        return unawaited(_removedOrSignedOut(drop));
      }
      return _onDropped(drop);
    }
    if (drop != null) {
      // Never got in. join() reports the failure on its own screen,
      // "Could not join" with Try again, which is the true story.
      state = state.copyWith(phase: JoinPhase.failed, link: RoomLink.lost);
      return;
    }
    // Left on purpose. No message: the meeting screen has already
    // closed by now, so one would pop up over the home screen telling
    // the person something they just did — seen on a real phone as
    // "Disconnected from the meeting." after pressing Leave.
    state = state.copyWith(phase: JoinPhase.failed, link: RoomLink.lost);
  }

  /// A disconnect as LiveKit would deliver it, in a meeting this phone had
  /// joined.
  @visibleForTesting
  void receiveDisconnect(RoomDisconnectedEvent event) {
    _wasIn = true;
    _onDisconnected(event);
  }

  /// Removed from the meeting: by a host, or because this phone was signed
  /// out. Ask which before saying. Until the answer the person sees the
  /// meeting as it was; no answer means a host did it.
  Future<void> _removedOrSignedOut(MeetingDrop removed) async {
    String? message;
    try {
      message = await signedOutReason!();
    } catch (_) {}
    if (_disposed) return;
    _onDropped(message == null ? removed : signedOutDrop(message));
  }

  /// The meeting ended under this person.
  void _onDropped(MeetingDrop drop) {
    // A dropped meeting is not a meeting. Left running, the service kept
    // the "you are in a meeting" notification up over the disconnected
    // screen.
    unawaited(MeetingPresence.instance.end());
    MeetingHeartbeat.instance.stop(slug);
    _lastDrop = drop;
    state = state.copyWith(
      phase: JoinPhase.failed,
      link: RoomLink.lost,
      drop: drop,
      rejoining: drop.retryAutomatically,
    );
    if (drop.retryAutomatically) _autoRejoin.start();
  }

  Future<bool> _rejoinAttempt() async {
    if (_disposed) return true;
    debugPrint('[neo-room] rejoining automatically');
    _joinMuted = true;
    await join();
    _joinMuted = false;
    if (_disposed) return true;
    // Any answer but a failure ends the retrying: in the meeting, or at a
    // gate such as the waiting room, which has its own screen.
    if (state.phase == JoinPhase.failed) {
      state = state.copyWith(drop: _lastDrop);
      return false;
    }
    debugPrint('[neo-room] rejoined automatically, muted');
    state = state.copyWith(
      rejoining: false,
      message: state.phase == JoinPhase.connected
          ? "You're back in. Your microphone is off."
          : null,
    );
    return true;
  }

  void _rejoinExpired() {
    if (_disposed) return;
    debugPrint('[neo-room] stopped rejoining automatically');
    state = state.copyWith(
      phase: JoinPhase.failed,
      link: RoomLink.lost,
      drop: _lastDrop,
      rejoining: false,
    );
  }

  void _onNetworkBack() {
    if (_disposed || !_autoRejoin.active) return;
    debugPrint('[neo-room] network is back, rejoining now');
    _autoRejoin.networkAvailable();
  }

  /// LiveKit holds participant state on its own objects, so the UI needs a
  /// nudge to rebuild when a track appears or a speaker changes.
  void _bump() {
    if (!_disposed) state = state.copyWith();
  }

  void _syncLocalMedia() {
    final me = room.localParticipant;
    if (me == null) return;
    final micOn = me.isMicrophoneEnabled();
    state = state.copyWith(
      micOn: micOn,
      cameraOn: me.isCameraEnabled(),
      screenSharing: me.isScreenShareEnabled(),
      // Unmuted, however it happened: the reminder has done its job.
      callEndedMuted: micOn ? false : null,
    );
  }

  /// Keep [identity] on the big tile, or let them go when they already are
  /// pinned (or when [identity] is null). Only this screen changes.
  void togglePin(String? identity) {
    if (identity == null || state.pinnedId == identity) {
      state = state.copyWith(clearPin: true);
    } else {
      state = state.copyWith(pinnedId: identity);
    }
  }

  /// Put away the call-ended reminder without unmuting.
  void dismissCallEnded() => state = state.copyWith(callEndedMuted: false);

  /// Where the sound was before a phone call, to put it back after.
  late final _callRoute = CallRoute(
    apply: (speaker) async {
      if (_disposed) return;
      await AudioRoutes.instance.setSpeaker(speaker);
      debugPrint('[neo-room] after the call: sound back on the ${speaker ? 'speaker' : 'earpiece/headset'}');
    },
  );

  /// A phone call started or ended on this device.
  ///
  /// The judgement is [decidePhoneCall]'s; this only carries it out. The
  /// notice goes through [RoomState.message], which the room shows as a
  /// snackbar, and the ongoing state drives a banner for as long as the
  /// call lasts.
  Future<void> _onPhoneCall() async {
    if (_disposed) return;
    final inCall = MeetingPresence.instance.onPhoneCall.value;
    final me = room.localParticipant;

    if (inCall) {
      _callRoute.callStarted(speakerOn: AudioRoutes.instance.speakerPreferred);
    } else {
      unawaited(_callRoute.callEnded());
    }

    final outcome = decidePhoneCall(
      inCall: inCall,
      micOn: me?.isMicrophoneEnabled() ?? false,
      mutedByCall: state.mutedByPhoneCall,
    );

    if (outcome.muteMic && me != null) {
      try {
        await me.setMicrophoneEnabled(false);
      } catch (e) {
        // Android has already given the microphone to the call, so a
        // failure here means it was not ours to switch off. The state
        // below still records the call.
        debugPrint('[neo-room] could not mute for a phone call: $e');
      }
    }
    if (_disposed) return;

    _syncLocalMedia();
    state = state.copyWith(
      onPhoneCall: inCall,
      mutedByPhoneCall: outcome.mutedByCall,
      message: outcome.notice,
      callEndedMuted: outcome.callEndedMuted,
    );
  }

  /// Captions from the meeting's transcription pipeline.
  ///
  /// Counted before anything can go wrong with them, for the same reason
  /// the data packets are: "nobody is speaking" and "captions are not
  /// reaching this device" look identical on screen, and a count is the
  /// only thing that tells them apart.
  void _onTranscription(TranscriptionEvent event) {
    if (_disposed) return;

    state = state.copyWith(
      transcriptionsSeen: state.transcriptionsSeen + event.segments.length,
    );

    // Only finals. An interim caption is rewritten every few hundred
    // milliseconds, and translating each revision would spend a request
    // per keystroke to show text that is about to change.
    final finals = event.segments.where((s) => s.isFinal && s.text.trim().isNotEmpty);
    if (finals.isEmpty) return;
    final last = finals.last;
    receiveCaption(
      last.text.trim(),
      language: last.language,
      speaker: event.participant.identity,
      fromMe: event.participant is LocalParticipant,
    );
  }

  /// The language the caption on screen was spoken in, when it said.
  String? _captionLanguage;

  /// A finished caption: shown, and translated when a language is chosen.
  ///
  /// The caption says which language it was spoken in, and that goes with
  /// it to be translated: Neo Translate cannot always tell from a short
  /// sentence, and without it such sentences went to DeepL instead. One
  /// already in the chosen language is shown as it is, as on the web.
  @visibleForTesting
  void receiveCaption(String text, {String language = '', String? speaker, bool fromMe = false}) {
    final source = captionLanguage(language);
    _captionLanguage = source;
    state = state.copyWith(
      caption: text,
      clearTranslatedCaption: true,
      // Captions are arriving, so they are on, whoever switched them.
      captionsOn: true,
    );

    final target = state.translateTo;
    if (target == null || !needsTranslation(source, target)) return;
    unawaited(_translate(
      text,
      target,
      source: source,
      speaker: speaker,
      speak: shouldSpeakTranslation(
        speakOn: state.speakTranslations,
        micOn: state.micOn,
        fromMe: fromMe,
      ),
    ));
  }

  Future<void> _translate(String text, String target, {String? source, bool speak = false, String? speaker}) async {
    try {
      final body = await api.post('/api/translate', {
        'text': text,
        'targetLang': target,
        'sourceLang': ?source,
        // Whose meeting it is decides whether it may be translated.
        'room': slug,
      });
      if (_disposed || state.translateTo != target) return;
      final translated = (body is Map ? body['translated'] : null) as String?;
      if (translated == null || translated.isEmpty) return;
      state = state.copyWith(
        translatedCaption: translated,
        clearTranslationError: true,
      );
      if (speak && !state.noVoiceForTranslation) _voice.speak(translated, target, speaker: speaker);
    } on ApiException catch (e) {
      if (_disposed) return;
      // 503 means the server has no DeepL key; that is a deployment fact
      // rather than a transient failure, and repeating the attempt on
      // every caption would just burn requests.
      if (e.code == 'translation_needs_pro') {
        // The meeting's plan has no translation: stop asking, and say so.
        state = state.copyWith(
          translationAllowed: false,
          translateTo: null,
          clearTranslation: true,
          clearTranslatedCaption: true,
          translationError: proTranslationNote,
        );
        unawaited(_voice.stop());
        unawaited(_applyOriginalVolume());
        return;
      }
      state = state.copyWith(
        translationError: e.code == 'translation_not_configured'
            ? 'Translation is not switched on for this deployment.'
            : e.message,
      );
    } catch (e) {
      if (_disposed) return;
      state = state.copyWith(translationError: describeActionError(e));
    }
  }

  /// Choose a language to translate captions into, or null to stop.
  ///
  /// A host choosing one turns captions on if they are off, as the web
  /// does: there is nothing to translate without them.
  void setTranslation(String? language) {
    if (language != null && !state.translationAllowed) {
      state = state.copyWith(translationError: proTranslationNote);
      return;
    }
    state = state.copyWith(
      translateTo: language,
      clearTranslation: language == null,
      clearTranslatedCaption: true,
      clearTranslationError: true,
      noVoiceForTranslation: false,
    );
    unawaited(_applyOriginalVolume());
    if (language == null) {
      unawaited(_voice.stop());
      return;
    }
    unawaited(_checkVoice(language));
    // The caption already on screen is shown translated, not read out:
    // it was said before this was switched on.
    final caption = state.caption;
    if (caption != null && needsTranslation(_captionLanguage, language)) {
      unawaited(_translate(caption, language, source: _captionLanguage));
    }
    if (!state.captionsOn && state.role == 'host') unawaited(setCaptions(true));
  }

  /// Asks the phone whether it can speak [language], and says so when it
  /// cannot: the translation still shows as text, and the meeting is put
  /// back to full volume instead of being kept low for a voice that never
  /// comes. On build 3182 an Igbo listener got the meeting at a tenth of
  /// its volume and silence, with only "language ig not installed" in a log.
  Future<void> _checkVoice(String language) async {
    final ok = await _voice.canSpeak(language);
    if (_disposed || state.translateTo != language || ok) return;
    final name = languageFor(language)?.label ?? language;
    state = state.copyWith(
      noVoiceForTranslation: true,
      message: 'This phone has no $name voice, so the translation shows as '
          'text. The meeting stays at full volume.',
    );
    await _applyOriginalVolume();
  }

  void setSpeakTranslations(bool on) {
    state = state.copyWith(speakTranslations: on);
    unawaited(_applyOriginalVolume());
    if (!on) unawaited(_voice.stop());
  }

  /// Reads translations aloud; see [TranslationVoice].
  late final TranslationVoice _voice = TranslationVoice(
    duck: (_) => _applyOriginalVolume(),
    // A sentence in the speaker's own voice, or a natural one where the
    // meeting's owner has it (/api/voice/speak, as the web room plays).
    clips: VoiceClips((body) => api.postForAudio('/api/voice/speak', {...body, 'room': slug})).fetch,
  );

  /// How loud the meeting's own voices play: kept low (10%) the whole time
  /// a spoken translation is on, not only while a sentence is being read.
  /// Choosing a language is choosing to hear the meeting in it; ducking
  /// only during speech left the original at full volume between
  /// sentences, and the owner, set to Spanish, heard English.
  double get originalVolume => originalVolumeFor(
        translating: state.translateTo != null,
        speakOn: state.speakTranslations,
        phoneHasVoice: !state.noVoiceForTranslation,
      );

  Future<void> _applyOriginalVolume() async {
    final volume = originalVolume;
    for (final participant in room.remoteParticipants.values) {
      for (final publication in participant.audioTrackPublications) {
        final track = publication.track;
        if (track == null) continue;
        try {
          await Helper.setVolume(volume, track.mediaStreamTrack);
        } catch (_) {
          // A track that has just gone away; the next one still gets set.
        }
      }
    }
  }

  /// This device switched captions on, so it re-announces them when the
  /// captions agent arrives (it joins after the first announcement).
  bool _captionsRequestedHere = false;

  /// The host's captions switch — the web's CaptionsToggle. On: ask the
  /// server to send the captions agent into the room, then tell everyone.
  /// Off: tell everyone; the agent stops captioning.
  Future<void> setCaptions(bool on) async {
    if (on) {
      try {
        await api.post('/api/livekit/captions/dispatch', {
          'room': _livekitRoom ?? slug,
          'eventSlug': slug,
        });
      } on ApiException catch (e) {
        state = state.copyWith(message: "Couldn't turn captions on: ${e.message}");
        return;
      }
    }
    _captionsRequestedHere = on;
    state = state.copyWith(captionsOn: on);
    await _broadcastCaptions(on);
  }

  Future<void> _broadcastCaptions(bool on) async {
    try {
      await room.localParticipant?.publishData(
        utf8.encode(jsonEncode({'type': 'captions', 'enabled': on})),
        reliable: true,
      );
    } catch (e) {
      debugPrint('[captions] broadcast failed: $e');
    }
  }

  void _onData(DataReceivedEvent event) {
    // Counted here, before anything can go wrong, because every later step
    // is a place a packet can vanish: a decode that throws, a topic that
    // does not match, a shape that is not what was expected. A counter
    // further down cannot tell "nothing arrived" from "something arrived
    // and I dropped it", and those need opposite fixes.
    final topic =
        (event.topic?.isNotEmpty ?? false) ? event.topic! : '(no topic)';
    // Also to logcat, so this can be read off a cable instead of asking
    // someone in a meeting to squint at a number on their screen.
    debugPrint('[neo-data] topic=$topic bytes=${event.data.length} '
        'from=${event.participant?.identity}');
    state = state.copyWith(
      dataPacketsSeen: state.dataPacketsSeen + 1,
      lastDataTopic: topic,
    );

    Map<String, dynamic> payload;
    try {
      payload = jsonDecode(utf8.decode(event.data)) as Map<String, dynamic>;
    } catch (e) {
      state = state.copyWith(lastDataError: 'decode failed: $e');
      return; // Never crash a meeting over one bad packet.
    }

    // Participant microphones locked or unlocked, someone allowed or locked
    // again: {type: 'mic_lock', locked, allowed} from /api/livekit/mic-lock.
    if (payload['type'] == 'mic_lock') {
      final allowed = payload['allowed'];
      state = state.copyWith(
        micLockOn: payload['locked'] == true,
        micAllowed: allowed is List ? {for (final a in allowed) '$a'} : const {},
      );
      return;
    }

    // A moderator hid someone's video or showed it again, as the web's
    // HiddenVideosProvider sends it: {type: 'hidden-videos', set}.
    if (payload['type'] == 'hidden-videos') {
      if (payload['set'] is List) _takeHiddenVideos(payload['set'] as List);
      return;
    }

    // A host changed the meeting timer, as the web's MeetingTimer sends
    // it: {type: 'timer', state}.
    if (payload['type'] == 'timer') {
      _takeTimer(MeetingTimerState.fromJson(payload['state']));
      return;
    }

    // The host's captions switch, as the web's CaptionsToggle sends it:
    // no topic, {type: 'captions', enabled}.
    if (payload['type'] == 'captions' && payload['enabled'] is bool) {
      state = state.copyWith(captionsOn: payload['enabled'] as bool);
      return;
    }
    // A host went live (or stopped), as the web's Go Live sends it:
    // {type: 'golive', active, by, on: ['YouTube']}.
    if (payload['type'] == 'golive') {
      if (payload['active'] == true) {
        final on = (payload['on'] as List? ?? const []).whereType<String>().toList();
        final line = liveOnText(on);
        state = state.copyWith(liveOn: line, message: '${payload['by'] ?? 'A host'} started streaming: $line.');
      } else {
        state = state.copyWith(clearLiveOn: true, message: 'The livestream has stopped.');
      }
      return;
    }

    // A host or moderator asked this person to unmute or turn their camera
    // on. Only ever a question: nothing is switched on until they answer
    // Allow (answerMediaRequest), as the web's MediaRequestPrompt. The app
    // used to have no case for this, so the request reached the phone and
    // vanished.
    if (payload['type'] == 'media_request') {
      final request = MediaRequest.fromPayload(payload, myIdentity: room.localParticipant?.identity);
      if (request != null) state = state.copyWith(mediaRequest: request);
      return;
    }

    switch (event.topic) {
      case Topics.chat:
        final line = ChatLine.fromJson(payload);
        // Counted before the duplicate check, so the count answers "did the
        // packet arrive at all", which is the question being asked when the
        // chat looks empty.
        final seen = state.chatPacketsSeen + 1;
        if (state.chat.any((c) => c.id == line.id)) {
          state = state.copyWith(chatPacketsSeen: seen);
          return;
        }
        state = state.copyWith(
          chat: [...state.chat, line],
          unreadChat: state.unreadChat + 1,
          chatPacketsSeen: seen,
        );
      case Topics.reactions:
        final emoji = _emojiFor(payload['k'] as String?);
        if (emoji == null) return;
        state = state.copyWith(
          reactions: [...state.reactions, Reaction(emoji, DateTime.now())],
        );
      case Topics.hand:
        final id = payload['id'] as String?;
        if (id == null) return;
        final hands = Map<String, String>.from(state.raisedHands);
        if (payload['on'] == true) {
          hands[id] = payload['name'] as String? ?? 'Someone';
        } else {
          hands.remove(id);
        }
        state = state.copyWith(raisedHands: hands);
      case Topics.moderation:
        if (payload['action'] == 'delete') {
          final id = payload['messageId'];
          state = state.copyWith(
            chat: state.chat.where((c) => c.id != id).toList(),
          );
        }
    }
  }

  static String? _emojiFor(String? key) => const {
        'heart': '❤️',
        'thumbs': '👍',
        'clap': '👏',
        'laugh': '😂',
        'wow': '😮',
        'fire': '🔥',
      }[key];

  // ---- What the person in the meeting can do -----------------------------

  Future<void> toggleMic() async {
    if (state.micLocked && !state.micOn) {
      state = state.copyWith(message: kMicLockedMessage);
      return;
    }
    final me = room.localParticipant;
    if (me == null) return;
    final wantOn = !me.isMicrophoneEnabled();
    // Locked by an Owner, Host or Moderator: say why instead of trying (the
    // server would refuse the microphone anyway).
    if (wantOn && (state.micLocked || micLockedBy(me.permissions))) {
      state = state.copyWith(micLocked: true, message: kMicLockedMessage);
      return;
    }
    await me.setMicrophoneEnabled(wantOn);
    _syncLocalMedia();

    // Turning the microphone on is the moment RECORD_AUDIO is granted, and
    // the foreground service can only claim the microphone type once it
    // has been. Restarting it here upgrades the type; without this the
    // service stays playback-only and Android may stop the capture the
    // moment the app is backgrounded.
    if (wantOn) unawaited(MeetingPresence.instance.begin(title: slug));
  }

  /// Presses of the camera button, so that a share which is starting can
  /// tell its own camera from one the person has since chosen.
  int _cameraChoices = 0;

  Future<void> toggleCamera() async {
    _cameraChoices++;
    // Locked and off: say why, as the Mic button does (RoomController.toggleMic).
    if (state.camLocked && !state.cameraOn) {
      state = state.copyWith(message: state.micLocked ? kMicLockedMessage : kCamLockedMessage);
      return;
    }
    final me = room.localParticipant;
    if (me == null) return;
    final wantOn = !me.isCameraEnabled();
    // Locked, also while allowed to talk: say why instead of trying.
    if (wantOn && (state.camLocked || camLockedBy(me.permissions))) {
      state = state.copyWith(camLocked: true, message: state.micLocked ? kMicLockedMessage : kCamLockedMessage);
      return;
    }
    await me.setCameraEnabled(wantOn);
    _syncLocalMedia();
  }

  /// The answer to a host's "please unmute" / "please turn your camera on":
  /// [request] is the one that was shown. Allow switches it on if it is off;
  /// anything else just closes the question. A newer request that arrived
  /// meanwhile stays, to be asked next.
  Future<void> answerMediaRequest(MediaRequest request, {required bool allow}) async {
    if (identical(state.mediaRequest, request)) state = state.copyWith(clearMediaRequest: true);
    if (!allow) return;
    if (request.video) {
      if (!state.cameraOn) await toggleCamera();
    } else {
      if (!state.micOn) await toggleMic();
    }
  }

  /// A data packet as LiveKit would deliver it.
  @visibleForTesting
  void receiveData(DataReceivedEvent event) => _onData(event);

  /// Flips between the front and back camera.
  ///
  /// Reads the position off the track rather than remembering it here: the
  /// track is restarted to switch, and a local flag would drift out of step
  /// with it the first time that restart failed.
  Future<void> switchCamera() async {
    final track = room.localParticipant?.videoTrackPublications
        .where((p) => p.source == TrackSource.camera)
        .firstOrNull
        ?.track;
    if (track is! LocalVideoTrack) return;
    final options = track.currentOptions;
    if (options is! CameraCaptureOptions) return;
    await track.setCameraPosition(
      options.cameraPosition == CameraPosition.front
          ? CameraPosition.back
          : CameraPosition.front,
    );
  }

  /// Shares the screen.
  ///
  /// Android shows its own "start recording?" consent dialog first, and the
  /// capture runs in a foreground service — declared in AndroidManifest as
  /// mediaProjection. Without the person accepting that dialog nothing is
  /// captured, which is the platform's decision, not ours.
  /// Starts or stops sharing the screen.
  ///
  /// On Android the order matters, and getting it wrong crashed the app:
  /// consent first (Helper.requestCapturePermission keeps it for the
  /// capture to reuse), then the meeting's service takes the
  /// media-projection type, and only then does the capture start. Android
  /// 14 throws out of the capture if the service does not carry that type
  /// yet, and the type cannot be claimed before consent.
  ///
  /// The camera is left as it is, unless the person chose "Turn on camera
  /// and share" ([withCamera]). The steps and their undoing are in
  /// [ShareFlow]; a second tap while one is under way does nothing.
  Future<void> toggleScreenShare({bool withCamera = false}) async {
    if (room.localParticipant == null) return;
    await _shareFlow.toggle(withCamera: withCamera);
    if (!_disposed) _syncLocalMedia();
  }

  late final _shareFlow = ShareFlow(
    sharing: () => room.localParticipant?.isScreenShareEnabled() ?? false,
    cameraOn: () => room.localParticipant?.isCameraEnabled() ?? false,
    // Locked with the camera: no screen either.
    locked: () => state.camLocked || camLockedBy(room.localParticipant?.permissions),
    here: () => !_disposed && state.inRoom && room.localParticipant != null,
    cameraChoices: () => _cameraChoices,
    setCamera: (on) async {
      await room.localParticipant?.setCameraEnabled(on);
      _syncLocalMedia();
    },
    // The entire screen, with no "Share one app" on Android 14 and later:
    // Android starts on that choice, and the others see black whenever the
    // app that was picked is not in front or forbids screenshots.
    askConsent: () async =>
        !MeetingPresence.supported || await Helper.requestCapturePermission(fullScreenOnly: true),
    prepare: MeetingPresence.instance.beginScreenShare,
    release: MeetingPresence.instance.endScreenShare,
    setShare: (on) async {
      final me = room.localParticipant;
      await me?.setScreenShareEnabled(on);
      // LiveKit takes the sound down only together with a picture that is
      // still there; when Android ended the picture it would stay.
      final sound = on ? null : me?.getTrackPublicationBySource(TrackSource.screenShareAudio);
      if (sound != null) await me!.removePublishedTrack(sound.sid);
    },
    stoppedByPhone: () => Helper.screenCaptureStopped,
    // Say why instead of asking for the capture.
    onLocked: () =>
        state = state.copyWith(camLocked: true, message: state.micLocked ? kMicLockedMessage : kCamLockedMessage),
    say: (message) {
      if (!_disposed) state = state.copyWith(message: message);
    },
  );

  /// "Hide me" / "Show me". Only this screen changes; nothing is unpublished.
  void toggleHideSelf() => state = state.copyWith(hideSelf: !state.hideSelf);

  void _takeHiddenVideos(List<Object?> ids) {
    if (_disposed) return;
    state = state.copyWith(hiddenVideos: ids.whereType<String>().toSet());
  }

  /// Whose video is hidden from everyone, for someone who came in after it
  /// was hidden or missed the message. Not known: nobody's changes.
  Future<void> refreshHiddenVideos() async {
    try {
      final body = await api.get('/api/events/hide-video', {'slug': slug});
      if (body is Map && body['hidden'] is List) _takeHiddenVideos(body['hidden'] as List);
    } catch (e) {
      debugPrint('[neo-room] hidden videos: $e');
    }
  }

  /// What this viewer chose to look at (Presenter View). Here, not in the
  /// stage, which goes away while the meeting floats or rejoins.
  final stageMemory = StageMemory();

  Future<void> toggleHand() async {
    final me = room.localParticipant;
    if (me == null) return;
    final raising = !state.handRaised;
    await _publish(Topics.hand, {
      'id': me.identity,
      'name': me.name.isNotEmpty ? me.name : 'Someone',
      'on': raising,
      'ts': DateTime.now().millisecondsSinceEpoch,
    }, reliable: true);
    final hands = Map<String, String>.from(state.raisedHands);
    if (raising) {
      hands[me.identity] = me.name.isNotEmpty ? me.name : 'Someone';
    } else {
      hands.remove(me.identity);
    }
    state = state.copyWith(handRaised: raising, raisedHands: hands);
  }

  Future<void> react(String key) async {
    final emoji = _emojiFor(key);
    if (emoji == null) return;
    await _publish(Topics.reactions, {'k': key}, reliable: false);
    state = state.copyWith(
      reactions: [...state.reactions, Reaction(emoji, DateTime.now())],
    );
  }

  /// Posts first, then fans out — the same order the web client uses.
  ///
  /// The server stamps the id and timestamp, so publishing the saved copy
  /// means every client agrees on them and nobody sees a duplicate when the
  /// history is reloaded.
  Future<void> sendChat(String text) async {
    final trimmed = text.trim();
    if (trimmed.isEmpty) return;
    try {
      final body = await api.post('/api/events/$slug/chat', {'text': trimmed});
      final saved = (body is Map ? body['message'] : null) as Map<String, dynamic>?;
      if (saved == null) {
        state = state.copyWith(
          chatError: 'The server accepted the message but returned nothing.',
        );
        return;
      }
      await _publish(Topics.chat, saved, reliable: true);
      state = state.copyWith(
        chat: [...state.chat, ChatLine.fromJson(saved)],
        clearChatError: true,
      );
    } on ApiException catch (e) {
      // Reported inside the chat sheet, not as a snackbar: the sheet covers
      // the screen the snackbar would appear on, so nobody would see it.
      state = state.copyWith(
        chatError: 'Not sent (HTTP ${e.status}): ${e.message}',
      );
    } catch (e) {
      state = state.copyWith(chatError: 'Not sent. ${describeActionError(e)}');
    }
  }

  /// Sends a file to everyone in the chat: uploaded first (the website's
  /// /api/chat/upload, so web and app share one store and one limit), then
  /// posted as a message carrying it, then fanned out like any message.
  Future<void> sendChatFile(String filename, List<int> bytes, {String caption = ''}) async {
    final mime = chatMimeType(filename);
    if (mime == null) {
      state = state.copyWith(
        chatError: 'That kind of file can\'t be sent. Pictures, PDFs, Word, '
            'Excel, PowerPoint, text and zip files can.',
      );
      return;
    }
    if (bytes.length > chatFileLimit) {
      state = state.copyWith(chatError: 'That file is too big to send. The limit is 10 MB.');
      return;
    }
    state = state.copyWith(chatUploading: state.chatUploading + 1, clearChatError: true);
    try {
      final up = await api.postFile('/api/chat/upload', bytes: bytes, filename: filename, mimeType: mime);
      final attachment = up is Map<String, dynamic> && up['attachment'] is Map<String, dynamic>
          ? ChatAttachment.fromJson(up['attachment'] as Map<String, dynamic>)
          : null;
      if (attachment == null) {
        state = state.copyWith(chatError: 'The file was not stored. Try again.');
        return;
      }
      final body = await api.post('/api/events/$slug/chat', {
        'text': caption.trim(),
        'attachments': [attachment.toJson()],
      });
      final saved = (body is Map ? body['message'] : null) as Map<String, dynamic>?;
      if (saved == null) {
        state = state.copyWith(chatError: 'The server accepted the file but returned nothing.');
        return;
      }
      await _publish(Topics.chat, saved, reliable: true);
      state = state.copyWith(chat: [...state.chat, ChatLine.fromJson(saved)], clearChatError: true);
    } on ApiException catch (e) {
      state = state.copyWith(
        chatError: switch (e.code) {
          'too_large' => 'That file is too big to send. The limit is 10 MB.',
          'unsupported_type' => 'That kind of file can\'t be sent.',
          'storage_not_configured' => 'Sending files is not switched on for this site.',
          _ => 'Not sent (HTTP ${e.status}): ${e.message}',
        },
      );
    } catch (e) {
      state = state.copyWith(chatError: 'Not sent. ${describeActionError(e)}');
    } finally {
      if (!_disposed) state = state.copyWith(chatUploading: (state.chatUploading - 1).clamp(0, 99));
    }
  }

  /// Picks up messages the data channel could not deliver.
  ///
  /// A browser publishes chat on the reliable channel, which this app
  /// cannot receive (see _publish). Every message is persisted server-side
  /// though, so polling that history is what actually makes chat work in
  /// this direction. Merged by id, so a message that did arrive over the
  /// data channel is not shown twice.
  void _startChatPolling() {
    _lifecycle ??= AppLifecycleListener(onStateChange: (s) {
      _appState = s;
      _joinReport?.event('app:${s.name}');
      _updateChatVisibility();
    });
    MeetingPresence.instance.inPip
      ..removeListener(_updateChatVisibility)
      ..addListener(_updateChatVisibility);
    _chatPoller.start();
    _waitingPoller.start();
  }

  void _updateChatVisibility() {
    if (_disposed) return;
    final visible = _appState == null ||
        _appState == AppLifecycleState.resumed ||
        MeetingPresence.instance.inPip.value;
    _chatPoller.visible(visible);
    _waitingPoller.visible(visible);
  }

  /// The chat sheet opened or closed: poll quickly only while it is open.
  void chatOpen(bool open) {
    if (_disposed) return;
    _chatPoller.chatOpen(open);
  }

  Future<void> _loadChatHistory({bool merge = false}) async {
    try {
      final body = await api.get('/api/events/$slug/chat');
      final list = (body is Map ? body['messages'] : null) as List? ?? const [];
      final fetched = list
          .whereType<Map<String, dynamic>>()
          .map(ChatLine.fromJson)
          .toList();

      if (!merge) {
        state = state.copyWith(
          chat: fetched,
          unreadChat: 0,
          clearChatError: true,
        );
        return;
      }

      final known = {for (final line in state.chat) line.id};
      final added = fetched.where((line) => !known.contains(line.id)).toList();
      if (added.isEmpty) {
        // The chat loaded: an old "could not load" no longer applies. It
        // used to stay up until a new message happened to arrive, over a
        // chat that was working.
        if (state.chatError != null && state.chatUploading == 0) {
          state = state.copyWith(clearChatError: true);
        }
        return;
      }
      final combined = [...state.chat, ...added]
        ..sort((a, b) => a.at.compareTo(b.at));
      state = state.copyWith(
        chat: combined,
        unreadChat: state.unreadChat + added.length,
        clearChatError: true,
      );
    } on ApiException catch (e) {
      // Say so. A silently swallowed failure here looks exactly like a
      // meeting where nobody has spoken yet, which is the one thing that
      // makes this impossible to diagnose from the outside.
      state = state.copyWith(
        chatError: e.isUnauthenticated
            ? 'Chat could not refresh: your sign-in has expired. Sign out and in again.'
            : 'Could not load earlier messages '
                '(HTTP ${e.status}${e.code.isEmpty ? '' : ', ${e.code}'}).',
      );
    } catch (e) {
      state = state.copyWith(chatError: 'Could not load earlier messages. ${describeActionError(e)}');
    }
  }

  /// Sends on the same channel the web client uses for the same topic:
  /// reliable for chat and raised hands, lossy for reactions.
  ///
  /// For a while everything went out lossy, as a workaround: on 2026-09-24
  /// the phone received no data packets at all, reliable or not. On
  /// 2026-09-26, same SDK (2.13.0), both the phone on its Wi-Fi and an
  /// emulator on a clean network received every reliable chat packet from
  /// the web. The total loss was that day's network, which was dropping
  /// half its packets — not the SDK.
  ///
  /// Chat is still also persisted over HTTP and polled (ChatPoller), so a
  /// network where the data channel fails costs latency, not the message.
  Future<void> _publish(
    String topic,
    Map<String, dynamic> payload, {
    required bool reliable,
  }) async {
    final me = room.localParticipant;
    if (me == null) {
      debugPrint('[neo-data] publish $topic skipped: no local participant');
      return;
    }
    try {
      await me.publishData(
        utf8.encode(jsonEncode(payload)),
        reliable: reliable,
        topic: topic,
      );
      debugPrint('[neo-data] published topic=$topic reliable=$reliable');
    } catch (e) {
      // A publish that fails quietly is why chat could look like a receive
      // problem when it was a send problem.
      debugPrint('[neo-data] publish topic=$topic FAILED: $e');
      rethrow;
    }
  }

  void markChatRead() => state = state.copyWith(unreadChat: 0);

  // ---- Host controls ------------------------------------------------------

  Future<void> moderate(String identity, String action) async {
    try {
      await api.post('/api/livekit/moderate', {
        'slug': slug,
        'action': action,
        'participantIdentity': identity,
      });
    } on ApiException catch (e) {
      state = state.copyWith(message: e.message);
    }
  }

  /// Whether this device's microphone is locked now, from LiveKit's own
  /// permission, and what to tell the person when that changes.
  @visibleForTesting
  void syncMicLock([ParticipantPermissions? perms]) {
    final p = perms ?? room.localParticipant?.permissions;
    final joined = room.connectionState == ConnectionState.connected;
    final locked = micLockedBy(p, joined: joined);
    final camLocked = camLockedBy(p, joined: joined);
    if (locked == state.micLocked && camLocked == state.camLocked) return;
    final String message;
    if (locked) {
      message = kMicLockedMessage;
    } else if (state.micLocked) {
      // Allowed to talk (the camera may still be locked), or unlocked.
      message = camLocked ? kMicOnlyAllowedMessage : kMicAllowedMessage;
    } else {
      // Unlocked after being allowed to talk: the camera too now.
      message = kMicAllowedMessage;
    }
    state = state.copyWith(micLocked: locked, camLocked: camLocked, message: message);
    _syncLocalMedia();
  }

  /// The meeting's lock, for a host or moderator's menus.
  Future<void> refreshMicLock() async {
    try {
      final j = await api.get('/api/livekit/mic-lock', {'slug': slug}) as Map<String, dynamic>;
      final allowed = j['allowed'];
      state = state.copyWith(
        micLockOn: j['locked'] == true,
        micAllowed: allowed is List ? {for (final a in allowed) '$a'} : const {},
      );
    } catch (_) {
      // The menus keep what they showed; the next change message corrects it.
    }
  }

  /// "Lock participant microphones" (true) or "Unlock participant
  /// microphones" (false), and "Allow to unmute" / "Lock microphone again"
  /// on one person. The server checks the caller's role every time.
  Future<void> setMicLock(bool locked) => _micLock(locked ? 'lock' : 'unlock',
      done: locked ? 'Microphones and cameras locked.' : 'Participants can turn their microphones and cameras on again.');
  Future<void> allowToUnmute(String identity) => _micLock('allow', identity: identity, done: 'They can unmute now.');
  Future<void> lockMicrophoneAgain(String identity) => _micLock('relock', identity: identity, done: 'Microphone locked again.');

  Future<void> _micLock(String action, {String? identity, required String done}) async {
    try {
      await api.post('/api/livekit/mic-lock', {
        'slug': slug,
        if (room.name != null) 'room': room.name,
        'action': action,
        'participantIdentity': ?identity,
      });
      await refreshMicLock();
      state = state.copyWith(message: done);
    } on ApiException catch (e) {
      state = state.copyWith(
        message: e.status == 403 ? 'Only an Owner, Host or Moderator can do that.' : e.message,
      );
    } catch (e) {
      // No answer at all: the lock is as it was, and the person is told.
      state = state.copyWith(message: describeActionError(e));
    }
  }

  /// The toolbar's "Lock mics" / "Unlock mics": the host sheets' lock,
  /// turned the other way from what the server last confirmed. The label
  /// changes only when the server says it did.
  Future<void> toggleMicLock() async {
    if (state.micLockBusy) return;
    state = state.copyWith(micLockBusy: true);
    try {
      await setMicLock(!state.micLockOn);
    } finally {
      if (!_disposed) state = state.copyWith(micLockBusy: false);
    }
  }

  /// Mutes everyone but [except] (this device when null) — the web tile
  /// menu's "Mute everyone else" spares the person it was opened on.
  Future<void> muteEveryone({String? except}) async {
    try {
      await api.post('/api/livekit/muteAll', {
        'roomName': slug,
        'exceptIdentity': except ?? room.localParticipant?.identity,
      });
      state = state.copyWith(message: 'Everyone else muted.');
    } on ApiException catch (e) {
      state = state.copyWith(message: e.message);
    } catch (e) {
      state = state.copyWith(message: describeActionError(e));
    }
  }

  /// Makes someone a host, a moderator, or back into a participant — the
  /// same route as the web's tile menu. The server checks who may, and
  /// rewrites their metadata so every tile shows the change.
  Future<bool> assignRole(String identity, String role) async {
    try {
      await api.post('/api/events/${Uri.encodeComponent(slug)}/roles', {
        // LiveKit may append "#…" to an identity; the role is stored by the
        // account id before it, as ParticipantsPanel does on the web.
        'userId': identity.split('#').first,
        'role': role,
      });
      state = state.copyWith(
        message: switch (role) {
          'host' => 'Made host.',
          'moderator' => 'Made moderator.',
          _ => 'Now a participant.',
        },
      );
      return true;
    } on ApiException catch (e) {
      state = state.copyWith(message: e.message);
      return false;
    }
  }

  /// The cameras this device has, as LiveKit lists them.
  List<MediaDevice> get cameras => AudioRoutes.instance.cameras;

  /// The camera in use, or the one the next "Video" will open.
  String? get cameraDeviceId {
    final track = room.localParticipant?.videoTrackPublications
        .where((p) => p.source == TrackSource.camera)
        .firstOrNull
        ?.track;
    final options = track is LocalVideoTrack ? track.currentOptions : null;
    if (options is CameraCaptureOptions && options.deviceId != null) {
      return options.deviceId;
    }
    return room.roomOptions.defaultCameraCaptureOptions.deviceId;
  }

  /// Uses [device] now if the camera is on, and for the next time it is.
  Future<void> selectCamera(MediaDevice device) async {
    try {
      await room.setVideoInputDevice(device);
      _bump();
    } catch (e) {
      state = state.copyWith(message: "Couldn't switch camera: $e");
    }
  }

  /// Asks who is knocking. With [announce], also says so when someone new
  /// has started waiting — the door button alone is small and in a corner.
  Future<void> refreshWaitingRoom({bool announce = false}) async {
    // Only hosts may see the list; everyone else would be asking every few
    // seconds to be told no. Checked each time, as a co-host can be made
    // one mid-meeting.
    if (_disposed || !state.canManage) return;
    final flipsBefore = _waitingSwitchFlips;
    try {
      final body = await api.get('/api/waiting-room', {'slug': slug});
      if (_disposed) return;
      final entries = (body is Map ? body['entries'] : null) as List? ?? const [];
      final pending = entries
          .whereType<Map<String, dynamic>>()
          .where((e) => e['status'] == 'pending')
          .toList();
      final news = announce ? newKnockMessage(state.waitingRoom, pending) : null;
      if (pending.length != state.waitingRoom.length || news != null) {
        debugPrint('[neo-room] waiting list: ${pending.length} pending');
      }
      final enabled = body is Map ? body['enabled'] : null;
      // A poll that set off before the switch was flipped carries the old
      // setting; it would flip the switch back until the next one.
      final current = flipsBefore == _waitingSwitchFlips;
      // Quick only while there can be anyone to see. An older server that
      // does not say keeps the quick pace it always had.
      if (current) _waitingPoller.chatOpen(enabled is bool ? enabled : true);
      state = state.copyWith(
        waitingRoom: pending,
        // A server from before `enabled` was sent leaves this unknown, and
        // the switch is then not offered rather than guessed.
        waitingRoomEnabled: enabled is bool && current ? enabled : null,
        message: news,
      );
    } on ApiException {
      // Not a host, or a blip. Either way there is nothing to show.
    }
  }

  /// Turns the waiting room on or off for everyone who arrives next.
  ///
  /// Turning it off lets in whoever is waiting: the server answers their
  /// next knock "admitted".
  Future<void> setWaitingRoom(bool enabled) async {
    _waitingSwitchFlips++;
    final before = state.waitingRoomEnabled;
    // Shown at once; put back if the server says no.
    state = state.copyWith(waitingRoomEnabled: enabled);
    try {
      await api.post('/api/waiting-room', {
        'op': 'set',
        'slug': slug,
        'enabled': enabled,
      });
      // Counted again now it is stored: a check that set off while this
      // was on its way read the old setting. Asking for a check before
      // the server had it — as this first did — read "off" just after the
      // host turned it on, put the switch back, and slowed the list to
      // 30 s: a knock took 27 s to show on the phone.
      _waitingSwitchFlips++;
      _waitingPoller.chatOpen(enabled);
      state = state.copyWith(
        message: enabled
            ? 'Waiting room on. New arrivals wait for you to let them in.'
            : state.waitingRoom.isEmpty
                ? 'Waiting room off. Anyone with the link can join.'
                : 'Waiting room off. Everyone waiting is being let in.',
      );
    } on ApiException catch (e) {
      _waitingSwitchFlips++;
      state = state.copyWith(
        waitingRoomEnabled: before,
        message: e.status == 403
            ? 'Only a host can change the waiting room.'
            : "Couldn't change the waiting room: ${e.message}",
      );
    }
  }

  Future<void> decideWaitingRoom(String entryId, bool admit) async {
    try {
      await api.post('/api/waiting-room', {
        'op': 'decide',
        'slug': slug,
        'entryId': entryId,
        'decision': admit ? 'admit' : 'deny',
      });
      state = state.copyWith(
        waitingRoom:
            state.waitingRoom.where((e) => e['id'] != entryId).toList(),
      );
    } on ApiException catch (e) {
      state = state.copyWith(message: e.message);
    }
  }

  // ---- Go Live ------------------------------------------------------------

  // ---- The meeting timer ---------------------------------------------------

  /// Keeps the timer in step while the meeting runs. A host's change
  /// arrives on the data channel at once; this catches the ones that
  /// channel drops (a browser's reliable packets never reach this app on
  /// some networks — see _publish) and late joins.
  Timer? _timerPoll;

  void _startTimerSync() {
    unawaited(refreshTimer());
    _timerPoll?.cancel();
    _timerPoll = Timer.periodic(const Duration(seconds: 15), (_) {
      if (!_disposed) unawaited(refreshTimer());
    });
  }

  /// A newer timer replaces an older one; an older one is ignored, so a
  /// slow poll cannot undo what a host just did.
  void _takeTimer(MeetingTimerState? next) {
    if (_disposed || next == null) return;
    final current = state.timer;
    if (current != null && next.updatedAt != 0 && next.updatedAt < current.updatedAt) return;
    state = state.copyWith(timer: next, clearTimerError: true);
  }

  Future<void> refreshTimer() async {
    try {
      final body = await api.get('/api/events/$slug/timer');
      _takeTimer(MeetingTimerState.fromJson(body is Map ? body['state'] : null));
    } catch (e) {
      debugPrint('[neo-room] timer refresh failed: $e');
    }
  }

  /// Sets, starts, pauses, resumes, adjusts or resets the timer — a host's
  /// action, checked again by the server — then tells everyone, the way the
  /// website does.
  Future<void> timerAction(Map<String, Object?> action) async {
    try {
      final body = await api.post('/api/events/$slug/timer', action);
      final next = MeetingTimerState.fromJson(body is Map ? body['state'] : null);
      _takeTimer(next);
      if (body is Map && body['state'] is Map) {
        await _publish('', {'type': 'timer', 'state': body['state']}, reliable: true);
      }
    } on ApiException catch (e) {
      state = state.copyWith(
        timerError: e.status == 403 ? 'Only hosts and moderators can change the timer.' : 'Timer not changed: ${e.message}',
      );
    } catch (e) {
      state = state.copyWith(timerError: 'Timer not changed. ${describeActionError(e)}');
    }
  }

  /// What the server says about this meeting's stream, if any.
  Future<void> refreshStream() async {
    try {
      final body = await api.get('/api/livekit/egress/stream', {'room': slug});
      final view = body is Map<String, dynamic> ? LiveStreamView.fromJson(body) : null;
      if (_disposed) return;
      state = view == null ? state.copyWith(clearLiveStream: true) : state.copyWith(liveStream: view);
    } catch (e) {
      debugPrint('[neo-live] status failed: $e');
    }
  }

  /// Sends the meeting live to [destinations]. Their keys leave this
  /// device here and are kept nowhere. Returns what went wrong, or null.
  Future<String?> startStream(List<StreamDestinationInput> destinations) async {
    for (final d in destinations) {
      final problem = destinationProblem(d);
      if (problem != null) return problem;
    }
    try {
      await api.post('/api/livekit/egress/stream', {
        'room': slug,
        'destinations': [for (final d in destinations) d.toJson()],
      });
      await refreshStream();
      final on = [for (final d in destinations) d.label.trim().isEmpty ? platformLabel(d.platform) : d.label.trim()];
      unawaited(_tellGoLive(active: true, on: on));
      state = state.copyWith(message: '${liveOnText(on)}.');
      return null;
    } on ApiException catch (e) {
      debugPrint('[neo-live] start refused: ${e.status} ${e.message}');
      return e.message;
    } catch (e) {
      return describeActionError(e);
    }
  }

  Future<String?> stopStream() async {
    try {
      await api.delete('/api/livekit/egress/stream', {'room': slug});
      state = state.copyWith(clearLiveStream: true, message: 'Streaming stopped.');
      unawaited(_tellGoLive(active: false, on: const []));
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return describeActionError(e);
    }
  }

  /// Tells everyone in the meeting, as the web's Go Live does, so their
  /// headers say "Live on YouTube".
  Future<void> _tellGoLive({required bool active, required List<String> on}) => _publish(
        '',
        {'type': 'golive', 'active': active, 'by': room.localParticipant?.name ?? 'A host', 'on': on},
        reliable: true,
      );

  Future<void> toggleRecording() async {
    try {
      if (state.recordingEgressId == null) {
        final body = await api.post('/api/livekit/egress/start', {'room': slug});
        final id = (body is Map ? body['egressId'] : null) as String?;
        final audioId = (body is Map ? body['audioEgressId'] : null) as String?;
        final filepath = (body is Map ? body['filepath'] : null) as String?;
        debugPrint('[neo-rec] start -> egressId=$id audioEgressId=$audioId');
        // Near the plan's monthly recording hours, or with nobody sending
        // sound or video yet (the recorder waits), the server says so.
        final extra = [
          if (body is Map && body['warning'] is String) body['warning'] as String,
          if (body is Map && body['notice'] is String) body['notice'] as String,
        ].join(' ');
        state = state.copyWith(
          recordingEgressId: id,
          recordingAudioEgressId: audioId,
          recordingFilepath: filepath,
          message: id == null
              ? 'Recording did not start.'
              : extra.isNotEmpty
                  ? 'Recording started. $extra'
                  : 'Recording started.',
        );
      } else {
        final stopped = await api.post('/api/livekit/egress/stop', {
          'egressId': state.recordingEgressId,
          'filepath': ?state.recordingFilepath,
          'audioEgressId': ?state.recordingAudioEgressId,
        });
        // Status only: the response also carries a signed download link to
        // the recording, which has no business in a device log.
        debugPrint('[neo-rec] stop -> ok=${stopped is Map ? stopped['ok'] : '?'} '
            'status=${stopped is Map ? stopped['status'] : '?'}');
        // The recorder never began, so there is no file: the server's words.
        final said = stopped is Map ? stopped : const <String, Object?>{};
        state = state.copyWith(
          clearRecording: true,
          message: said['nothingRecorded'] == true
              ? (said['message'] is String ? said['message'] as String : 'Nothing was recorded.')
              : 'Recording stopped. It will appear on the event page.',
        );
      }
    } on ApiException catch (e) {
      debugPrint('[neo-rec] refused: ${e.status} ${e.message}');
      state = state.copyWith(message: e.message);
    }
  }

  void clearMessage() => state = state.copyWith(clearMessage: true);

  /// Ends the meeting for everyone: the server marks it ended and closes
  /// the LiveKit room, so everyone else sees "The meeting has ended".
  ///
  /// Returns null when it worked, or what to tell the host when it did
  /// not — in which case they are still in the meeting.
  Future<String?> endForEveryone({String? pin}) async {
    _endingForAll = true;
    try {
      await api.post(
        '/api/events/$slug/end',
        pin == null ? null : {'pin': pin},
      );
    } on ApiException catch (e) {
      _endingForAll = false;
      if (e.code == 'invalid_pin') {
        return pin == null || pin.isEmpty
            ? 'This meeting needs its End Meeting PIN.'
            : "That PIN isn't right.";
      }
      if (e.status == 403) return 'Only a host can end this meeting.';
      return describeLoadError(e);
    } catch (e) {
      _endingForAll = false;
      return describeLoadError(e);
    }
    debugPrint('[neo-room] ended the meeting for everyone');
    await leave();
    return null;
  }

  Future<void> leave() async {
    // Stop the foreground service before disconnecting, so the "you are in
    // a meeting" notification never outlives the meeting. Ending it twice
    // is harmless; leaving it running is a lie in the status bar.
    _autoRejoin.stop();
    _endJoinReport('left');
    // Leaving ends the sitting; joining again counts from the start, as
    // the web's countdown does.
    _timeLimit.cancel();
    MeetingHeartbeat.instance.stop(slug);
    await MeetingPresence.instance.end();
    await room.disconnect();
  }

  @override
  void dispose() {
    _disposed = true;
    _endJoinReport('closed');
    _planTimer?.cancel();
    ShownTiles.instance.removeListener(_schedulePlan);
    _timerPoll?.cancel();
    debugPrint('[neo-room] controller DISPOSED for $slug');
    MeetingHeartbeat.instance.stop(slug);
    unawaited(_voice.dispose());
    MeetingPresence.instance.onPhoneCall.removeListener(_onPhoneCall);
    unawaited(MeetingPresence.instance.end());
    _knockTimer?.cancel();
    _hostTimer?.cancel();
    _timeLimit.cancel();
    _chatPoller.stop();
    _waitingPoller.stop();
    _lifecycle?.dispose();
    MeetingPresence.instance.inPip.removeListener(_updateChatVisibility);
    _weakLink.dispose();
    _reconnectWatchdog.dispose();
    _autoRejoin.stop();
    MeetingPresence.instance.networkReturns.removeListener(_onNetworkBack);
    MeetingPresence.instance.callAudio.removeListener(_onCallAudio);
    _listener?.dispose();
    unawaited(room.disconnect().then((_) => room.dispose()));
    super.dispose();
  }
}

final roomControllerProvider =
    StateNotifierProvider.family.autoDispose<RoomController, RoomState, String>(
  (ref, slug) {
    final controller = RoomController(
      api: ref.watch(apiProvider),
      slug: slug,
      signedOutReason: () => ref.read(authProvider.notifier).signedOutReason(),
    );
    unawaited(controller.join());
    return controller;
  },
);
