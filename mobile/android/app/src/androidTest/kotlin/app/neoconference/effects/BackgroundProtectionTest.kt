package app.neoconference.effects

import android.graphics.Bitmap
import android.graphics.Color
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch

/**
 * With a background chosen, the room never leaves the phone. The room here
 * is green, so one green picture is a failure, whichever frame it was.
 */
@RunWith(AndroidJUnit4::class)
class BackgroundProtectionTest {
    private var bench: Bench? = null
    private val protect = EffectParams(background = Room.RED)

    private fun bench(finders: Finders = FakeFinders()) = Bench(finders).also { bench = it }

    @After fun close() {
        bench?.close()
    }

    /** Not one frame with the room in it; an edge of a few points beside the person is the cut-out itself. */
    private fun assertNoRoom(b: Bench, what: String) {
        assertTrue("$what: nothing came out", b.seen.isNotEmpty())
        // A still picture sent many times is counted once.
        val green = b.seen.distinct().associateWith { Room.green(it.picture) }
        val worst = green.values.max()
        println("EFFECTS $what: ${b.seen.size} frames, worst green $worst")
        val bad = b.seen.indexOfFirst { green.getValue(it) > EDGE }
        if (bad >= 0) Bench.save("leak-${what.replace(' ', '-')}", b.seen[bad].picture)
        assertEquals("$what: frame $bad of ${b.seen.size} shows the room ($worst points)", -1, bad)
    }

    @Test fun theVeryFirstFrameIsSafe() {
        val b = bench(FakeFinders({ BlueFinder(delay = 400) }))
        b.engine.apply(protect)
        b.push(Room.picture())
        assertEquals(1, b.seen.size)
        assertEquals("the first frame shows the room", 0, Room.green(b.seen[0].picture))
        assertEquals("the first frame shows the person before they are cut out", 0, Room.blue(b.seen[0].picture))
        assertTrue("the first frame is not the background", Room.red(b.seen[0].picture) > Room.W * Room.H * 0.95)
        b.until("the person appears", Room.picture()) { Room.blue(b.seen.last().picture) > 180 * 360 * 0.9 }
        assertNoRoom(b, "first frames")
        val last = b.seen.last().picture
        Bench.save("protected", last)
        assertTrue("the person never appeared", Room.blue(last) > 180 * 360 * 0.9)
        assertTrue("the background is not there", Room.red(last) > Room.W * Room.H * 0.5)
    }

    @Test fun aMovingPersonLeavesNoSliverOfTheRoom() {
        val b = bench(FakeFinders({ BlueFinder(delay = 60) }))
        b.engine.apply(protect)
        b.settle(Room.picture(at = 20))
        b.seen.clear()
        b.play(3000) { Room.picture(at = 20 + (it * 28) % 420) }
        assertNoRoom(b, "moving person")
        // Shown while moving, too: not covered up to be safe.
        assertTrue(b.seen.count { Room.blue(it.picture) > 20_000 } > b.seen.size / 2)
    }

    /**
     * The next picture is started before the last is finished, and each still
     * goes out with its own outline: the finder here reads the first only
     * when the second is already waiting, with the person somewhere else.
     */
    @Test fun twoPicturesAtOnceKeepTheirOwnOutlines() {
        val good = BlueFinder()
        val gate = java.util.concurrent.Semaphore(0)
        val begun = java.util.concurrent.atomic.AtomicInteger()
        val ended = java.util.concurrent.atomic.AtomicInteger()
        val hold = java.util.concurrent.atomic.AtomicBoolean()
        val b = bench(FakeFinders({
            object : PersonFinder {
                override fun find(picture: Bitmap, timeMs: Long): PersonMask? {
                    begun.incrementAndGet()
                    if (hold.get()) gate.acquire()
                    return good.find(picture, timeMs).also { ended.incrementAndGet() }
                }
                override fun close() {}
            }
        }))
        fun wait(what: String, done: () -> Boolean) {
            val end = SystemClock.elapsedRealtime() + 10_000
            while (!done()) {
                assertTrue("never: $what", SystemClock.elapsedRealtime() < end)
                SystemClock.sleep(5)
            }
            SystemClock.sleep(50)
        }
        b.engine.apply(protect)
        b.settle(Room.picture(at = 220), more = 100)
        wait("nothing left to look at") { begun.get() == ended.get() }
        val before = begun.get()
        hold.set(true)
        b.push(Room.picture(at = 0))
        b.push(Room.picture(at = 440))
        wait("the first is begun") { begun.get() == before + 1 }
        gate.release()
        wait("the second is begun with no other picture from the camera") { begun.get() == before + 2 }
        gate.release()
        wait("both are finished") { ended.get() == before + 2 }
        hold.set(false)
        b.seen.clear()
        b.push(Room.picture(at = 220))
        b.push(Room.picture(at = 220))
        assertNoRoom(b, "two at once")
        val (first, second) = b.seen.map { it.picture }
        assertTrue("the first is not shown first", Color.blue(first.getPixel(90, 300)) > 150)
        assertTrue("the second is not shown after it", Color.blue(second.getPixel(530, 300)) > 150)
    }

