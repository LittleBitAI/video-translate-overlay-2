package dev.vto.overlay

// The app-owned companion over Android playback (docs/design/subtitle-reader.md).
//
// One bundled-content WebView in the activity's view hierarchy, above the
// normal Tauri webview and above a WebChromeClient fullscreen video view. It
// serves only the APK assets through `WebViewAssetLoader`, refuses every other
// request and every navigation, and reaches Rust only through one message
// channel installed on this WebView. Site pages and frames have no such
// channel, so they cannot read history, spend, or invoke the reader.

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.JsResult
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.ByteArrayInputStream

internal const val COMPANION_HOST = "vto-companion.localhost"
internal const val COMPANION_ORIGIN = "https://$COMPANION_HOST"
private const val COMPANION_START = "$COMPANION_ORIGIN/companion.html"

class CompanionView(private val activity: AppCompatActivity, private val post: (String) -> Unit) {
    private var webView: WebView? = null
    private var proxy: JavaScriptReplyProxy? = null
    private var loaded = false
    private var panel = false
    private var backAdded = false
    private var platformBack: Any? = null

    /** Back closes the reader before fullscreen or history navigation; the
     *  reader closes without resuming, and its mode update disables this.
     *  Enabled while the companion surface is up (not only once the panel
     *  mode lands): the page opens its reader locally first, so a press in
     *  that gap must still go to the reader, not to the fullscreen view. */
    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            android.util.Log.i("vto-companion", "back pressed")
            closeFromBack()
        }
    }

    private fun closeFromBack() {
        webView?.evaluateJavascript("window.vtoCompanionBack && window.vtoCompanionBack()", null)
    }

    /** Android 13+ picks the newest platform back callback, and the player's
     *  own fullscreen handling registers one when the video goes fullscreen.
     *  While the reader is open it registers above it, so Back closes the
     *  reader first (key and gesture alike); the dispatcher path stays for
     *  older versions. */
    private fun platformBack(on: Boolean) {
        if (Build.VERSION.SDK_INT < 33) return
        val dispatcher = activity.onBackInvokedDispatcher
        val registered = platformBack
        if (on && registered == null) {
            val callback = android.window.OnBackInvokedCallback {
                android.util.Log.i("vto-companion", "platform back")
                closeFromBack()
            }
            platformBack = callback
            runCatching { dispatcher.registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_OVERLAY, callback) }
                .onFailure { platformBack = null }
        } else if (!on && registered != null) {
            @Suppress("UNCHECKED_CAST")
            runCatching { dispatcher.unregisterOnBackInvokedCallback(registered as android.window.OnBackInvokedCallback) }
            platformBack = null
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun create(): WebView {
        // Without the message channel there is no safe way for bundled page
        // content to reach the app; the page keeps its own subtitles instead.
        check(WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) { "this WebView has no message channel" }
        android.webkit.WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        val view = WebView(activity)
        view.setBackgroundColor(Color.TRANSPARENT)
        // Android 15 draws edge to edge and no longer resizes the window for
        // the keyboard. Size this page to the part of the window the IME
        // leaves visible, so the sheet's own controls (send, return) stay
        // reachable while typing; the video behind stays full size. Padding
        // is not enough: the WebView keeps its full renderer size.
        ViewCompat.setOnApplyWindowInsetsListener(view) { v, insets ->
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            val want = if (ime > 0) (activity.window.decorView.height - ime).coerceAtLeast(1) else ViewGroup.LayoutParams.MATCH_PARENT
            val lp = v.layoutParams
            if (lp != null && lp.height != want) {
                lp.height = want
                v.layoutParams = lp
            }
            insets
        }
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = false
            databaseEnabled = false
            allowFileAccess = false
            allowContentAccess = false
            setGeolocationEnabled(false)
            mediaPlaybackRequiresUserGesture = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            cacheMode = WebSettings.LOAD_NO_CACHE
            blockNetworkLoads = false
        }
        val assets = WebViewAssetLoader.Builder()
            .setDomain(COMPANION_HOST)
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(activity))
            .build()
        view.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                val url = request.url
                if (url.scheme == "https" && url.host == COMPANION_HOST) {
                    assets.shouldInterceptRequest(url)?.let { return it }
                }
                // No remote navigation, resource or data request ever leaves.
                return WebResourceResponse(
                    "text/plain", "utf-8", 403, "Blocked",
                    mapOf("Cache-Control" to "no-store"), ByteArrayInputStream(ByteArray(0)),
                )
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = true

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                // A bundled page that could not load leaves no reader to show:
                // give the video back, and let the next opener load it again.
                if (!request.isForMainFrame) return
                loaded = false
                mode(false)
            }

            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                // The companion document generation advanced before any of the
                // new page's commands can reach the app.
                post(JSONObject().put("cmd", "page_started").toString())
            }
        }
        view.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(message: ConsoleMessage): Boolean {
                android.util.Log.i("vto-companion", message.message())
                return true
            }
            override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult): Boolean {
                result.cancel()
                return true
            }
        }
        WebViewCompat.addWebMessageListener(view, "vtoBridge", setOf(COMPANION_ORIGIN)) { _, message, _, isMainFrame, replyProxy ->
            if (!isMainFrame) return@addWebMessageListener
            proxy = replyProxy
            (message.data as? String)?.let(post)
        }
        return view
    }

    private fun attach(view: WebView) {
        val decor = activity.window.decorView as ViewGroup
        if (view.parent !== decor) {
            (view.parent as? ViewGroup)?.removeView(view)
            decor.addView(view, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        }
        view.visibility = View.VISIBLE
        view.bringToFront()
    }

    /** Creates the companion if needed and loads its bundled page once. */
    fun show() {
        val view = webView ?: create().also { webView = it }
        if (!backAdded) {
            activity.onBackPressedDispatcher.addCallback(activity, back)
            backAdded = true
        }
        if (!loaded) {
            loaded = true
            view.loadUrl(COMPANION_START)
        }
        attach(view)
        view.requestFocus()
        back.isEnabled = true
        platformBack(true)
        (activity as? MainActivity)?.readerBackActive(true)
        android.util.Log.i("vto-companion", "show focus=${activity.currentFocus === view} view=${view.hasFocus()}")
    }

    /** The reader's layout update: its panel covers the video, or it closed. */
    fun mode(panel: Boolean) {
        this.panel = panel
        back.isEnabled = panel
        platformBack(panel)
        android.util.Log.i("vto-companion", "mode panel=$panel back=${back.isEnabled}")
        (activity as? MainActivity)?.readerBackActive(panel)
        val view = webView ?: return
        if (panel) {
            attach(view)
            view.requestFocus()
        } else {
            view.visibility = View.GONE
        }
    }

    fun hide() = mode(false)

    fun eval(js: String) {
        activity.runOnUiThread {
            try {
                webView?.evaluateJavascript(js, null)
            } catch (e: Exception) {
                android.util.Log.i("vto-companion", "eval skipped: ${e.javaClass.simpleName}")
            }
        }
    }

    fun reply(message: String) {
        activity.runOnUiThread {
            try {
                proxy?.postMessage(message)
            } catch (e: Exception) {
                android.util.Log.i("vto-companion", "reply skipped: ${e.javaClass.simpleName}")
            }
        }
    }

    /** A fullscreen view was added above us (or removed): stay on top of it. */
    fun raise() {
        if (!panel) return
        webView?.post { webView?.bringToFront() }
    }

    fun pause() {
        webView?.onPause()
    }

    fun resume() {
        webView?.onResume()
    }

    fun destroy() {
        platformBack(false)
        back.isEnabled = false
        back.remove()
        val view = webView
        webView = null
        proxy = null
        loaded = false
        panel = false
        (view?.parent as? ViewGroup)?.removeView(view)
        view?.destroy()
    }
}
