package com.igeearena.app

import android.media.Image
import com.google.android.gms.tasks.Task
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions

/**
 * Reads a frame directly from MediaProjection's ImageReader without converting/copying it.
 * The image is closed after ML Kit has finished processing it.
 */
class EfootballRoomOcr(
    private val onResult: (EfootballRoomDetails?) -> Unit,
    private val onError: (Exception) -> Unit,
    private val onDlsFinalResult: ((DlsFinalResult) -> Unit)? = null
) {
    private val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)

    fun scan(image: Image): Task<*> {
        val input = InputImage.fromMediaImage(image, 0)
        return recognizer.process(input)
            .addOnSuccessListener { text ->
                onResult(EfootballRoomTextParser.parse(text.text))
                DlsFinalResultParser.parse(text.text)?.let { onDlsFinalResult?.invoke(it) }
            }
            .addOnFailureListener { error -> onError(error) }
            .addOnCompleteListener { image.close() }
    }

    fun close() {
        recognizer.close()
    }
}
