package app.neoconference.effects

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.google.mediapipe.tasks.core.logging.TasksStatsLoggerFactory
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

/** The build turns off the usage reports MediaPipe's library would send (NoMediaPipeReports in build.gradle.kts). */
@RunWith(AndroidJUnit4::class)
class EffectsPrivacyTest {
    @Test fun mediaPipeReportsNothing() {
        val logger = TasksStatsLoggerFactory.create(Bench.context, "ImageSegmenter", "VIDEO")
        assertEquals("TasksStatsDummyLogger", logger.javaClass.simpleName)
    }
}
