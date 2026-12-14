  // Only present in the isolated benchmark APK. Sample file sizes including WAL and SHM.
  @com.facebook.react.bridge.ReactMethod
  fun sampleStorage(label: String) {
    val directory = reactContext.getDatabasePath("kvitbit-local.sqlite").parentFile!!
    val files = directory.walkTopDown().filter { it.isFile }.toList()
    val disk = files.sumOf { it.length() }
    val wal = files.filter { it.name.endsWith("-wal") }.sumOf { it.length() }
    val peak = java.io.File("/proc/self/status").useLines { lines ->
      lines.firstOrNull { it.startsWith("VmHWM:") }?.filter { it.isDigit() }
    }
    val elapsed = android.os.SystemClock.elapsedRealtime() - android.os.Process.getStartElapsedRealtime()
    android.util.Log.i("StorageBench", "$label elapsedMs=$elapsed peakRssKiB=$peak dbBytes=$disk walBytes=$wal")
  }
}
