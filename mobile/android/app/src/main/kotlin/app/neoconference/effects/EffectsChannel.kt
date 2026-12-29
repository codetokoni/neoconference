package app.neoconference.effects

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.cloudwebrtc.webrtc.FlutterWebRTCPlugin
import com.cloudwebrtc.webrtc.SurfaceTextureRenderer
import com.cloudwebrtc.webrtc.utils.EglUtils
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import io.flutter.view.TextureRegistry
import org.webrtc.VideoSink
import org.webrtc.VideoTrack
import java.util.concurrent.Executors

/**
 * Video Effects as Flutter sees it: settings, status and small pictures.
 * No video ever crosses this channel.
 *
 * The Dart half is lib/src/effects/effects_platform.dart.
 */
internal class EffectsChannel(
    private val context: Context,
    messenger: BinaryMessenger,
    private val textures: TextureRegistry,
) : MethodChannel.MethodCallHandler {
    private val channel = MethodChannel(messenger, "app.neoconference/effects").also { it.setMethodCallHandler(this) }
    private val main = Handler(Looper.getMainLooper())
    private val drawing = Executors.newSingleThreadExecutor()
    private val pictures = Pictures(context)
    private val engine = EffectsEngine(context, MediaPipeFinders(context)) { EglUtils.getRootEglBaseContext() }

    private class Camera(val tap: EffectsEngine.Tap, val track: VideoTrack)

    /** The camera opened last. */
    private var camera: Camera? = null
    private var screen: Screen? = null

    /**
     * WebRTC drops a track's frames before the effects see them unless
     * something shows it or sends it, and then the preview would stand still.
     */
    private val keep = VideoSink { }
    private var kept: VideoTrack? = null

    private val cameras = FlutterWebRTCPlugin.CameraTracks { track, shared ->
        if (shared) {
            // Sent what the open camera's effects make, so that camera is no
            // longer only for trying things out.
            camera?.let { engine.setTrial(it.tap, false) }
        } else {
            val tap = engine.newTap()
            track.addProcessor(tap)
            camera = Camera(tap, track.track as VideoTrack)
            if (screen != null) keepFlowing()
        }
    }

    init {
        // Every camera track, while it is being made: before LiveKit has it,
        // so there is no moment when it could be sent without the effects
        // (third_party/flutter_webrtc/LOCAL_CHANGES.md, 3).
        FlutterWebRTCPlugin.cameraTracks = cameras
        engine.onStatus = { status -> main.post { channel.invokeMethod("status", status) } }
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "supported" -> result.success(true)
            "apply" -> {
                engine.apply(params(call))
                result.success(null)
            }
            "quality" -> {
                engine.setQuality(QualityParams.from(call.arguments))
                result.success(null)
            }
            // The camera just opened is only for trying things out.
            "trial" -> {
                camera?.let { engine.setTrial(it.tap, true) }
                result.success(null)
            }
            "openPreview" -> {
                val s = screen ?: Screen(textures).also { screen = it }
                keepFlowing()
                result.success(s.id)
            }
            "preview" -> {
                screen?.let {
                    engine.showPreview(
                        EffectsEngine.Preview(
                            it.renderer,
                            params(call),
                            call.argument<Boolean>("untouched") ?: false,
                        ),
                    )
                }
                result.success(null)
            }
            "closePreview" -> {
                closePreview()
                result.success(null)
            }
            "retry" -> {
                engine.retry()
                result.success(null)
            }
            "status" -> result.success(engine.status())
            "thumbnail" -> later(result) {
                Thumbnails.make(context, pictures, call.argument<String>("kind") ?: "", call.argument<String>("id") ?: "")
            }
            // Null when it was kept, or why it was not.
            "addPicture" -> {
                val from = call.argument<String>("from") ?: ""
                val id = call.argument<String>("id") ?: ""
                later(result) { runCatching { pictures.add(from, id) }.getOrDefault("read") }
            }
            "removePicture" -> later(result) { pictures.remove(call.argument<String>("id") ?: "") ; null }
            else -> result.notImplemented()
        }
    }

    /** A picture is named by its id; where it is kept is this side's business. */
    private fun params(call: MethodCall) =
        EffectParams.from(call.argument<Any>("settings")) { pictures.file(it)?.path ?: "" }

    private fun keepFlowing() {
        letFlow()
        val track = camera?.track ?: return
        if (runCatching { track.addSink(keep) }.isSuccess) kept = track
    }

    private fun letFlow() {
        // The track may be gone already.
        kept?.let { runCatching { it.removeSink(keep) } }
        kept = null
    }

    private fun closePreview() {
        engine.showPreview(null)
        letFlow()
        screen?.close()
        screen = null
    }

    /** Where the private preview is drawn: a Flutter texture. */
    private class Screen(textures: TextureRegistry) {
        private val producer = textures.createSurfaceProducer()
        val renderer = SurfaceTextureRenderer("neo-effects-preview")
        val id: Long get() = producer.id()

        init {
            renderer.init(EglUtils.getRootEglBaseContext(), null)
            renderer.surfaceCreated(producer)
        }

        fun close() {
            renderer.surfaceDestroyed()
            renderer.release()
            producer.release()
        }
    }

    /** Away from the main thread; [work] that fails answers null. */
    private fun later(result: MethodChannel.Result, work: () -> Any?) {
        drawing.execute {
            val answer = runCatching(work).getOrNull()
            main.post { result.success(answer) }
        }
    }

    fun release() {
        closePreview()
        channel.setMethodCallHandler(null)
        // The next screen's may be in place already.
        if (FlutterWebRTCPlugin.cameraTracks === cameras) FlutterWebRTCPlugin.cameraTracks = null
        drawing.execute { engine.shutdown() }
        drawing.shutdown()
    }
}
