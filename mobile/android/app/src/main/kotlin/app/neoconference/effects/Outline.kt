package app.neoconference.effects

import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/**
 * Where a face was seen: its middle, and how far its person may reach to
 * either side and above, all 0 to 1 of the picture.
 */
internal class FaceAt(val x: Double, val y: Double, val side: Double, val above: Double) {
    companion object {
        /** That reach, from the height of a face in the picture's own points: shoulders, and hair or a hat. */
        fun of(x: Double, y: Double, tall: Double, width: Double, height: Double) =
            FaceAt(x, y, 1.8 * tall / width, 1.3 * tall / height)
    }
}

/**
 * Who stays in the picture: the same sums as src/lib/effects/outline.ts.
 * Values are 0 to 255.
 *
 * The finder is as sure of a jacket on a chair as of a person, and it often
 * runs the two together, so how sure it is cannot say which is which. What is
 * biggest is the person at the camera and always stays, but for something
 * about as big with a face when that has none. Any other shape stays only
 * when a face has been seen in it: two people at one camera both do, and the
 * things behind them do not. A family across the room is too far away for
 * that, and there nothing of any size is hidden.
 */
internal class People {
    /** When each cell was last empty. */
    private val emptyAt = DoubleArray(ALL) { NEVER }
    private val hiddenAt = DoubleArray(ALL) { NEVER }
    private val faceAt = DoubleArray(ALL) { NEVER }
    /** Where the person at the camera was in the last picture. */
    private val mainAt = BooleanArray(ALL)
    private var far = false

    /** Another shape of some size is there, which only a face can keep: worth looking for one. */
    @Volatile var asking = false
        private set

    /**
     * Takes away what is not a person. Changes [mask] in place. [faces] are
     * the ones seen just now; null where faces cannot be looked for at all,
     * and then every shape of some size stays.
     */
    fun keep(mask: IntArray, w: Int, h: Int, faces: List<FaceAt>?, now: Double) {
        val cw = w.toDouble() / CELLS
        val ch = h.toDouble() / CELLS
        val top = IntArray(ALL)
        for (y in 0 until CELLS) for (x in 0 until CELLS) for (j in 0..1) for (i in 0..1) {
            val v = mask[((y + 0.25 + j * 0.5) * ch).toInt() * w + ((x + 0.25 + i * 0.5) * cw).toInt()]
            if (v > top[y * CELLS + x]) top[y * CELLS + x] = v
        }
        val found = shapes(top)
        val shape = found.shape
        val sizes = found.sizes
        asking = false
        for (c in 0 until ALL) if (top[c] < SURE) emptyAt[c] = now
        // Nobody at all: what is left is the finder half believing in things.
        if (sizes.size < 2) return mask.fill(0)

        for (f in faces.orEmpty()) {
            val s = shape[cellAt(f.x, f.y)]
            if (s == 0) continue
            // Round the face only: what the finder has run together with them is not theirs.
            val left = round((f.x - f.side) * CELLS)
            val right = round((f.x + f.side) * CELLS)
            val up = round((f.y - f.above) * CELLS)
            for (c in 0 until ALL) {
                val x = c % CELLS
                if (shape[c] == s && x >= left && x < right && c.toDouble() / CELLS >= up) faceAt[c] = now
            }
        }
        // How much of each shape: had a face lately, was hidden lately, has been there a while.
        val face = IntArray(sizes.size)
        val hidden = IntArray(sizes.size)
        val still = IntArray(sizes.size)
        val before = IntArray(sizes.size)
        val seen = DoubleArray(sizes.size) { NEVER }
        for (c in 0 until ALL) {
            val s = shape[c]
            if (s == 0) continue
            if (now - faceAt[c] < PERSON_MS) {
                face[s]++
                seen[s] = max(seen[s], faceAt[c])
            }
            if (now - hiddenAt[c] < HIDDEN_MS) hidden[s]++
            if (now - emptyAt[c] > STILL_MS) still[s]++
            if (mainAt[c]) before[s]++
        }
        fun biggest(of: (Int) -> Boolean, weight: (Int) -> Double): Int {
            var best = 0
            for (s in 1 until sizes.size) {
                if (of(s) && (best == 0 || sizes[s] * weight(s) > sizes[best] * weight(best))) best = s
            }
            return best
        }
        val size = sizes[biggest({ true }, { 1.0 })]
        var main = biggest({ face[it] > sizes[it] / 2.0 && sizes[it] >= size * MAIN }, { 1.0 })
        if (main == 0) main = biggest({ true }, { if (before[it] > sizes[it] / 2.0) STICKS else 1.0 })
        for (c in 0 until ALL) mainAt[c] = shape[c] == main

        far = sizes[main] < ALL * (if (far) NEAR else FAR)
        val keep = BooleanArray(sizes.size) { s ->
            val n = sizes[s]
            val share = n.toDouble() / sizes[main]
            val wasHidden = hidden[s] >= n / 2.0
            val isStill = still[s] >= n * 0.7
            when {
                s == main -> true
                // A thing just hidden, which the person now leans against, is not their arm.
                s in found.joined[main] && share < ARM && !(wasHidden && isStill) -> true
                share < SMALL -> false
                else -> {
                    if (s != 0) asking = true
                    faces == null || face[s] > n / 2.0 || (far && share >= ARM) || (share < HAND && !wasHidden && !isStill)
                }
            }
        }
        for (c in 0 until ALL) {
            val s = shape[c]
            if (s == 0) continue
            if (!keep[s]) hiddenAt[c] = now
            // They move about: where they are now is theirs as well, but for no longer than before.
            // Not for the one at the camera, who stays anyway and may have a thing run together with them.
            else if (s != main && face[s] > sizes[s] / 2.0) faceAt[c] = seen[s]
        }
        only(mask, w, h, shape, keep)
    }

