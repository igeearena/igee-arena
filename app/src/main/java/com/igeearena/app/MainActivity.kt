package com.igeearena.app

import android.content.Intent
import android.widget.MediaController
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Bundle
import android.view.ViewGroup
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.VideoView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import java.io.File

class MainActivity : ComponentActivity() {
    private lateinit var status: TextView
    private lateinit var preview: VideoView

    private val capturePermission = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == RESULT_OK && result.data != null) {
            val service = Intent(this, SpectatorCaptureService::class.java).apply {
                action = SpectatorCaptureService.ACTION_START
                putExtra(SpectatorCaptureService.EXTRA_RESULT_CODE, result.resultCode)
                putExtra(SpectatorCaptureService.EXTRA_RESULT_DATA, result.data)
            }
            ContextCompat.startForegroundService(this, service)
            status.text = "Permission granted. Switch to your game, then return and tap STOP CAPTURE."
        } else {
            status.text = "Screen capture was not approved. No recording was started."
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(20, 18, 20, 10)
        }
        val heading = TextView(this).apply {
            text = "IGEE ARENA — AI SPECTATOR"
            textSize = 20f
            setTextColor(0xFF17122B.toInt())
        }
        status = TextView(this).apply {
            text = "TEST MODE: Recording stays on this phone. It is not connected to a match or Supabase yet."
            textSize = 14f
            setPadding(0, 12, 0, 12)
        }
        val start = Button(this).apply {
            text = "ALLOW IGEE AI SPECTATOR"
            setOnClickListener { requestCapture() }
        }
        val stop = Button(this).apply {
            text = "STOP CAPTURE"
            setOnClickListener {
                startService(Intent(this@MainActivity, SpectatorCaptureService::class.java).apply {
                    action = SpectatorCaptureService.ACTION_STOP
                })
                status.text = "Stop requested. Tap PLAY LAST TEST RECORDING to check the video."
            }
        }
        val play = Button(this).apply {
            text = "PLAY LAST TEST RECORDING"
            setOnClickListener { playLastRecording() }
        }
        preview = VideoView(this).apply {
            visibility = android.view.View.GONE
            setMediaController(MediaController(this@MainActivity))
        }
        val web = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            webViewClient = WebViewClient()
            webChromeClient = WebChromeClient()
            loadUrl("https://igeearena.github.io/igee-arena/")
        }
        root.addView(heading)
        root.addView(status)
        root.addView(start)
        root.addView(stop)
        root.addView(play)
        root.addView(preview, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 220))
        root.addView(web, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(root)
    }

    private fun requestCapture() {
        val manager = getSystemService(MediaProjectionManager::class.java)
        capturePermission.launch(manager.createScreenCaptureIntent())
    }

    private fun playLastRecording() {
        val path = getSharedPreferences(SpectatorCaptureService.PREFERENCES, MODE_PRIVATE)
            .getString(SpectatorCaptureService.KEY_LAST_RECORDING, null)
        if (path.isNullOrBlank() || !File(path).exists() || File(path).length() == 0L) {
            status.text = "No saved recording found. Record for at least 10 seconds, then stop."
            return
        }
        preview.visibility = android.view.View.VISIBLE
        preview.setVideoURI(Uri.fromFile(File(path)))
        preview.setOnPreparedListener { player ->
            player.isLooping = false
            preview.start()
            status.text = "Saved video: ${File(path).length() / 1024} KB. Playback started."
        }
        preview.setOnErrorListener { _, what, extra ->
            status.text = "Video exists but playback failed (error $what/$extra). Try a longer recording."
            true
        }
    }
}
