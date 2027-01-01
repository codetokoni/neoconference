package app.neoconference.effects

import android.graphics.Bitmap
import android.graphics.Color
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.sqrt

/** The real models on real pictures of faces, checked by the colour of the points they should and should not change. */
@RunWith(AndroidJUnit4::class)
class FaceEffectsTest {
    private var bench: Bench? = null
    private fun bench(finders: Finders = MediaPipeFinders(Bench.context)) = Bench(finders).also { bench = it }

    @After fun close() {
        bench?.close()
    }

    private val red = EffectParams.Tint(0xFFB01428.toInt(), 1f)

    private fun points(b: Bitmap): FloatArray {
        val f = MediaPipeFinders(Bench.context).face()
        return checkNotNull(f.find(b, 1)) { "no face found" }.also { f.close() }
    }

    private fun face(b: Bitmap) = FaceShape(points(b), b.width.toFloat() / b.height)

    /** Average colour of the 5 by 5 points around (x, y), given 0 to 1. */
    private fun at(b: Bitmap, x: Float, y: Float): FloatArray {
        val out = FloatArray(3)
        for (dy in -2..2) for (dx in -2..2) {
            val c = b.getPixel(((x * b.width).toInt() + dx).coerceIn(0, b.width - 1), ((y * b.height).toInt() + dy).coerceIn(0, b.height - 1))
            out[0] += Color.red(c) / 25f
            out[1] += Color.green(c) / 25f
            out[2] += Color.blue(c) / 25f
        }
        return out
    }

    private fun FaceShape.colour(b: Bitmap, i: Int) = at(b, x(i), y(i))
    private fun FaceShape.mid(b: Bitmap, i: Int, j: Int) = at(b, (x(i) + x(j)) / 2, (y(i) + y(j)) / 2)
    private fun far(a: FloatArray, b: FloatArray) = sqrt((0..2).sumOf { ((a[it] - b[it]) * (a[it] - b[it])).toDouble() }).toFloat()
    private fun lum(c: FloatArray) = 0.299f * c[0] + 0.587f * c[1] + 0.114f * c[2]
    private fun hue(c: FloatArray) = Math.toDegrees(atan2(sqrt(3.0) * (c[1] - c[2]), (2.0 * c[0] - c[1] - c[2]))).toFloat()
    private fun redness(c: FloatArray) = c[0] / (c[0] + c[1] + c[2])

    /** What the picture looks like after the trip with nothing done to it. */
    private fun untouched(p: Bitmap): Bitmap {
        val f = Bench.frame(p)
        return Bench.upright(f).also { f.release() }
    }

    @Test fun lipColourKeepsOffTeethAndTheInsideOfTheMouth() {
        val p = Bench.picture("portrait.jpg")
        val f = face(p)
        val before = untouched(p)
        val b = bench()
        b.engine.apply(EffectParams(lipstick = red))
        val after = b.settle(p)
        Bench.save("lips-before", before)
        Bench.save("lips", after)
        assertTrue("this picture's mouth must be open: ${f.mouthOpen}", f.mouthOpen > 0.02f)
        // Middle of the upper and lower lip.
        for ((o, i) in listOf(0 to 13, 17 to 14, 37 to 82, 84 to 87, 314 to 317)) {
            val x = f.mid(before, o, i)
            val y = f.mid(after, o, i)
            println("EFFECTS lip $o-$i ${x.toList()} -> ${y.toList()}")
            assertTrue("lip at $o-$i was not coloured: ${far(x, y)}", far(x, y) > 14 && redness(y) > redness(x))
        }
        // Between the lips: the teeth.
        for ((u, l) in listOf(13 to 14, 82 to 87, 312 to 317, 81 to 178, 311 to 402)) {
            val x = f.mid(before, u, l)
            val y = f.mid(after, u, l)
            println("EFFECTS teeth $u-$l ${x.toList()} -> ${y.toList()}")
            assertTrue("teeth at $u-$l changed by ${far(x, y)}", far(x, y) < 9)
        }
        // And nowhere else on the face.
        for (i in listOf(50, 280, 151, 1, 152)) assertTrue("point $i changed", far(f.colour(before, i), f.colour(after, i)) < 8)
    }

