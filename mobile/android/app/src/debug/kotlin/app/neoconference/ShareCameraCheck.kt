package app.neoconference

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.pm.PackageManager
import android.graphics.ImageFormat
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.media.ImageReader
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.util.concurrent.atomic.AtomicInteger

/**
 * Debug builds only, for tool/share_camera_check.sh: a camera and the
 * meeting's service, with none of the app's screen. It writes the pictures
 * of each second to the log while the script puts another app in front.
 *
 * Not an instrumented test: Android never takes the camera from an app that
 * is under one, so such a test passes with the fault in place.
 */
class ShareCameraCheck : Activity() {
    private val handler = Handler(Looper.getMainLooper())
    private val pictures = AtomicInteger()
    private var reader: ImageReader? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val share = intent.getBooleanExtra("share", false)
        val endAfter = intent.getIntExtra("endAfter", 0)
        service(false)
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            handler.postDelayed({ openCamera() }, 1000)
        }
        if (share) handler.postDelayed({ service(true) }, 3000)
        if (endAfter > 0) handler.postDelayed({ service(false) }, endAfter * 1000L)
        count()
    }

    private fun service(sharing: Boolean) {
        MeetingService.onForeground = { Log.i(TAG, "type $it") }
        MeetingService.projecting = sharing
        MeetingService.start(this, "Check")
    }

    private fun count() {
        handler.postDelayed({
            Log.i(TAG, "pictures ${pictures.getAndSet(0)}")
            count()
        }, 1000)
    }

    @SuppressLint("MissingPermission")
    private fun openCamera() {
        val manager = getSystemService(CameraManager::class.java)
        val r = ImageReader.newInstance(640, 480, ImageFormat.YUV_420_888, 3)
        reader = r
        r.setOnImageAvailableListener({ it.acquireLatestImage()?.close(); pictures.incrementAndGet() }, handler)
        manager.openCamera(manager.cameraIdList.first(), object : CameraDevice.StateCallback() {
            override fun onOpened(camera: CameraDevice) {
                val request = camera.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW).apply { addTarget(r.surface) }
                @Suppress("DEPRECATION")
                camera.createCaptureSession(listOf(r.surface), object : CameraCaptureSession.StateCallback() {
                    override fun onConfigured(session: CameraCaptureSession) {
                        session.setRepeatingRequest(request.build(), null, handler)
                    }
                    override fun onConfigureFailed(session: CameraCaptureSession) = Unit
                }, handler)
            }
            override fun onDisconnected(camera: CameraDevice) = camera.close()
            override fun onError(camera: CameraDevice, error: Int) {
                Log.i(TAG, "camera taken away, error $error")
                camera.close()
            }
        }, handler)
    }

    private companion object {
        const val TAG = "ShareCameraCheck"
    }
}
