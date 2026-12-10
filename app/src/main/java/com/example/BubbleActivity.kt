package com.example

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.material3.Button
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.webkit.WebViewAssetLoader
import com.example.ui.theme.MyApplicationTheme
import java.io.File

class BubbleActivity : ComponentActivity() {

    companion object {
        const val EXTRA_CHAT_ID = "EXTRA_CHAT_ID"
        const val EXTRA_PEER_UID = "EXTRA_PEER_UID"
        const val EXTRA_SENDER_NAME = "EXTRA_SENDER_NAME"
    }

    private var webView: WebView? = null
    private var assetLoader: WebViewAssetLoader? = null
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var cameraImageUri: Uri? = null
    private var pendingWebPermissionRequest: PermissionRequest? = null
    private var currentChatId: String = ""
    private var currentPeerUid: String = ""
    private var targetBubbleUrl by mutableStateOf("")
    private var pageLoaded by mutableStateOf(false)

    private val requestWebMediaPermissionsLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { _ ->
        val req = pendingWebPermissionRequest
        pendingWebPermissionRequest = null
        if (req != null) {
            try {
                val resources = req.resources ?: emptyArray()
                val wantsAudio = resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                val wantsVideo = resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)
                val hasAudio = ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.RECORD_AUDIO
                ) == PackageManager.PERMISSION_GRANTED
                val hasVideo = ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.CAMERA
                ) == PackageManager.PERMISSION_GRANTED
                if ((!wantsAudio || hasAudio) && (!wantsVideo || hasVideo)) {
                    val toGrant = mutableListOf<String>()
                    if (wantsAudio) toGrant.add(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                    if (wantsVideo) toGrant.add(PermissionRequest.RESOURCE_VIDEO_CAPTURE)
                    if (toGrant.isNotEmpty()) {
                        req.grant(toGrant.toTypedArray())
                    } else {
                        req.deny()
                    }
                } else {
                    req.deny()
                }
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(this, "BubbleMediaPermResult", t)
                try { req.deny() } catch (_: Throwable) {}
            }
        }
    }

    private val webFileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val callback = filePathCallback
        filePathCallback = null
        val camUri = cameraImageUri
        cameraImageUri = null
        if (callback == null) return@registerForActivityResult
        try {
            var uris: Array<Uri>? = null
            if (result.resultCode == RESULT_OK) {
                val data = result.data
                val clip = data?.clipData
                if (clip != null && clip.itemCount > 0) {
                    uris = Array(clip.itemCount) { i -> clip.getItemAt(i).uri }
                } else if (data?.data != null) {
                    uris = arrayOf(data.data!!)
                } else if (camUri != null) {
                    uris = arrayOf(camUri)
                }
            }
            callback.onReceiveValue(uris)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "BubbleFileChooserResult", t)
            try { callback.onReceiveValue(null) } catch (_: Throwable) {}
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        CrashLogger.install(this)

        try {
            enableEdgeToEdge()
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "BubbleEdgeToEdge", t)
        }

        ensureFocusableWindowForIme()

        try {
            StudyApplication.ensureFirebaseInitialized(this)
        } catch (_: Throwable) {
        }

        assetLoader = try {
            WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
                .addPathHandler("/res/", WebViewAssetLoader.ResourcesPathHandler(this))
                .build()
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "BubbleAssetLoader", t)
            null
        }

        extractBubbleParams(intent)

        try {
            onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    val wv = webView
                    if (wv == null) {
                        finish()
                        return
                    }
                    try {
                        wv.evaluateJavascript(
                            "(function(){ if(typeof window.handleAndroidBack === 'function'){ return window.handleAndroidBack() ? 'handled' : 'pass'; } return 'pass'; })()"
                        ) { result ->
                            if (result != null && result.contains("handled")) return@evaluateJavascript
                            if (wv.canGoBack()) {
                                wv.goBack()
                            } else {
                                finish()
                            }
                        }
                    } catch (_: Throwable) {
                        finish()
                    }
                }
            })
        } catch (_: Throwable) {
        }

        setContent {
            MyApplicationTheme {
                BubbleScreen(
                    assetLoader = assetLoader,
                    initialUrl = targetBubbleUrl,
                    pageLoaded = pageLoaded,
                    onPageStarted = { pageLoaded = false },
                    onPageFinished = { pageLoaded = true },
                    onOpenInMainApp = { openMainAppFromBubble() },
                    onCloseBubble = { finish() },
                    onShowFileChooser = { cb, params -> openWebFileChooser(cb, params) },
                    onWebPermissionRequest = { req -> handleWebPermissionRequest(req) },
                    onWebViewCreated = { wv -> webView = wv },
                    onWebViewDisposed = { wv -> if (webView === wv) webView = null }
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        extractBubbleParams(intent)
        webView?.loadUrl(targetBubbleUrl)
    }

    override fun onResume() {
        super.onResume()
        ensureFocusableWindowForIme()
        try {
            webView?.apply {
                isFocusable = true
                isFocusableInTouchMode = true
                post {
                    try {
                        requestFocus()
                        requestFocusFromTouch()
                    } catch (_: Throwable) {}
                }
            }
            val prefs = getSharedPreferences(StudyNotificationHelper.PREFS_NAME, MODE_PRIVATE)
            if (currentPeerUid.isNotBlank()) {
                prefs.edit().putString("active_chat_uid", currentPeerUid).apply()
            }
            if (currentChatId.isNotBlank()) {
                StudyNotificationHelper.dismissChatNotification(this, currentChatId)
            }
        } catch (_: Throwable) {
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            ensureFocusableWindowForIme()
            webView?.post {
                try {
                    webView?.requestFocus()
                    webView?.requestFocusFromTouch()
                } catch (_: Throwable) {}
            }
        }
    }

    override fun onPause() {
        super.onPause()
        try {
            CookieManager.getInstance().flush()
        } catch (_: Throwable) {
        }
        try {
            getSharedPreferences(StudyNotificationHelper.PREFS_NAME, MODE_PRIVATE)
                .edit()
                .putString("active_chat_uid", "")
                .apply()
        } catch (_: Throwable) {
        }
    }

    private fun ensureFocusableWindowForIme() {
        try {
            window?.clearFlags(
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM
            )
            @Suppress("DEPRECATION")
            window?.setSoftInputMode(
                WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE or
                    WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN
            )
        } catch (_: Throwable) {
        }
    }

    override fun onDestroy() {
        try {
            webView?.stopLoading()
            webView?.destroy()
            webView = null
        } catch (_: Throwable) {
        }
        super.onDestroy()
    }

    private fun extractBubbleParams(intent: Intent?) {
        val rawChatId = intent?.getStringExtra(EXTRA_CHAT_ID)
            ?: intent?.getStringExtra("CHAT_ID")
            ?: ""
        var rawPeerUid = intent?.getStringExtra(EXTRA_PEER_UID)
            ?: intent?.getStringExtra("CHAT_UID")
            ?: ""
        if (rawPeerUid.isBlank() && rawChatId.contains("_")) {
            val currentUid = getSharedPreferences(StudyNotificationHelper.PREFS_NAME, MODE_PRIVATE)
                .getString("current_uid", "") ?: ""
            if (currentUid.isNotBlank()) {
                rawPeerUid = rawChatId.split("_").firstOrNull { it != currentUid } ?: ""
            }
        }
        currentChatId = rawChatId
        currentPeerUid = rawPeerUid
        targetBubbleUrl = Uri.parse(MainActivity.CHAT_URL).buildUpon()
            .appendQueryParameter("bubble", "1")
            .apply {
                if (rawChatId.isNotBlank()) appendQueryParameter("chatId", rawChatId)
                if (rawPeerUid.isNotBlank()) appendQueryParameter("peerUid", rawPeerUid)
            }
            .build()
            .toString()
    }

    private fun openMainAppFromBubble() {
        try {
            val intent = Intent(this, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                if (currentPeerUid.isNotBlank() || currentChatId.isNotBlank()) {
                    putExtra("OPEN_TARGET", "chat")
                    if (currentPeerUid.isNotBlank()) putExtra("CHAT_UID", currentPeerUid)
                    if (currentChatId.isNotBlank()) putExtra("CHAT_ID", currentChatId)
                }
            }
            startActivity(intent)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "BubbleOpenMainApp", t)
        }
    }

    private fun handleWebPermissionRequest(request: PermissionRequest?) {
        if (request == null) return
        try {
            val resources = request.resources ?: emptyArray()
            val wantsAudio = resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
            val wantsVideo = resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)
            if (!wantsAudio && !wantsVideo) {
                request.deny()
                return
            }
            val missing = mutableListOf<String>()
            if (wantsAudio && ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.RECORD_AUDIO
                ) != PackageManager.PERMISSION_GRANTED
            ) {
                missing.add(Manifest.permission.RECORD_AUDIO)
            }
            if (wantsVideo && ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.CAMERA
                ) != PackageManager.PERMISSION_GRANTED
            ) {
                missing.add(Manifest.permission.CAMERA)
            }
            if (missing.isEmpty()) {
                val toGrant = mutableListOf<String>()
                if (wantsAudio) toGrant.add(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                if (wantsVideo) toGrant.add(PermissionRequest.RESOURCE_VIDEO_CAPTURE)
                request.grant(toGrant.toTypedArray())
            } else {
                try { pendingWebPermissionRequest?.deny() } catch (_: Throwable) {}
                pendingWebPermissionRequest = request
                requestWebMediaPermissionsLauncher.launch(missing.toTypedArray())
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "BubbleWebPermReq", t)
            try { request.deny() } catch (_: Throwable) {}
        }
    }

    private fun openWebFileChooser(
        callback: ValueCallback<Array<Uri>>,
        params: WebChromeClient.FileChooserParams?
    ): Boolean {
        try { filePathCallback?.onReceiveValue(null) } catch (_: Throwable) {}
        filePathCallback = callback

        val allowMultiple = try {
            params?.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE
        } catch (_: Throwable) { false }

        val contentIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "image/*"
            if (allowMultiple) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        }

        val camIntent = try {
            val dir = File(cacheDir, "chat_cam")
            if (!dir.exists()) dir.mkdirs()
            val outFile = File(dir, "bubble_photo_${System.currentTimeMillis()}.jpg")
            val uri = FileProvider.getUriForFile(this, "${packageName}.fileprovider", outFile)
            cameraImageUri = uri
            Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                putExtra(MediaStore.EXTRA_OUTPUT, uri)
                addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
        } catch (_: Throwable) {
            cameraImageUri = null
            null
        }

        val title = if (StudyNotificationHelper.isBn(this)) "ছবি নির্বাচন করুন" else "Select photo"
        val chooser = Intent(Intent.ACTION_CHOOSER).apply {
            putExtra(Intent.EXTRA_INTENT, contentIntent)
            putExtra(Intent.EXTRA_TITLE, title)
            if (camIntent != null) putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(camIntent))
        }

        return try {
            webFileChooserLauncher.launch(chooser)
            true
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "BubbleFileChooser", t)
            filePathCallback = null
            cameraImageUri = null
            false
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun BubbleScreen(
    assetLoader: WebViewAssetLoader?,
    initialUrl: String,
    pageLoaded: Boolean,
    onPageStarted: () -> Unit,
    onPageFinished: () -> Unit,
    onOpenInMainApp: () -> Unit,
    onCloseBubble: () -> Unit,
    onShowFileChooser: (ValueCallback<Array<Uri>>, WebChromeClient.FileChooserParams?) -> Boolean,
    onWebPermissionRequest: (PermissionRequest?) -> Unit,
    onWebViewCreated: (WebView) -> Unit,
    onWebViewDisposed: (WebView) -> Unit
) {
    val context = LocalContext.current
    var webViewKey by remember { mutableIntStateOf(0) }
    var webViewError by remember { mutableStateOf<String?>(null) }
    var currentUrl by remember(initialUrl) { mutableStateOf(initialUrl) }
    val renderCrashTimestamps = remember { mutableListOf<Long>() }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
    ) {
        val err = webViewError
        if (err != null) {
            val bn = StudyNotificationHelper.isBn(context)
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(24.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Text(
                    text = if (bn) "চ্যাট বাবল লোড করা যায়নি" else "Could not load Chat Bubble",
                    fontWeight = FontWeight.Bold,
                    style = MaterialTheme.typography.titleMedium,
                    textAlign = TextAlign.Center
                )
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    text = err,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center
                )
                Spacer(modifier = Modifier.height(16.dp))
                Button(
                    onClick = {
                        webViewError = null
                        renderCrashTimestamps.clear()
                        webViewKey++
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp)
                        .testTag("bubble_retry_btn")
                ) {
                    Text(if (bn) "আবার চেষ্টা করুন" else "Retry")
                }
                Spacer(modifier = Modifier.height(8.dp))
                OutlinedButton(
                    onClick = onOpenInMainApp,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp)
                        .testTag("bubble_open_app_fallback_btn")
                ) {
                    Text(if (bn) "অ্যাপে খুলুন" else "Open in App")
                }
            }
        } else {
            key(webViewKey) {
                AndroidView(
                    modifier = Modifier
                        .fillMaxSize()
                        .testTag("bubble_webview"),
                    factory = { ctx ->
                        WebView(ctx).apply {
                            layoutParams = ViewGroup.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.MATCH_PARENT
                            )
                            overScrollMode = View.OVER_SCROLL_NEVER
                            isFocusable = true
                            isFocusableInTouchMode = true
                            descendantFocusability = ViewGroup.FOCUS_AFTER_DESCENDANTS
                            setOnTouchListener { view, event ->
                                try {
                                    when (event?.action) {
                                        MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP -> {
                                            if (!view.hasFocus()) {
                                                view.requestFocus()
                                                view.requestFocusFromTouch()
                                            }
                                        }
                                    }
                                } catch (_: Throwable) {
                                }
                                false
                            }

                            try {
                                settings.apply {
                                    javaScriptEnabled = true
                                    domStorageEnabled = true
                                    databaseEnabled = true
                                    allowFileAccess = true
                                    allowContentAccess = true
                                    mediaPlaybackRequiresUserGesture = false
                                    mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
                                    cacheMode = WebSettings.LOAD_DEFAULT
                                    useWideViewPort = true
                                    loadWithOverviewMode = true
                                }
                            } catch (t: Throwable) {
                                CrashLogger.recordNonFatal(ctx, "BubbleWebSettings", t)
                            }

                            try {
                                val cm = CookieManager.getInstance()
                                cm.setAcceptCookie(true)
                                cm.setAcceptThirdPartyCookies(this, true)
                            } catch (_: Throwable) {
                            }

                            webChromeClient = object : WebChromeClient() {
                                override fun onShowFileChooser(
                                    webView: WebView?,
                                    filePathCallback: ValueCallback<Array<Uri>>?,
                                    fileChooserParams: FileChooserParams?
                                ): Boolean {
                                    if (filePathCallback == null) return false
                                    return onShowFileChooser(filePathCallback, fileChooserParams)
                                }

                                override fun onPermissionRequest(request: PermissionRequest?) {
                                    post { onWebPermissionRequest(request) }
                                }

                                override fun onCloseWindow(window: WebView?) {
                                    post { onCloseBubble() }
                                }
                            }

                            webViewClient = object : WebViewClient() {
                                override fun shouldInterceptRequest(
                                    view: WebView,
                                    request: WebResourceRequest
                                ): WebResourceResponse? {
                                    return try {
                                        assetLoader?.shouldInterceptRequest(request.url)
                                    } catch (_: Throwable) {
                                        null
                                    }
                                }

                                override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                                    super.onPageStarted(view, url, favicon)
                                    if (!url.isNullOrEmpty() && url.startsWith(MainActivity.ASSET_ORIGIN)) {
                                        currentUrl = url
                                    }
                                    onPageStarted()
                                }

                                override fun onPageFinished(view: WebView?, url: String?) {
                                    super.onPageFinished(view, url)
                                    try {
                                        view?.requestFocus()
                                        CookieManager.getInstance().flush()
                                    } catch (_: Throwable) {
                                    }
                                    onPageFinished()
                                }

                                override fun shouldOverrideUrlLoading(
                                    view: WebView?,
                                    request: WebResourceRequest?
                                ): Boolean {
                                    val url = request?.url?.toString() ?: return false
                                    return when {
                                        url.startsWith("https://wa.me/") || url.startsWith("whatsapp://") -> {
                                            try {
                                                ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                                            } catch (_: Throwable) {
                                                Toast.makeText(ctx, "WhatsApp ইনস্টল করা নেই", Toast.LENGTH_SHORT).show()
                                            }
                                            true
                                        }
                                        url.startsWith("mailto:") || url.startsWith("tel:") -> {
                                            try {
                                                ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                                            } catch (_: Throwable) {
                                            }
                                            true
                                        }
                                        url.contains("study-timer.html") -> {
                                            onOpenInMainApp()
                                            true
                                        }
                                        else -> false
                                    }
                                }

                                override fun onRenderProcessGone(
                                    view: WebView?,
                                    detail: RenderProcessGoneDetail?
                                ): Boolean {
                                    val didCrash = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                                        detail?.didCrash() ?: true
                                    } else true
                                    CrashLogger.recordNonFatal(
                                        ctx,
                                        "BubbleWebRenderGone",
                                        RuntimeException("Bubble WebView exited (didCrash=$didCrash)")
                                    )
                                    try {
                                        if (view != null) {
                                            onWebViewDisposed(view)
                                            (view.parent as? ViewGroup)?.removeView(view)
                                            view.destroy()
                                        }
                                    } catch (_: Throwable) {}

                                    val now = System.currentTimeMillis()
                                    renderCrashTimestamps.removeAll { now - it > 30_000L }
                                    renderCrashTimestamps.add(now)
                                    post {
                                        if (renderCrashTimestamps.size <= 2) {
                                            webViewKey++
                                        } else {
                                            webViewError = "WebView renderer stopped"
                                        }
                                    }
                                    return true
                                }
                            }

                            try {
                                val bridge = WebAppInterface(
                                    context = ctx,
                                    rootViewProvider = { this },
                                    onGoogleSignInRequested = onOpenInMainApp,
                                    onNotificationPermissionRequested = onOpenInMainApp,
                                    onFcmTokenRefreshRequested = {},
                                    onPickProfilePhotoRequested = {},
                                    onCloseBubbleRequested = onCloseBubble
                                )
                                addJavascriptInterface(bridge, "AndroidBridge")
                                addJavascriptInterface(bridge, "Android")
                            } catch (t: Throwable) {
                                CrashLogger.recordNonFatal(ctx, "BubbleAddJsInterface", t)
                            }

                            loadUrl(currentUrl)
                            onWebViewCreated(this)
                        }
                    }
                )
            }
        }

        if (!pageLoaded && webViewError == null) {
            LinearProgressIndicator(
                modifier = Modifier
                    .fillMaxWidth()
                    .align(Alignment.TopCenter)
                    .height(2.dp),
                color = Color(0xFF1E88E5)
            )
        }
    }
}
