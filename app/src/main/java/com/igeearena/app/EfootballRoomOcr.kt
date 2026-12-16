package com.igeearena.app

import android.graphics.Bitmap
import com.google.android.gms.tasks.Task
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions

/**
 * Turns a captured Android frame into explicitly-labelled eFootball room details.
 * The caller owns the bitmap and must keep it valid until the task completes.
 */
class EfootballRoomOcr(
    private val onResult: (EfootballRoomDetails?) -> Unit,
    private val onError: (Exception) -> Unit
) {
    private val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)

    fun scan(bitmap: Bitmap): Task<*> {
        val image = InputImage.fromBitmap(bitmap, 0)
        return recognizer.process(image)
            .addOnSuccessListener { text ->
                onResult(EfootballRoomTextParser.parse(text.text))
            }
            .addOnFailureListener { error ->
                onError(error)
            }
    }

    fun close() {
        recognizer.close()
    }
}
