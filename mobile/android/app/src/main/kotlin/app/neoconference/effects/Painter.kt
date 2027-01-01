package app.neoconference.effects

import android.content.Context
import android.graphics.Bitmap
import android.opengl.GLES20
import android.util.Log
import org.webrtc.VideoFrame
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executor

/**
 * Draws one picture with everything asked for, in one fixed order:
 * touch up, makeup, background, colour look, lenses.
 *
 * Every call must be on the [gl] thread, except [prepare].
 */
internal class Painter(private val context: Context, private val gl: GlCore, private val loader: Executor) {
    private val copy by lazy { Program(Shaders.VERTEX, Shaders.COPY) }
    private val soften by lazy { Program(Shaders.VERTEX, Shaders.SOFTEN) }
    private val blur by lazy { Program(Shaders.VERTEX, Shaders.BLUR) }
    private val roomOnly by lazy { Program(Shaders.VERTEX, Shaders.ROOM_ONLY) }
    private val fitMask by lazy { Program(Shaders.VERTEX, Shaders.FIT_MASK) }
    private val region by lazy { Program(Shaders.REGION_VERTEX, Shaders.REGION) }
    private val face by lazy { Program(Shaders.VERTEX, Shaders.FACE) }
    private val compose by lazy { Program(Shaders.VERTEX, Shaders.COMPOSE) }
    private val alone by lazy { Program(Shaders.VERTEX, Shaders.BACKGROUND_ONLY) }
    private val sprite by lazy { Program(Shaders.SPRITE_VERTEX, Shaders.SPRITE) }

    /* ---------------------------------------------------------------- */
    /* Pictures loaded once                                              */
    /* ---------------------------------------------------------------- */

    private class Image(val texture: Int, val aspect: Float)

    private val lensTextures = HashMap<String, Int>()
    /** Two at most, the longest unused going first: what is sent, and what is being tried out. */
    private val images = LinkedHashMap<BackgroundChoice, Image>(4, 0.75f, true)
    private val decoded = ConcurrentHashMap<BackgroundChoice, Bitmap>()
    private val asked = ConcurrentHashMap.newKeySet<BackgroundChoice>()
    private val broken = ConcurrentHashMap.newKeySet<BackgroundChoice>()

    /** Starts reading the background's picture, off every thread that matters. */
    fun prepare(choice: BackgroundChoice) {
        if (choice !is BackgroundChoice.Preset && choice !is BackgroundChoice.Custom) return
        if (!asked.add(choice)) return
        loader.execute {
            val b = try {
                when (choice) {
                    is BackgroundChoice.Preset -> BackgroundArt.preset(context, choice.key)
                    is BackgroundChoice.Custom -> BackgroundArt.custom(choice.path)
                    else -> null
                }
            } catch (e: Exception) {
                Log.w(TAG, "background picture: $e")
                null
            }
            if (b == null) broken.add(choice) else decoded[choice] = b
        }
    }

    /** The picture could not be read; a plain frame is shown in its place. */
    fun isBroken(choice: BackgroundChoice) = choice in broken

    fun forgetBroken() {
        broken.forEach { asked.remove(it) }
        broken.clear()
    }

    private fun image(choice: BackgroundChoice): Image? {
        images[choice]?.let { return it }
        prepare(choice)
        val b = decoded.remove(choice) ?: return null
        // A background is several megabytes on the GPU.
        if (images.size >= 2) images.entries.first().let {
            gl.deleteTexture(it.value.texture)
            asked.remove(it.key)
            images.remove(it.key)
        }
        val made = Image(gl.upload(b), b.width.toFloat() / b.height)
        b.recycle()
        images[choice] = made
        return made
    }

    /** The picture is here, so it is drawn rather than the plain colour. */
    fun hasImage(choice: BackgroundChoice) = images.containsKey(choice) || decoded.containsKey(choice)

    /** Nothing more is coming for this background. */
    fun settled(choice: BackgroundChoice) =
        (choice !is BackgroundChoice.Preset && choice !is BackgroundChoice.Custom) || hasImage(choice) || isBroken(choice)

    /* ---------------------------------------------------------------- */
    /* In and out                                                        */
    /* ---------------------------------------------------------------- */

    /** The camera's frame, turned upright, no taller than [maxShort] on its short side. */
    fun picture(frame: VideoFrame, maxShort: Int): Tex {
        val (w, h) = size(frame, maxShort)
        val t = gl.acquire(w, h)
        gl.into(t)
        gl.frames.drawFrame(frame, gl.rect, null, 0, 0, t.w, t.h)
        return t
    }

    fun size(frame: VideoFrame, maxShort: Int): Pair<Int, Int> {
        val w = frame.rotatedWidth
        val h = frame.rotatedHeight
        val k = minOf(1f, maxShort.toFloat() / minOf(w, h))
        return even(w * k) to even(h * k)
    }

