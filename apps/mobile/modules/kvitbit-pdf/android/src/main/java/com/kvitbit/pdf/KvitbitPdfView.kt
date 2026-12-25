package com.kvitbit.pdf

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.widget.ImageView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.util.concurrent.Executors

class KvitbitPdfView(
  context: Context,
  appContext: AppContext
) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout: Boolean = true

  private val onPageCount by EventDispatcher()
  private val onRenderError by EventDispatcher()
  private val mainHandler = Handler(Looper.getMainLooper())
  private val imageView = ImageView(context).apply {
    scaleType = ImageView.ScaleType.FIT_CENTER
    adjustViewBounds = false
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
  }

  private val coordinator = LatestRenderCoordinator(
    executor = Executors.newSingleThreadExecutor { runnable ->
      Thread(runnable, "KvitbitPdfRenderer").apply { isDaemon = true }
    },
    render = { request ->
      PdfPageRenderer.renderPage(
        cacheDir = context.cacheDir,
        rawBase64Pdf = request.pdf,
        targetWidth = request.targetWidth,
        targetHeight = request.targetHeight,
        pageIndex = request.pageIndex
      )
    },
    recycle = { it.bitmap.recycle() },
    deliverOnMain = { block -> mainHandler.post(block) },
    onRendered = ::handleRendered,
    onError = ::handleRenderError
  )

  private var currentPdf: String? = null
  private var failedPdf: String? = null
  private var renderedPdf: String? = null
  private var renderedWidth: Int = 0
  private var renderedHeight: Int = 0
  private var submittedPdf: String? = null
  private var submittedWidth: Int = 0
  private var submittedHeight: Int = 0
  private var pageIndex = 0
  private var isDisposed: Boolean = false

  init {
    addView(imageView)
  }

  fun setPageIndex(index: Int) {
    if (pageIndex == index || isDisposed) return
    pageIndex = index
    coordinator.cancelPending()
    submittedPdf = null
    renderedPdf = null
    failedPdf = null
    scheduleRenderIfNeeded()
  }

  fun setPdf(pdf: String?) {
    if (isDisposed || pdf == currentPdf) {
      return
    }
    currentPdf = pdf
    failedPdf = null
    submittedPdf = null
    coordinator.cancelPending()

    if (pdf == null) {
      renderedPdf = null
      renderedWidth = 0
      renderedHeight = 0
      imageView.setImageDrawable(null)
      return
    }

    // Preserve the existing bitmap while the replacement renders off the UI thread.
    scheduleRenderIfNeeded()
  }

  fun dispose() {
    if (isDisposed) {
      return
    }
    isDisposed = true
    coordinator.dispose()
    currentPdf = null
    failedPdf = null
    renderedPdf = null
    renderedWidth = 0
    renderedHeight = 0
    submittedPdf = null
    submittedWidth = 0
    submittedHeight = 0
    imageView.setImageDrawable(null)
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    val contentWidth = (r - l - paddingLeft - paddingRight).coerceAtLeast(0)
    val contentHeight = (b - t - paddingTop - paddingBottom).coerceAtLeast(0)
    imageView.measure(
      MeasureSpec.makeMeasureSpec(contentWidth, MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(contentHeight, MeasureSpec.EXACTLY)
    )
    imageView.layout(
      paddingLeft,
      paddingTop,
      paddingLeft + contentWidth,
      paddingTop + contentHeight
    )
    scheduleRenderIfNeeded()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    scheduleRenderIfNeeded()
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    coordinator.cancelPending()
    submittedPdf = null
  }

  private fun scheduleRenderIfNeeded() {
    if (isDisposed) {
      return
    }
    val pdf = currentPdf ?: return
    if (failedPdf == pdf) {
      return
    }

    val contentWidth = (width - paddingLeft - paddingRight).coerceAtLeast(0)
    val contentHeight = (height - paddingTop - paddingBottom).coerceAtLeast(0)
    if (contentWidth <= 0 || contentHeight <= 0) {
      return
    }
    if (renderedPdf == pdf && renderedWidth == contentWidth && renderedHeight == contentHeight) {
      return
    }
    if (submittedPdf == pdf && submittedWidth == contentWidth && submittedHeight == contentHeight) {
      return
    }

    submittedPdf = pdf
    submittedWidth = contentWidth
    submittedHeight = contentHeight
    coordinator.submit(pdf, contentWidth, contentHeight, pageIndex)
  }

  private fun handleRendered(request: RenderRequest, page: RenderedPage) {
    val bitmap = page.bitmap
    if (isDisposed || request.pdf != currentPdf) {
      if (!bitmap.isRecycled) {
        bitmap.recycle()
      }
      return
    }
    renderedPdf = request.pdf
    renderedWidth = request.targetWidth
    renderedHeight = request.targetHeight
    failedPdf = null
    imageView.setImageBitmap(bitmap)
    onPageCount(mapOf("count" to page.pageCount))
  }

  private fun handleRenderError(request: RenderRequest) {
    if (isDisposed || request.pdf != currentPdf) {
      return
    }
    failedPdf = request.pdf
    submittedPdf = null
    onRenderError(mapOf("pdfLength" to request.pdf.length))
  }
}
