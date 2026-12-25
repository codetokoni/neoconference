import 'dart:async';

import 'package:app_links/app_links.dart';
import 'package:flutter/material.dart';

import '../groups/join_group_screen.dart';
import '../screens/prejoin_screen.dart';
import 'meeting_view.dart';
import '../core/config.dart';

/// The website's hosts, before and after the rename to NeoLinguaMeet; the
/// manifest claims all of them.
const _ownHosts = {'www.neoconference.app', 'neoconference.app', 'neolinguameet.com', 'www.neolinguameet.com'};

/// The website's own pages: one word after the address that is not a
/// meeting. The same list as the website's (src/lib/reservedSlugs.ts);
/// tests/unit/app-gate.spec.ts fails when they differ.
const _sitePages = {
  'admin', 'api', 'app', 'card', 'dashboard', 'docs', 'e', 'embed', 'explore', //
  'fonts',
  'download', 'groups', 'help', 'i', 'pricing', 'room', 'share', 'support', 'video',
  'sign-in', 'sign-up', 'sign-out', 'access-blocked',
  '_next', '_vercel',
};

/// The meeting a website link is for, or null when it is not a
/// meeting link this app opens.
///
/// Android hands the app the links the manifest claims (App Links, verified
/// by /.well-known/assetlinks.json): `/room/<room>?event=<slug>` — the room
/// itself, where `event` is the meeting when the LiveKit room name differs
/// — and `/e/<slug>`, the meeting's page. A replay (`/e/<slug>/replay`) is a
/// page, not a meeting to join.
///
/// Also the short link, `/<slug>`. Android 12 and later never hand it over
/// (pathAdvancedPattern in the manifest), but older versions do not know
/// that attribute and give the app every address of the site, so a shared
/// short link opened the app on Home instead of its meeting.
String? meetingSlugFromLink(Uri uri) {
  if (uri.scheme != 'https') return null;
  if (!_ownHosts.contains(uri.host)) return null;
  final parts = uri.pathSegments.where((s) => s.isNotEmpty).toList();
  if (parts.length == 1) {
    final short = parts.single;
    // The website's own rule for a short link (src/middleware.ts).
    final isSlug = RegExp(r'^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$').hasMatch(short);
    return isSlug && !_sitePages.contains(short) ? short : null;
  }
  if (parts.length != 2) return null;
  final slug = switch (parts.first) {
    'room' => uri.queryParameters['event']?.trim().isNotEmpty == true
        ? uri.queryParameters['event']!.trim()
        : parts[1],
    'e' => parts[1],
    _ => null,
  };
  if (slug == null || !RegExp(r'^[a-zA-Z0-9][a-zA-Z0-9-]{0,63}$').hasMatch(slug)) return null;
  return slug.toLowerCase();
}

/// The link to share for a meeting: its page, which opens straight in this
/// app on a phone that has it and works in any browser that does not.
/// On the website's current address (the server says which; see Config).
String meetingShareLink(String slug) => '${Config.site}/e/$slug';

/// Meeting links that arrived — at launch or while running — and have not
/// been opened yet. Listened to from app start, so a link that launched
/// the app before anyone was signed in is still waiting after they sign in.
class IncomingMeetingLinks {
  IncomingMeetingLinks._();

  static final IncomingMeetingLinks instance = IncomingMeetingLinks._();

  /// The slug waiting to be opened.
  final pending = ValueNotifier<String?>(null);

  /// A group invite token waiting to be opened (`/groups/join/<token>`).
  final pendingInvite = ValueNotifier<String?>(null);

  StreamSubscription<Uri>? _sub;
  String? _lastSlug;
  DateTime? _lastAt;

  /// Needs the Flutter binding (main calls ensureInitialized first): the
  /// first build called this before it, the platform channel threw, and a
  /// tapped link opened the app on Home instead of its meeting.
  void start() {
    if (_sub != null) return;
    final links = AppLinks();
    _sub = links.uriLinkStream.listen(_receive, onError: (Object e) => debugPrint('[links] $e'));
    // The link the app was launched with. The stream usually delivers it
    // too; _receive drops the second copy.
    unawaited(links.getInitialLink().then((uri) {
      if (uri != null) _receive(uri);
    }).catchError((Object e) => debugPrint('[links] initial: $e')));
  }

  void _receive(Uri uri) {
    final invite = groupInviteTokenFromLink(uri);
    final slug = invite == null ? meetingSlugFromLink(uri) : null;
    final key = invite != null ? 'invite:$invite' : slug;
    if (key == null) return;
    final now = DateTime.now();
    if (key == _lastSlug && _lastAt != null && now.difference(_lastAt!) < const Duration(seconds: 5)) {
      return;
    }
    _lastSlug = key;
    _lastAt = now;
    if (invite != null) {
      debugPrint('[links] group invite link');
      pendingInvite.value = invite;
      return;
    }
    debugPrint('[links] meeting link for $slug');
    pending.value = slug;
  }

  /// Takes the waiting slug, so it is opened once.
  String? take() {
    final slug = pending.value;
    pending.value = null;
    return slug;
  }
}

/// Opens meeting links while someone is signed in: wraps the signed-in part
/// of the app and pushes the pre-join for each link that arrives.
class MeetingLinkOpener extends StatefulWidget {
  const MeetingLinkOpener({super.key, required this.child});

  final Widget child;

  @override
  State<MeetingLinkOpener> createState() => _MeetingLinkOpenerState();
}

class _MeetingLinkOpenerState extends State<MeetingLinkOpener> {
  final _links = IncomingMeetingLinks.instance;

  @override
  void initState() {
    super.initState();
    _links.pending.addListener(_open);
    _links.pendingInvite.addListener(_openInvite);
    // A link that came in before sign-in, or before this was built.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _open();
      _openInvite();
    });
  }

  @override
  void dispose() {
    _links.pending.removeListener(_open);
    _links.pendingInvite.removeListener(_openInvite);
    super.dispose();
  }

  void _openInvite() {
    final token = _links.pendingInvite.value;
    if (!mounted || token == null) return;
    _links.pendingInvite.value = null;
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => JoinGroupScreen(token: token)));
  }

  void _open() {
    if (!mounted || _links.pending.value == null) return;
    final slug = _links.take()!;
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => PreJoinScreen(
          meeting: MeetingView(
            title: slug,
            code: slug,
            status: MeetingStatus.live,
            canJoin: true,
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
