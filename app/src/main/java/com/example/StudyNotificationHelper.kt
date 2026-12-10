package com.example

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.Ringtone
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.util.Base64
import android.util.Log
import android.util.LruCache
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.core.os.UserManagerCompat
import com.google.android.gms.tasks.Tasks
import com.google.firebase.firestore.FirebaseFirestore
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.Calendar
import java.util.Collections
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

object StudyNotificationHelper {
    private const val TAG = "StudyNotifHelper"

    const val CHANNEL_CHAT_MESSAGES = "chat_messages"
    const val CHANNEL_CHAT_BUBBLES = "chat_bubbles"
    const val CHANNEL_STUDY_REMINDERS = "study_reminders"
    const val CHANNEL_STUDY_ACTIVITY = "study_activity"
    const val CHANNEL_FEED_UPDATES = "feed_updates"
    const val CHANNEL_TIMER_RUNNING = "timer_running"
    const val CHANNEL_TIMER_COMPLETE = "timer_complete"
    const val CHANNEL_GENERAL = "general"

    const val CHANNEL_INCOMING_CALLS = "incoming_calls"
    const val CHANNEL_MISSED_CALLS = "missed_calls"
    const val CHANNEL_ACTIVE_CALL = "active_call"

    const val KEY_TEXT_REPLY = "key_text_reply"
    const val ACTION_IN_APP_CHAT_PING = "com.example.IN_APP_CHAT_PING"
    const val ACTION_IN_APP_PUSH = "com.example.IN_APP_PUSH_NOTIFICATION"
    const val PREFS_NAME = "study_prefs"
    const val PREF_CHAT_HEADS_ENABLED = "chat_heads_enabled"

    private data class ChatBubbleEntry(
        val sender: String,
        val text: String,
        val timestamp: Long,
        val isSelf: Boolean = false
    )

    private val chatStacks = ConcurrentHashMap<String, MutableList<ChatBubbleEntry>>()
    private val chatNotifIds = ConcurrentHashMap<String, Int>()
    private val handledMsgIds = Collections.synchronizedSet(mutableSetOf<String>())
    private val avatarCache = object : LruCache<String, Bitmap>(24) {}
    private val ioExecutor = Executors.newCachedThreadPool()
    private val callScheduler = Executors.newSingleThreadScheduledExecutor()

    @Volatile
    private var activeRingingCallId: String? = null

    @Volatile
    private var activeRingingNotifId: Int = 0

    @Volatile
    private var activeMediaPlayer: MediaPlayer? = null

    @Volatile
    private var activeRingtone: Ringtone? = null

    @Volatile
    private var callTimeoutFuture: ScheduledFuture<*>? = null

    private val handledCallIds: MutableSet<String> = Collections.synchronizedSet(mutableSetOf())

    fun getAppLang(context: Context, overrideLang: String? = null): String {
        if (overrideLang == "en" || overrideLang == "bn") return overrideLang
        try {
            if (UserManagerCompat.isUserUnlocked(context)) {
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val saved = prefs.getString("app_language", "") ?: ""
                if (saved == "en" || saved == "bn") return saved
            }
        } catch (_: Throwable) {}
        return if (Locale.getDefault().language == "bn") "bn" else "en"
    }

    fun isBn(context: Context, overrideLang: String? = null): Boolean = getAppLang(context, overrideLang) == "bn"

    fun formatDuration(sec: Long, bn: Boolean): String {
        val total = sec.coerceAtLeast(0L)
        val h = total / 3600
        val m = (total % 3600) / 60
        if (!bn) {
            return when {
                h > 0 && m > 0 -> "${h}h ${m}m"
                h > 0 -> "${h}h"
                m > 0 -> "${m}m"
                else -> "${total}s"
            }
        }
        val bnDigits = mapOf('0' to '০', '1' to '১', '2' to '২', '3' to '৩', '4' to '৪', '5' to '৫', '6' to '৬', '7' to '৭', '8' to '৮', '9' to '৯')
        fun toBn(n: Long): String = n.toString().map { bnDigits[it] ?: it }.joinToString("")
        return when {
            h > 0 && m > 0 -> "${toBn(h)} ঘণ্টা ${toBn(m)} মিনিট"
            h > 0 -> "${toBn(h)} ঘণ্টা"
            m > 0 -> "${toBn(m)} মিনিট"
            else -> "${toBn(total)} সেকেন্ড"
        }
    }

    fun createNotificationChannels(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
                val defaultSound = try {
                    RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
                } catch (_: Throwable) { null }
                val audioAttr = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()

                val bn = isBn(context)

                val chatChannel = NotificationChannel(
                    CHANNEL_CHAT_MESSAGES,
                    if (bn) "চ্যাট মেসেজ (Chat)" else "Chat Messages",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = if (bn) "বন্ধুদের নতুন চ্যাট মেসেজ ও রিপ্লাই নোটিফিকেশন" else "Instant friend chat messages and replies"
                    enableLights(true)
                    lightColor = Color.parseColor("#1E88E5")
                    enableVibration(true)
                    vibrationPattern = longArrayOf(0, 180, 80, 180)
                    if (defaultSound != null) setSound(defaultSound, audioAttr)
                    setShowBadge(true)
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        setAllowBubbles(true)
                    }
                }

