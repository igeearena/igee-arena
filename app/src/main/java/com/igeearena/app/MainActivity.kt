package com.igeearena.app

import android.content.Intent
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.VideoView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import org.json.JSONObject
import org.json.JSONTokener
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class MainActivity : ComponentActivity() {
    private lateinit var status: TextView
    private lateinit var preview: VideoView
    private lateinit var web: WebView
    private val network = Executors.newSingleThreadExecutor()
    private val statusHandler = Handler(Looper.getMainLooper())
    private val statusRefresh = object : Runnable {
        override fun run() {
            if (!isFinishing && ::status.isInitialized) {
                val latest = getSharedPreferences(SpectatorCaptureService.PREFERENCES, MODE_PRIVATE)
                    .getString(SpectatorCaptureService.KEY_UPLOAD_STATUS, null)
                if (!latest.isNullOrBlank() && status.text.toString() != latest) status.text = latest
                statusHandler.postDelayed(this, 700L)
            }
        }
    }
    private var pendingSessionId: String? = null
    private var pendingMatchId: String? = null
    private var pendingAccessToken: String? = null
    private var pendingLocalTestCapture = false
    private val roomTextRecognizer by lazy { TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS) }

    private val roomImagePicker = registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri == null) {
            status.text = "No screenshot selected."
        } else {
            status.text = "Reading screenshot text…"
            try {
                val bitmap = contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it) }
                if (bitmap == null) {
                    status.text = "Could not open that image. Please choose a clear screenshot."
                } else {
                    roomTextRecognizer.process(InputImage.fromBitmap(bitmap, 0))
                        .addOnSuccessListener { result ->
                            val details = EfootballRoomTextParser.parse(result.text)
                            status.text = if (details != null) {
                                "OCR TEST SUCCESS\\nRoom number: ${details.roomNumber}\\nPassword: ${details.password ?: "Not detected"}\\n\\nThis is a screenshot-only test; nothing was published."
                            } else {
                                "Screenshot scanned, but no clearly labelled room number was detected.\\n\\nRecognized text:\\n${result.text.take(900)}"
                            }
                        }
                        .addOnFailureListener { error -> status.text = "OCR test failed: ${error.message ?: "recognition error"}" }
                        .addOnCompleteListener { bitmap.recycle() }
                }
            } catch (error: Exception) {
                status.text = "Could not scan screenshot: ${error.message ?: "image error"}"
            }
        }
    }

    private val capturePermission = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val sessionId = pendingSessionId
        if (result.resultCode == RESULT_OK && result.data != null && pendingLocalTestCapture) {
            val service = Intent(this, SpectatorCaptureService::class.java).apply {
                action = SpectatorCaptureService.ACTION_START_LOCAL_TEST
                putExtra(SpectatorCaptureService.EXTRA_RESULT_CODE, result.resultCode)
                putExtra(SpectatorCaptureService.EXTRA_RESULT_DATA, result.data)
            }
            ContextCompat.startForegroundService(this, service)
            status.text = "Local screen-capture test is running. Open another app for a few seconds, return here, then tap Emergency Stop and Play Last Local Recording. Nothing is uploaded."
        } else if (result.resultCode == RESULT_OK && result.data != null && sessionId != null) {
            val service = Intent(this, SpectatorCaptureService::class.java).apply {
                action = SpectatorCaptureService.ACTION_START
                putExtra(SpectatorCaptureService.EXTRA_RESULT_CODE, result.resultCode)
                putExtra(SpectatorCaptureService.EXTRA_RESULT_DATA, result.data)
                putExtra(SpectatorCaptureService.EXTRA_SESSION_ID, sessionId)
                putExtra(SpectatorCaptureService.EXTRA_MATCH_ID, pendingMatchId)
                putExtra(SpectatorCaptureService.EXTRA_ACCESS_TOKEN, pendingAccessToken)
            }
            ContextCompat.startForegroundService(this, service)
            status.text = "AI Spectator is live on this device. Recording and OCR are running; the red LIVE RECORDING beam appears in the match room while heartbeats are received."
        } else {
            status.text = "Screen capture was not approved. No recording was started."
        }
        pendingLocalTestCapture = false
        pendingSessionId = null
        pendingMatchId = null
        pendingAccessToken = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(14, 12, 14, 10)
            setBackgroundColor(Color.rgb(8, 8, 23))
        }
        val heading = TextView(this).apply {
            text = "IGEE ARENA — AI SPECTATOR"
            textSize = 18f
            setTypeface(null, android.graphics.Typeface.BOLD)
            setTextColor(Color.WHITE)
            setPadding(2, 8, 2, 14)
        }
        status = TextView(this).apply {
            text = "Sign in, open a 1v1 match room and enable AI Spectator. Capture starts only after everyone has consented."
            textSize = 13f
            setPadding(14, 14, 14, 14)
            setTextColor(0xFFE7E5F4.toInt())
            background = GradientDrawable().apply { cornerRadius = 16f; setColor(0xFF17162D.toInt()); setStroke(1, 0xFF39345F.toInt()) }
        }
        val findMatch = Button(this).apply {
            text = "FIND MY MATCH & START AI SPECTATOR"
            setOnClickListener {
                web.loadUrl("https://igeearena.github.io/igee-arena/my-matches.html")
                status.text = "Choose one of your matches, open its match room, then enable AI Spectator after all players are ready."
            }
        }
        val testCapture = Button(this).apply {
            text = "TEST SCREEN CAPTURE (NO MATCH / NO STAKE)"
            setOnClickListener {
                pendingLocalTestCapture = true
                status.text = "Approve Android's screen-capture prompt to start a local-only test."
                val manager = getSystemService(MediaProjectionManager::class.java)
                capturePermission.launch(manager.createScreenCaptureIntent())
            }
        }
        val testOcr = Button(this).apply {
            text = "TEST ROOM NUMBER OCR (CHOOSE SCREENSHOT)"
            setOnClickListener {
                status.text = "Choose a screenshot showing a clearly labelled room number and optional password."
                roomImagePicker.launch("image/*")
            }
        }
        val stop = Button(this).apply {
            text = "EMERGENCY STOP CAPTURE"
            setOnClickListener {
                startService(Intent(this@MainActivity, SpectatorCaptureService::class.java).apply {
                    action = SpectatorCaptureService.ACTION_STOP
                })
                status.text = "Emergency stop requested."
            }
        }
        val play = Button(this).apply {
            text = "PLAY LAST LOCAL RECORDING"
            setOnClickListener { playLastRecording() }
        }
        listOf(findMatch, testCapture, testOcr, stop, play).forEachIndexed { index, button ->
            button.textSize = 13f
            button.setTypeface(null, android.graphics.Typeface.BOLD)
            button.setTextColor(Color.WHITE)
            button.isAllCaps = true
            button.minHeight = 54
            button.setPadding(12, 12, 12, 12)
            button.background = GradientDrawable().apply { cornerRadius = 15f; setColor(if (index == 0) 0xFF6545C5.toInt() else 0xFF202039.toInt()); setStroke(1, if (index == 0) 0xFF9478F2.toInt() else 0xFF393653.toInt()) }
        }

        preview = VideoView(this).apply {
            visibility = android.view.View.GONE
            setMediaController(android.widget.MediaController(this@MainActivity))
        }
        web = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val uri = request.url
                    val trusted = uri.scheme == "https" && uri.host == "igeearena.github.io"
                    if (!trusted) {
                        status.text = "Navigation blocked: only the official IGEE ARENA website is allowed in this app."
                        return true
                    }
                    return false
                }
            }
        }

        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(
                web,
                "igeeNative",
                setOf("https://igeearena.github.io")
            ) { _, message, sourceOrigin, isMainFrame, _ ->
                if (!isMainFrame || sourceOrigin.scheme != "https" || sourceOrigin.host != "igeearena.github.io") return@addWebMessageListener
                try {
                    val payload = JSONObject(message.data ?: return@addWebMessageListener)
                    when (payload.optString("type")) {
                        "startSpectator" -> {
                            val matchId = payload.optString("matchId")
                            val accessToken = payload.optString("accessToken")
                            runOnUiThread { beginSecureCapture(matchId, accessToken) }
                        }
                        "launchGame" -> {
                            val game = payload.optString("game")
                            runOnUiThread { launchSelectedGame(game) }
                        }
                    }
                } catch (_: Exception) {
                    runOnUiThread { status.text = "Invalid capture request from match room." }
                }
            }
        } else {
            status.text = "This Android WebView is too old for the secure spectator bridge. Update Android System WebView."
        }

        web.loadUrl("https://igeearena.github.io/igee-arena/")
        root.addView(heading)
        root.addView(status)
        root.addView(findMatch)
        root.addView(testCapture)
        root.addView(testOcr)
        root.addView(stop)
        root.addView(play)
        root.addView(preview, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 160))
        root.addView(web, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(root)
        statusHandler.post(statusRefresh)
    }

    private fun launchSelectedGame(game: String) {
        val packageName = when (game.trim().lowercase()) {
            "dream league soccer" -> "com.firsttouchgames.dls7"
            else -> null
        }
        if (packageName == null) {
            status.text = "Automatic launch is currently enabled for Dream League Soccer only. Please open the selected game manually."
            return
        }
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
        if (launchIntent == null) {
            status.text = "Dream League Soccer was not found. Install or update DLS, then return to this match room."
            return
        }
        try {
            launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            startActivity(launchIntent)
            status.text = "Opening Dream League Soccer. AI Spectator capture remains active in the background while the game runs."
        } catch (error: Exception) {
            status.text = "Could not open Dream League Soccer: ${error.message ?: "launch error"}"
        }
    }

    private fun beginSecureCapture(matchId: String, bridgeAccessToken: String) {
        if (!matchId.matches(Regex("(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"))) {
            status.text = "Invalid match ID. Open a real 1v1 match from IGEE ARENA."
            return
        }
        // Use the authenticated session from the trusted IGEE ARENA page.
        // Passing it over the origin-restricted WebMessage bridge avoids a WebView
        // storage timing race between the web client and native capture service.
        if (bridgeAccessToken.isNotBlank()) {
            status.text = "Signed-in player confirmed. Creating your secure spectator session…"
            requestSecureSession(matchId, bridgeAccessToken)
            return
        }
        status.text = "Checking the IGEE ARENA sign-in session…"
        web.evaluateJavascript(
            "(async()=>{const c=window.igeeSupabase;if(!c)return '';const r=await c.auth.getSession();return r.data?.session?.access_token||'';})()"
        ) { encoded ->
            val token = try { JSONTokener(encoded ?: "\"\\\"\\\"").nextValue() as? String } catch (_: Exception) { null }
            if (token.isNullOrBlank()) {
                status.text = "Your IGEE ARENA sign-in session was not available to the capture service. Refresh the match room inside this app and try again."
                return@evaluateJavascript
            }
            requestSecureSession(matchId, token)
        }
    }

    private fun requestSecureSession(matchId: String, accessToken: String) {
        network.execute {
            var connection: HttpURLConnection? = null
            try {
                connection = (URL("$SUPABASE_URL/functions/v1/igee-spectator-session").openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 15000
                    readTimeout = 20000
                    doOutput = true
                    setRequestProperty("Authorization", "Bearer $accessToken")
                    setRequestProperty("apikey", SUPABASE_PUBLISHABLE_KEY)
                    setRequestProperty("Content-Type", "application/json")
                }
                connection.outputStream.use {
                    it.write(JSONObject().put("match_id", matchId).put("platform", "android").toString().toByteArray(Charsets.UTF_8))
                }
                val code = connection.responseCode
                val stream = if (code in 200..299) connection.inputStream else connection.errorStream
                val response = BufferedReader(InputStreamReader(stream)).use { it.readText() }
                val json = JSONObject(response)
                if (code !in 200..299 || !json.optBoolean("ok")) {
                    val message = json.optString("error", "Could not create the spectator session.")
                    runOnUiThread { status.text = message }
                    return@execute
                }
                val sessionId = json.getString("session_id")
                val playerId = json.getString("player_id")
                runOnUiThread {
                    pendingSessionId = sessionId
                    pendingMatchId = matchId
                    pendingAccessToken = accessToken
                    getSharedPreferences(SpectatorCaptureService.PREFERENCES, MODE_PRIVATE).edit()
                        .putString(SpectatorCaptureService.KEY_PLAYER_ID, playerId).apply()
                    status.text = "Secure match session created. Approve Android's screen-capture prompt to continue."
                    val manager = getSystemService(MediaProjectionManager::class.java)
                    capturePermission.launch(manager.createScreenCaptureIntent())
                }
            } catch (e: Exception) {
                runOnUiThread { status.text = "Spectator connection failed: ${e.message ?: "network error"}" }
            } finally {
                connection?.disconnect()
            }
        }
    }

    private fun playLastRecording() {
        val path = getSharedPreferences(SpectatorCaptureService.PREFERENCES, MODE_PRIVATE)
            .getString(SpectatorCaptureService.KEY_LAST_RECORDING, null)
        if (path.isNullOrBlank() || !java.io.File(path).exists() || java.io.File(path).length() == 0L) {
            status.text = "No saved recording found yet."
            return
        }
        preview.visibility = android.view.View.VISIBLE
        preview.setVideoURI(Uri.fromFile(java.io.File(path)))
        preview.setOnPreparedListener {
            preview.start()
            status.text = "Local recording playback started. This file has not been uploaded."
        }
    }

    override fun onDestroy() {
        statusHandler.removeCallbacks(statusRefresh)
        web.destroy()
        roomTextRecognizer.close()
        network.shutdown()
        super.onDestroy()
    }

    companion object {
        private const val SUPABASE_URL = "https://ebyjwvyfopfbcsabxqaa.supabase.co"
        private const val SUPABASE_PUBLISHABLE_KEY = "sb_publishable_43HR_Dh-35Vpum8CTa6XHg_MIsG47vw"
    }
}
