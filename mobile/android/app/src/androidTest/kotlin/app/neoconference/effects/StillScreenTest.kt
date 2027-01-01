package app.neoconference.effects

import android.graphics.Color
import android.view.Surface
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.cloudwebrtc.webrtc.StillScreen
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.webrtc.EglBase
import org.webrtc.SurfaceTextureHelper
import java.util.Collections

/** A shared screen on which nothing moves still gives a picture every second. */
@RunWith(AndroidJUnit4::class)
class StillScreenTest {
    private val egl = EglBase.create()
    private val helper = SurfaceTextureHelper.create("StillScreenTest", egl.eglBaseContext)
    private val times = Collections.synchronizedList(mutableListOf<Long>())
    private val still = StillScreen(helper) { times.add(it.timestampNs) }
    private lateinit var surface: Surface

    @Before
    fun setUp() {
        helper.setTextureSize(64, 64)
        helper.surfaceTexture.setDefaultBufferSize(64, 64)
        surface = Surface(helper.surfaceTexture)
        helper.startListening(still)
        still.start()
    }

    @After
    fun tearDown() {
        still.stop()
        helper.stopListening()
        surface.release()
        helper.dispose()
        egl.release()
    }

    private fun draw() {
        val canvas = surface.lockCanvas(null)
        canvas.drawColor(Color.RED)
        surface.unlockCanvasAndPost(canvas)
    }

    @Test
    fun onePictureIsSentAgainEverySecondWithItsOwnTime() {
        draw()
        Thread.sleep(4300)
        val got = times.toList()
        assertTrue("one and its repeats: ${got.size}", got.size in 4..5)
        got.zipWithNext { a, b -> assertTrue("apart ${(b - a) / 1e6} ms", b - a in 700_000_000L..2_100_000_000L) }
        assertTrue("the last is from now", System.nanoTime() - got.last() < 1_500_000_000L)
    }

    @Test
    fun aScreenThatMovesGetsNothingExtra() {
        repeat(25) { draw(); Thread.sleep(100) }
        assertTrue("sent ${times.size} for 25", times.size in 20..25)
    }

    @Test
    fun nothingBeforeTheFirstPictureAndNothingAfterTheEnd() {
        Thread.sleep(1500)
        assertEquals(0, times.size)
        draw()
        Thread.sleep(300)
        still.stop()
        val before = times.size
        assertEquals(1, before)
        Thread.sleep(1500)
        assertEquals(before, times.size)
    }
}