    /**
     * A light in front of the face shines on the lips, bright and nearly
     * colourless as teeth are. Seen on a real face: a pale hole with a hard
     * edge in the lipstick.
     */
    @Test fun lipstickCoversTheShineOnALip() {
        val whole = Bench.picture("portrait.jpg", 1024)
        val side = whole.width / 2
        val p = Bitmap.createScaledBitmap(Bitmap.createBitmap(whole, whole.width / 4, 0, side, side), 720, 720, true)
        val pts = points(p)
        val f = FaceShape(pts, p.width.toFloat() / p.height)
        // On the thickest part of the lower lip, within it.
        val x = (f.x(17) + f.x(14)) / 2 * p.width
        val y = (f.y(17) + f.y(14)) / 2 * p.height
        val thick = f.distance(17, 14) * p.height
        android.graphics.Canvas(p).drawOval(
            x - thick, y - thick * 0.2f, x + thick, y + thick * 0.2f,
            android.graphics.Paint().apply { color = Color.rgb(214, 200, 198) },
        )
        val b = bench(FakeFinders(makeFace = {
            object : FaceFinder {
                override fun find(picture: Bitmap, timeMs: Long) = pts
                override fun close() {}
            }
        }))
        b.engine.apply(EffectParams(lipstick = red))
        val before = untouched(p)
        val after = b.settle(p)
        Bench.save("lip-shine", after)
        for (dx in listOf(-0.6f, 0f, 0.6f)) {
            val at = before.getPixel((x + dx * thick).toInt(), y.toInt())
            val now = after.getPixel(((x + dx * thick) / p.width * after.width).toInt(), (y / p.height * after.height).toInt())
            println("EFFECTS shine at $dx: ${Integer.toHexString(at)} -> ${Integer.toHexString(now)}")
            assertTrue("the shine at $dx was left bare", Color.green(at) - Color.green(now) > 60)
        }
    }

