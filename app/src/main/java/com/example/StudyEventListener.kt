package com.example

import android.content.Context
import android.util.Log
import com.google.firebase.firestore.DocumentChange
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.ListenerRegistration
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap

object StudyEventListener {
    private data class ChatFcmInfo(
        val handledAtMs: Long,
        val msgTs: Long,
        val preview: String
    )

    private var listenerRegistration: ListenerRegistration? = null
    private var chatListenerRegistration: ListenerRegistration? = null
    private val shownEventIds = Collections.synchronizedSet(mutableSetOf<String>())
    private val shownChatKeys = Collections.synchronizedSet(mutableSetOf<String>())
    private val lastChatFcmInfo = ConcurrentHashMap<String, ChatFcmInfo>()

    fun markEventHandled(eventId: String) {
        shownEventIds.add(eventId)
    }

    fun markChatNotifHandled(key: String) {
        shownChatKeys.add(key)
    }

    fun markChatNotifHandled(
        chatId: String,
        ts: Long,
        msgId: String? = null,
        preview: String? = null
    ) {
        if (chatId.isBlank()) return
        shownChatKeys.add("${chatId}_$ts")
        if (!msgId.isNullOrBlank()) {
            shownChatKeys.add("msg_$msgId")
        }
        lastChatFcmInfo[chatId] = ChatFcmInfo(
            handledAtMs = System.currentTimeMillis(),
            msgTs = ts,
            preview = preview ?: ""
        )
    }

    private fun readTimestampMillis(doc: com.google.firebase.firestore.DocumentSnapshot, field: String): Long {
        return try {
            val raw = doc.get(field) ?: return 0L
            when (raw) {
                is com.google.firebase.Timestamp -> raw.toDate().time
                is java.util.Date -> raw.time
                is Number -> {
                    val v = raw.toLong()
                    if (v in 1..999_999_999_999L) v * 1000L else v
                }
                else -> 0L
            }
        } catch (_: Throwable) {
            0L
        }
    }

    private fun readLongSafe(doc: com.google.firebase.firestore.DocumentSnapshot, field: String): Long {
        return try {
            (doc.get(field) as? Number)?.toLong() ?: 0L
        } catch (_: Throwable) {
            0L
        }
    }

