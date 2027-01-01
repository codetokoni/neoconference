package app.neoconference.effects

import kotlin.math.hypot
import kotlin.math.min

/**
 * One face in one picture: MediaPipe's 478 points, x right and y down, each
 * from 0 to 1 across the picture. Kept in memory for as long as its picture
 * and never written or sent anywhere.
 */
internal class FaceShape(private val points: FloatArray, private val aspect: Float) {
    fun x(i: Int) = points[i * 3]
    fun y(i: Int) = points[i * 3 + 1]

    /** Distance in picture heights, so a wide picture does not stretch it. */
    fun distance(a: Int, b: Int) = hypot((x(a) - x(b)) * aspect, y(a) - y(b))

    /** Ear to ear, in picture heights; on a turned head, no less than its height allows. */
    val width: Float = maxOf(distance(234, 454), distance(10, 152) * 0.62f)
    val height: Float = distance(10, 152)

    /** Which way "right along the face" points: the head's tilt. Unit length, picture heights, y down. */
    val rollX: Float
    val rollY: Float

    init {
        // Between the outer corners of the eyes.
        val dx = (x(263) - x(33)) * aspect
        val dy = y(263) - y(33)
        val n = hypot(dx, dy).coerceAtLeast(1e-5f)
        rollX = dx / n
        rollY = dy / n
    }

    /**
     * This face eased towards [next]: still when the head is still (the
     * points tremble by a pixel or so), immediate when it moves.
     */
    fun easeTo(next: FaceShape): FaceShape {
        val moved = hypot((next.x(1) - x(1)) * aspect, next.y(1) - y(1)) / width.coerceAtLeast(0.01f)
        // Someone else's face, or a jump: nothing to ease from.
        if (moved > 0.6f) return next
        val out = FloatArray(points.size)
        for (i in points.indices step 3) {
            val d = hypot((next.points[i] - points[i]) * aspect, next.points[i + 1] - points[i + 1]) / width.coerceAtLeast(0.01f)
            val k = (0.45f + d * 45f).coerceAtMost(1f)
            for (j in 0..2) out[i + j] = points[i + j] + (next.points[i + j] - points[i + j]) * k
        }
        return FaceShape(out, aspect)
    }

    /* ---------------------------------------------------------------- */
    /* Regions, as triangles of (x, y up, strength)                      */
    /* ---------------------------------------------------------------- */

    /** Triangles being collected for one region. */
    class Mesh {
        private var data = FloatArray(1024)
        var size = 0
            private set

        fun add(x: Float, yDown: Float, a: Float) {
            if (size + 3 > data.size) data = data.copyOf(data.size * 2)
            data[size++] = x
            data[size++] = 1f - yDown
            data[size++] = a
        }

        fun toArray(): FloatArray = data.copyOf(size)
    }

    /** A run of points with their strength. */
    private class Line(val xs: FloatArray, val ys: FloatArray)

    private fun line(ids: IntArray) = Line(FloatArray(ids.size) { x(ids[it]) }, FloatArray(ids.size) { y(ids[it]) })

    private fun strip(m: Mesh, a: Line, sa: Float, b: Line, sb: Float, closed: Boolean) {
        val n = a.xs.size
        for (i in 0 until if (closed) n else n - 1) {
            val j = (i + 1) % n
            m.add(a.xs[i], a.ys[i], sa); m.add(b.xs[i], b.ys[i], sb); m.add(a.xs[j], a.ys[j], sa)
            m.add(a.xs[j], a.ys[j], sa); m.add(b.xs[i], b.ys[i], sb); m.add(b.xs[j], b.ys[j], sb)
        }
    }

    private fun fan(m: Mesh, l: Line, s: Float) {
        val cx = l.xs.average().toFloat()
        val cy = l.ys.average().toFloat()
        for (i in l.xs.indices) {
            val j = (i + 1) % l.xs.size
            m.add(cx, cy, s); m.add(l.xs[i], l.ys[i], s); m.add(l.xs[j], l.ys[j], s)
        }
    }

