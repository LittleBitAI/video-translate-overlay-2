package dev.vto.overlay

// The Android half of src-tauri/src/android.rs: the Gemini key sealed by the
// Android Keystore, the running job's foreground service, and the ready notice.
// Rust calls these through run_mobile_plugin; site pages cannot, because the
// app's ACL (commands::authority) grants no plugin command to any page.

import android.Manifest
import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.webkit.CookieManager
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.WebResourceRequest
import android.webkit.WebChromeClient
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import android.util.Base64
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

// Only a top document at its native HTTP(S) origin can submit a request.
// Treat explicit default ports the same way as the browser's serialized origin.
internal fun siteCaller(main: Boolean, url: String, origin: String): Boolean {
    if (!main) return false
    fun port(uri: java.net.URI) = when {
        uri.port != -1 -> uri.port
        uri.scheme == "https" -> 443
        else -> 80
    }
    return runCatching {
        val page = java.net.URI(url)
        val source = java.net.URI(origin)
        page.scheme in setOf("http", "https") && page.host != null &&
            page.host.lowercase() !in setOf("tauri.localhost", COMPANION_HOST) &&
            page.scheme == source.scheme && page.host.equals(source.host, true) && port(page) == port(source)
    }.getOrDefault(false)
}

@InvokeArg
class SiteArgs {
    var videoId: String = ""
    var url: String = ""
    var js: String = ""
    var bounds: IntArray = IntArray(4)
    var panel: Boolean = false
    var token: Long = 0
    var message: String = ""
}

@InvokeArg
class KeyArgs {
    var youtube: Boolean = false
    var key: String = ""
}

@InvokeArg
class DownloadArgs { var url: String = "" }

@InvokeArg
class SyncArgs {
    var owner: String = ""
    var generation: Long = 0
    var enabled: Boolean = false
}

@InvokeArg
class UpdateArgs {
    var version: String = ""
    var summary: String = ""
}

@InvokeArg
class JobArgs {
    var state: String = ""
    var title: String = ""
    var percent: Int = 0
}

@InvokeArg
class ReadyArgs {
    var jobId: String = ""
    var text: String = ""
}

@InvokeArg
class WatchArgs {
    lateinit var channel: Channel
}

@InvokeArg
class CompanionBridgeArgs {
    lateinit var channel: Channel
}

@InvokeArg
class CompanionEvalArgs {
    var js: String = ""
}

@InvokeArg
class CompanionReplyArgs {
    var message: String = ""
}

@InvokeArg
class CompanionModeArgs {
    var panel: Boolean = false
}

