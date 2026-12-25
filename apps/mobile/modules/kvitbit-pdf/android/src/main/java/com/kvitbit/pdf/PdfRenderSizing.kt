package com.kvitbit.pdf

import java.util.Base64
import kotlin.math.min
import kotlin.math.roundToInt

internal data class BitmapSize(
  val width: Int,
  val height: Int
)

internal object PdfRenderSizing {
  const val MAX_BITMAP_DIMENSION = 2048

  fun decodeBase64Pdf(rawBase64: String): ByteArray {
    val normalized = stripAsciiWhitespace(rawBase64)
    if (normalized.isEmpty()) {
      throw IllegalArgumentException("Empty PDF payload")
    }
    val bytes = Base64.getDecoder().decode(normalized)
    if (bytes.isEmpty()) {
      throw IllegalArgumentException("Empty PDF payload")
    }
    return bytes
  }

  fun computeBoundedBitmapSize(
    pageWidth: Int,
    pageHeight: Int,
    targetWidth: Int,
    targetHeight: Int,
    maxDimension: Int = MAX_BITMAP_DIMENSION
  ): BitmapSize {
    require(pageWidth > 0 && pageHeight > 0) { "Invalid PDF page dimensions: ${pageWidth}x$pageHeight" }
    require(targetWidth > 0 && targetHeight > 0) { "Invalid target dimensions: ${targetWidth}x$targetHeight" }
    require(maxDimension > 0) { "Invalid max bitmap dimension: $maxDimension" }

    val boundWidth = min(targetWidth, maxDimension)
    val boundHeight = min(targetHeight, maxDimension)
    val scale = min(boundWidth.toDouble() / pageWidth.toDouble(), boundHeight.toDouble() / pageHeight.toDouble())

    val width = (pageWidth.toDouble() * scale).roundToInt().coerceIn(1, boundWidth)
    val height = (pageHeight.toDouble() * scale).roundToInt().coerceIn(1, boundHeight)
    return BitmapSize(width = width, height = height)
  }

  private fun stripAsciiWhitespace(input: String): String {
    var hasWhitespace = false
    for (i in 0 until input.length) {
      if (isAsciiWhitespace(input[i])) {
        hasWhitespace = true
        break
      }
    }
    if (!hasWhitespace) {
      return input
    }
    val out = StringBuilder(input.length)
    for (i in 0 until input.length) {
      val ch = input[i]
      if (!isAsciiWhitespace(ch)) {
        out.append(ch)
      }
    }
    return out.toString()
  }

  private fun isAsciiWhitespace(ch: Char): Boolean =
    ch == ' ' || ch == '\n' || ch == '\r' || ch == '\t'
}