    @Test fun aNewCameraIsSafeFromItsFirstFrame() {
        val b = bench(FakeFinders({ BlueFinder(delay = 120) }))
        b.engine.apply(protect)
        b.play(1000) { Room.picture() }
        b.seen.clear()
        val old = b.restart()
        // Another place: the last camera's mask would let this through.
        b.push(Room.picture(at = 440))
        assertEquals("the new camera's first frame", 0, Room.green(b.seen[0].picture))
        b.until("the person appears", Room.picture(at = 440)) { Room.blue(b.seen.last().picture) > 20_000 }
        assertNoRoom(b, "new camera")
        assertTrue(Room.blue(b.seen.last().picture) > 20_000)
        // The old track is still sending for a moment: it gets a plain frame.
        val f = Bench.frame(Room.picture())
        assertEquals("the camera let go of still shows the room", 0, Room.green(Bench.upright(old.onFrame(f))))
        f.release()
    }

    @Test fun aFinderThatFailsStaysSafeUntilRetry() {
        val finders = FakeFinders({ error("the model could not be read") })
        val b = bench(finders)
        b.engine.apply(protect)
        b.until("the failure is told", Room.picture()) { b.engine.status()["person"] == "failed" }
        b.play(300) { Room.picture() }
        assertNoRoom(b, "model will not load")
        assertEquals("failed", b.engine.status()["person"])
        assertEquals("load", b.engine.status()["reason"])

        finders.makePerson = { BlueFinder() }
        b.engine.retry()
        b.until("Retry works", Room.picture()) { Room.blue(b.seen.last().picture) > 20_000 }
        assertNoRoom(b, "after retry")
        assertEquals("on", b.engine.status()["person"])
        assertTrue("Retry did not bring the person back", Room.blue(b.seen.last().picture) > 20_000)
    }

    @Test fun aFinderThatBreaksInTheMiddleStaysSafe() {
        var broken = false
        val good = BlueFinder()
        val b = bench(FakeFinders({
            object : PersonFinder {
                override fun find(picture: Bitmap, timeMs: Long) = if (broken) error("inference") else good.find(picture, timeMs)
                override fun close() {}
            }
        }))
        b.engine.apply(protect)
        b.until("the person appears", Room.picture()) { Room.blue(b.seen.last().picture) > 20_000 }
        broken = true
        b.until("the failure is told", Room.picture(at = 440)) { b.engine.status()["person"] == "failed" }
        b.play(2300) { Room.picture(at = 440) }
        assertNoRoom(b, "breaks in the middle")
        assertEquals("failed", b.engine.status()["person"])
        assertEquals("still a picture of the person from before", 0, Room.blue(b.seen.last().picture))
    }

    @Test fun anUselessMaskIsNotAMask() {
        for ((what, mask) in listOf<Pair<String, () -> PersonMask?>>(
            "everything is the person" to { PersonMask(256, 256, FloatArray(256 * 256) { 1f }) },
            "not a number" to { PersonMask(256, 256, FloatArray(256 * 256) { Float.NaN }) },
            "no mask at all" to { null },
        )) {
            var answers = 0
            val b = bench(FakeFinders({ BlueFinder(instead = { answers++; mask() }) }))
            b.engine.apply(protect)
            // Long enough that its answers would have been used, however slow the machine.
            b.until("it has answered a few times", Room.picture()) { answers >= 4 }
            assertNoRoom(b, what)
            b.close()
            bench = null
        }
    }