    fun reset() {
        emptyAt.fill(NEVER)
        hiddenAt.fill(NEVER)
        faceAt.fill(NEVER)
        mainAt.fill(false)
        far = false
        asking = false
    }

    /** What stays is the kept shapes and their soft edge, two cells wide; nothing else, however faint. */
    private fun only(mask: IntArray, w: Int, h: Int, shape: IntArray, keep: BooleanArray) {
        val on = DoubleArray(ALL)
        for (y in 0 until CELLS) for (x in 0 until CELLS) {
            val s = shape[y * CELLS + x]
            if (s == 0 || !keep[s]) continue
            for (j in max(0, y - 2)..min(CELLS - 1, y + 2)) for (i in max(0, x - 2)..min(CELLS - 1, x + 2)) {
                val other = shape[j * CELLS + i]
                if (other == 0 || keep[other]) on[j * CELLS + i] = 1.0
            }
        }
        // Between the cells, so that a cut is a slope and not a staircase.
        fun at(n: Int, size: Int) = ((n + 0.5) * CELLS / size - 0.5).coerceIn(0.0, CELLS - 1.0)
        val low = IntArray(w) { at(it, w).toInt() }
        val part = DoubleArray(w) { at(it, w) - low[it] }
        for (y in 0 until h) {
            val a = at(y, h).toInt()
            val b = min(CELLS - 1, a + 1)
            val t = at(y, h) - a
            for (x in 0 until w) {
                val p = y * w + x
                if (mask[p] == 0) continue
                val l = low[x]
                val r = min(CELLS - 1, l + 1)
                val u = part[x]
                val upper = on[a * CELLS + l] * (1 - u) + on[a * CELLS + r] * u
                val lower = on[b * CELLS + l] * (1 - u) + on[b * CELLS + r] * u
                mask[p] = (mask[p] * (upper * (1 - t) + lower * t)).toInt()
            }
        }
    }

    private class Shapes(val shape: IntArray, val sizes: IntArray, val joined: List<Set<Int>>)