    private fun even(v: Float) = maxOf(2, (v / 2).toInt() * 2)

    private var pixels: ByteBuffer? = null

    /** A small copy in memory, for finding the person or face in. */
    fun small(pic: Tex, w: Int, h: Int, reuse: Bitmap?): Bitmap {
        val t = gl.acquire(w, h)
        gl.into(t)
        copy.use()
        copy.texture("uTex", 0, pic.id)
        copy.set("uFlip", 1f)
        gl.fill(copy)
        val need = w * h * 4
        val buf = pixels?.takeIf { it.capacity() == need }
            ?: ByteBuffer.allocateDirect(need).order(ByteOrder.nativeOrder()).also { pixels = it }
        buf.position(0)
        GLES20.glReadPixels(0, 0, w, h, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, buf)
        gl.release(t)
        val b = reuse?.takeIf { it.width == w && it.height == h } ?: Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        buf.position(0)
        b.copyPixelsFromBuffer(buf)
        return b
    }

    /**
     * The upright picture put back the way the camera had it, so a frame
     * with effects has the same size and rotation as one without and
     * nothing downstream has to start again.
     */
    fun turnBack(upright: Tex, w: Int, h: Int, rotation: Int): Tex {
        val t = gl.acquire(w, h)
        val buffer = gl.buffer(upright)
        val frame = VideoFrame(buffer, (360 - rotation) % 360, 0)
        gl.into(t)
        gl.frames.drawFrame(frame, gl.rect, null, 0, 0, w, h)
        frame.release()
        return t
    }

    /* ---------------------------------------------------------------- */
    /* The background alone                                              */
    /* ---------------------------------------------------------------- */

    /** Where a picture of [imageAspect] sits in a view of [viewAspect]. */
    private fun fit(p: Program, imageAspect: Float, viewAspect: Float, contain: Boolean) {
        val wide = imageAspect > viewAspect
        var sx = 1f
        var sy = 1f
        if (wide != contain) sx = viewAspect / imageAspect else sy = imageAspect / viewAspect
        p.set("uFit", sx, sy, 0.5f - 0.5f / sx, 0.5f - 0.5f / sy)
    }

    private fun flat(p: Program, color: Int) =
        p.set("uColour", ((color shr 16) and 0xFF) / 255f, ((color shr 8) and 0xFF) / 255f, (color and 0xFF) / 255f)

    /** What goes out while the person cannot be told from the room. Takes no camera picture. */
    fun backgroundAlone(choice: BackgroundChoice, w: Int, h: Int): Tex {
        val img = image(choice)
        val t = gl.acquire(w, h)
        gl.into(t)
        alone.use()
        flat(alone, (choice as? BackgroundChoice.Colour)?.color ?: BackgroundChoice.PLAIN)
        alone.set("uHasBack", if (img != null) 1f else 0f)
        if (img != null) {
            alone.texture("uBack", 0, img.texture)
            fit(alone, img.aspect, w.toFloat() / h, (choice as? BackgroundChoice.Custom)?.contain == true)
        }
        gl.fill(alone)
        return t
    }

    /* ---------------------------------------------------------------- */
    /* Everything                                                        */
    /* ---------------------------------------------------------------- */