    @Test fun beforeTheAppHasSaidWhatIsWantedNothingIsLetThrough() {
        val b = Bench(FakeFinders(), told = false).also { bench = it }
        b.play(200) { Room.picture() }
        assertNoRoom(b, "not told yet")
        b.engine.apply(EffectParams.OFF)
        b.push(Room.picture())
        assertTrue("still covered with everything off", Room.green(b.seen.last().picture) > 0)
    }

    /** A lamp the finder half believed in, away from the person: not shown. */
    @Test fun aSmallPatchOfTheRoomIsDropped() {
        val lamp = object : PersonFinder {
            override fun find(picture: Bitmap, timeMs: Long): PersonMask {
                val m = BlueFinder().find(picture, timeMs)!!
                for (y in 20..40) for (x in 200..215) m.values[y * m.w + x] = 0.9f
                return m
            }
            override fun close() {}
        }
        val b = bench(FakeFinders({ lamp }))
        b.engine.apply(protect)
        val out = b.settle(Room.picture())
        assertTrue("the person is gone too", Room.blue(out) > 180 * 360 * 0.9)
        assertTrue("the lamp shows", Color.green(out.getPixel(520, 100)) < 80)
    }

    /** The finder is as sure of this as of the person; it stands beside them, at the right. */
    private val jacket = object : PersonFinder {
        override fun find(picture: Bitmap, timeMs: Long): PersonMask {
            val m = BlueFinder().find(picture, timeMs)!!
            for (y in 40..139) for (x in 195..244) m.values[y * m.w + x] = 1f
            return m
        }
        override fun close() {}
    }
    private fun jacketShows(b: Bitmap) = Color.green(b.getPixel(550, 300)) > 150
    private fun personShows(b: Bitmap) = Color.blue(b.getPixel(310, 300)) > 150

    /** A jacket on a chair is hidden, somebody beside the person is not: a face tells which. */
    @Test fun aThingBesideThePersonIsHiddenAndSomebodyIsNot() {
        val person = FaceAt(0.48, 0.35, 0.1, 0.1)
        val beside = FaceAt(0.86, 0.45, 0.2, 0.2)
        val looked = java.util.concurrent.atomic.AtomicInteger()
        val finders = FakeFinders({ jacket })
        finders.who = { looked.incrementAndGet(); listOf(person) }
        val b = bench(finders)
        b.engine.apply(protect)
        b.settle(Room.picture(), more = 100)
        b.seen.clear()
        b.until("looked for faces", Room.picture()) { looked.get() >= 2 }
        assertTrue("the person is gone", b.seen.all { personShows(it.picture) })
        assertEquals("the jacket shows", 0, b.seen.count { jacketShows(it.picture) })
        assertEquals("nobody asked for makeup", "off", b.engine.status()["face"])

        finders.who = { listOf(person, beside) }
        b.until("somebody with a face shows", Room.picture()) { jacketShows(b.seen.last().picture) }
        // Looking away: no less a person.
        finders.who = { listOf(person) }
        b.play(2000) { Room.picture() }
        assertTrue("gone as soon as they look away", jacketShows(b.seen.last().picture))
        assertTrue(personShows(b.seen.last().picture))
    }

    /** What is found beside the person does not hold anything up, and is not for ever. */
    @Test fun facesThatCannotBeLookedForHideNobody() {
        val finders = FakeFinders({ jacket })
        finders.who = { error("the phone cannot") }
        val b = bench(finders)
        b.engine.apply(protect)
        b.until("everybody shows", Room.picture()) { b.seen.last().picture.let { jacketShows(it) && personShows(it) } }
        assertEquals("on", b.engine.status()["person"])
        assertEquals("nothing is told of it", null, b.engine.status()["reason"])
    }

