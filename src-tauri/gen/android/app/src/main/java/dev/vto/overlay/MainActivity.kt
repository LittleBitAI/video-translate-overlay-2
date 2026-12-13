package dev.vto.overlay

import android.webkit.CookieManager
import android.webkit.WebView
import android.os.Build
import android.os.Bundle
import android.content.Context
import android.view.KeyEvent
import java.io.File

internal const val NATIVE_VERIFICATION_PROFILE = "native-verification"

internal fun Context.nativeVerificationProfile() =
    BuildConfig.DEBUG && File(applicationInfo.dataDir, "$NATIVE_VERIFICATION_PROFILE.enabled").isFile

// No edge-to-edge: the settings screen sits below the status bar on Android 14
// and earlier; later versions use the page's safe-area padding.
class MainActivity : TauriActivity() {
    private var screens: WebView? = null

    internal fun stageFullscreen(full: Boolean) {
        screens?.evaluateJavascript("window.dispatchEvent(new CustomEvent('vto-stage-fullscreen',{detail:$full}))", null)
    }

    internal var siteChrome: VideoChromeClient? = null
    private var videoChrome: VideoChromeClient? = null
    /** The app-owned companion (VtoPlugin owns it); raised over fullscreen video. */
    internal var companionView: CompanionView? = null

    /** While the reader covers the video, Back belongs to the reader first. */
    internal fun readerBackActive(active: Boolean) {
        siteChrome?.yieldBack(active)
        videoChrome?.yieldBack(active)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        if (Build.VERSION.SDK_INT >= 28 && nativeVerificationProfile() && !verificationWebView) {
            WebView.setDataDirectorySuffix(NATIVE_VERIFICATION_PROFILE)
            verificationWebView = true
        }
        super.onCreate(savedInstanceState)
    }
    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        screens = webView
        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            // Google transfers the YouTube session across its sign-in origins.
            setAcceptThirdPartyCookies(webView, true)
        }
        // Wry installs its client after this hook. Wrap it on the next UI turn.
        // API 24-25 have no getter; create the same delegate before Activity STARTED.
        val legacy = if (Build.VERSION.SDK_INT < 26) RustWebChromeClient(this) else null
        webView.post {
            val original = if (Build.VERSION.SDK_INT >= 26) webView.webChromeClient else legacy
            if (original != null) {
                val chrome = VideoChromeClient(this, original)
                videoChrome = chrome
                webView.webChromeClient = chrome
                onBackPressedDispatcher.addCallback(this, chrome.back)
            }
        }
    }

    override fun onResume() {
        super.onResume()
        SyncService.foreground(this, true)
    }

    override fun onPause() {
        SyncService.foreground(this, false)
        CookieManager.getInstance().flush()
        super.onPause()
    }

    override fun onDestroy() {
        screens = null
        videoChrome?.onHideCustomView()
        super.onDestroy()
    }

    private companion object {
        var verificationWebView = false
    }
}
