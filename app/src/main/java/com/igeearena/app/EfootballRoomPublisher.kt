package com.igeearena.app

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Publishes OCR-confirmed eFootball room details using the signed-in player's JWT.
 * Supabase enforces Player A, eFootball, scheduled status and reserved stakes.
 */
object EfootballRoomPublisher {
    private const val SUPABASE_URL = "https://ebyjwvyfopfbcsabxqaa.supabase.co"
    private const val SUPABASE_PUBLISHABLE_KEY = "sb_publishable_43HR_Dh-35Vpum8CTa6XHg_MIsG47vw"

    fun publish(
        matchId: String,
        details: EfootballRoomDetails,
        accessToken: String
    ): Result<Unit> {
        if (!matchId.matches(Regex("(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"))) {
            return Result.failure(IllegalArgumentException("Invalid match ID."))
        }
        if (accessToken.isBlank() || details.roomNumber.isBlank()) {
            return Result.failure(IllegalArgumentException("A signed-in session and room number are required."))
        }

        var connection: HttpURLConnection? = null
        return try {
            val payload = JSONObject()
                .put("p_match_id", matchId)
                .put("p_room_number", details.roomNumber)
            details.password?.takeIf { it.isNotBlank() }?.let {
                payload.put("p_room_password", it)
            }

            connection = (URL("$SUPABASE_URL/rest/v1/rpc/publish_efootball_room_details")
                .openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 15_000
                readTimeout = 20_000
                doOutput = true
                setRequestProperty("Authorization", "Bearer $accessToken")
                setRequestProperty("apikey", SUPABASE_PUBLISHABLE_KEY)
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Accept", "application/json")
            }
            connection.outputStream.use {
                it.write(payload.toString().toByteArray(Charsets.UTF_8))
            }
            val code = connection.responseCode
            if (code !in 200..299) {
                val message = connection.errorStream?.bufferedReader()?.use { it.readText() }
                    ?.take(500) ?: "HTTP $code"
                throw IllegalStateException("Room details were not published: $message")
            }
            Result.success(Unit)
        } catch (error: Exception) {
            Result.failure(error)
        } finally {
            connection?.disconnect()
        }
    }
}