    /**
     * A drawn mouth, wide open, with dull yellowish teeth right up to the
     * lips: nothing about their colour says "teeth". And the lip's edge a
     * little further out than the points say, as it is on real faces.
     */
    @Test fun anOpenMouthsTeethAreNotTintedHoweverDull() {
        val outer = intArrayOf(61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185)
        val inner = intArrayOf(78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191)
        // The face alone, as large as on a phone held in the hand: a lip is
        // then some thirty points thick, enough to tell where its edge is.
        val whole = Bench.picture("portrait.jpg", 1024)
        val side = whole.width / 2
        val p = Bitmap.createScaledBitmap(Bitmap.createBitmap(whole, whole.width / 4, 0, side, side), 720, 720, true)
        val pts = points(p)
        // The jaw drops: the lower lip goes down, most in the middle.
        for (row in listOf(outer, inner)) for (n in 1..9) pts[row[n] * 3 + 1] += 0.06f * (1 - abs(n - 5) / 5f)
        val f = FaceShape(pts, p.width.toFloat() / p.height)
        for (off in listOf(0f, 0.12f, 0.24f)) {
            fun path(ids: IntArray, towards: IntArray, by: Float) = android.graphics.Path().apply {
                for (n in ids.indices) {
                    val x = (f.x(ids[n]) + (f.x(towards[n]) - f.x(ids[n])) * by) * p.width
                    val y = (f.y(ids[n]) + (f.y(towards[n]) - f.y(ids[n])) * by) * p.height
                    if (n == 0) moveTo(x, y) else lineTo(x, y)
                }
                close()
            }
            val mouth = path(inner, outer, off)
            val drawn = p.copy(Bitmap.Config.ARGB_8888, true)
            val dull = android.graphics.Paint().apply { color = Color.rgb(176, 156, 122) }
            android.graphics.Canvas(drawn).apply {
                drawPath(path(outer, inner, 0f), android.graphics.Paint().apply { color = Color.rgb(170, 104, 98) })
                drawPath(mouth, dull)
            }
            // Where there is nothing but teeth. Up to a point or so from the
            // drawn edge, where tint would show; further off in power
            // saving, whose smaller picture mixes the two.
            fun only(clear: Float) = Bitmap.createBitmap(p.width, p.height, Bitmap.Config.ARGB_8888).also { android.graphics.Canvas(it).apply {
                drawPath(mouth, dull)
                drawPath(mouth, android.graphics.Paint().apply {
                    style = android.graphics.Paint.Style.STROKE
                    strokeWidth = clear * 2
                    xfermode = android.graphics.PorterDuffXfermode(android.graphics.PorterDuff.Mode.CLEAR)
                })
            } }
            val before = untouched(drawn)
            for ((name, q) in listOf("balanced" to QualityParams(), "saver" to QualityParams(360, 100, false, 55))) {
                val b = bench(FakeFinders(makeFace = {
                    object : FaceFinder {
                        override fun find(picture: Bitmap, timeMs: Long) = pts
                        override fun close() {}
                    }
                }))
                b.engine.setQuality(q)
                b.engine.apply(EffectParams(lipstick = red, gloss = 1f))
                val got = b.settle(drawn)
                val after = Bitmap.createScaledBitmap(got, p.width, p.height, true)
                Bench.save("mouth-$name-$off", got)
                val only = only(if (name == "saver") 4f else 1.5f)
                var teeth = 0
                var tinted = 0
                for (y in 0 until p.height) for (x in 0 until p.width) {
                    if (Color.alpha(only.getPixel(x, y)) != 255) continue
                    teeth++
                    val c = before.getPixel(x, y)
                    val d = after.getPixel(x, y)
                    if (Color.green(c) - Color.green(d) > 24) tinted++
                }
                val thick = f.distance(17, 14) * p.height
                println("EFFECTS lower lip ${thick.toInt()} points thick; mouth open ${(f.distance(14, 13) * p.height).toInt()}")
                println("EFFECTS open mouth $name, edge off by $off: $tinted of $teeth points of teeth tinted")
                assertTrue("no teeth to look at: $teeth", teeth > 400)
                assertTrue("$name, $off: $tinted of $teeth points of the teeth are tinted", tinted <= teeth / 200)
                assertTrue("$name: the lip lost its colour", far(f.mid(before, 17, 14), f.mid(after, 17, 14)) > 14)
                b.close()
                bench = null
            }
        }
    }

    /** Power saving: every second picture of a camera at 30 a second, whatever is on. */
    @Test fun powerSavingSendsFifteenPicturesASecond() {
        val p = Bench.picture("portrait.jpg", 320)
        val pts = points(p)
        val all = PersonMask(256, 256, FloatArray(65536) { if (it % 256 in 60..200) 1f else 0f })
        for ((name, fx) in listOf(
            "makeup" to EffectParams(lipstick = red),
            "background" to EffectParams(background = Room.RED),
            "a colour" to EffectParams(lookId = "warm"),
            "something moving" to EffectParams(sceneLens = "hearts"),
        )) {
            val b = bench(FakeFinders({ BlueFinder(instead = { all }) }, {
                object : FaceFinder {
                    override fun find(picture: Bitmap, timeMs: Long) = pts
                    override fun close() {}
                }
            }))
            b.engine.setQuality(QualityParams(180, 100, false, 55))
            b.engine.apply(fx)
            b.settle(p)
            // Each picture of the camera is a little different, so that no two that are sent are the same by chance.
            val cameras = List(8) { n ->
                p.copy(Bitmap.Config.ARGB_8888, true).also { android.graphics.Canvas(it).drawColor(Color.argb(40, n * 36, 0, 0)) }
            }
            // Two seconds of a camera at 30 a second, however long they take here.
            var time = SystemClock.elapsedRealtime()
            b.engine.pace = { time }
            b.seen.clear()
            for (n in 0 until 60) {
                time += 33
                b.push(cameras[n % 8])
                // The finders answer at once, but on a thread of their own.
                SystemClock.sleep(40)
            }
            var changes = 0
            for (i in 1 until b.seen.size) if (b.seen[i] !== b.seen[i - 1]) changes++
            println("EFFECTS power saving, $name: $changes new pictures of ${b.seen.size}")
            assertEquals(60, b.seen.size)
            assertTrue("$name: $changes new pictures in two seconds", changes in 27..31)
            b.close()
            bench = null
        }
    }

