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
import android.net.Uri
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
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
    private var activeSessionId: String? = null
    private var accessToken: String? = null
    private val heartbeatHandler = Handler(Looper.getMainLooper())
    private val heartbeatTask = object : Runnable {
        override fun run() {
            val session = activeSessionId
            val token = accessToken
            if (!isStopping && session != null && token != null) {
                sendIngestEvent(session, token, JSONObject().put("event_type", "heartbeat"))
                heartbeatHandler.postDelayed(this, 30_000L)
            }
        }
    }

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

        val sessionId = intent.getStringExtra(EXTRA_SESSION_ID)
        if (sessionId.isNullOrBlank()) { stopCapture(); return }
        getSharedPreferences(PREFERENCES, MODE_PRIVATE).edit().putString(KEY_ACTIVE_SESSION_ID, sessionId).apply()

        val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, 0)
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
            media.start()\n            heartbeatHandler.post(heartbeatTask)\n            sendIngestEvent(sessionId, token, JSONObject().put("event_type", "session_started"))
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

    private fun uploadRecording(file: File, sessionId: String, token: String) {
        if (file.length() > 262_144_000L) {
            getSharedPreferences(PREFERENCES, MODE_PRIVATE).edit()
                .putString(KEY_UPLOAD_STATUS, "Recording exceeds 250 MB; upload skipped.").apply()
            return
        }
        val playerId = try {
            val auth = JSONObject()
            // Player UUID is returned by the session service and stored with the capture session.
            getSharedPreferences(PREFERENCES, MODE_PRIVATE).getString(KEY_PLAYER_ID, null)
        } catch (_: Exception) { null }
        if (playerId.isNullOrBlank()) {
            getSharedPreferences(PREFERENCES, MODE_PRIVATE).edit()
                .putString(KEY_UPLOAD_STATUS, "Upload skipped: player identity unavailable.").apply()
            return
        }
        val path = "$sessionId/$playerId/recording.mp4"
        var connection: HttpURLConnection? = null
        try {
            val encodedPath = path.split("/").joinToString("/") { Uri.encode(it) }
            connection = (URL("$SUPABASE_URL/storage/v1/object/spectator-recordings/$encodedPath").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 20_000
                readTimeout = 120_000
                doOutput = true
                setFixedLengthStreamingMode(file.length())
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("apikey", SUPABASE_PUBLISHABLE_KEY)
                setRequestProperty("Content-Type", "video/mp4")
                setRequestProperty("x-upsert", "false")
            }
            connection.outputStream.use { output -> file.inputStream().use { input -> input.copyTo(output) } }
            val code = connection.responseCode
            if (code !in 200..299) {
                val error = connection.errorStream?.bufferedReader()?.use { it.readText() } ?: "HTTP $code"
                throw IllegalStateException("Storage upload failed: $error")
            }
            connection.disconnect()
            connection = null

            val body = JSONObject().put("session_id", sessionId)
                .put("event_type", "recording_uploaded")
                .put("object_path", path)
            val result = sendIngestEvent(sessionId, token, body)
            getSharedPreferences(PREFERENCES, MODE_PRIVATE).edit()
                .putString(KEY_UPLOAD_STATUS, if (result) "Recording uploaded and registered securely." else "Recording uploaded; backend registration needs retry.")
                .apply()
        } catch (e: Exception) {
            getSharedPreferences(PREFERENCES, MODE_PRIVATE).edit()
                .putString(KEY_UPLOAD_STATUS, "Recording upload failed: ${e.message ?: "network error"}").apply()
        } finally {
            connection?.disconnect()
        }
    }

    private fun sendIngestEvent(sessionId: String, token: String, payload: JSONObject): Boolean {
        var connection: HttpURLConnection? = null
        return try {
            val body = JSONObject(payload.toString()).put("session_id", sessionId)
            connection = (URL("$SUPABASE_URL/functions/v1/igee-spectator-ingest").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 15_000
                readTimeout = 25_000
                doOutput = true
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("apikey", SUPABASE_PUBLISHABLE_KEY)
                setRequestProperty("Content-Type", "application/json")
            }
            connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            connection.responseCode in 200..299
        } catch (_: Exception) { false }
        finally { connection?.disconnect() }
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
        const val EXTRA_RESULT_DATA = "capture_result_data"
        const val EXTRA_SESSION_ID = "spectator_session_id"
        const val KEY_ACTIVE_SESSION_ID = "active_session_id"
        const val PREFERENCES = "igee_spectator_test"
        const val KEY_LAST_RECORDING = "last_recording_path"\n        const val KEY_UPLOAD_STATUS = "last_upload_status"\n        const val KEY_PLAYER_ID = "spectator_player_id"\n        const val EXTRA_ACCESS_TOKEN = "spectator_access_token"
        private const val CHANNEL_ID = "igee_spectator_capture"
        private const val NOTIFICATION_ID = 7312
    }
}