    /** One person alone: no model is opened for nothing. */
    @Test fun nobodyIsLookedForWhenThereIsOnlyOne() {
        var looked = 0
        val finders = FakeFinders()
        finders.who = { looked++; emptyList() }
        val b = bench(finders)
        b.engine.apply(protect)
        b.settle(Room.picture(), more = 1500)
        assertEquals(0, looked)
    }

    /** The real finders, a phone on its side: two people stay, and a coat without a head goes. */
    @Test fun twoPeopleStayAndACoatGoes() {
        val p = Bench.picture("business-person.png", 720)
        fun scene(coat: Boolean) = Bitmap.createBitmap(1280, 720, Bitmap.Config.ARGB_8888).also {
            val c = android.graphics.Canvas(it)
            c.drawColor(Color.WHITE)
            c.drawBitmap(p, 60f, 0f, null)
            val at = android.graphics.RectF(760f, 72f, 760f + p.width * 0.9f, 720f)
            val from = if (coat) android.graphics.Rect(0, p.height * 36 / 100, p.width, p.height) else null
            if (coat) at.top += at.height() * 0.36f
            c.drawBitmap(p, from, at, android.graphics.Paint(android.graphics.Paint.FILTER_BITMAP_FLAG))
        }
        // Their jackets: the one at the camera, and the one beside them.
        fun dark(b: Bitmap, x: Int, y: Int) = b.getPixel(x, y).let { Color.red(it) < 110 }
        val both = scene(coat = false)
        val b = bench(MediaPipeFinders(Bench.context))
        b.engine.apply(protect)
        b.settle(both, more = 200)
        b.until("the second person shows", both) { dark(b.seen.last().picture, 860, 520) }
        b.play(500) { both }
        Bench.save("two-people", b.seen.last().picture)
        assertTrue("the one at the camera", dark(b.seen.last().picture, 150, 470))
        b.close()

        val coat = scene(coat = true)
        val other = bench(MediaPipeFinders(Bench.context))
        other.engine.apply(protect)
        other.settle(coat, more = 200)
        other.play(3000) { coat }
        Bench.save("a-coat", other.seen.last().picture)
        assertTrue("the one at the camera", dark(other.seen.last().picture, 150, 470))
        assertTrue("the coat shows", !dark(other.seen.last().picture, 860, 520))
    }

    /** A phone busy with something else: started afresh, nobody is told of a failure. */
    @Test fun aFinderThatHangsOnceComesBack() {
        val gate = CountDownLatch(1)
        var opened = 0
        val good = BlueFinder()
        val b = bench(FakeFinders({
            val mine = ++opened
            var looks = 0
            object : PersonFinder {
                override fun find(picture: Bitmap, timeMs: Long): PersonMask? {
                    if (mine == 1 && looks++ > 5) gate.await()
                    return good.find(picture, timeMs)
                }
                override fun close() {}
            }
        }))
        b.engine.apply(protect)
        b.until("it is started again", Room.picture()) {
            assertTrue("a failure was told", b.engine.status()["person"] != "failed")
            opened == 2
        }
        b.until("the person is back", Room.picture(at = 440)) { Room.blue(b.seen.last().picture) > 20_000 }
        gate.countDown()
        assertNoRoom(b, "hangs once")
    }

    @Test fun aFinderThatKeepsHangingIsGivenUpOn() {
        val gate = CountDownLatch(1)
        var looks = 0
        val good = BlueFinder()
        val b = bench(FakeFinders({
            object : PersonFinder {
                override fun find(picture: Bitmap, timeMs: Long): PersonMask? {
                    if (looks++ > 5) gate.await()
                    return good.find(picture, timeMs)
                }
                override fun close() {}
            }
        }))
        b.engine.apply(protect)
        b.until("it hangs", Room.picture()) { looks > 6 }
        b.until("it is given up on", Room.picture(at = 440)) { b.engine.status()["person"] == "failed" }
        // Now: looking through the pictures takes longer than the engine waits for a camera.
        assertEquals("stalled", b.engine.status()["reason"])
        gate.countDown()
        assertNoRoom(b, "hangs")
    }