    @Test fun closedLipsAreColouredRightAcross() {
        val p = Bench.picture("business-person.png")
        val f = face(p)
        val before = untouched(p)
        val b = bench()
        b.engine.apply(EffectParams(lipstick = red))
        val after = b.settle(p)
        Bench.save("lips-closed", after)
        for ((o, i) in listOf(0 to 13, 17 to 14)) assertTrue("lip $o-$i", far(f.mid(before, o, i), f.mid(after, o, i)) > 14)
    }

    @Test fun makeupSurvivesABackgroundChange() {
        val p = Bench.picture("portrait.jpg")
        val f = face(p)
        val before = untouched(p)
        val b = bench()
        b.engine.apply(EffectParams(lipstick = red))
        b.settle(p)
        for ((name, bg) in listOf("colour" to BackgroundChoice.Colour(0xFF00B140.toInt()), "office" to BackgroundChoice.Preset("office"), "blur" to BackgroundChoice.Blur(0.9f))) {
            b.engine.apply(EffectParams(lipstick = red, background = bg))
            val after = b.settle(p, more = 1500)
            Bench.save("lips-on-$name", after)
            assertTrue("$name: lipstick gone", far(f.mid(before, 17, 14), f.mid(after, 17, 14)) > 14)
            if (name != "blur") assertTrue("$name: background not replaced", far(at(before, 0.04f, 0.1f), at(after, 0.04f, 0.1f)) > 20)
            assertTrue("$name: the face was cut away", far(f.colour(before, 1), f.colour(after, 1)) < 14)
        }
    }

    /** Light and smoothing keep each person's own colour: the hue stays, and light skin and dark skin gain alike. */
    @Test fun lightAndSmoothingKeepSkinTone() {
        fun darker(b: Bitmap, k: Float): Bitmap {
            val px = IntArray(b.width * b.height)
            b.getPixels(px, 0, b.width, 0, 0, b.width, b.height)
            for (i in px.indices) px[i] = Color.rgb((Color.red(px[i]) * k).toInt(), (Color.green(px[i]) * k * 0.94f).toInt(), (Color.blue(px[i]) * k * 0.88f).toInt())
            return Bitmap.createBitmap(px, b.width, b.height, Bitmap.Config.ARGB_8888)
        }
        val medium = Bench.picture("portrait.jpg")
        for ((name, p) in listOf("light" to Bench.picture("business-person.png"), "medium" to medium, "dark" to darker(medium, 0.55f))) {
            val f = face(p)
            val before = untouched(p)
            val b = bench()
            b.engine.apply(EffectParams(smooth = 0.6f, blemish = 0.6f, light = 1f, underEye = 0.5f))
            val after = b.settle(p)
            Bench.save("touch-up-$name-before", before)
            Bench.save("touch-up-$name", after)
            for (i in listOf(50, 280, 151, 205, 425)) {
                val x = f.colour(before, i)
                val y = f.colour(after, i)
                val gain = lum(y) / lum(x)
                println("EFFECTS skin $name $i ${x.toList()} -> ${y.toList()} gain $gain hue ${hue(x)} -> ${hue(y)}")
                assertTrue("$name $i: hue moved ${hue(x)} to ${hue(y)}", abs(hue(x) - hue(y)) < 6)
                assertTrue("$name $i: brightness changed by $gain", gain in 0.95f..1.3f)
                // Not washed out: as colourful for its brightness as it was.
                val s0 = (x.max() - x.min()) / x.max()
                val s1 = (y.max() - y.min()) / y.max()
                assertTrue("$name $i: washed out, $s0 to $s1", s1 > s0 * 0.85f)
            }
            b.close()
            bench = null
        }
    }