    fun startListening(context: Context, currentUid: String) {
        stopListening()
        if (currentUid.isEmpty()) return

        try {
            StudyApplication.ensureFirebaseInitialized(context)
            if (com.google.firebase.FirebaseApp.getApps(context).isEmpty()) return
            val db = FirebaseFirestore.getInstance()
            val appCtx = context.applicationContext ?: context

            listenerRegistration = db.collection("friendTimerEvents")
                .whereArrayContains("friendUids", currentUid)
                .limit(20)
                .addSnapshotListener { snapshot, error ->
                    if (error != null) {
                        Log.w("StudyEventListener", "friendTimerEvents listener error", error)
                        return@addSnapshotListener
                    }
                    if (snapshot == null) return@addSnapshotListener
                    try {
                        val now = System.currentTimeMillis()
                        for (change in snapshot.documentChanges) {
                            if (change.type == DocumentChange.Type.ADDED) {
                                val doc = change.document
                                val docId = doc.id
                                if (!shownEventIds.add(docId)) continue

                                val fromUid = doc.getString("fromUid") ?: ""
                                if (fromUid == currentUid) continue

                                val createdAt = readTimestampMillis(doc, "createdAt")
                                if (createdAt > 0L && now - createdAt > 3 * 60 * 1000) continue

                                val bn = StudyNotificationHelper.isBn(appCtx)
                                val fromName = doc.getString("fromName") ?: if (bn) "বন্ধু" else "Friend"
                                val subject = doc.getString("subject") ?: "Study"
                                val durationSec = readLongSafe(doc, "durationSec")
                                val durationFormatted = StudyNotificationHelper.formatDuration(durationSec, bn)

                                val eventType = doc.getString("type") ?: "start"
                                if (StudyApplication.isMainActivityForeground) continue
                                if (eventType == "completion") {
                                    StudyNotificationHelper.showTimerCompleteNotification(
                                        appCtx,
                                        subject,
                                        fromName,
                                        durationFormatted
                                    )
                                } else {
                                    StudyNotificationHelper.showFriendStudyNotification(
                                        appCtx,
                                        fromName,
                                        subject,
                                        durationFormatted
                                    )
                                }
                            }
                        }
                    } catch (t: Throwable) {
                        CrashLogger.recordNonFatal(appCtx, "EventListenerTimer", t)
                    }
                }

            chatListenerRegistration = db.collection("chatMeta")
                .whereArrayContains("participants", currentUid)
                .addSnapshotListener { snapshot, error ->
                    if (error != null) {
                        Log.w("StudyEventListener", "chatMeta listener error", error)
                        return@addSnapshotListener
                    }
                    if (snapshot == null) return@addSnapshotListener
                    try {
                        val now = System.currentTimeMillis()
                        for (doc in snapshot.documents) {
                            val lastFrom = doc.getString("lastFrom") ?: continue
                            if (lastFrom == currentUid) continue
                            val lastTs = readTimestampMillis(doc, "lastTs")
                            if (lastTs <= 0L || now - lastTs > 3 * 60 * 1000) continue

                            val mutedList = doc.get("muted") as? List<*>
                            if (mutedList != null && mutedList.contains(currentUid)) continue

                            val unreadList = doc.get("unread") as? List<*>
                            if (unreadList != null && unreadList.contains(currentUid)) {
                                val key = "${doc.id}_$lastTs"
                                if (!shownChatKeys.add(key)) continue
                                val fcmInfo = lastChatFcmInfo[doc.id]
                                if (fcmInfo != null &&
                                    kotlin.math.abs(now - fcmInfo.handledAtMs) < 20_000L &&
                                    lastTs <= fcmInfo.msgTs + 15_000L
                                ) {
                                    continue
                                }
                                if (StudyApplication.isMainActivityForeground) continue

                                val bn = StudyNotificationHelper.isBn(appCtx)
                                val rawLastMsg = doc.getString("lastMessage")
                                val lastMsg = when (rawLastMsg) {
                                    "📷 ছবি", "📷 Photo" -> if (bn) "📷 ছবি পাঠিয়েছে" else "📷 Sent a photo"
                                    "🎤 ভয়েস মেসেজ", "🎤 Voice message" -> if (bn) "🎤 ভয়েস মেসেজ পাঠিয়েছে" else "🎤 Sent a voice message"
                                    null, "" -> if (bn) "নতুন মেসেজ পাঠিয়েছেন" else "Sent you a message"
                                    else -> rawLastMsg
                                }
                                val participants = doc.get("participants") as? List<*> ?: emptyList<Any>()
                                val senderUid = participants.firstOrNull { it != currentUid }?.toString() ?: lastFrom

                                db.collection("users").document(senderUid).get()
                                    .addOnSuccessListener { userDoc ->
                                        try {
                                            val senderName = userDoc.getString("name") ?: if (bn) "বন্ধু" else "Friend"
                                            val photo = userDoc.getString("photoData") ?: userDoc.getString("photoUrl")
                                            StudyNotificationHelper.showChatMessageNotification(
                                                context = appCtx,
                                                senderName = senderName,
                                                messageText = lastMsg,
                                                fromUid = senderUid,
                                                senderPhoto = photo,
                                                chatId = doc.id,
                                                timestamp = lastTs,
                                                messagePreview = lastMsg
                                            )
                                        } catch (t: Throwable) {
                                            CrashLogger.recordNonFatal(appCtx, "EventListenerUser", t)
                                        }
                                    }
                            }
                        }
                    } catch (t: Throwable) {
                        CrashLogger.recordNonFatal(appCtx, "EventListenerChat", t)
                    }
                }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(context, "EventListenerStart", t)
        }
    }

    fun stopListening() {
        try { listenerRegistration?.remove() } catch (_: Throwable) {}
        listenerRegistration = null
        try { chatListenerRegistration?.remove() } catch (_: Throwable) {}
        chatListenerRegistration = null
    }
}
