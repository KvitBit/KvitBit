package com.kvitbit.pdf

import java.util.Collections
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LatestRenderCoordinatorTest {
  private data class FakeBitmap(val label: String)

  @Test
  fun rendersOffCallingThreadAndCoalescesToLatestWins() {
    val callerThread = Thread.currentThread().name
    val workerThread = AtomicReference<String>()
    val firstStarted = CountDownLatch(1)
    val releaseFirst = CountDownLatch(1)
    val latestDelivered = CountDownLatch(1)
    val renderedInputs = CopyOnWriteArrayList<String>()
    val recycled = CopyOnWriteArrayList<FakeBitmap>()
    val delivered = CopyOnWriteArrayList<FakeBitmap>()
    val errors = CopyOnWriteArrayList<Int>()

    val coordinator = LatestRenderCoordinator(
      executor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "pdf-test-worker").apply { isDaemon = true }
      },
      render = { request ->
        workerThread.set(Thread.currentThread().name)
        renderedInputs.add(request.pdf)
        if (request.pdf == "pdf-1") {
          firstStarted.countDown()
          assertTrue(releaseFirst.await(5, TimeUnit.SECONDS))
        }
        FakeBitmap(request.pdf)
      },
      recycle = { bitmap -> recycled.add(bitmap) },
      deliverOnMain = { block ->
        block()
        true
      },
      onRendered = { _, bitmap ->
        delivered.add(bitmap)
        if (bitmap.label == "pdf-3") {
          latestDelivered.countDown()
        }
      },
      onError = { request -> errors.add(request.pdf.length) }
    )

    try {
      coordinator.submit("pdf-1", 600, 850)
      assertTrue(firstStarted.await(5, TimeUnit.SECONDS))

      // Queue two replacements while pdf-1 is in flight; pdf-2 must be skipped and pdf-1 discarded.
      coordinator.submit("pdf-2", 600, 850)
      coordinator.submit("pdf-3", 600, 850)
      releaseFirst.countDown()

      assertTrue(latestDelivered.await(5, TimeUnit.SECONDS))
      assertNotEquals(callerThread, workerThread.get())
      assertEquals(listOf("pdf-1", "pdf-3"), renderedInputs.toList())
      assertEquals(listOf(FakeBitmap("pdf-1")), recycled.toList())
      assertEquals(listOf(FakeBitmap("pdf-3")), delivered.toList())
      assertTrue(errors.isEmpty())
    } finally {
      coordinator.dispose()
    }
  }

  @Test
  fun suppressesStaleErrorsAndReportsLatestFailureLength() {
    val firstStarted = CountDownLatch(1)
    val releaseFirst = CountDownLatch(1)
    val secondFailed = CountDownLatch(1)
    val errors = CopyOnWriteArrayList<Int>()

    val coordinator = LatestRenderCoordinator<FakeBitmap>(
      executor = Executors.newSingleThreadExecutor(),
      render = { request ->
        if (request.pdf == "bad-1") {
          firstStarted.countDown()
          assertTrue(releaseFirst.await(5, TimeUnit.SECONDS))
        }
        throw IllegalArgumentException("invalid ${request.pdf}")
      },
      recycle = {},
      deliverOnMain = { block ->
        block()
        true
      },
      onRendered = { _, _ -> throw AssertionError("unexpected success") },
      onError = { request ->
        errors.add(request.pdf.length)
        secondFailed.countDown()
      }
    )

    try {
      coordinator.submit("bad-1", 400, 600)
      assertTrue(firstStarted.await(5, TimeUnit.SECONDS))
      coordinator.submit("bad-latest-2", 400, 600)
      releaseFirst.countDown()

      assertTrue(secondFailed.await(5, TimeUnit.SECONDS))
      assertEquals(listOf("bad-latest-2".length), errors.toList())
    } finally {
      coordinator.dispose()
    }
  }

  @Test
  fun recyclesQueuedMainThreadDeliveryAfterSupersedeOrDispose() {
    val mainQueue = LinkedBlockingQueue<() -> Unit>()
    val queuedFirst = CountDownLatch(1)
    val queuedSecond = CountDownLatch(1)
    val recycled = Collections.synchronizedList(mutableListOf<FakeBitmap>())
    val delivered = Collections.synchronizedList(mutableListOf<FakeBitmap>())
    val errors = Collections.synchronizedList(mutableListOf<Int>())

    val coordinator = LatestRenderCoordinator(
      executor = Executors.newSingleThreadExecutor(),
      render = { request -> FakeBitmap(request.pdf) },
      recycle = { bitmap -> recycled.add(bitmap) },
      deliverOnMain = { block ->
        mainQueue.put(block)
        if (queuedFirst.count > 0) {
          queuedFirst.countDown()
        } else {
          queuedSecond.countDown()
        }
        true
      },
      onRendered = { _, bitmap -> delivered.add(bitmap) },
      onError = { request -> errors.add(request.pdf.length) }
    )

    coordinator.submit("pdf-a", 400, 600)
    assertTrue(queuedFirst.await(5, TimeUnit.SECONDS))

    // Supersede before the main-thread runnable for pdf-a runs.
    coordinator.submit("pdf-b", 400, 600)
    assertTrue(queuedSecond.await(5, TimeUnit.SECONDS))

    // Dispose before draining either queued main-thread callback.
    coordinator.dispose()

    while (mainQueue.isNotEmpty()) {
      mainQueue.poll()?.invoke()
    }

    assertEquals(listOf(FakeBitmap("pdf-a"), FakeBitmap("pdf-b")), recycled)
    assertTrue(delivered.isEmpty())
    assertTrue(errors.isEmpty())
  }
}
