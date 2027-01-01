package app.neoconference.effects

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Who stays in the picture is worked out twice, here and for the web, and is
 * tested there case by case (videoEffects.smoke.ts). This holds the two
 * together: the same made-up scenes, and the same sum of what comes out.
 */
@RunWith(AndroidJUnit4::class)
class OutlineTest {
    @Test fun theSameAsTheWeb() {
        var seed = 7L
        fun next(n: Int): Int {
            seed = seed * 16807 % 2147483647
            return (seed % n).toInt()
        }
        val people = People()
        var sum = 0L
        for (i in 0 until 400) {
            val w = 256
            val h = if (i % 50 < 25) 144 else 256
            val m = IntArray(w * h)
            repeat(3 + next(4)) {
                val x = next(w - 8)
                val y = next(h - 8)
                val v = 60 + next(196)
                val bw = 4 + next(minOf(110, w - x - 4))
                val bh = 4 + next(minOf(130, h - y - 4))
                for (j in y until y + bh) m.fill(v, j * w + x, j * w + x + bw)
            }
            val faces = if (next(3) != 0) List(next(3)) {
                FaceAt.of(next(1000) / 1000.0, next(1000) / 1000.0, 10.0 + next(60), w.toDouble(), h.toDouble())
            } else null
            if (i % 90 == 89) people.reset()
            people.keep(m, w, h, faces, i * 700.0)
            for (v in m) sum = (sum * 31 + v) % 1000003
            sum = (sum * 31 + if (people.asking) 1 else 0) % 1000003
        }
        assertEquals(369728L, sum)
    }
}
