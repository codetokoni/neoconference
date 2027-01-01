package app.neoconference.effects

import android.content.Context
import android.graphics.Bitmap
import android.opengl.GLES20
import android.os.SystemClock
import android.util.Log
import com.cloudwebrtc.webrtc.video.LocalVideoTrack
import org.webrtc.EglBase
import org.webrtc.JavaI420Buffer
import org.webrtc.VideoFrame
import org.webrtc.VideoSink
import java.nio.ByteBuffer
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/**
 * Video Effects on the camera's own frames, before WebRTC sends them.
 *
 * THE RULE: while a background is chosen, no picture of the room leaves
 * here. [Tap.onFrame] is the only way out, and with a background it returns
 * one of three things: a picture whose person was cut out of that same
 * picture, the background alone, or a plain frame. That holds for the first
 * frame, a new camera, a finder that is late or broken, and an error in the
 * drawing itself.
 *
 * To keep it, a picture is shown together with its own mask, never with the
 * one before: a mask that lags a moving person shows a sliver of the room.
 * The price is one picture's delay, about as long as finding the person takes.
 *
 * With everything off, frames pass straight through and nothing is loaded.
 */
internal class EffectsEngine(
    private val context: Context,
    private val finders: Finders,
    private val sharedContext: () -> EglBase.Context?,
) {
    /* ---------------------------------------------------------------- */
    /* What is wanted. Replaced whole, read by the camera's thread       */
    /* ---------------------------------------------------------------- */

    @Volatile var applied: EffectParams = EffectParams.OFF
        private set
    @Volatile private var quality = QualityParams()
    @Volatile private var preview: Preview? = null

    /** Someone trying things out: seen only on this phone. */
    class Preview(val sink: VideoSink, val params: EffectParams, val untouched: Boolean) {
        /** A preview that cannot be drawn must not stop the camera. */
        fun show(frame: VideoFrame) {
            runCatching { sink.onFrame(frame) }.onFailure { Log.w("NeoEffects", "preview: $it") }
        }
    }

    /**
     * Until the app has said what is wanted, it may be a background: a
     * camera that is quicker than that sends plain frames.
     */
    @Volatile private var told = false

    fun apply(params: EffectParams) {
        applied = params
        told = true
        painter()?.prepare(params.background)
        wake()
    }

    fun setQuality(q: QualityParams) {
        if (q != quality) Log.i(TAG, "quality ${quality.maxHeight} to ${q.maxHeight}: ${speed()}")
        quality = q
    }

    fun showPreview(p: Preview?) {
        preview = p
        if (p != null) painter()?.prepare(p.params.background)
        wake()
    }

    /* ---------------------------------------------------------------- */
    /* Cameras                                                           */
    /* ---------------------------------------------------------------- */

    /**
     * One camera track. It is never taken off its track: a track that has
     * been let go of may still be sending for a moment, and until it stops
     * it gets the plain frame, not the room.
     */
    inner class Tap : LocalVideoTrack.ExternalVideoFrameProcessing {
        /**
         * A camera opened only to try things out. Nobody is sent it, so only
         * the preview is drawn for it; what it gives out is still never the
         * room while a background is chosen.
         */
        @Volatile var trial = false
        @Volatile var frames = 0L
        @Volatile var lastFrameAt = 0L
        /** The first picture that is what was asked for, not a stand-in. */
        @Volatile var ready = false
        internal var held: VideoFrame? = null

        override fun onFrame(frame: VideoFrame): VideoFrame {
            lastFrameAt = SystemClock.elapsedRealtime()
            frames++
            return process(this, frame)
        }
    }

    @Volatile private var current: Tap? = null
    private val taps = ArrayList<Tap>()

    /** For a new camera track, before anything else has it. */
    fun newTap(): Tap = Tap().also {
        synchronized(lock) {
            current = it
            taps += it
            // What the last camera saw says nothing about this one.
            forgetPictures()
        }
        wake()
    }

    fun setTrial(tap: Tap, trial: Boolean) {
        tap.trial = trial
        wake()
    }

    /** A camera that has stopped still holds its last frame; without this the GPU could never be let go of. */
    private fun letGoOfStopped(now: Long) = synchronized(lock) {
        taps.removeAll { tap ->
            val stopped = now - tap.lastFrameAt > 1000
            if (stopped) {
                tap.held?.release()
                tap.held = null
            }
            stopped && tap !== current
        }
    }

    val flowing: Boolean
        get() = current?.let { it.frames > 0 && SystemClock.elapsedRealtime() - it.lastFrameAt < 2000 } ?: false

    /* ---------------------------------------------------------------- */
    /* Every frame                                                       */
    /* ---------------------------------------------------------------- */

    private val lock = Any()
    private var core: Core? = null
    private var graphicsErrors = 0
    @Volatile private var lastNeeded = 0L

    private class Core(val gl: GlCore, val painter: Painter)

    private fun painter(): Painter? = synchronized(lock) { core?.painter }

    /** Must be called with [lock]. */
    private fun core(): Core = core ?: GlCore(sharedContext()).let { gl ->
        Core(gl, Painter(context, gl, loader)).also {
            core = it
            it.painter.prepare(applied.background)
        }
    }

    private fun process(tap: Tap, frame: VideoFrame): VideoFrame {
        val fx = if (tap.trial) EffectParams.OFF else applied
        if (tap !== current) return untouched(tap, frame)
        val look = preview
        if (!fx.any && look == null) return untouched(tap, frame)
        pictureW = frame.rotatedWidth
        pictureH = frame.rotatedHeight
        if (!ticking) wake()
        synchronized(lock) {
            if (tap !== current) return untouched(tap, frame)
            val draft = look?.takeIf { !it.untouched && it.params.any }
            if (!fx.any && draft == null) {
                look?.show(frame)
                return untouched(tap, frame)
            }
            lastNeeded = SystemClock.elapsedRealtime()
            val out = try {
                if (graphicsErrors >= MAX_GRAPHICS_ERRORS) null
                else {
                    val c = core()
                    val started = System.nanoTime()
                    worked = false
                    val made = c.gl.run { draw(c, tap, frame, fx, draft) }
                    // A picture sent once more takes no time, and says nothing about the phone.
                    if (worked) frameMs = ease(frameMs, (System.nanoTime() - started) / 1e6f)
                    graphicsErrors = 0
                    made
                }
            } catch (e: Throwable) {
                // Throwable: out of memory must cost the effects, not the meeting.
                Log.e(TAG, "drawing failed", e)
                graphicsErrors++
                dropCore()
                null
            }
            if (look != null && draft == null) look.show(frame)
            if (!fx.any) return untouched(tap, frame)
            if (out != null) return give(tap, out)
            return if (fx.person) give(tap, plain(frame)) else frame
        }
    }

    /** The frame as it came, unless a background is chosen: then nothing that shows the room. */
    private fun untouched(tap: Tap, frame: VideoFrame): VideoFrame {
        if (applied.person || !told) return give(tap, plain(frame))
        tap.ready = true
        return frame
    }

    /**
     * WebRTC takes its own hold on a frame it is given and nobody lets go
     * of ours, so the last one is kept and released when the next is ready.
     */
    private fun give(tap: Tap, frame: VideoFrame): VideoFrame {
        tap.held?.release()
        tap.held = frame
        return frame
    }

    private var plainBuffer: JavaI420Buffer? = null

    /** A dark frame made without the GPU, for when the GPU is what failed. */
    private fun plain(frame: VideoFrame): VideoFrame = synchronized(plainLock) {
        val w = frame.buffer.width
        val h = frame.buffer.height
        val b = plainBuffer?.takeIf { it.width == w && it.height == h } ?: JavaI420Buffer.allocate(w, h).also {
            fun fill(plane: ByteBuffer, v: Int) {
                for (i in 0 until plane.capacity()) plane.put(i, v.toByte())
            }
            fill(it.dataY, 46)
            fill(it.dataU, 133)
            fill(it.dataV, 122)
            plainBuffer?.release()
            plainBuffer = it
        }
        b.retain()
        VideoFrame(b, frame.rotation, frame.timestampNs)
    }

    private val plainLock = Any()

    /* ---------------------------------------------------------------- */
    /* Pictures and what was found in them                               */
    /* ---------------------------------------------------------------- */

    /** A picture being looked at. Only the drawing thread touches [pic]. */
    private class Job(val id: Long, val pic: Tex, val shape: Geometry, val at: Long) {
        @Volatile var person: Finding<PersonMask> = Finding.skipped()
        @Volatile var face: Finding<FloatArray> = Finding.skipped()
        val done get() = person.done && face.done
        /** What the finders read. Its own: the next picture is made while they do. */
        var forPerson: Bitmap? = null
        var forFace: Bitmap? = null
    }

    private class Finding<T>(val done: Boolean, val value: T?, val asked: Boolean, val failed: Boolean) {
        companion object {
            fun <T> skipped() = Finding<T>(true, null, asked = false, failed = false)
            fun <T> waiting() = Finding<T>(false, null, asked = true, failed = false)
        }
    }

    /** The camera's own size and rotation for a picture. */
    private class Geometry(val w: Int, val h: Int, val rotation: Int)

    /** A picture that has been looked at, with the mask cut from it. */
    private class Shot(val id: Long, val pic: Tex, val shape: Geometry, val at: Long, val masked: Boolean)

    /**
     * Oldest first, and shown in that order, one for each camera picture. Two,
     * so that a finder needing nearly as long as the camera takes between
     * pictures does not lose one each time it is a moment late.
     */
    private val jobs = ArrayDeque<Job>()
    private var shot: Shot? = null
    private var mask = 0
    private var lastMask: IntArray? = null
    private var lastMaskAt = 0L
    private val people = People()
    /** The faces last seen anywhere in the picture, and when. */
    private class Who(val faces: List<FaceAt>, val at: Long)
    @Volatile private var who: Who? = null
    /** When the finder of those was last asked; 0 once it has answered. */
    @Volatile private var whoAskedAt = 0L
    private var lastWhoAt = 0L
    private var face: FaceShape? = null
    private var faceSeen = false
    private var faceShown = 0f
    private var lastDrawAt = 0L
    private var lastJobAt = 0L
    private var lastFaceAt = 0L
    private var ids = 0L
    private var worked = false

    /** Milliseconds, for what depends on the pace of the camera. Tests step it by hand. */
    internal var pace: () -> Long = SystemClock::elapsedRealtime
    /** Pictures the finders are done with, to be used again. */
    private val personSpare = ArrayDeque<Bitmap>()
    private val faceSpare = ArrayDeque<Bitmap>()
    private val sent = Drawn()
    private val shown = Drawn()

    /** The last picture drawn for someone, so an unchanged one is not drawn again. */
    private class Drawn {
        var key: Any? = null
        var buffer: VideoFrame.Buffer? = null
        var rotation = 0
        var at = 0L
        fun clear() {
            buffer?.release()
            buffer = null
            key = null
        }
    }

    private data class Key(val shot: Long, val fx: EffectParams, val q: QualityParams, val face: Int, val safe: Boolean, val w: Int, val h: Int, val image: Boolean)

    private fun forgetPictures() {
        val c = core
        sent.clear()
        shown.clear()
        val left = jobs.map { it.pic }
        val s = shot
        jobs.clear()
        shot = null
        lastMask = null
        people.reset()
        who = null
        // What is still being looked at is from before.
        whoAskedAt = 0L
        face = null
        faceSeen = false
        faceShown = 0f
        personSpare.clear()
        faceSpare.clear()
        if (c != null && (left.isNotEmpty() || s != null)) runCatching {
            c.gl.run {
                left.forEach { c.gl.release(it) }
                c.gl.release(s?.pic)
            }
        }
    }

    /** On the drawing thread. Null when [fx] wants nothing drawn. */
    private fun draw(c: Core, tap: Tap, frame: VideoFrame, fx: EffectParams, draft: Preview?): VideoFrame? {
        val now = pace()
        val q = quality
        val wantPerson = fx.person || draft?.params?.person == true
        val wantFace = fx.face || draft?.params?.face == true
        takeFindings(c, now)
        // While a model is still opening, waiting for it says nothing about the phone.
        val ready = (!wantPerson || personWorker.answered) && (!wantFace || faceWorker.answered)
        val room = jobs.size < if (ready && q.pictureEveryMs == 0L) 2 else 1
        if (ready) missed.picture(frame.timestampNs, busy = !room)
        if (!wantFace) {
            face = null
            faceSeen = false
        }

        var live: Tex? = null
        val geometry = Geometry(frame.buffer.width, frame.buffer.height, frame.rotation)
        // Every picture sent with a background has its own outline. In power
        // saving there are fewer pictures, timed from when the last began:
        // from when it was finished there would be fewer still.
        val every = when {
            q.pictureEveryMs > 0 -> q.pictureEveryMs
            wantPerson -> 0L
            else -> q.faceEveryMs - SLACK_MS
        }
        val lookNow = (wantPerson && personWorker.usable) || (wantFace && faceWorker.usable)
        if (room && lookNow && now - lastJobAt >= every) {
            lastJobAt = now
            worked = true
            val pic = c.painter.picture(frame, q.maxHeight)
            val j = Job(++ids, pic, geometry, now)
            if (wantPerson && personWorker.usable) {
                val b = c.painter.small(pic, 256, if (pic.w > pic.h) 144 else 256, personSpare.removeLastOrNull())
                j.forPerson = b
                j.person = Finding.waiting()
                personWorker.submit { finder, time -> finder.find(b, time) }.onResult { value, failed ->
                    j.person = Finding(true, value, asked = true, failed = failed)
                }
            }
            if (wantFace && faceWorker.usable && (face == null || !wantPerson || now - lastFaceAt >= q.faceEveryMs - SLACK_MS)) {
                lastFaceAt = now
                val long = if (q.fullSkin) 480 else 320
                val k = minOf(1f, long.toFloat() / maxOf(pic.w, pic.h))
                val b = c.painter.small(pic, maxOf(2, (pic.w * k).toInt()), maxOf(2, (pic.h * k).toInt()), faceSpare.removeLastOrNull())
                j.forFace = b
                j.face = Finding.waiting()
                faceWorker.submit { finder, time -> finder.find(b, time) }.onResult { value, failed ->
                    j.face = Finding(true, value, asked = true, failed = failed)
                }
            }
            if (wantPerson) lookForWho(c, pic, now)
            jobs += j
        }

        val passed = if (lastDrawAt == 0L) 0L else now - lastDrawAt
        lastDrawAt = now
        faceShown = if (faceSeen) (faceShown + passed / FADE_IN_MS).coerceAtMost(1f)
        else (faceShown - passed / FADE_OUT_MS).coerceAtLeast(0f)
        if (faceShown == 0f && !faceSeen) face = null

        val liveSize by lazy { c.painter.size(frame, q.maxHeight) }
        fun compose(want: EffectParams, into: Drawn, back: Boolean): VideoFrame {
            val s = shot
            val age = if (s == null) Long.MAX_VALUE else now - s.at
            val good = s != null && s.masked && age <= STALE_PERSON_MS
            val useShot = if (want.person) good else want.face && s != null && age <= STALE_FACE_MS
            val safe = want.person && !good
            val recent = into.buffer != null && now - into.at < q.pictureEveryMs
            val key = Key(
                if (useShot) s!!.id else if (safe) -1 else -2 - (if (recent) into.at else now),
                want, q, if (want.face) (faceShown * 32).toInt() else 0, safe,
                if (safe) geometry.w else 0, if (safe) geometry.h + geometry.rotation else 0,
                c.painter.hasImage(want.background),
            )
            val g = if (useShot) s!!.shape else geometry
            if (into.key != key || into.buffer == null || (want.animated && !safe && !recent)) {
                worked = true
                val seconds = (now % 3_600_000L) / 1000.0
                val made = when {
                    safe -> liveSize.let { c.painter.backgroundAlone(want.background, it.first, it.second) }
                    useShot -> c.painter.paint(s!!.pic, if (want.person) mask else 0, face, if (want.face) faceShown else 0f, want, q, seconds)
                    else -> {
                        val pic = live ?: c.painter.picture(frame, q.maxHeight).also { live = it }
                        c.painter.paint(pic, 0, null, 0f, want, q, seconds)
                    }
                }
                into.clear()
                into.buffer = c.gl.buffer(if (back) c.painter.turnBack(made, g.w, g.h, g.rotation) else made)
                into.rotation = if (back) g.rotation else 0
                into.key = key
                into.at = now
            }
            // Nobody should see the face bare for the first moment either.
            val faceDone = !want.face || useShot || !faceWorker.usable
            if (back && (!want.person || good) && faceDone && c.painter.settled(want.background)) tap.ready = true
            val b = into.buffer!!
            b.retain()
            return VideoFrame(b, into.rotation, frame.timestampNs)
        }

        val out = if (fx.any) compose(fx, sent, back = true) else null
        if (draft != null) {
            val mine = if (draft.params == fx) null else compose(draft.params, shown, back = false)
            finish()
            draft.show(mine ?: out!!)
            mine?.release()
        } else {
            shown.clear()
            finish()
        }
        c.gl.release(live)
        return out
    }

    /** Twice a second while there is something which only a face tells from a person. No picture waits for it. */
    private fun lookForWho(c: Core, pic: Tex, now: Long) {
        if (whoAskedAt != 0L) {
            if (now - whoAskedAt < if (whoWorker.answered) STALL_MS else OPENING_MS) return
            whoWorker.stuck(now)
            whoAskedAt = 0L
        }
        if (!people.asking || !whoWorker.usable || now - lastWhoAt < WHO_EVERY_MS) return
        lastWhoAt = now
        whoAskedAt = now
        val k = minOf(1f, 480f / maxOf(pic.w, pic.h))
        val b = c.painter.small(pic, maxOf(2, (pic.w * k).toInt()), maxOf(2, (pic.h * k).toInt()), null)
        whoWorker.submit { finder, _ -> finder.find(b) }.onResult { value, _ ->
            // Not an answer to a question long given up.
            if (whoAskedAt == now) {
                if (value != null) who = Who(value, now)
                whoAskedAt = 0L
            }
        }
    }

    /** Other contexts read what was drawn next; it must be complete by then. */
    private fun finish() = GLES20.glFinish()

    /** Takes in what the finders made of the oldest picture they have. */
    private fun takeFindings(c: Core, now: Long) {
        val j = jobs.firstOrNull() ?: return
        if (!j.done) {
            val opening = (!j.person.done && !personWorker.answered) || (!j.face.done && !faceWorker.answered)
            val limit = if (opening) OPENING_MS else STALL_MS
            if (now - j.at < limit) return
            if (!j.person.done) personWorker.stuck(now)
            if (!j.face.done) faceWorker.stuck(now)
            // The one behind it waits for the same finder. What they were
            // given is not used again: they may still be reading it.
            jobs.forEach { c.gl.release(it.pic) }
            jobs.clear()
            return
        }
        jobs.removeFirst()
        j.forPerson?.let(personSpare::addLast)
        j.forFace?.let(faceSpare::addLast)
        analysisMs = ease(analysisMs, maxOf(personWorker.lastMs.takeIf { j.person.asked } ?: 0f, faceWorker.lastMs.takeIf { j.face.asked } ?: 0f))

        var masked = false
        if (j.person.asked) {
            val found = j.person.value?.takeIf(::usable)
            if (found == null && applied.person) {
                // Keep the last good picture for as long as it is recent;
                // this one cannot be shown to anybody.
                c.gl.release(j.pic)
                return
            }
            if (found != null) {
                mask = c.gl.uploadMask(mask, found.w, found.h, tidy(found, j.at))
                masked = true
            }
        }
        if (j.face.asked && !j.face.failed) {
            val points = j.face.value
            faceSeen = points != null
            if (points != null) {
                val next = FaceShape(points, j.pic.w.toFloat() / j.pic.h)
                face = face?.easeTo(next) ?: next
            }
        } else if (j.face.failed) {
            faceSeen = false
        }
        shot?.let { c.gl.release(it.pic) }
        shot = Shot(j.id, j.pic, j.shape, j.at, masked)
    }

    /** A mask that says everything is the person hides nothing: not a mask. */
    private fun usable(m: PersonMask): Boolean {
        if (m.w <= 0 || m.h <= 0 || m.values.size != m.w * m.h) return false
        var sum = 0.0
        for (v in m.values) {
            if (v.isNaN()) return false
            sum += v
        }
        return sum / m.values.size <= EVERYTHING
    }

    /** Only people left in it and the edge steadied, for the picture taken at [at]. */
    private fun tidy(m: PersonMask, at: Long): ByteArray {
        val next = IntArray(m.values.size) { (m.values[it].coerceIn(0f, 1f) * 255f + 0.5f).toInt() }
        // Without a finder nobody can be told from a thing, and all stay.
        val faces = if (!whoWorker.usable) null else who?.takeIf { at - it.at < WHO_KEEP_MS }?.faces.orEmpty()
        people.keep(next, m.w, m.h, faces, at.toDouble())
        lastMask?.takeIf { at - lastMaskAt < 200 }?.let { Outline.steady(next, it) }
        lastMask = next
        lastMaskAt = at
        return ByteArray(next.size) { next[it].toByte() }
    }

    /* ---------------------------------------------------------------- */
    /* The finders, each on its own thread                               */
    /* ---------------------------------------------------------------- */

    private class Worker<F : Any, R>(
        private val name: String,
        private val open: () -> F,
        private val shut: (F) -> Unit,
    ) {
        @Volatile var failure: String? = null
            private set
        @Volatile var opened = false
            private set
        @Volatile var answered = false
            private set
        @Volatile var lastMs = 0f
            private set
        val usable get() = failure == null
        val active get() = thread != null

        private var thread: ExecutorService? = null
        private var slot = Slot<F>()

        /** One opening of the model. A reset starts a new one, so a late answer from the old cannot touch it. */
        private class Slot<F> {
            var finder: F? = null
            var errors = 0
            var lastTime = 0L
        }

        class Result<R> {
            internal var tell: (R?, Boolean) -> Unit = { _, _ -> }
            internal lateinit var run: () -> Unit
            fun onResult(tell: (R?, Boolean) -> Unit) {
                this.tell = tell
                run()
            }
        }

        @Synchronized
        fun submit(work: (F, Long) -> R?): Result<R> {
            val on = thread ?: Executors.newSingleThreadExecutor { Thread(it, name) }.also { thread = it }
            val mine = slot
            val result = Result<R>()
            result.run = {
                on.execute {
                    var value: R? = null
                    var failed = false
                    try {
                        val f = mine.finder ?: open().also { mine.finder = it }
                        if (mine === slot) opened = true
                        mine.lastTime = maxOf(mine.lastTime + 1, SystemClock.uptimeMillis())
                        val t = System.nanoTime()
                        value = work(f, mine.lastTime)
                        lastMs = (System.nanoTime() - t) / 1e6f
                        mine.errors = 0
                        if (mine === slot) answered = true
                    } catch (e: Throwable) {
                        // Throwable: a phone the library does not support
                        // fails with an UnsatisfiedLinkError.
                        Log.w(TAG, "$name: $e")
                        failed = true
                        mine.errors++
                        if (mine.finder == null || mine.errors >= MISSES) synchronized(this) {
                            if (mine === slot) failure = if (mine.finder == null) "load" else "error"
                        }
                    }
                    result.tell(value, failed)
                }
            }
            return result
        }

        private var stuckAt = 0L

        /**
         * It stopped answering: usually a phone busy with something else, so
         * it is started afresh once before giving up. A protected background
         * stays covered meanwhile.
         */
        @Synchronized
        fun stuck(now: Long) {
            if (stuckAt != 0L && now - stuckAt < STUCK_AGAIN_MS) {
                failure = "stalled"
            } else {
                Log.w(TAG, "$name stopped answering: starting it again")
                reset()
                stuckAt = now
            }
        }

        /** Ends the thread and frees the model; the next [submit] opens it anew. */
        @Synchronized
        fun reset() {
            val last = slot
            slot = Slot()
            failure = null
            opened = false
            answered = false
            stuckAt = 0L
            val old = thread ?: return
            thread = null
            old.execute { last.finder?.let { runCatching { shut(it) } } }
            old.shutdown()
        }
    }

    private val personWorker = Worker<PersonFinder, PersonMask>("neo-effects-person", finders::person, PersonFinder::close)
    private val faceWorker = Worker<FaceFinder, FloatArray>("neo-effects-face", finders::face, FaceFinder::close)
    private val whoWorker = Worker<WhoFinder, List<FaceAt>>("neo-effects-who", finders::who, WhoFinder::close)

    fun retry() {
        synchronized(lock) {
            personWorker.reset()
            faceWorker.reset()
            letGoOfWho()
            forgetPictures()
            graphicsErrors = 0
            core?.painter?.forgetBroken()
            core?.painter?.prepare(applied.background)
        }
        wake()
    }

    /* ---------------------------------------------------------------- */
    /* What is going on, and letting go when nothing is                  */
    /* ---------------------------------------------------------------- */

    /** Told about twice a second while effects run. Any thread. */
    @Volatile var onStatus: ((Map<String, Any?>) -> Unit)? = null

    private var frameMs = 0f
    private var analysisMs = 0f
    private val missed = Missed()
    private var pictureW = 0
    private var pictureH = 0

    private var ticks = 0

    private fun ease(old: Float, new: Float) = if (old == 0f) new else old + (new - old) * 0.12f

    private val loader = Executors.newSingleThreadExecutor { Thread(it, "neo-effects-load").apply { isDaemon = true } }
    private val clock: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { Thread(it, "neo-effects-clock").apply { isDaemon = true } }
    @Volatile private var ticking = false

    private fun wake() {
        synchronized(clock) {
            if (ticking || clock.isShutdown) return
            ticking = true
            clock.schedule(::tick, 60, TimeUnit.MILLISECONDS)
        }
    }

    private fun tick() {
        val now = SystemClock.elapsedRealtime()
        val s = status()
        onStatus?.invoke(s)
        // Every ten seconds or so while something runs.
        if (flowing && frameMs > 0f && ++ticks % 20 == 0) Log.i(TAG, speed())
        // A camera that is off is not waited for: its next frame wakes this.
        val wanted = (applied.any || preview != null) && (current?.let { now - it.lastFrameAt < IDLE_MS } ?: false)
        synchronized(clock) {
            if (!wanted && core == null && taps.all { it.held == null } && !personWorker.active && !faceWorker.active && !whoWorker.active) {
                ticking = false
                return
            }
            if (!clock.isShutdown) clock.schedule(::tick, 500, TimeUnit.MILLISECONDS)
        }
        letGoOfStopped(now)
        // A camera that is off, or everything switched off: give the memory
        // back, but not in the moment between two cameras.
        if (now - lastNeeded > IDLE_MS) release()
        // Nothing beside the person for a while: nobody to tell from a thing.
        synchronized(lock) {
            if (whoWorker.active && whoWorker.usable && whoAskedAt == 0L && pace() - lastWhoAt > IDLE_MS) letGoOfWho()
        }
    }

    private fun letGoOfWho() {
        whoWorker.reset()
        whoAskedAt = 0L
        lastWhoAt = 0L
    }

    private fun speed() = "drawing %.0f ms, finding %.0f ms, camera every %.0f ms, missed %.0f%%"
        .format(java.util.Locale.ROOT, frameMs, analysisMs, missed.cameraMs, missed.share * 100)

    fun status(): Map<String, Any?> {
        val fx = applied
        val d = preview?.params
        val wantPerson = fx.person || d?.person == true
        val wantFace = fx.face || d?.face == true
        val broken = synchronized(lock) {
            core?.painter?.let { it.isBroken(fx.background) || (d != null && it.isBroken(d.background)) } ?: false
        }
        return mapOf(
            "attached" to (current != null),
            "flowing" to flowing,
            "protected" to fx.person,
            "person" to when {
                !wantPerson -> "off"
                graphicsErrors >= MAX_GRAPHICS_ERRORS -> "failed"
                personWorker.failure != null -> "failed"
                personWorker.opened -> "on"
                else -> "starting"
            },
            "face" to when {
                !wantFace -> "off"
                faceWorker.failure != null -> "failed"
                !faceWorker.opened -> "starting"
                faceSeen -> "on"
                else -> "none"
            },
            "reason" to (if (graphicsErrors >= MAX_GRAPHICS_ERRORS) "graphics" else personWorker.failure ?: faceWorker.failure),
            "backgroundBroken" to broken,
            "frameMs" to frameMs.toDouble(),
            "analysisMs" to analysisMs.toDouble(),
            "missed" to missed.share.toDouble(),
            "width" to pictureW,
            "height" to pictureH,
        )
    }

    /** Must be called with [lock]. */
    private fun dropCore() {
        val c = core ?: return
        forgetPictures()
        core = null
        val old = mask
        mask = 0
        c.gl.close {
            c.gl.deleteTexture(old)
            c.painter.release()
        }
    }

    /** Frees the models, the GPU and their threads. Effects start again by themselves when next needed. */
    fun release() {
        synchronized(lock) {
            letGoOfStopped(SystemClock.elapsedRealtime())
            dropCore()
            personWorker.reset()
            faceWorker.reset()
            letGoOfWho()
            frameMs = 0f
            analysisMs = 0f
            missed.clear()
        }
    }

    /** For the leak check. */
    val resting: Boolean get() = synchronized(lock) { core == null && !personWorker.active && !faceWorker.active && !whoWorker.active }

    fun shutdown() {
        preview = null
        synchronized(lock) { current = null }
        release()
        synchronized(clock) { clock.shutdownNow() }
        loader.shutdown()
        onStatus = null
    }

    private companion object {
        const val TAG = "NeoEffects"
        const val MAX_GRAPHICS_ERRORS = 3
        /** Camera frames do not arrive on the dot. */
        const val SLACK_MS = 15
        /** How long a cut-out picture may stand in for a late one. */
        const val STALE_PERSON_MS = 2000L
        /** Long enough that a slow phone's makeup does not come and go. */
        const val STALE_FACE_MS = 1200L
        /** How often to look for who is there, and how long the answer holds. */
        const val WHO_EVERY_MS = 500L
        const val WHO_KEEP_MS = 1200L
        /** One answer taking this long means it is stuck, not slow. */
        const val STALL_MS = 6000L
        /** The first one also reads the model and sets the library up. */
        const val OPENING_MS = 20_000L
        /** Stuck again this soon after being started afresh, and it has failed. */
        const val STUCK_AGAIN_MS = 60_000L
        /** This many errors in a row, and it has failed. */
        const val MISSES = 5
        const val FADE_IN_MS = 120f
        const val FADE_OUT_MS = 180f
        const val EVERYTHING = 0.985
        const val IDLE_MS = 15_000L
    }
}
