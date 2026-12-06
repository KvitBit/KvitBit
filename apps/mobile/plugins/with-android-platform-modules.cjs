"use strict";
// Expo config plugin: installs Kvitbit's Android native modules for:
// 1. Material You (Monet) dynamic color resolution on API 31+ (reads real ARGB ints via ContextCompat.getColor)
// 2. Android Share Sheet (ACTION_SEND / ACTION_SEND_MULTIPLE) receipt intake for image/* and application/pdf.
// 3. Installed app version code and install-source package name for native APK update checks.
// 4. Verified APK downloads and user-confirmed Android self-updates.
const fs = require("node:fs");
const path = require("node:path");
const {
  AndroidConfig,
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
  withMainActivity,
} = require("expo/config-plugins");

const DYNAMIC_COLOR_MODULE_KT = `package com.kvitbit.app

import android.os.Build
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class KvitbitDynamicColorModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "KvitbitDynamicColor"

  @ReactMethod
  fun getDynamicPalette(promise: Promise) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
      promise.resolve(null)
      return
    }
    try {
      val map = Arguments.createMap()
      val resources = mapOf(
        "system_accent1_600" to android.R.color.system_accent1_600,
        "system_accent1_200" to android.R.color.system_accent1_200,
        "system_accent1_500" to android.R.color.system_accent1_500,
        "system_accent2_600" to android.R.color.system_accent2_600,
        "system_accent2_200" to android.R.color.system_accent2_200,
        "system_accent3_600" to android.R.color.system_accent3_600,
        "system_accent3_200" to android.R.color.system_accent3_200,
        "system_neutral1_10" to android.R.color.system_neutral1_10,
        "system_neutral1_900" to android.R.color.system_neutral1_900
      )
      for ((key, resId) in resources) {
        map.putInt(key, ContextCompat.getColor(reactContext, resId))
      }
      promise.resolve(map)
    } catch (err: Throwable) {
      promise.resolve(null)
    }
  }
}
`;

