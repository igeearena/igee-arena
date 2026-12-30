package com.igeearena.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DlsFinalResultParserTest {
    @Test
    fun parsesUploadedAlNassrFullTimeSample() {
        val ocrText = """
            AL NASSR INFANTINO 1 90:00 4 ALNASSRFC
            PRIVATE MATCH
            HIGHLIGHTS ADD FRIEND CONTINUE
            MATCH RATING PLAYER OF THE MATCH
        """.trimIndent()

        val result = DlsFinalResultParser.parse(ocrText)

        requireNotNull(result)
        assertEquals(1, result.leftScore)
        assertEquals(4, result.rightScore)
        assertEquals("90:00", result.matchTime)
        assertEquals("RIGHT", result.winnerSide)
        assertEquals("FULL_TIME", result.decisionType)
    }

    @Test
    fun mapsMirroredScoreFromOppositeDevice() {
        val ocrText = "ALNASSRFC 4 90:00 1 AL NASSR HIGHLIGHTS CONTINUE PLAYER OF THE MATCH"

        val result = DlsFinalResultParser.parse(ocrText)

        requireNotNull(result)
        assertEquals(4, result.leftScore)
        assertEquals(1, result.rightScore)
        assertEquals("LEFT", result.winnerSide)
    }

    @Test
    fun doesNotTreatOrdinaryGameplayHudAsFinalResult() {
        val ocrText = "AL NASSR 1 90:00 4 ALNASSRFC POSSESSION SHOTS"

        assertNull(DlsFinalResultParser.parse(ocrText))
    }

    @Test
    fun detectsDrawWithoutInventingWinner() {
        val ocrText = "AL NASSR 2 90:00 2 ALNASSRFC HIGHLIGHTS CONTINUE"

        val result = DlsFinalResultParser.parse(ocrText)

        requireNotNull(result)
        assertEquals("DRAW", result.winnerSide)
    }
}
