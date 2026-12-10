package com.example

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationManager
import android.app.PictureInPictureParams
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioManager
import android.media.RingtoneManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.util.Log
import android.util.Rational
import android.view.KeyEvent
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
import androidx.core.content.FileProvider
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Call
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialException
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.webkit.WebViewAssetLoader
import com.example.ads.AdManager
import com.example.ads.BannerAdContainer
import com.example.ui.theme.MyApplicationTheme
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.firebase.FirebaseApp
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.GoogleAuthProvider
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.SetOptions
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File

class MainActivity : ComponentActivity() {

    companion object {
        const val ASSET_ORIGIN = "https://appassets.androidplatform.net"
        const val HOME_URL = "$ASSET_ORIGIN/assets/study-timer.html"
        const val CHAT_URL = "$ASSET_ORIGIN/assets/chat.html"
        private const val WEB_CLIENT_ID = "219371774452-3rq8373mkg201a4e1hps04c99o3pce3b.apps.googleusercontent.com"
    }

    private var webView: WebView? = null
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var cameraImageUri: Uri? = null
    private var pendingWebPermissionRequest: PermissionRequest? = null
    private var credentialManager: CredentialManager? = null
    private var assetLoader: WebViewAssetLoader? = null
    private var receiversRegistered = false
    private var callAudioManager: CallAudioManager? = null
    private var initialLaunchUrl: String = HOME_URL
    private var webPageLoaded by mutableStateOf(false)
    private var showCallConnectingSplash by mutableStateOf(false)
    private var callSplashPeerName by mutableStateOf("")
    private var isVideoCallActive by mutableStateOf(false)
    private var isInPipMode by mutableStateOf(false)
    private val mainHandler = Handler(Looper.getMainLooper())
    private val hideCallSplashRunnable = Runnable { showCallConnectingSplash = false }
    private var fcmRetryRunnable: Runnable? = null
    @Volatile
    private var fcmFetchInFlight = false
    @Volatile
    private var lastFcmAttemptElapsedMs = 0L

