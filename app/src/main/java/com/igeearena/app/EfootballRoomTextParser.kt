package com.igeearena.app

/**
 * Conservative parser for room details read from an eFootball screen.
 *
 * It only accepts values that appear beside an explicit room/password label.
 * It deliberately does not guess from arbitrary numbers elsewhere on screen.
 */
data class EfootballRoomDetails(
    val roomNumber: String,
    val password: String?
)

object EfootballRoomTextParser {
    private val roomLabel = Regex(
        """(?im)\\b(?:match\\s*)?room\\s*(?:number|no\\.?|id|code)\\s*[:#\\-]?\\s*([A-Z0-9][A-Z0-9\\-]{3,15})\\b"""
    )
    private val passwordLabel = Regex(
        """(?im)\\b(?:room\\s*)?password\\s*[:#\\-]?\\s*([A-Z0-9][A-Z0-9\\-]{2,15})\\b"""
    )

    fun parse(ocrText: String): EfootballRoomDetails? {
        val normalized = ocrText
            .replace('：', ':')
            .replace('＃', '#')
            .replace('—', '-')
            .replace('–', '-')
        val room = roomLabel.find(normalized)?.groupValues?.getOrNull(1)
            ?.uppercase()
            ?: return null
        val password = passwordLabel.find(normalized)?.groupValues?.getOrNull(1)
            ?.uppercase()
        return EfootballRoomDetails(room, password)
    }
}
