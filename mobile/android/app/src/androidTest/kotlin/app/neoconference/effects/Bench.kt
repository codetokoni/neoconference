package app.neoconference.effects

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.os.SystemClock
import androidx.test.platform.app.InstrumentationRegistry
import com.cloudwebrtc.webrtc.utils.EglUtils
import com.cloudwebrtc.webrtc.video.LocalVideoTrack
import org.webrtc.EglBase
import org.webrtc.JavaI420Buffer
import org.webrtc.PeerConnectionFactory
import org.webrtc.VideoFrame
import org.webrtc.VideoSink
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

/**
 * The real way a camera picture leaves the phone, with a known picture in
 * place of the camera: WebRTC's own video source, flutter_webrtc's
 * LocalVideoTrack on it, the effects on that, and a sink on the track where
 * the encoder would be. What the sink sees is what others would be sent.
 */
internal class Bench(
    finders: Finders = MediaPipeFinders(context),
    shared: () -> EglBase.Context? = { EglUtils.getRootEglBaseContext() },
    /** The app says what is wanted as it starts; until then nothing is let through. */
    told: Boolean = true,
) {
    val engine = EffectsEngine(context, finders, shared)
    private val source = factory.createVideoSource(false)
    private val track = factory.createVideoTrack("camera", source)
    private val local = LocalVideoTrack(track)
    var tap: EffectsEngine.Tap = engine.newTap()
        private set

    /** What was sent; turned into a picture only when a test looks at it, so looking does not slow the camera. */
    class Seen(internal val copy: Yuv, val rotation: Int) {
        val w get() = copy.w
        val h get() = copy.h
        val picture: Bitmap by lazy { copy.upright(rotation) }
    }

    val seen = CopyOnWriteArrayList<Seen>()
    var keep = true
    /** WebRTC ends the whole process on an error in a sink; kept here so that the test can say it. */
    @Volatile var broken: Throwable? = null
    private val sink = VideoSink {
        try {
            if (keep) {
                val copy = Yuv.of(it)
                // The same picture again is kept once: seconds of a still
                // background would otherwise fill the memory.
                val last = seen.lastOrNull()
                seen += if (last != null && last.rotation == it.rotation && last.copy.same(copy)) last else Seen(copy, it.rotation)
            }
        } catch (e: Throwable) {
            if (broken == null) android.util.Log.e("NeoEffects", "the bench's own sink after ${seen.size} frames: $e")
            broken = e
        }
    }

    init {
        if (told) engine.apply(EffectParams.OFF)
        source.setVideoProcessor(local)
        source.capturerObserver.onCapturerStarted(true)
        local.addProcessor(tap)
        track.addSink(sink)
    }

    /** Another camera: a new track on the same engine, as after a camera switch. */
    fun restart(): EffectsEngine.Tap {
        val old = tap
        local.removeProcessor(old)
        tap = engine.newTap()
        local.addProcessor(tap)
        return old
    }

    /** Plays [picture] until [done], which a slow machine may take a while to reach. */
    fun until(what: String, picture: Bitmap, limit: Long = 40_000, done: () -> Boolean) {
        val end = SystemClock.elapsedRealtime() + limit
        do {
            check(SystemClock.elapsedRealtime() < end) { "never happened: $what; ${engine.status()}" }
            play(60) { picture }
        } while (!done())
    }

    fun push(picture: Bitmap, rotation: Int = 0) {
        broken?.let { throw it }
        val f = frame(picture, rotation)
        source.capturerObserver.onFrameCaptured(f)
        f.release()
    }

    /** Pushes the same picture at about 30 a second for [ms]. */
    fun play(ms: Long, rotation: Int = 0, picture: (Int) -> Bitmap) {
        val until = SystemClock.elapsedRealtime() + ms
        var i = 0
        while (SystemClock.elapsedRealtime() < until) {
            val t = SystemClock.elapsedRealtime()
            push(picture(i++), rotation)
            SystemClock.sleep((33 - (SystemClock.elapsedRealtime() - t)).coerceAtLeast(1))
        }
    }

    /** Plays [picture] until effects are in place, then one more second; returns the last frame. */
    fun settle(picture: Bitmap, rotation: Int = 0, more: Long = 1000): Bitmap {
        keep = false
        tap.ready = false
        val until = SystemClock.elapsedRealtime() + 40_000
        while (!tap.ready && SystemClock.elapsedRealtime() < until) play(60, rotation) { picture }
        check(tap.ready) { "never ready: ${engine.status()}" }
        // Fading in goes by frames as well as by time.
        val from = tap.frames
        play(more, rotation) { picture }
        while (tap.frames < from + 8) play(60, rotation) { picture }
        keep = true
        seen.clear()
        push(picture, rotation)
        return seen.last().picture
    }

    fun close() {
        track.removeSink(sink)
        engine.shutdown()
        local.removeProcessor(tap)
        track.dispose()
        source.dispose()
    }

    companion object {
        val context: Context get() = InstrumentationRegistry.getInstrumentation().targetContext

        private val factory: PeerConnectionFactory by lazy {
            PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(context).createInitializationOptions())
            PeerConnectionFactory.builder().createPeerConnectionFactory()
        }

        var time = 1L

        fun frame(picture: Bitmap, rotation: Int = 0): VideoFrame {
            // Loads WebRTC's own library, whichever test comes first.
            factory
            val made = frames.getOrPut(picture to rotation) {
                // What a camera turned by [rotation] would have seen.
                val turned = if (rotation == 0) picture
                else Bitmap.createBitmap(picture, 0, 0, picture.width, picture.height, Matrix().apply { postRotate(-rotation.toFloat()) }, true)
                i420(turned)
            }
            time += 33_000_000
            made.retain()
            return VideoFrame(made, rotation, time)
        }

        /** Bitmaps compare by identity; a test pushes the same few again and again. */
        private val frames = HashMap<Pair<Bitmap, Int>, JavaI420Buffer>()

        private fun i420(b: Bitmap): JavaI420Buffer {
            val w = b.width
            val h = b.height
            val px = IntArray(w * h)
            b.getPixels(px, 0, w, 0, 0, w, h)
            val out = JavaI420Buffer.allocate(w, h)
            for (y in 0 until h) for (x in 0 until w) {
                val c = px[y * w + x]
                val r = Color.red(c)
                val g = Color.green(c)
                val bl = Color.blue(c)
                out.dataY.put(y * out.strideY + x, (16 + 0.257 * r + 0.504 * g + 0.098 * bl).toInt().toByte())
                if (x % 2 == 0 && y % 2 == 0) {
                    out.dataU.put(y / 2 * out.strideU + x / 2, (128 - 0.148 * r - 0.291 * g + 0.439 * bl).toInt().toByte())
                    out.dataV.put(y / 2 * out.strideV + x / 2, (128 + 0.439 * r - 0.368 * g - 0.071 * bl).toInt().toByte())
                }
            }
            return out
        }

        /** The frame as a receiver shows it: turned by its rotation. */
        fun upright(f: VideoFrame): Bitmap = Yuv.of(f).upright(f.rotation)

        /**
         * A face to test with. Not kept in the repository: MediaPipe's own
         * published test pictures, put on the emulator by
         * tool/effects_device_test.sh.
         */
        fun picture(name: String, longest: Int = 640): Bitmap {
            val file = File(context.filesDir, "effects-test/$name")
            check(file.isFile) { "missing test picture $name: run tool/effects_device_test.sh" }
            val b = BitmapFactory.decodeFile(file.path)
            val k = minOf(1f, longest.toFloat() / maxOf(b.width, b.height))
            return Bitmap.createScaledBitmap(b, (b.width * k / 4).toInt() * 4, (b.height * k / 4).toInt() * 4, true)
        }

        /** Kept on the emulator so a person can look at them too. */
        fun save(name: String, b: Bitmap) {
            val dir = File(context.filesDir, "effects-out").apply { mkdirs() }
            File(dir, "$name.png").outputStream().use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }
}