    /**
     * [pic] with [fx] applied. [mask] is the texture of the person cut out of
     * this same picture; without one, [fx] must not protect a background
     * (the caller sends [backgroundAlone] instead).
     */
    fun paint(pic: Tex, mask: Int, shape: FaceShape?, shown: Float, fx: EffectParams, q: QualityParams, seconds: Double): Tex {
        check(!fx.person || mask != 0) { "no mask" }
        val aspect = pic.w.toFloat() / pic.h
        val onFace = shape != null && shown > 0f
        val look = if (fx.look) Look.of(fx.lookId) else null

        var skin: Tex? = null
        if (onFace && fx.skinWork) skin = paintFace(pic, shape!!, shown, fx, q, aspect)
        val from = skin ?: pic

        var wide: Tex? = null
        if (fx.glow > 0 || (look?.soft ?: 0f) > 0) wide = widened(from)

        var fitted: Tex? = null
        var room: Tex? = null
        if (fx.person) {
            fitted = gl.acquire(maxOf(2, pic.w / 2), maxOf(2, pic.h / 2))
            gl.into(fitted)
            fitMask.use()
            fitMask.texture("uTex", 0, pic.id)
            fitMask.texture("uMask", 1, mask)
            fitMask.set("uCell", 0.9f / 256f, 0.9f / 256f)
            gl.fill(fitMask)
            (fx.background as? BackgroundChoice.Blur)?.let { room = blurredRoom(pic, mask, it.amount) }
        }

        val t = gl.acquire(pic.w, pic.h)
        // Before binding the target: this may upload a texture.
        val img = if (fx.person) image(fx.background) else null
        gl.into(t)
        val p = compose
        p.use()
        p.texture("uTex", 0, from.id)
        p.texture("uWide", 1, (wide ?: from).id)
        p.texture("uMask", 2, (fitted ?: from).id)
        p.texture("uBack", 3, room?.id ?: img?.texture ?: from.id)
        p.set("uTexel", 1f / pic.w, 1f / pic.h)
        p.set("uExposure", fx.exposure)
        p.set("uTemperature", fx.temperature)
        p.set("uLowLight", fx.lowLight)
        p.set("uGlow", fx.glow)
        p.set("uSharp", fx.sharpness)
        flat(p, (fx.background as? BackgroundChoice.Colour)?.color ?: BackgroundChoice.PLAIN)
        p.set("uMode", if (!fx.person) 0f else if (room != null) 1f else if (img != null) 2f else 3f)
        fit(p, img?.aspect ?: aspect, aspect, (fx.background as? BackgroundChoice.Custom)?.contain == true)
        p.set("uLook", if (look != null) fx.lookAmount else 0f)
        look?.let {
            p.set("uGrade", it.sat, it.contrast, it.vignette, it.soft)
            p.set("uGamma", it.gamma)
            p.set("uGain", it.gain[0], it.gain[1], it.gain[2])
            p.set("uLift", it.lift[0], it.lift[1], it.lift[2])
        }
        gl.fill(p)

        if (shape != null && shown > 0f) {
            for (id in listOf(fx.headLens, fx.faceLens, fx.eyesLens)) {
                if (id != null) LensArt.place(id, shape, aspect)?.let { lens(id, it, shown, t) }
            }
        }
        fx.sceneLens?.let { lens(it, LensArt.scene(it, seconds, aspect), 0.92f, t) }

        gl.release(skin)
        gl.release(wide)
        gl.release(fitted)
        gl.release(room)
        return t
    }

    private fun pass(p: Program, src: Tex, w: Int, h: Int, sx: Float, sy: Float): Tex {
        val t = gl.acquire(w, h)
        gl.into(t)
        p.use()
        p.texture("uTex", 0, src.id)
        p.set("uStep", sx, sy)
        gl.fill(p)
        return t
    }

    private fun widened(pic: Tex): Tex {
        val w = maxOf(2, pic.w / 4)
        val h = maxOf(2, pic.h / 4)
        var t = pass(blur, pic, w, h, 1.4f / w, 0f)
        repeat(3) { i ->
            val n = if (i % 2 == 0) pass(blur, t, w, h, 0f, 1.6f / h) else pass(blur, t, w, h, 1.6f / w, 0f)
            gl.release(t)
            t = n
        }
        return t
    }

    private fun blurredRoom(pic: Tex, mask: Int, amount: Float): Tex {
        val k = minOf(1f, 270f / minOf(pic.w, pic.h))
        var t = gl.acquire(maxOf(2, (pic.w * k).toInt()), maxOf(2, (pic.h * k).toInt()))
        gl.into(t)
        roomOnly.use()
        roomOnly.texture("uTex", 0, pic.id)
        roomOnly.texture("uMask", 1, mask)
        roomOnly.set("uTexel", 1f / pic.w, 1f / pic.h)
        gl.fill(roomOnly)
        val w = maxOf(2, t.w / 2)
        val h = maxOf(2, t.h / 2)
        // The spread is a share of the picture's height, the same as on the
        // web (renderer.ts), so it is as strong at every size. Four passes,
        // each wider than the one before; together they spread 4.056 steps.
        val step1 = (0.01f + amount * 0.075f) * h / 4.056f
        for (wider in floatArrayOf(0.4f, 0.8f, 1.2f, 1.6f)) {
            val step = step1 * wider
            val a = pass(blur, t, w, h, step / w, 0f)
            gl.release(t)
            t = pass(blur, a, w, h, 0f, step / h)
            gl.release(a)
        }
        return t
    }

