package com.chaturadarshan.tv

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.os.Bundle
import android.view.KeyEvent
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText

/**
 * Thin WebView wrapper APK for Fire TV Stick & Android TV.
 * Loads your self-hosted ChaturaDarshan Docker server over LAN.
 * Hold MENU or long-press BACK to change the server URL anytime.
 */
class MainActivity : Activity() {
    private lateinit var webView: WebView
    private val prefsName = "cd_tv_prefs"
    private val keyServerUrl = "server_url"

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        webView = WebView(this)
        setContentView(webView)

        val settings: WebSettings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE

        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)

        webView.webViewClient = WebViewClient()
        webView.webChromeClient = WebChromeClient()

        val savedUrl = getSharedPreferences(prefsName, Context.MODE_PRIVATE).getString(keyServerUrl, "")
        if (savedUrl.isNullOrBlank()) {
            promptServerUrl("http://192.168.1.10:8080")
        } else {
            webView.loadUrl(savedUrl)
        }
    }

    private fun promptServerUrl(defaultUrl: String) {
        val input = EditText(this)
        input.setText(defaultUrl)
        AlertDialog.Builder(this)
            .setTitle("ChaturaDarshan Server URL")
            .setMessage("Enter your self-hosted server address (e.g. http://192.168.1.10:8080)")
            .setView(input)
            .setCancelable(false)
            .setPositiveButton("Connect") { _, _ ->
                var url = input.text.toString().trim()
                if (!url.startsWith("http://") && !url.startsWith("https://")) {
                    url = "http://$url"
                }
                getSharedPreferences(prefsName, Context.MODE_PRIVATE)
                    .edit()
                    .putString(keyServerUrl, url)
                    .apply()
                webView.loadUrl(url)
            }
            .show()
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_MENU) {
            val current = getSharedPreferences(prefsName, Context.MODE_PRIVATE).getString(keyServerUrl, "http://192.168.1.10:8080") ?: ""
            promptServerUrl(current)
            return true
        }
        if (keyCode == KeyEvent.KEYCODE_BACK && webView.canGoBack()) {
            webView.goBack()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }
}