/** A copy of a frame's bytes. */
internal class Yuv private constructor(val w: Int, val h: Int, private val y: ByteArray, private val u: ByteArray, private val v: ByteArray, private val sy: Int, private val su: Int, private val sv: Int) {
    fun same(o: Yuv) = w == o.w && h == o.h && y.contentEquals(o.y) && u.contentEquals(o.u) && v.contentEquals(o.v)

    fun upright(rotation: Int): Bitmap {
        val px = IntArray(w * h)
        for (row in 0 until h) for (x in 0 until w) {
            val l = 1.164f * ((y[row * sy + x].toInt() and 0xFF) - 16)
            val cu = (u[row / 2 * su + x / 2].toInt() and 0xFF) - 128
            val cv = (v[row / 2 * sv + x / 2].toInt() and 0xFF) - 128
            val r = (l + 1.596f * cv).toInt().coerceIn(0, 255)
            val g = (l - 0.391f * cu - 0.813f * cv).toInt().coerceIn(0, 255)
            val b = (l + 2.018f * cu).toInt().coerceIn(0, 255)
            px[row * w + x] = (0xFF shl 24) or (r shl 16) or (g shl 8) or b
        }
        val plain = Bitmap.createBitmap(px, w, h, Bitmap.Config.ARGB_8888)
        if (rotation == 0) return plain
        return Bitmap.createBitmap(plain, 0, 0, w, h, Matrix().apply { postRotate(rotation.toFloat()) }, true)
    }

