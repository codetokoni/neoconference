package app.neoconference.effects

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.ImageDecoder
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Shader
import android.media.ExifInterface
import android.os.Build
import java.io.File

/**
 * Background pictures: three photographs the website also ships
 * (assets/effects, credits in mobile/THIRD_PARTY_EFFECTS.md), seven drawn
 * here, and the person's own.
 */
internal object BackgroundArt {
    private const val W = 1280
    private const val H = 720
    private const val LONGEST = 1600

    private val photos = setOf("office", "library", "gradient")
    private val drawn = mapOf<String, (Canvas) -> Unit>(
        "modern-office" to ::modernOffice,
        "boardroom" to ::boardroom,
        "studio" to ::studio,
        "lounge" to ::lounge,
        "conference" to ::conference,
        "hills" to ::hills,
        "seaside" to ::seaside,
    )

    fun preset(context: Context, key: String): Bitmap? {
        if (key in photos) return context.assets.open("effects/$key.jpg").use { BitmapFactory.decodeStream(it) }
        val draw = drawn[key] ?: return null
        val b = Bitmap.createBitmap(W, H, Bitmap.Config.ARGB_8888)
        draw(Canvas(b))
        // Rooms are slightly out of focus, as they are behind someone on a
        // real camera. The views outdoors are left crisp.
        if (key == "hills" || key == "seaside") return b
        val small = Bitmap.createScaledBitmap(b, W / 5, H / 5, true)
        val soft = Bitmap.createScaledBitmap(small, W, H, true)
        b.recycle()
        small.recycle()
        return soft
    }

