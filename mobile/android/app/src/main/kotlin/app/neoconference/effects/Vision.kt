package app.neoconference.effects

import android.content.Context
import android.graphics.Bitmap
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.framework.image.ByteBufferExtractor
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.core.Delegate
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.facelandmarker.FaceLandmarker
import com.google.mediapipe.tasks.vision.imagesegmenter.ImageSegmenter
import java.nio.ByteOrder

/** How likely each point is the person, 0 to 1, top row first. */
internal class PersonMask(val w: Int, val h: Int, val values: FloatArray)

/** Cuts the person out. Behind an interface so a test can make it fail or stall. */
internal interface PersonFinder {
    /** [picture] is upright. [timeMs] always goes up. */
    fun find(picture: Bitmap, timeMs: Long): PersonMask?
    fun close()
}

/** Finds the points of one face; null when there is none. */
internal interface FaceFinder {
    fun find(picture: Bitmap, timeMs: Long): FloatArray?
    fun close()
}

/**
 * Where the models come from. Both run on this phone's processor, from files
 * inside the app (assets/effects; sources and licences in
 * mobile/THIRD_PARTY_EFFECTS.md), and are only opened when an effect needs
 * them.
 */
internal interface Finders {
    fun person(): PersonFinder
    fun face(): FaceFinder
}

internal class MediaPipeFinders(private val context: Context) : Finders {
    private fun base(file: String) =
        BaseOptions.builder().setModelAssetPath("effects/$file").setDelegate(Delegate.CPU).build()

    override fun person(): PersonFinder {
        val segmenter = ImageSegmenter.createFromOptions(
            context,
            ImageSegmenter.ImageSegmenterOptions.builder()
                .setBaseOptions(base("selfie_segmenter.tflite"))
                .setRunningMode(RunningMode.VIDEO)
                .setOutputConfidenceMasks(true)
                .setOutputCategoryMask(false)
                .build(),
        )
        return object : PersonFinder {
            override fun find(picture: Bitmap, timeMs: Long): PersonMask? {
                val result = segmenter.segmentForVideo(BitmapImageBuilder(picture).build(), timeMs)
                val mask = result.confidenceMasks().orElse(null)?.lastOrNull() ?: return null
                val floats = ByteBufferExtractor.extract(mask).order(ByteOrder.nativeOrder()).asFloatBuffer()
                val values = FloatArray(mask.width * mask.height)
                floats.rewind()
                floats.get(values)
                return PersonMask(mask.width, mask.height, values)
            }

            override fun close() = segmenter.close()
        }
    }

    override fun face(): FaceFinder {
        val landmarker = FaceLandmarker.createFromOptions(
            context,
            FaceLandmarker.FaceLandmarkerOptions.builder()
                .setBaseOptions(base("face_landmarker.task"))
                // Video mode follows the face it already has, so with one
                // face asked for it stays with the same person when another
                // walks in.
                .setRunningMode(RunningMode.VIDEO)
                .setNumFaces(1)
                .setMinFaceDetectionConfidence(0.5f)
                .setMinFacePresenceConfidence(0.5f)
                .setMinTrackingConfidence(0.5f)
                .setOutputFaceBlendshapes(false)
                .setOutputFacialTransformationMatrixes(false)
                .build(),
        )
        return object : FaceFinder {
            override fun find(picture: Bitmap, timeMs: Long): FloatArray? {
                val face = landmarker.detectForVideo(BitmapImageBuilder(picture).build(), timeMs)
                    .faceLandmarks().firstOrNull() ?: return null
                val out = FloatArray(face.size * 3)
                face.forEachIndexed { i, p ->
                    out[i * 3] = p.x()
                    out[i * 3 + 1] = p.y()
                    out[i * 3 + 2] = p.z()
                }
                return out
            }

            override fun close() = landmarker.close()
        }
    }
}