    @Test fun smoothingCalmsSkinAndLeavesEyesAlone() {
        val p = Bench.picture("portrait.jpg")
        val f = face(p)
        val before = untouched(p)
        val b = bench()
        b.engine.apply(EffectParams(smooth = 1f))
        val after = b.settle(p)
        fun rough(b: Bitmap, i: Int): Double {
            val x = (f.x(i) * b.width).toInt()
            val y = (f.y(i) * b.height).toInt()
            var sum = 0.0
            for (dy in -9..9) for (dx in -9..9) sum += abs(Color.green(b.getPixel(x + dx, y + dy)) - Color.green(b.getPixel(x + dx + 2, y + dy)))
            return sum / 361
        }
        for (i in listOf(50, 280)) assertTrue("cheek $i: ${rough(before, i)} -> ${rough(after, i)}", rough(after, i) < rough(before, i) * 0.8)
        // The open eye itself: between the lids, not the skin above them.
        for ((u, l) in listOf(159 to 145, 386 to 374)) {
            val x = ((f.x(u) + f.x(l)) / 2 * p.width).toInt()
            val y = ((f.y(u) + f.y(l)) / 2 * p.height).toInt()
            var most = 0
            for (dy in -3..3) for (dx in -6..6) most = maxOf(most, abs(Color.green(before.getPixel(x + dx, y + dy)) - Color.green(after.getPixel(x + dx, y + dy))))
            println("EFFECTS eye $u-$l changed by at most $most")
            assertTrue("eye $u-$l changed by $most", most <= 10)
        }
    }

    @Test fun aLostFaceTakesItsLensWithItAndKeepsTheBackground() {
        var there = true
        val p = Bench.picture("portrait.jpg")
        val points = points(p)
        val b = bench(FakeFinders({ BlueFinder(instead = { PersonMask(256, 256, FloatArray(65536) { if (it % 256 in 60..200) 1f else 0f }) }) }, {
            object : FaceFinder {
                override fun find(picture: Bitmap, timeMs: Long) = if (there) points else null
                override fun close() {}
            }
        }))
        b.engine.apply(EffectParams(faceLens = "masquerade", background = Room.RED))
        val worn = b.settle(p)
        val f = FaceShape(points, p.width.toFloat() / p.height)
        val bare = untouched(p)
        // Beside the outer corner of an eye, where the mask is solid.
        assertTrue("the mask is not worn", far(f.colour(worn, 143), f.colour(bare, 143)) > 40)
        there = false
        b.until("the face is lost", p) { b.engine.status()["face"] == "none" }
        b.play(400) { p }
        b.play(120) { p }
        val gone = b.seen.last().picture
        assertTrue("the mask stayed after the face left", far(f.colour(gone, 143), f.colour(bare, 143)) < 12)
        assertTrue("the background went with it", at(gone, 0.03f, 0.5f)[0] > 150)
        assertEquals("none", b.engine.status()["face"])
    }

    @Test fun whenOnlyFaceFindingFailsTheBackgroundStays() {
        val b = bench(FakeFinders())
        b.engine.apply(EffectParams(lipstick = red, headLens = "crown", background = Room.RED))
        b.until("face finding fails", Room.picture()) { b.engine.status()["face"] == "failed" }
        b.until("the person is cut out", Room.picture()) { Room.blue(b.seen.last().picture) > 20_000 }
        assertEquals("on", b.engine.status()["person"])
        assertTrue(b.seen.all { Room.green(it.picture) < 1800 })
        assertTrue(Room.blue(b.seen.last().picture) > 20_000 && Room.red(b.seen.last().picture) > 100_000)
    }