const SHARE_INTENT_MODULE_KT = `package com.kvitbit.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File
import java.io.FileOutputStream
import java.util.UUID
import java.util.concurrent.Executors
import org.json.JSONObject

data class SharedReceiptItem(
  val uri: String,
  val filename: String,
  val mimeType: String,
  val sizeBytes: Long
)

object KvitbitShareInbox {
  private const val MAX_FILE_BYTES = 20L * 1024L * 1024L
  private val executor = Executors.newSingleThreadExecutor()
  @Volatile var listener: (() -> Unit)? = null

  private fun directory(context: Context) =
    File(context.filesDir, "kvitbit-shared-receipts").apply { mkdirs() }

  fun handleIntent(context: Context, intent: Intent?) {
    if (intent == null) return
    val action = intent.action ?: return
    if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return
    val uris = mutableListOf<Uri>()
    if (action == Intent.ACTION_SEND) {
      val single = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
      } else {
        @Suppress("DEPRECATION")
        intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
      }
      if (single != null) uris.add(single)
    } else {
      val multiple = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
      } else {
        @Suppress("DEPRECATION")
        intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
      }
      if (multiple != null) uris.addAll(multiple)
    }
    val clip = intent.clipData
    if (uris.isEmpty() && clip != null) {
      for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let(uris::add)
    }
    if (uris.isEmpty()) return
    intent.removeExtra(Intent.EXTRA_STREAM)
    intent.clipData = null

    val app = context.applicationContext
    val fallbackType = intent.type
    executor.execute {
      val root = directory(app)
      for (uri in uris.distinct()) {
        if (uri.scheme != "content") continue
        val id = UUID.randomUUID().toString()
        val staging = File(root, "." + id)
        try {
          val mimeType = app.contentResolver.getType(uri) ?: fallbackType ?: continue
          if (!mimeType.startsWith("image/") && mimeType != "application/pdf") continue
          val filename = resolveFilename(app, uri, mimeType)
          check(staging.mkdir())
          val file = File(staging, "receipt")
          val input = app.contentResolver.openInputStream(uri) ?: continue
          input.use {
            FileOutputStream(file).use { output ->
              val buffer = ByteArray(8192)
              var size = 0L
              while (true) {
                val count = input.read(buffer)
                if (count == -1) break
                size += count
                check(size <= MAX_FILE_BYTES)
                output.write(buffer, 0, count)
              }
              output.fd.sync()
            }
          }
          check(file.length() > 0)
          FileOutputStream(File(staging, "metadata.json")).use { output ->
            output.write(JSONObject().put("filename", filename)
              .put("mimeType", mimeType).toString().toByteArray())
            output.fd.sync()
          }
          check(staging.renameTo(File(root, id)))
        } catch (_: Exception) {
          // A revoked or oversized share must leave the other files available.
        } finally {
          staging.deleteRecursively()
        }
      }
      listener?.invoke()
    }
  }

  private fun resolveFilename(context: Context, uri: Uri, mimeType: String): String {
    context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
      if (cursor.moveToFirst()) {
        val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        if (idx >= 0) {
          val name = cursor.getString(idx)
          if (!name.isNullOrBlank()) return name
        }
      }
    }
    val ext = when (mimeType) {
      "application/pdf" -> "pdf"
      "image/png" -> "png"
      "image/webp" -> "webp"
      else -> "jpg"
    }
    return "shared-receipt.$ext"
  }

  private fun entries(context: Context) =
    directory(context).listFiles()?.filter { it.isDirectory && !it.name.startsWith(".") }.orEmpty()

  fun list(context: Context): List<SharedReceiptItem> = entries(context).mapNotNull { dir ->
    try {
      val file = File(dir, "receipt")
      val meta = JSONObject(File(dir, "metadata.json").readText())
      SharedReceiptItem(Uri.fromFile(file).toString(), meta.getString("filename"),
        meta.getString("mimeType"), file.length())
    } catch (_: Exception) {
      null
    }
  }

  fun acknowledge(context: Context, uris: Set<String>) {
    for (dir in entries(context)) {
      if (Uri.fromFile(File(dir, "receipt")).toString() in uris) dir.deleteRecursively()
    }
  }
}

class KvitbitShareIntentModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "KvitbitShareIntent"

  override fun initialize() {
    super.initialize()
    KvitbitShareInbox.listener = {
      if (reactContext.hasActiveReactInstance()) {
        reactContext
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit("KvitbitSharedReceipts", null)
      }
    }
  }

  override fun invalidate() {
    KvitbitShareInbox.listener = null
    super.invalidate()
  }

  @ReactMethod
  fun listPendingSharedFiles(promise: Promise) {
    val items = KvitbitShareInbox.list(reactContext)
    val array = Arguments.createArray()
    for (item in items) {
      val map = Arguments.createMap()
      map.putString("uri", item.uri)
      map.putString("filename", item.filename)
      map.putString("mimeType", item.mimeType)
      map.putDouble("sizeBytes", item.sizeBytes.toDouble())
      array.pushMap(map)
    }
    promise.resolve(array)
  }

  @ReactMethod
  fun acknowledgeSharedFiles(uris: ReadableArray, promise: Promise) {
    val acknowledged = (0 until uris.size()).mapNotNull { uris.getString(it) }.toSet()
    KvitbitShareInbox.acknowledge(reactContext, acknowledged)
    promise.resolve(null)
  }
}
`;

const APP_INFO_MODULE_KT = `package com.kvitbit.app

import android.content.pm.PackageManager
import android.os.Build
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule

class KvitbitAppInfoModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "KvitbitAppInfo"

  override fun getConstants(): Map<String, Any?> {
    val packageManager = reactContext.packageManager
    val packageName = reactContext.packageName
    val versionCode = try {
      val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        packageManager.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0))
      } else {
        @Suppress("DEPRECATION")
        packageManager.getPackageInfo(packageName, 0)
      }
      info.longVersionCode.toString()
    } catch (_: PackageManager.NameNotFoundException) {
      null
    }
    val installingPackageName = try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        packageManager.getInstallSourceInfo(packageName).installingPackageName
      } else {
        @Suppress("DEPRECATION")
        packageManager.getInstallerPackageName(packageName)
      }
    } catch (_: PackageManager.NameNotFoundException) {
      null
    }
    return mapOf(
      "versionCode" to versionCode,
      "installingPackageName" to installingPackageName
    )
  }
}
`;

