package app.neoconference.effects

import android.graphics.Bitmap
import android.graphics.Matrix
import android.opengl.GLES20
import android.opengl.GLUtils
import android.os.Handler
import android.os.HandlerThread
import org.webrtc.EglBase
import org.webrtc.GlRectDrawer
import org.webrtc.TextureBufferImpl
import org.webrtc.ThreadUtils
import org.webrtc.VideoFrame
import org.webrtc.VideoFrameDrawer
import org.webrtc.YuvConverter
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentLinkedQueue

/** A texture that can also be drawn into. Row 0 is the bottom of the picture. */
internal class Tex(val id: Int, val fbo: Int, val w: Int, val h: Int)

internal fun floatBuffer(values: FloatArray): FloatBuffer =
    ByteBuffer.allocateDirect(values.size * 4).order(ByteOrder.nativeOrder()).asFloatBuffer().apply {
        put(values)
        position(0)
    }

/** One shader program, with its uniforms looked up once each. */
internal class Program(vertex: String, fragment: String) {
    val id: Int = GLES20.glCreateProgram()
    private val places = HashMap<String, Int>()

    init {
        val v = compile(GLES20.GL_VERTEX_SHADER, vertex)
        val f = compile(GLES20.GL_FRAGMENT_SHADER, fragment)
        GLES20.glAttachShader(id, v)
        GLES20.glAttachShader(id, f)
        GLES20.glLinkProgram(id)
        val ok = IntArray(1)
        GLES20.glGetProgramiv(id, GLES20.GL_LINK_STATUS, ok, 0)
        check(ok[0] != 0) { "shader link: ${GLES20.glGetProgramInfoLog(id)}" }
        GLES20.glDeleteShader(v)
        GLES20.glDeleteShader(f)
    }

    private fun compile(type: Int, source: String): Int {
        val s = GLES20.glCreateShader(type)
        GLES20.glShaderSource(s, source)
        GLES20.glCompileShader(s)
        val ok = IntArray(1)
        GLES20.glGetShaderiv(s, GLES20.GL_COMPILE_STATUS, ok, 0)
        check(ok[0] != 0) { "shader compile: ${GLES20.glGetShaderInfoLog(s)}" }
        return s
    }

    fun use() = GLES20.glUseProgram(id)

    private fun place(name: String) = places.getOrPut(name) { GLES20.glGetUniformLocation(id, name) }

    fun set(name: String, x: Float) = GLES20.glUniform1f(place(name), x)
    fun set(name: String, x: Float, y: Float) = GLES20.glUniform2f(place(name), x, y)
    fun set(name: String, x: Float, y: Float, z: Float) = GLES20.glUniform3f(place(name), x, y, z)
    fun set(name: String, x: Float, y: Float, z: Float, w: Float) = GLES20.glUniform4f(place(name), x, y, z, w)
    fun set4v(name: String, values: FloatArray) = GLES20.glUniform4fv(place(name), values.size / 4, values, 0)

    /** A colour with an amount beside it: how every shade is handed over. */
    fun tint(name: String, t: EffectParams.Tint) = set(
        name,
        ((t.color shr 16) and 0xFF) / 255f,
        ((t.color shr 8) and 0xFF) / 255f,
        (t.color and 0xFF) / 255f,
        t.amount,
    )

    fun texture(name: String, unit: Int, texture: Int) {
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0 + unit)
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, texture)
        GLES20.glUniform1i(place(name), unit)
    }

    fun attribute(name: String) = GLES20.glGetAttribLocation(id, name)

    fun delete() = GLES20.glDeleteProgram(id)
}

/**
 * The one thread that draws, its GL context and its pool of textures.
 *
 * Its context shares textures with WebRTC's, so a camera picture arrives and
 * a finished one leaves without being copied through memory.
 *
 * Frames handed out are still being read by the encoder or a view when this
 * is closed, and WebRTC may ask this thread to convert one. So closing waits
 * for the last of them to come back before the context and thread go.
 */
internal class GlCore(shared: EglBase.Context?) {
    private val thread = HandlerThread("neo-effects-gl").apply { start() }
    private val handler = Handler(thread.looper)
    private lateinit var egl: EglBase
    private lateinit var yuv: YuvConverter
    lateinit var rect: GlRectDrawer
        private set
    lateinit var frames: VideoFrameDrawer
        private set

    private val free = ArrayList<Tex>()
    private val returned = ConcurrentLinkedQueue<Tex>()
    private var out = 0
    private var closing = false
    private var onClosing: (() -> Unit)? = null

    /** Textures alive, for the leak check. */
    @Volatile var alive = 0
        private set

    init {
        try {
            run {
                egl = EglBase.create(shared, EglBase.CONFIG_PIXEL_BUFFER)
                egl.createDummyPbufferSurface()
                egl.makeCurrent()
                yuv = YuvConverter()
                rect = GlRectDrawer()
                frames = VideoFrameDrawer()
                GLES20.glPixelStorei(GLES20.GL_UNPACK_ALIGNMENT, 1)
                GLES20.glPixelStorei(GLES20.GL_PACK_ALIGNMENT, 1)
            }
        } catch (e: RuntimeException) {
            thread.quitSafely()
            throw e
        }
    }

