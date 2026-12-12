package com.igeearena.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.MediaRecorder
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.DisplayMetrics
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import java.io.File

class SpectatorCaptureService : Service() {
    private var projection: MediaProjection? = null
    private var recorder: MediaRecorder? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var outputFile: File? = null
    private var isStopping = false

    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            stopCapture()
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> stopCapture()
            ACTION_START -> startCapture(intent)
        }
        return START_NOT_STICKY
    }

    private fun startCapture(intent: Intent) {
        createNotificationChannel()
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        val sessionId = intent.getStringExtra(EXTRA_SESSION_ID)\n        if (sessionId.isNullOrBlank()) { stopCapture(); return }\n        getSharedPreferences(PREFERENCES, MODE_PRIVATE).edit().putString(KEY_ACTIVE_SESSION_ID, sessionId).apply()\n\n        val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, 0)
        @Suppress("DEPRECATION")
        val resultData = if (Build.VERSION.SDK_INT >= 33) {
            intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        } else {
            intent.getParcelableExtra(EXTRA_RESULT_DATA)
        } ?: run {
            stopCapture()
            return
        }

        try {
            val manager = getSystemService(MediaProjectionManager::class.java)
            projection = manager.getMediaProjection(resultCode, resultData)
            projection?.registerCallback(projectionCallback, Handler(Looper.getMainLooper()))

            val metrics = DisplayMetrics()
            @Suppress("DEPRECATION")
            (getSystemService(WINDOW_SERVICE) as WindowManager).defaultDisplay.getRealMetrics(metrics)

            val width = ((metrics.widthPixels / 2).coerceAtLeast(480) / 2) * 2
            val height = ((metrics.heightPixels / 2).coerceAtLeast(480) / 2) * 2
            val density = metrics.densityDpi

            val directory = File(filesDir, "spectator-recordings").apply { mkdirs() }
            outputFile = File(directory, "capture-${System.currentTimeMillis()}.mp4")
            getSharedPreferences(PREFERENCES, MODE_PRIVATE).edit()
                .putString(KEY_LAST_RECORDING, outputFile!!.absolutePath).apply()

            val media = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(this) else MediaRecorder()
            recorder = media
            media.setVideoSource(MediaRecorder.VideoSource.SURFACE)
            media.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            media.setOutputFile(outputFile!!.absolutePath)
            media.setVideoEncoder(MediaRecorder.VideoEncoder.H264)
            media.setVideoSize(width, height)
            media.setVideoFrameRate(20)
            media.setVideoEncodingBitRate(2_500_000)
            media.prepare()

            virtualDisplay = projection?.createVirtualDisplay(
                "IGEE-AI-Spectator",
                width,
                height,
                density,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                media.surface,
                null,
                null
            )
            media.start()
        } catch (_: Exception) {
            stopCapture()
        }
    }

    private fun stopCapture() {
        if (isStopping) return
        isStopping = true

        try { virtualDisplay?.release() } catch (_: Exception) {}
        virtualDisplay = null
        try { recorder?.stop() } catch (_: Exception) {}
        try { recorder?.reset() } catch (_: Exception) {}
        try { recorder?.release() } catch (_: Exception) {}
        recorder = null

        val activeProjection = projection
        projection = null
        try { activeProjection?.unregisterCallback(projectionCallback) } catch (_: Exception) {}
        try { activeProjection?.stop() } catch (_: Exception) {}

        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "IGEE ARENA Spectator",
                NotificationManager.IMPORTANCE_LOW
            )
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    private fun buildNotification(): Notification =
        NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("IGEE ARENA AI Spectator")
            .setContentText("Screen capture is active for your match.")
            .setSmallIcon(android.R.drawable.presence_video_online)
            .setOngoing(true)
            .build()

    override fun onDestroy() {
        if (!isStopping) stopCapture()
        super.onDestroy()
    }

    companion object {
        const val ACTION_START = "com.igeearena.app.START_CAPTURE"
        const val ACTION_STOP = "com.igeearena.app.STOP_CAPTURE"
        const val EXTRA_RESULT_CODE = "capture_result_code"
        const val EXTRA_RESULT_DATA = "capture_result_data"\n        const val EXTRA_SESSION_ID = "spectator_session_id"\n        const val KEY_ACTIVE_SESSION_ID = "active_session_id"
        const val PREFERENCES = "igee_spectator_test"
        const val KEY_LAST_RECORDING = "last_recording_path"
        private const val CHANNEL_ID = "igee_spectator_capture"
        private const val NOTIFICATION_ID = 7312
    }
}
