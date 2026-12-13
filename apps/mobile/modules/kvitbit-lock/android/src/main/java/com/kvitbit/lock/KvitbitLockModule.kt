package com.kvitbit.lock

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class KvitbitLockModule : Module() {
  private val locks = ReplayLocks()

  override fun definition() = ModuleDefinition {
    Name("KvitbitLock")

    AsyncFunction("tryAcquire") { name: String ->
      locks.tryAcquire(requireNotNull(appContext.reactContext).noBackupFilesDir, name)
    }

    AsyncFunction("release") { name: String ->
      locks.release(name)
    }

    OnDestroy {
      locks.close()
    }
  }
}