    @Test fun whenDrawingItselfFailsAPlainFrameGoesOut() {
        val b = Bench(FakeFinders(), shared = { error("no graphics") }).also { bench = it }
        b.engine.apply(protect)
        b.until("the failure is told", Room.picture()) { b.engine.status()["reason"] == "graphics" }
        b.play(200) { Room.picture() }
        assertNoRoom(b, "no graphics")
        assertEquals("graphics", b.engine.status()["reason"])
        assertEquals(Room.W, b.seen.last().w)
        assertEquals(Room.H, b.seen.last().h)
    }

    /** An Error, not an Exception: it must not end the app, and the meeting with it. */
    @Test fun runningOutOfMemoryCostsTheEffectsNotTheMeeting() {
        val b = Bench(FakeFinders(), shared = { throw OutOfMemoryError("asked for by the test") }).also { bench = it }
        b.engine.apply(protect)
        b.until("the failure is told", Room.picture()) { b.engine.status()["reason"] == "graphics" }
        b.play(200) { Room.picture() }
        assertNoRoom(b, "out of memory")
    }

    /** What automatic quality goes by (Missed.kt). */
    @Test fun onlyPicturesReallyMissedCount() {
        fun after(n: Int, gapMs: Long, busy: (Int) -> Boolean = { false }) = Missed().apply {
            for (i in 0..n) picture((1 + i * gapMs) * 1_000_000, busy(i))
        }
        assertEquals("a slower camera misses nothing", 0f, after(200, 40).share, 0f)
        assertTrue("every other one", after(200, 40) { it % 2 == 1 }.share in 0.4f..0.6f)
        // Kept waiting by the drawing, the camera hands over two in three.
        val held = Missed()
        var at = 0L
        for (i in 0..200) { at += if (i % 2 == 0) 33 else 67; held.picture(at * 1_000_000, false) }
        assertTrue("dropped by the camera: ${held.share}", held.share > 0.3f)
        // The light goes: 30 a second becomes 15.
        val dim = after(100, 33)
        for (i in 1..45) dim.picture((3301L + i * 67) * 1_000_000, false)
        assertTrue("still counted three seconds after the light went: ${dim.share}", dim.share < 0.1f)
    }

    @Test fun aSlowFinderIsToldAsMissedPictures() {
        // Slow beside the drawing, which takes a tenth of a second on some emulators.
        val b = bench(FakeFinders({ BlueFinder(delay = 500) }))
        b.engine.apply(protect)
        b.until("missing pictures", Room.picture()) { b.engine.status()["missed"] as Double > 0.4 }
    }

    @Test fun blurFallsBackToAPlainFrameNotTheRoom() {
        var answers = 0
        val b = bench(FakeFinders({ BlueFinder(instead = { answers++; null }) }))
        b.engine.apply(EffectParams(background = BackgroundChoice.Blur(0.05f)))
        b.until("it has answered a few times", Room.picture()) { answers >= 4 }
        assertNoRoom(b, "blur without a mask")
    }

    /** As strong as the slider says, on a small picture as on a large one: a share of its height, as on the web. */
    @Test fun blurIsAsStrongAsItSaysAtEverySize() {
        for ((w, h) in listOf(640 to 480, 320 to 240)) for ((name, amount) in listOf("light" to 0.25f, "strong" to 0.9f)) {
            val p = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            android.graphics.Canvas(p).apply {
                val c = android.graphics.Paint()
                fun box(l: Float, t: Float, r: Float, b: Float, colour: Int) = drawRect(l * w, t * h, r * w, b * h, c.apply { color = colour })
                box(0f, 0f, 0.5f, 1f, Color.rgb(50, 50, 40))
                box(0.5f, 0f, 1f, 1f, Color.rgb(215, 215, 195))
                box(0.44f, 0.75f, 0.56f, 1f, Color.rgb(20, 30, 230))
            }
            val b = bench()
            b.engine.apply(EffectParams(background = BackgroundChoice.Blur(amount)))
            val out = b.settle(p, more = 100)
            val row = (0 until w).map { Color.green(out.getPixel(it, h / 5)) }
            fun at(share: Float) = row.indexOfFirst { it > 50 + (215 - 50) * share }
            // An edge blurred by s goes from 16% to 84% in 2 s.
            val spread = (at(0.84f) - at(0.16f)) / 2f / h
            val asked = 0.01f + amount * 0.075f
            println("EFFECTS blur $name ${w}x$h spread $spread, asked $asked")
            assertEquals("$name at ${w}x$h", asked, spread, asked * 0.2f)
            b.close()
            bench = null
        }
    }

