package dev.slipstream.updater

import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import kotlin.concurrent.thread

/**
 * Updates the app in place to the release its server names (JavaScript decides when, see
 * src/update). Three steps, each one call:
 *
 * - `download(url, sha256, fileName)`: fetches the APK into the cache (`cacheDir/updates`),
 *   following redirects (GitHub's release assets redirect to their storage), reporting
 *   `onDownloadProgress` events and hashing as it goes. A file whose SHA-256 is not the expected
 *   one is deleted and refused (`ERR_CHECKSUM`); nothing unverified is ever kept.
 * - `canInstallPackages()` / `openInstallPermissionSettings()`: Android's "install unknown apps"
 *   permission for this app, asked once in the system's own screen.
 * - `install(path)`: hands a downloaded APK to Android's PackageInstaller in a session. Android
 *   shows its confirmation, installs over this app (same package, same signing key) and restarts
 *   it. The promise settles with the outcome: refused, cancelled or failed with Android's reason.
 *
 * `versionName()` is the installed app's version. Every step is logged
 * (`adb logcat -s SlipstreamUpdater`).
 */
class AppUpdaterModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  @Volatile private var cancelled = false
  @Volatile private var downloading = false

  /** The install waiting for Android's answer, by session id. */
  private val pending = mutableMapOf<Int, Promise>()
  private var receiver: BroadcastReceiver? = null

  override fun definition() = ModuleDefinition {
    Name("SlipstreamAppUpdater")

    Events(PROGRESS_EVENT)

    // An update that was installed (or left behind) is no use any more.
    OnCreate { updatesDir(context).listFiles()?.forEach { it.delete() } }

    OnDestroy {
      receiver?.let { runCatching { context.unregisterReceiver(it) } }
      receiver = null
    }

    Function("versionName") { versionName(context) }

    Function("canInstallPackages") { canInstallPackages(context) }

    AsyncFunction("openInstallPermissionSettings") { promise: Promise ->
      openInstallPermissionSettings(promise)
    }

    AsyncFunction("download") { url: String, sha256: String, fileName: String, promise: Promise ->
      download(url, sha256, fileName, promise)
    }

    Function("cancelDownload") { cancelled = true }

    AsyncFunction("install") { path: String, promise: Promise -> install(path, promise) }
  }

  private fun versionName(context: Context): String =
    try {
      context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: ""
    } catch (error: Exception) {
      ""
    }

  private fun canInstallPackages(context: Context): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.O || context.packageManager.canRequestPackageInstalls()

  private fun openInstallPermissionSettings(promise: Promise) {
    val context = this.context
    val activity = appContext.currentActivity
    val intents =
      listOf(
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}")),
        // Some TV systems leave out the per-app screen; the security settings hold the switch.
        Intent(Settings.ACTION_SECURITY_SETTINGS),
      )
    for (intent in intents) {
      try {
        if (activity != null) {
          activity.startActivity(intent)
        } else {
          context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        promise.resolve(null)
        return
      } catch (error: ActivityNotFoundException) {
        Log.w(TAG, "no settings screen for ${intent.action}")
      }
    }
    promise.reject("ERR_NO_SETTINGS", "No settings screen allows installing apps", null)
  }

  private fun updatesDir(context: Context): File = File(context.cacheDir, "updates").apply { mkdirs() }

  private fun download(url: String, sha256: String, fileName: String, promise: Promise) {
    if (!FILE_NAME.matches(fileName)) {
      promise.reject("ERR_DOWNLOAD", "Not an APK file name: $fileName", null)
      return
    }
    if (!SHA256.matches(sha256)) {
      promise.reject("ERR_CHECKSUM", "Not a SHA-256: $sha256", null)
      return
    }
    if (downloading) {
      promise.reject("ERR_DOWNLOAD_BUSY", "A download is already running", null)
      return
    }
    val context = this.context
    downloading = true
    cancelled = false
    thread(name = "SlipstreamUpdateDownload") {
      val dir = updatesDir(context)
      dir.listFiles()?.forEach { it.delete() }
      val partial = File(dir, "$fileName.part")
      val target = File(dir, fileName)
      try {
        val connection = open(url, context)
        try {
          val total = connection.contentLengthLong
          val digest = MessageDigest.getInstance("SHA-256")
          var received = 0L
          var lastEvent = 0L
          connection.inputStream.use { input ->
            partial.outputStream().use { output ->
              val buffer = ByteArray(64 * 1024)
              while (true) {
                if (cancelled) throw CancelledException()
                val read = input.read(buffer)
                if (read < 0) break
                output.write(buffer, 0, read)
                digest.update(buffer, 0, read)
                received += read
                val now = SystemClock.elapsedRealtime()
                if (now - lastEvent >= PROGRESS_MILLIS) {
                  lastEvent = now
                  progress(received, total)
                }
              }
            }
          }
          progress(received, total)
          if (total > 0 && received != total) throw IOException("Got $received of $total bytes")
          val actual = digest.digest().joinToString("") { "%02x".format(it) }
          if (!actual.equals(sha256, ignoreCase = true)) {
            partial.delete()
            Log.w(TAG, "checksum mismatch for $fileName: expected $sha256, got $actual")
            promise.reject("ERR_CHECKSUM", "Expected SHA-256 $sha256, got $actual", null)
            return@thread
          }
          if (!partial.renameTo(target)) throw IOException("Could not keep $fileName")
          Log.i(TAG, "downloaded and verified $fileName ($received bytes)")
          promise.resolve(target.absolutePath)
        } finally {
          connection.disconnect()
        }
      } catch (error: CancelledException) {
        partial.delete()
        promise.reject("ERR_DOWNLOAD_CANCELLED", "The download was cancelled", null)
      } catch (error: HttpStatusException) {
        partial.delete()
        Log.w(TAG, "download failed: HTTP ${error.status} for $url")
        promise.reject("ERR_DOWNLOAD_HTTP", "HTTP ${error.status}", error)
      } catch (error: Exception) {
        partial.delete()
        Log.w(TAG, "download failed", error)
        promise.reject("ERR_DOWNLOAD", error.message ?: error.javaClass.simpleName, error)
      } finally {
        downloading = false
      }
    }
  }

  private fun progress(received: Long, total: Long) {
    sendEvent(
      PROGRESS_EVENT,
      mapOf("received" to received.toDouble(), "total" to (if (total > 0) total.toDouble() else null)),
    )
  }

  /**
   * An open GET with a 200 answer, after following up to five redirects by hand:
   * HttpURLConnection does not follow one that changes the protocol (http to https).
   */
  private fun open(url: String, context: Context): HttpURLConnection {
    var current = URL(url)
    repeat(MAX_REDIRECTS + 1) {
      if (current.protocol != "https" && current.protocol != "http") {
        throw IOException("Unsupported URL $current")
      }
      val connection = current.openConnection() as HttpURLConnection
      connection.instanceFollowRedirects = false
      connection.connectTimeout = 15_000
      connection.readTimeout = 30_000
      connection.setRequestProperty("User-Agent", "Slipstream-Android/${versionName(context)}")
      val status = connection.responseCode
      when (status) {
        HttpURLConnection.HTTP_OK -> return connection
        HttpURLConnection.HTTP_MOVED_PERM,
        HttpURLConnection.HTTP_MOVED_TEMP,
        HttpURLConnection.HTTP_SEE_OTHER,
        307,
        308 -> {
          val location = connection.getHeaderField("Location")
          connection.disconnect()
          if (location == null) throw HttpStatusException(status)
          current = URL(current, location)
        }
        else -> {
          connection.disconnect()
          throw HttpStatusException(status)
        }
      }
    }
    throw IOException("Too many redirects")
  }

  private fun install(path: String, promise: Promise) {
    val context = this.context
    val file = File(path)
    val dir = updatesDir(context)
    // Only what `download` verified, never a file from elsewhere.
    if (file.canonicalFile.parentFile != dir.canonicalFile || !file.isFile) {
      promise.reject("ERR_INSTALL_FAILED", "Not a downloaded update: $path", null)
      return
    }
    if (!canInstallPackages(context)) {
      promise.reject("ERR_INSTALL_PERMISSION", "Installing apps is not allowed for Slipstream", null)
      return
    }
    thread(name = "SlipstreamUpdateInstall") {
      val installer = context.packageManager.packageInstaller
      var sessionId = -1
      try {
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(context.packageName)
        params.setSize(file.length())
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          // Android still asks unless this app installed itself last time (then it may skip).
          params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        sessionId = installer.createSession(params)
        installer.openSession(sessionId).use { session ->
          session.openWrite("slipstream.apk", 0, file.length()).use { output ->
            file.inputStream().use { input -> input.copyTo(output) }
            session.fsync(output)
          }
          synchronized(pending) { pending[sessionId] = promise }
          listen(context)
          val intent =
            Intent(ACTION_INSTALL_STATUS)
              .setPackage(context.packageName)
              .putExtra(PackageInstaller.EXTRA_SESSION_ID, sessionId)
          // Mutable: the installer adds the status to it. Explicit (package set), as Android 14
          // requires of a mutable PendingIntent.
          val flags =
            PendingIntent.FLAG_UPDATE_CURRENT or
              (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
          val sender = PendingIntent.getBroadcast(context, sessionId, intent, flags).intentSender
          Log.i(TAG, "committing install session $sessionId for ${file.name}")
          session.commit(sender)
        }
      } catch (error: Exception) {
        Log.w(TAG, "install failed", error)
        synchronized(pending) { pending.remove(sessionId) }
        if (sessionId != -1) runCatching { installer.abandonSession(sessionId) }
        promise.reject("ERR_INSTALL_FAILED", error.message ?: error.javaClass.simpleName, error)
      }
    }
  }

  /** Registers the receiver for install results, once. */
  @Synchronized
  private fun listen(context: Context) {
    if (receiver != null) return
    val created =
      object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = onInstallStatus(context, intent)
      }
    val filter = IntentFilter(ACTION_INSTALL_STATUS)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      context.registerReceiver(created, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      context.registerReceiver(created, filter)
    }
    receiver = created
  }

  private fun onInstallStatus(context: Context, intent: Intent) {
    val sessionId = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)
    val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
    val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: ""
    Log.i(TAG, "install session $sessionId: status $status $message")
    if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
      val confirm =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
        } else {
          @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_INTENT)
        }
      if (confirm == null) {
        settle(sessionId) { it.reject("ERR_INSTALL_FAILED", "Android did not ask to confirm", null) }
        return
      }
      try {
        val activity = appContext.currentActivity
        if (activity != null) {
          activity.startActivity(confirm)
        } else {
          context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
      } catch (error: Exception) {
        settle(sessionId) { it.reject("ERR_INSTALL_FAILED", error.message ?: "No confirmation", error) }
      }
      return
    }
    settle(sessionId) { promise ->
      when (status) {
        PackageInstaller.STATUS_SUCCESS -> promise.resolve("installed")
        PackageInstaller.STATUS_FAILURE_ABORTED ->
          promise.reject("ERR_INSTALL_CANCELLED", message.ifEmpty { "Cancelled" }, null)
        // Signed with another key than the installed app (a debug build, or someone else's).
        PackageInstaller.STATUS_FAILURE_CONFLICT,
        PackageInstaller.STATUS_FAILURE_INCOMPATIBLE ->
          promise.reject("ERR_INSTALL_CONFLICT", message.ifEmpty { "Conflict" }, null)
        PackageInstaller.STATUS_FAILURE_STORAGE ->
          promise.reject("ERR_INSTALL_STORAGE", message.ifEmpty { "Not enough storage" }, null)
        PackageInstaller.STATUS_FAILURE_BLOCKED ->
          promise.reject("ERR_INSTALL_BLOCKED", message.ifEmpty { "Blocked" }, null)
        else -> promise.reject("ERR_INSTALL_FAILED", message.ifEmpty { "Status $status" }, null)
      }
    }
  }

  private fun settle(sessionId: Int, action: (Promise) -> Unit) {
    val promise = synchronized(pending) { pending.remove(sessionId) } ?: return
    action(promise)
  }

  private class CancelledException : Exception()

  private class HttpStatusException(val status: Int) : IOException("HTTP $status")

  private companion object {
    const val TAG = "SlipstreamUpdater"
    const val PROGRESS_EVENT = "onDownloadProgress"
    const val ACTION_INSTALL_STATUS = "dev.slipstream.updater.INSTALL_STATUS"
    const val PROGRESS_MILLIS = 200L
    const val MAX_REDIRECTS = 5
    val FILE_NAME = Regex("^[A-Za-z0-9._-]+\\.apk$")
    val SHA256 = Regex("^[0-9A-Fa-f]{64}$")
  }
}