const BOT_PROOF_MODULE_KT = `package com.kvitbit.app

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import kotlin.math.exp
import kotlin.math.min
import kotlin.math.pow

class KvitbitBotProofModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  private val activeCancels = ConcurrentHashMap<String, AtomicBoolean>()
  private val coordinator = Executors.newCachedThreadPool()

  override fun getName(): String = "KvitbitBotProof"

  @ReactMethod
  fun cancel(solveId: String) {
    activeCancels[solveId]?.set(true)
  }

  @ReactMethod
  fun solve(
    solveId: String,
    algorithm: String,
    nonceHex: String,
    saltHex: String,
    cost: Int,
    keyLength: Int,
    memoryCost: Int,
    parallelism: Int,
    keyPrefix: String,
    promise: Promise
  ) {
    val cancelled = AtomicBoolean(false)
    activeCancels[solveId] = cancelled

    coordinator.execute {
      try {
        val nonce = hexToBytes(nonceHex)
        val salt = hexToBytes(saltHex)
        if (nonce == null || salt == null || nonce.isEmpty() || salt.isEmpty()) {
          promise.reject("INVALID_PARAMS", "Invalid nonce or salt")
          return@execute
        }
        val prefix = keyPrefix.lowercase()
        val expectedAttempts = maxOf(1.0, 16.0.pow(prefix.length))
        val startedAt = System.currentTimeMillis()
        val workerCount = minOf(4, maxOf(1, Runtime.getRuntime().availableProcessors()))
        val pool = Executors.newFixedThreadPool(workerCount)
        val found = AtomicBoolean(false)
        val attempts = AtomicInteger(0)
        val resultCounter = AtomicInteger(-1)
        val resultHex = AtomicReference<String?>(null)
        val failure = AtomicReference<Throwable?>(null)
        val latch = CountDownLatch(workerCount)
        val reportStride = if (algorithm == "ARGON2ID") 1 else 8

        for (workerIdx in 0 until workerCount) {
          pool.execute {
            try {
              val password = ByteArray(nonce.size + 4)
              System.arraycopy(nonce, 0, password, 0, nonce.size)
              val argon = if (algorithm == "ARGON2ID") {
                Argon2idWorkspace(memoryCost, cost, parallelism, keyLength)
              } else null
              val sha = if (algorithm == "SHA-256") MessageDigest.getInstance("SHA-256") else null
              val hmac = if (algorithm == "PBKDF2/SHA-256") Mac.getInstance("HmacSHA256") else null

              var counter = workerIdx.toLong()
              val maxCounter = 0xffffffffL
              while (counter <= maxCounter && !found.get() && !cancelled.get()) {
                val c = counter.toInt()
                password[nonce.size] = (c ushr 24).toByte()
                password[nonce.size + 1] = (c ushr 16).toByte()
                password[nonce.size + 2] = (c ushr 8).toByte()
                password[nonce.size + 3] = c.toByte()

                val derived = when (algorithm) {
                  "ARGON2ID" -> argon!!.derive(password, salt)
                  "PBKDF2/SHA-256" -> derivePbkdf2(hmac!!, password, salt, cost, keyLength)
                  "SHA-256" -> deriveSha256(sha!!, salt, password, cost, keyLength)
                  else -> throw IllegalArgumentException("Unsupported algorithm: $algorithm")
                }

                val hex = bytesToHex(derived)
                if (hex.startsWith(prefix)) {
                  if (found.compareAndSet(false, true)) {
                    resultCounter.set(c)
                    resultHex.set(hex)
                  }
                  break
                }

                val count = attempts.incrementAndGet()
                if (count % reportStride == 0 && !found.get() && !cancelled.get()) {
                  val progress = min(0.99, 1.0 - exp(-count.toDouble() / expectedAttempts))
                  emitProgress(solveId, progress)
                }
                counter += workerCount
              }
            } catch (err: Throwable) {
              failure.compareAndSet(null, err)
              found.set(true)
            } finally {
              latch.countDown()
            }
          }
        }

        latch.await()
        pool.shutdownNow()

        val err = failure.get()
        if (err != null) {
          promise.reject("SOLVE_ERROR", err.message ?: "Solve failed", err)
          return@execute
        }
        val solvedHex = resultHex.get()
        if (cancelled.get() && solvedHex == null) {
          val map = Arguments.createMap()
          map.putBoolean("aborted", true)
          promise.resolve(map)
          return@execute
        }
        if (solvedHex != null) {
          emitProgress(solveId, 1.0)
          val map = Arguments.createMap()
          map.putInt("counter", resultCounter.get())
          map.putString("derivedKey", solvedHex)
          map.putDouble("time", maxOf(0L, System.currentTimeMillis() - startedAt).toDouble())
          promise.resolve(map)
        } else {
          promise.reject("SOLVE_EXHAUSTED", "No solution found")
        }
      } catch (err: Throwable) {
        promise.reject("SOLVE_ERROR", err.message ?: "Solve failed", err)
      } finally {
        activeCancels.remove(solveId)
      }
    }
  }

  private fun emitProgress(solveId: String, progress: Double) {
    if (!reactContext.hasActiveReactInstance()) return
    val payload = Arguments.createMap()
    payload.putString("solveId", solveId)
    payload.putDouble("progress", progress)
    reactContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit("KvitbitBotProofProgress", payload)
  }

  companion object {
    private val HEX = "0123456789abcdef".toCharArray()

    private fun bytesToHex(bytes: ByteArray): String {
      val out = CharArray(bytes.size * 2)
      for (i in bytes.indices) {
        val v = bytes[i].toInt() and 0xff
        out[i * 2] = HEX[v ushr 4]
        out[i * 2 + 1] = HEX[v and 0x0f]
      }
      return String(out)
    }

    private fun hexToBytes(hex: String): ByteArray? {
      if (hex.length % 2 != 0) return null
      val out = ByteArray(hex.length / 2)
      for (i in out.indices) {
        val hi = Character.digit(hex[i * 2], 16)
        val lo = Character.digit(hex[i * 2 + 1], 16)
        if (hi < 0 || lo < 0) return null
        out[i] = ((hi shl 4) or lo).toByte()
      }
      return out
    }

    private fun deriveSha256(
      sha: MessageDigest,
      salt: ByteArray,
      password: ByteArray,
      cost: Int,
      keyLength: Int
    ): ByteArray {
      sha.reset()
      sha.update(salt)
      sha.update(password)
      var digest = sha.digest()
      for (i in 1 until cost) {
        sha.reset()
        digest = sha.digest(digest)
      }
      return if (keyLength == digest.size) digest else digest.copyOf(keyLength)
    }

    private fun derivePbkdf2(
      hmac: Mac,
      password: ByteArray,
      salt: ByteArray,
      iterations: Int,
      keyLength: Int
    ): ByteArray {
      hmac.init(SecretKeySpec(password, "HmacSHA256"))
      val blocks = (keyLength + 31) / 32
      val out = ByteArray(blocks * 32)
      val saltBlock = ByteArray(salt.size + 4)
      System.arraycopy(salt, 0, saltBlock, 0, salt.size)
      for (block in 1..blocks) {
        saltBlock[salt.size] = (block ushr 24).toByte()
        saltBlock[salt.size + 1] = (block ushr 16).toByte()
        saltBlock[salt.size + 2] = (block ushr 8).toByte()
        saltBlock[salt.size + 3] = block.toByte()
        var u = hmac.doFinal(saltBlock)
        val t = u.copyOf()
        for (i in 1 until iterations) {
          u = hmac.doFinal(u)
          for (j in 0 until 32) t[j] = (t[j].toInt() xor u[j].toInt()).toByte()
        }
        System.arraycopy(t, 0, out, (block - 1) * 32, 32)
      }
      return if (keyLength == out.size) out else out.copyOf(keyLength)
    }

    private val BLAKE2B_IV = longArrayOf(
      0x6a09e667f3bcc908UL.toLong(),
      0xbb67ae8584caa73bUL.toLong(),
      0x3c6ef372fe94f82bUL.toLong(),
      0xa54ff53a5f1d36f1UL.toLong(),
      0x510e527fade682d1UL.toLong(),
      0x9b05688c2b3e6c1fUL.toLong(),
      0x1f83d9abfb41bd6bUL.toLong(),
      0x5be0cd19137e2179UL.toLong()
    )

    private val BLAKE2B_SIGMA = intArrayOf(
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
      14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3,
      11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4,
      7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8,
      9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13,
      2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9,
      12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11,
      13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10,
      6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5,
      10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0,
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
      14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3
    )

    private fun readLe64(buf: ByteArray, off: Int): Long =
      (buf[off].toLong() and 0xffL) or
        ((buf[off + 1].toLong() and 0xffL) shl 8) or
        ((buf[off + 2].toLong() and 0xffL) shl 16) or
        ((buf[off + 3].toLong() and 0xffL) shl 24) or
        ((buf[off + 4].toLong() and 0xffL) shl 32) or
        ((buf[off + 5].toLong() and 0xffL) shl 40) or
        ((buf[off + 6].toLong() and 0xffL) shl 48) or
        ((buf[off + 7].toLong() and 0xffL) shl 56)

    private fun writeLe32(buf: ByteArray, off: Int, v: Int) {
      buf[off] = v.toByte()
      buf[off + 1] = (v ushr 8).toByte()
      buf[off + 2] = (v ushr 16).toByte()
      buf[off + 3] = (v ushr 24).toByte()
    }

    private fun writeLe64(buf: ByteArray, off: Int, v: Long) {
      buf[off] = v.toByte()
      buf[off + 1] = (v ushr 8).toByte()
      buf[off + 2] = (v ushr 16).toByte()
      buf[off + 3] = (v ushr 24).toByte()
      buf[off + 4] = (v ushr 32).toByte()
      buf[off + 5] = (v ushr 40).toByte()
      buf[off + 6] = (v ushr 48).toByte()
      buf[off + 7] = (v ushr 56).toByte()
    }

    private fun blake2bG(v: LongArray, m: LongArray, a: Int, b: Int, c: Int, d: Int, ix: Int, iy: Int) {
      v[a] = v[a] + v[b] + m[ix]
      v[d] = (v[d] xor v[a]).rotateRight(32)
      v[c] = v[c] + v[d]
      v[b] = (v[b] xor v[c]).rotateRight(24)
      v[a] = v[a] + v[b] + m[iy]
      v[d] = (v[d] xor v[a]).rotateRight(16)
      v[c] = v[c] + v[d]
      v[b] = (v[b] xor v[c]).rotateRight(63)
    }

    private fun blake2b(input: ByteArray, outLen: Int): ByteArray {
      val h = BLAKE2B_IV.copyOf()
      h[0] = h[0] xor (0x01010000L xor outLen.toLong())
      val v = LongArray(16)
      val m = LongArray(16)
      val block = ByteArray(128)
      var offset = 0
      while (input.size - offset > 128) {
        System.arraycopy(input, offset, block, 0, 128)
        offset += 128
        compressBlake2b(h, v, m, block, offset.toLong(), false)
      }
      block.fill(0)
      System.arraycopy(input, offset, block, 0, input.size - offset)
      compressBlake2b(h, v, m, block, input.size.toLong(), true)
      val out = ByteArray(64)
      for (i in 0 until 8) writeLe64(out, i * 8, h[i])
      return if (outLen == 64) out else out.copyOf(outLen)
    }

    private fun compressBlake2b(
      h: LongArray,
      v: LongArray,
      m: LongArray,
      block: ByteArray,
      bytesRead: Long,
      isLast: Boolean
    ) {
      System.arraycopy(h, 0, v, 0, 8)
      System.arraycopy(BLAKE2B_IV, 0, v, 8, 8)
      v[12] = v[12] xor bytesRead
      if (isLast) v[14] = v[14] xor -1L
      for (i in 0 until 16) m[i] = readLe64(block, i * 8)
      for (r in 0 until 12) {
        val s = r * 16
        blake2bG(v, m, 0, 4, 8, 12, BLAKE2B_SIGMA[s], BLAKE2B_SIGMA[s + 1])
        blake2bG(v, m, 1, 5, 9, 13, BLAKE2B_SIGMA[s + 2], BLAKE2B_SIGMA[s + 3])
        blake2bG(v, m, 2, 6, 10, 14, BLAKE2B_SIGMA[s + 4], BLAKE2B_SIGMA[s + 5])
        blake2bG(v, m, 3, 7, 11, 15, BLAKE2B_SIGMA[s + 6], BLAKE2B_SIGMA[s + 7])
        blake2bG(v, m, 0, 5, 10, 15, BLAKE2B_SIGMA[s + 8], BLAKE2B_SIGMA[s + 9])
        blake2bG(v, m, 1, 6, 11, 12, BLAKE2B_SIGMA[s + 10], BLAKE2B_SIGMA[s + 11])
        blake2bG(v, m, 2, 7, 8, 13, BLAKE2B_SIGMA[s + 12], BLAKE2B_SIGMA[s + 13])
        blake2bG(v, m, 3, 4, 9, 14, BLAKE2B_SIGMA[s + 14], BLAKE2B_SIGMA[s + 15])
      }
      for (i in 0 until 8) h[i] = h[i] xor v[i] xor v[i + 8]
    }

    private fun blake2bLong(input: ByteArray, outLen: Int): ByteArray {
      val prefixed = ByteArray(4 + input.size)
      writeLe32(prefixed, 0, outLen)
      System.arraycopy(input, 0, prefixed, 4, input.size)
      if (outLen <= 64) return blake2b(prefixed, outLen)
      val out = ByteArray(outLen)
      var v = blake2b(prefixed, 64)
      System.arraycopy(v, 0, out, 0, 32)
      var pos = 32
      while (outLen - pos > 64) {
        v = blake2b(v, 64)
        System.arraycopy(v, 0, out, pos, 32)
        pos += 32
      }
      val tail = blake2b(v, outLen - pos)
      System.arraycopy(tail, 0, out, pos, tail.size)
      return out
    }
  }

  private class Argon2idWorkspace(
    rawMemoryCost: Int,
    rawPasses: Int,
    rawParallelism: Int,
    rawKeyLength: Int
  ) {
    private val parallelism = maxOf(1, rawParallelism)
    private val passes = maxOf(1, rawPasses)
    private val tagLength = maxOf(4, rawKeyLength)
    private val memoryCost = maxOf(8 * parallelism, rawMemoryCost)
    private val segmentLength = memoryCost / (parallelism * 4)
    private val laneLength = segmentLength * 4
    private val totalBlocks = laneLength * parallelism
    private val mem = LongArray(totalBlocks * 128)
    private val zeroBlock = LongArray(128)
    private val inputBlock = LongArray(128)
    private val addrBlock = LongArray(128)
    private val tmpR = LongArray(128)
    private val tmpZ = LongArray(128)
    private val seedBuf = ByteArray(72)
    private val finalBytes = ByteArray(1024)

    fun derive(password: ByteArray, salt: ByteArray): ByteArray {
      val h0Input = ByteArray(40 + password.size + salt.size)
      var pos = 0
      writeLe32(h0Input, pos, parallelism); pos += 4
      writeLe32(h0Input, pos, tagLength); pos += 4
      writeLe32(h0Input, pos, memoryCost); pos += 4
      writeLe32(h0Input, pos, passes); pos += 4
      writeLe32(h0Input, pos, 0x13); pos += 4
      writeLe32(h0Input, pos, 2); pos += 4
      writeLe32(h0Input, pos, password.size); pos += 4
      System.arraycopy(password, 0, h0Input, pos, password.size); pos += password.size
      writeLe32(h0Input, pos, salt.size); pos += 4
      System.arraycopy(salt, 0, h0Input, pos, salt.size); pos += salt.size
      writeLe32(h0Input, pos, 0); pos += 4
      writeLe32(h0Input, pos, 0)

      val h0 = blake2b(h0Input, 64)
      System.arraycopy(h0, 0, seedBuf, 0, 64)
      for (lane in 0 until parallelism) {
        writeLe32(seedBuf, 64, 0)
        writeLe32(seedBuf, 68, lane)
        writeBlock(blake2bLong(seedBuf, 1024), lane * laneLength)
        writeLe32(seedBuf, 64, 1)
        writeBlock(blake2bLong(seedBuf, 1024), lane * laneLength + 1)
      }

      for (pass in 0 until passes) {
        for (slice in 0 until 4) {
          for (lane in 0 until parallelism) {
            fillSegment(pass, slice, lane)
          }
        }
      }

      tmpR.fill(0L)
      for (lane in 0 until parallelism) {
        val off = (lane * laneLength + (laneLength - 1)) * 128
        for (i in 0 until 128) tmpR[i] = tmpR[i] xor mem[off + i]
      }
      for (i in 0 until 128) writeLe64(finalBytes, i * 8, tmpR[i])
      return blake2bLong(finalBytes, tagLength)
    }

    private fun writeBlock(bytes: ByteArray, blockIndex: Int) {
      val base = blockIndex * 128
      for (i in 0 until 128) mem[base + i] = readLe64(bytes, i * 8)
    }

    private fun fillSegment(pass: Int, slice: Int, lane: Int) {
      val dataIndependent = pass == 0 && slice < 2
      if (dataIndependent) {
        inputBlock.fill(0L)
        inputBlock[0] = pass.toLong()
        inputBlock[1] = lane.toLong()
        inputBlock[2] = slice.toLong()
        inputBlock[3] = totalBlocks.toLong()
        inputBlock[4] = passes.toLong()
        inputBlock[5] = 2L
      }
      var addrCounter = 0L
      val laneOffset = lane * laneLength * 128
      val segmentStart = slice * segmentLength
      val startIdx = if (pass == 0 && slice == 0) 2 else 0
      for (idx in startIdx until segmentLength) {
        val currCol = segmentStart + idx
        val prevCol = if (currCol == 0) laneLength - 1 else currCol - 1
        val prevOff = laneOffset + prevCol * 128
        val addrPos = idx % 128
        if (dataIndependent && (addrCounter == 0L || addrPos == 0)) {
          addrCounter += 1L
          inputBlock[6] = addrCounter
          fillBlock(zeroBlock, 0, inputBlock, 0, addrBlock, 0, false)
          fillBlock(zeroBlock, 0, addrBlock, 0, addrBlock, 0, false)
        }
        val addrWord = if (dataIndependent) addrBlock[addrPos] else mem[prevOff]
        val j1 = addrWord and 0xffffffffL
        val j2 = addrWord ushr 32
        val refLane = if (pass == 0 && slice == 0) lane else (j2 % parallelism.toLong()).toInt()
        val refAreaSize = referenceArea(pass, slice, idx, refLane == lane).toLong()
        val x = (j1 * j1) ushr 32
        val y = (refAreaSize * x) ushr 32
        val relPos = (refAreaSize - 1L - y).toInt()
        val startPos = if (pass == 0 || slice == 3) 0 else (slice + 1) * segmentLength
        val refCol = (startPos + relPos) % laneLength
        val refOff = (refLane * laneLength + refCol) * 128
        fillBlock(mem, prevOff, mem, refOff, mem, laneOffset + currCol * 128, pass > 0)
      }
    }

    private fun referenceArea(pass: Int, slice: Int, idx: Int, sameLane: Boolean): Int {
      if (pass == 0 && slice == 0) return idx - 1
      val completed = if (pass == 0) slice * segmentLength else laneLength - segmentLength
      if (sameLane) return completed + idx - 1
      return completed - if (idx == 0) 1 else 0
    }

    private fun fillBlock(
      prev: LongArray,
      prevOff: Int,
      ref: LongArray,
      refOff: Int,
      next: LongArray,
      nextOff: Int,
      xorIntoNext: Boolean
    ) {
      for (i in 0 until 128) {
        val r = prev[prevOff + i] xor ref[refOff + i]
        tmpR[i] = r
        tmpZ[i] = r
      }
      for (r in 0 until 8) {
        val b = r * 16
        permute16(
          tmpZ,
          b, b + 1, b + 2, b + 3, b + 4, b + 5, b + 6, b + 7,
          b + 8, b + 9, b + 10, b + 11, b + 12, b + 13, b + 14, b + 15
        )
      }
      for (c in 0 until 8) {
        val b = c * 2
        permute16(
          tmpZ,
          b, b + 1, b + 16, b + 17, b + 32, b + 33, b + 48, b + 49,
          b + 64, b + 65, b + 80, b + 81, b + 96, b + 97, b + 112, b + 113
        )
      }
      if (xorIntoNext) {
        for (i in 0 until 128) next[nextOff + i] = next[nextOff + i] xor tmpR[i] xor tmpZ[i]
      } else {
        for (i in 0 until 128) next[nextOff + i] = tmpR[i] xor tmpZ[i]
      }
    }

    private fun argonGB(w: LongArray, a: Int, b: Int, c: Int, d: Int) {
      var x = w[a]; var y = w[b]
      w[a] = x + y + (((x and 0xffffffffL) * (y and 0xffffffffL)) shl 1)
      w[d] = (w[d] xor w[a]).rotateRight(32)

      x = w[c]; y = w[d]
      w[c] = x + y + (((x and 0xffffffffL) * (y and 0xffffffffL)) shl 1)
      w[b] = (w[b] xor w[c]).rotateRight(24)

      x = w[a]; y = w[b]
      w[a] = x + y + (((x and 0xffffffffL) * (y and 0xffffffffL)) shl 1)
      w[d] = (w[d] xor w[a]).rotateRight(16)

      x = w[c]; y = w[d]
      w[c] = x + y + (((x and 0xffffffffL) * (y and 0xffffffffL)) shl 1)
      w[b] = (w[b] xor w[c]).rotateRight(63)
    }

    private fun permute16(
      w: LongArray,
      i0: Int, i1: Int, i2: Int, i3: Int,
      i4: Int, i5: Int, i6: Int, i7: Int,
      i8: Int, i9: Int, i10: Int, i11: Int,
      i12: Int, i13: Int, i14: Int, i15: Int
    ) {
      argonGB(w, i0, i4, i8, i12)
      argonGB(w, i1, i5, i9, i13)
      argonGB(w, i2, i6, i10, i14)
      argonGB(w, i3, i7, i11, i15)
      argonGB(w, i0, i5, i10, i15)
      argonGB(w, i1, i6, i11, i12)
      argonGB(w, i2, i7, i8, i13)
      argonGB(w, i3, i4, i9, i14)
    }
  }
}
`;

