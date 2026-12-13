package com.kvitbit.lock

import java.io.File
import java.io.RandomAccessFile
import java.nio.channels.FileLock
import java.security.MessageDigest

internal class ReplayLocks : AutoCloseable {
  private class Held(val owner: ReplayLocks, val lock: FileLock)

  // Closing ANY descriptor for an inode can drop this process's POSIX locks.
  // Serialize even the open and close across Expo runtimes. Never unlink the files.
  private companion object {
    val held = mutableMapOf<String, Held>()
  }

  private var closed = false

  fun tryAcquire(directory: File, name: String): Boolean = synchronized(held) {
    check(!closed)
    val key = keyFor(name)
    if (held.containsKey(key)) return false

    val channel = RandomAccessFile(File(directory, "replay-$key.lock"), "rw").channel
    try {
      val lock = channel.tryLock() ?: return false
      held[key] = Held(this, lock)
      true
    } finally {
      if (!held.containsKey(key)) channel.close()
    }
  }

  fun release(name: String) = synchronized(held) {
    releaseKey(keyFor(name))
  }

  private fun releaseKey(key: String) {
    val lease = held[key] ?: return
    if (lease.owner !== this) return
    lease.lock.channel().close()
    held.remove(key)
  }

  override fun close() = synchronized(held) {
    closed = true
    held.keys.toList().forEach(::releaseKey)
  }

  private fun keyFor(name: String) =
    MessageDigest.getInstance("SHA-256").digest(name.toByteArray()).toHexString()
}