    companion object {
        fun of(f: VideoFrame): Yuv {
            val b = f.buffer.toI420()!!
            fun bytes(p: java.nio.ByteBuffer) = ByteArray(p.remaining()).also { p.duplicate().get(it) }
            return Yuv(b.width, b.height, bytes(b.dataY), bytes(b.dataU), bytes(b.dataV), b.strideY, b.strideU, b.strideV).also { b.release() }
        }
    }
}

/** A made-up room: green, with a blue person standing at [at]. Green in the output is the room leaking. */
internal object Room {
    const val W = 640
    const val H = 480

    private val made = HashMap<Int, Bitmap>()

    fun picture(at: Int = 220): Bitmap = made.getOrPut(at) {
        val b = Bitmap.createBitmap(W, H, Bitmap.Config.ARGB_8888)
        val c = Canvas(b)
        c.drawColor(Color.rgb(0, 220, 0))
        c.drawRect(at.toFloat(), 120f, at + 180f, H.toFloat(), Paint().apply { color = Color.rgb(20, 30, 230) })
        b
    }

    fun green(b: Bitmap): Int = count(b) { r, g, bl -> g > r + 50 && g > bl + 50 }
    fun blue(b: Bitmap): Int = count(b) { r, g, bl -> bl > r + 60 && bl > g + 60 }
    fun red(b: Bitmap): Int = count(b) { r, g, bl -> r > g + 60 && r > bl + 60 }

    private fun count(b: Bitmap, test: (Int, Int, Int) -> Boolean): Int {
        val px = IntArray(b.width * b.height)
        b.getPixels(px, 0, b.width, 0, 0, b.width, b.height)
        return px.count { test(Color.red(it), Color.green(it), Color.blue(it)) }
    }

    val RED = BackgroundChoice.Colour(Color.rgb(200, 20, 20))
}

/** Finds the blue person exactly, after [delay] ms, or does whatever [instead] does. */
internal class BlueFinder(private val delay: Long = 0, private val instead: (() -> PersonMask?)? = null) : PersonFinder {
    override fun find(picture: Bitmap, timeMs: Long): PersonMask? {
        instead?.let { return it() }
        // Read first: the picture is the finder's only while it works.
        val px = IntArray(picture.width * picture.height)
        picture.getPixels(px, 0, picture.width, 0, 0, picture.width, picture.height)
        if (delay > 0) SystemClock.sleep(delay)
        return PersonMask(picture.width, picture.height, FloatArray(px.size) {
            if (Color.blue(px[it]) > Color.green(px[it])) 1f else 0f
        })
    }

    override fun close() {}
}

internal class FakeFinders(
    var makePerson: () -> PersonFinder = { BlueFinder() },
    var makeFace: () -> FaceFinder = { error("no face finder in this test") },
    /** The faces seen anywhere in the picture; for telling a person from a thing. */
    @Volatile var who: () -> List<FaceAt> = { emptyList() },
) : Finders {
    var opened = 0
    override fun person(): PersonFinder { opened++; return makePerson() }
    override fun face(): FaceFinder { opened++; return makeFace() }
    override fun who() = object : WhoFinder {
        override fun find(picture: Bitmap) = who.invoke()
        override fun close() {}
    }
}