const PLATFORM_PACKAGE_KT = `package com.kvitbit.app

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class KvitbitPlatformPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(
      KvitbitDynamicColorModule(reactContext),
      KvitbitShareIntentModule(reactContext),
      KvitbitAppInfoModule(reactContext),
      KvitbitBotProofModule(reactContext),
      KvitbitApkUpdaterModule(reactContext)
    )

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
`;

const packageListBlock = /PackageList\(this\)\.packages\.apply\s*\{/;
const superOnCreate = /super\.onCreate\(([^)]*)\)/;
const trailingActivityBrace = /(\n\}\s*)$/;

function registerPlatformPackageInMainApplication(contents) {
  if (contents.includes("KvitbitPlatformPackage()")) return contents;
  return contents.replace(
    packageListBlock,
    "PackageList(this).packages.apply {\n              add(KvitbitPlatformPackage())",
  );
}

function wireShareIntentInMainActivity(contents) {
  let updated = contents;
  if (!updated.includes("KvitbitShareInbox.handleIntent")) {
    updated = updated.replace(
      superOnCreate,
      "super.onCreate($1)\n    KvitbitShareInbox.handleIntent(this, intent)",
    );
    if (!updated.includes("override fun onNewIntent")) {
      updated = updated.replace(
        trailingActivityBrace,
        "\n  override fun onNewIntent(intent: android.content.Intent) {\n    super.onNewIntent(intent)\n    setIntent(intent)\n    KvitbitShareInbox.handleIntent(this, intent)\n  }\n$1",
      );
    }
  }
  return updated;
}

