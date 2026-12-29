package app.neoconference.effects

/**
 * How many of the camera's pictures the effects miss, from 0 to 1: the
 * question automatic quality has to answer. How long a picture takes does not
 * answer it. A camera in a dim room gives 25 pictures a second, not 30, and a
 * phone with little to do takes its time over each; both look slow, and miss
 * nothing.
 */
internal class Missed {
    var share = 0f
        private set

    /** Between two pictures when none is lost, in milliseconds. */
    var cameraMs = 0f
        private set
    private var lastNs = 0L

    /** For each picture from the camera. [busy]: the one before was still being looked at. */
    fun picture(timestampNs: Long, busy: Boolean) {
        val gap = if (lastNs == 0L) 0f else (timestampNs - lastNs) / 1e6f
        lastNs = timestampNs
        // The first one, or the camera has been away.
        if (gap <= 0f || gap > 1000f) return
        // The shortest gap seen; followed slowly up when the light goes.
        cameraMs = if (cameraMs == 0f || gap < cameraMs) gap else cameraMs + (gap - cameraMs) * 0.05f
        // Drawing keeps the camera waiting, and it drops what it cannot hand over.
        val dropped = gap > cameraMs * 1.6f
        share += ((if (busy || dropped) 1f else 0f) - share) * 0.08f
    }

    fun clear() {
        share = 0f
        cameraMs = 0f
        lastNs = 0L
    }
}
