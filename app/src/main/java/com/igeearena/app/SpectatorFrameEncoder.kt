package com.igeearena.app

import android.graphics.ImageFormat
import android.media.Image
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import java.io.File
import java.nio.ByteBuffer

/**
 * Encodes frames from the single MediaProjection ImageReader stream.
 * Frames are copied into the encoder's flexible YUV input Image, then muxed as H.264 MP4.
 * Call start/encode/finish from one capture thread.
 */
class SpectatorFrameEncoder(
    private val output: File,
    private val width: Int,
    private val height: Int
) {
    private var codec: MediaCodec? = null
    private var muxer: MediaMuxer? = null
    private var trackIndex = -1
    private var muxerStarted = false
    private var finished = false
    private var lastPresentationTimeUs = 0L

    fun start() {
        check(codec == null) { "Encoder already started" }
        require(width > 0 && height > 0 && width % 2 == 0 && height % 2 == 0) {
            "Encoder dimensions must be positive even numbers"
        }

        val encoder = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
        try {
            val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height).apply {
                setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible)
                setInteger(MediaFormat.KEY_BIT_RATE, 2_500_000)
                setInteger(MediaFormat.KEY_FRAME_RATE, 20)
                setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2)
            }
            encoder.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            val mp4 = MediaMuxer(output.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            codec = encoder
            muxer = mp4
            encoder.start()
        } catch (error: Exception) {
            try { encoder.release() } catch (_: Exception) {}
            try { muxer?.release() } catch (_: Exception) {}
            codec = null
            muxer = null
            throw error
        }
    }

    /** Returns false when the encoder is back-pressured and this frame is safely dropped. */
    fun encode(source: Image): Boolean {
        val encoder = codec ?: return false
        if (finished || source.format != ImageFormat.YUV_420_888) return false

        val inputIndex = encoder.dequeueInputBuffer(0)
        if (inputIndex < 0) {
            drainEncoder(false)
            return false
        }

        val inputImage = encoder.getInputImage(inputIndex)
        if (inputImage == null) {
            encoder.queueInputBuffer(inputIndex, 0, 0, nextPts(source.timestamp), 0)
            drainEncoder(false)
            return false
        }

        try {
            copyYuv420(source, inputImage)
            val pts = nextPts(source.timestamp)
            inputImage.close()
            encoder.queueInputBuffer(inputIndex, 0, width * height * 3 / 2, pts, 0)
        } catch (error: Exception) {
            try { inputImage.close() } catch (_: Exception) {}
            try { encoder.queueInputBuffer(inputIndex, 0, 0, nextPts(source.timestamp), 0) } catch (_: Exception) {}
            throw error
        }
        drainEncoder(false)
        return true
    }

    private fun nextPts(timestampNs: Long): Long {
        val candidate = if (timestampNs > 0L) timestampNs / 1000L else lastPresentationTimeUs + 50_000L
        lastPresentationTimeUs = candidate.coerceAtLeast(lastPresentationTimeUs + 1L)
        return lastPresentationTimeUs
    }

    private fun copyYuv420(source: Image, target: Image) {
        require(source.width == width && source.height == height) { "Captured frame dimensions changed" }
        val sourcePlanes = source.planes
        val targetPlanes = target.planes
        require(sourcePlanes.size >= 3 && targetPlanes.size >= 3) { "YUV420 planes unavailable" }

        copyPlane(sourcePlanes[0], targetPlanes[0], width, height)
        copyPlane(sourcePlanes[1], targetPlanes[1], width / 2, height / 2)
        copyPlane(sourcePlanes[2], targetPlanes[2], width / 2, height / 2)
    }

    private fun copyPlane(source: Image.Plane, target: Image.Plane, planeWidth: Int, planeHeight: Int) {
        val src = source.buffer.duplicate()
        val dst = target.buffer.duplicate()
        val srcRow = source.rowStride
        val srcPixel = source.pixelStride
        val dstRow = target.rowStride
        val dstPixel = target.pixelStride
        val srcBase = src.position()
        val dstBase = dst.position()

        for (row in 0 until planeHeight) {
            for (column in 0 until planeWidth) {
                val sourceIndex = srcBase + row * srcRow + column * srcPixel
                val targetIndex = dstBase + row * dstRow + column * dstPixel
                require(sourceIndex < src.limit() && targetIndex < dst.limit()) {
                    "YUV plane layout exceeds buffer bounds"
                }
                dst.put(targetIndex, src.get(sourceIndex))
            }
        }
    }

    private fun drainEncoder(endOfStream: Boolean) {
        val encoder = codec ?: return
        val info = MediaCodec.BufferInfo()
        var sawEnd = false
        var idlePolls = 0
        while (true) {
            val outputIndex = encoder.dequeueOutputBuffer(info, if (endOfStream) 10_000L else 0L)
            when {
                outputIndex == MediaCodec.INFO_TRY_AGAIN_LATER -> {
                    idlePolls += 1
                    if (!endOfStream || sawEnd || idlePolls >= 200) return
                }
                outputIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                    check(!muxerStarted) { "Encoder output format changed more than once" }
                    trackIndex = muxer!!.addTrack(encoder.outputFormat)
                    muxer!!.start()
                    muxerStarted = true
                }
                outputIndex >= 0 -> {
                    idlePolls = 0
                    val encoded = encoder.getOutputBuffer(outputIndex)
                    if (encoded != null && info.size > 0 && muxerStarted &&
                        info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
                        encoded.position(info.offset)
                        encoded.limit(info.offset + info.size)
                        muxer!!.writeSampleData(trackIndex, encoded, info)
                    }
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) sawEnd = true
                    encoder.releaseOutputBuffer(outputIndex, false)
                    if (sawEnd) return
                }
            }
        }
    }

    fun finish() {
        if (finished) return
        finished = true
        val encoder = codec
        if (encoder != null) {
            try {
                var eosQueued = false
                repeat(10) {
                    if (!eosQueued) {
                        val inputIndex = encoder.dequeueInputBuffer(10_000L)
                        if (inputIndex >= 0) {
                            encoder.queueInputBuffer(
                                inputIndex, 0, 0, lastPresentationTimeUs + 1L,
                                MediaCodec.BUFFER_FLAG_END_OF_STREAM
                            )
                            eosQueued = true
                        } else {
                            drainEncoder(false)
                        }
                    }
                }
                if (eosQueued) drainEncoder(true)
            } finally {
                try { encoder.stop() } catch (_: Exception) {}
                try { encoder.release() } catch (_: Exception) {}
                codec = null
            }
        }
        val mp4 = muxer
        if (mp4 != null) {
            try { if (muxerStarted) mp4.stop() } catch (_: Exception) {}
            try { mp4.release() } catch (_: Exception) {}
            muxer = null
        }
    }
}
