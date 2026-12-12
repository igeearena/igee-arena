package com.igeearena.app

import android.content.Intent
import android.media.projection.MediaProjectionManager
import android.os.Bundle
import android.view.ViewGroup
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat

class MainActivity : ComponentActivity() {
    private lateinit var status: TextView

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
            status.text = "Capture is active. Switch to your game when ready."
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
            text = "Sign in through IGEE ARENA, then test device capture."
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
                status.text = "Capture stopped. The test recording remains on this device."
            }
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
        root.addView(web, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f
        ))
        setContentView(root)
    }

    private fun requestCapture() {
        val manager = getSystemService(MediaProjectionManager::class.java)
        capturePermission.launch(manager.createScreenCaptureIntent())
    }
}
