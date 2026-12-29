import 'package:flutter/foundation.dart';

/// Said when the camera asked for with a share did not start.
const shareCameraFailedMessage =
    "Your screen is shared, but your camera couldn't start. Check that it is allowed and not in use.";

/// Starting and stopping a shared screen, one at a time.
///
/// Sharing touches the screen, and the camera only when the person chose
/// "Turn on camera and share". The microphone is never touched here. The
/// controller passes in the parts (LiveKit, Android's consent, the meeting's
/// service), so the order and the undoing can be tested without a phone.
///
/// The order of a start:
///
///  1. the camera, when asked for. First, not last: with "Share one app"
///     Android puts that app in front as soon as the person agrees, and a
///     camera cannot be started from behind another app;
///  2. Android's consent;
///  3. the meeting's service takes the media-projection type;
///  4. the capture.
///
/// 2 to 4 are in the only order Android 14 accepts; see
/// RoomController.toggleScreenShare.
class ShareFlow {
  ShareFlow({
    required this.sharing,
    required this.cameraOn,
    required this.locked,
    required this.here,
    required this.cameraChoices,
    required this.setCamera,
    required this.askConsent,
    required this.prepare,
    required this.release,
    required this.setShare,
    required this.stoppedByPhone,
    required this.onLocked,
    required this.say,
  });

  final bool Function() sharing;
  final bool Function() cameraOn;

  /// An Owner, Host or Moderator locked the camera, and the screen with it.
  final bool Function() locked;

  /// Still in the same meeting.
  final bool Function() here;

  /// How many times the person has pressed the camera button. Another press
  /// while a start is under way is their choice, and is not undone.
  final int Function() cameraChoices;
  final Future<void> Function(bool on) setCamera;
  final Future<bool> Function() askConsent;
  final Future<bool> Function() prepare;
  final Future<void> Function() release;
  final Future<void> Function(bool on) setShare;

  /// Android has already ended the capture that was just started.
  final bool Function() stoppedByPhone;
  final VoidCallback onLocked;
  final void Function(String message) say;

  bool _busy = false;

  /// A start or stop is under way. Another tap meanwhile does nothing.
  bool get busy => _busy;

  Future<void> toggle({bool withCamera = false}) async {
    if (_busy) return;
    _busy = true;
    try {
      await (sharing() ? _stop() : _start(withCamera));
    } finally {
      _busy = false;
    }
  }

  /// The share ended without the button here: Android's own Stop, the phone
  /// locking, or a moderator's lock. The rest is as if Stop was pressed.
  /// Nothing while a start or stop of ours is under way: that one finishes
  /// the job, and our own stop also ends in this event.
  Future<void> ended() async {
    if (_busy) return;
    _busy = true;
    try {
      await _stop();
    } finally {
      _busy = false;
    }
  }

  /// After a reconnect: a share Android ended while LiveKit was putting the
  /// tracks back up is up again, frozen. A share still running is left alone.
  Future<void> reconnected() async {
    if (stoppedByPhone() && sharing()) await ended();
  }

  Future<void> _stop() async {
    try {
      await setShare(false);
    } catch (e) {
      debugPrint('[neo-room] stopping the share failed: $e');
      say("Screen sharing couldn't stop. Try again.");
    }
    // Not while the capture still runs: Android ends a capture whose service
    // lost the type.
    if (!sharing()) await release();
  }

  Future<void> _start(bool withCamera) async {
    if (locked()) return onLocked();

    var ourCamera = false;
    var cameraFailed = false;
    var prepared = false;
    final choices = cameraChoices();

    /// Puts back what this start changed, and only that.
    Future<void> undo() async {
      if (sharing()) await _quietly(() => setShare(false));
      if (prepared) await release();
      if (ourCamera && here() && cameraOn() && cameraChoices() == choices) {
        await _quietly(() => setCamera(false));
      }
    }

    /// Asked after every wait: the meeting may have been left or locked
    /// while Android's dialog was up.
    Future<bool> calledOff() async {
      if (here() && !locked()) return false;
      final wasLocked = here();
      await undo();
      if (wasLocked) onLocked();
      return true;
    }

    try {
      if (withCamera && !cameraOn()) {
        ourCamera = true;
        await _quietly(() => setCamera(true));
        cameraFailed = !cameraOn();
        if (await calledOff()) return;
      }
      if (!await askConsent()) return await undo(); // declined
      if (await calledOff()) return;
      prepared = true;
      if (!await prepare()) {
        await undo();
        return say("Screen sharing couldn't start on this phone.");
      }
      if (await calledOff()) return;
      await setShare(true);
      if (await calledOff()) return;
      // Stopped from Android while it was still being published. That is a
      // stop, not a failed start: the camera stays.
      if (stoppedByPhone()) return await _stop();
      if (cameraFailed && !cameraOn()) say(shareCameraFailedMessage);
    } catch (e) {
      debugPrint('[neo-room] screen share failed: $e');
      if (await calledOff()) return;
      await undo();
      say("Screen sharing couldn't start.");
    }
  }

  static Future<void> _quietly(Future<void> Function() act) async {
    try {
      await act();
    } catch (e) {
      debugPrint('[neo-room] while sharing: $e');
    }
  }
}