const withAndroidPlatformModules = (config) => {
  const withPermissions = AndroidConfig.Permissions.withPermissions(config, [
    "android.permission.ACCESS_NETWORK_STATE",
    // Google Play restricts this permission. A Play build must omit it and disable APK self-update.
    "android.permission.REQUEST_INSTALL_PACKAGES",
  ]);
  const withInstallerReceiver = withAndroidManifest(withPermissions, (mod) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    const name = "com.kvitbit.app.KvitbitApkInstallReceiver";
    application.receiver ??= [];
    if (!application.receiver.some((receiver) => receiver.$["android:name"] === name)) {
      application.receiver.push({ $: { "android:name": name, "android:exported": "false" } });
    }
    return mod;
  });
  const withGeneratedSources = withDangerousMod(withInstallerReceiver, [
    "android",
    (mod) => {
      const pkgDir = path.join(
        mod.modRequest.platformProjectRoot,
        "app/src/main/java/com/kvitbit/app",
      );
      fs.mkdirSync(pkgDir, { recursive: true });
      fs.writeFileSync(path.join(pkgDir, "KvitbitDynamicColorModule.kt"), DYNAMIC_COLOR_MODULE_KT);
      fs.writeFileSync(path.join(pkgDir, "KvitbitShareIntentModule.kt"), SHARE_INTENT_MODULE_KT);
      fs.writeFileSync(path.join(pkgDir, "KvitbitAppInfoModule.kt"), APP_INFO_MODULE_KT);
      fs.writeFileSync(path.join(pkgDir, "KvitbitBotProofModule.kt"), BOT_PROOF_MODULE_KT);
      fs.copyFileSync(
        path.join(__dirname, "KvitbitApkUpdaterModule.kt"),
        path.join(pkgDir, "KvitbitApkUpdaterModule.kt"),
      );
      fs.writeFileSync(path.join(pkgDir, "KvitbitPlatformPackage.kt"), PLATFORM_PACKAGE_KT);
      return mod;
    },
  ]);
  const withRegisteredPackage = withMainApplication(withGeneratedSources, (mod) => {
    mod.modResults.contents = registerPlatformPackageInMainApplication(mod.modResults.contents);
    return mod;
  });
  return withMainActivity(withRegisteredPackage, (mod) => {
    mod.modResults.contents = wireShareIntentInMainActivity(mod.modResults.contents);
    return mod;
  });
};

module.exports = withAndroidPlatformModules;
module.exports.registerPlatformPackageInMainApplication = registerPlatformPackageInMainApplication;
module.exports.wireShareIntentInMainActivity = wireShareIntentInMainActivity;