    /**
     * The separate shapes in the outline, numbered from 1, cut apart where
     * only a thin or a faint neck joins them: what is left after taking a
     * cell off every edge is the middles, and every other cell goes with the
     * nearest middle.
     */
    private fun shapes(top: IntArray): Shapes {
        val shape = IntArray(ALL)
        var count = 0
        val queue = IntArray(ALL)
        var end = 0
        fun fill(from: Int, id: Int, of: (Int) -> Boolean) {
            var i = end
            queue[end++] = from
            shape[from] = id
            while (i < end) {
                val c = queue[i++]
                for (d in 0..3) {
                    val n = beside(c, d)
                    if (n >= 0 && shape[n] == 0 && of(n)) {
                        shape[n] = id
                        queue[end++] = n
                    }
                }
            }
        }
        val middle = BooleanArray(ALL) { c -> top[c] >= FIRM && (0..3).all { d -> beside(c, d).let { it < 0 || top[it] >= FIRM } } }
        for (c in 0 until ALL) if (shape[c] == 0 && middle[c]) fill(c, ++count) { middle[it] }
        // Outwards from all of them at once: the queue already holds every middle.
        var i = 0
        while (i < end) {
            val c = queue[i++]
            for (d in 0..3) {
                val n = beside(c, d)
                if (n >= 0 && shape[n] == 0 && top[n] >= SURE) {
                    shape[n] = shape[c]
                    queue[end++] = n
                }
            }
        }
        // Too thin or too faint to have a middle.
        for (c in 0 until ALL) if (shape[c] == 0 && top[c] >= SURE) fill(c, ++count) { top[it] >= SURE }

        val sizes = IntArray(count + 1)
        val joined = List(count + 1) { HashSet<Int>() }
        for (c in 0 until ALL) {
            if (shape[c] == 0) continue
            sizes[shape[c]]++
            // A wrist is as sure as the arm; a faint bridge is two things beside each other.
            if (top[c] >= FIRM) for (d in 0..3) {
                val n = beside(c, d)
                if (n >= 0 && shape[n] != 0 && shape[n] != shape[c] && top[n] >= FIRM) joined[shape[c]] += shape[n]
            }
        }
        return Shapes(shape, sizes, joined)
    }

    private companion object {
        const val CELLS = 64
        const val ALL = CELLS * CELLS
        const val NEVER = Double.NEGATIVE_INFINITY
        /** Sure enough to count as the person. */
        const val SURE = 96
        /** Sure enough to be the middle of something, rather than a faint bridge between two things. */
        const val FIRM = 170
        /** A separate shape smaller than this share of the person is not one. */
        const val SMALL = 0.06
        /** Joined to the person by a thin neck and smaller than this: their own arm or hand. */
        const val ARM = 0.25
        /** Apart from the person, moving, and smaller than this: a hand held up to the camera. */
        const val HAND = 0.15
        /** With a face, and at least this share of the biggest shape: this is who is at the camera. */
        const val MAIN = 0.5
        /** Who was at the camera stays so until something is this much bigger. */
        const val STICKS = 1.3
        /**
         * The one at the camera fills less of the picture than this, and they
         * are too far away for anybody's face to be found; near again only
         * above the second.
         */
        const val FAR = 0.16
        const val NEAR = 0.19
        /** A hand that has not moved for this long is a thing. */
        const val STILL_MS = 2500.0
        /** What was hidden stays so this long after it was last there. */
        const val HIDDEN_MS = 10_000.0
        /** Somebody whose face was seen stays this long after, looking down or away. */
        const val PERSON_MS = 60_000.0

        /** The next cell left, right, up or down; -1 at the edge. */
        fun beside(c: Int, d: Int): Int = when (d) {
            0 -> if (c % CELLS > 0) c - 1 else -1
            1 -> if (c % CELLS < CELLS - 1) c + 1 else -1
            2 -> c - CELLS
            else -> if (c + CELLS < ALL) c + CELLS else -1
        }.let { if (it < 0) -1 else it }

        fun cellAt(x: Double, y: Double): Int {
            fun on(v: Double) = floor(v * CELLS).toInt().coerceIn(0, CELLS - 1)
            return on(y) * CELLS + on(x)
        }

        /** As the web rounds: a half goes up. */
        fun round(v: Double) = floor(v + 0.5)
    }
}

internal object Outline {
    /**
     * Steadies the outline from one picture to the next: a small change at
     * an edge is the finder wavering and is eased; a big one is the person
     * moving and is followed at once. Where the person has just left, this
     * is never more than 14 of 255 above what the new picture says.
     */
    fun steady(next: IntArray, before: IntArray) {
        if (before.size != next.size) return
        for (i in next.indices) {
            val d = next[i] - before[i]
            if (d != 0) next[i] = (before[i] + d * min(1f, 0.45f + abs(d) / 255f * 1.4f)).toInt()
        }
    }
}
