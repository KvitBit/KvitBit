package com.kvitbit.pdf

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import java.io.File
import java.io.FileOutputStream
import java.io.IOException

internal data class RenderedPage(val bitmap: Bitmap, val pageCount: Int)

internal object PdfPageRenderer {
  private const val TEMP_DIR_NAME = "kvitbit-pdf"

  fun renderPage(
    cacheDir: File,
    rawBase64Pdf: String,
    targetWidth: Int,
    targetHeight: Int,
    pageIndex: Int = 0,
    maxDimension: Int = PdfRenderSizing.MAX_BITMAP_DIMENSION
  ): RenderedPage {
    val pdfBytes = PdfRenderSizing.decodeBase64Pdf(rawBase64Pdf)
    val tempDir = File(cacheDir, TEMP_DIR_NAME).apply { mkdirs() }
    val tempFile = File.createTempFile("page-", ".pdf", tempDir)

    try {
      FileOutputStream(tempFile).use { output ->
        output.write(pdfBytes)
      }

      ParcelFileDescriptor.open(tempFile, ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
        PdfRenderer(descriptor).use { renderer ->
          if (renderer.pageCount <= 0) {
            throw IOException("PDF document has no pages")
          }
          renderer.openPage(pageIndex.coerceIn(0, renderer.pageCount - 1)).use { page ->
            val size = PdfRenderSizing.computeBoundedBitmapSize(
              pageWidth = page.width,
              pageHeight = page.height,
              targetWidth = targetWidth,
              targetHeight = targetHeight,
              maxDimension = maxDimension
            )
            val bitmap = Bitmap.createBitmap(size.width, size.height, Bitmap.Config.ARGB_8888)
            try {
              // PdfRenderer draws onto the existing pixels; fill white so transparent pages stay legible.
              bitmap.eraseColor(Color.WHITE)
              page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
              return RenderedPage(bitmap, renderer.pageCount)
            } catch (err: Throwable) {
              bitmap.recycle()
              throw err
            }
          }
        }
      }
    } finally {
      tempFile.delete()
    }
  }
}
