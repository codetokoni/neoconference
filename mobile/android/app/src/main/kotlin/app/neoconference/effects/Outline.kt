package app.neoconference.effects

/**
 * Tidies the finder's outline of the person before it is used: the same sums
 * as src/lib/effects/outline.ts. Values are 0 to 255.
 */
internal object Outline {
    private const val CELLS = 64
    /** Sure enough to count as the person. */
    private const val SURE = 96
    /** A separate patch smaller than this share of the biggest is not a person. */
    private const val SMALL = 0.06f

    /**
     * Takes away small patches apart from the person: a chair or a lamp the
     * finder half believed in, which would show a piece of the room. Two
     * people both stay.
     */
    fun dropPatches(mask: IntArray, w: Int, h: Int) {
        val cw = w.toFloat() / CELLS
        val ch = h.toFloat() / CELLS
        val cell = BooleanArray(CELLS * CELLS)
        for (y in 0 until CELLS) for (x in 0 until CELLS) {
            var top = 0
            for (j in 0..1) for (i in 0..1) {
                top = maxOf(top, mask[((y + 0.25f + j * 0.5f) * ch).toInt() * w + ((x + 0.25f + i * 0.5f) * cw).toInt()])
            }
            cell[y * CELLS + x] = top >= SURE
        }
        val patch = IntArray(CELLS * CELLS)
        val sizes = arrayListOf(0)
        val stack = IntArray(CELLS * CELLS)
        for (i in cell.indices) {
            if (!cell[i] || patch[i] != 0) continue
            val id = sizes.size
            var size = 0
            var top = 0
            stack[top++] = i
            patch[i] = id
            while (top > 0) {
                val at = stack[--top]
                size++
                val x = at % CELLS
                for (n in intArrayOf(if (x > 0) at - 1 else -1, if (x < CELLS - 1) at + 1 else -1, at - CELLS, at + CELLS)) {
                    if (n < 0 || n >= cell.size || !cell[n] || patch[n] != 0) continue
                    patch[n] = id
                    stack[top++] = n
                }
            }
            sizes += size
        }
        val biggest = sizes.max()
        if (biggest == 0) return
        val keep = BooleanArray(sizes.size) { sizes[it] >= biggest * SMALL }
        if ((1 until keep.size).all { keep[it] }) return
        fun at(i: Int) = patch.getOrElse(i) { 0 }
        for (y in 0 until h) {
            val cy = minOf(CELLS - 1, (y / ch).toInt())
            for (x in 0 until w) {
                val i = cy * CELLS + minOf(CELLS - 1, (x / cw).toInt())
                // Its soft edge too, which reaches into the cells round it.
                var near = patch[i]
                if (near == 0) near = at(i + 1)
                if (near == 0) near = at(i - 1)
                if (near == 0) near = at(i + CELLS)
                if (near == 0) near = at(i - CELLS)
                if (near != 0 && !keep[near]) mask[y * w + x] = 0
            }
        }
    }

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
            if (d != 0) next[i] = (before[i] + d * minOf(1f, 0.45f + Math.abs(d) / 255f * 1.4f)).toInt()
        }
    }
}
