package com.kvitbit.pdf

import android.graphics.Color
import android.graphics.Paint
import android.graphics.pdf.PdfDocument
import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class PdfFirstPageRendererTest {
  @Test
  fun rendersFirstA4PageIntoBoundedBitmapAndCleansUpTempFile() {
    val cacheDir = InstrumentationRegistry.getInstrumentation().targetContext.cacheDir
    val tempDir = File(cacheDir, "kvitbit-pdf")
    tempDir.deleteRecursively()

    val base64Pdf = buildTwoPageA4PdfBase64()
    val bitmap = PdfFirstPageRenderer.renderFirstPage(
      cacheDir = cacheDir,
      rawBase64Pdf = base64Pdf,
      targetWidth = 3000,
      targetHeight = 4000,
      maxDimension = 1024
    )

    try {
      assertEquals(724, bitmap.width)
      assertEquals(1024, bitmap.height)
      // Top-left corner drawn blue on page 1; bottom-right corner remains white background.
      val topLeft = bitmap.getPixel(bitmap.width / 8, bitmap.height / 8)
      val bottomRight = bitmap.getPixel(bitmap.width - 10, bitmap.height - 10)
      assertTrue(Color.blue(topLeft) > 200 && Color.red(topLeft) < 60)
      assertEquals(Color.WHITE, bottomRight)
    } finally {
      bitmap.recycle()
    }

    assertTrue(tempDir.listFiles().orEmpty().isEmpty())
  }

  @Test
  fun cleansUpTempFileWhenPdfIsCorrupt() {
    val cacheDir = InstrumentationRegistry.getInstrumentation().targetContext.cacheDir
    val tempDir = File(cacheDir, "kvitbit-pdf")
    tempDir.deleteRecursively()

    val corruptBase64 = Base64.getEncoder().encodeToString("not-a-pdf".toByteArray())
    try {
      PdfFirstPageRenderer.renderFirstPage(
        cacheDir = cacheDir,
        rawBase64Pdf = corruptBase64,
        targetWidth = 600,
        targetHeight = 850
      )
      fail("Expected corrupt PDF to fail")
    } catch (_: Exception) {
      // Expected
    }

    assertTrue(tempDir.listFiles().orEmpty().isEmpty())
  }

  private fun buildTwoPageA4PdfBase64(): String {
    val document = PdfDocument()
    try {
      val page1 = document.startPage(PdfDocument.PageInfo.Builder(595, 842, 1).create())
      page1.canvas.drawRect(
        0f,
        0f,
        297f,
        421f,
        Paint().apply { color = Color.rgb(31, 95, 175) }
      )
      document.finishPage(page1)

      val page2 = document.startPage(PdfDocument.PageInfo.Builder(595, 842, 2).create())
      page2.canvas.drawColor(Color.RED)
      document.finishPage(page2)

      val output = ByteArrayOutputStream()
      document.writeTo(output)
      return Base64.getEncoder().encodeToString(output.toByteArray())
    } finally {
      document.close()
    }
  }
}
