package com.example

import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.os.UserManagerCompat
import androidx.webkit.WebViewAssetLoader
import com.google.firebase.FirebaseApp
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FirebaseFirestore

class CallActionReceiver : BroadcastReceiver() {

    companion object {
        const val ACTION_DECLINE = "com.example.CALL_ACTION_DECLINE"
        const val ACTION_TIMEOUT = "com.example.CALL_ACTION_TIMEOUT"
        const val ACTION_END_ACTIVE_CALL = "com.example.CALL_ACTION_END_ACTIVE"
        const val ACTION_CALL_CANCEL = "com.example.CALL_ACTION_CANCEL"
        const val ACTION_HANGUP_WEBVIEW = "com.example.CALL_ACTION_HANGUP_WEBVIEW"

        const val EXTRA_CALL_ID = "extra_call_id"
        const val EXTRA_CALLER_UID = "extra_caller_uid"
        const val EXTRA_CALLER_NAME = "extra_caller_name"
        const val EXTRA_CALLER_PHOTO = "extra_caller_photo"
        const val EXTRA_QUICK_REPLY = "extra_quick_reply"
        const val EXTRA_NOTIF_ID = "extra_notif_id"
        const val EXTRA_LANG = "extra_lang"
        const val EXTRA_CALL_TYPE = "extra_call_type"
    }