@TauriPlugin
class VtoPlugin(private val activity: Activity) : Plugin(activity) {
    @Command fun registerSync(invoke: Invoke) = guard(invoke) {
        SyncService.register(activity, invoke.parseArgs(SyncArgs::class.java).owner)
        invoke.resolve()
    }
    @Command fun syncBackground(invoke: Invoke) = guard(invoke) {
        val args = invoke.parseArgs(SyncArgs::class.java)
        invoke.resolve(JSObject().put("active", SyncService.set(activity, args.owner, args.generation, args.enabled)))
    }
    private val google by lazy { GoogleAccount(activity) }
    @Command fun googleSignIn(invoke: Invoke) = google.signIn(invoke)
    @Command fun googleCancel(invoke: Invoke) = google.cancel(invoke)
    @Command fun getGoogleSession(invoke: Invoke) = google.get(invoke)
    @Command fun setGoogleSession(invoke: Invoke) = google.set(invoke)
    @Command fun deleteGoogleSession(invoke: Invoke) = google.delete(invoke)
    @Command
    fun updateNotice(invoke: Invoke) {
        val args = invoke.parseArgs(UpdateArgs::class.java)
        activity.runOnUiThread {
            androidx.appcompat.app.AlertDialog.Builder(activity)
                .setTitle("새 버전 ${args.version}")
                .setMessage(args.summary)
                .setPositiveButton("업데이트 내려받기") { _, _ -> invoke.resolve(JSObject().put("download", true)) }
                .setNegativeButton("이 버전 알림 닫기") { _, _ -> invoke.resolve(JSObject().put("download", false)) }
                .setOnCancelListener { invoke.resolve(JSObject().put("download", false)) }
                .show()
        }
    }
    @Command
    fun openDownload(invoke: Invoke) = guard(invoke) {
        val url = invoke.parseArgs(DownloadArgs::class.java).url
        require(Regex("https://github\\.com/LittleBitAI/video-translate-overlay-2/releases/download/v[0-9]+\\.[0-9]+\\.[0-9]+/video-translate-overlay-[0-9]+\\.[0-9]+\\.[0-9]+-arm64\\.apk").matches(url))
        activity.startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url)))
        invoke.resolve()
    }
    private val verification = activity.nativeVerificationProfile()
    private val prefs get() = activity.getSharedPreferences(
        if (verification) "vto-key-verification" else "vto-key", Context.MODE_PRIVATE
    )
    private val alias = if (verification) "$ALIAS-verification" else ALIAS
    @Command
    fun openPrivacyPolicy(invoke: Invoke) = guard(invoke) {
        activity.startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse("https://littlebitai.github.io/video-translate-overlay-2/privacy.html")))
        invoke.resolve()
    }
    private var opener: Channel? = null

    init {
        // The ready notice needs this on Android 13 and later.
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(activity, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 7)
        }
    }

    /** An AES-GCM key that never leaves the Keystore; it seals the Gemini key in app-private storage. */
    private fun secret(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(alias, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return gen.generateKey()
    }

    private fun guard(invoke: Invoke, f: () -> Unit) {
        try {
            f()
        } catch (e: Exception) {
            invoke.reject(e.javaClass.simpleName + ": " + (e.message ?: ""))
        }
    }

    private fun keySlot(args: KeyArgs) = if (args.youtube) "sealed-youtube" else SEALED

    @Command
    fun getKey(invoke: Invoke) = guard(invoke) {
        val ret = JSObject()
        prefs.getString(keySlot(invoke.parseArgs(KeyArgs::class.java)), null)?.let { sealed ->
            val (iv, body) = sealed.split(':').map { Base64.decode(it, Base64.NO_WRAP) }
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.DECRYPT_MODE, secret(), GCMParameterSpec(128, iv))
            ret.put("key", String(c.doFinal(body), Charsets.UTF_8))
        }
        invoke.resolve(ret)
    }

    @Command
    fun setKey(invoke: Invoke) = guard(invoke) {
        val a = invoke.parseArgs(KeyArgs::class.java)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, secret())
        val body = c.doFinal(a.key.toByteArray(Charsets.UTF_8))
        val sealed = Base64.encodeToString(c.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(body, Base64.NO_WRAP)
        check(prefs.edit().putString(keySlot(a), sealed).commit()) { "could not write the sealed key" }
        invoke.resolve()
    }

    @Command
    fun deleteKey(invoke: Invoke) = guard(invoke) {
        check(prefs.edit().remove(keySlot(invoke.parseArgs(KeyArgs::class.java))).commit()) { "could not delete the sealed key" }
        invoke.resolve()
    }

    @Command
    fun clearSiteData(invoke: Invoke) = guard(invoke) {
        val cookies = CookieManager.getInstance()
        cookies.removeAllCookies {
            guard(invoke) {
                cookies.flush()
                invoke.resolve()
            }
        }
    }

    /** `shown` starts the foreground service, `updated` moves its progress, `hidden` stops it. */
    @Command
    fun job(invoke: Invoke) = guard(invoke) {
        val a = invoke.parseArgs(JobArgs::class.java)
        JobService.show(activity, a.state, a.title, a.percent)
        invoke.resolve()
    }

    /** The ready notice; tapping it brings the app back with `vto-open:<job id>`. */
    @Command
    fun ready(invoke: Invoke) = guard(invoke) {
        val a = invoke.parseArgs(ReadyArgs::class.java)
        val nm = activity.getSystemService(NotificationManager::class.java)
        // A job resumed after a crash between showing its notice and recording it
        // sends again: while that job's notice is still up, it gets no second one (E2).
        if (nm.activeNotifications.any { it.tag == READY_CHANNEL && it.id == a.jobId.hashCode() }) {
            invoke.resolve()
            return@guard
        }
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(NotificationChannel(READY_CHANNEL, "자막 준비 완료", NotificationManager.IMPORTANCE_DEFAULT))
        }
        val open = Intent(activity, MainActivity::class.java)
            .setAction(Intent.ACTION_VIEW)
            .setData(Uri.parse("vto-open:" + a.jobId))
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val tap = PendingIntent.getActivity(activity, a.jobId.hashCode(), open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val n = NotificationCompat.Builder(activity, READY_CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle("자막 준비 완료")
            .setContentText(a.text)
            .setContentIntent(tap)
            .setAutoCancel(true)
            .build()
        nm.notify(READY_CHANNEL, a.jobId.hashCode(), n)
        invoke.resolve()
    }

    /** Rust's channel for tapped ready notices, including the one that started this activity. */
    @Command
    fun watchOpen(invoke: Invoke) = guard(invoke) {
        opener = invoke.parseArgs(WatchArgs::class.java).channel
        deliver(activity.intent)
        invoke.resolve()
    }

    // Activity-owned site view. Keep the reply proxy tied to the document
    // which sent the message, never evaluate a response into a replacement.
    @Volatile private var siteChannel: Channel? = null
    private var site: WebView? = null
    private var chrome: VideoChromeClient? = null
    private var serial = 0L
    private val replies = mutableMapOf<Long, JavaScriptReplyProxy>()

    @Command
    fun siteBridge(invoke: Invoke) = guard(invoke) {
        siteChannel = invoke.parseArgs(WatchArgs::class.java).channel
        invoke.resolve()
    }

    private fun allowed(url: Uri) = url.scheme in setOf("https", "http") &&
        !url.host.isNullOrEmpty() && url.host !in setOf("tauri.localhost", COMPANION_HOST)

    @android.annotation.SuppressLint("SetJavaScriptEnabled")
    private fun createSite(script: String): WebView {
        check(WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER))
        check(WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT))
        val owner = activity as MainActivity
        val view = WebView(owner)
        view.visibility = View.GONE
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            setGeolocationEnabled(false)
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, true)
        val client = VideoChromeClient(owner, WebChromeClient())
        chrome = client
        owner.siteChrome = client
        owner.onBackPressedDispatcher.addCallback(owner, client.back)
        view.webChromeClient = client
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
                request.isForMainFrame && !allowed(request.url)

            override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
                if (view !== site) return
                replies.clear()
                siteChannel?.send(JSObject().put("kind", "started").put("url", url))
            }

            override fun onPageFinished(view: WebView, url: String) {
                if (view !== site || view.url != url || !allowed(Uri.parse(url))) return
                siteChannel?.send(JSObject().put("kind", "finished").put("url", url))
            }
        }
        WebViewCompat.addWebMessageListener(view, "vtoSite", setOf("*")) { sender, message, origin, main, proxy ->
            if (sender !== site || replies.size >= 64) return@addWebMessageListener
            val url = sender.url ?: return@addWebMessageListener
            if (!siteCaller(main, url, origin.toString())) return@addWebMessageListener
            val raw = runCatching { message.data }.getOrNull() ?: return@addWebMessageListener
            val id = runCatching { JSONObject(raw).getLong("id") }.getOrNull() ?: return@addWebMessageListener
            val token = ++serial
            replies[token] = proxy
            siteChannel?.send(JSObject().put("kind", "request").put("url", url)
                .put("token", token).put("id", id).put("message", raw))
        }
        WebViewCompat.addDocumentStartJavaScript(view, script, setOf("*"))
        owner.findViewById<FrameLayout>(android.R.id.content).addView(view, FrameLayout.LayoutParams(1, 1))
        return view
    }

    private fun siteCommand(invoke: Invoke, run: (SiteArgs) -> Unit) = onUi {
        guard(invoke) {
            run(invoke.parseArgs(SiteArgs::class.java))
            invoke.resolve()
        }
    }

    @Command
    fun siteOpen(invoke: Invoke) = siteCommand(invoke) { args ->
        require(allowed(Uri.parse(args.url)))
        val view = site ?: createSite(args.js).also { site = it }
        replies.clear()
        if (args.videoId.isEmpty()) {
            view.loadUrl(args.url)
        } else {
            require(args.videoId.matches(Regex("[A-Za-z0-9_-]{11}")))
            val cookies = CookieManager.getInstance().getCookie("https://www.youtube.com/").orEmpty()
            val signedIn = cookies.split(';').any {
                it.trim().substringBefore('=') in setOf("SID", "LOGIN_INFO", "__Secure-3PSID", "__Secure-1PSID")
            }
            val host = if (signedIn) "www.youtube.com" else "www.youtube-nocookie.com"
            view.loadUrl("https://$host/embed/${args.videoId}?enablejsapi=1&playsinline=1&rel=0",
                mapOf("Referer" to "https://dev.vto.overlay/"))
        }
    }

    @Command
    fun siteBounds(invoke: Invoke) = siteCommand(invoke) { args ->
        val view = site ?: return@siteCommand
        val (x, y, right, bottom) = args.bounds
        if (right <= x || bottom <= y) {
            chrome?.onHideCustomView()
            view.visibility = View.GONE
            companionView?.hide()
        } else {
            view.layoutParams = FrameLayout.LayoutParams(right - x, bottom - y).apply {
                leftMargin = x
                topMargin = y
            }
            view.visibility = View.VISIBLE
            if (args.panel) companionView?.mode(true)
        }
    }

    @Command
    fun siteReply(invoke: Invoke) = siteCommand(invoke) { args ->
        replies.remove(args.token)?.postMessage(args.message)
    }

    @Command
    fun siteEval(invoke: Invoke) = siteCommand(invoke) { args ->
        site?.evaluateJavascript(args.js, null)
    }

    private fun destroySite() {
        replies.clear()
        chrome?.onHideCustomView()
        chrome?.back?.remove()
        chrome = null
        (activity as? MainActivity)?.siteChrome = null
        val old = site
        site = null
        old?.let {
            (it.parent as? ViewGroup)?.removeView(it)
            it.destroy()
        }
    }

    @Command
    fun siteClose(invoke: Invoke) = siteCommand(invoke) {
        destroySite()
        companionView?.destroy()
        companionView = null
        (activity as? MainActivity)?.companionView = null
    }

    // The app-owned companion over the video. Its WebView is bundled content
    // outside Tauri's IPC; the page reaches Rust only through the one channel
    // installed here, after which the app serves P23-P26, P8, P28 and the
    // settings request (src-tauri/src/bridge.rs). A site page has no channel.

    @Volatile private var bridge: Channel? = null
    @Volatile private var companionView: CompanionView? = null

    private fun onUi(f: () -> Unit) = activity.runOnUiThread(f)

    /** The WebView is made on the UI thread and only by `companionShow`. */
    private fun companion(): CompanionView {
        companionView?.let { return it }
        val view = CompanionView(activity as AppCompatActivity) { message ->
            bridge?.send(JSObject().put("message", message))
        }
        companionView = view
        (activity as? MainActivity)?.companionView = view
        return view
    }

    @Command
    fun companionBridge(invoke: Invoke) = guard(invoke) {
        bridge = invoke.parseArgs(CompanionBridgeArgs::class.java).channel
        invoke.resolve()
    }

    @Command
    fun companionShow(invoke: Invoke) {
        // Made on the UI thread; a WebView this device cannot run leaves the
        // page's own subtitle in place instead of taking the app down.
        onUi {
            try {
                companion().show()
                invoke.resolve()
            } catch (e: Exception) {
                invoke.reject(e.javaClass.simpleName + ": " + (e.message ?: ""))
            }
        }
    }

    @Command
    fun companionEval(invoke: Invoke) = guard(invoke) {
        // Before the companion exists there is nothing to evaluate into; a
        // site page's account or deletion event must not create one.
        companionView?.eval(invoke.parseArgs(CompanionEvalArgs::class.java).js)
        invoke.resolve()
    }

    @Command
    fun companionHide(invoke: Invoke) = guard(invoke) {
        onUi { companionView?.hide() }
        invoke.resolve()
    }

    @Command
    fun companionMode(invoke: Invoke) = guard(invoke) {
        val panel = invoke.parseArgs(CompanionModeArgs::class.java).panel
        onUi { companionView?.mode(panel) }
        invoke.resolve()
    }

    @Command
    fun companionReply(invoke: Invoke) = guard(invoke) {
        companionView?.reply(invoke.parseArgs(CompanionReplyArgs::class.java).message)
        invoke.resolve()
    }

    override fun onPause() {
        site?.onPause()
        companionView?.pause()
    }

    override fun onResume() {
        site?.onResume()
        companionView?.resume()
    }

    override fun onDestroy(activity: AppCompatActivity) {
        onUi {
            destroySite()
            companionView?.destroy()
            companionView = null
            (activity as? MainActivity)?.companionView = null
        }
    }

    override fun onNewIntent(intent: Intent) = deliver(intent)

    private fun deliver(intent: Intent?) {
        if (intent == null) return
        val data = intent.data ?: return
        if (data.scheme != "vto-open") return
        val ch = opener ?: return
        ch.send(JSObject().put("jobId", data.schemeSpecificPart))
        intent.data = null // once
    }

    companion object {
        const val ALIAS = "vto-gemini-key"
        const val SEALED = "sealed"
        const val READY_CHANNEL = "vto-ready"
    }
}
