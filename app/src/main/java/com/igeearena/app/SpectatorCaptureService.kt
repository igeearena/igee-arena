package com.igeearena.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.ImageFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.MediaRecorder
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.DisplayMetrics
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

class SpectatorCaptureService : Service() {
    private var projection: MediaProjection? = null
    private var recorder: MediaRecorder? = null
    private var frameEncoder: SpectatorFrameEncoder? = null
    private val encoderLock = Any()
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var ocr: EfootballRoomOcr? = null
    private var outputFile: File? = null
    private var activeSessionId: String? = null
    private var activeMatchId: String? = null
    private var accessToken: String? = null
    private var isStopping = false
    private val roomPublishAttempted = AtomicBoolean(false)
    private val dlsResultReadings = AtomicInteger(0)
    @Volatile private var lastDlsScoreKey: String? = null
    private val isOcrProcessing = AtomicBoolean(false)
    private var lastOcrFrameAt = 0L
    private var captureThread: HandlerThread? = null
    private var captureHandler: Handler? = null
    private val heartbeatHandler = Handler(Looper.getMainLooper())
    private val heartbeatTask = object : Runnable {
        override fun run() {
            val session = activeSessionId
            val token = accessToken
            if (!isStopping && session != null && token != null) {
                Thread { sendIngestEvent(session, token, JSONObject().put("event_type", "heartbeat")) }.start()
                heartbeatHandler.postDelayed(this, 30_000L)
            }
        }
    }

    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() { stopCapture() }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> stopCapture()
            ACTION_START -> startCapture(intent)
            ACTION_START_LOCAL_TEST -> startLocalTestCapture(intent)
        }
        return START_NOT_STICKY
    }

    private fun startCapture(intent: Intent) {
        if (projection != null || isStopping) return
        createNotificationChannel()
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        val sessionId = intent.getStringExtra(EXTRA_SESSION_ID)
        val matchId = intent.getStringExtra(EXTRA_MATCH_ID)
        val token = intent.getStringExtra(EXTRA_ACCESS_TOKEN)
        if (sessionId.isNullOrBlank() || matchId.isNullOrBlank() || token.isNullOrBlank()) { stopCapture(); return }
        activeSessionId = sessionId
        activeMatchId = matchId
        accessToken = token
        getSharedPreferences(PREFERENCES, MODE_PRIVATE).edit()
            .putString(KEY_ACTIVE_SESSION_ID, sessionId).apply()

        val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, 0)
        @Suppress("DEPRECATION")
        val resultData = if (Build.VERSION.SDK_INT >= 33) {
            intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        } else {
            intent.getParcelableExtra(EXTRA_RESULT_DATA)
        } ?: run { stopCapture(); return }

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

            // One MediaProjection output feeds ImageReader. Each frame is encoded to MP4
            // and selected frames are also passed to ML Kit OCR; no surface switching occurs.
            synchronized(encoderLock) {
                frameEncoder = SpectatorFrameEncoder(outputFile!!, width, height).also { it.start() }
            }

            captureThread = HandlerThread("IGEE-OCR-Capture").apply { start() }
            captureHandler = Handler(captureThread!!.looper)
            imageReader = ImageReader.newInstance(width, height, ImageFormat.YUV_420_888, 2)
            ocr = EfootballRoomOcr(
                onResult = { details ->
                    if (details != null && roomPublishAttempted.compareAndSet(false, true)) {
                        val currentMatch = activeMatchId
                        val currentToken = accessToken
                        if (currentMatch != null && currentToken != null) {
                            Thread {
                                val result = EfootballRoomPublisher.publish(currentMatch, details, currentToken)
                                saveUploadStatus(
                                    if (result.isSuccess) "Room details detected and published. Match recording and live OCR continue."
                                    else "Room text detected; publishing was rejected or failed. Match recording and live OCR continue."
                                )
                            }.start()
                        }
                    }
                },
                onError = { },
                onDlsFinalResult = { result, ocrConfidence ->
                    val scoreKey = "${result.leftScore}:${result.rightScore}:${result.decisionType}:${result.leftPenaltyScore}:${result.rightPenaltyScore}"
                    if (lastDlsScoreKey != scoreKey) {
                        lastDlsScoreKey = scoreKey
                        dlsResultReadings.set(0)
                    }
                    val readingNumber = dlsResultReadings.incrementAndGet()
                    if (readingNumber <= 3) {
                        val penaltyText = if (result.leftPenaltyScore != null && result.rightPenaltyScore != null)
                            " | Penalties ${result.leftPenaltyScore}-${result.rightPenaltyScore}" else ""
                        saveUploadStatus(
                            "DLS FINAL SCREEN DETECTED ✓ Left ${result.leftScore} - Right ${result.rightScore}" +
                            penaltyText + " | Confirming stable score (${readingNumber}/3) on this device."
                        )
                        val session = activeSessionId
                        val token = accessToken
                        if (session != null && token != null) {
                            val eventId = "dls-final-" + session + "-" + readingNumber
                            val candidate = JSONObject()
                                .put("event_type", "score_reading")
                                .put("provider_event_id", eventId)
                                .put("score_player_one", result.leftScore)
                                .put("score_player_two", result.rightScore)
                                .put("observed_left_score", result.leftScore)
                                .put("observed_right_score", result.rightScore)
                                .put("is_final_screen", true)
                                .put("confidence", ocrConfidence)
                                .put("frame_timestamp_ms", SystemClock.elapsedRealtime())
                                .put("detection_details", JSONObject()
                                    .put("game", "Dream League Soccer")
                                    .put("screen", "full_time_result")
                                    .put("ocr_engine", "google_mlkit_text_recognition")
                                    .put("ocr_confidence_is_authenticity_score", false)
                                    .put("ocr_confidence", ocrConfidence)
                                    .put("decision_type", result.decisionType)
                                    .put("observed_winner_side", result.winnerSide)
                                    .put("player_mapping", "server_mapped_from_player_side_selection")
                                    .put("ocr_confirmation_number", readingNumber)
                                    .put("penalties_left", result.leftPenaltyScore)
                                    .put("penalties_right", result.rightPenaltyScore)
                                    .put("match_time", result.matchTime))
                            Thread {
                                val saved = sendIngestEvent(session, token, candidate)
                                saveUploadStatus(
                                    if (saved) "DLS final-score evidence reading ${readingNumber}/3 saved. The other device must independently confirm the same score."
                                    else "DLS score detected, but evidence upload failed. Keep the app open and retry."
                                )
                            }.start()
                            if (readingNumber == 3) {
                                Handler(Looper.getMainLooper()).postDelayed({
                                    if (!isStopping && activeSessionId == session) stopCapture()
                                }, 5_000L)
                            }
                        }
                    }
                }
            )
            imageReader?.setOnImageAvailableListener({ reader ->
                if (isStopping) return@setOnImageAvailableListener
                val frame: Image = reader.acquireLatestImage() ?: return@setOnImageAvailableListener
                try {
                    synchronized(encoderLock) {
                        frameEncoder?.encode(frame)
                    }
                    val now = SystemClock.elapsedRealtime()
                    val shouldRunOcr = now - lastOcrFrameAt >= 900L &&
                        isOcrProcessing.compareAndSet(false, true)
                    if (shouldRunOcr) {
                        lastOcrFrameAt = now
                        val task = ocr?.scan(frame)
                        if (task == null) {
                            frame.close()
                            isOcrProcessing.set(false)
                        } else {
                            task.addOnCompleteListener { isOcrProcessing.set(false) }
                        }
                    } else {
                        frame.close()
                    }
                } catch (e: Exception) {
                    try { frame.close() } catch (_: Exception) {}
                    saveUploadStatus("Live capture pipeline failed: ${e.message ?: "unknown error"}")
                    stopCapture()
                }
            }, captureHandler)

            virtualDisplay = projection?.createVirtualDisplay(
                "IGEE-AI-Spectator", width, height, density,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, imageReader!!.surface, null, captureHandler
            )
            heartbeatHandler.post(heartbeatTask)
            saveUploadStatus("Live recording and continuous OCR are active.")
            Thread { sendIngestEvent(sessionId, token, JSONObject().put("event_type", "session_started")) }.start()
        } catch (e: Exception) {
            getSharedPreferences(PREFERENCES, MODE_PRIVATE).edit()
                .putString(KEY_UPLOAD_STATUS, "Capture failed: ${e.message ?: "unknown error"}").apply()
            stopCapture()
        }
    }


    private fun startLocalTestCapture(intent: Intent) {
        if (projection != null || isStopping) return
        createNotificationChannel()
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, 0)
        @Suppress("DEPRECATION")
        val resultData = if (Build.VERSION.SDK_INT >= 33) {
            intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        } else {
            intent.getParcelableExtra(EXTRA_RESULT_DATA)
        } ?: run { stopCapture(); return }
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
            outputFile = File(directory, "local-test-${System.currentTimeMillis()}.mp4")
            getSharedPreferences(PREFERENCES, MODE_PRIVATE).edit()
                .putString(KEY_LAST_RECORDING, outputFile!!.absolutePath).apply()
            // Exercise the exact shared encoder + OCR pipeline used by live matches,
            // but keep this test local: no match association and no upload.
            synchronized(encoderLock) {
                frameEncoder = SpectatorFrameEncoder(outputFile!!, width, height).also { it.start() }
            }
            captureThread = HandlerThread("IGEE-Local-Frame-Test").apply { start() }
            captureHandler = Handler(captureThread!!.looper)
            imageReader = ImageReader.newInstance(width, height, ImageFormat.YUV_420_888, 2)
            ocr = EfootballRoomOcr(
                onResult = { details ->
                    if (details != null) {
                        saveUploadStatus("OCR ACTIVE ✓ Room number detected: ${details.roomNumber}. Recording continues; nothing was uploaded.")
                    } else {
                        saveUploadStatus("OCR ACTIVE ✓ Screen text scanned successfully. No labelled room number found yet. Recording continues; nothing was uploaded.")
                    }
                },
                onError = { error ->
                    saveUploadStatus("OCR ERROR: ${error.message ?: "recognition failed"}")
                },
                onDlsFinalResult = { result, _ ->
                    saveUploadStatus(
                        "LOCAL DLS RESULT DETECTED ✓ Left ${result.leftScore} - Right ${result.rightScore}" +
                        " | Winner side: ${result.winnerSide}. No match linked; nothing uploaded."
                    )
                }
            )
            var localFramesReceived = 0
            imageReader?.setOnImageAvailableListener({ reader ->
                if (isStopping) return@setOnImageAvailableListener
                val frame = reader.acquireLatestImage() ?: return@setOnImageAvailableListener
                try {
                    localFramesReceived++
                    synchronized(encoderLock) { frameEncoder?.encode(frame) }
                    val now = SystemClock.elapsedRealtime()
                    val shouldRunOcr = now - lastOcrFrameAt >= 900L &&
                        isOcrProcessing.compareAndSet(false, true)
                    if (shouldRunOcr) {
                        lastOcrFrameAt = now
                        saveUploadStatus("RECORDING ACTIVE ✓ | FRAME $localFramesReceived RECEIVED | OCR SCANNING…")
                        val task = ocr?.scan(frame)
                        if (task == null) {
                            frame.close()
                            isOcrProcessing.set(false)
                            saveUploadStatus("OCR NOT READY: recognizer unavailable.")
                        } else {
                            task.addOnCompleteListener { completed ->
                                isOcrProcessing.set(false)
                                if (!completed.isSuccessful) {
                                    saveUploadStatus("OCR ERROR: ${completed.exception?.message ?: "frame recognition failed"}")
                                }
                            }
                        }
                    } else {
                        frame.close()
                    }
                } catch (e: Exception) {
                    try { frame.close() } catch (_: Exception) {}
                    saveUploadStatus("Local shared-frame test failed: ${e.message ?: "unknown error"}")
                    stopCapture()
                }
            }, captureHandler)
            virtualDisplay = projection?.createVirtualDisplay(
                "IGEE-AI-Spectator-Local-Test", width, height, density,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, imageReader!!.surface, null, captureHandler
            )
            saveUploadStatus("RECORDING ACTIVE ✓ | OCR STARTING… | Local test only; no match link or upload.")
        } catch (e: Exception) {
            saveUploadStatus("Local test capture failed: ${e.message ?: "unknown error"}")
            stopCapture()
        }
    }

    private fun stopCapture() {
        if (isStopping) return
        isStopping = true
        heartbeatHandler.removeCallbacks(heartbeatTask)
        try { imageReader?.setOnImageAvailableListener(null, null) } catch (_: Exception) {}
        try { virtualDisplay?.release() } catch (_: Exception) {}
        virtualDisplay = null
        synchronized(encoderLock) {
            try { frameEncoder?.finish() } catch (e: Exception) {
                saveUploadStatus("Recording finalization warning: ${e.message ?: "unknown error"}")
            }
            frameEncoder = null
        }
        try { recorder?.stop() } catch (_: Exception) {}
        try { recorder?.reset() } catch (_: Exception) {}
        try { recorder?.release() } catch (_: Exception) {}
        recorder = null
        try { ocr?.close() } catch (_: Exception) {}
        ocr = null
        try { imageReader?.close() } catch (_: Exception) {}
        imageReader = null
        captureThread?.quitSafely()
        captureThread = null
        captureHandler = null
        val activeProjection = projection
        projection = null
        try { activeProjection?.unregisterCallback(projectionCallback) } catch (_: Exception) {}
        try { activeProjection?.stop() } catch (_: Exception) {}

        val file = outputFile
        val session = activeSessionId
        val token = accessToken
        if (session != null && token != null) {
            Thread {
                sendIngestEvent(session, token, JSONObject().put("event_type", "capture_stopped"))
                if (file != null && file.exists() && file.length() > 0L) uploadRecording(file, session, token)
            }.start()
        }
        activeSessionId = null
        activeMatchId = null
        accessToken = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun uploadRecording(file: File, sessionId: String, token: String) {
        if (file.length() > 262_144_000L) {
            saveUploadStatus("Recording exceeds the 250 MB upload limit.")
            return
        }
        val playerId = getSharedPreferences(PREFERENCES, MODE_PRIVATE).getString(KEY_PLAYER_ID, null)
        if (playerId.isNullOrBlank()) {
            saveUploadStatus("Upload stopped: signed-in player ID is missing.")
            return
        }
        val path = "$sessionId/$playerId/recording.mp4"
        var connection: HttpURLConnection? = null
        try {
            val encodedPath = path.split("/").joinToString("/") { Uri.encode(it) }
            connection = (URL("$SUPABASE_URL/storage/v1/object/spectator-recordings/$encodedPath")
                .openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 20_000
                readTimeout = 180_000
                doOutput = true
                setFixedLengthStreamingMode(file.length())
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("apikey", SUPABASE_PUBLISHABLE_KEY)
                setRequestProperty("Content-Type", "video/mp4")
                setRequestProperty("x-upsert", "false")
            }
            connection.outputStream.use { out -> file.inputStream().use { input -> input.copyTo(out) } }
            val code = connection.responseCode
            if (code !in 200..299) {
                val error = connection.errorStream?.bufferedReader()?.use { it.readText() } ?: "HTTP $code"
                throw IllegalStateException("Storage upload failed: $error")
            }
            connection.disconnect()
            connection = null
            val registered = sendIngestEvent(
                sessionId, token,
                JSONObject().put("event_type", "recording_uploaded").put("object_path", path)
            )
            saveUploadStatus(if (registered) "Recording uploaded and registered securely." else "Recording uploaded; evidence registration needs retry.")
        } catch (e: Exception) {
            saveUploadStatus("Recording upload failed: ${e.message ?: "network error"}")
        } finally {
            connection?.disconnect()
        }
    }

    private fun sendIngestEvent(sessionId: String, token: String, payload: JSONObject): Boolean {
        var connection: HttpURLConnection? = null
        return try {
            val body = JSONObject(payload.toString()).put("session_id", sessionId)
            connection = (URL("$SUPABASE_URL/functions/v1/igee-spectator-ingest")
                .openConnection() as HttpURLConnection).apply {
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

    private fun saveUploadStatus(message: String) {
        getSharedPreferences(PREFERENCES, MODE_PRIVATE).edit().putString(KEY_UPLOAD_STATUS, message).apply()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL_ID, "IGEE ARENA Spectator", NotificationManager.IMPORTANCE_LOW)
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
        const val ACTION_START_LOCAL_TEST = "com.igeearena.app.START_LOCAL_TEST_CAPTURE"
        const val ACTION_STOP = "com.igeearena.app.STOP_CAPTURE"
        const val EXTRA_RESULT_CODE = "capture_result_code"
        const val EXTRA_RESULT_DATA = "capture_result_data"
        const val EXTRA_SESSION_ID = "spectator_session_id"
        const val EXTRA_MATCH_ID = "spectator_match_id"
        const val EXTRA_ACCESS_TOKEN = "spectator_access_token"
        const val KEY_ACTIVE_SESSION_ID = "active_session_id"
        const val PREFERENCES = "igee_spectator_test"
        const val KEY_LAST_RECORDING = "last_recording_path"
        const val KEY_UPLOAD_STATUS = "last_upload_status"
        const val KEY_PLAYER_ID = "spectator_player_id"
        private const val CHANNEL_ID = "igee_spectator_capture"
        private const val NOTIFICATION_ID = 7312
        private const val SUPABASE_URL = "https://ebyjwvyfopfbcsabxqaa.supabase.co"
        private const val SUPABASE_PUBLISHABLE_KEY = "sb_publishable_43HR_Dh-35Vpum8CTa6XHg_MIsG47vw"
    }
}