    override fun onReceive(context: Context?, intent: Intent?) {
        val ctx = context ?: return
        val action = intent?.action ?: return
        try {
            if (!UserManagerCompat.isUserUnlocked(ctx)) return
            when (action) {
                ACTION_DECLINE -> handleDecline(ctx, intent)
                ACTION_TIMEOUT -> handleTimeout(ctx, intent)
                ACTION_END_ACTIVE_CALL -> handleEndActiveCall(ctx)
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(ctx, "CallActionReceiver", t)
        }
    }

    private fun handleDecline(ctx: Context, intent: Intent) {
        val callId = intent.getStringExtra(EXTRA_CALL_ID) ?: ""
        val callerUid = intent.getStringExtra(EXTRA_CALLER_UID) ?: ""
        val quickReply = intent.getStringExtra(EXTRA_QUICK_REPLY) ?: ""
        val notifId = intent.getIntExtra(EXTRA_NOTIF_ID, 0)

        StudyNotificationHelper.markCallDeclined(ctx, callId, notifId)

        ctx.sendBroadcast(Intent(ACTION_CALL_CANCEL).apply {
            putExtra(EXTRA_CALL_ID, callId)
            setPackage(ctx.packageName)
        })

        if (callId.isBlank()) return

        val pendingResult = goAsync()
        val mainHandler = Handler(Looper.getMainLooper())
        var finished = false
        val finishOnce: () -> Unit = {
            mainHandler.post {
                if (!finished) {
                    finished = true
                    try { pendingResult.finish() } catch (_: Throwable) {}
                }
            }
        }

        // Hard safety timeout so BroadcastReceiver never leaks goAsync()
        mainHandler.postDelayed({ finishOnce() }, 9500L)

        try {
            StudyApplication.ensureFirebaseInitialized(ctx)
            val fbUser = if (FirebaseApp.getApps(ctx).isNotEmpty()) {
                FirebaseAuth.getInstance().currentUser
            } else null

            if (fbUser != null) {
                val updates = mapOf(
                    "status" to "declined",
                    "endedAt" to System.currentTimeMillis(),
                    "endedBy" to fbUser.uid,
                    "endReason" to "declined"
                )
                FirebaseFirestore.getInstance().collection("calls").document(callId)
                    .update(updates)
                    .addOnCompleteListener { task ->
                        if (task.isSuccessful && quickReply.isBlank()) {
                            finishOnce()
                        } else {
                            // Need WebView to dispatch quickReply chat + push, or web FirebaseAuth fallback
                            BackgroundCallDecliner.run(
                                context = ctx.applicationContext,
                                callId = callId,
                                callerUid = callerUid,
                                quickReply = quickReply,
                                onDone = finishOnce
                            )
                        }
                    }
            } else {
                BackgroundCallDecliner.run(
                    context = ctx.applicationContext,
                    callId = callId,
                    callerUid = callerUid,
                    quickReply = quickReply,
                    onDone = finishOnce
                )
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(ctx, "CallActionDecline", t)
            finishOnce()
        }
    }

    private fun handleTimeout(ctx: Context, intent: Intent) {
        val callId = intent.getStringExtra(EXTRA_CALL_ID) ?: return
        if (!StudyNotificationHelper.isCallStillRinging(ctx, callId)) return

        val callerUid = intent.getStringExtra(EXTRA_CALLER_UID) ?: ""
        val callerName = intent.getStringExtra(EXTRA_CALLER_NAME) ?: ""
        val callerPhoto = intent.getStringExtra(EXTRA_CALLER_PHOTO)
        val notifId = intent.getIntExtra(EXTRA_NOTIF_ID, 0)
        val lang = intent.getStringExtra(EXTRA_LANG)
        val callType = if (intent.getStringExtra(EXTRA_CALL_TYPE) == "video") "video" else "audio"

        StudyNotificationHelper.cancelIncomingCallNotification(ctx, callId, notifId)

        ctx.sendBroadcast(Intent(ACTION_CALL_CANCEL).apply {
            putExtra(EXTRA_CALL_ID, callId)
            setPackage(ctx.packageName)
        })

        StudyNotificationHelper.showMissedCallNotification(
            context = ctx,
            callId = callId,
            callerUid = callerUid,
            callerName = callerName,
            callerPhoto = callerPhoto,
            langOverride = lang,
            callType = callType
        )
    }

    private fun handleEndActiveCall(ctx: Context) {
        ctx.sendBroadcast(Intent(ACTION_HANGUP_WEBVIEW).apply {
            setPackage(ctx.packageName)
        })
        CallForegroundService.stop(ctx)
    }
}

private object BackgroundCallDecliner {
    @Volatile
    private var activeWebView: WebView? = null

    @SuppressLint("SetJavaScriptEnabled")
    fun run(
        context: Context,
        callId: String,
        callerUid: String,
        quickReply: String,
        onDone: () -> Unit
    ) {
        val mainHandler = Handler(Looper.getMainLooper())
        mainHandler.post {
            var completed = false
            var wv: WebView? = null

            val cleanup: () -> Unit = {
                mainHandler.post {
                    if (!completed) {
                        completed = true
                        try {
                            wv?.stopLoading()
                            (wv?.parent as? ViewGroup)?.removeView(wv)
                            wv?.destroy()
                        } catch (_: Throwable) {
                        }
                        if (activeWebView === wv) activeWebView = null
                        onDone()
                    }
                }
            }

            mainHandler.postDelayed({ cleanup() }, 8500L)

            try {
                // Clean up any stale runner
                try {
                    activeWebView?.stopLoading()
                    activeWebView?.destroy()
                } catch (_: Throwable) {
                }

                val assetLoader = WebViewAssetLoader.Builder()
                    .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context))
                    .addPathHandler("/res/", WebViewAssetLoader.ResourcesPathHandler(context))
                    .build()

                val created = WebView(context)
                wv = created
                activeWebView = created

                created.settings.apply {
                    javaScriptEnabled = true
                    domStorageEnabled = true
                    databaseEnabled = true
                    allowFileAccess = true
                    allowContentAccess = true
                }
                try {
                    val cm = CookieManager.getInstance()
                    cm.setAcceptCookie(true)
                    cm.setAcceptThirdPartyCookies(created, true)
                } catch (_: Throwable) {
                }

                created.webViewClient = object : WebViewClient() {
                    override fun shouldInterceptRequest(
                        view: WebView,
                        request: WebResourceRequest
                    ): WebResourceResponse? {
                        return try {
                            assetLoader.shouldInterceptRequest(request.url)
                        } catch (_: Throwable) {
                            null
                        }
                    }
                }

                val bridge = WebAppInterface(
                    context = context,
                    rootViewProvider = { created },
                    onGoogleSignInRequested = {},
                    onNotificationPermissionRequested = {},
                    onFcmTokenRefreshRequested = {},
                    onPickProfilePhotoRequested = {},
                    onBackgroundDeclineDoneRequested = cleanup
                )
                created.addJavascriptInterface(bridge, "Android")
                created.addJavascriptInterface(bridge, "AndroidBridge")

                val uri = Uri.parse(MainActivity.HOME_URL).buildUpon()
                    .appendQueryParameter("callId", callId)
                    .appendQueryParameter("action", "decline")
                    .apply {
                        if (quickReply.isNotBlank()) appendQueryParameter("quickReply", quickReply)
                        if (callerUid.isNotBlank()) appendQueryParameter("callerUid", callerUid)
                    }
                    .build()
                created.loadUrl(uri.toString())
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(context, "BgCallDecliner", t)
                cleanup()
            }
        }
    }
}
