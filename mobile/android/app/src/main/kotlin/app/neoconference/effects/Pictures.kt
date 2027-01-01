package app.neoconference.effects

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.pow

/**
 * The person's own background pictures: files in the app's own folder, on
 * this phone only. The rules are the website's (`pictureProblem` in
 * src/lib/effects/effectsStore.ts).
 */
internal class Pictures(context: Context) {
    val folder = File(context.filesDir, "effects")

    fun file(id: String): File? = if (id.matches(Regex("[a-z0-9-]{1,60}"))) File(folder, "$id.jpg") else null

    /**
     * Checks a chosen file and keeps its own copy: upright, no larger than is
     * useful, on white if it was see-through, and without what a camera
     * writes into a photo (where it was taken). Returns why not, or null.
     */
    fun add(from: String, id: String): String? {
        val source = File(from)
        val to = file(id) ?: return "read"
        if (!source.isFile) return "read"
        if (source.length() > MAX_BYTES) return "heavy"
        val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(from, o)
        if (o.outMimeType !in TYPES) return "type"
        val w = maxOf(o.outWidth, o.outHeight)
        if (minOf(o.outWidth, o.outHeight) < MIN_SHORT || w < MIN_LONG) return "small"
        if (w > MAX_SIDE) return "large"
        val part = File(folder, "$id.part")
        return try {
            val b = BackgroundArt.custom(from) ?: return "read"
            val flat = Bitmap.createBitmap(b.width, b.height, Bitmap.Config.ARGB_8888)
            Canvas(flat).apply {
                drawColor(Color.WHITE)
                drawBitmap(b, 0f, 0f, null)
            }
            folder.mkdirs()
            val written = part.outputStream().use { flat.compress(Bitmap.CompressFormat.JPEG, 90, it) }
            if (written && part.renameTo(to)) null else "full"
        } catch (e: java.io.IOException) {
            // Opened, but would not be written: no room, usually.
            if (part.exists()) "full" else "read"
        } catch (e: Throwable) {
            "read"
        } finally {
            part.delete()
        }
    }

    fun remove(id: String) {
        file(id)?.delete()
    }

    private companion object {
        const val MAX_BYTES = 15L * 1024 * 1024
        const val MIN_LONG = 320
        const val MIN_SHORT = 180
        const val MAX_SIDE = 12_000
        val TYPES = setOf("image/jpeg", "image/png", "image/webp")
    }
}

/** Small pictures for the picker. */
internal object Thumbnails {
    fun make(context: Context, pictures: Pictures, kind: String, id: String): ByteArray? {
        val full = when (kind) {
            "lens" -> LensArt.draw(id)
            "background" -> BackgroundArt.preset(context, id)
            "picture" -> pictures.file(id)?.let { BackgroundArt.custom(it.path) }
            "look" -> BackgroundArt.preset(context, "hills")
            else -> null
        } ?: return null
        val k = minOf(1f, 260f / maxOf(full.width, full.height))
        var small = Bitmap.createScaledBitmap(full, (full.width * k).toInt(), (full.height * k).toInt(), true)
        if (kind == "look") small = graded(small, Look.of(id))
        return ByteArrayOutputStream().use {
            small.compress(if (kind == "lens") Bitmap.CompressFormat.PNG else Bitmap.CompressFormat.JPEG, 85, it)
            it.toByteArray()
        }
    }

    /** `colourLook` of Shaders.kt, for one small picture. */
    private fun graded(from: Bitmap, look: Look): Bitmap {
        val w = from.width
        val h = from.height
        val px = IntArray(w * h).also { from.getPixels(it, 0, w, 0, 0, w, h) }
        val wide = IntArray(w * h).also {
            val tiny = Bitmap.createScaledBitmap(from, w / 16, h / 16, true)
            Bitmap.createScaledBitmap(tiny, w, h, true).getPixels(it, 0, w, 0, 0, w, h)
        }
        val g = FloatArray(3)
        for (i in px.indices) {
            for (j in 0..2) {
                val shift = 16 - j * 8
                val c = (px[i] shr shift and 255) / 255f
                val s = (wide[i] shr shift and 255) / 255f
                val soft = c + (1 - (1 - c) * (1 - s * 0.45f) - c) * look.soft
                val lit = soft.pow(look.gamma) * look.gain[j]
                g[j] = lit + look.lift[j] * (1 - lit)
            }
            val grey = g[0] * 0.299f + g[1] * 0.587f + g[2] * 0.114f
            val x = (i % w) / w.toFloat() - 0.5f
            val y = (i / w) / h.toFloat() - 0.5f
            val t = (((x * x + y * y) * 1.6f - 0.15f) / 0.47f).coerceIn(0f, 1f)
            val dark = 1 - look.vignette * t * t * (3 - 2 * t)
            var out = 0xFF
            for (j in 0..2) {
                val v = ((grey + (g[j] - grey) * look.sat - 0.5f) * look.contrast + 0.5f) * dark
                out = out shl 8 or (v.coerceIn(0f, 1f) * 255 + 0.5f).toInt()
            }
            px[i] = out
        }
        return Bitmap.createBitmap(px, w, h, Bitmap.Config.ARGB_8888)
    }
}
