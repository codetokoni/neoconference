package app.neoconference.effects

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.sin

/**
 * The lenses, all drawn here with lines and shapes: no picture files and
 * nobody else's artwork.
 *
 * [place] says where one goes on a face; [scene] drifts the ones that fill
 * the picture.
 */
internal object LensArt {
    /** Corner points for a run of triangles: x, y (up), u, v (up). */
    class Quads(val vertices: FloatArray)

    private class Fit(
        /** Width against the face's, height against that width. */
        val width: Float,
        val tall: Float,
        /** Which part of the artwork (0 top, 1 bottom) sits on the anchor. */
        val hold: Float,
        val anchor: IntArray,
    )

    private val eyes = intArrayOf(33, 133, 362, 263)
    private val top = intArrayOf(10)

    private val fits = mapOf(
        "glasses-round" to Fit(1f, 0.375f, 0.5f, eyes),
        "glasses-square" to Fit(1f, 0.375f, 0.5f, eyes),
        "glasses-half" to Fit(1f, 0.375f, 0.5f, eyes),
        "sunglasses" to Fit(1.02f, 0.375f, 0.48f, eyes),
        "aviators" to Fit(1.02f, 0.42f, 0.42f, eyes),
        "glasses-heart" to Fit(1.08f, 0.42f, 0.5f, eyes),
        "fedora" to Fit(1.85f, 0.5f, 0.86f, top),
        "beanie" to Fit(1.22f, 0.72f, 0.92f, top),
        "crown" to Fit(1.02f, 0.62f, 0.93f, top),
        "party-hat" to Fit(0.72f, 1.35f, 0.97f, top),
        "cat-ears" to Fit(1.25f, 0.5f, 0.98f, top),
        "headphones" to Fit(1.36f, 0.86f, 0.8f, intArrayOf(234, 454)),
        "masquerade" to Fit(1.16f, 0.5f, 0.52f, eyes),
        "cat-face" to Fit(1.3f, 0.5f, 0.42f, intArrayOf(1)),
    )

    fun place(id: String, face: FaceShape, aspect: Float): Quads? {
        val f = fits[id] ?: return null
        val rx = face.rollX
        val ry = face.rollY
        fun along(i: Int) = (face.x(i) - face.x(168)) * aspect * rx + (face.y(i) - face.y(168)) * ry
        // Each half as wide as that side of the face looks, so the lens
        // turns with the head.
        val left = maxOf(-along(127), face.width * 0.12f)
        val right = maxOf(along(356), face.width * 0.12f)
        val full = face.width * f.width
        val halfL = full * left / (left + right)
        val halfR = full * right / (left + right)
        val h = full * f.tall
        var ax = 0f
        var ay = 0f
        for (i in f.anchor) {
            ax += face.x(i) / f.anchor.size
            ay += face.y(i) / f.anchor.size
        }
        // Ears are level with each other but the middle of the head is not
        // the middle of a turned face: keep the lens's own middle on the
        // nose line.
        if (f.anchor.size == 2) ax += ((halfR - halfL) * 0.15f) / aspect

        fun corner(out: FloatArray, at: Int, side: Float, u: Float, v: Float) {
            val up = (f.hold - v) * h
            out[at] = ax + (rx * side + ry * up) / aspect
            out[at + 1] = 1f - (ay + ry * side - rx * up)
            out[at + 2] = u
            out[at + 3] = 1f - v
        }

        val v = FloatArray(4 * 6 * 2)
        var n = 0
        for ((s0, s1, u0) in listOf(Triple(-halfL, 0f, 0f), Triple(0f, halfR, 0.5f))) {
            val u1 = u0 + 0.5f
            corner(v, n, s0, u0, 0f); corner(v, n + 4, s0, u0, 1f); corner(v, n + 8, s1, u1, 0f)
            corner(v, n + 12, s1, u1, 0f); corner(v, n + 16, s0, u0, 1f); corner(v, n + 20, s1, u1, 1f)
            n += 24
        }
        return Quads(v)
    }