    private fun safeEvalJs(script: String) {
        try {
            if (isFinishing || isDestroyed) return
            val wv = webView ?: return
            wv.post {
                try {
                    if (!isFinishing && !isDestroyed) {
                        wv.evaluateJavascript(script, null)
                    }
                } catch (t: Throwable) {
                    CrashLogger.recordNonFatal(this, "EvalJs", t)
                }
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "SafeEvalJs", t)
        }
    }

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
                CrashLogger.recordNonFatal(this, "WebMediaPermissionResult", t)
                try { req.deny() } catch (_: Throwable) {}
            }
        }
    }

    private val requestCameraPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { isGranted ->
        try {
            safeEvalJs("if(typeof window.onNativeCameraPermissionResult === 'function'){ window.onNativeCameraPermissionResult($isGranted); }")
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "CameraPermissionResult", t)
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
            CrashLogger.recordNonFatal(this, "WebFileChooserResult", t)
            try {
                callback.onReceiveValue(null)
            } catch (_: Throwable) {
            }
        }
    }

    private val requestNotificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { isGranted ->
        try {
            if (isGranted) {
                fetchAndStoreFcmToken()
            }
            safeEvalJs("if(typeof window.onNotificationPermissionResult === 'function'){ window.onNotificationPermissionResult($isGranted); }")
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "NotifPermissionResult", t)
        }
    }

    private val pickMediaLauncher = registerForActivityResult(
        ActivityResultContracts.PickVisualMedia()
    ) { uri: Uri? ->
        if (uri == null) return@registerForActivityResult
        lifecycleScope.launch {
            try {
                val dataUrl = encodeScaledPhotoDataUrl(uri)
                if (dataUrl != null) {
                    val safeJs = org.json.JSONObject.quote(dataUrl)
                    safeEvalJs("if(typeof window.onProfilePhotoPicked === 'function'){ window.onProfilePhotoPicked($safeJs); }")
                } else {
                    val msg = if (StudyNotificationHelper.isBn(this@MainActivity)) "ছবি লোড করা যায়নি" else "Failed to load photo"
                    Toast.makeText(this@MainActivity, msg, Toast.LENGTH_SHORT).show()
                }
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(this@MainActivity, "PickMedia", t)
            }
        }
    }

    private val timerReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            safeEvalJs("if(typeof onTimerComplete === 'function'){ onTimerComplete(); }")
        }
    }

    private val timerActionSyncReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            try {
                val action = intent?.getStringExtra("ACTION") ?: return
                val safeAction = org.json.JSONObject.quote(action)
                val remain = intent.getLongExtra("REMAIN_SEC", 0L)
                val endAt = intent.getLongExtra("END_AT", 0L)
                safeEvalJs("if(typeof window.onNativeTimerAction === 'function'){ window.onNativeTimerAction($safeAction, $remain, $endAt); }")
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(this@MainActivity, "TimerActionSyncReceiver", t)
            }
        }
    }

    private val inAppChatPingReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            playInAppChatPing()
        }
    }

    private val inAppPushReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            try {
                val payloadJson = intent?.getStringExtra("PAYLOAD_JSON") ?: return
                val quoted = org.json.JSONObject.quote(payloadJson)
                safeEvalJs("if(typeof window.onInAppPushNotification === 'function'){ window.onInAppPushNotification($quoted); }")
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(this@MainActivity, "InAppPushReceiver", t)
            }
        }
    }

    private val hangupWebViewReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            safeEvalJs("if(typeof window.onNativeHangupCall === 'function'){ window.onNativeHangupCall(); }")
        }
    }

    private val fcmTokenRefreshReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val token = intent?.getStringExtra("FCM_TOKEN")
                ?: getSharedPreferences(StudyNotificationHelper.PREFS_NAME, MODE_PRIVATE)
                    .getString("fcm_token", null)
            if (!token.isNullOrBlank()) {
                pushFcmTokenToWebView(token)
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        CrashLogger.install(this)

        try {
            enableEdgeToEdge()
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "EdgeToEdge", t)
        }

        try {
            StudyApplication.ensureFirebaseInitialized(this)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "MainFirebaseInit", t)
        }

        try {
            StudyNotificationHelper.createNotificationChannels(this)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "MainNotificationChannels", t)
        }

        try {
            AdManager.onRewardedAvailabilityChanged = { ready ->
                safeEvalJs("if(typeof window.onNativeAdReadyState === 'function'){ window.onNativeAdReadyState($ready); }")
            }
            AdManager.attachActivity(this)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "AdManagerAttach", t)
        }

        credentialManager = try {
            CredentialManager.create(this)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "CredentialManagerCreate", t)
            null
        }

        assetLoader = try {
            WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
                .addPathHandler("/res/", WebViewAssetLoader.ResourcesPathHandler(this))
                .build()
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "AssetLoaderBuild", t)
            null
        }

        callAudioManager = try {
            CallAudioManager(
                context = this,
                onDevicesChanged = { json ->
                    val quoted = org.json.JSONObject.quote(json)
                    safeEvalJs("if(typeof window.onNativeAudioDeviceChange === 'function'){ window.onNativeAudioDeviceChange($quoted); }")
                },
                onVolumeChanged = { pct ->
                    safeEvalJs("if(typeof window.onNativeVolumeChange === 'function'){ window.onNativeVolumeChange($pct); }")
                }
            )
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "CallAudioMgrInit", t)
            null
        }

        if (intent?.getStringExtra("OPEN_TARGET") == "call") {
            prepareCallLaunchState(intent)
            initialLaunchUrl = buildCallDeepLinkUrl(intent)
        } else if (intent?.getStringExtra("OPEN_TARGET") == "chat") {
            prepareChatLaunchState(intent)
            val cUid = intent.getStringExtra("CHAT_UID")
            val cId = intent.getStringExtra("CHAT_ID")
            initialLaunchUrl = when {
                !cUid.isNullOrBlank() -> "$CHAT_URL?chat=${Uri.encode(cUid)}"
                !cId.isNullOrBlank() -> "$CHAT_URL?chatId=${Uri.encode(cId)}"
                else -> CHAT_URL
            }
        }

        fetchAndStoreFcmToken()
        registerAppReceivers()
        ensureAudioPermissionOnLaunch()

        try {
            onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    try {
                        val wv = webView
                        if (wv == null) {
                            finish()
                            return
                        }
                        val currentUrl = wv.url ?: ""
                        wv.evaluateJavascript(
                            "(function(){ if(typeof window.handleAndroidBack === 'function'){ return window.handleAndroidBack() ? 'handled' : 'pass'; } return 'pass'; })()"
                        ) { result ->
                            try {
                                if (result != null && result.contains("handled")) return@evaluateJavascript
                                if (currentUrl.contains("chat.html")) {
                                    wv.loadUrl(HOME_URL)
                                } else if (wv.canGoBack()) {
                                    wv.goBack()
                                } else {
                                    finish()
                                }
                            } catch (t: Throwable) {
                                CrashLogger.recordNonFatal(this@MainActivity, "BackPressCallback", t)
                                finish()
                            }
                        }
                    } catch (t: Throwable) {
                        CrashLogger.recordNonFatal(this@MainActivity, "BackPress", t)
                        finish()
                    }
                }
            })
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "BackDispatcherSetup", t)
        }

        setContent {
            MyApplicationTheme {
                MainScreen(
                    assetLoader = assetLoader,
                    initialUrl = initialLaunchUrl,
                    callAudioManager = callAudioManager,
                    webPageLoaded = webPageLoaded,
                    showCallConnectingSplash = showCallConnectingSplash,
                    callSplashPeerName = callSplashPeerName,
                    isInPipMode = isInPipMode,
                    onCallSplashDone = { dismissCallConnectingSplash() },
                    onGoogleSignIn = { triggerGoogleSignIn() },
                    onRequestPermission = { checkNotificationPermission() },
                    onNotificationPermissionGranted = {
                        fetchAndStoreFcmToken()
                        safeEvalJs("if(typeof window.onNotificationPermissionResult === 'function'){ window.onNotificationPermissionResult(true); }")
                    },
                    onRefreshFcmToken = { fetchAndStoreFcmToken() },
                    onPickProfilePhoto = { launchPhotoPicker() },
                    onShowFileChooser = { callback, params -> openWebFileChooser(callback, params) },
                    onWebPermissionRequest = { req -> handleWebPermissionRequest(req) },
                    onPageFinished = {
                        webPageLoaded = true
                        syncStoredFcmTokenToWebView()
                        safeEvalJs("if(window.HamjaAds && typeof window.HamjaAds.sync === 'function'){ window.HamjaAds.sync(); }")
                    },
                    onWebViewCreated = { wv ->
                        webView = wv
                        val openTarget = intent?.getStringExtra("OPEN_TARGET")
                        if (openTarget != "call" && openTarget != "chat") {
                            handleIntent(intent)
                        }
                    },
                    onWebViewDisposed = { disposed ->
                        if (webView === disposed) {
                            webView = null
                            webPageLoaded = false
                        }
                    },
                    onEvalJs = { script -> safeEvalJs(script) },
                    onCallModeChanged = { mode -> handleCallModeChanged(mode) },
                    onEnterPipRequested = { enterVideoPictureInPicture() },
                    onRequestCameraPermission = { requestCameraPermissionFromBridge() }
                )
            }
        }
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (callAudioManager?.isInCallMode == true &&
            (keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN)
        ) {
            val dir = if (keyCode == KeyEvent.KEYCODE_VOLUME_UP) {
                AudioManager.ADJUST_RAISE
            } else {
                AudioManager.ADJUST_LOWER
            }
            callAudioManager?.adjustVolumeFromKey(dir)
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onNewIntent(intent: Intent) {
        try {
            super.onNewIntent(intent)
            setIntent(intent)
            handleIntent(intent)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "OnNewIntent", t)
        }
    }

    override fun onResume() {
        super.onResume()
        try {
            AdManager.refreshRewardState(this)
            fetchAndStoreFcmToken()
            syncStoredFcmTokenToWebView()
            safeEvalJs("if(window.HamjaNotif && typeof window.HamjaNotif.updateNotifStatusBanner === 'function'){ window.HamjaNotif.updateNotifStatusBanner(); }")
            safeEvalJs("if(window.HamjaAds && typeof window.HamjaAds.sync === 'function'){ window.HamjaAds.sync(); }")
            if (isVideoCallActive) {
                safeEvalJs("if(typeof window.onNativeAppBackgroundVideo === 'function'){ window.onNativeAppBackgroundVideo(false); }")
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "OnResumeFcm", t)
        }
    }

    override fun onPause() {
        super.onPause()
        try {
            getSharedPreferences(StudyNotificationHelper.PREFS_NAME, MODE_PRIVATE)
                .edit().putString("active_chat_uid", "").apply()
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "OnPausePrefs", t)
        }
        try {
            val inPipNow = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) isInPictureInPictureMode else false
            if (isVideoCallActive && !inPipNow) {
                safeEvalJs("if(typeof window.onNativeAppBackgroundVideo === 'function'){ window.onNativeAppBackgroundVideo(true); }")
            }
        } catch (_: Throwable) {
        }
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        try {
            if (isVideoCallActive && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !isInPictureInPictureMode) {
                enterVideoPictureInPicture()
            }
        } catch (_: Throwable) {
        }
    }

    override fun onPictureInPictureModeChanged(
        isInPictureInPictureMode: Boolean,
        newConfig: Configuration
    ) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        isInPipMode = isInPictureInPictureMode
        safeEvalJs("if(typeof window.onNativePipModeChanged === 'function'){ window.onNativePipModeChanged($isInPictureInPictureMode); }")
    }

    private fun handleCallModeChanged(mode: String) {
        isVideoCallActive = (mode == "video")
        try {
            if (mode == "video" || mode == "audio") {
                window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            } else {
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        } catch (_: Throwable) {
        }
    }

    private fun enterVideoPictureInPicture(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
        if (!isVideoCallActive || isFinishing || isDestroyed) return false
        return try {
            if (!packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) {
                return false
            }
            mainHandler.post {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                        !isFinishing &&
                        !isDestroyed &&
                        isVideoCallActive &&
                        !isInPictureInPictureMode
                    ) {
                        val params = PictureInPictureParams.Builder()
                            .setAspectRatio(Rational(9, 16))
                            .build()
                        enterPictureInPictureMode(params)
                    }
                } catch (t: Throwable) {
                    CrashLogger.recordNonFatal(this, "EnterPiP", t)
                }
            }
            true
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "CheckPiP", t)
            false
        }
    }

    private fun requestCameraPermissionFromBridge() {
        try {
            if (ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.CAMERA
                ) == PackageManager.PERMISSION_GRANTED
            ) {
                safeEvalJs("if(typeof window.onNativeCameraPermissionResult === 'function'){ window.onNativeCameraPermissionResult(true); }")
            } else {
                requestCameraPermissionLauncher.launch(Manifest.permission.CAMERA)
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "RequestCameraPerm", t)
        }
    }

    private fun registerAppReceivers() {
        if (receiversRegistered) return
        try {
            val timerFilter = IntentFilter("com.example.TIMER_COMPLETED")
            val syncFilter = IntentFilter(NotificationActionReceiver.ACTION_TIMER_SYNC)
            val pingFilter = IntentFilter(StudyNotificationHelper.ACTION_IN_APP_CHAT_PING)
            val inAppPushFilter = IntentFilter(StudyNotificationHelper.ACTION_IN_APP_PUSH)
            val hangupFilter = IntentFilter(CallActionReceiver.ACTION_HANGUP_WEBVIEW)
            val fcmRefreshFilter = IntentFilter(StudyFirebaseMessagingService.ACTION_FCM_TOKEN_REFRESHED)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(timerReceiver, timerFilter, RECEIVER_NOT_EXPORTED)
                registerReceiver(timerActionSyncReceiver, syncFilter, RECEIVER_NOT_EXPORTED)
                registerReceiver(inAppChatPingReceiver, pingFilter, RECEIVER_NOT_EXPORTED)
                registerReceiver(inAppPushReceiver, inAppPushFilter, RECEIVER_NOT_EXPORTED)
                registerReceiver(hangupWebViewReceiver, hangupFilter, RECEIVER_NOT_EXPORTED)
                registerReceiver(fcmTokenRefreshReceiver, fcmRefreshFilter, RECEIVER_NOT_EXPORTED)
            } else {
                registerReceiver(timerReceiver, timerFilter)
                registerReceiver(timerActionSyncReceiver, syncFilter)
                registerReceiver(inAppChatPingReceiver, pingFilter)
                registerReceiver(inAppPushReceiver, inAppPushFilter)
                registerReceiver(hangupWebViewReceiver, hangupFilter)
                registerReceiver(fcmTokenRefreshReceiver, fcmRefreshFilter)
            }
            receiversRegistered = true
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "RegisterReceivers", t)
        }
    }

    private fun prepareCallLaunchState(intent: Intent) {
        val callId = intent.getStringExtra("CALL_ID") ?: ""
        val callAction = intent.getStringExtra("CALL_ACTION") ?: "accept"
        val callerName = intent.getStringExtra("CALLER_NAME") ?: ""

        if (callAction != "decline") {
            StudyNotificationHelper.markCallAnswered(this, callId)
            sendBroadcast(Intent(CallActionReceiver.ACTION_CALL_CANCEL).apply {
                putExtra(CallActionReceiver.EXTRA_CALL_ID, callId)
                setPackage(packageName)
            })
        }

        if (callAction == "accept" || callAction == "callback") {
            callSplashPeerName = callerName
            showCallConnectingSplash = true
            mainHandler.removeCallbacks(hideCallSplashRunnable)
            mainHandler.postDelayed(hideCallSplashRunnable, 4500L)
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                    setShowWhenLocked(true)
                    setTurnScreenOn(true)
                }
                window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            } catch (_: Throwable) {
            }
        }
    }

    private fun dismissCallConnectingSplash() {
        mainHandler.removeCallbacks(hideCallSplashRunnable)
        showCallConnectingSplash = false
    }

    private fun buildCallDeepLinkUrl(intent: Intent): String {
        val callId = intent.getStringExtra("CALL_ID") ?: ""
        val action = intent.getStringExtra("CALL_ACTION") ?: "accept"
        val quickReply = intent.getStringExtra("QUICK_REPLY") ?: ""
        val callerUid = intent.getStringExtra("CALLER_UID") ?: ""
        val callerName = intent.getStringExtra("CALLER_NAME") ?: ""
        val callMode = intent.getStringExtra("CALL_MODE") ?: intent.getStringExtra("CALL_TYPE") ?: ""
        return Uri.parse(HOME_URL).buildUpon()
            .apply {
                if (callId.isNotBlank()) appendQueryParameter("callId", callId)
                if (action.isNotBlank()) appendQueryParameter("action", action)
                if (quickReply.isNotBlank()) appendQueryParameter("quickReply", quickReply)
                if (callerUid.isNotBlank()) appendQueryParameter("callerUid", callerUid)
                if (callerName.isNotBlank()) appendQueryParameter("callerName", callerName)
                if (callMode.isNotBlank()) appendQueryParameter("mode", callMode)
            }
            .build()
            .toString()
    }

    private fun prepareChatLaunchState(intent: Intent?) {
        try {
            val chatUid = intent?.getStringExtra("CHAT_UID")
            val chatIdExtra = intent?.getStringExtra("CHAT_ID")
            if (!chatIdExtra.isNullOrBlank()) {
                StudyNotificationHelper.dismissChatNotification(this, chatIdExtra)
            }
            if (!chatUid.isNullOrBlank()) {
                StudyNotificationHelper.dismissChatNotification(this, chatUid)
            }
        } catch (_: Throwable) {
        }
    }

    private fun handleIntent(intent: Intent?) {
        try {
            val target = intent?.getStringExtra("OPEN_TARGET") ?: return
            val chatUid = intent.getStringExtra("CHAT_UID")
            val wv = webView ?: return

            when (target) {
                "call" -> {
                    prepareCallLaunchState(intent)
                    val callId = intent.getStringExtra("CALL_ID") ?: ""
                    val callAction = intent.getStringExtra("CALL_ACTION") ?: "accept"
                    val quickReply = intent.getStringExtra("QUICK_REPLY") ?: ""
                    val callerUid = intent.getStringExtra("CALLER_UID") ?: ""
                    val callerName = intent.getStringExtra("CALLER_NAME") ?: ""
                    val callMode = intent.getStringExtra("CALL_MODE") ?: intent.getStringExtra("CALL_TYPE") ?: ""

                    if (callAction == "expand") {
                        safeEvalJs("if(window.HamjaCall && typeof window.HamjaCall.expand === 'function'){ window.HamjaCall.expand(); }")
                        return
                    }

                    val currentUrl = wv.url ?: ""
                    if (webPageLoaded && currentUrl.contains("study-timer.html")) {
                        val js = "if(typeof window.handleCallDeepLink === 'function'){ window.handleCallDeepLink(" +
                            "${org.json.JSONObject.quote(callId)}," +
                            "${org.json.JSONObject.quote(callAction)}," +
                            "${org.json.JSONObject.quote(quickReply)}," +
                            "${org.json.JSONObject.quote(callerUid)}," +
                            "${org.json.JSONObject.quote(callerName)}," +
                            "${org.json.JSONObject.quote(callMode)}" +
                            "); }"
                        safeEvalJs(js)
                    } else {
                        wv.loadUrl(buildCallDeepLinkUrl(intent))
                    }
                }
                "chat" -> {
                    prepareChatLaunchState(intent)
                    val chatIdExtra = intent.getStringExtra("CHAT_ID")
                    val currentUrl = wv.url ?: ""
                    if (webPageLoaded && currentUrl.contains("chat.html") && !chatUid.isNullOrEmpty()) {
                        val quotedUid = org.json.JSONObject.quote(chatUid)
                        val fallbackUrl = "$CHAT_URL?chat=${Uri.encode(chatUid)}"
                        wv.evaluateJavascript(
                            "(function(){ if(window.HamjaChat && typeof window.HamjaChat.onTabShown === 'function'){ window.HamjaChat.onTabShown($quotedUid); return 'ok'; } return 'nav'; })()"
                        ) { res ->
                            if (res == null || !res.contains("ok")) {
                                wv.loadUrl(fallbackUrl)
                            }
                        }
                    } else {
                        when {
                            !chatUid.isNullOrEmpty() -> wv.loadUrl("$CHAT_URL?chat=${Uri.encode(chatUid)}")
                            !chatIdExtra.isNullOrEmpty() -> wv.loadUrl("$CHAT_URL?chatId=${Uri.encode(chatIdExtra)}")
                            else -> wv.loadUrl(CHAT_URL)
                        }
                    }
                }
                "timer" -> wv.loadUrl("$HOME_URL#timer")
                "feed" -> wv.loadUrl("$HOME_URL#feed")
                "friends" -> wv.loadUrl("$HOME_URL#friends")
                "requests" -> wv.loadUrl("$HOME_URL#requests")
                "dashboard" -> wv.loadUrl("$HOME_URL#dashboard")
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "HandleIntent", t)
        }
    }

    private fun checkNotificationPermission() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                if (ContextCompat.checkSelfPermission(
                        this,
                        Manifest.permission.POST_NOTIFICATIONS
                    ) != PackageManager.PERMISSION_GRANTED
                ) {
                    requestNotificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                } else {
                    fetchAndStoreFcmToken()
                    safeEvalJs("if(typeof window.onNotificationPermissionResult === 'function'){ window.onNotificationPermissionResult(true); }")
                }
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "CheckNotificationPermission", t)
        }
    }

    private fun launchPhotoPicker() {
        try {
            pickMediaLauncher.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "LaunchPhotoPicker", t)
            try {
                Toast.makeText(this, "Photo picker চালু করা যায়নি", Toast.LENGTH_SHORT).show()
            } catch (_: Throwable) {
            }
        }
    }

    private fun openWebFileChooser(
        callback: ValueCallback<Array<Uri>>,
        params: WebChromeClient.FileChooserParams?
    ): Boolean {
        try {
            filePathCallback?.onReceiveValue(null)
        } catch (_: Throwable) {
        }
        filePathCallback = callback

        val allowMultiple = try {
            params?.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE
        } catch (_: Throwable) {
            false
        }
        val contentIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "image/*"
            if (allowMultiple) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        }

        val camIntent = try {
            val dir = File(cacheDir, "chat_cam")
            if (!dir.exists()) dir.mkdirs()
            val outFile = File(dir, "photo_${System.currentTimeMillis()}.jpg")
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

        val captureOnly = try {
            params?.isCaptureEnabled == true
        } catch (_: Throwable) {
            false
        }
        if (captureOnly && camIntent != null) {
            return try {
                webFileChooserLauncher.launch(camIntent)
                true
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(this, "CameraCaptureLaunch", t)
                filePathCallback = null
                cameraImageUri = null
                false
            }
        }

        val title = if (StudyNotificationHelper.isBn(this)) "ছবি নির্বাচন করুন" else "Select photo"
        val chooser = Intent(Intent.ACTION_CHOOSER).apply {
            putExtra(Intent.EXTRA_INTENT, contentIntent)
            putExtra(Intent.EXTRA_TITLE, title)
            if (camIntent != null) {
                putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(camIntent))
            }
        }

        return try {
            webFileChooserLauncher.launch(chooser)
            true
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "WebFileChooserLaunch", t)
            filePathCallback = null
            cameraImageUri = null
            false
        }
    }

    private fun ensureAudioPermissionOnLaunch() {
        try {
            if (ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.RECORD_AUDIO
                ) != PackageManager.PERMISSION_GRANTED
            ) {
                requestWebMediaPermissionsLauncher.launch(arrayOf(Manifest.permission.RECORD_AUDIO))
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "AudioPermissionLaunch", t)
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
                try {
                    pendingWebPermissionRequest?.deny()
                } catch (_: Throwable) {
                }
                pendingWebPermissionRequest = request
                requestWebMediaPermissionsLauncher.launch(missing.toTypedArray())
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "WebPermissionRequest", t)
            try {
                request.deny()
            } catch (_: Throwable) {
            }
        }
    }

    private suspend fun encodeScaledPhotoDataUrl(uri: Uri): String? = withContext(Dispatchers.IO) {
        try {
            val stream = contentResolver.openInputStream(uri) ?: return@withContext null
            val original = stream.use { BitmapFactory.decodeStream(it) } ?: return@withContext null

            val maxDim = 240
            val ratio = minOf(maxDim.toFloat() / original.width, maxDim.toFloat() / original.height, 1f)
            val w = (original.width * ratio).toInt().coerceAtLeast(1)
            val h = (original.height * ratio).toInt().coerceAtLeast(1)
            val scaled = Bitmap.createScaledBitmap(original, w, h, true)

            val baos = ByteArrayOutputStream()
            scaled.compress(Bitmap.CompressFormat.JPEG, 78, baos)
            val bytes = baos.toByteArray()
            "data:image/jpeg;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this@MainActivity, "EncodePhoto", t)
            null
        }
    }

    private fun isNetworkAvailableForFcm(): Boolean {
        return try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return true
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                val net = cm.activeNetwork ?: return false
                val caps = cm.getNetworkCapabilities(net) ?: return false
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            } else {
                @Suppress("DEPRECATION")
                cm.activeNetworkInfo?.isConnected == true
            }
        } catch (_: Throwable) {
            true
        }
    }

    private fun isPlayServicesAvailableForFcm(): Boolean {
        return try {
            GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(this) == ConnectionResult.SUCCESS
        } catch (_: Throwable) {
            false
        }
    }

    private fun pushFcmTokenToWebView(token: String) {
        if (token.isBlank() || !webPageLoaded) return
        val quoted = org.json.JSONObject.quote(token)
        safeEvalJs("if(typeof window.onFcmTokenUpdated === 'function'){ window.onFcmTokenUpdated($quoted); }")
    }

    private fun syncStoredFcmTokenToWebView() {
        try {
            val token = getSharedPreferences(StudyNotificationHelper.PREFS_NAME, MODE_PRIVATE)
                .getString("fcm_token", null)
            if (!token.isNullOrBlank()) {
                pushFcmTokenToWebView(token)
            }
        } catch (_: Throwable) {
        }
    }

    private fun scheduleFcmRetry(attempt: Int) {
        if (attempt >= 3 || isFinishing || isDestroyed) return
        val delayMs = when (attempt) {
            0 -> 8000L
            1 -> 20000L
            else -> 45000L
        }
        val retry = Runnable { fetchAndStoreFcmToken(attempt + 1) }
        fcmRetryRunnable = retry
        mainHandler.postDelayed(retry, delayMs)
    }

    private fun fetchAndStoreFcmToken(attempt: Int = 0) {
        try {
            if (isFinishing || isDestroyed) return
            val nowElapsed = SystemClock.elapsedRealtime()
            if (attempt == 0) {
                if (fcmFetchInFlight) return
                if (lastFcmAttemptElapsedMs > 0L && (nowElapsed - lastFcmAttemptElapsedMs) < 15_000L) {
                    return
                }
            }
            fcmRetryRunnable?.let { mainHandler.removeCallbacks(it) }
            fcmRetryRunnable = null

            StudyApplication.ensureFirebaseInitialized(this)
            if (FirebaseApp.getApps(this).isEmpty()) {
                Log.w("MainActivity", "FCM skipped: FirebaseApp not initialized")
                return
            }
            if (!isNetworkAvailableForFcm()) {
                Log.w("MainActivity", "FCM token fetch deferred: network unavailable (attempt=$attempt)")
                scheduleFcmRetry(attempt)
                return
            }
            if (!isPlayServicesAvailableForFcm()) {
                val psStatus = try {
                    GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(this)
                } catch (_: Throwable) { -1 }
                Log.w("MainActivity", "FCM token fetch skipped: Play Services status=$psStatus")
                return
            }

            fcmFetchInFlight = true
            lastFcmAttemptElapsedMs = nowElapsed
            FirebaseMessaging.getInstance().token
                .addOnCompleteListener { task ->
                    fcmFetchInFlight = false
                    try {
                        if (!task.isSuccessful) {
                            val err = task.exception
                            Log.w("MainActivity", "FCM token unavailable (attempt=$attempt): ${err?.message}")
                            scheduleFcmRetry(attempt)
                            return@addOnCompleteListener
                        }
                        val token = task.result ?: return@addOnCompleteListener
                        val prefs = getSharedPreferences(StudyNotificationHelper.PREFS_NAME, MODE_PRIVATE)
                        prefs.edit().putString("fcm_token", token).apply()

                        val uid = prefs.getString("current_uid", null)
                        val nativeUid = try { FirebaseAuth.getInstance().currentUser?.uid } catch (_: Throwable) { null }
                        if (!uid.isNullOrEmpty() && nativeUid == uid && FirebaseApp.getApps(this).isNotEmpty()) {
                            FirebaseFirestore.getInstance().collection("users").document(uid)
                                .set(
                                    mapOf(
                                        "fcmTokens" to FieldValue.arrayUnion(token),
                                        "fcmTokenUpdatedAt" to System.currentTimeMillis()
                                    ),
                                    SetOptions.merge()
                                )
                                .addOnFailureListener { e ->
                                    Log.w("MainActivity", "FCM token Firestore sync failed: ${e.message}")
                                }
                        }

                        pushFcmTokenToWebView(token)
                    } catch (t: Throwable) {
                        Log.w("MainActivity", "FCM token callback issue: ${t.message}")
                    }
                }
        } catch (t: Throwable) {
            Log.w("MainActivity", "FCM token setup skipped: ${t.message}")
        }
    }

    private fun playInAppChatPing() {
        try {
            val prefs = getSharedPreferences(StudyNotificationHelper.PREFS_NAME, MODE_PRIVATE)
            if (prefs.getBoolean("notif_sound", true)) {
                try {
                    val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
                    RingtoneManager.getRingtone(applicationContext, uri)?.play()
                } catch (_: Throwable) {
                }
            }
            if (prefs.getBoolean("notif_vibrate", true)) {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                        vm?.defaultVibrator?.vibrate(VibrationEffect.createOneShot(45, VibrationEffect.DEFAULT_AMPLITUDE))
                    } else {
                        @Suppress("DEPRECATION")
                        val v = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                            v?.vibrate(VibrationEffect.createOneShot(45, VibrationEffect.DEFAULT_AMPLITUDE))
                        } else {
                            @Suppress("DEPRECATION")
                            v?.vibrate(45)
                        }
                    }
                } catch (_: Throwable) {
                }
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "PlayChatPing", t)
        }
    }

    private fun triggerGoogleSignIn() {
        lifecycleScope.launch {
            val cm = credentialManager
            if (cm == null) {
                notifyGoogleFallback()
                return@launch
            }
            try {
                val googleIdOption = GetGoogleIdOption.Builder()
                    .setFilterByAuthorizedAccounts(false)
                    .setServerClientId(WEB_CLIENT_ID)
                    .setAutoSelectEnabled(false)
                    .build()

                val request = GetCredentialRequest.Builder()
                    .addCredentialOption(googleIdOption)
                    .build()

                val result = cm.getCredential(this@MainActivity, request)
                handleCredentialResult(result.credential)
            } catch (_: GetCredentialException) {
                trySignInWithGoogleButtonFlow()
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(this@MainActivity, "GoogleSignIn", t)
                trySignInWithGoogleButtonFlow()
            }
        }
    }

    private suspend fun trySignInWithGoogleButtonFlow() {
        val cm = credentialManager
        if (cm == null) {
            notifyGoogleFallback()
            return
        }
        try {
            val signInOption = GetSignInWithGoogleOption.Builder(WEB_CLIENT_ID).build()
            val request = GetCredentialRequest.Builder()
                .addCredentialOption(signInOption)
                .build()
            val result = cm.getCredential(this@MainActivity, request)
            handleCredentialResult(result.credential)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this@MainActivity, "GoogleSignInButtonFlow", t)
            notifyGoogleFallback()
        }
    }

    private fun handleCredentialResult(credential: androidx.credentials.Credential) {
        try {
            if (credential is CustomCredential &&
                credential.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL
            ) {
                val googleIdTokenCredential = GoogleIdTokenCredential.createFrom(credential.data)
                val idToken = googleIdTokenCredential.idToken
                try {
                    StudyApplication.ensureFirebaseInitialized(this)
                    if (FirebaseApp.getApps(this).isNotEmpty()) {
                        val fbCred = GoogleAuthProvider.getCredential(idToken, null)
                        FirebaseAuth.getInstance().signInWithCredential(fbCred)
                    }
                } catch (t: Throwable) {
                    CrashLogger.recordNonFatal(this, "FirebaseSignInWithCred", t)
                }
                val quoted = org.json.JSONObject.quote(idToken)
                safeEvalJs("if(typeof window.onGoogleSignInSuccess === 'function'){ window.onGoogleSignInSuccess($quoted); }")
            } else {
                notifyGoogleFallback()
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "HandleCredentialResult", t)
            notifyGoogleFallback()
        }
    }

    private fun notifyGoogleFallback() {
        safeEvalJs("if(typeof window.triggerWebGoogleSignIn === 'function'){ window.triggerWebGoogleSignIn(); }")
    }

    override fun onDestroy() {
        mainHandler.removeCallbacks(hideCallSplashRunnable)
        fcmRetryRunnable?.let { mainHandler.removeCallbacks(it) }
        fcmRetryRunnable = null
        try {
            AdManager.onRewardedAvailabilityChanged = null
            AdManager.detachActivity(this)
        } catch (_: Throwable) {
        }
        try {
            callAudioManager?.release()
            callAudioManager = null
        } catch (_: Throwable) {
        }
        try {
            if (receiversRegistered) {
                receiversRegistered = false
                unregisterReceiver(timerReceiver)
                unregisterReceiver(timerActionSyncReceiver)
                unregisterReceiver(inAppChatPingReceiver)
                unregisterReceiver(inAppPushReceiver)
                unregisterReceiver(hangupWebViewReceiver)
                unregisterReceiver(fcmTokenRefreshReceiver)
            }
        } catch (_: Throwable) {
        }
        try {
            webView?.stopLoading()
            webView?.destroy()
            webView = null
        } catch (_: Throwable) {
        }
        super.onDestroy()
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun MainScreen(
    assetLoader: WebViewAssetLoader?,
    initialUrl: String,
    callAudioManager: CallAudioManager?,
    webPageLoaded: Boolean,
    showCallConnectingSplash: Boolean,
    callSplashPeerName: String,
    isInPipMode: Boolean = false,
    onCallSplashDone: () -> Unit,
    onGoogleSignIn: () -> Unit,
    onRequestPermission: () -> Unit,
    onNotificationPermissionGranted: () -> Unit = {},
    onRefreshFcmToken: () -> Unit,
    onPickProfilePhoto: () -> Unit,
    onShowFileChooser: (ValueCallback<Array<Uri>>, WebChromeClient.FileChooserParams?) -> Boolean,
    onWebPermissionRequest: (PermissionRequest?) -> Unit,
    onPageFinished: () -> Unit,
    onWebViewCreated: (WebView) -> Unit,
    onWebViewDisposed: (WebView) -> Unit,
    onEvalJs: (String) -> Unit = {},
    onCallModeChanged: (String) -> Unit = {},
    onEnterPipRequested: () -> Boolean = { false },
    onRequestCameraPermission: () -> Unit = {}
) {
    val context = LocalContext.current
    val currentAdScreen by AdManager.currentScreen.collectAsStateWithLifecycle()
    val consentReady by AdManager.consentReady.collectAsStateWithLifecycle()
    var showSplash by remember { mutableStateOf(!showCallConnectingSplash) }
    var webViewKey by remember { mutableIntStateOf(0) }
    var webViewError by remember { mutableStateOf<String?>(null) }
    var lastLoadedUrl by remember { mutableStateOf(initialUrl) }
    var crashLogText by remember { mutableStateOf(CrashLogger.readLastCrash(context)) }
    val renderCrashTimestamps = remember { mutableListOf<Long>() }
    var showCallPermDialog by remember { mutableStateOf(false) }

    val multiPermLauncher = androidx.activity.compose.rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestMultiplePermissions()
    ) { perms ->
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                perms[Manifest.permission.POST_NOTIFICATIONS] == true
            ) {
                onNotificationPermissionGranted()
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                if (nm != null && !nm.canUseFullScreenIntent()) {
                    val fsiSettings = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT).apply {
                        data = Uri.parse("package:${context.packageName}")
                    }
                    context.startActivity(fsiSettings)
                }
            }
        } catch (_: Throwable) {
        }
    }

    LaunchedEffect(showSplash, showCallConnectingSplash) {
        if (!showSplash && !showCallConnectingSplash) {
            try {
                val prefs = context.getSharedPreferences(StudyNotificationHelper.PREFS_NAME, Context.MODE_PRIVATE)
                if (!prefs.getBoolean("call_setup_dialog_shown", false)) {
                    val needsMic = ContextCompat.checkSelfPermission(
                        context,
                        Manifest.permission.RECORD_AUDIO
                    ) != PackageManager.PERMISSION_GRANTED
                    val needsNotif = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                        ContextCompat.checkSelfPermission(
                            context,
                            Manifest.permission.POST_NOTIFICATIONS
                        ) != PackageManager.PERMISSION_GRANTED
                    val needsBt = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                        ContextCompat.checkSelfPermission(
                            context,
                            Manifest.permission.BLUETOOTH_CONNECT
                        ) != PackageManager.PERMISSION_GRANTED
                    val needsFsi = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                        nm?.canUseFullScreenIntent() == false
                    } else false
                    if (needsMic || needsNotif || needsBt || needsFsi) {
                        showCallPermDialog = true
                    } else {
                        prefs.edit().putBoolean("call_setup_dialog_shown", true).apply()
                    }
                }
            } catch (_: Throwable) {
            }
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF0D47A1))
            .then(if (isInPipMode) Modifier else Modifier.systemBarsPadding().imePadding())
    ) {
        val currentError = webViewError
        if (currentError != null) {
            WebViewFallbackView(
                errorMessage = currentError,
                crashLog = crashLogText,
                onRetry = {
                    webViewError = null
                    renderCrashTimestamps.clear()
                    webViewKey++
                },
                onOpenWebViewPlayStore = {
                    try {
                        context.startActivity(
                            Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=com.google.android.webview"))
                        )
                    } catch (_: Throwable) {
                        try {
                            context.startActivity(
                                Intent(
                                    Intent.ACTION_VIEW,
                                    Uri.parse("https://play.google.com/store/apps/details?id=com.google.android.webview")
                                )
                            )
                        } catch (_: Throwable) {
                        }
                    }
                },
                onClearCrashLog = {
                    CrashLogger.clearLastCrash(context)
                    crashLogText = ""
                }
            )
        } else {
            Column(modifier = Modifier.fillMaxSize()) {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                ) {
                    key(webViewKey) {
                        AndroidView(
                            modifier = Modifier.fillMaxSize(),
                            factory = { ctx ->
                        try {
                            WebView(ctx).apply {
                                layoutParams = ViewGroup.LayoutParams(
                                    ViewGroup.LayoutParams.MATCH_PARENT,
                                    ViewGroup.LayoutParams.MATCH_PARENT
                                )
                                overScrollMode = View.OVER_SCROLL_NEVER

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
                                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                                            offscreenPreRaster = true
                                        }
                                    }
                                } catch (t: Throwable) {
                                    CrashLogger.recordNonFatal(ctx, "WebViewSettings", t)
                                }

                                try {
                                    val cm = CookieManager.getInstance()
                                    cm.setAcceptCookie(true)
                                    cm.setAcceptThirdPartyCookies(this, true)
                                } catch (t: Throwable) {
                                    CrashLogger.recordNonFatal(ctx, "WebViewCookies", t)
                                }

                                webChromeClient = object : WebChromeClient() {
                                    override fun onShowFileChooser(
                                        webView: WebView?,
                                        filePathCallback: ValueCallback<Array<Uri>>?,
                                        fileChooserParams: FileChooserParams?
                                    ): Boolean {
                                        if (filePathCallback == null) return false
                                        return try {
                                            onShowFileChooser(filePathCallback, fileChooserParams)
                                        } catch (t: Throwable) {
                                            CrashLogger.recordNonFatal(ctx, "WebChromeFileChooser", t)
                                            false
                                        }
                                    }

                                    override fun onPermissionRequest(request: PermissionRequest?) {
                                        try {
                                            post {
                                                onWebPermissionRequest(request)
                                            }
                                        } catch (t: Throwable) {
                                            CrashLogger.recordNonFatal(ctx, "WebChromePermission", t)
                                        }
                                    }
                                }

                                webViewClient = object : WebViewClient() {
                                    override fun shouldInterceptRequest(
                                        view: WebView,
                                        request: WebResourceRequest
                                    ): WebResourceResponse? {
                                        return try {
                                            assetLoader?.shouldInterceptRequest(request.url)
                                        } catch (t: Throwable) {
                                            CrashLogger.recordNonFatal(ctx, "AssetIntercept", t)
                                            null
                                        }
                                    }

                                    override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                                        super.onPageStarted(view, url, favicon)
                                        if (!url.isNullOrEmpty() && url.startsWith(MainActivity.ASSET_ORIGIN)) {
                                            lastLoadedUrl = url
                                        }
                                    }

                                    override fun onPageFinished(view: WebView?, url: String?) {
                                        super.onPageFinished(view, url)
                                        onPageFinished()
                                    }

                                    override fun shouldOverrideUrlLoading(
                                        view: WebView?,
                                        request: WebResourceRequest?
                                    ): Boolean {
                                        return try {
                                            val url = request?.url?.toString() ?: return false
                                            if (url.contains("chat.html")) {
                                                val query = request.url.query
                                                val target = if (!query.isNullOrEmpty()) {
                                                    "${MainActivity.CHAT_URL}?$query"
                                                } else {
                                                    MainActivity.CHAT_URL
                                                }
                                                lastLoadedUrl = target
                                                view?.loadUrl(target)
                                                true
                                            } else if (url.contains("study-timer.html") || url.contains("index.html")) {
                                                val query = request.url.query
                                                val fragment = request.url.fragment
                                                var target = MainActivity.HOME_URL
                                                if (!query.isNullOrEmpty()) target += "?$query"
                                                if (!fragment.isNullOrEmpty()) target += "#$fragment"
                                                lastLoadedUrl = target
                                                view?.loadUrl(target)
                                                true
                                            } else if (url.startsWith("https://wa.me/") || url.startsWith("whatsapp://")) {
                                                try {
                                                    ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                                                } catch (_: Throwable) {
                                                    Toast.makeText(ctx, "WhatsApp ইনস্টল করা নেই", Toast.LENGTH_SHORT).show()
                                                }
                                                true
                                            } else if (url.startsWith("mailto:") || url.startsWith("tel:")) {
                                                try {
                                                    ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                                                } catch (_: Throwable) {
                                                    val bn = StudyNotificationHelper.isBn(ctx)
                                                    Toast.makeText(
                                                        ctx,
                                                        if (bn) "সাপোর্টেড অ্যাপ পাওয়া যায়নি" else "No supported app found",
                                                        Toast.LENGTH_SHORT
                                                    ).show()
                                                }
                                                true
                                            } else {
                                                false
                                            }
                                        } catch (t: Throwable) {
                                            CrashLogger.recordNonFatal(ctx, "OverrideUrlLoading", t)
                                            false
                                        }
                                    }

                                    override fun onRenderProcessGone(
                                        view: WebView?,
                                        detail: RenderProcessGoneDetail?
                                    ): Boolean {
                                        val didCrash = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                                            detail?.didCrash() ?: true
                                        } else {
                                            true
                                        }
                                        CrashLogger.recordNonFatal(
                                            ctx,
                                            "WebViewRenderProcessGone",
                                            RuntimeException("WebView renderer exited (didCrash=$didCrash)")
                                        )
                                        crashLogText = CrashLogger.readLastCrash(ctx)

                                        try {
                                            if (view != null) {
                                                onWebViewDisposed(view)
                                                (view.parent as? ViewGroup)?.removeView(view)
                                                view.destroy()
                                            }
                                        } catch (_: Throwable) {
                                        }

                                        val now = System.currentTimeMillis()
                                        renderCrashTimestamps.removeAll { now - it > 30_000L }
                                        renderCrashTimestamps.add(now)

                                        post {
                                            if (renderCrashTimestamps.size <= 2) {
                                                webViewKey++
                                            } else {
                                                webViewError = if (StudyNotificationHelper.isBn(ctx)) {
                                                    "ডিভাইসের মেমোরি বা WebView সমস্যার কারণে পেজটি বন্ধ হয়ে গেছে।"
                                                } else {
                                                    "The WebView renderer closed unexpectedly due to low memory or a system WebView issue."
                                                }
                                            }
                                        }
                                        return true
                                    }
                                }

                                try {
                                    val bridge = WebAppInterface(
                                        context = ctx,
                                        rootViewProvider = { this },
                                        onGoogleSignInRequested = onGoogleSignIn,
                                        onNotificationPermissionRequested = onRequestPermission,
                                        onFcmTokenRefreshRequested = onRefreshFcmToken,
                                        onPickProfilePhotoRequested = onPickProfilePhoto,
                                        callAudioManager = callAudioManager,
                                        onCallSplashDoneRequested = onCallSplashDone,
                                        onEvalJsRequested = onEvalJs,
                                        onCallModeChanged = onCallModeChanged,
                                        onEnterPictureInPictureRequested = onEnterPipRequested,
                                        onRequestCameraPermissionRequested = onRequestCameraPermission
                                    )
                                    addJavascriptInterface(bridge, "AndroidBridge")
                                    addJavascriptInterface(bridge, "Android")
                                } catch (t: Throwable) {
                                    CrashLogger.recordNonFatal(ctx, "AddJsInterface", t)
                                }

                                loadUrl(lastLoadedUrl)
                                onWebViewCreated(this)
                            }
                        } catch (t: Throwable) {
                            CrashLogger.recordNonFatal(ctx, "WebViewInit", t)
                            crashLogText = CrashLogger.readLastCrash(ctx)
                            val msg = if (StudyNotificationHelper.isBn(ctx)) {
                                "এই ডিভাইসে Android System WebView চালু করা যাচ্ছে না। দয়া করে WebView আপডেট বা সক্রিয় করুন।"
                            } else {
                                "Android System WebView is unavailable or failed to initialize (${t.javaClass.simpleName})."
                            }
                            android.widget.FrameLayout(ctx).also {
                                it.post {
                                    webViewError = msg
                                }
                            }
                        }
                    }
                )
                    }
                }
                if (!isInPipMode) {
                    BannerAdContainer(
                        currentScreen = currentAdScreen,
                        consentReady = consentReady
                    )
                }
            }
        }

        AnimatedVisibility(
            visible = showSplash && !showCallConnectingSplash,
            enter = fadeIn(),
            exit = fadeOut(animationSpec = tween(durationMillis = 360))
        ) {
            SplashScreen(
                webPageLoaded = webPageLoaded,
                onFinished = { showSplash = false }
            )
        }

        AnimatedVisibility(
            visible = showCallConnectingSplash,
            enter = fadeIn(tween(180)),
            exit = fadeOut(tween(260))
        ) {
            CallConnectingOverlay(peerName = callSplashPeerName)
        }

        if (showCallPermDialog) {
            val bn = StudyNotificationHelper.isBn(context)
            AlertDialog(
                onDismissRequest = {
                    showCallPermDialog = false
                    try {
                        context.getSharedPreferences(StudyNotificationHelper.PREFS_NAME, Context.MODE_PRIVATE)
                            .edit().putBoolean("call_setup_dialog_shown", true).apply()
                    } catch (_: Throwable) {
                    }
                },
                title = {
                    Text(
                        text = if (bn) "অডিও কলের জন্য অনুমতি দিন" else "Permissions for Audio Calls",
                        fontWeight = FontWeight.Bold
                    )
                },
                text = {
                    Text(
                        text = if (bn) {
                            "লক স্ক্রিন থেকে সরাসরি ইনকামিং কল রিং, মাইক্রোফোন ও Bluetooth হেডসেট সাপোর্টের জন্য নোটিফিকেশন, মাইক্রোফোন ও ফুল-স্ক্রিন কল অনুমতি চালু করুন।"
                        } else {
                            "Enable Notification, Microphone, Bluetooth, and Full-Screen Call permissions so incoming audio calls ring cleanly even when your phone is locked."
                        }
                    )
                },
                confirmButton = {
                    Button(
                        onClick = {
                            showCallPermDialog = false
                            try {
                                context.getSharedPreferences(StudyNotificationHelper.PREFS_NAME, Context.MODE_PRIVATE)
                                    .edit().putBoolean("call_setup_dialog_shown", true).apply()
                            } catch (_: Throwable) {
                            }
                            val toRequest = mutableListOf(Manifest.permission.RECORD_AUDIO)
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                toRequest.add(Manifest.permission.POST_NOTIFICATIONS)
                            }
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                                toRequest.add(Manifest.permission.BLUETOOTH_CONNECT)
                            }
                            multiPermLauncher.launch(toRequest.toTypedArray())
                        },
                        modifier = Modifier.testTag("call_perm_allow_btn")
                    ) {
                        Text(if (bn) "অনুমতি দিন" else "Allow")
                    }
                },
                dismissButton = {
                    TextButton(
                        onClick = {
                            showCallPermDialog = false
                            try {
                                context.getSharedPreferences(StudyNotificationHelper.PREFS_NAME, Context.MODE_PRIVATE)
                                    .edit().putBoolean("call_setup_dialog_shown", true).apply()
                            } catch (_: Throwable) {
                            }
                        },
                        modifier = Modifier.testTag("call_perm_later_btn")
                    ) {
                        Text(if (bn) "পরে" else "Later")
                    }
                }
            )
        }
    }
}