    /** Runs [block] on the drawing thread and waits for it. */
    fun <T> run(block: () -> T): T = ThreadUtils.invokeAtFrontUninterruptibly(handler, Callable { block() })

    fun acquire(w: Int, h: Int): Tex {
        reclaim()
        val i = free.indexOfLast { it.w == w && it.h == h }
        if (i >= 0) return free.removeAt(i)
        // A new size (the camera turned, another quality): the old ones are
        // only memory now.
        if (free.size > 14) free.subList(0, free.size - 14).also { old -> old.forEach(::delete) }.clear()
        return create(w, h)
    }

    fun release(t: Tex?) {
        if (t == null) return
        if (closing) delete(t) else free.add(t)
    }

    private fun reclaim() {
        while (true) {
            val t = returned.poll() ?: break
            out--
            release(t)
        }
    }

    private fun create(w: Int, h: Int): Tex {
        val ids = IntArray(1)
        GLES20.glGenTextures(1, ids, 0)
        val id = ids[0]
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, id)
        clampLinear()
        GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_RGBA, w, h, 0, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, null)
        GLES20.glGenFramebuffers(1, ids, 0)
        GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, ids[0])
        GLES20.glFramebufferTexture2D(GLES20.GL_FRAMEBUFFER, GLES20.GL_COLOR_ATTACHMENT0, GLES20.GL_TEXTURE_2D, id, 0)
        val status = GLES20.glCheckFramebufferStatus(GLES20.GL_FRAMEBUFFER)
        check(status == GLES20.GL_FRAMEBUFFER_COMPLETE) { "framebuffer ${w}x$h: $status" }
        alive++
        return Tex(id, ids[0], w, h)
    }

    private fun delete(t: Tex) {
        GLES20.glDeleteFramebuffers(1, intArrayOf(t.fbo), 0)
        GLES20.glDeleteTextures(1, intArrayOf(t.id), 0)
        alive--
    }

    private fun clampLinear() {
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
    }

    /** Uploads [bitmap] the right way up for this file's textures. */
    fun upload(bitmap: Bitmap): Int {
        val flip = Matrix().apply { preScale(1f, -1f) }
        val upright = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, flip, false)
        val ids = IntArray(1)
        GLES20.glGenTextures(1, ids, 0)
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, ids[0])
        clampLinear()
        GLUtils.texImage2D(GLES20.GL_TEXTURE_2D, 0, upright, 0)
        if (upright !== bitmap) upright.recycle()
        alive++
        return ids[0]
    }

    /** A new or refreshed one-channel texture; rows come top first and are turned over. */
    fun uploadMask(existing: Int, w: Int, h: Int, topDown: ByteArray): Int {
        val ids = intArrayOf(existing)
        if (existing == 0) {
            GLES20.glGenTextures(1, ids, 0)
            alive++
        }
        val buf = ByteBuffer.allocateDirect(w * h)
        for (y in h - 1 downTo 0) buf.put(topDown, y * w, w)
        buf.position(0)
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, ids[0])
        clampLinear()
        GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_LUMINANCE, w, h, 0, GLES20.GL_LUMINANCE, GLES20.GL_UNSIGNED_BYTE, buf)
        return ids[0]
    }

    fun deleteTexture(id: Int) {
        if (id == 0) return
        GLES20.glDeleteTextures(1, intArrayOf(id), 0)
        alive--
    }

    fun into(t: Tex) {
        GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, t.fbo)
        GLES20.glViewport(0, 0, t.w, t.h)
        GLES20.glDisable(GLES20.GL_BLEND)
    }

    private val quad = floatBuffer(floatArrayOf(-1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f))

    /** Covers the whole target with the program in use. */
    fun fill(p: Program) {
        val a = p.attribute("aPos")
        GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, 0)
        GLES20.glEnableVertexAttribArray(a)
        GLES20.glVertexAttribPointer(a, 2, GLES20.GL_FLOAT, false, 0, quad)
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
        GLES20.glDisableVertexAttribArray(a)
    }

    /** Gives [t] away as a video buffer; it returns to the pool when WebRTC lets go of it. */
    fun buffer(t: Tex): VideoFrame.TextureBuffer {
        out++
        return TextureBufferImpl(
            t.w, t.h, VideoFrame.TextureBuffer.Type.RGB, t.id, Matrix(), handler, yuv,
            Runnable {
                returned.add(t)
                handler.post(::afterReturn)
            },
        )
    }

    private fun afterReturn() {
        reclaim()
        if (closing && out == 0) finish()
    }

    /** Frees everything as soon as no frame of ours is in use. [first] runs on the drawing thread. */
    fun close(first: () -> Unit) {
        handler.post {
            if (closing) return@post
            onClosing = first
            onClosing?.invoke()
            closing = true
            free.forEach(::delete)
            free.clear()
            reclaim()
            if (out == 0) finish()
        }
    }

    private var finished = false

    private fun finish() {
        if (finished) return
        finished = true
        runCatching {
            yuv.release()
            rect.release()
            frames.release()
            egl.release()
        }
        thread.quitSafely()
    }

    /** For the leak check: the thread has ended. */
    val ended: Boolean get() = !thread.isAlive
}