    /** The person's own picture, turned the way it was taken and no larger than it needs to be. */
    fun custom(path: String): Bitmap? {
        val file = File(path)
        if (!file.isFile) return null
        if (Build.VERSION.SDK_INT >= 28) {
            return ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                val longest = maxOf(info.size.width, info.size.height)
                if (longest > LONGEST) {
                    val k = LONGEST.toFloat() / longest
                    decoder.setTargetSize(maxOf(1, (info.size.width * k).toInt()), maxOf(1, (info.size.height * k).toInt()))
                }
            }.let { if (it.config == Bitmap.Config.ARGB_8888) it else it.copy(Bitmap.Config.ARGB_8888, false) }
        }
        val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(path, size)
        if (size.outWidth <= 0) return null
        var sample = 1
        while (maxOf(size.outWidth, size.outHeight) / (sample * 2) >= LONGEST) sample *= 2
        val b = BitmapFactory.decodeFile(path, BitmapFactory.Options().apply { inSampleSize = sample }) ?: return null
        val turn = when (ExifInterface(path).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1)) {
            ExifInterface.ORIENTATION_ROTATE_90 -> 90f
            ExifInterface.ORIENTATION_ROTATE_180 -> 180f
            ExifInterface.ORIENTATION_ROTATE_270 -> 270f
            else -> 0f
        }
        if (turn == 0f) return b
        return Bitmap.createBitmap(b, 0, 0, b.width, b.height, Matrix().apply { postRotate(turn) }, true)
    }

    private fun p(color: Long) = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color.toInt() }
    private fun down(y0: Float, y1: Float, vararg colors: Long) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        shader = LinearGradient(0f, y0, 0f, y1, IntArray(colors.size) { colors[it].toInt() }, null, Shader.TileMode.CLAMP)
    }

    private fun Canvas.room(top: Long, low: Long, floor: Long) {
        drawRect(0f, 0f, W.toFloat(), 560f, down(0f, 560f, top, low))
        drawRect(0f, 560f, W.toFloat(), H.toFloat(), down(560f, 720f, floor, floor and 0xFFD0D0D0))
    }

    private fun Canvas.plant(x: Float, y: Float, k: Float, leaf: Long) {
        drawRoundRect(x - 34 * k, y - 60 * k, x + 34 * k, y, 10f, 10f, p(0xFFCFC6BA))
        for (i in -3..3) drawPath(Path().apply {
            moveTo(x, y - 56 * k)
            quadTo(x + i * 26 * k, y - 170 * k, x + i * 44 * k, y - (230 - 16 * i * i) * k)
            quadTo(x + i * 40 * k, y - 130 * k, x, y - 56 * k)
        }, p(leaf))
    }

    private fun modernOffice(c: Canvas) {
        c.room(0xFFDCE6EA, 0xFFC3D0D6, 0xFF9C8F7E)
        for (i in 0..3) {
            val x = 60f + i * 180
            c.drawRect(x, 60f, x + 160, 470f, down(60f, 470f, 0xFFF3FAFD, 0xFFBFD8E4))
            for (j in 0..3) c.drawRect(x + 12 + j * 36, 300f - (i * 7 + j * 5) % 11 * 13, x + 40 + j * 36, 470f, p(0x668FAFC0))
        }
        c.drawRect(820f, 90f, 1240f, 104f, p(0xFF8A7560))
        c.drawRect(820f, 230f, 1240f, 244f, p(0xFF8A7560))
        val books = longArrayOf(0xFF2F6F7E, 0xFFC98C4A, 0xFFE4DDD2, 0xFF44576B, 0xFFB85C4B)
        for (i in 0..13) c.drawRect(840f + i * 22, 130f + (i * 5) % 7 * 8, 858f + i * 22, 230f, p(books[i % 5]))
        LensArt.halo(c, 1160f, 170f, 90f, 0x99FFE9C2.toInt())
        c.drawRect(700f, 520f, 1280f, 560f, p(0xFFE9E2D8))
        c.plant(780f, 560f, 1.1f, 0xFF4E7F5E)
    }

    private fun boardroom(c: Canvas) {
        c.room(0xFF3A2E27, 0xFF2A211C, 0xFF1B1613)
        for (i in 0..7) c.drawRect(i * 164f + 6, 40f, i * 164f + 156, 540f, down(40f, 540f, 0xFF5A4536, 0xFF3E2F26))
        c.drawRect(380f, 90f, 900f, 390f, p(0xFF15181C))
        c.drawRect(392f, 102f, 888f, 378f, down(102f, 378f, 0xFF27404E, 0xFF16252E))
        for (x in floatArrayOf(190f, 1090f)) LensArt.halo(c, x, 150f, 220f, 0x80FFC98A.toInt())
        c.drawPath(Path().apply { moveTo(180f, 720f); lineTo(420f, 520f); lineTo(860f, 520f); lineTo(1100f, 720f); close() }, down(520f, 720f, 0xFF7A5A40, 0xFF4A3526))
    }

    private fun studio(c: Canvas) {
        c.drawRect(0f, 0f, W.toFloat(), H.toFloat(), down(0f, 720f, 0xFF20303C, 0xFF101A22))
        LensArt.halo(c, 640f, 330f, 620f, 0x8C6FA5BC.toInt())
        LensArt.halo(c, 150f, 90f, 320f, 0x5522B8CF)
        LensArt.halo(c, 1150f, 120f, 340f, 0x55E8A15B)
        c.drawRect(0f, 600f, W.toFloat(), H.toFloat(), down(600f, 720f, 0x00000000, 0x99070B0F))
    }

    private fun lounge(c: Canvas) {
        c.room(0xFFE9DCCB, 0xFFD6C3AC, 0xFFA9886A)
        c.drawRect(90f, 80f, 470f, 420f, p(0xFFF7F1E8))
        c.drawRect(108f, 98f, 452f, 402f, down(98f, 402f, 0xFFF4C98F, 0xFFD98A5E))
        c.drawCircle(300f, 250f, 60f, p(0xFFF9E6C3))
        LensArt.halo(c, 1080f, 210f, 260f, 0xB3FFE3AE.toInt())
        c.drawPath(Path().apply { moveTo(1030f, 160f); lineTo(1130f, 160f); lineTo(1165f, 260f); lineTo(995f, 260f); close() }, p(0xFFFFF3DC))
        c.drawRect(1076f, 260f, 1084f, 580f, p(0xFF6B5442))
        c.drawRoundRect(260f, 430f, 960f, 640f, 40f, 40f, p(0xFF2F6B70))
        for (i in 0..2) c.drawRoundRect(290f + i * 216, 410f, 490f + i * 216, 540f, 28f, 28f, p(0xFF3B8288))
        c.plant(1200f, 640f, 1.3f, 0xFF5C8055)
    }

    private fun conference(c: Canvas) {
        c.room(0xFFEDF1F3, 0xFFD5DDE1, 0xFF7E8B93)
        for (i in 0..5) {
            val x = 40f + i * 205
            c.drawRect(x, 60f, x + 190, 500f, down(60f, 500f, 0xCCFFFFFF, 0x99BCD0DA))
            c.drawRect(x + 190, 60f, x + 198, 500f, p(0xFF5E6C75))
        }
        for (i in 0..4) c.drawRoundRect(120f + i * 230, 22f, 270f + i * 230, 38f, 8f, 8f, p(0xFFFFFFFF))
        c.drawRoundRect(140f, 540f, 1140f, 640f, 50f, 50f, down(540f, 640f, 0xFFF2EEE8, 0xFFC9BFB2))
        for (i in 0..4) c.drawRoundRect(200f + i * 190, 430f, 300f + i * 190, 548f, 26f, 26f, p(0xFF2B3B47))
    }

    private fun ridge(c: Canvas, color: Long, vararg ys: Float) = c.drawPath(Path().apply {
        moveTo(0f, 720f)
        lineTo(0f, ys[0])
        val step = W / (ys.size - 1f)
        for (i in 1 until ys.size) cubicTo((i - 0.5f) * step, ys[i - 1], (i - 0.5f) * step, ys[i], i * step, ys[i])
        lineTo(W.toFloat(), 720f)
        close()
    }, p(color))

    private fun hills(c: Canvas) {
        c.drawRect(0f, 0f, W.toFloat(), H.toFloat(), down(0f, 520f, 0xFF8FC7E8, 0xFFDDEFF5, 0xFFFBEBD0))
        LensArt.halo(c, 960f, 210f, 240f, 0xCCFFF2CF.toInt())
        ridge(c, 0xFFA9C6CC, 380f, 300f, 390f, 290f, 370f)
        ridge(c, 0xFF7FAE9B, 450f, 400f, 470f, 390f, 460f)
        ridge(c, 0xFF558C68, 540f, 510f, 470f, 540f, 500f)
        ridge(c, 0xFF3B6E4C, 620f, 640f, 580f, 610f, 650f)
    }

    private fun seaside(c: Canvas) {
        c.drawRect(0f, 0f, W.toFloat(), 400f, down(0f, 400f, 0xFF6EBBE6, 0xFFCDEBF5))
        for ((x, y, k) in listOf(Triple(220f, 120f, 1f), Triple(860f, 90f, 1.3f), Triple(1130f, 190f, 0.8f))) for (i in 0..4) {
            LensArt.halo(c, x + i * 44 * k, y - (i % 2) * 20 * k, 62 * k, 0xE6FFFFFF.toInt())
        }
        c.drawRect(0f, 398f, W.toFloat(), 580f, down(398f, 580f, 0xFF1E86AE, 0xFF5FC3C9))
        val foam = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x99FFFFFF.toInt(); style = Paint.Style.STROKE; strokeWidth = 4f }
        for (i in 0..3) c.drawPath(Path().apply {
            moveTo(0f, 450f + i * 36)
            for (x in 0..8) quadTo(x * 160f + 80, 438f + i * 36 + (x + i) % 2 * 22, x * 160f + 160, 450f + i * 36)
        }, foam)
        c.drawPath(Path().apply { moveTo(0f, 590f); quadTo(400f, 550f, 760f, 590f); quadTo(1050f, 620f, 1280f, 575f); lineTo(1280f, 720f); lineTo(0f, 720f); close() }, down(560f, 720f, 0xFFF3DFB6, 0xFFDDBF8A))
    }
}
