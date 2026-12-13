package com.kvitbit.lock

import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReplayLocksTest {
  @Test
  fun testIndependentOwners() {
    val directory = InstrumentationRegistry.getInstrumentation().targetContext.noBackupFilesDir
    ReplayLocks().use { first ->
      ReplayLocks().use { second ->
        assertTrue(first.tryAcquire(directory, "scope"))
        assertFalse(second.tryAcquire(directory, "scope"))
        second.release("scope")
        assertFalse(second.tryAcquire(directory, "scope"))
        assertTrue(second.tryAcquire(directory, "other"))
        first.close()
        assertTrue(second.tryAcquire(directory, "scope"))
      }
    }
  }
}