                val chatBubblesChannel = NotificationChannel(
                    CHANNEL_CHAT_BUBBLES,
                    if (bn) "চ্যাট হেড বাবল (Chat Heads)" else "Chat Heads (Bubbles)",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = if (bn) "ভাসমান চ্যাট বাবলের জন্য মেসেজ নোটিফিকেশন" else "Floating chat head bubbles for incoming messages"
                    enableLights(true)
                    lightColor = Color.parseColor("#1E88E5")
                    enableVibration(true)
                    vibrationPattern = longArrayOf(0, 180, 80, 180)
                    if (defaultSound != null) setSound(defaultSound, audioAttr)
                    setShowBadge(true)
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        setAllowBubbles(true)
                    }
                }

                val reminderChannel = NotificationChannel(
                    CHANNEL_STUDY_REMINDERS,
                    if (bn) "পড়ার রিমাইন্ডার ও স্ট্রিক" else "Study Reminders & Streaks",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = if (bn) "দৈনিক পড়তে বসার রিমাইন্ডার, স্ট্রিক ও লক্ষ্য সতর্কতা" else "Daily study reminders, streak alerts and goals"
                    enableLights(true)
                    lightColor = Color.parseColor("#FF9800")
                    enableVibration(true)
                    if (defaultSound != null) setSound(defaultSound, audioAttr)
                }

                val activityChannel = NotificationChannel(
                    CHANNEL_STUDY_ACTIVITY,
                    if (bn) "বন্ধুদের স্টাডি অ্যাক্টিভিটি" else "Friends Study Activity",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = if (bn) "বন্ধুরা পড়তে বসলে বা সেশন শেষ করলে নোটিফিকেশন" else "Alerts when friends start or complete study sessions"
                    enableLights(true)
                    lightColor = Color.parseColor("#1E88E5")
                    enableVibration(true)
                    if (defaultSound != null) setSound(defaultSound, audioAttr)
                }

                val feedChannel = NotificationChannel(
                    CHANNEL_FEED_UPDATES,
                    if (bn) "স্টাডি ফিড ও রিঅ্যাকশন (Feed)" else "Study Feed & Reactions",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = if (bn) "স্টাডি ফিডের রিঅ্যাকশন ও পড়ার আমন্ত্রণ" else "Study feed reactions and study invitations"
                    enableLights(true)
                    lightColor = Color.parseColor("#FF9800")
                    enableVibration(true)
                    if (defaultSound != null) setSound(defaultSound, audioAttr)
                }

                val timerRunningChannel = NotificationChannel(
                    CHANNEL_TIMER_RUNNING,
                    if (bn) "চলমান স্টাডি টাইমার" else "Active Study Timer",
                    NotificationManager.IMPORTANCE_LOW
                ).apply {
                    description = if (bn) "ফোকাস টাইমার চলার সময় স্থায়ী নোটিফিকেশন" else "Persistent countdown while focus timer is running"
                    setShowBadge(false)
                    enableVibration(false)
                    setSound(null, null)
                }

                val timerCompleteChannel = NotificationChannel(
                    CHANNEL_TIMER_COMPLETE,
                    if (bn) "সেশন সম্পন্ন (Timer Complete)" else "Session Completed",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = if (bn) "স্টাডি সেশন শেষ হলে সাউন্ড ও সাকসেস নোটিফিকেশন" else "Completion alert when a study timer ends"
                    enableLights(true)
                    lightColor = Color.parseColor("#4CAF50")
                    enableVibration(true)
                    vibrationPattern = longArrayOf(0, 300, 150, 300)
                    if (defaultSound != null) setSound(defaultSound, audioAttr)
                }

                val generalChannel = NotificationChannel(
                    CHANNEL_GENERAL,
                    if (bn) "সাধারণ নোটিফিকেশন (General)" else "General Notifications",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = if (bn) "চ্যালেঞ্জ, ফ্রেন্ড রিকোয়েস্ট ও অ্যাপ আপডেট" else "Challenges, friend requests, and updates"
                    enableLights(true)
                    lightColor = Color.parseColor("#1E88E5")
                }

                val ringtoneUri = try {
                    RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
                } catch (_: Throwable) { null }
                val ringtoneAudioAttr = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()

                val incomingCallChannel = NotificationChannel(
                    CHANNEL_INCOMING_CALLS,
                    if (bn) "ইনকামিং কল (Incoming Calls)" else "Incoming Calls",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = if (bn) "অডিও কলের রিংটোন ও ফুল-স্ক্রিন নোটিফিকেশন" else "Audio call ringtone and full-screen incoming alerts"
                    enableLights(true)
                    lightColor = Color.parseColor("#22C55E")
                    enableVibration(true)
                    vibrationPattern = longArrayOf(0, 750, 650, 750)
                    lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
                    if (ringtoneUri != null) setSound(ringtoneUri, ringtoneAudioAttr)
                }

                val missedCallChannel = NotificationChannel(
                    CHANNEL_MISSED_CALLS,
                    if (bn) "মিসড কল (Missed Calls)" else "Missed Calls",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = if (bn) "মিস হয়ে যাওয়া অডিও কলের সতর্কতা" else "Alerts for missed audio calls"
                    enableLights(true)
                    lightColor = Color.parseColor("#EF4444")
                    enableVibration(true)
                    if (defaultSound != null) setSound(defaultSound, audioAttr)
                }

                val activeCallChannel = NotificationChannel(
                    CHANNEL_ACTIVE_CALL,
                    if (bn) "চলমান অডিও কল" else "Ongoing Audio Call",
                    NotificationManager.IMPORTANCE_LOW
                ).apply {
                    description = if (bn) "কল চলাকালীন স্থায়ী স্ট্যাটাস নোটিফিকেশন" else "Persistent ongoing call status notification"
                    setShowBadge(false)
                    enableVibration(false)
                    setSound(null, null)
                }

                nm.createNotificationChannels(
                    listOf(
                        chatChannel,
                        chatBubblesChannel,
                        reminderChannel,
                        activityChannel,
                        feedChannel,
                        timerRunningChannel,
                        timerCompleteChannel,
                        generalChannel,
                        incomingCallChannel,
                        missedCallChannel,
                        activeCallChannel
                    )
                )
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(context, "CreateChannels", t)
            }
        }
    }

    fun hasNotificationPermission(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
        return try {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        } catch (_: Throwable) {
            false
        }
    }

    fun isInDndWindow(context: Context): Boolean {
        return try {
            if (!UserManagerCompat.isUserUnlocked(context)) return false
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            if (!prefs.getBoolean("dnd_enabled", false)) return false
            val start = prefs.getString("dnd_start", "23:00") ?: "23:00"
            val end = prefs.getString("dnd_end", "06:00") ?: "06:00"
            val startMin = parseHhMm(start, 23 * 60)
            val endMin = parseHhMm(end, 6 * 60)
            val cal = Calendar.getInstance()
            val nowMin = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE)
            if (startMin <= endMin) {
                nowMin in startMin until endMin
            } else {
                nowMin >= startMin || nowMin < endMin
            }
        } catch (_: Throwable) {
            false
        }
    }

    private fun parseHhMm(str: String, fallback: Int): Int {
        return try {
            val parts = str.split(":")
            val h = parts[0].toInt().coerceIn(0, 23)
            val m = parts[1].toInt().coerceIn(0, 59)
            h * 60 + m
        } catch (_: Exception) {
            fallback
        }
    }

    fun isTypeEnabled(context: Context, key: String): Boolean {
        return try {
            if (!UserManagerCompat.isUserUnlocked(context)) return true
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            prefs.getBoolean(key, true)
        } catch (_: Throwable) {
            true
        }
    }

    fun isChatHeadsEnabled(context: Context): Boolean {
        return try {
            if (!UserManagerCompat.isUserUnlocked(context)) return false
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getBoolean(PREF_CHAT_HEADS_ENABLED, false)
        } catch (_: Throwable) {
            false
        }
    }

    fun setChatHeadsEnabled(context: Context, enabled: Boolean) {
        try {
            if (!UserManagerCompat.isUserUnlocked(context)) return
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(PREF_CHAT_HEADS_ENABLED, enabled)
                .apply()
        } catch (_: Throwable) {}
    }

    fun areBubblesAllowed(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false
        return try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                ?: return false
            when {
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> {
                    when (nm.bubblePreference) {
                        NotificationManager.BUBBLE_PREFERENCE_ALL -> true
                        NotificationManager.BUBBLE_PREFERENCE_SELECTED -> {
                            val ch = nm.getNotificationChannel(CHANNEL_CHAT_BUBBLES)
                            ch == null || ch.canBubble()
                        }
                        else -> false
                    }
                }
                else -> {
                    @Suppress("DEPRECATION")
                    nm.areBubblesAllowed()
                }
            }
        } catch (_: Throwable) {
            false
        }
    }

    fun openBubbleSettings(context: Context) {
        val appCtx = context.applicationContext ?: context
        val intents = mutableListOf<Intent>()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            intents.add(
                Intent(Settings.ACTION_APP_NOTIFICATION_BUBBLE_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, appCtx.packageName)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
            )
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            intents.add(
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, appCtx.packageName)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
            )
        }
        intents.add(
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.parse("package:${appCtx.packageName}")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
        )
        for (intent in intents) {
            try {
                appCtx.startActivity(intent)
                return
            } catch (_: Throwable) {
            }
        }
    }

    fun dismissChatNotification(context: Context, chatIdOrUid: String?) {
        if (chatIdOrUid.isNullOrBlank()) return
        try {
            clearChatStack(chatIdOrUid)
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            chatNotifIds.remove(chatIdOrUid)?.let { nm.cancel(it) }
            nm.cancel(("chat_" + chatIdOrUid).hashCode())
            if (chatIdOrUid.contains("_")) {
                for (part in chatIdOrUid.split("_")) {
                    if (part.isNotBlank()) {
                        clearChatStack(part)
                        chatNotifIds.remove(part)?.let { nm.cancel(it) }
                        nm.cancel(("chat_" + part).hashCode())
                    }
                }
            }
        } catch (_: Throwable) {
        }
    }

    private fun trackMsgIdIfNew(msgId: String?): Boolean {
        if (msgId.isNullOrBlank()) return true
        synchronized(handledMsgIds) {
            if (handledMsgIds.contains(msgId)) return false
            if (handledMsgIds.size >= 200) {
                handledMsgIds.clear()
            }
            handledMsgIds.add(msgId)
            return true
        }
    }

    fun showChatMessageNotification(
        context: Context,
        senderName: String,
        messageText: String,
        fromUid: String,
        senderPhoto: String? = null,
        chatId: String? = null,
        timestamp: Long = System.currentTimeMillis(),
        isReply: Boolean = false,
        replyToUid: String? = null,
        langOverride: String? = null,
        messagePreview: String? = null,
        messageType: String? = null,
        msgId: String? = null
    ) {
        if (!isTypeEnabled(context, "notif_chat") || isInDndWindow(context)) return

        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val activeChatUid = prefs.getString("active_chat_uid", "") ?: ""

        // If this exact chat is open in foreground (MainActivity or BubbleActivity), suppress OS alert and ping
        if (StudyApplication.isAppInForeground && activeChatUid.isNotEmpty() && activeChatUid == fromUid) {
            context.sendBroadcast(Intent(ACTION_IN_APP_CHAT_PING).apply {
                putExtra("FROM_UID", fromUid)
                setPackage(context.packageName)
            })
            return
        }

        if (!hasNotificationPermission(context)) {
            Log.w(TAG, "POST_NOTIFICATIONS not granted; skipping chat notification")
            return
        }

        if (!trackMsgIdIfNew(msgId)) return

        val bn = isBn(context, langOverride)
        val currentUid = prefs.getString("current_uid", "") ?: ""
        val safeName = senderName.ifBlank { if (bn) "বন্ধু" else "Friend" }

        val resolvedChatId = chatId?.takeIf { it.isNotBlank() }
            ?: if (currentUid.isNotBlank() && fromUid.isNotBlank()) {
                listOf(currentUid, fromUid).sorted().joinToString("_")
            } else {
                fromUid
            }

        val effectiveMessage = messagePreview?.takeIf { it.isNotBlank() }
            ?: when (messageType) {
                "image" -> if (bn) "📷 ছবি পাঠিয়েছে" else "📷 Sent a photo"
                "audio", "voice" -> if (bn) "🎤 ভয়েস মেসেজ পাঠিয়েছে" else "🎤 Sent a voice message"
                else -> messageText
            }

        val repliedToSelf = isReply && (replyToUid.isNullOrEmpty() || replyToUid == currentUid)
        val displayMessage = if (repliedToSelf) {
            if (bn) "↩ আপনার মেসেজের রিপ্লাই দিয়েছে: $effectiveMessage" else "↩ Replied to your message: $effectiveMessage"
        } else {
            effectiveMessage
        }

        val stack = chatStacks.getOrPut(fromUid) { mutableListOf() }
        synchronized(stack) {
            val last = stack.lastOrNull()
            if (last == null || last.text != displayMessage || kotlin.math.abs(last.timestamp - timestamp) > 1500) {
                stack.add(ChatBubbleEntry(safeName, displayMessage, timestamp, false))
                if (stack.size > 6) stack.removeAt(0)
            }
        }

        val notifId = ("chat_" + resolvedChatId).hashCode()
        chatNotifIds[resolvedChatId] = notifId
        if (fromUid.isNotBlank()) {
            chatNotifIds[fromUid] = notifId
        }

        createNotificationChannels(context)

        val useBubble = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R &&
            !StudyApplication.isMainActivityForeground &&
            isChatHeadsEnabled(context) &&
            areBubblesAllowed(context)
        val channelId = if (useBubble) CHANNEL_CHAT_BUBBLES else CHANNEL_CHAT_MESSAGES

        val shortcutId = "chat_bubble_$resolvedChatId"
        val openIntent = Intent(context, MainActivity::class.java).apply {
            action = "com.example.OPEN_CHAT_$resolvedChatId"
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
            putExtra("OPEN_TARGET", "chat")
            putExtra("CHAT_UID", fromUid)
            putExtra("CHAT_ID", resolvedChatId)
        }
        val contentPi = PendingIntent.getActivity(
            context,
            notifId,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val remoteInput = RemoteInput.Builder(KEY_TEXT_REPLY)
            .setLabel(if (bn) "উত্তর লিখুন..." else "Write a reply...")
            .build()
        val replyIntent = Intent(context, NotificationActionReceiver::class.java).apply {
            action = NotificationActionReceiver.ACTION_REPLY
            putExtra(NotificationActionReceiver.EXTRA_CHAT_ID, resolvedChatId)
            putExtra(NotificationActionReceiver.EXTRA_TO_UID, fromUid)
            putExtra(NotificationActionReceiver.EXTRA_SENDER_NAME, safeName)
            putExtra(NotificationActionReceiver.EXTRA_NOTIF_ID, notifId)
        }
        val replyFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        val replyPi = PendingIntent.getBroadcast(context, notifId + 1, replyIntent, replyFlags)
        val replyAction = NotificationCompat.Action.Builder(
            android.R.drawable.ic_menu_send,
            if (bn) "উত্তর দিন" else "Reply",
            replyPi
        ).addRemoteInput(remoteInput).setAllowGeneratedReplies(true).build()

        val markReadIntent = Intent(context, NotificationActionReceiver::class.java).apply {
            action = NotificationActionReceiver.ACTION_MARK_READ
            putExtra(NotificationActionReceiver.EXTRA_CHAT_ID, resolvedChatId)
            putExtra(NotificationActionReceiver.EXTRA_TO_UID, fromUid)
            putExtra(NotificationActionReceiver.EXTRA_NOTIF_ID, notifId)
        }
        val markReadPi = PendingIntent.getBroadcast(
            context,
            notifId + 2,
            markReadIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val markReadAction = NotificationCompat.Action.Builder(
            android.R.drawable.checkbox_on_background,
            if (bn) "পড়া হয়েছে" else "Mark as read",
            markReadPi
        ).build()

        // 1. GUARANTEED IMMEDIATE NOTIFICATION (Posted synchronously while FCM WakeLock is held)
        var immediatePosted = false
        try {
            val cacheKey = "${fromUid}_${senderPhoto?.hashCode() ?: 0}"
            val initialAvatar = avatarCache.get(cacheKey) ?: createInitialsBitmap(safeName, 128)
            val iconCompat = IconCompat.createWithAdaptiveBitmap(initialAvatar)

            val mePerson = Person.Builder().setName(if (bn) "আপনি" else "You").build()
            val senderPerson = Person.Builder()
                .setName(safeName)
                .setIcon(iconCompat)
                .setKey(fromUid.ifBlank { resolvedChatId })
                .build()

            val style = NotificationCompat.MessagingStyle(mePerson)
                .setConversationTitle(safeName)
            synchronized(stack) {
                for (entry in stack) {
                    val p = if (entry.isSelf) mePerson else senderPerson
                    style.addMessage(entry.text, entry.timestamp, p)
                }
            }

            val stdBuilder = NotificationCompat.Builder(context, channelId)
                .setSmallIcon(R.drawable.img_study_timer_icon)
                .setLargeIcon(initialAvatar)
                .setContentTitle(safeName)
                .setContentText(displayMessage)
                .setStyle(style)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setContentIntent(contentPi)
                .addAction(replyAction)
                .addAction(markReadAction)
                .setColor(Color.parseColor("#1E88E5"))
                .setAutoCancel(true)

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                try {
                    stdBuilder.addPerson(senderPerson)
                    stdBuilder.setShortcutId(shortcutId)
                } catch (_: Throwable) {}
            }

            applySoundAndVibe(context, stdBuilder)

            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            if (nm != null) {
                nm.notify(notifId, stdBuilder.build())
                immediatePosted = true
                recordPushDisplayed(context, "chat_message", System.currentTimeMillis())
            }
        } catch (immediateErr: Throwable) {
            Log.e(TAG, "Immediate chat notification post failed", immediateErr)
            CrashLogger.recordNonFatal(context, "ImmediateChatNotif", immediateErr)
        }

        // 2. ENRICH WITH REMOTE AVATAR & BUBBLE METADATA IN BACKGROUND
        ioExecutor.execute {
            try {
                val fullAvatar = loadAvatarBitmap(context, safeName, fromUid, senderPhoto)
                val fullIconCompat = IconCompat.createWithAdaptiveBitmap(fullAvatar)

                val mePerson = Person.Builder().setName(if (bn) "আপনি" else "You").build()
                val senderPerson = Person.Builder()
                    .setName(safeName)
                    .setIcon(fullIconCompat)
                    .setKey(fromUid.ifBlank { resolvedChatId })
                    .build()

                val style = NotificationCompat.MessagingStyle(mePerson)
                    .setConversationTitle(safeName)
                synchronized(stack) {
                    for (entry in stack) {
                        val p = if (entry.isSelf) mePerson else senderPerson
                        style.addMessage(entry.text, entry.timestamp, p)
                    }
                }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    try {
                        val shortcutIntent = Intent(context, MainActivity::class.java).apply {
                            action = Intent.ACTION_VIEW
                            putExtra("OPEN_TARGET", "chat")
                            putExtra("CHAT_UID", fromUid)
                            putExtra("CHAT_ID", resolvedChatId)
                        }
                        val shortcut = ShortcutInfoCompat.Builder(context, shortcutId)
                            .setLongLived(true)
                            .setShortLabel(safeName)
                            .setIcon(fullIconCompat)
                            .setPerson(senderPerson)
                            .setCategories(setOf("android.shortcut.conversation"))
                            .setIntent(shortcutIntent)
                            .build()
                        ShortcutManagerCompat.pushDynamicShortcut(context, shortcut)
                    } catch (t: Throwable) {
                        Log.w(TAG, "Dynamic shortcut push failed: ${t.message}")
                    }
                }

                val builder = NotificationCompat.Builder(context, channelId)
                    .setSmallIcon(R.drawable.img_study_timer_icon)
                    .setLargeIcon(fullAvatar)
                    .setContentTitle(safeName)
                    .setContentText(displayMessage)
                    .setStyle(style)
                    .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setContentIntent(contentPi)
                    .addAction(replyAction)
                    .addAction(markReadAction)
                    .setColor(Color.parseColor("#1E88E5"))
                    .setAutoCancel(true)

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    builder.addPerson(senderPerson)
                    builder.setShortcutId(shortcutId)
                }

                if (useBubble) {
                    try {
                        val bubbleIntent = Intent(context, BubbleActivity::class.java).apply {
                            action = Intent.ACTION_VIEW
                            putExtra(BubbleActivity.EXTRA_CHAT_ID, resolvedChatId)
                            putExtra(BubbleActivity.EXTRA_PEER_UID, fromUid)
                            putExtra(BubbleActivity.EXTRA_SENDER_NAME, safeName)
                        }
                        val bubbleFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
                        } else {
                            PendingIntent.FLAG_UPDATE_CURRENT
                        }
                        val bubblePi = PendingIntent.getActivity(context, notifId + 10, bubbleIntent, bubbleFlags)
                        val bubbleMeta = NotificationCompat.BubbleMetadata.Builder(bubblePi, fullIconCompat)
                            .setDesiredHeight(550)
                            .setAutoExpandBubble(false)
                            .setSuppressNotification(false)
                            .build()
                        builder.setBubbleMetadata(bubbleMeta)
                        builder.setAutoCancel(false)
                    } catch (bubbleErr: Throwable) {
                        Log.w(TAG, "Bubble metadata attach failed: ${bubbleErr.message}")
                    }
                }

                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                if (nm != null) {
                    if (immediatePosted) {
                        builder.setOnlyAlertOnce(true)
                        builder.setSilent(true)
                    } else {
                        applySoundAndVibe(context, builder)
                    }
                    nm.notify(notifId, builder.build())
                }
            } catch (enrichErr: Throwable) {
                Log.w(TAG, "Background enrich failed: ${enrichErr.message}")
            }
        }
    }

    fun appendSelfReplyToNotification(context: Context, fromUid: String, replyText: String) {
        val bn = isBn(context)
        val stack = chatStacks[fromUid] ?: return
        synchronized(stack) {
            stack.add(ChatBubbleEntry(if (bn) "আপনি" else "You", replyText, System.currentTimeMillis(), true))
            if (stack.size > 6) stack.removeAt(0)
        }
    }

    fun clearChatStack(fromUid: String) {
        chatStacks.remove(fromUid)
    }

    fun showFriendStudyNotification(
        context: Context,
        studentName: String,
        subject: String,
        durationFormatted: String,
        notificationId: Int = (System.currentTimeMillis() % 100000).toInt(),
        langOverride: String? = null
    ) {
        if (!isTypeEnabled(context, "notif_friend") || isInDndWindow(context)) return
        if (!hasNotificationPermission(context)) return

        val bn = isBn(context, langOverride)
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
            putExtra("OPEN_TARGET", "dashboard")
        }
        val pendingIntent = PendingIntent.getActivity(
            context,
            notificationId,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val title = if (subject.isNotBlank()) {
            if (bn) "$studentName পড়তে বসেছে, তুমিও বসো! 📚" else "$studentName started studying, join in! 📚"
        } else {
            studentName
        }
        val content = if (subject.isNotBlank()) {
            if (bn) "$subject — $durationFormatted-এর সেশন চলছে" else "$subject — $durationFormatted session active"
        } else {
            durationFormatted
        }

        val builder = NotificationCompat.Builder(context, CHANNEL_STUDY_ACTIVITY)
            .setSmallIcon(R.drawable.img_study_timer_icon)
            .setContentTitle(title)
            .setContentText(content)
            .setStyle(NotificationCompat.BigTextStyle().bigText("$title\n$content"))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .setColor(Color.parseColor("#1E88E5"))

        try {
            applySoundAndVibe(context, builder)
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            manager?.notify(notificationId, builder.build())
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(context, "FriendStudyNotif", t)
        }
    }

    fun showTimerStartedNotification(
        context: Context,
        studentName: String,
        subject: String,
        durationFormatted: String,
        notificationId: Int = 1002
    ) {
        if (!isTypeEnabled(context, "notif_timer") || isInDndWindow(context)) return
        if (!hasNotificationPermission(context)) return

        val bn = isBn(context)
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
            putExtra("OPEN_TARGET", "timer")
        }
        val pendingIntent = PendingIntent.getActivity(
            context,
            notificationId,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val title = if (bn) "${studentName}-এর $subject স্টাডি টাইমার শুরু হয়েছে ⏱️" else "$subject study timer started ⏱️"
        val content = if (bn) "সময়কাল: $durationFormatted" else "Duration: $durationFormatted"

        val notification = NotificationCompat.Builder(context, CHANNEL_GENERAL)
            .setSmallIcon(R.drawable.img_study_timer_icon)
            .setContentTitle(title)
            .setContentText(content)
            .setStyle(NotificationCompat.BigTextStyle().bigText("$title\n$content"))
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .setColor(Color.parseColor("#1E88E5"))
            .build()

        try {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            manager?.notify(notificationId, notification)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(context, "TimerStartedNotif", t)
        }
    }

    fun showTimerCompleteNotification(
        context: Context,
        subject: String,
        studentName: String? = null,
        durationFormatted: String = "",
        langOverride: String? = null,
        openTarget: String = if (studentName != null) "feed" else "timer"
    ) {
        val prefKey = if (studentName != null) "notif_friend" else "notif_timer"
        if (!isTypeEnabled(context, prefKey) || (studentName != null && isInDndWindow(context))) return
        if (!hasNotificationPermission(context)) return

        val bn = isBn(context, langOverride)
        val who = studentName ?: if (bn) "আপনি" else "You"

        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
            putExtra("OPEN_TARGET", openTarget)
        }
        val nid = if (studentName != null) ("friend_complete_" + studentName + "_" + subject).hashCode() else 1001
        val pendingIntent = PendingIntent.getActivity(
            context,
            nid,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val text = if (durationFormatted.isNotEmpty()) {
            if (bn) "$who $subject-এর $durationFormatted-এর স্টাডি সেশন সফলভাবে শেষ করেছেন 🎉"
            else "$who completed a $durationFormatted study session on $subject 🎉"
        } else {
            if (bn) "আপনার $subject স্টাডি সেশন সফলভাবে সম্পন্ন হয়েছে 🎉"
            else "Your $subject study session is complete 🎉"
        }

        val builder = NotificationCompat.Builder(context, CHANNEL_TIMER_COMPLETE)
            .setSmallIcon(R.drawable.img_study_timer_icon)
            .setContentTitle(if (bn) "সেশন সম্পন্ন! দারুণ কাজ 🎉" else "Session Complete! Great Work 🎉")
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .setColor(Color.parseColor("#4CAF50"))

        try {
            applySoundAndVibe(context, builder)
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            manager?.notify(nid, builder.build())
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(context, "TimerCompleteNotif", t)
        }
    }

    fun showDailyStudyReminderNotification(context: Context, langOverride: String? = null) {
        if (!isTypeEnabled(context, "notif_reminder") || isInDndWindow(context)) return
        if (!hasNotificationPermission(context)) return

        val bn = isBn(context, langOverride)
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
            putExtra("OPEN_TARGET", "timer")
        }
        val pi = PendingIntent.getActivity(
            context,
            3001,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val title = if (bn) "পড়তে বসার সময় হয়েছে! 📚" else "Time to study! 📚"
        val body = if (bn) {
            "আজকের ফোকাস সেশন শুরু করে তোমার স্ট্রিক ও লক্ষ্য পূরণ করো।"
        } else {
            "Start today's focus session to keep your streak and reach your daily goal."
        }

        val builder = NotificationCompat.Builder(context, CHANNEL_STUDY_REMINDERS)
            .setSmallIcon(R.drawable.img_study_timer_icon)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .setColor(Color.parseColor("#FF9800"))

        try {
            applySoundAndVibe(context, builder)
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.notify(3001, builder.build())
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(context, "DailyReminderNotif", t)
        }
    }

    fun showStreakAtRiskNotification(context: Context, currentStreak: Int, langOverride: String? = null) {
        if (!isTypeEnabled(context, "notif_streak") || isInDndWindow(context)) return
        if (!hasNotificationPermission(context)) return

        val bn = isBn(context, langOverride)
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
            putExtra("OPEN_TARGET", "timer")
        }
        val pi = PendingIntent.getActivity(
            context,
            3002,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val title = if (currentStreak > 0) {
            if (bn) "🔥 তোমার $currentStreak দিনের স্ট্রিক ঝুঁকিতে!" else "🔥 Your $currentStreak-day streak is at risk!"
        } else {
            if (bn) "🔥 আজকের স্ট্রিক শুরু করো!" else "🔥 Start your study streak today!"
        }
        val body = if (bn) {
            "আজ এখনো কোনো স্টাডি সেশন সম্পন্ন হয়নি। অন্তত একটি সেশন শেষ করে স্ট্রিক ধরে রাখো!"
        } else {
            "No study session completed today yet. Complete one focus session to save your streak!"
        }

        val builder = NotificationCompat.Builder(context, CHANNEL_STUDY_REMINDERS)
            .setSmallIcon(R.drawable.img_study_timer_icon)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .setColor(Color.parseColor("#FF9800"))

        try {
            applySoundAndVibe(context, builder)
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.notify(3002, builder.build())
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(context, "StreakNotif", t)
        }
    }

    fun showGeneralNotification(
        context: Context,
        title: String,
        body: String,
        openTarget: String = "dashboard",
        notifId: Int = 4001,
        channelId: String = CHANNEL_GENERAL
    ) {
        if (isInDndWindow(context)) return
        if (!hasNotificationPermission(context)) return

        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
            putExtra("OPEN_TARGET", openTarget)
        }
        val pi = PendingIntent.getActivity(
            context,
            notifId,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val builder = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.img_study_timer_icon)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .setColor(Color.parseColor("#1E88E5"))

        try {
            applySoundAndVibe(context, builder)
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.notify(notifId, builder.build())
            recordPushDisplayed(context, "general", System.currentTimeMillis())
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(context, "GeneralNotif", t)
        }
    }

    fun showIncomingCallNotification(
        context: Context,
        callId: String,
        callerUid: String,
        callerName: String,
        callerPhoto: String? = null,
        langOverride: String? = null,
        callType: String = "audio"
    ) {
        if (callId.isBlank() || handledCallIds.contains(callId)) return
        val isVideo = callType == "video"
        val bn = isBn(context, langOverride)
        val notifId = ("call_$callId").hashCode()
        activeRingingCallId = callId
        activeRingingNotifId = notifId

        // Start looping ringtone & vibration + 30s timeout immediately
        startIncomingRingtoneAndVibe(context)
        scheduleCallTimeout(context.applicationContext, callId, callerUid, callerName, callerPhoto, notifId, langOverride, if (isVideo) "video" else "audio")

        if (!hasNotificationPermission(context)) return

        ioExecutor.execute {
            try {
                if (handledCallIds.contains(callId)) return@execute
                createNotificationChannels(context)

                val safeName = callerName.ifBlank { if (bn) "বন্ধু" else "Friend" }
                val avatarBitmap = loadCallerBitmap(context, safeName, callerUid, callerPhoto)
                val iconCompat = IconCompat.createWithBitmap(avatarBitmap)

                val callerPerson = Person.Builder()
                    .setName(safeName)
                    .setIcon(iconCompat)
                    .setKey(callerUid.ifBlank { callId })
                    .setImportant(true)
                    .build()

                // Accept PendingIntent MUST target MainActivity directly (Android 12+ trampoline rule)
                val acceptIntent = Intent(context, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_SINGLE_TOP or
                        Intent.FLAG_ACTIVITY_CLEAR_TOP
                    putExtra("OPEN_TARGET", "call")
                    putExtra("CALL_ID", callId)
                    putExtra("CALL_ACTION", "accept")
                    putExtra("CALL_TYPE", if (isVideo) "video" else "audio")
                    putExtra("CALL_MODE", if (isVideo) "video" else "audio")
                    putExtra("CALLER_UID", callerUid)
                    putExtra("CALLER_NAME", safeName)
                    if (!callerPhoto.isNullOrBlank()) putExtra("CALLER_PHOTO", callerPhoto)
                }
                val acceptPi = PendingIntent.getActivity(
                    context,
                    notifId + 1,
                    acceptIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )

                val declineIntent = Intent(context, CallActionReceiver::class.java).apply {
                    action = CallActionReceiver.ACTION_DECLINE
                    putExtra(CallActionReceiver.EXTRA_CALL_ID, callId)
                    putExtra(CallActionReceiver.EXTRA_CALLER_UID, callerUid)
                    putExtra(CallActionReceiver.EXTRA_NOTIF_ID, notifId)
                }
                val declinePi = PendingIntent.getBroadcast(
                    context,
                    notifId + 2,
                    declineIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )

                val fsiIntent = Intent(context, IncomingCallActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_SINGLE_TOP or
                        Intent.FLAG_ACTIVITY_NO_USER_ACTION
                    putExtra(CallActionReceiver.EXTRA_CALL_ID, callId)
                    putExtra(CallActionReceiver.EXTRA_CALLER_UID, callerUid)
                    putExtra(CallActionReceiver.EXTRA_CALLER_NAME, safeName)
                    if (!callerPhoto.isNullOrBlank()) putExtra(CallActionReceiver.EXTRA_CALLER_PHOTO, callerPhoto)
                    putExtra(CallActionReceiver.EXTRA_NOTIF_ID, notifId)
                    if (!langOverride.isNullOrBlank()) putExtra(CallActionReceiver.EXTRA_LANG, langOverride)
                    putExtra(CallActionReceiver.EXTRA_CALL_TYPE, if (isVideo) "video" else "audio")
                }
                val fsiPi = PendingIntent.getActivity(
                    context,
                    notifId + 3,
                    fsiIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )

                val callStyle = NotificationCompat.CallStyle.forIncomingCall(
                    callerPerson,
                    declinePi,
                    acceptPi
                )

                val incomingText = if (isVideo) {
                    if (bn) "ইনকামিং ভিডিও কল" else "Incoming video call"
                } else {
                    if (bn) "ইনকামিং অডিও কল" else "Incoming audio call"
                }

                val builder = NotificationCompat.Builder(context, CHANNEL_INCOMING_CALLS)
                    .setSmallIcon(R.drawable.img_study_timer_icon)
                    .setLargeIcon(avatarBitmap)
                    .setContentTitle(safeName)
                    .setContentText(incomingText)
                    .setStyle(callStyle)
                    .addPerson(callerPerson)
                    .setCategory(NotificationCompat.CATEGORY_CALL)
                    .setPriority(NotificationCompat.PRIORITY_MAX)
                    .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                    .setOngoing(true)
                    .setAutoCancel(false)
                    .setContentIntent(fsiPi)
                    .setFullScreenIntent(fsiPi, true)
                    .setTimeoutAfter(32_000L)
                    .setColor(Color.parseColor("#1565C0"))

                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                if (!handledCallIds.contains(callId)) {
                    nm?.notify(notifId, builder.build())
                }
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(context, "ShowIncomingCallNotif", t)
            }
        }
    }

    fun showMissedCallNotification(
        context: Context,
        callId: String,
        callerUid: String,
        callerName: String,
        callerPhoto: String? = null,
        langOverride: String? = null,
        callType: String = "audio"
    ) {
        if (!hasNotificationPermission(context)) return
        val isVideo = callType == "video"
        val bn = isBn(context, langOverride)
        val missedNotifId = ("missed_${callId.ifBlank { callerUid }}").hashCode()

        ioExecutor.execute {
            try {
                createNotificationChannels(context)
                val safeName = callerName.ifBlank { if (bn) "বন্ধু" else "Friend" }
                val avatarBitmap = loadCallerBitmap(context, safeName, callerUid, callerPhoto)

                val openChatIntent = Intent(context, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
                    putExtra("OPEN_TARGET", "chat")
                    if (callerUid.isNotBlank()) putExtra("CHAT_UID", callerUid)
                }
                val contentPi = PendingIntent.getActivity(
                    context,
                    missedNotifId,
                    openChatIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )

                val callbackIntent = Intent(context, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
                    putExtra("OPEN_TARGET", "call")
                    putExtra("CALL_ACTION", "callback")
                    putExtra("CALL_TYPE", if (isVideo) "video" else "audio")
                    putExtra("CALL_MODE", if (isVideo) "video" else "audio")
                    putExtra("CALLER_UID", callerUid)
                    putExtra("CALLER_NAME", safeName)
                }
                val callbackPi = PendingIntent.getActivity(
                    context,
                    missedNotifId + 1,
                    callbackIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )

                val title = if (isVideo) {
                    if (bn) "মিসড ভিডিও কল" else "Missed Video Call"
                } else {
                    if (bn) "মিসড কল" else "Missed Call"
                }
                val body = if (isVideo) {
                    if (bn) "$safeName আপনাকে ভিডিও কল করেছিলেন" else "Missed video call from $safeName"
                } else {
                    if (bn) "$safeName আপনাকে কল করেছিলেন" else "Missed call from $safeName"
                }

                val builder = NotificationCompat.Builder(context, CHANNEL_MISSED_CALLS)
                    .setSmallIcon(R.drawable.img_study_timer_icon)
                    .setLargeIcon(avatarBitmap)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setAutoCancel(true)
                    .setContentIntent(contentPi)
                    .addAction(
                        android.R.drawable.ic_menu_call,
                        if (bn) "কল ব্যাক" else "Call Back",
                        callbackPi
                    )
                    .addAction(
                        android.R.drawable.ic_menu_send,
                        if (bn) "মেসেজ" else "Message",
                        contentPi
                    )
                    .setColor(Color.parseColor("#EF4444"))

                applySoundAndVibe(context, builder)
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                nm?.notify(missedNotifId, builder.build())
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(context, "ShowMissedCallNotif", t)
            }
        }
    }

    fun isCallStillRinging(context: Context, callId: String): Boolean {
        if (callId.isBlank()) return false
        return activeRingingCallId == callId && !handledCallIds.contains(callId)
    }

    fun markCallAnswered(context: Context, callId: String, notifId: Int = 0) {
        if (callId.isNotBlank()) markCallHandledId(callId)
        cancelIncomingCallNotification(context, callId, notifId)
    }

    fun markCallDeclined(context: Context, callId: String, notifId: Int = 0) {
        if (callId.isNotBlank()) markCallHandledId(callId)
        cancelIncomingCallNotification(context, callId, notifId)
    }

    fun cancelIncomingCallNotification(context: Context, callId: String = "", notifId: Int = 0) {
        try {
            if (callId.isNotBlank()) markCallHandledId(callId)
            cancelScheduledTimeout()
            stopIncomingRingtoneAndVibe(context)

            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            val resolvedId = when {
                notifId != 0 -> notifId
                callId.isNotBlank() -> ("call_$callId").hashCode()
                activeRingingNotifId != 0 -> activeRingingNotifId
                else -> 0
            }
            if (resolvedId != 0) nm?.cancel(resolvedId)
            if (callId.isBlank() || callId == activeRingingCallId) {
                activeRingingCallId = null
                activeRingingNotifId = 0
            }
        } catch (_: Throwable) {
        }
    }

    private fun markCallHandledId(callId: String) {
        synchronized(handledCallIds) {
            if (handledCallIds.size > 40) handledCallIds.clear()
            handledCallIds.add(callId)
        }
    }

    private fun scheduleCallTimeout(
        appCtx: Context,
        callId: String,
        callerUid: String,
        callerName: String,
        callerPhoto: String?,
        notifId: Int,
        langOverride: String?,
        callType: String = "audio"
    ) {
        cancelScheduledTimeout()
        try {
            callTimeoutFuture = callScheduler.schedule({
                try {
                    if (isCallStillRinging(appCtx, callId)) {
                        appCtx.sendBroadcast(Intent(appCtx, CallActionReceiver::class.java).apply {
                            action = CallActionReceiver.ACTION_TIMEOUT
                            putExtra(CallActionReceiver.EXTRA_CALL_ID, callId)
                            putExtra(CallActionReceiver.EXTRA_CALLER_UID, callerUid)
                            putExtra(CallActionReceiver.EXTRA_CALLER_NAME, callerName)
                            if (!callerPhoto.isNullOrBlank()) {
                                putExtra(CallActionReceiver.EXTRA_CALLER_PHOTO, callerPhoto)
                            }
                            putExtra(CallActionReceiver.EXTRA_NOTIF_ID, notifId)
                            if (!langOverride.isNullOrBlank()) {
                                putExtra(CallActionReceiver.EXTRA_LANG, langOverride)
                            }
                            putExtra(CallActionReceiver.EXTRA_CALL_TYPE, callType)
                        })
                    }
                } catch (_: Throwable) {
                }
            }, 30, TimeUnit.SECONDS)
        } catch (_: Throwable) {
        }
    }

    private fun cancelScheduledTimeout() {
        try {
            callTimeoutFuture?.cancel(false)
            callTimeoutFuture = null
        } catch (_: Throwable) {
        }
    }

    fun startIncomingRingtoneAndVibe(context: Context) {
        val appCtx = context.applicationContext ?: context
        stopIncomingRingtoneAndVibe(appCtx)
        if (isInDndWindow(appCtx)) return

        try {
            val prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val soundPref = prefs.getBoolean("notif_sound", true)
            val vibePref = prefs.getBoolean("notif_vibrate", true)
            val am = appCtx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            val ringerMode = try { am?.ringerMode ?: AudioManager.RINGER_MODE_NORMAL } catch (_: Throwable) { AudioManager.RINGER_MODE_NORMAL }

            if (soundPref && ringerMode == AudioManager.RINGER_MODE_NORMAL) {
                val uri = try { RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE) } catch (_: Throwable) { null }
                if (uri != null) {
                    var started = false
                    try {
                        val mp = MediaPlayer().apply {
                            setAudioAttributes(
                                AudioAttributes.Builder()
                                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                                    .build()
                            )
                            setDataSource(appCtx, uri)
                            isLooping = true
                            prepare()
                            start()
                        }
                        activeMediaPlayer = mp
                        started = true
                    } catch (_: Throwable) {
                    }
                    if (!started) {
                        try {
                            val rt = RingtoneManager.getRingtone(appCtx, uri)
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                                rt?.isLooping = true
                            }
                            rt?.play()
                            activeRingtone = rt
                        } catch (_: Throwable) {
                        }
                    }
                }
            }

            if (vibePref && ringerMode != AudioManager.RINGER_MODE_SILENT) {
                val pattern = longArrayOf(0, 800, 650)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    val vm = appCtx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                    vm?.defaultVibrator?.vibrate(VibrationEffect.createWaveform(pattern, 0))
                } else {
                    @Suppress("DEPRECATION")
                    val v = appCtx.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        v?.vibrate(VibrationEffect.createWaveform(pattern, 0))
                    } else {
                        @Suppress("DEPRECATION")
                        v?.vibrate(pattern, 0)
                    }
                }
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(appCtx, "StartIncomingRingtone", t)
        }
    }

    fun stopIncomingRingtoneAndVibe(context: Context? = null) {
        try {
            activeMediaPlayer?.let { mp ->
                try { if (mp.isPlaying) mp.stop() } catch (_: Throwable) {}
                try { mp.release() } catch (_: Throwable) {}
            }
            activeMediaPlayer = null
        } catch (_: Throwable) {
        }
        try {
            activeRingtone?.stop()
            activeRingtone = null
        } catch (_: Throwable) {
        }
        if (context != null) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    val vm = context.applicationContext.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                    vm?.defaultVibrator?.cancel()
                } else {
                    @Suppress("DEPRECATION")
                    val v = context.applicationContext.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                    v?.cancel()
                }
            } catch (_: Throwable) {
            }
        }
    }

    private fun applySoundAndVibe(context: Context, builder: NotificationCompat.Builder) {
        try {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val sound = prefs.getBoolean("notif_sound", true)
            val vibrate = prefs.getBoolean("notif_vibrate", true)
            if (!sound) {
                builder.setSilent(true)
            } else {
                val uri = try { RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION) } catch (_: Throwable) { null }
                if (uri != null) builder.setSound(uri)
            }
            if (vibrate && sound) {
                builder.setVibrate(longArrayOf(0, 180, 90, 180))
            } else if (!vibrate) {
                builder.setVibrate(longArrayOf(0))
            }
        } catch (_: Throwable) {
        }
    }

    internal fun loadCallerBitmap(context: Context, name: String, uid: String, photoRef: String?): Bitmap {
        return loadAvatarBitmap(context, name, uid, photoRef)
    }

    private fun calculateInSampleSize(options: BitmapFactory.Options, reqWidth: Int, reqHeight: Int): Int {
        val height = options.outHeight
        val width = options.outWidth
        var inSampleSize = 1
        if (height > reqHeight || width > reqWidth) {
            val halfHeight = height / 2
            val halfWidth = width / 2
            while (halfHeight / inSampleSize >= reqHeight && halfWidth / inSampleSize >= reqWidth) {
                inSampleSize *= 2
            }
        }
        return inSampleSize.coerceAtLeast(1)
    }

    private fun decodeSampledBytes(bytes: ByteArray, reqSize: Int = 192): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        val decodeOpts = BitmapFactory.Options().apply {
            inSampleSize = calculateInSampleSize(bounds, reqSize, reqSize)
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts)
    }

    private fun loadAvatarBitmap(context: Context, name: String, uid: String, photoRef: String?): Bitmap {
        var resolvedRef = photoRef
        if (resolvedRef.isNullOrBlank() && uid.isNotBlank()) {
            try {
                StudyApplication.ensureFirebaseInitialized(context)
                val snap = Tasks.await(
                    FirebaseFirestore.getInstance().collection("users").document(uid).get(),
                    2,
                    TimeUnit.SECONDS
                )
                if (snap.exists()) {
                    resolvedRef = snap.getString("photoData") ?: snap.getString("photoUrl")
                }
            } catch (_: Exception) {
            }
        }

        val cacheKey = "${uid}_${resolvedRef?.hashCode() ?: 0}"
        avatarCache.get(cacheKey)?.let { return it }

        var decoded: Bitmap? = null
        if (!resolvedRef.isNullOrBlank()) {
            try {
                decoded = if (resolvedRef.startsWith("data:image")) {
                    val base64Part = resolvedRef.substringAfter("base64,", "")
                    if (base64Part.isNotEmpty() && base64Part.length <= 1_400_000) {
                        val bytes = Base64.decode(base64Part, Base64.DEFAULT)
                        decodeSampledBytes(bytes, 192)
                    } else null
                } else if (resolvedRef.startsWith("http://") || resolvedRef.startsWith("https://")) {
                    var conn: HttpURLConnection? = null
                    try {
                        conn = (URL(resolvedRef).openConnection() as HttpURLConnection).apply {
                            connectTimeout = 2500
                            readTimeout = 2500
                            doInput = true
                        }
                        conn.connect()
                        if (conn.responseCode in 200..299) {
                            val baos = ByteArrayOutputStream()
                            val buf = ByteArray(8192)
                            var total = 0
                            conn.inputStream.use { inp ->
                                while (true) {
                                    val n = inp.read(buf)
                                    if (n <= 0) break
                                    total += n
                                    if (total > 1_048_576) break
                                    baos.write(buf, 0, n)
                                }
                            }
                            if (total in 1..1_048_576) decodeSampledBytes(baos.toByteArray(), 192) else null
                        } else {
                            null
                        }
                    } finally {
                        try { conn?.disconnect() } catch (_: Throwable) {}
                    }
                } else null
            } catch (_: Exception) {
                decoded = null
            }
        }

        val finalBmp = if (decoded != null) {
            toCircleBitmap(decoded, 128)
        } else {
            createInitialsBitmap(name, 128)
        }
        avatarCache.put(cacheKey, finalBmp)
        return finalBmp
    }

    private fun toCircleBitmap(src: Bitmap, size: Int): Bitmap {
        val scaled = Bitmap.createScaledBitmap(src, size, size, true)
        val output = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(output)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        val rect = Rect(0, 0, size, size)
        canvas.drawARGB(0, 0, 0, 0)
        canvas.drawCircle(size / 2f, size / 2f, size / 2f, paint)
        paint.xfermode = android.graphics.PorterDuffXfermode(android.graphics.PorterDuff.Mode.SRC_IN)
        canvas.drawBitmap(scaled, rect, rect, paint)
        return output
    }

    private fun createInitialsBitmap(name: String, size: Int): Bitmap {
        val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#1E88E5")
        }
        canvas.drawCircle(size / 2f, size / 2f, size / 2f, bgPaint)

        val parts = name.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
        val initials = when {
            parts.size >= 2 -> "${parts.first().first()}${parts.last().first()}".uppercase()
            parts.isNotEmpty() -> parts.first().take(1).uppercase()
            else -> "?"
        }
        val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = size * 0.44f
            textAlign = Paint.Align.CENTER
            isFakeBoldText = true
        }
        val yPos = size / 2f - (textPaint.descent() + textPaint.ascent()) / 2f
        canvas.drawText(initials, size / 2f, yPos, textPaint)
        return bmp
    }

    fun recordPushReceived(context: Context, type: String, timestamp: Long) {
        try {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
                .putLong("last_push_received_ts", timestamp)
                .putString("last_push_received_type", type)
                .apply()
        } catch (_: Throwable) {}
    }

    fun recordPushDisplayed(context: Context, type: String, timestamp: Long) {
        try {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
                .putLong("last_push_displayed_ts", timestamp)
                .putString("last_push_displayed_type", type)
                .apply()
        } catch (_: Throwable) {}
    }

    fun getChannelImportance(context: Context, channelId: String): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return "ACTIVE"
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return "UNKNOWN"
        val ch = nm.getNotificationChannel(channelId) ?: return "MISSING"
        return when (ch.importance) {
            NotificationManager.IMPORTANCE_NONE -> "NONE"
            NotificationManager.IMPORTANCE_MIN -> "MIN"
            NotificationManager.IMPORTANCE_LOW -> "LOW"
            NotificationManager.IMPORTANCE_DEFAULT -> "DEFAULT"
            NotificationManager.IMPORTANCE_HIGH, NotificationManager.IMPORTANCE_MAX -> "HIGH"
            else -> "UNKNOWN"
        }
    }

    fun isChannelSoundEnabled(context: Context, channelId: String): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return true
        val ch = nm.getNotificationChannel(channelId) ?: return false
        return ch.sound != null && ch.importance >= NotificationManager.IMPORTANCE_DEFAULT
    }
}
