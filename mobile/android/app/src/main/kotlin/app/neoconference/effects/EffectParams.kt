package app.neoconference.effects

/**
 * What to draw, as the native side needs it: amounts from 0 to 1 and shades
 * already turned into colours.
 *
 * The catalogue (names, shades, presets, ranges) lives in Dart only
 * (lib/src/effects/effects_settings.dart), which sends this map. Keeping a
 * second copy here would let the two drift apart.
 */
internal data class EffectParams(
    val smooth: Float = 0f,
    val blemish: Float = 0f,
    val light: Float = 0f,
    val underEye: Float = 0f,
    val glow: Float = 0f,
    val lowLight: Float = 0f,
    val sharpness: Float = 0f,
    /** -1 to 1; 0 leaves the picture alone. */
    val exposure: Float = 0f,
    val temperature: Float = 0f,
    val lipstick: Tint = Tint.NONE,
    val blush: Tint = Tint.NONE,
    val eyeshadow: Tint = Tint.NONE,
    val eyeliner: Tint = Tint.NONE,
    val gloss: Float = 0f,
    val brows: Float = 0f,
    val foundation: Float = 0f,
    val highlighter: Float = 0f,
    val eyesLens: String? = null,
    val headLens: String? = null,
    val faceLens: String? = null,
    val sceneLens: String? = null,
    val lookId: String = "original",
    val lookAmount: Float = 1f,
    val background: BackgroundChoice = BackgroundChoice.None,
) {
    data class Tint(val color: Int, val amount: Float) {
        companion object {
            val NONE = Tint(0, 0f)
        }
    }

    /** The background is protected: no picture of the room may go out. */
    val person: Boolean get() = background !is BackgroundChoice.None

    /** Something is painted or smoothed on the face itself. */
    val skinWork: Boolean
        get() = smooth > 0 || blemish > 0 || light > 0 || underEye > 0 || makeup

    private val makeup: Boolean
        get() = lipstick.amount > 0 || blush.amount > 0 || eyeshadow.amount > 0 || eyeliner.amount > 0 ||
            gloss > 0 || brows > 0 || foundation > 0 || highlighter > 0

    val face: Boolean get() = skinWork || eyesLens != null || headLens != null || faceLens != null

    val look: Boolean get() = lookId != "original" && lookAmount > 0

    val any: Boolean
        get() = person || face || look || sceneLens != null || glow > 0 || lowLight > 0 || sharpness > 0 ||
            exposure != 0f || temperature != 0f

    /** Moves on its own, so a repeated picture still has to be drawn again. */
    val animated: Boolean get() = sceneLens != null

    companion object {
        val OFF = EffectParams()

        private fun Map<*, *>.group(key: String): Map<*, *> = this[key] as? Map<*, *> ?: emptyMap<Any, Any>()
        private fun Map<*, *>.unit(key: String): Float =
            ((this[key] as? Number)?.toFloat() ?: 0f).div(100f).coerceIn(0f, 1f)
        private fun Map<*, *>.centred(key: String): Float =
            (((this[key] as? Number)?.toFloat() ?: 50f) - 50f).div(50f).coerceIn(-1f, 1f)
        private fun Map<*, *>.tint(key: String): Tint {
            val t = group(key)
            return Tint((t["color"] as? Number)?.toInt() ?: 0, t.unit("amount"))
        }

        /** [file]: where the picture with that id is kept. */
        fun from(raw: Any?, file: (String) -> String = { "" }): EffectParams {
            val map = raw as? Map<*, *> ?: return OFF
            val t = map.group("touchUp")
            val m = map.group("makeup")
            val l = map.group("lenses")
            val look = map.group("look")
            return EffectParams(
                smooth = t.unit("smooth"),
                blemish = t.unit("blemish"),
                light = t.unit("light"),
                underEye = t.unit("underEye"),
                glow = t.unit("glow"),
                lowLight = t.unit("lowLight"),
                sharpness = t.unit("sharpness"),
                exposure = t.centred("exposure"),
                temperature = t.centred("temperature"),
                lipstick = m.tint("lipstick"),
                blush = m.tint("blush"),
                eyeshadow = m.tint("eyeshadow"),
                eyeliner = m.tint("eyeliner"),
                gloss = m.unit("gloss"),
                brows = m.unit("brows"),
                foundation = m.unit("foundation"),
                highlighter = m.unit("highlighter"),
                eyesLens = l["eyes"] as? String,
                headLens = l["head"] as? String,
                faceLens = l["face"] as? String,
                sceneLens = l["scene"] as? String,
                lookId = look["id"] as? String ?: "original",
                lookAmount = look.unit("amount"),
                background = BackgroundChoice.from(map.group("background"), file),
            )
        }
    }
}

internal sealed class BackgroundChoice {
    object None : BackgroundChoice()
    data class Blur(val amount: Float) : BackgroundChoice()
    data class Colour(val color: Int) : BackgroundChoice()
    data class Preset(val key: String) : BackgroundChoice()
    data class Custom(val path: String, val contain: Boolean) : BackgroundChoice()

    companion object {
        /** A plain dark frame for a background that cannot be drawn: never the room. */
        const val PLAIN = 0xFF1B2530.toInt()

        fun from(b: Map<*, *>, file: (String) -> String): BackgroundChoice = when (b["type"]) {
            null, "none" -> None
            "blur" -> {
                val amount = ((b["amount"] as? Number)?.toFloat() ?: 0f) / 100f
                if (amount <= 0f) None else Blur(amount.coerceAtMost(1f))
            }
            "preset" -> Preset(b["key"] as? String ?: "")
            "custom" -> Custom(file(b["id"] as? String ?: ""), b["fit"] == "contain")
            "colour" -> Colour((b["color"] as? Number)?.toInt() ?: PLAIN)
            // Asked for a background this build does not know: still a
            // background, so still protected.
            else -> Colour(PLAIN)
        }
    }
}

/** How much work to do per frame (QUALITY in effects_settings.dart). */
internal data class QualityParams(
    val maxHeight: Int = 720,
    val faceEveryMs: Long = 45,
    val fullSkin: Boolean = true,
    /** Power saving: least time from one picture's beginning to the next. */
    val pictureEveryMs: Long = 0,
) {
    companion object {
        fun from(raw: Any?): QualityParams {
            val m = raw as? Map<*, *> ?: return QualityParams()
            return QualityParams(
                maxHeight = ((m["maxHeight"] as? Number)?.toInt() ?: 720).coerceIn(180, 2160),
                faceEveryMs = (m["faceEveryMs"] as? Number)?.toLong() ?: 45,
                fullSkin = m["fullSkin"] as? Boolean ?: true,
                pictureEveryMs = ((m["pictureEveryMs"] as? Number)?.toLong() ?: 0L).coerceIn(0L, 200L),
            )
        }
    }
}
