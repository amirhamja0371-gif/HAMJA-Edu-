package com.example

import android.util.Log
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.SetOptions
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

class StudyFirebaseMessagingService : FirebaseMessagingService() {

    companion object {
        private const val TAG = "StudyFCM"
        const val ACTION_FCM_TOKEN_REFRESHED = "com.example.FCM_TOKEN_REFRESHED"
    }

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        try {
            Log.d(TAG, "New FCM token received (len=${token.length})")
            saveTokenToPreferences(token)
            try {
                sendBroadcast(android.content.Intent(ACTION_FCM_TOKEN_REFRESHED).apply {
                    putExtra("FCM_TOKEN", token)
                    setPackage(packageName)
                })
            } catch (_: Throwable) {
            }
            val uid = getSharedPreferences(StudyNotificationHelper.PREFS_NAME, MODE_PRIVATE)
                .getString("current_uid", null)
            if (!uid.isNullOrEmpty()) {
                StudyApplication.ensureFirebaseInitialized(this)
                if (com.google.firebase.FirebaseApp.getApps(this).isNotEmpty()) {
                    val nativeUid = try {
                        com.google.firebase.auth.FirebaseAuth.getInstance().currentUser?.uid
                    } catch (_: Throwable) {
                        null
                    }
                    if (nativeUid == uid) {
                        FirebaseFirestore.getInstance().collection("users").document(uid)
                            .set(
                                mapOf(
                                    "fcmTokens" to FieldValue.arrayUnion(token),
                                    "fcmTokenUpdatedAt" to System.currentTimeMillis()
                                ),
                                SetOptions.merge()
                            )
                            .addOnFailureListener { e ->
                                Log.w(TAG, "onNewToken Firestore sync failed: ${e.message}")
                            }
                    } else {
                        Log.d(TAG, "Deferred Firestore token sync to WebView auth session")
                    }
                }
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "FcmNewToken", t)
        }
    }

    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        super.onMessageReceived(remoteMessage)
        try {
            StudyApplication.ensureFirebaseInitialized(this)
            val data = remoteMessage.data
            val type = data["type"] ?: ""
            val msgId = data["msgId"] ?: data["messageId"]
            StudyNotificationHelper.recordPushReceived(this, type, System.currentTimeMillis())
            val lang = data["recipientLang"]
            val bn = StudyNotificationHelper.isBn(this, lang)
            Log.d(TAG, "FCM received type=$type lang=$lang keys=${data.keys}")

        // Mark duplicate-suppression caches BEFORE checking foreground/background
        if (type == "chat_message") {
            val chatId = data["chatId"]
            val ts = data["ts"]?.toLongOrNull() ?: System.currentTimeMillis()
            val preview = data["messagePreview"]?.takeIf { it.isNotBlank() } ?: data["text"] ?: ""
            if (!chatId.isNullOrBlank()) {
                StudyEventListener.markChatNotifHandled(chatId, ts, msgId, preview)
            }
        } else if (type == "friend_timer_started" || type == "friend_timer_complete") {
            val eventId = data["eventId"]
            if (!eventId.isNullOrBlank()) StudyEventListener.markEventHandled(eventId)
        }

        // Dedicated handling for call signaling pushes before generic foreground suppression
        if (type == "call_cancel") {
            val callId = data["callId"] ?: ""
            val callerUid = data["callerUid"] ?: data["callerId"] ?: data["fromUid"] ?: ""
            val callerName = data["callerName"] ?: if (bn) "বন্ধু" else "Friend"
            val callerPhoto = data["callerPhoto"]
            val reason = data["reason"] ?: "missed"
            val callType = if (data["callType"] == "video") "video" else "audio"

            StudyNotificationHelper.cancelIncomingCallNotification(this, callId)
            sendBroadcast(android.content.Intent(CallActionReceiver.ACTION_CALL_CANCEL).apply {
                putExtra(CallActionReceiver.EXTRA_CALL_ID, callId)
                setPackage(packageName)
            })

            if (StudyApplication.isAppInForeground) {
                val payloadObj = org.json.JSONObject()
                for ((k, v) in data) payloadObj.put(k, v)
                sendBroadcast(android.content.Intent(StudyNotificationHelper.ACTION_IN_APP_PUSH).apply {
                    putExtra("PAYLOAD_JSON", payloadObj.toString())
                    setPackage(packageName)
                })
            } else if (reason != "accepted_elsewhere" && reason != "declined") {
                StudyNotificationHelper.showMissedCallNotification(
                    context = this,
                    callId = callId,
                    callerUid = callerUid,
                    callerName = callerName,
                    callerPhoto = callerPhoto,
                    langOverride = lang,
                    callType = callType
                )
            }
            return
        }

        if (type == "incoming_call" || type == "call") {
            val callId = data["callId"] ?: ""
            val callerUid = data["callerUid"] ?: data["callerId"] ?: data["fromUid"] ?: ""
            val callerName = data["callerName"] ?: data["senderName"] ?: if (bn) "বন্ধু" else "Friend"
            val callerPhoto = data["callerPhoto"] ?: data["senderPhoto"]
            val callType = if (data["callType"] == "video") "video" else "audio"

            val km = getSystemService(KEYGUARD_SERVICE) as? android.app.KeyguardManager
            val pm = getSystemService(POWER_SERVICE) as? android.os.PowerManager
            val isLocked = try { km?.isKeyguardLocked == true } catch (_: Throwable) { false }
            val isInteractive = try { pm?.isInteractive != false } catch (_: Throwable) { true }

            if (!StudyApplication.isAppInForeground || isLocked || !isInteractive) {
                StudyNotificationHelper.showIncomingCallNotification(
                    context = this,
                    callId = callId,
                    callerUid = callerUid,
                    callerName = callerName,
                    callerPhoto = callerPhoto,
                    langOverride = lang,
                    callType = callType
                )
                return
            }
            // App is open and device is unlocked: fall through to ACTION_IN_APP_PUSH -> WebView call overlay
        }

        // Suppress OS system notifications when MainActivity is active in foreground;
        // if another chat is open in a Bubble while MainActivity is backgrounded, still allow bubbles/notifications for new chats
        val fromUidTop = data["fromUid"]?.takeIf { it.isNotBlank() } ?: data["senderUid"] ?: ""
        if (type == "chat_message" && StudyApplication.isAppInForeground) {
            val prefs = getSharedPreferences(StudyNotificationHelper.PREFS_NAME, MODE_PRIVATE)
            val activeChatUid = prefs.getString("active_chat_uid", "") ?: ""
            if (activeChatUid.isNotEmpty() && activeChatUid == fromUidTop) {
                sendBroadcast(android.content.Intent(StudyNotificationHelper.ACTION_IN_APP_CHAT_PING).apply {
                    putExtra("FROM_UID", fromUidTop)
                    setPackage(packageName)
                })
                return
            }
        }

        if (StudyApplication.isMainActivityForeground) {
            val payloadObj = org.json.JSONObject()
            for ((k, v) in data) {
                payloadObj.put(k, v)
            }
            if (!payloadObj.has("title") && remoteMessage.notification?.title != null) {
                payloadObj.put("title", remoteMessage.notification?.title)
            }
            if (!payloadObj.has("body") && remoteMessage.notification?.body != null) {
                payloadObj.put("body", remoteMessage.notification?.body)
            }
            // Synthesize fallback title/body for in-app toast if Worker sent structured fields
            if (!payloadObj.has("title") || payloadObj.optString("title").isBlank()) {
                val synthesizedTitle = when (type) {
                    "chat_message" -> data["senderName"] ?: if (bn) "বন্ধু" else "Friend"
                    "friend_timer_started" -> data["fromName"] ?: data["studentName"] ?: if (bn) "বন্ধু" else "Friend"
                    "friend_timer_complete", "timer_complete" -> if (bn) "সেশন সম্পন্ন!" else "Session Complete!"
                    "friend_request" -> if (bn) "নতুন ফ্রেন্ড রিকোয়েস্ট" else "New Friend Request"
                    "friend_accept" -> if (bn) "ফ্রেন্ড রিকোয়েস্ট গৃহীত" else "Friend Request Accepted"
                    else -> remoteMessage.notification?.title ?: "Hamja Edu"
                }
                payloadObj.put("title", synthesizedTitle)
            }
            if (!payloadObj.has("body") || payloadObj.optString("body").isBlank()) {
                val synthesizedBody = when (type) {
                    "chat_message" -> data["messagePreview"]?.takeIf { it.isNotBlank() } ?: data["text"] ?: if (bn) "নতুন মেসেজ পাঠিয়েছেন" else "Sent a message"
                    "friend_timer_started" -> {
                        val subj = data["subject"] ?: "Study"
                        if (bn) "$subj পড়তে বসেছে" else "Started studying $subj"
                    }
                    "friend_timer_complete" -> {
                        val name = data["fromName"] ?: data["studentName"] ?: if (bn) "বন্ধু" else "Friend"
                        val subj = data["subject"] ?: "Study"
                        if (bn) "$name $subj সেশন শেষ করেছে" else "$name completed $subj"
                    }
                    "timer_complete" -> {
                        val subj = data["subject"] ?: "Study"
                        if (bn) "$subj স্টাডি সেশন সম্পন্ন হয়েছে 🎉" else "$subj study session completed 🎉"
                    }
                    else -> remoteMessage.notification?.body ?: ""
                }
                payloadObj.put("body", synthesizedBody)
            }

            sendBroadcast(android.content.Intent(StudyNotificationHelper.ACTION_IN_APP_PUSH).apply {
                putExtra("PAYLOAD_JSON", payloadObj.toString())
                setPackage(packageName)
            })
            return
        }

        when (type) {
            "chat_message" -> {
                val fromUid = data["fromUid"]?.takeIf { it.isNotBlank() } ?: data["senderUid"] ?: ""
                val senderName = data["senderName"] ?: if (bn) "বন্ধু" else "Friend"
                val text = data["text"] ?: if (bn) "নতুন মেসেজ পাঠিয়েছেন" else "Sent a message"
                val preview = data["messagePreview"]?.takeIf { it.isNotBlank() } ?: text
                val msgType = data["messageType"] ?: data["msgType"]
                val senderPhoto = data["senderPhoto"]
                val chatId = data["chatId"]
                val ts = data["ts"]?.toLongOrNull() ?: System.currentTimeMillis()
                val isReply = data["isReply"] == "true"
                val replyToUid = data["replyToUid"]

                StudyNotificationHelper.showChatMessageNotification(
                    context = this,
                    senderName = senderName,
                    messageText = text,
                    fromUid = fromUid,
                    senderPhoto = senderPhoto,
                    chatId = chatId,
                    timestamp = ts,
                    isReply = isReply,
                    replyToUid = replyToUid,
                    langOverride = lang,
                    messagePreview = preview,
                    messageType = msgType,
                    msgId = msgId
                )
            }
            "timer_complete" -> {
                val subject = data["subject"] ?: "Study"
                val durationSec = data["durationSec"]?.toLongOrNull() ?: 0L
                val durationFormatted = data["duration"]?.takeIf { it.isNotBlank() }
                    ?: StudyNotificationHelper.formatDuration(durationSec, bn)
                StudyNotificationHelper.showTimerCompleteNotification(
                    context = this,
                    subject = subject,
                    studentName = null,
                    durationFormatted = durationFormatted,
                    langOverride = lang,
                    openTarget = data["openTarget"] ?: "timer"
                )
            }
            "friend_timer_started" -> {
                val studentName = data["fromName"] ?: data["studentName"] ?: if (bn) "বন্ধু" else "Friend"
                val subject = data["subject"] ?: "Study"
                val durationSec = data["durationSec"]?.toLongOrNull() ?: 0L
                val durationFormatted = data["duration"]?.takeIf { it.isNotBlank() }
                    ?: StudyNotificationHelper.formatDuration(durationSec, bn)
                StudyNotificationHelper.showFriendStudyNotification(
                    context = this,
                    studentName = studentName,
                    subject = subject,
                    durationFormatted = durationFormatted,
                    langOverride = lang
                )
            }
            "friend_timer_complete" -> {
                val studentName = data["fromName"] ?: data["studentName"] ?: if (bn) "বন্ধু" else "Friend"
                val subject = data["subject"] ?: "Study"
                val durationSec = data["durationSec"]?.toLongOrNull() ?: 0L
                val durationFormatted = data["duration"]?.takeIf { it.isNotBlank() }
                    ?: StudyNotificationHelper.formatDuration(durationSec, bn)
                StudyNotificationHelper.showTimerCompleteNotification(
                    context = this,
                    subject = subject,
                    studentName = studentName,
                    durationFormatted = durationFormatted,
                    langOverride = lang,
                    openTarget = data["openTarget"] ?: "feed"
                )
            }
            "feed_reaction", "feed_nudge" -> {
                if (!StudyNotificationHelper.isTypeEnabled(this, "notif_feed")) return
                val title = data["title"] ?: if (bn) "স্টাডি ফিড আপডেট" else "Study Feed Update"
                val body = data["body"] ?: ""
                val target = data["openTarget"] ?: "feed"
                val nid = ((data["fromUid"] ?: "") + type).hashCode()
                StudyNotificationHelper.showGeneralNotification(
                    context = this,
                    title = title,
                    body = body,
                    openTarget = target,
                    notifId = nid,
                    channelId = StudyNotificationHelper.CHANNEL_FEED_UPDATES
                )
            }
            "friend_request" -> {
                if (!StudyNotificationHelper.isTypeEnabled(this, "notif_friend_request")) return
                val title = data["title"] ?: if (bn) "নতুন ফ্রেন্ড রিকোয়েস্ট 🤝" else "New Friend Request 🤝"
                val body = data["body"] ?: ""
                val target = data["openTarget"] ?: "requests"
                val nid = ("req_" + (data["fromUid"] ?: "")).hashCode()
                StudyNotificationHelper.showGeneralNotification(this, title, body, target, nid)
            }
            "friend_accept" -> {
                if (!StudyNotificationHelper.isTypeEnabled(this, "notif_friend_request")) return
                val title = data["title"] ?: if (bn) "ফ্রেন্ড রিকোয়েস্ট গৃহীত ✅" else "Friend Request Accepted ✅"
                val body = data["body"] ?: ""
                val target = data["openTarget"] ?: "friends"
                val nid = ("acc_" + (data["fromUid"] ?: "")).hashCode()
                StudyNotificationHelper.showGeneralNotification(this, title, body, target, nid)
            }
            "study_reminder" -> {
                StudyNotificationHelper.showDailyStudyReminderNotification(this, lang)
            }
            "streak_warning" -> {
                val streak = data["streak"]?.toIntOrNull() ?: 0
                StudyNotificationHelper.showStreakAtRiskNotification(this, streak, lang)
            }
            "challenge_complete", "general", "test" -> {
                val title = data["title"] ?: remoteMessage.notification?.title ?: "Hamja Edu"
                val body = data["body"] ?: remoteMessage.notification?.body ?: ""
                val target = data["openTarget"] ?: "dashboard"
                val nid = (title + body).hashCode()
                StudyNotificationHelper.showGeneralNotification(this, title, body, target, nid)
            }
            else -> {
                val title = data["title"] ?: remoteMessage.notification?.title
                val body = data["body"] ?: remoteMessage.notification?.body ?: ""
                if (!title.isNullOrBlank()) {
                    StudyNotificationHelper.showGeneralNotification(
                        this,
                        title,
                        body,
                        data["openTarget"] ?: "dashboard"
                    )
                }
            }
        }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "FcmOnMessage", t)
        }
    }

    private fun saveTokenToPreferences(token: String) {
        try {
            getSharedPreferences(StudyNotificationHelper.PREFS_NAME, MODE_PRIVATE).edit()
                .putString("fcm_token", token)
                .apply()
        } catch (_: Throwable) {
        }
    }
}
