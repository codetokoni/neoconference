package app.neoconference

import android.Manifest
import android.app.PictureInPictureParams
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.Build
import android.util.Rational
import android.view.WindowManager
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import app.neoconference.effects.EffectsChannel
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

/**
 * The Android side of "the meeting keeps going when the app does not".
 *
 * Two things Flutter cannot do on its own:
 *
 *  - Start a foreground service, which is the only thing that keeps audio
 *    flowing once the app is backgrounded or the screen is locked.
 *  - Enter Picture in Picture, which is an Activity-level call and needs
 *    the Activity to report back when the mode changes so the UI can shrink
 *    to something that reads at 150dp wide.
 */
class MainActivity : FlutterActivity() {

    private var channel: MethodChannel? = null

    /**
     * Whether a meeting is on screen right now.
     *
     * Set by Flutter. PiP is only entered while this is true — pressing
     * Home from the meetings list should close the app, not float a window
     * of a list.
     */
    private var inMeeting = false

    /** The meeting's title, for restarting the service with a new type. */
    private var meetingTitle = "Meeting"

    private val phoneCalls = PhoneCallWatcher(this) { inCall ->
        channel?.invokeMethod("phoneCall", inCall)
    }

    // Callbacks arrive on a ConnectivityManager thread; the channel wants
    // the main one.
    private val network = NetworkWatcher(this) {
        runOnUiThread { channel?.invokeMethod("networkAvailable", null) }
    }

    // Arrives on the main executor already.
    private val callAudio = CallAudioRoute(this) { route, headset ->
        channel?.invokeMethod(
            "callAudioChanged",
            mapOf("route" to route, "headset" to headset)
        )
    }

    private val kingsChat = KingsChatLogin()

    /** The ringtone and vibration of an incoming group call. */
    private val ringer by lazy { IncomingRinger(this) }

    /** Live translation read aloud on the call's audio path; see MeetingVoice. */
    private var voiceEngine: MeetingVoice? = null
    private val voice: MeetingVoice
        get() = voiceEngine ?: MeetingVoice(this).also { voiceEngine = it }

    /** Video Effects on the outgoing camera. Costs nothing until one is on. */
    private var effects: EffectsChannel? = null

    private companion object {
        const val BLUETOOTH_REQUEST = 8801
        const val PHONE_REQUEST = 8802
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)

