package com.kvitbit.pdf

import java.util.Base64
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PdfRenderSizingTest {
  @Test
  fun fitsA4PortraitWithinPhoneViewportPreservingAspectRatio() {
    val size = PdfRenderSizing.computeBoundedBitmapSize(
      pageWidth = 595,
      pageHeight = 842,
      targetWidth = 1080,
      targetHeight = 1600
    )

    assertEquals(1080, size.width)
    assertEquals(1528, size.height)
  }

  @Test
  fun capsOversizedViewportsToMaxDimension() {
    val size = PdfRenderSizing.computeBoundedBitmapSize(
      pageWidth = 595,
      pageHeight = 842,
      targetWidth = 3200,
      targetHeight = 4800,
      maxDimension = 2048
    )

    assertEquals(1447, size.width)
    assertEquals(2048, size.height)
    assertTrue(size.width <= 2048 && size.height <= 2048)
  }

  @Test
  fun clampsExtremeAspectRatiosToAtLeastOnePixel() {
    val size = PdfRenderSizing.computeBoundedBitmapSize(
      pageWidth = 10_000,
      pageHeight = 1,
      targetWidth = 100,
      targetHeight = 100
    )

    assertEquals(100, size.width)
    assertEquals(1, size.height)
  }

  @Test(expected = IllegalArgumentException::class)
  fun rejectsZeroPageDimensions() {
    PdfRenderSizing.computeBoundedBitmapSize(
      pageWidth = 0,
      pageHeight = 842,
      targetWidth = 500,
      targetHeight = 700
    )
  }

  @Test
  fun decodesRawAndLineWrappedBase64() {
    val raw = "%PDF-1.4\n".toByteArray()
    val encoded = Base64.getEncoder().encodeToString(raw)
    val wrapped = encoded.chunked(4).joinToString("\r\n ")

    assertArrayEquals(raw, PdfRenderSizing.decodeBase64Pdf(encoded))
    assertArrayEquals(raw, PdfRenderSizing.decodeBase64Pdf(wrapped))
  }

  @Test(expected = IllegalArgumentException::class)
  fun rejectsBlankBase64() {
    PdfRenderSizing.decodeBase64Pdf("  \r\n\t ")
  }

  @Test(expected = IllegalArgumentException::class)
  fun rejectsMalformedBase64() {
    PdfRenderSizing.decodeBase64Pdf("not!valid!base64")
  }
}