    /** Every lens, look and background, drawn and saved to be looked at. */
    @Test fun everyChoiceDraws() {
        val p = Bench.picture("portrait.jpg", 640)
        val b = bench()
        val base = untouched(p)
        fun draws(name: String, fx: EffectParams) {
            b.engine.apply(fx)
            val out = b.settle(p, more = 500)
            Bench.save("all-$name", out)
            var changed = 0
            for (y in 0 until p.height step 4) for (x in 0 until p.width step 4) {
                val c = out.getPixel(x, y)
                val d = base.getPixel(x, y)
                if (abs(Color.red(c) - Color.red(d)) + abs(Color.green(c) - Color.green(d)) + abs(Color.blue(c) - Color.blue(d)) > 18) changed++
            }
            assertTrue("$name changed nothing ($changed)", changed > 12)
        }
        fun tint(c: Long, a: Float = 1f) = EffectParams.Tint(c.toInt(), a)
        for (id in listOf("glasses-round", "glasses-square", "glasses-half", "sunglasses", "aviators", "glasses-heart")) draws(id, EffectParams(eyesLens = id))
        for (id in listOf("fedora", "beanie", "crown", "party-hat", "cat-ears", "headphones")) draws(id, EffectParams(headLens = id))
        for (id in listOf("masquerade", "cat-face")) draws(id, EffectParams(faceLens = id))
        for (id in listOf("hearts", "sparkles", "confetti", "balloons")) draws(id, EffectParams(sceneLens = id))
        for (id in listOf("natural", "studio", "warm", "cool", "cinematic", "portrait", "mono", "vintage", "golden", "contrast", "soft")) draws("look-$id", EffectParams(lookId = id))
        for (id in listOf("office", "library", "gradient", "modern-office", "boardroom", "studio", "lounge", "conference", "hills", "seaside")) draws("bg-$id", EffectParams(background = BackgroundChoice.Preset(id)))
        draws("eyeshadow", EffectParams(eyeshadow = tint(0xFF8C5A2C)))
        draws("eyeliner", EffectParams(eyeliner = tint(0xFF0C0B0D)))
        draws("blush", EffectParams(blush = tint(0xFFCF5F70)))
        draws("brows", EffectParams(brows = 1f))
        draws("highlighter", EffectParams(highlighter = 1f))
        draws("glam", EffectParams(lipstick = red, blush = tint(0xFFA63A58, 0.4f), eyeshadow = tint(0xFF3B3842, 0.6f), eyeliner = tint(0xFF0C0B0D, 0.7f), gloss = 0.3f, brows = 0.45f, foundation = 0.4f, highlighter = 0.45f))
        draws("low-light", EffectParams(lowLight = 0.7f))
        draws("glow", EffectParams(glow = 0.8f))
    }

    /** Not a pass or fail: how long a frame takes here, for the report. */
    @Test fun timings() {
        val p = Bench.picture("portrait.jpg", 1280)
        for ((name, fx) in listOf(
            "background" to EffectParams(background = BackgroundChoice.Blur(0.55f)),
            "makeup" to EffectParams(smooth = 0.4f, lipstick = red),
            "everything" to EffectParams(smooth = 0.4f, light = 0.4f, lipstick = red, eyesLens = "aviators", headLens = "crown", lookId = "warm", background = BackgroundChoice.Preset("office")),
        )) for ((q, params) in listOf("balanced" to QualityParams(), "saver" to QualityParams(360, 100, false, 55))) {
            val b = bench()
            b.engine.setQuality(params)
            b.engine.apply(fx)
            b.settle(p, more = 100)
            b.keep = false
            val t = SystemClock.elapsedRealtime()
            val n0 = b.tap.frames
            b.play(4000) { p }
            val n = b.tap.frames - n0
            println("EFFECTS time $name/$q ${p.width}x${p.height}: ${b.engine.status()} over $n frames in ${SystemClock.elapsedRealtime() - t} ms")
            b.close()
            bench = null
        }
    }
}