    /** The closed line moved outwards (or inwards, below zero) by [by] face widths. */
    private fun grow(l: Line, by: Float): Line {
        val n = l.xs.size
        var area = 0f
        for (i in 0 until n) {
            val j = (i + 1) % n
            area += l.xs[i] * l.ys[j] - l.xs[j] * l.ys[i]
        }
        val turn = if (area > 0) 1f else -1f
        val step = by * width
        val xs = FloatArray(n)
        val ys = FloatArray(n)
        for (i in 0 until n) {
            val p = (i + n - 1) % n
            val q = (i + 1) % n
            val tx = (l.xs[q] - l.xs[p]) * aspect
            val ty = l.ys[q] - l.ys[p]
            val len = hypot(tx, ty)
            if (len < 1e-6f) {
                xs[i] = l.xs[i]; ys[i] = l.ys[i]
            } else {
                xs[i] = l.xs[i] + ty / len * turn * step / aspect
                ys[i] = l.ys[i] - tx / len * turn * step
            }
        }
        return Line(xs, ys)
    }

    private fun between(a: Line, b: Line, t: Float) = Line(
        FloatArray(a.xs.size) { a.xs[it] + (b.xs[it] - a.xs[it]) * t },
        FloatArray(a.ys.size) { a.ys[it] + (b.ys[it] - a.ys[it]) * t },
    )

    fun skin(m: Mesh) {
        val edge = line(OVAL)
        val inner = grow(edge, -0.07f)
        fan(m, inner, 1f)
        strip(m, inner, 1f, edge, 0f, true)
    }

    /** Eyes, brows and mouth: smoothing them would blur what makes a face that person's. */
    fun keepOut(m: Mesh) {
        for (ids in arrayOf(EYE_R, EYE_L)) {
            val l = line(ids)
            fan(m, l, 1f)
            strip(m, l, 1f, grow(l, 0.025f), 0f, true)
        }
        for (ids in arrayOf(BROW_R, BROW_L)) {
            val l = line(ids)
            strip(m, line(ids.copyOfRange(0, 5)), 1f, line(ids.copyOfRange(5, 10).reversedArray()), 1f, false)
            strip(m, l, 1f, grow(l, 0.03f), 0f, true)
        }
        val lips = line(LIPS_OUT)
        fan(m, lips, 1f)
        strip(m, lips, 1f, grow(lips, 0.02f), 0f, true)
    }

    /** How far the lips are apart, in face widths. */
    val mouthOpen: Float get() = distance(13, 14) / width.coerceAtLeast(0.01f)

    fun lips(m: Mesh) {
        val out = line(LIPS_OUT)
        val inside = line(LIPS_IN)
        // An open mouth keeps off the inside edge, which is never found to
        // the pixel, and must not reach the teeth: about a quarter of the
        // lip (faceGeometry.ts on the web). Closed lips are coloured right
        // across, or a bare line would show.
        val open = min(1f, distance(14, 13) / distance(17, 14).coerceAtLeast(1e-4f))
        val rim = between(inside, out, 0.14f * open)
        val hem = between(inside, out, 0.34f * open)
        val body = grow(out, -0.012f)
        strip(m, grow(out, 0.008f), 0f, body, 1f, true)
        strip(m, body, 1f, hem, 1f, true)
        strip(m, hem, 1f, rim, 0f, true)
    }

    fun insideMouth(m: Mesh) {
        if (mouthOpen < 0.008f) return
        val l = line(LIPS_IN)
        fan(m, l, 1f)
        strip(m, l, 1f, grow(l, 0.008f), 0f, true)
    }

    fun eyelids(m: Mesh) {
        for (s in SIDES) {
            strip(m, line(s.lashTop), 0.9f, line(s.lidTop), 1f, false)
            strip(m, line(s.lidTop), 1f, line(s.creaseTop), 0f, false)
        }
    }