    /**
     * Drifting pieces, worked out from the time alone: the same moment looks
     * the same on every drawing, with nothing to remember between frames.
     */
    fun scene(id: String, seconds: Double, aspect: Float): Quads {
        val count = when (id) {
            "balloons" -> 9
            "confetti" -> 46
            "sparkles" -> 26
            else -> 16
        }
        val v = FloatArray(count * 24)
        for (i in 0 until count) {
            fun rnd(k: Int): Float {
                val s = sin(i * 127.1 + k * 311.7) * 43758.5453
                return (s - floor(s)).toFloat()
            }
            val speed = 0.06f + 0.07f * rnd(1)
            val t = seconds * speed + rnd(2)
            val phase = (t - floor(t)).toFloat()
            val round = floor(t).toInt()
            // Mostly at the sides: over the middle they would hide the face.
            val lane = ((rnd(3) + round * 0.37f) % 1f)
            val edge = if (i % 2 == 0) lane * 0.3f else 1f - lane * 0.3f
            var x = if (id == "confetti") (rnd(3) + round * 0.37f) % 1f else edge
            val y: Float
            var size: Float
            var turn = 0f
            when (id) {
                "confetti" -> {
                    y = 1.05f - phase * 1.1f
                    x += 0.02f * sin(seconds * 2 + i).toFloat()
                    size = 0.022f + 0.012f * rnd(4)
                    turn = (seconds * (1.5 + rnd(5) * 2) + i).toFloat()
                }
                "sparkles" -> {
                    y = rnd(6)
                    size = (0.02f + 0.035f * rnd(4)) * abs(sin(seconds * (1.1 + rnd(5)) + i * 2.1)).toFloat()
                }
                "balloons" -> {
                    y = -0.2f + phase * 1.4f
                    x += 0.015f * sin(seconds * 0.9 + i).toFloat()
                    size = 0.13f + 0.05f * rnd(4)
                }
                else -> {
                    y = -0.1f + phase * 1.2f
                    x += 0.02f * sin(seconds * 1.6 + i).toFloat()
                    size = (0.045f + 0.04f * rnd(4)) * (1f - 0.4f * phase)
                    turn = 0.25f * sin(seconds * 1.3 + i).toFloat()
                }
            }
            // Four variants across the artwork (colours).
            val u0 = (i % 4) * 0.25f
            val c = cos(turn) * size
            val s = sin(turn) * size
            fun put(at: Int, dx: Float, dy: Float) {
                v[at] = x + (dx * c - dy * s) / aspect
                v[at + 1] = y + dx * s + dy * c
                v[at + 2] = u0 + (dx * 0.5f + 0.5f) * 0.25f
                v[at + 3] = dy * 0.5f + 0.5f
            }
            val n = i * 24
            put(n, -1f, 1f); put(n + 4, -1f, -1f); put(n + 8, 1f, 1f)
            put(n + 12, 1f, 1f); put(n + 16, -1f, -1f); put(n + 20, 1f, -1f)
        }
        return Quads(v)
    }

    /* ---------------------------------------------------------------- */
    /* The drawings                                                      */
    /* ---------------------------------------------------------------- */