    @Test fun aBackgroundPictureThatCannotBeReadIsAPlainColour() {
        val b = bench()
        b.engine.apply(EffectParams(background = BackgroundChoice.Custom("/nowhere/logo.png", false)))
        b.until("the person appears", Room.picture()) { Room.blue(b.seen.last().picture) > 20_000 }
        assertNoRoom(b, "missing picture")
        assertEquals(true, b.engine.status()["backgroundBroken"])
        assertTrue(Room.blue(b.seen.last().picture) > 20_000)
    }

    @Test fun turnedOnInTheMiddleItIsSafeFromThatFrame() {
        val b = bench(FakeFinders({ BlueFinder(delay = 200) }))
        b.play(300) { Room.picture() }
        assertTrue(Room.green(b.seen.last().picture) > 0)
        b.engine.apply(protect)
        b.seen.clear()
        b.until("the person appears", Room.picture()) { Room.blue(b.seen.last().picture) > 20_000 }
        assertNoRoom(b, "turned on")
    }

    @Test fun everyRotationComesOutTheRightWayUp() {
        for (turn in listOf(0, 90, 180, 270)) {
            val b = bench()
            b.engine.apply(protect)
            b.settle(Room.picture(at = 40), turn, more = 100)
            assertNoRoom(b, "rotation $turn")
            val s = b.seen.last()
            assertEquals(turn, s.rotation)
            assertEquals(Room.W, s.picture.width)
            // The person stands at the left, feet at the bottom.
            assertTrue("rotation $turn: no person at the bottom left", Color.blue(s.picture.getPixel(130, 440)) > 150)
            assertTrue("rotation $turn: no background at the top right", Color.red(s.picture.getPixel(500, 60)) > 150)
            b.close()
            bench = null
        }
    }

    /** A company's colours stay theirs: a look changes the person, not the replacement. */
    @Test fun aColourLookLeavesTheReplacementAlone() {
        val b = bench()
        b.engine.apply(protect)
        val plain = b.settle(Room.picture())
        b.engine.apply(protect.copy(lookId = "mono"))
        val mono = b.settle(Room.picture())
        assertEquals(plain.getPixel(500, 60), mono.getPixel(500, 60))
        assertEquals("the person is still in colour", 0, Room.blue(mono))
    }

    @Test fun withEverythingOffTheFrameIsNotTouched() {
        val finders = FakeFinders()
        val b = bench(finders)
        val f = Bench.frame(Room.picture())
        assertSame("a new frame was made with nothing on", f, b.tap.onFrame(f))
        f.release()
        b.play(300) { Room.picture() }
        assertEquals("a model was opened with nothing on", 0, finders.opened)
        assertTrue("graphics were started with nothing on", b.engine.resting)
    }

    @Test fun aTrialCameraNeverGivesOutTheRoom() {
        val b = bench()
        b.engine.apply(protect)
        val trial = b.engine.newTap()
        b.engine.setTrial(trial, true)
        val f = Bench.frame(Room.picture())
        assertEquals("while trying things out", 0, Room.green(Bench.upright(trial.onFrame(f))))
        b.engine.newTap()
        assertEquals("after another camera opened", 0, Room.green(Bench.upright(trial.onFrame(f))))
        f.release()
    }

    @Test fun everythingIsLetGoOf() {
        val b = bench()
        b.engine.apply(protect)
        b.play(600) { Room.picture() }
        assertTrue(!b.engine.resting)
        b.engine.apply(EffectParams.OFF)
        SystemClock.sleep(1100)
        b.engine.release()
        assertTrue(b.engine.resting)
        SystemClock.sleep(800)
        val left = Thread.getAllStackTraces().keys.map { it.name }.filter { it == "neo-effects-gl" || it == "neo-effects-person" }
        assertEquals("threads left running", emptyList<String>(), left)
    }

    private companion object {
        /** Two points along the person's 180 by 360 outline. */
        const val EDGE = 1800
    }
}