@Composable
private fun CallConnectingOverlay(peerName: String) {
    val context = LocalContext.current
    val bn = StudyNotificationHelper.isBn(context)
    val hindFont = remember {
        try {
            FontFamily(Font(R.font.hind_siliguri, FontWeight.Normal))
        } catch (_: Throwable) {
            FontFamily.Default
        }
    }
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    colors = listOf(
                        Color(0xFF1565C0),
                        Color(0xFF0B2552),
                        Color(0xFF07132A)
                    )
                )
            ),
        contentAlignment = Alignment.Center
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(16.dp),
            modifier = Modifier.padding(32.dp)
        ) {
            Surface(
                shape = androidx.compose.foundation.shape.CircleShape,
                color = Color(0xFF22C55E).copy(alpha = 0.2f),
                modifier = Modifier.size(84.dp)
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(
                        imageVector = Icons.Rounded.Call,
                        contentDescription = null,
                        tint = Color(0xFF4ADE80),
                        modifier = Modifier.size(38.dp)
                    )
                }
            }
            if (peerName.isNotBlank()) {
                Text(
                    text = peerName,
                    fontFamily = hindFont,
                    fontSize = 24.sp,
                    fontWeight = FontWeight.Bold,
                    color = Color.White,
                    textAlign = TextAlign.Center
                )
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                CircularProgressIndicator(
                    modifier = Modifier.size(20.dp),
                    color = Color(0xFF93C5FD),
                    strokeWidth = 2.5.dp
                )
                Text(
                    text = if (bn) "সংযোগ হচ্ছে..." else "Connecting...",
                    fontFamily = hindFont,
                    fontSize = 16.sp,
                    color = Color(0xFFBAE6FD),
                    fontWeight = FontWeight.Medium
                )
            }
        }
    }
}

