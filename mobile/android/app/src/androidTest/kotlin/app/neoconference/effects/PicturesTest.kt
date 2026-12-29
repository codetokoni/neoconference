package app.neoconference.effects

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.media.ExifInterface
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.RandomAccessFile

/** Own background pictures: what is taken, what is refused, what is kept. */
@RunWith(AndroidJUnit4::class)
class PicturesTest {
    private val pictures = Pictures(Bench.context)
    private val from = File(Bench.context.cacheDir, "pictures-test").apply { mkdirs() }

    @After fun clean() {
        from.deleteRecursively()
        for (id in listOf("test-a", "test-b")) pictures.remove(id)
    }

    private fun made(name: String, w: Int, h: Int, format: Bitmap.CompressFormat = Bitmap.CompressFormat.JPEG): File {
        val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        // Red on the left; the rest see-through where the format has that.
        Canvas(b).drawRect(0f, 0f, w / 2f, h.toFloat(), Paint().apply { color = Color.RED })
        return File(from, name).also { f -> f.outputStream().use { b.compress(format, 90, it) } }
    }

    @Test fun aPhotoIsKeptUprightAndWithoutWhereItWasTaken() {
        val f = made("photo.jpg", 640, 480)
        ExifInterface(f.path).apply {
            setAttribute(ExifInterface.TAG_ORIENTATION, "6")
            setAttribute(ExifInterface.TAG_GPS_LATITUDE, "6/1,27/1,0/1")
            setAttribute(ExifInterface.TAG_GPS_LATITUDE_REF, "N")
            setAttribute(ExifInterface.TAG_GPS_LONGITUDE, "3/1,23/1,0/1")
            setAttribute(ExifInterface.TAG_GPS_LONGITUDE_REF, "E")
            saveAttributes()
        }
        assertNotNull("the test's own photo has no place in it", ExifInterface(f.path).getAttribute(ExifInterface.TAG_GPS_LATITUDE))
        assertNull(pictures.add(f.path, "test-a"))
        val kept = pictures.file("test-a")!!
        val b = BitmapFactory.decodeFile(kept.path)
        assertEquals(480 to 640, b.width to b.height)
        assertTrue("turned the wrong way", Color.green(b.getPixel(240, 40)) < 60)
        assertNull(ExifInterface(kept.path).getAttribute(ExifInterface.TAG_GPS_LATITUDE))

        pictures.remove("test-a")
        assertTrue("still there after deleting", !kept.exists())
    }

    @Test fun aSeeThroughLogoIsPutOnWhite() {
        assertNull(pictures.add(made("logo.png", 800, 400, Bitmap.CompressFormat.PNG).path, "test-b"))
        val b = BitmapFactory.decodeFile(pictures.file("test-b")!!.path)
        assertTrue(Color.green(b.getPixel(700, 200)) > 240 && Color.blue(b.getPixel(700, 200)) > 240)
    }

    @Test fun whatCannotBeUsedIsRefusedWithAReason() {
        assertEquals("small", pictures.add(made("small.jpg", 300, 170).path, "test-a"))
        val text = File(from, "not-a-picture.jpg").apply { writeText("hello") }
        assertEquals("type", pictures.add(text.path, "test-a"))
        val heavy = File(from, "heavy.jpg")
        RandomAccessFile(heavy, "rw").use { it.setLength(16L * 1024 * 1024) }
        assertEquals("heavy", pictures.add(heavy.path, "test-a"))
        // The head says it is a picture; the rest is missing.
        val whole = made("cut.png", 800, 600, Bitmap.CompressFormat.PNG).readBytes()
        val cut = File(from, "cut.png").apply { writeBytes(whole.copyOf(60)) }
        assertNotNull(pictures.add(cut.path, "test-a"))
        assertEquals("read", pictures.add(File(from, "nothing").path, "test-a"))
        assertTrue("something was kept", !pictures.file("test-a")!!.exists())
        // An id is a name, never a way to another file.
        assertNull(pictures.file("../test-a"))
        assertEquals("read", pictures.add(made("ok.jpg", 640, 480).path, "../../escape"))
    }

    @Test fun everyThumbnailDraws() {
        for ((kind, id) in listOf("lens" to "crown", "background" to "office", "background" to "hills", "look" to "mono")) {
            val bytes = Thumbnails.make(Bench.context, pictures, kind, id)!!
            val b = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            assertTrue("$kind $id", b.width in 100..260 && bytes.size < 80_000)
        }
        assertNull(Thumbnails.make(Bench.context, pictures, "picture", "deleted"))
    }
}
