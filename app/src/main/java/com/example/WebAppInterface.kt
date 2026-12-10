package com.example

import android.Manifest
import android.app.DownloadManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.app.NotificationManager
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.util.Log
import android.view.HapticFeedbackConstants
import android.view.View
import android.webkit.JavascriptInterface
import android.widget.Toast
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.example.ads.AdManager
import com.example.ads.AdPolicy
import com.example.ads.ConsentManager
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.GoogleAuthProvider
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale

class WebAppInterface(
    private val context: Context,
    private val rootViewProvider: () -> View?,
    private val onGoogleSignInRequested: () -> Unit,
    private val onNotificationPermissionRequested: () -> Unit,
    private val onFcmTokenRefreshRequested: () -> Unit,
    private val onPickProfilePhotoRequested: () -> Unit,
    private val callAudioManager: CallAudioManager? = null,
    private val onCallSplashDoneRequested: () -> Unit = {},
    private val onBackgroundDeclineDoneRequested: () -> Unit = {},
    private val onCloseBubbleRequested: () -> Unit = {},
    private val onEvalJsRequested: (String) -> Unit = {},
    private val onCallModeChanged: (String) -> Unit = {},
    private val onEnterPictureInPictureRequested: () -> Boolean = { false },
    private val onRequestCameraPermissionRequested: () -> Unit = {}
) {
    private val appCtx: Context = context.applicationContext ?: context
    private val mainHandler = Handler(Looper.getMainLooper())
    private val prefs by lazy {
        appCtx.getSharedPreferences(StudyNotificationHelper.PREFS_NAME, Context.MODE_PRIVATE)
    }

    private inline fun postSafe(tag: String, crossinline block: () -> Unit) {
        try {
            mainHandler.post {
                try {
                    block()
                } catch (t: Throwable) {
                    CrashLogger.recordNonFatal(appCtx, tag, t)
                }
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(appCtx, tag, t)
        }
    }

    @JavascriptInterface
    fun startBackgroundTimer(subject: String, totalSec: Long, endAtMillis: Long) {
        postSafe("JS_startTimer") {
            StudyTimerService.start(appCtx, subject.ifBlank { "Study" }, totalSec, endAtMillis)
        }
    }

    @JavascriptInterface
    fun pauseBackgroundTimer(remainSec: Long) {
        postSafe("JS_pauseTimer") {
            StudyTimerService.pause(appCtx, remainSec)
        }
    }

    @JavascriptInterface
    fun resumeBackgroundTimer(endAtMillis: Long) {
        postSafe("JS_resumeTimer") {
            StudyTimerService.resume(appCtx, endAtMillis)
        }
    }

    @JavascriptInterface
    fun addBackgroundTimerTime(totalSec: Long, endAtMillis: Long) {
        postSafe("JS_addTime") {
            StudyTimerService.updateTotalAndEndAt(appCtx, totalSec, endAtMillis)
        }
    }

    @JavascriptInterface
    fun stopBackgroundTimer() {
        postSafe("JS_stopTimer") {
            StudyTimerService.stop(appCtx)
        }
    }

    @JavascriptInterface
    fun getNativeTimerState(): String {
        return try {
            val obj = JSONObject()
            obj.put("active", prefs.getBoolean("native_timer_active", false))
            obj.put("paused", prefs.getBoolean("native_timer_paused", false))
            obj.put("subject", prefs.getString("native_timer_subject", "") ?: "")
            obj.put("totalSec", prefs.getLong("native_timer_total_sec", 0L))
            obj.put("remainSec", prefs.getLong("native_timer_remain_sec", 0L))
            obj.put("endAt", prefs.getLong("native_timer_end_at", 0L))
            obj.toString()
        } catch (_: Throwable) {
            "{\"active\":false}"
        }
    }

    @JavascriptInterface
    fun setLanguage(pref: String?, resolved: String?) {
        try {
            val cleanResolved = if (resolved == "en") "en" else "bn"
            val cleanPref = when (pref) {
                "en", "bn", "system" -> pref
                else -> cleanResolved
            }
            prefs.edit()
                .putString("lang_pref", cleanPref)
                .putString("app_language", cleanResolved)
                .apply()
            postSafe("JS_setLang") {
                StudyNotificationHelper.createNotificationChannels(appCtx)
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(appCtx, "JS_setLang", t)
        }
    }

    @JavascriptInterface
    fun getLanguagePref(): String {
        return try {
            prefs.getString("lang_pref", "") ?: ""
        } catch (_: Throwable) {
            ""
        }
    }

    @JavascriptInterface
    fun getSystemLanguage(): String {
        return try {
            if (Locale.getDefault().language == "bn") "bn" else "en"
        } catch (_: Throwable) {
            "bn"
        }
    }

    @JavascriptInterface
    fun syncNativeAuthEmail(email: String?, password: String?) {
        val e = email?.trim() ?: ""
        val p = password ?: ""
        if (e.isBlank() || p.isBlank()) return
        try {
            StudyApplication.ensureFirebaseInitialized(appCtx)
            val auth = FirebaseAuth.getInstance()
            if (auth.currentUser?.email.equals(e, ignoreCase = true)) return
            auth.signInWithEmailAndPassword(e, p)
                .addOnFailureListener { err ->
                    Log.d("WebAppInterface", "Native auth sync skipped: ${err.message}")
                }
        } catch (_: Throwable) {
        }
    }

    @JavascriptInterface
    fun syncNativeGoogleToken(idToken: String?) {
        val tok = idToken ?: ""
        if (tok.isBlank()) return
        try {
            StudyApplication.ensureFirebaseInitialized(appCtx)
            val cred = GoogleAuthProvider.getCredential(tok, null)
            FirebaseAuth.getInstance().signInWithCredential(cred)
                .addOnFailureListener { err ->
                    Log.d("WebAppInterface", "Native Google auth sync failed: ${err.message}")
                }
        } catch (_: Throwable) {
        }
    }

    @JavascriptInterface
    fun onUserAuthenticated(uid: String?, name: String?, email: String?) {
        val safeUid = uid ?: ""
        if (safeUid.isBlank()) return
        postSafe("JS_onAuth") {
            prefs.edit()
                .putString("current_uid", safeUid)
                .putString("current_name", name ?: "")
                .putString("current_email", email ?: "")
                .apply()

            StudyEventListener.startListening(appCtx, safeUid)
            onFcmTokenRefreshRequested()
        }
    }

    @JavascriptInterface
    fun onUserLoggedOut() {
        try {
            val prevUid = prefs.getString("current_uid", null)
            val token = prefs.getString("fcm_token", null)
            if (!prevUid.isNullOrEmpty() && !token.isNullOrEmpty()) {
                try {
                    StudyApplication.ensureFirebaseInitialized(appCtx)
                    val task = FirebaseFirestore.getInstance().collection("users").document(prevUid)
                        .update("fcmTokens", FieldValue.arrayRemove(token))
                    com.google.android.gms.tasks.Tasks.await(task, 1500, java.util.concurrent.TimeUnit.MILLISECONDS)
                } catch (_: Throwable) {
                }
            }
            try {
                FirebaseAuth.getInstance().signOut()
            } catch (_: Throwable) {
            }
        } catch (_: Throwable) {
        }
        postSafe("JS_logout") {
            prefs.edit()
                .remove("current_uid")
                .remove("active_chat_uid")
                .apply()

            StudyEventListener.stopListening()
            StudyTimerService.stop(appCtx)
        }
    }

    @JavascriptInterface
    fun launchGoogleSignIn() {
        postSafe("JS_googleSignIn") {
            onGoogleSignInRequested()
        }
    }

    @JavascriptInterface
    fun requestNotificationPermission() {
        postSafe("JS_reqNotifPerm") {
            onNotificationPermissionRequested()
        }
    }

    @JavascriptInterface
    fun hasNotificationPermission(): Boolean {
        return try {
            StudyNotificationHelper.hasNotificationPermission(appCtx)
        } catch (_: Throwable) {
            false
        }
    }

    @JavascriptInterface
    fun isBatteryOptimizationIgnored(): Boolean {
        return try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true
            val pm = appCtx.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return true
            pm.isIgnoringBatteryOptimizations(appCtx.packageName)
        } catch (_: Throwable) {
            true
        }
    }

    @JavascriptInterface
    fun openBatteryOptimizationSettings() {
        postSafe("JS_openBattery") {
            try {
                val intent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                appCtx.startActivity(intent)
            } catch (_: Throwable) {
                try {
                    val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                        data = Uri.parse("package:${appCtx.packageName}")
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    appCtx.startActivity(fallback)
                } catch (_: Throwable) {
                }
            }
        }
    }

    @JavascriptInterface
    fun openOemAutoStartSettings() {
        postSafe("JS_openAutoStart") {
            val candidates = listOf(
                Intent().setClassName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"),
                Intent().setClassName("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"),
                Intent().setClassName("com.oplus.safecenter", "com.oplus.safecenter.permission.startup.StartupAppListActivity"),
                Intent().setClassName("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager"),
                Intent().setClassName("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"),
                Intent().setClassName("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"),
                Intent().setClassName("com.samsung.android.lool", "com.samsung.android.sm.ui.battery.BatteryActivity")
            )
            for (cand in candidates) {
                try {
                    cand.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    appCtx.startActivity(cand)
                    return@postSafe
                } catch (_: Throwable) {
                }
            }
            openBatteryOptimizationSettings()
        }
    }

    @JavascriptInterface
    fun getDeviceManufacturer(): String {
        return try {
            (Build.MANUFACTURER ?: "Android").lowercase()
        } catch (_: Throwable) {
            "android"
        }
    }

    @JavascriptInterface
    fun syncNotificationPrefs(json: String?) {
        if (json.isNullOrBlank()) return
        try {
            val obj = JSONObject(json)
            val ed = prefs.edit()
            if (obj.has("chat")) ed.putBoolean("notif_chat", obj.optBoolean("chat", true))
            if (obj.has("reminder")) ed.putBoolean("notif_reminder", obj.optBoolean("reminder", true))
            if (obj.has("friend")) ed.putBoolean("notif_friend", obj.optBoolean("friend", true))
            if (obj.has("friendRequest")) ed.putBoolean("notif_friend_request", obj.optBoolean("friendRequest", true))
            if (obj.has("streak")) ed.putBoolean("notif_streak", obj.optBoolean("streak", true))
            if (obj.has("timer")) ed.putBoolean("notif_timer", obj.optBoolean("timer", true))
            if (obj.has("feed")) ed.putBoolean("notif_feed", obj.optBoolean("feed", true))
            if (obj.has("sound")) ed.putBoolean("notif_sound", obj.optBoolean("sound", true))
            if (obj.has("vibrate")) ed.putBoolean("notif_vibrate", obj.optBoolean("vibrate", true))
            if (obj.has("dndEnabled")) ed.putBoolean("dnd_enabled", obj.optBoolean("dndEnabled", false))
            if (obj.has("dndStart")) ed.putString("dnd_start", obj.optString("dndStart", "23:00"))
            if (obj.has("dndEnd")) ed.putString("dnd_end", obj.optString("dndEnd", "06:00"))
            ed.apply()
        } catch (_: Throwable) {
        }
    }

    @JavascriptInterface
    fun scheduleDailyReminder(enabled: Boolean, hour: Int, minute: Int) {
        postSafe("JS_scheduleReminder") {
            StudyReminderScheduler.scheduleDailyReminder(appCtx, enabled, hour, minute)
        }
    }

    @JavascriptInterface
    fun syncStudyProgress(lastStudyDate: String?, streak: Int) {
        try {
            prefs.edit()
                .putString("last_study_date", lastStudyDate ?: "")
                .putInt("current_streak", streak)
                .apply()
        } catch (_: Throwable) {
        }
    }

    @JavascriptInterface
    fun setActiveChatUid(uid: String?) {
        val clean = uid ?: ""
        try {
            prefs.edit().putString("active_chat_uid", clean).apply()
            if (clean.isNotEmpty()) {
                StudyNotificationHelper.clearChatStack(clean)
            }
        } catch (_: Throwable) {
        }
    }

    @JavascriptInterface
    fun sendTestNotification() {
        postSafe("JS_testNotif") {
            val bn = StudyNotificationHelper.isBn(appCtx)
            StudyNotificationHelper.showGeneralNotification(
                context = appCtx,
                title = if (bn) "✅ টেস্ট নোটিফিকেশন সফল!" else "✅ Test Notification Success!",
                body = if (bn) "Hamja Edu-এর নোটিফিকেশন সিস্টেম সঠিকভাবে কাজ করছে।" else "Hamja Edu notification system is working reliably.",
                openTarget = "dashboard",
                notifId = 9001
            )
        }
    }

    @JavascriptInterface
    fun getNotificationDiagnostics(): String {
        return try {
            val obj = JSONObject()
            val fcmToken = prefs.getString("fcm_token", "") ?: ""
            val currentUid = prefs.getString("current_uid", "") ?: ""
            obj.put("hasPermission", StudyNotificationHelper.hasNotificationPermission(appCtx))
            obj.put("batteryUnrestricted", isBatteryOptimizationIgnored())
            obj.put("hasFcmToken", fcmToken.isNotEmpty())
            obj.put("fcmTokenPreview", if (fcmToken.length > 6) fcmToken.takeLast(6) else fcmToken)
            obj.put("currentUid", currentUid)
            obj.put("chatChannelImportance", StudyNotificationHelper.getChannelImportance(appCtx, StudyNotificationHelper.CHANNEL_CHAT_MESSAGES))
            obj.put("chatChannelSound", StudyNotificationHelper.isChannelSoundEnabled(appCtx, StudyNotificationHelper.CHANNEL_CHAT_MESSAGES))
            obj.put("bubblesChannelImportance", StudyNotificationHelper.getChannelImportance(appCtx, StudyNotificationHelper.CHANNEL_CHAT_BUBBLES))
            obj.put("bubblesChannelSound", StudyNotificationHelper.isChannelSoundEnabled(appCtx, StudyNotificationHelper.CHANNEL_CHAT_BUBBLES))
            obj.put("areBubblesAllowed", areBubblesAllowed())
            obj.put("chatHeadsEnabled", isChatHeadsEnabled())
            obj.put("lastPushReceivedTs", prefs.getLong("last_push_received_ts", 0L))
            obj.put("lastPushReceivedType", prefs.getString("last_push_received_type", "") ?: "")
            obj.put("lastPushDisplayedTs", prefs.getLong("last_push_displayed_ts", 0L))
            obj.put("lastPushDisplayedType", prefs.getString("last_push_displayed_type", "") ?: "")
            obj.put("isAppForeground", StudyApplication.isAppInForeground)
            obj.put("isMainActivityForeground", StudyApplication.isMainActivityForeground)
            obj.put("manufacturer", Build.MANUFACTURER ?: "Android")
            obj.put("sdkInt", Build.VERSION.SDK_INT)
            obj.put("inDnd", StudyNotificationHelper.isInDndWindow(appCtx))
            obj.toString()
        } catch (_: Throwable) {
            "{}"
        }
    }

    @JavascriptInterface
    fun scheduleDelayedNotification(seconds: Int) {
        val delaySec = if (seconds > 0) seconds else 10
        postSafe("JS_scheduleDelayedNotif") {
            try {
                val am = appCtx.getSystemService(Context.ALARM_SERVICE) as? android.app.AlarmManager
                val intent = Intent(appCtx, StudyReminderReceiver::class.java).apply {
                    action = StudyReminderReceiver.ACTION_DELAYED_TEST_NOTIFICATION
                }
                val piFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_IMMUTABLE
                } else {
                    android.app.PendingIntent.FLAG_UPDATE_CURRENT
                }
                val pi = android.app.PendingIntent.getBroadcast(appCtx, 9002, intent, piFlags)
                val triggerAt = System.currentTimeMillis() + (delaySec * 1000L)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    am?.setExactAndAllowWhileIdle(android.app.AlarmManager.RTC_WAKEUP, triggerAt, pi)
                } else {
                    am?.set(android.app.AlarmManager.RTC_WAKEUP, triggerAt, pi)
                }
                val bn = StudyNotificationHelper.isBn(appCtx)
                Toast.makeText(
                    appCtx,
                    if (bn) "$delaySec সেকেন্ড পর টেস্ট নোটিফিকেশন আসবে। এখন অ্যাপ থেকে বের হতে পারেন!" else "Test notification in $delaySec seconds. You can exit now!",
                    Toast.LENGTH_LONG
                ).show()
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(appCtx, "ScheduleDelayNotif", t)
            }
        }
    }

    @JavascriptInterface
    fun testChatBubble() {
        postSafe("JS_testChatBubble") {
            try {
                val bn = StudyNotificationHelper.isBn(appCtx)
                val testSender = if (bn) "টেস্ট বন্ধু" else "Test Friend"
                val testMsg = if (bn) "এটি একটি টেস্ট চ্যাট হেড বাবল! 💬" else "This is a test Chat Head Bubble! 💬"
                StudyNotificationHelper.showChatMessageNotification(
                    context = appCtx,
                    senderName = testSender,
                    messageText = testMsg,
                    fromUid = "test_friend_uid",
                    chatId = "test_chat_bubble",
                    timestamp = System.currentTimeMillis()
                )
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(appCtx, "TestChatBubble", t)
            }
        }
    }

    @JavascriptInterface
    fun shareFeedCardImage(dataUrl: String?, shareText: String?) {
        val safeUrl = dataUrl ?: return
        val safeText = shareText ?: ""
        postSafe("JS_shareCard") {
            val base64Part = safeUrl.substringAfter("base64,", "")
            if (base64Part.isEmpty()) return@postSafe
            val bytes = Base64.decode(base64Part, Base64.DEFAULT)
            val dir = File(appCtx.cacheDir, "shared_cards")
            if (!dir.exists()) dir.mkdirs()
            val outFile = File(dir, "study_card.png")
            outFile.writeBytes(bytes)

            val uri = FileProvider.getUriForFile(
                appCtx,
                "${appCtx.packageName}.fileprovider",
                outFile
            )
            val bn = StudyNotificationHelper.isBn(appCtx)
            val shareIntent = Intent(Intent.ACTION_SEND).apply {
                type = "image/png"
                putExtra(Intent.EXTRA_STREAM, uri)
                if (safeText.isNotBlank()) putExtra(Intent.EXTRA_TEXT, safeText)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val chooser = Intent.createChooser(
                shareIntent,
                if (bn) "স্টাডি কার্ড শেয়ার করুন" else "Share Study Card"
            ).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            appCtx.startActivity(chooser)
        }
    }

    @JavascriptInterface
    fun pickProfilePhoto() {
        postSafe("JS_pickPhoto") {
            onPickProfilePhotoRequested()
        }
    }

    @JavascriptInterface
    fun haptic(kind: String?) {
        postSafe("JS_haptic") {
            val view = rootViewProvider() ?: return@postSafe
            val code = when (kind) {
                "heavy", "error" -> HapticFeedbackConstants.LONG_PRESS
                "success" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    HapticFeedbackConstants.CONFIRM
                } else {
                    HapticFeedbackConstants.VIRTUAL_KEY
                }
                else -> HapticFeedbackConstants.KEYBOARD_TAP
            }
            view.performHapticFeedback(code)
        }
    }

    @JavascriptInterface
    fun getPref(key: String?, fallback: String?): String {
        val k = key ?: return fallback ?: ""
        val fb = fallback ?: ""
        return try {
            prefs.getString("web_$k", fb) ?: fb
        } catch (_: Throwable) {
            fb
        }
    }

    @JavascriptInterface
    fun setPref(key: String?, value: String?) {
        val k = key ?: return
        try {
            prefs.edit().putString("web_$k", value ?: "").apply()
        } catch (_: Throwable) {
        }
    }

    @JavascriptInterface
    fun showTimerStartedNotification(subject: String?, totalSec: Long) {
        postSafe("JS_timerStartNotif") {
            val bn = StudyNotificationHelper.isBn(appCtx)
            val fallbackName = if (bn) "আপনি" else "You"
            val name = prefs.getString("current_name", fallbackName) ?: fallbackName
            val durationFormatted = StudyNotificationHelper.formatDuration(totalSec, bn)
            StudyNotificationHelper.showTimerStartedNotification(appCtx, name, subject ?: "Study", durationFormatted)
        }
    }

    @JavascriptInterface
    fun showTimerCompleteNotification(subject: String?, durationSec: Long) {
        postSafe("JS_timerDoneNotif") {
            val bn = StudyNotificationHelper.isBn(appCtx)
            val fallbackName = if (bn) "আপনি" else "You"
            val name = prefs.getString("current_name", fallbackName) ?: fallbackName
            val durationFormatted = StudyNotificationHelper.formatDuration(durationSec, bn)
            StudyNotificationHelper.showTimerCompleteNotification(appCtx, subject ?: "Study", name, durationFormatted)
        }
    }

    @JavascriptInterface
    fun showChatMessageNotification(senderName: String?, text: String?, fromUid: String?) {
        postSafe("JS_chatNotif") {
            StudyNotificationHelper.showChatMessageNotification(
                appCtx,
                senderName ?: "",
                text ?: "",
                fromUid ?: ""
            )
        }
    }

    @JavascriptInterface
    fun showFriendStudyNotification(studentName: String?, subject: String?, durationSec: Long) {
        postSafe("JS_friendNotif") {
            val bn = StudyNotificationHelper.isBn(appCtx)
            val durationFormatted = StudyNotificationHelper.formatDuration(durationSec, bn)
            StudyNotificationHelper.showFriendStudyNotification(
                appCtx,
                studentName ?: "",
                subject ?: "Study",
                durationFormatted
            )
        }
    }

    @JavascriptInterface
    fun showGeneralNotification(title: String?, body: String?, target: String?) {
        postSafe("JS_generalNotif") {
            StudyNotificationHelper.showGeneralNotification(
                appCtx,
                title ?: "Hamja Edu",
                body ?: "",
                target ?: "dashboard"
            )
        }
    }

    @JavascriptInterface
    fun getFcmToken(): String {
        return try {
            prefs.getString("fcm_token", "") ?: ""
        } catch (_: Throwable) {
            ""
        }
    }

    @JavascriptInterface
    fun refreshFcmToken() {
        postSafe("JS_refreshFcm") {
            onFcmTokenRefreshRequested()
        }
    }

    @JavascriptInterface
    fun getLastCrashLog(): String {
        return CrashLogger.readLastCrash(appCtx)
    }

    @JavascriptInterface
    fun clearLastCrashLog() {
        CrashLogger.clearLastCrash(appCtx)
    }

    @JavascriptInterface
    fun downloadChatImage(imageUrl: String?) {
        val url = imageUrl ?: return
        if (!url.startsWith("https://")) return
        val bn = StudyNotificationHelper.isBn(appCtx)
        Thread {
            try {
                val fileName = "HamjaEdu_${System.currentTimeMillis()}.jpg"
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val conn = (URL(url).openConnection() as HttpURLConnection).apply {
                        connectTimeout = 15000
                        readTimeout = 20000
                    }
                    conn.connect()
                    if (conn.responseCode !in 200..299) {
                        throw IllegalStateException("HTTP ${conn.responseCode}")
                    }
                    val values = ContentValues().apply {
                        put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
                        put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
                        put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/Hamja Edu")
                        put(MediaStore.Images.Media.IS_PENDING, 1)
                    }
                    val resolver = appCtx.contentResolver
                    val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                        ?: throw IllegalStateException("MediaStore insert failed")
                    resolver.openOutputStream(uri)?.use { out ->
                        conn.inputStream.use { inp -> inp.copyTo(out) }
                    }
                    values.clear()
                    values.put(MediaStore.Images.Media.IS_PENDING, 0)
                    resolver.update(uri, values, null, null)
                    conn.disconnect()
                    postSafe("JS_downloadToast") {
                        Toast.makeText(
                            appCtx,
                            if (bn) "✅ ছবি গ্যালারিতে সেভ হয়েছে" else "✅ Saved to gallery",
                            Toast.LENGTH_SHORT
                        ).show()
                    }
                } else {
                    val dm = appCtx.getSystemService(Context.DOWNLOAD_SERVICE) as? DownloadManager
                    if (dm != null) {
                        val req = DownloadManager.Request(Uri.parse(url))
                            .setTitle(fileName)
                            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                            .setDestinationInExternalPublicDir(Environment.DIRECTORY_PICTURES, "Hamja Edu/$fileName")
                        dm.enqueue(req)
                        postSafe("JS_downloadStart") {
                            Toast.makeText(
                                appCtx,
                                if (bn) "⬇️ ডাউনলোড শুরু হয়েছে…" else "⬇️ Download started…",
                                Toast.LENGTH_SHORT
                            ).show()
                        }
                    }
                }
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(appCtx, "JS_downloadChatImage", t)
                postSafe("JS_downloadFail") {
                    Toast.makeText(
                        appCtx,
                        if (bn) "ছবি ডাউনলোড করা যায়নি" else "Could not download photo",
                        Toast.LENGTH_SHORT
                    ).show()
                }
            }
        }.start()
    }

    @JavascriptInterface
    fun showToast(message: String?) {
        val msg = message ?: return
        postSafe("JS_toast") {
            Toast.makeText(appCtx, msg, Toast.LENGTH_SHORT).show()
        }
    }

    // =========================================================================
    // Native Call Audio Routing, Volume, Proximity, Foreground Service & Bridge
    // =========================================================================
    @JavascriptInterface
    fun getAudioDevices(): String {
        return try {
            callAudioManager?.getAudioDevicesJson()
                ?: "{\"active\":\"earpiece\",\"devices\":[\"earpiece\",\"speaker\"],\"bluetoothName\":\"\",\"wiredName\":\"\"}"
        } catch (_: Throwable) {
            "{\"active\":\"earpiece\",\"devices\":[\"earpiece\",\"speaker\"],\"bluetoothName\":\"\",\"wiredName\":\"\"}"
        }
    }

    @JavascriptInterface
    fun setAudioDevice(type: String?) {
        val clean = type ?: "earpiece"
        postSafe("JS_setAudioDev") {
            callAudioManager?.setAudioDevice(clean)
        }
    }

    @JavascriptInterface
    fun setSpeakerphone(on: Boolean) {
        postSafe("JS_setSpeaker") {
            callAudioManager?.setSpeakerphone(on)
        }
    }

    @JavascriptInterface
    fun isSpeakerphoneOn(): Boolean {
        return try {
            callAudioManager?.isSpeakerphoneOn() == true
        } catch (_: Throwable) {
            false
        }
    }

    @JavascriptInterface
    fun setCallVolume(percent: Int) {
        postSafe("JS_setCallVol") {
            callAudioManager?.setCallVolumePercent(percent)
        }
    }

    @JavascriptInterface
    fun getCallVolume(): Int {
        return try {
            callAudioManager?.getCallVolumePercent() ?: 80
        } catch (_: Throwable) {
            80
        }
    }

    @JavascriptInterface
    fun setCallAudioMode(inCall: Boolean) {
        postSafe("JS_setCallMode") {
            callAudioManager?.setCallAudioMode(inCall)
        }
    }

    @JavascriptInterface
    fun startProximity() {
        postSafe("JS_startProx") {
            callAudioManager?.startProximity()
        }
    }

    @JavascriptInterface
    fun stopProximity() {
        postSafe("JS_stopProx") {
            callAudioManager?.stopProximity()
        }
    }

    @JavascriptInterface
    fun setCallMode(mode: String?) {
        val clean = when (mode?.lowercase()) {
            "video" -> "video"
            "audio" -> "audio"
            else -> "idle"
        }
        postSafe("JS_setCallModeState") {
            callAudioManager?.setVideoCallMode(clean == "video")
            onCallModeChanged(clean)
        }
    }

    @JavascriptInterface
    fun hasCameraPermission(): Boolean {
        return try {
            ContextCompat.checkSelfPermission(
                appCtx,
                Manifest.permission.CAMERA
            ) == PackageManager.PERMISSION_GRANTED
        } catch (_: Throwable) {
            false
        }
    }

    @JavascriptInterface
    fun requestCameraPermission() {
        postSafe("JS_reqCamPerm") {
            onRequestCameraPermissionRequested()
        }
    }

    @JavascriptInterface
    fun enterPictureInPicture(): Boolean {
        return try {
            onEnterPictureInPictureRequested()
        } catch (_: Throwable) {
            false
        }
    }

    @JavascriptInterface
    fun startCallService(peerName: String?) {
        postSafe("JS_startCallSvc") {
            CallForegroundService.start(appCtx, peerName ?: "", false)
        }
    }

    @JavascriptInterface
    fun startCallService(peerName: String?, withVideo: Boolean) {
        postSafe("JS_startCallSvcVideo") {
            CallForegroundService.start(appCtx, peerName ?: "", withVideo)
        }
    }

    @JavascriptInterface
    fun stopCallService() {
        postSafe("JS_stopCallSvc") {
            CallForegroundService.stop(appCtx)
        }
    }

    @JavascriptInterface
    fun onCallSplashDone() {
        postSafe("JS_callSplashDone") {
            onCallSplashDoneRequested()
        }
    }

    @JavascriptInterface
    fun onBackgroundDeclineDone() {
        postSafe("JS_bgDeclineDone") {
            onBackgroundDeclineDoneRequested()
        }
    }

    @JavascriptInterface
    fun canUseFullScreenIntent(): Boolean {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                nm?.canUseFullScreenIntent() ?: true
            } else {
                true
            }
        } catch (_: Throwable) {
            true
        }
    }

    @JavascriptInterface
    fun openFullScreenIntentSettings() {
        postSafe("JS_openFsiSettings") {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                    val intent = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT).apply {
                        data = Uri.parse("package:${appCtx.packageName}")
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    appCtx.startActivity(intent)
                }
            } catch (_: Throwable) {
                try {
                    appCtx.startActivity(
                        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                            data = Uri.parse("package:${appCtx.packageName}")
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                    )
                } catch (_: Throwable) {
                }
            }
        }
    }

    // =========================================================================
    // Android Bubbles (Messenger-style Chat Heads)
    // =========================================================================
    @JavascriptInterface
    fun areBubblesAllowed(): Boolean = StudyNotificationHelper.areBubblesAllowed(appCtx)

    @JavascriptInterface
    fun openBubbleSettings() {
        postSafe("JS_openBubbleSettings") {
            StudyNotificationHelper.openBubbleSettings(appCtx)
        }
    }

    @JavascriptInterface
    fun setChatHeadsEnabled(enabled: Boolean) {
        StudyNotificationHelper.setChatHeadsEnabled(appCtx, enabled)
    }

    @JavascriptInterface
    fun isChatHeadsEnabled(): Boolean = StudyNotificationHelper.isChatHeadsEnabled(appCtx)

    @JavascriptInterface
    fun dismissChatNotification(chatId: String?) {
        StudyNotificationHelper.dismissChatNotification(appCtx, chatId)
    }

    @JavascriptInterface
    fun openMainApp(chatId: String?) {
        postSafe("JS_openMainApp") {
            val clean = chatId?.trim() ?: ""
            if (clean.isNotEmpty()) {
                StudyNotificationHelper.dismissChatNotification(appCtx, clean)
            }
            val currentUid = prefs.getString("current_uid", "") ?: ""
            val peerUid = when {
                clean.contains("_") && currentUid.isNotBlank() -> {
                    val parts = clean.split("_")
                    parts.firstOrNull { it != currentUid } ?: ""
                }
                !clean.contains("_") -> clean
                else -> ""
            }
            val intent = Intent(appCtx, MainActivity::class.java).apply {
                addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_CLEAR_TOP or
                        Intent.FLAG_ACTIVITY_SINGLE_TOP
                )
                if (clean.isNotEmpty() || peerUid.isNotEmpty()) {
                    putExtra("OPEN_TARGET", "chat")
                    if (peerUid.isNotEmpty()) putExtra("CHAT_UID", peerUid)
                    if (clean.isNotEmpty()) putExtra("CHAT_ID", clean)
                }
            }
            appCtx.startActivity(intent)
        }
    }

    @JavascriptInterface
    fun closeBubble() {
        postSafe("JS_closeBubble") {
            onCloseBubbleRequested()
        }
    }

    // =========================================================================
    // Google AdMob Bridge (Context, Interstitial Session End, Rewarded Unlock)
    // =========================================================================
    @JavascriptInterface
    fun setAdContext(screen: String?) {
        postSafe("JS_setAdContext") {
            AdManager.setAdContext(screen)
        }
    }

    @JavascriptInterface
    fun notifySessionCompleted() {
        notifySessionCompletedWithDuration(0L)
    }

    @JavascriptInterface
    fun notifySessionCompletedWithDuration(durationSec: Long) {
        postSafe("JS_notifySessionCompleted") {
            AdManager.onSessionCompleted(appCtx, durationSec)
        }
    }

    @JavascriptInterface
    fun showPrivacyOptionsForm() {
        postSafe("JS_showPrivacyOptions") {
            AdManager.showPrivacyOptionsForm(appCtx) { canReq ->
                onEvalJsRequested(
                    "if(typeof window.onNativePrivacyOptionsClosed === 'function'){ window.onNativePrivacyOptionsClosed($canReq); }"
                )
            }
        }
    }

    @JavascriptInterface
    fun requestUnlock(itemKey: String?) {
        postSafe("JS_requestUnlock") {
            AdManager.requestUnlock(
                fallbackContext = appCtx,
                rawItemKey = itemKey,
                onUnlockResult = { resolvedKey, justUnlocked, statusJson ->
                    val quotedKey = JSONObject.quote(resolvedKey)
                    val quotedJson = JSONObject.quote(statusJson)
                    onEvalJsRequested(
                        "if(typeof window.onNativeUnlockResult === 'function'){ window.onNativeUnlockResult($quotedKey, $justUnlocked, $quotedJson); }"
                    )
                    if (resolvedKey == com.example.ads.AdConfig.ITEM_PREMIUM_THEMES && justUnlocked) {
                        val remMins = AdPolicy.remainingRewardMinutes(appCtx)
                        onEvalJsRequested(
                            "if(typeof window.onNativeRewardEarned === 'function'){ window.onNativeRewardEarned($remMins); }"
                        )
                    }
                },
                onStatusMessage = { message, isError ->
                    val quoted = JSONObject.quote(message)
                    onEvalJsRequested(
                        "if(typeof window.onNativeAdStatusMessage === 'function'){ window.onNativeAdStatusMessage($quoted, $isError); }"
                    )
                    try {
                        Toast.makeText(appCtx, message, Toast.LENGTH_SHORT).show()
                    } catch (_: Throwable) {
                    }
                }
            )
        }
    }

    @JavascriptInterface
    fun isUnlocked(itemKey: String?): Boolean {
        return try {
            AdPolicy.isUnlocked(appCtx, itemKey)
        } catch (_: Throwable) {
            false
        }
    }

    @JavascriptInterface
    fun unlockStatusJson(): String {
        return try {
            AdPolicy.getUnlockStatusJson(appCtx, AdManager.rewardedReady.value, AdManager.currentScreen.value)
        } catch (_: Throwable) {
            "{}"
        }
    }

    @JavascriptInterface
    fun requestRewarded() {
        requestUnlock(com.example.ads.AdConfig.ITEM_PREMIUM_THEMES)
    }

    @JavascriptInterface
    fun isRewardActive(): Boolean {
        return try {
            AdPolicy.isRewardActive(appCtx)
        } catch (_: Throwable) {
            false
        }
    }

    @JavascriptInterface
    fun remainingRewardMinutes(): Int {
        return try {
            AdPolicy.remainingRewardMinutes(appCtx)
        } catch (_: Throwable) {
            0
        }
    }

    @JavascriptInterface
    fun isRewardedReady(): Boolean {
        return try {
            AdManager.rewardedReady.value
        } catch (_: Throwable) {
            false
        }
    }

    @JavascriptInterface
    fun isPrivacyOptionsRequired(): Boolean {
        return try {
            ConsentManager.isPrivacyOptionsRequired(appCtx)
        } catch (_: Throwable) {
            false
        }
    }

    private fun resolveActivity(ctx: Context?): android.app.Activity? {
        var cur = ctx
        while (cur is android.content.ContextWrapper) {
            if (cur is android.app.Activity) return cur
            cur = cur.baseContext
        }
        return null
    }

    @JavascriptInterface
    fun setSecureScreen(enabled: Boolean) {
        postSafe("JS_setSecureScreen") {
            val activity = resolveActivity(context) ?: return@postSafe
            val window = activity.window ?: return@postSafe
            if (enabled) {
                window.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
            } else {
                window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
            }
        }
    }
}
