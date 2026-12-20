package com.kvitbit.pdf

import java.util.concurrent.ExecutorService
import java.util.concurrent.RejectedExecutionException

internal data class RenderRequest(
  val generation: Long,
  val pdf: String,
  val targetWidth: Int,
  val targetHeight: Int,
  val pageIndex: Int = 0
)

/**
 * Serializes PDF renders off the UI thread with single-slot latest-wins coalescing.
 * Superseded or post-dispose results are recycled immediately and never delivered.
 */
internal class LatestRenderCoordinator<T : Any>(
  private val executor: ExecutorService,
  private val render: (RenderRequest) -> T,
  private val recycle: (T) -> Unit,
  private val deliverOnMain: (() -> Unit) -> Boolean,
  private val onRendered: (RenderRequest, T) -> Unit,
  private val onError: (RenderRequest) -> Unit
) {
  private val lock = Any()
  private var disposed = false
  private var generation = 0L
  private var pending: RenderRequest? = null
  private var workerScheduled = false

  fun submit(pdf: String, targetWidth: Int, targetHeight: Int, pageIndex: Int = 0) {
    val shouldStartWorker = synchronized(lock) {
      if (disposed) {
        return
      }
      generation += 1L
      pending = RenderRequest(
        generation = generation,
        pdf = pdf,
        targetWidth = targetWidth,
        targetHeight = targetHeight,
        pageIndex = pageIndex
      )
      if (workerScheduled) {
        false
      } else {
        workerScheduled = true
        true
      }
    }

    if (shouldStartWorker) {
      try {
        executor.execute(::drainLoop)
      } catch (_: RejectedExecutionException) {
        synchronized(lock) {
          workerScheduled = false
        }
      }
    }
  }

  fun cancelPending() {
    synchronized(lock) {
      generation += 1L
      pending = null
    }
  }

  fun dispose() {
    synchronized(lock) {
      if (disposed) {
        return
      }
      disposed = true
      generation += 1L
      pending = null
    }
    executor.shutdownNow()
  }

  private fun drainLoop() {
    try {
      while (true) {
        val request = synchronized(lock) {
          val next = if (disposed) null else pending
          pending = null
          if (next == null) {
            workerScheduled = false
          }
          next
        } ?: return

        val outcome = try {
          Result.success(render(request))
        } catch (err: Throwable) {
          if (err is Error && err !is OutOfMemoryError) {
            throw err
          }
          Result.failure(err)
        }

        val stillLatest = synchronized(lock) {
          !disposed && request.generation == generation
        }
        if (!stillLatest) {
          outcome.getOrNull()?.let(recycle)
          continue
        }

        val posted = deliverOnMain {
          val stillCurrent = synchronized(lock) {
            !disposed && request.generation == generation
          }
          if (!stillCurrent) {
            outcome.getOrNull()?.let(recycle)
            return@deliverOnMain
          }
          outcome.fold(
            onSuccess = { value -> onRendered(request, value) },
            onFailure = { onError(request) }
          )
        }
        if (!posted) {
          outcome.getOrNull()?.let(recycle)
        }
      }
    } catch (err: Throwable) {
      synchronized(lock) {
        workerScheduled = false
      }
      throw err
    }
  }
}