    fun liner(m: Mesh) {
        for (s in SIDES) {
            val lash = line(s.lashTop)
            val lid = line(s.lidTop)
            val mid = between(lash, lid, 0.3f)
            strip(m, between(lash, lid, -0.06f), 0.2f, lash, 1f, false)
            strip(m, lash, 1f, mid, 0f, false)
        }
    }

    fun brows(m: Mesh) {
        for (ids in arrayOf(BROW_R, BROW_L)) {
            val top = line(ids.copyOfRange(0, 5))
            val low = line(ids.copyOfRange(5, 10).reversedArray())
            val mid = between(top, low, 0.5f)
            strip(m, top, 0.1f, mid, 1f, false)
            strip(m, mid, 1f, low, 0.1f, false)
        }
    }

    fun underEyes(m: Mesh) {
        for (s in SIDES) {
            val a = line(s.lidLow)
            val b = line(s.bagLow)
            strip(m, line(s.lashLow), 0f, a, 0.9f, false)
            strip(m, a, 0.9f, b, 1f, false)
            strip(m, b, 1f, between(a, b, 1.9f), 0f, false)
        }
    }

    /** An ellipse for the shader: centre (y up) and radii in picture heights. */
    fun ellipse(ids: IntArray, rx: Float, ry: Float): FloatArray {
        var cx = 0f
        var cy = 0f
        for (i in ids) {
            cx += x(i) / ids.size
            cy += y(i) / ids.size
        }
        return floatArrayOf(cx, 1f - cy, rx * width, ry * width)
    }

    private class Side(
        val lashTop: IntArray,
        val lidTop: IntArray,
        val creaseTop: IntArray,
        val lashLow: IntArray,
        val lidLow: IntArray,
        val bagLow: IntArray,
    )

    private companion object {
        val OVAL = intArrayOf(
            10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377,
            152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
        )

        // Both start at the same corner and go round the same way, so point
        // n of one faces point n of the other.
        val LIPS_OUT = intArrayOf(61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185)
        val LIPS_IN = intArrayOf(78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191)

        val EYE_R = intArrayOf(33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246)
        val EYE_L = intArrayOf(263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466)

        /** Top edge outwards to inwards, then the lower edge back. */
        val BROW_R = intArrayOf(70, 63, 105, 66, 107, 55, 65, 52, 53, 46)
        val BROW_L = intArrayOf(300, 293, 334, 296, 336, 285, 295, 282, 283, 276)

        val SIDES = arrayOf(
            Side(
                lashTop = intArrayOf(33, 246, 161, 160, 159, 158, 157, 173, 133),
                lidTop = intArrayOf(130, 247, 30, 29, 27, 28, 56, 190, 243),
                creaseTop = intArrayOf(226, 113, 225, 224, 223, 222, 221, 189, 244),
                lashLow = intArrayOf(33, 7, 163, 144, 145, 153, 154, 155, 133),
                lidLow = intArrayOf(130, 25, 110, 24, 23, 22, 26, 112, 243),
                bagLow = intArrayOf(226, 31, 228, 229, 230, 231, 232, 233, 244),
            ),
            Side(
                lashTop = intArrayOf(263, 466, 388, 387, 386, 385, 384, 398, 362),
                lidTop = intArrayOf(359, 467, 260, 259, 257, 258, 286, 414, 463),
                creaseTop = intArrayOf(446, 342, 445, 444, 443, 442, 441, 413, 464),
                lashLow = intArrayOf(263, 249, 390, 373, 374, 380, 381, 382, 362),
                lidLow = intArrayOf(359, 255, 339, 254, 253, 252, 256, 341, 463),
                bagLow = intArrayOf(446, 261, 448, 449, 450, 451, 452, 453, 464),
            ),
        )
    }
}