@Composable
fun WebViewFallbackView(
    errorMessage: String,
    crashLog: String,
    onRetry: () -> Unit,
    onOpenWebViewPlayStore: () -> Unit,
    onClearCrashLog: () -> Unit
) {
    var showDetails by remember { mutableStateOf(false) }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    colors = listOf(Color(0xFF0D47A1), Color(0xFF062B63))
                )
            )
            .padding(24.dp),
        contentAlignment = Alignment.Center
    ) {
        Surface(
            shape = RoundedCornerShape(24.dp),
            color = Color.White,
            tonalElevation = 6.dp,
            modifier = Modifier
                .fillMaxWidth()
                .widthIn(max = 520.dp)
        ) {
            Column(
                modifier = Modifier
                    .padding(24.dp)
                    .verticalScroll(rememberScrollState()),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Icon(
                    imageVector = Icons.Rounded.Warning,
                    contentDescription = "WebView unavailable warning",
                    tint = Color(0xFFE65100),
                    modifier = Modifier.size(48.dp)
                )

                Spacer(modifier = Modifier.height(14.dp))

                Text(
                    text = "অ্যাপ লোড করতে সমস্যা হয়েছে",
                    fontSize = 20.sp,
                    fontWeight = FontWeight.Bold,
                    color = Color(0xFF0F172A),
                    textAlign = TextAlign.Center
                )

                Spacer(modifier = Modifier.height(8.dp))

                Text(
                    text = errorMessage,
                    fontSize = 14.sp,
                    color = Color(0xFF475569),
                    textAlign = TextAlign.Center
                )

                Spacer(modifier = Modifier.height(20.dp))

                Button(
                    onClick = onRetry,
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF1565C0)),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp)
                        .testTag("webview_retry_button")
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Refresh,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(modifier = Modifier.size(8.dp))
                    Text("আবার চেষ্টা করুন / Retry")
                }

                Spacer(modifier = Modifier.height(10.dp))

                OutlinedButton(
                    onClick = onOpenWebViewPlayStore,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp)
                        .testTag("webview_update_button")
                ) {
                    Text("WebView আপডেট করুন")
                }

                if (crashLog.isNotBlank()) {
                    Spacer(modifier = Modifier.height(10.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        OutlinedButton(
                            onClick = { showDetails = !showDetails },
                            modifier = Modifier
                                .weight(1f)
                                .height(48.dp)
                                .testTag("webview_crash_details_button")
                        ) {
                            Text(if (showDetails) "লগ লুকান" else "ক্র্যাশ লগ দেখুন", fontSize = 12.sp)
                        }
                        OutlinedButton(
                            onClick = onClearCrashLog,
                            modifier = Modifier
                                .height(48.dp)
                                .testTag("webview_clear_log_button")
                        ) {
                            Text("মুছুন", fontSize = 12.sp)
                        }
                    }
                    if (showDetails) {
                        Spacer(modifier = Modifier.height(10.dp))
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = Color(0xFFF1F5F9),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Text(
                                text = crashLog.take(2500),
                                fontSize = 11.sp,
                                color = Color(0xFF1E293B),
                                modifier = Modifier.padding(12.dp)
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun SplashScreen(webPageLoaded: Boolean, onFinished: () -> Unit) {
    val hindFont = remember {
        try {
            FontFamily(Font(R.font.hind_siliguri, FontWeight.Normal))
        } catch (_: Throwable) {
            FontFamily.Default
        }
    }
    val scale = remember { Animatable(0.75f) }
    val alpha = remember { Animatable(0f) }
    val latestLoaded by rememberUpdatedState(webPageLoaded)

    LaunchedEffect(Unit) {
        launch {
            scale.animateTo(
                targetValue = 1.0f,
                animationSpec = tween(durationMillis = 520, easing = FastOutSlowInEasing)
            )
        }
        launch {
            alpha.animateTo(
                targetValue = 1.0f,
                animationSpec = tween(durationMillis = 420)
            )
        }
        delay(420)
        var waitedMs = 420L
        while (!latestLoaded && waitedMs < 2200L) {
            delay(40)
            waitedMs += 40
        }
        onFinished()
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.radialGradient(
                    colors = listOf(
                        Color(0xFF1E88E5),
                        Color(0xFF0D47A1),
                        Color(0xFF062B63)
                    )
                )
            ),
        contentAlignment = Alignment.Center
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
            modifier = Modifier
                .scale(scale.value)
                .padding(32.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(104.dp)
                    .shadow(24.dp, RoundedCornerShape(28.dp))
                    .clip(RoundedCornerShape(28.dp))
                    .background(Color.White),
                contentAlignment = Alignment.Center
            ) {
                Image(
                    painter = painterResource(id = R.drawable.img_study_timer_icon),
                    contentDescription = "Hamja Edu Study Timer Logo",
                    modifier = Modifier.size(88.dp)
                )
            }

            Spacer(modifier = Modifier.height(22.dp))

            Text(
                text = "Hamja Edu",
                fontFamily = hindFont,
                fontSize = 30.sp,
                fontWeight = FontWeight.Bold,
                color = Color.White
            )

            Spacer(modifier = Modifier.height(6.dp))

            Text(
                text = "Study Timer & Circle",
                fontFamily = hindFont,
                fontSize = 15.sp,
                color = Color(0xFFBBDEFB),
                fontWeight = FontWeight.Medium
            )

            Spacer(modifier = Modifier.height(28.dp))

            Surface(
                shape = RoundedCornerShape(50.dp),
                color = Color.White.copy(alpha = 0.16f),
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp)
            ) {
                Text(
                    text = "আমির হামজা শিক্ষা সহায়িকা",
                    fontFamily = hindFont,
                    fontSize = 13.sp,
                    color = Color.White,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 7.dp)
                )
            }
        }
    }
}
