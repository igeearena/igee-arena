package com.igeearena.app

/**
 * Conservative reader for the DLS full-time statistics/result screen.
 * Scores are reported as screen-left and screen-right; this class never
 * guesses which IGEE ARENA account owns either side.
 */
data class DlsFinalResult(
    val leftScore: Int,
    val rightScore: Int,
    val matchTime: String,
    val leftPenaltyScore: Int?,
    val rightPenaltyScore: Int?,
    val winnerSide: String,
    val decisionType: String
)

object DlsFinalResultParser {
    private val penaltyPattern = Regex(
        """\\((\\d{1,2})\\)\\s*(\\d{1,2})\\s+(\\d{2,3}:\\d{2})\\s+(\\d{1,2})\\s*\\((\\d{1,2})\\)"""
    )
    private val regularPattern = Regex(
        """(?<!\\d)(\\d{1,2})\\s+(\\d{2,3}:\\d{2})\\s+(\\d{1,2})(?!\\d)"""
    )

    fun parse(rawText: String): DlsFinalResult? {
        val text = rawText
            .uppercase()
            .replace('O', '0')
            .replace('＇', ':')
            .replace('：', ':')
            .replace(Regex("""[\\r\\n\\t]+"""), " ")
            .replace(Regex("""\\s+"""), " ")
            .trim()

        // Avoid treating an ordinary in-game HUD as a completed match.
        val hasResultScreenMarker = listOf("HIGHLIGHTS", "CONTINUE", "PLAYER OF THE MATCH")
            .any { text.contains(it) }
        if (!hasResultScreenMarker) return null

        val penalties = penaltyPattern.find(text)
        if (penalties != null) {
            val leftPens = penalties.groupValues[1].toIntOrNull() ?: return null
            val left = penalties.groupValues[2].toIntOrNull() ?: return null
            val time = penalties.groupValues[3]
            val right = penalties.groupValues[4].toIntOrNull() ?: return null
            val rightPens = penalties.groupValues[5].toIntOrNull() ?: return null
            val winner = when {
                left != right -> if (left > right) "LEFT" else "RIGHT"
                leftPens != rightPens -> if (leftPens > rightPens) "LEFT" else "RIGHT"
                else -> "DRAW"
            }
            return DlsFinalResult(left, right, time, leftPens, rightPens, winner, "PENALTIES")
        }

        val regular = regularPattern.find(text) ?: return null
        val left = regular.groupValues[1].toIntOrNull() ?: return null
        val time = regular.groupValues[2]
        val right = regular.groupValues[3].toIntOrNull() ?: return null
        val winner = when {
            left > right -> "LEFT"
            right > left -> "RIGHT"
            else -> "DRAW"
        }
        return DlsFinalResult(left, right, time, null, null, winner, "FULL_TIME")
    }
}