        val methods = MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            "app.neoconference/meeting"
        )
        channel = methods
        network.start()
        effects = EffectsChannel(applicationContext, flutterEngine.dartExecutor.binaryMessenger, flutterEngine.renderer)

        // KingsChat login through the installed KingsChat app. See
        // KingsChatLogin for why this is not the KingsLogin library.
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "app.neoconference/voice")
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "speak" -> voice.speak(
                        call.argument<String>("text") ?: "",
                        call.argument<String>("language") ?: "en-US",
                        result,
                    )
                    "play" -> voice.play(
                        call.argument<ByteArray>("bytes") ?: ByteArray(0),
                        result,
                    )
                    "stop" -> {
                        voice.stop()
                        result.success(null)
                    }
                    "canSpeak" -> voice.canSpeak(
                        call.argument<String>("language") ?: "en-US",
                        result,
                    )
                    "speakable" -> voice.speakable(
                        call.argument<List<String>>("languages") ?: emptyList(),
                        result,
                    )
                    else -> result.notImplemented()
                }
            }

        // A group meeting calling: the incoming-call screen rings with this.
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "app.neoconference/ring")
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "start" -> {
                        ringer.start()
                        result.success(null)
                    }
                    "stop" -> {
                        ringer.stop()
                        result.success(null)
                    }
                    // Only while the incoming-call screen is up: a call
                    // can be answered from the lock screen, as a phone
                    // call can, but the rest of the app (meetings, chat)
                    // never shows over it.
                    "showOverLock" -> {
                        val on = call.argument<Boolean>("on") ?: false
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                            setShowWhenLocked(on)
                            setTurnScreenOn(on)
                        }
                        result.success(null)
                    }
                    // Android 14+ lets someone switch off an app's
                    // full-screen notifications, and some phones (ColorOS)
                    // ship with it off: a call then arrives as a banner.
                    "canFullScreen" -> {
                        val ok = Build.VERSION.SDK_INT < 34 ||
                            getSystemService(android.app.NotificationManager::class.java).canUseFullScreenIntent()
                        result.success(ok)
                    }
                    "openFullScreenSettings" -> result.success(openFullScreenSettings())
                    else -> result.notImplemented()
                }
            }

        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "app.neoconference/kingschat")
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "authorize" -> kingsChat.authorize(
                        this,
                        call.argument<List<String>>("scopes") ?: listOf("profile"),
                        result,
                    )
                    else -> result.notImplemented()
                }
            }

        methods.setMethodCallHandler { call, result ->
            when (call.method) {
                "startMeeting" -> {
                    inMeeting = true
                    val title = call.argument<String>("title") ?: "Meeting"
                    meetingTitle = title
                    MeetingService.start(this, title)
                    phoneCalls.start()
                    callAudio.start()
                    updateAutoPip()
                    // The screen stays on for as long as the meeting does.
                    // Asked for: on a video call the phone dimmed and
                    // locked after its timeout, which stops the camera
                    // and leaves the person looking at a lock screen.
                    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    result.success(true)
                }

                "callAudio" -> result.success(
                    mapOf("route" to callAudio.route(), "headset" to callAudio.headsetName())
                )

                "useHeadset" -> result.success(callAudio.useHeadset())

                "beginScreenShare" -> beginScreenShare(result)

                "endScreenShare" -> {
                    MeetingService.projecting = false
                    if (inMeeting) MeetingService.start(this, meetingTitle)
                    result.success(true)
                }

                "stopMeeting" -> {
                    inMeeting = false
                    MeetingService.projecting = false
                    MeetingService.stop(this)
                    phoneCalls.stop()
                    callAudio.stop()
                    updateAutoPip()
                    // Out of the meeting: the phone's own timeout applies again.
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    result.success(true)
                }

                "ensurePhoneState" -> result.success(ensurePhoneState())

                "enterPip" -> result.success(enterPip())

                "pipSupported" -> result.success(pipSupported())

                "ensureBluetooth" -> result.success(ensureBluetooth())

                else -> result.notImplemented()
            }
        }
    }

    /**
     * Ask for BLUETOOTH_CONNECT, which is what actually routes call audio
     * to a headset.
     *
     * The manifest has declared it since the app shipped and nothing ever
     * requested it, so the grant was never given: with earbuds connected
     * and "Headset" chosen, Android reported
     * "Active communication device: type:earpiece" and the audio came out
     * of the phone. A2DP still played media through the earbuds, which is
     * why this looked like it worked until someone checked.
     *
     * Returns whether the permission is already held. The dialog's answer
     * arrives asynchronously and is not waited for — routing takes effect
     * on the next switch, and blocking a meeting on a permission dialog
     * would be worse than routing to the earpiece once.
     */
    /**
     * The switch for this app's full-screen notifications, or its
     * notification settings where a phone has no page for that alone.
     */
    private fun openFullScreenSettings(): Boolean {
        val pkg = android.net.Uri.parse("package:$packageName")
        val pages = buildList {
            if (Build.VERSION.SDK_INT >= 34) {
                add(android.content.Intent(android.provider.Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, pkg))
            }
            add(
                android.content.Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, packageName),
            )
        }
        for (page in pages) {
            try {
                startActivity(page)
                return true
            } catch (e: android.content.ActivityNotFoundException) {
                // Try the next.
            }
        }
        return false
    }

    private fun ensureBluetooth(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
        val granted = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.BLUETOOTH_CONNECT
        ) == PackageManager.PERMISSION_GRANTED
        if (granted) return true
        ActivityCompat.requestPermissions(
            this,
            arrayOf(Manifest.permission.BLUETOOTH_CONNECT),
            BLUETOOTH_REQUEST
        )
        return false
    }

    /**
     * Ask for READ_PHONE_STATE, which is what lets the meeting notice a
     * phone call.
     *
     * Asked at the same moment as Bluetooth and for the same reason: this
     * is where it is needed. The answer is not waited on — a meeting never
     * blocks on a permission prompt. If it is granted after the meeting
     * started, onRequestPermissionsResult starts watching then.
     */
    private fun ensurePhoneState(): Boolean {
        if (phoneCalls.permitted) return true
        ActivityCompat.requestPermissions(
            this,
            arrayOf(Manifest.permission.READ_PHONE_STATE),
            PHONE_REQUEST
        )
        return false
    }

    @Deprecated("FlutterActivity still routes activity results through here")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: android.content.Intent?) {
        if (kingsChat.onActivityResult(requestCode, resultCode, data)) return
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == PHONE_REQUEST &&
            grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED &&
            inMeeting
        ) {
            phoneCalls.start()
        }
    }

    override fun cleanUpFlutterEngine(flutterEngine: FlutterEngine) {
        effects?.release()
        effects = null
        super.cleanUpFlutterEngine(flutterEngine)
    }

    override fun onDestroy() {
        ringer.stop()
        phoneCalls.stop()
        callAudio.stop()
        network.stop()
        voiceEngine?.shutdown()
        super.onDestroy()
    }

    /**
     * Gives the meeting's service the media-projection type, and answers
     * only once Android has accepted it — or refused, or not answered in
     * three seconds. Call after the person has agreed to the capture and
     * before the capture starts.
     */
    private fun beginScreenShare(result: MethodChannel.Result) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            result.success(true)
            return
        }
        var answered = false
        val handler = android.os.Handler(mainLooper)
        fun answer(ok: Boolean) {
            if (answered) return
            answered = true
            MeetingService.onForeground = null
            result.success(ok)
        }
        MeetingService.onForeground = { type ->
            val ok = type != -1 &&
                (type and android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION) != 0
            handler.post { answer(ok) }
        }
        handler.postDelayed({ answer(false) }, 3000)
        MeetingService.projecting = true
        MeetingService.start(this, meetingTitle)
    }

    private fun pipSupported(): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)

    private fun pipParams(): PictureInPictureParams? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null
        val builder = PictureInPictureParams.Builder()
            // 16:9 because that is the shape of the video inside it.
            // Android clamps anything more extreme than roughly 2.39:1.
            .setAspectRatio(Rational(16, 9))
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            // Seamless on Android 12 and up: the window shrinks as the
            // gesture happens rather than after it, so there is no frame
            // where the meeting has visibly disappeared.
            builder.setAutoEnterEnabled(inMeeting)
            builder.setSeamlessResizeEnabled(true)
        }
        return builder.build()
    }

    private fun updateAutoPip() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
        if (!pipSupported()) return
        runCatching { pipParams()?.let { setPictureInPictureParams(it) } }
    }

    private fun enterPip(): Boolean {
        if (!pipSupported()) return false
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
        return runCatching {
            pipParams()?.let { enterPictureInPictureMode(it) } ?: false
        }.getOrDefault(false)
    }

    /**
     * Pressing Home or swiping up during a meeting floats it instead of
     * hiding it.
     *
     * Only needed below Android 12; above it setAutoEnterEnabled has
     * already handled the gesture by the time this runs.
     */
    @Deprecated("Required below API 31, where auto-enter does not exist")
    override fun onUserLeaveHint() {
        if (inMeeting && Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            enterPip()
        }
        @Suppress("DEPRECATION")
        super.onUserLeaveHint()
    }

    override fun onPictureInPictureModeChanged(
        isInPictureInPictureMode: Boolean,
        newConfig: Configuration
    ) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        // Flutter keeps rendering the whole meeting screen into a window a
        // few centimetres wide unless it is told to draw something else.
        channel?.invokeMethod("pipChanged", isInPictureInPictureMode)
    }
}