    private fun fill(color: Int) = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color }
    private fun line(color: Int, w: Float) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        this.color = color
        style = Paint.Style.STROKE
        strokeWidth = w
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }

    private fun shade(x0: Float, y0: Float, x1: Float, y1: Float, vararg colors: Int) =
        Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = LinearGradient(x0, y0, x1, y1, colors, null, Shader.TileMode.CLAMP) }

    fun draw(id: String): Bitmap {
        val f = fits[id]
        val w = if (f == null) 512 else if (id == "party-hat") 420 else 800
        val h = if (f == null) 128 else (w * f.tall).toInt()
        val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val c = Canvas(b)
        val fw = w.toFloat()
        val fh = h.toFloat()
        when (id) {
            "glasses-round" -> glasses(c, fh, 0xFF2A2A30.toInt(), 13f, GLASS) { x, y -> circle(x, y, 112f) }
            "glasses-square" -> glasses(c, fh, 0xFF17181C.toInt(), 20f, GLASS) { x, y -> box(x, y, 132f, 92f, 30f) }
            "glasses-half" -> {
                glasses(c, fh, 0x889AA3AD.toInt(), 4f, GLASS) { x, y -> box(x, y, 128f, 82f, 44f) }
                val rim = line(0xFF3B3F47.toInt(), 17f)
                for (x in floatArrayOf(LEFT, RIGHT)) c.drawPath(Path().apply {
                    moveTo(x - 128f, fh / 2)
                    quadTo(x - 128f, fh / 2 - 82f, x - 84f, fh / 2 - 82f)
                    lineTo(x + 84f, fh / 2 - 82f)
                    quadTo(x + 128f, fh / 2 - 82f, x + 128f, fh / 2)
                }, rim)
            }
            "sunglasses" -> glasses(c, fh, 0xFF101114.toInt(), 20f, DARK) { x, y -> box(x, y, 138f, 96f, 46f) }
            "aviators" -> glasses(c, fh, 0xFFC9A24B.toInt(), 9f, SMOKE) { x, y -> teardrop(x, y, if (x < 400) 1f else -1f) }
            "glasses-heart" -> glasses(c, fh, 0xFFD61F5C.toInt(), 16f, ROSE) { x, y -> heart(x, y, 132f) }
            "fedora" -> fedora(c, fw, fh)
            "beanie" -> beanie(c, fw, fh)
            "crown" -> crown(c, fw, fh)
            "party-hat" -> partyHat(c, fw, fh)
            "cat-ears" -> catEars(c, fw, fh)
            "headphones" -> headphones(c, fw, fh)
            "masquerade" -> masquerade(c, fw, fh)
            "cat-face" -> catFace(c, fw, fh)
            "hearts" -> four(c, 0xFFE8436B, 0xFFF47C9B, 0xFFD61F5C, 0xFFFFA3B8) { x, p -> c.drawPath(heart(x, 62f, 46f), p) }
            "sparkles" -> four(c, 0xFFFFFFFF, 0xFFFFF1C2, 0xFFFFE08A, 0xFFE3F4FF) { x, p -> c.drawPath(star(x, 64f, 58f), p) }
            "confetti" -> four(c, 0xFFE8436B, 0xFF22B8CF, 0xFFF5B82E, 0xFF6C5CE7) { x, p -> c.drawRoundRect(x - 26f, 26f, x + 26f, 102f, 8f, 8f, p) }
            "balloons" -> four(c, 0xFFE8436B, 0xFF2D9CDB, 0xFFF5B82E, 0xFF27AE73) { x, p -> balloon(c, x, p) }
        }
        return b
    }

    private const val LEFT = 222f
    private const val RIGHT = 578f
    private const val GLASS = 0
    private const val DARK = 1
    private const val SMOKE = 2
    private const val ROSE = 3

    private fun glasses(c: Canvas, h: Float, frame: Int, width: Float, tint: Int, lens: (Float, Float) -> Path) {
        val y = h / 2
        for (x in floatArrayOf(LEFT, RIGHT)) {
            val p = lens(x, y)
            c.drawPath(
                p,
                when (tint) {
                    DARK -> shade(x, y - 100, x, y + 100, 0xF20B0C10.toInt(), 0xDD2B2F3A.toInt())
                    SMOKE -> shade(x, y - 110, x, y + 110, 0xE6303A35.toInt(), 0x9C7C8F78.toInt())
                    ROSE -> shade(x, y - 110, x, y + 110, 0xB3E8436B.toInt(), 0x80FF9DB5.toInt())
                    else -> shade(x - 100, y - 100, x + 100, y + 100, 0x2EFFFFFF, 0x08FFFFFF)
                },
            )
            // A streak of light, kept inside the lens.
            c.save()
            c.clipPath(p)
            val glint = fill(if (tint == GLASS) 0x24FFFFFF else 0x2EFFFFFF)
            c.drawPath(Path().apply {
                moveTo(x - 70, y - 120); lineTo(x - 20, y - 120); lineTo(x - 90, y + 120); lineTo(x - 140, y + 120); close()
            }, glint)
            c.restore()
            c.drawPath(p, line(frame, width))
        }
        val arm = line(frame, width.coerceAtLeast(8f))
        val gapL = LEFT + 118f
        val gapR = RIGHT - 118f
        c.drawPath(Path().apply { moveTo(gapL, y - 18); quadTo(400f, y - 52, gapR, y - 18) }, arm)
        c.drawLine(LEFT - 122f, y - 26, 12f, y - 34, arm)
        c.drawLine(RIGHT + 122f, y - 26, 788f, y - 34, arm)
    }

    private fun circle(x: Float, y: Float, r: Float) = Path().apply { addCircle(x, y, r, Path.Direction.CW) }
    private fun box(x: Float, y: Float, rx: Float, ry: Float, round: Float) =
        Path().apply { addRoundRect(RectF(x - rx, y - ry, x + rx, y + ry), round, round, Path.Direction.CW) }

    private fun teardrop(x: Float, y: Float, outer: Float) = Path().apply {
        moveTo(x + outer * 118, y - 84)
        cubicTo(x + outer * 60, y - 108, x - outer * 80, y - 108, x - outer * 128, y - 80)
        cubicTo(x - outer * 156, y + 20, x - outer * 96, y + 128, x - outer * 14, y + 128)
        cubicTo(x + outer * 76, y + 128, x + outer * 124, y + 20, x + outer * 118, y - 84)
        close()
    }

    private fun heart(x: Float, y: Float, r: Float) = Path().apply {
        moveTo(x, y + r * 0.95f)
        cubicTo(x - r * 1.5f, y + r * 0.05f, x - r * 0.85f, y - r * 1.15f, x, y - r * 0.38f)
        cubicTo(x + r * 0.85f, y - r * 1.15f, x + r * 1.5f, y + r * 0.05f, x, y + r * 0.95f)
        close()
    }

    private fun star(x: Float, y: Float, r: Float) = Path().apply {
        moveTo(x, y - r)
        quadTo(x + r * 0.12f, y - r * 0.12f, x + r, y)
        quadTo(x + r * 0.12f, y + r * 0.12f, x, y + r)
        quadTo(x - r * 0.12f, y + r * 0.12f, x - r, y)
        quadTo(x - r * 0.12f, y - r * 0.12f, x, y - r)
        close()
    }

    private fun four(c: Canvas, vararg colors: Long, one: (Float, Paint) -> Unit) {
        colors.forEachIndexed { i, color -> one(64f + i * 128f, fill(color.toInt())) }
    }

    private fun balloon(c: Canvas, x: Float, p: Paint) {
        c.drawOval(x - 36, 6f, x + 36, 92f, p)
        c.drawPath(Path().apply { moveTo(x, 88f); lineTo(x - 8, 101f); lineTo(x + 8, 101f); close() }, p)
        c.drawPath(Path().apply { moveTo(x, 101f); quadTo(x + 9, 112f, x - 2, 126f) }, line(0xAAFFFFFF.toInt(), 2f))
        c.drawOval(x - 23, 18f, x - 8, 44f, fill(0x66FFFFFF))
    }

    private fun fedora(c: Canvas, w: Float, h: Float) {
        val felt = shade(0f, 0f, w, h, 0xFF6A5847.toInt(), 0xFF4A3C31.toInt(), 0xFF382D25.toInt())
        c.drawPath(Path().apply {
            moveTo(w * 0.24f, h * 0.8f)
            cubicTo(w * 0.25f, h * 0.35f, w * 0.29f, h * 0.06f, w * 0.41f, h * 0.05f)
            quadTo(w * 0.5f, h * 0.15f, w * 0.59f, h * 0.05f)
            cubicTo(w * 0.71f, h * 0.06f, w * 0.75f, h * 0.35f, w * 0.76f, h * 0.8f)
            close()
        }, felt)
        c.drawPath(Path().apply {
            moveTo(w * 0.24f, h * 0.62f); quadTo(w * 0.5f, h * 0.76f, w * 0.76f, h * 0.62f)
            lineTo(w * 0.765f, h * 0.82f); quadTo(w * 0.5f, h * 0.94f, w * 0.235f, h * 0.82f); close()
        }, fill(0xFF1E1B1C.toInt()))
        c.drawPath(Path().apply {
            moveTo(w * 0.02f, h * 0.72f)
            quadTo(w * 0.16f, h * 0.8f, w * 0.24f, h * 0.76f)
            quadTo(w * 0.5f, h * 0.92f, w * 0.76f, h * 0.76f)
            quadTo(w * 0.84f, h * 0.8f, w * 0.98f, h * 0.72f)
            cubicTo(w * 0.86f, h * 1.03f, w * 0.66f, h * 0.99f, w * 0.5f, h * 0.99f)
            cubicTo(w * 0.34f, h * 0.99f, w * 0.14f, h * 1.03f, w * 0.02f, h * 0.72f)
            close()
        }, shade(0f, h * 0.7f, 0f, h, 0xFF6F5C4A.toInt(), 0xFF40342A.toInt()))
    }

    private fun beanie(c: Canvas, w: Float, h: Float) {
        c.drawCircle(w / 2, h * 0.11f, h * 0.105f, fill(0xFFE8EDF1.toInt()))
        c.drawPath(Path().apply {
            moveTo(w * 0.06f, h * 0.8f)
            cubicTo(w * 0.06f, h * 0.3f, w * 0.28f, h * 0.15f, w * 0.5f, h * 0.15f)
            cubicTo(w * 0.72f, h * 0.15f, w * 0.94f, h * 0.3f, w * 0.94f, h * 0.8f)
            close()
        }, shade(0f, 0f, w, 0f, 0xFF155E63.toInt(), 0xFF1F8188.toInt(), 0xFF155E63.toInt()))
        val knit = line(0x33001A1C, 6f)
        for (i in 1..9) {
            val x = w * (0.06f + i * 0.088f)
            c.drawPath(Path().apply { moveTo(x, h * 0.76f); quadTo(w / 2 + (x - w / 2) * 0.86f, h * 0.35f, w / 2 + (x - w / 2) * 0.3f, h * 0.18f) }, knit)
        }
        c.drawRoundRect(w * 0.02f, h * 0.7f, w * 0.98f, h, 46f, 46f, shade(0f, h * 0.7f, 0f, h, 0xFF2397A0.toInt(), 0xFF17686E.toInt()))
        for (i in 0..18) c.drawLine(w * (0.06f + i * 0.049f), h * 0.74f, w * (0.06f + i * 0.049f), h * 0.96f, knit)
    }

    private fun crown(c: Canvas, w: Float, h: Float) {
        val gold = shade(0f, 0f, w, h, 0xFFFCE38A.toInt(), 0xFFE0A526.toInt(), 0xFFFAD565.toInt(), 0xFFB97F14.toInt())
        c.drawPath(Path().apply {
            moveTo(w * 0.05f, h * 0.96f); lineTo(w * 0.02f, h * 0.3f); lineTo(w * 0.24f, h * 0.58f); lineTo(w * 0.34f, h * 0.18f)
            lineTo(w * 0.45f, h * 0.52f); lineTo(w * 0.5f, h * 0.07f); lineTo(w * 0.55f, h * 0.52f); lineTo(w * 0.66f, h * 0.18f)
            lineTo(w * 0.76f, h * 0.58f); lineTo(w * 0.98f, h * 0.3f); lineTo(w * 0.95f, h * 0.96f); close()
        }, gold)
        c.drawRect(w * 0.05f, h * 0.78f, w * 0.95f, h * 0.96f, shade(0f, h * 0.78f, 0f, h, 0xFFFFE9A6.toInt(), 0xFFC38A1B.toInt()))
        val gems = longArrayOf(0xFFC81E4A, 0xFF1C7ED6, 0xFF2B9A66, 0xFF1C7ED6, 0xFFC81E4A)
        gems.forEachIndexed { i, g -> c.drawCircle(w * (0.16f + i * 0.17f), h * 0.87f, h * 0.055f, fill(g.toInt())) }
        for ((x, y) in listOf(0.02f to 0.3f, 0.34f to 0.18f, 0.5f to 0.07f, 0.66f to 0.18f, 0.98f to 0.3f)) {
            c.drawCircle((w * x).coerceIn(h * 0.05f, w - h * 0.05f), h * y, h * 0.045f, fill(0xFFFFF0BF.toInt()))
        }
    }

    private fun partyHat(c: Canvas, w: Float, h: Float) {
        val cone = Path().apply { moveTo(w / 2, h * 0.09f); lineTo(w * 0.95f, h * 0.95f); quadTo(w / 2, h * 1.03f, w * 0.05f, h * 0.95f); close() }
        c.drawPath(cone, shade(0f, 0f, w, 0f, 0xFF7C4DDB.toInt(), 0xFFA47CF0.toInt(), 0xFF6B3FC9.toInt()))
        c.save()
        c.clipPath(cone)
        val band = line(0xFFFFD34E.toInt(), 26f)
        for (i in 0..5) c.drawLine(-20f, h * (0.28f + i * 0.17f), w + 20f, h * (0.12f + i * 0.17f), band)
        c.restore()
        c.drawCircle(w / 2, h * 0.08f, h * 0.075f, fill(0xFFFF6B8B.toInt()))
        for (i in 0..11) c.drawCircle(w * (0.07f + i * 0.078f), h * 0.955f, h * 0.026f, fill(0xFFFFFFFF.toInt()))
    }

    private fun catEars(c: Canvas, w: Float, h: Float) {
        c.drawPath(Path().apply { moveTo(w * 0.05f, h); quadTo(w / 2, h * 0.38f, w * 0.95f, h) }, line(0xFF222226.toInt(), 22f))
        for (m in floatArrayOf(1f, -1f)) {
            fun x(v: Float) = if (m > 0) w * v else w * (1 - v)
            c.drawPath(Path().apply {
                moveTo(x(0.1f), h * 0.86f); quadTo(x(0.08f), h * 0.3f, x(0.15f), h * 0.05f)
                quadTo(x(0.3f), h * 0.22f, x(0.38f), h * 0.66f); quadTo(x(0.24f), h * 0.66f, x(0.1f), h * 0.86f); close()
            }, shade(0f, 0f, 0f, h, 0xFF3A3A42.toInt(), 0xFF1D1D21.toInt()))
            c.drawPath(Path().apply {
                moveTo(x(0.145f), h * 0.7f); quadTo(x(0.13f), h * 0.36f, x(0.165f), h * 0.2f)
                quadTo(x(0.27f), h * 0.34f, x(0.32f), h * 0.6f); quadTo(x(0.23f), h * 0.6f, x(0.145f), h * 0.7f); close()
            }, fill(0xFFF2A3B4.toInt()))
        }
    }

    private fun headphones(c: Canvas, w: Float, h: Float) {
        val arc = Path().apply { moveTo(w * 0.09f, h * 0.7f); cubicTo(w * 0.07f, -h * 0.1f, w * 0.93f, -h * 0.1f, w * 0.91f, h * 0.7f) }
        c.drawPath(arc, line(0xFF202329.toInt(), 46f))
        c.drawPath(arc, line(0xFF4A505C.toInt(), 10f))
        for (x in floatArrayOf(w * 0.075f, w * 0.925f)) {
            c.drawRoundRect(x - w * 0.07f, h * 0.55f, x + w * 0.07f, h * 0.99f, 48f, 48f, shade(x - 50, 0f, x + 50, 0f, 0xFF2C3038.toInt(), 0xFF14161A.toInt()))
            c.drawRoundRect(x - w * 0.03f, h * 0.64f, x + w * 0.03f, h * 0.9f, 22f, 22f, fill(0xFF22B8CF.toInt()))
        }
    }

    private fun masquerade(c: Canvas, w: Float, h: Float) {
        val mask = Path().apply {
            fillType = Path.FillType.EVEN_ODD
            moveTo(w * 0.5f, h * 0.3f)
            cubicTo(w * 0.36f, h * 0.12f, w * 0.14f, h * 0.2f, w * 0.01f, h * 0.02f)
            cubicTo(w * 0.02f, h * 0.55f, w * 0.12f, h * 0.95f, w * 0.29f, h * 0.93f)
            cubicTo(w * 0.42f, h * 0.92f, w * 0.44f, h * 0.68f, w * 0.5f, h * 0.68f)
            cubicTo(w * 0.56f, h * 0.68f, w * 0.58f, h * 0.92f, w * 0.71f, h * 0.93f)
            cubicTo(w * 0.88f, h * 0.95f, w * 0.98f, h * 0.55f, w * 0.99f, h * 0.02f)
            cubicTo(w * 0.86f, h * 0.2f, w * 0.64f, h * 0.12f, w * 0.5f, h * 0.3f)
            close()
            // The eyes are left open.
            for (x in floatArrayOf(w * 0.285f, w * 0.715f)) addOval(RectF(x - w * 0.095f, h * 0.36f, x + w * 0.095f, h * 0.68f), Path.Direction.CW)
        }
        c.drawPath(mask, shade(0f, 0f, w, h, 0xFF5B1A6E.toInt(), 0xFF8A2D8F.toInt(), 0xFF3D1457.toInt()))
        c.drawPath(mask, line(0xFFE9BE55.toInt(), 9f))
        for (i in 0..6) c.drawCircle(w * (0.5f + (i - 3) * 0.024f), h * (0.4f - abs(i - 3) * 0.035f), 7f, fill(0xFFFBE29A.toInt()))
    }

    private fun catFace(c: Canvas, w: Float, h: Float) {
        c.drawPath(Path().apply {
            moveTo(w * 0.45f, h * 0.35f); quadTo(w * 0.5f, h * 0.3f, w * 0.55f, h * 0.35f)
            quadTo(w * 0.545f, h * 0.45f, w * 0.5f, h * 0.5f); quadTo(w * 0.455f, h * 0.45f, w * 0.45f, h * 0.35f); close()
        }, fill(0xF22A2226.toInt()))
        c.drawOval(w * 0.47f, h * 0.345f, w * 0.495f, h * 0.38f, fill(0x99FFFFFF.toInt()))
        val hair = line(0xE61F1B1E.toInt(), 6f)
        for (m in floatArrayOf(-1f, 1f)) for (i in 0..2) {
            c.drawPath(Path().apply {
                moveTo(w / 2 + m * w * 0.2f, h * (0.47f + i * 0.11f))
                quadTo(w / 2 + m * w * 0.34f, h * (0.38f + i * 0.14f), w / 2 + m * w * 0.48f, h * (0.34f + i * 0.21f))
            }, hair)
        }
    }

    /** A soft round light, for the drawn backgrounds. */
    fun halo(c: Canvas, x: Float, y: Float, r: Float, color: Int) {
        c.drawCircle(x, y, r, Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = RadialGradient(x, y, r, color, Color.argb(0, Color.red(color), Color.green(color), Color.blue(color)), Shader.TileMode.CLAMP)
        })
    }
}