    private fun paintFace(pic: Tex, f: FaceShape, shown: Float, fx: EffectParams, q: QualityParams, aspect: Float): Tex {
        val part = if (q.fullSkin) 2 else 3
        val sw = maxOf(2, pic.w / part)
        val sh = maxOf(2, pic.h / part)
        // As wide as the face asks for: the same smoothing near and far.
        val reach = (f.width * pic.h / part / 90f).coerceIn(0.6f, 2.4f)
        val across = pass(soften, pic, sw, sh, reach / sw, 0f)
        val soft = pass(soften, across, sw, sh, 0f, reach / sh)
        gl.release(across)

        val a = regions(pic, listOf(f::skin, f::keepOut, f::lips, f::eyelids))
        val b = regions(pic, listOf(f::insideMouth, f::liner, f::brows, f::underEyes))

        val t = gl.acquire(pic.w, pic.h)
        gl.into(t)
        val p = face
        p.use()
        p.texture("uTex", 0, pic.id)
        p.texture("uSoft", 1, soft.id)
        p.texture("uA", 2, a.id)
        p.texture("uB", 3, b.id)
        p.set("uFace", shown)
        p.set("uSmooth", fx.smooth)
        p.set("uBlemish", fx.blemish)
        p.set("uLight", fx.light)
        p.set("uUnder", fx.underEye)
        p.set("uFoundation", fx.foundation)
        p.set("uGloss", fx.gloss)
        p.set("uBrows", fx.brows)
        p.set("uHigh", fx.highlighter)
        p.tint("uLip", fx.lipstick)
        p.tint("uBlush", fx.blush)
        p.tint("uShadow", fx.eyeshadow)
        p.tint("uLiner", fx.eyeliner)
        p.set("uAspect", aspect)
        // The shader's y runs up.
        p.set("uRoll", f.rollX, -f.rollY)
        p.set4v("uCheek[0]", f.ellipse(CHEEK_R, 0.17f, 0.12f) + f.ellipse(CHEEK_L, 0.17f, 0.12f))
        p.set4v("uShine[0]", f.ellipse(SHINE_R, 0.11f, 0.05f) + f.ellipse(SHINE_L, 0.11f, 0.05f) + f.ellipse(NOSE, 0.028f, 0.15f))
        val front = f.ellipse(FRONT, 0.55f, 0.7f)
        p.set("uFront", front[0], front[1], front[2], front[3])
        val low = f.ellipse(LOWER_LIP, 0.075f, 0.018f)
        p.set("uLowerLip", low[0], low[1], low[2], low[3])
        gl.fill(p)
        gl.release(soft)
        gl.release(a)
        gl.release(b)
        return t
    }

    /** Four face regions, one in each channel. */
    private fun regions(pic: Tex, parts: List<(FaceShape.Mesh) -> Unit>): Tex {
        val t = gl.acquire(pic.w, pic.h)
        gl.into(t)
        GLES20.glClearColor(0f, 0f, 0f, 0f)
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
        region.use()
        GLES20.glEnable(GLES20.GL_BLEND)
        GLES20.glBlendFunc(GLES20.GL_ONE, GLES20.GL_ONE)
        parts.forEachIndexed { i, draw ->
            val mesh = FaceShape.Mesh().also(draw)
            if (mesh.size == 0) return@forEachIndexed
            region.set("uChannel", if (i == 0) 1f else 0f, if (i == 1) 1f else 0f, if (i == 2) 1f else 0f, if (i == 3) 1f else 0f)
            triangles(region, mesh.toArray(), 3)
        }
        GLES20.glDisable(GLES20.GL_BLEND)
        return t
    }

    private fun triangles(p: Program, vertices: FloatArray, each: Int) {
        val at = p.attribute("aPos")
        GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, 0)
        GLES20.glEnableVertexAttribArray(at)
        GLES20.glVertexAttribPointer(at, each, GLES20.GL_FLOAT, false, 0, floatBuffer(vertices))
        GLES20.glDrawArrays(GLES20.GL_TRIANGLES, 0, vertices.size / each)
        GLES20.glDisableVertexAttribArray(at)
    }

    private fun lens(id: String, quads: LensArt.Quads, alpha: Float, onto: Tex) {
        val texture = lensTextures.getOrPut(id) {
            val b = LensArt.draw(id)
            gl.upload(b).also { b.recycle() }
        }
        gl.into(onto)
        sprite.use()
        sprite.texture("uTex", 0, texture)
        sprite.set("uAlpha", alpha)
        GLES20.glEnable(GLES20.GL_BLEND)
        GLES20.glBlendFunc(GLES20.GL_ONE, GLES20.GL_ONE_MINUS_SRC_ALPHA)
        triangles(sprite, quads.vertices, 4)
        GLES20.glDisable(GLES20.GL_BLEND)
    }

    /** On the drawing thread, as the context closes; programs go with it. */
    fun release() {
        lensTextures.values.forEach(gl::deleteTexture)
        lensTextures.clear()
        images.values.forEach { gl.deleteTexture(it.texture) }
        images.clear()
        decoded.clear()
    }

    private companion object {
        const val TAG = "NeoEffects"
        val CHEEK_R = intArrayOf(50, 205, 117)
        val CHEEK_L = intArrayOf(280, 425, 346)
        val SHINE_R = intArrayOf(116, 117, 118)
        val SHINE_L = intArrayOf(345, 346, 347)
        val NOSE = intArrayOf(6, 197, 195)
        val FRONT = intArrayOf(9, 4)
        val LOWER_LIP = intArrayOf(17, 14)
    }
}
