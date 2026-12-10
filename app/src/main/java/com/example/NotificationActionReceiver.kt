package com.example

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.RemoteInput
import androidx.core.os.UserManagerCompat
import com.google.firebase.FirebaseApp
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.SetOptions

class NotificationActionReceiver : BroadcastReceiver() {

    companion object {
        private const val TAG = "NotifActionReceiver"
        const val ACTION_REPLY = "com.example.NOTIF_ACTION_REPLY"
        const val ACTION_MARK_READ = "com.example.NOTIF_ACTION_MARK_READ"
        const val ACTION_TIMER_PAUSE = "com.example.NOTIF_ACTION_TIMER_PAUSE"
        const val ACTION_TIMER_RESUME = "com.example.NOTIF_ACTION_TIMER_RESUME"
        const val ACTION_TIMER_STOP = "com.example.NOTIF_ACTION_TIMER_STOP"
        const val ACTION_TIMER_SYNC = "com.example.TIMER_ACTION_SYNC"

        const val EXTRA_CHAT_ID = "extra_chat_id"
        const val EXTRA_TO_UID = "extra_to_uid"
        const val EXTRA_SENDER_NAME = "extra_sender_name"
        const val EXTRA_NOTIF_ID = "extra_notif_id"
    }

    override fun onReceive(context: Context?, intent: Intent?) {
        val ctx = context ?: return
        val act = intent?.action ?: return
        try {
            if (!UserManagerCompat.isUserUnlocked(ctx)) return
            when (act) {
                ACTION_REPLY -> handleDirectReply(ctx, intent)
                ACTION_MARK_READ -> handleMarkRead(ctx, intent)
                ACTION_TIMER_PAUSE -> {
                    StudyTimerService.pause(ctx, StudyTimerService.remainingSeconds)
                    ctx.sendBroadcast(Intent(ACTION_TIMER_SYNC).apply {
                        putExtra("ACTION", "pause")
                        putExtra("REMAIN_SEC", StudyTimerService.remainingSeconds)
                        setPackage(ctx.packageName)
                    })
                }
                ACTION_TIMER_RESUME -> {
                    val endAt = System.currentTimeMillis() + (StudyTimerService.remainingSeconds.coerceAtLeast(1) * 1000L)
                    StudyTimerService.resume(ctx, endAt)
                    ctx.sendBroadcast(Intent(ACTION_TIMER_SYNC).apply {
                        putExtra("ACTION", "resume")
                        putExtra("END_AT", endAt)
                        setPackage(ctx.packageName)
                    })
                }
                ACTION_TIMER_STOP -> {
                    StudyTimerService.stop(ctx)
                    ctx.sendBroadcast(Intent(ACTION_TIMER_SYNC).apply {
                        putExtra("ACTION", "stop")
                        setPackage(ctx.packageName)
                    })
                }
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(ctx, "NotifActionReceiver", t)
        }
    }

    private fun safeFinish(pendingResult: PendingResult) {
        try { pendingResult.finish() } catch (_: Throwable) {}
    }

    private fun handleDirectReply(context: Context, intent: Intent) {
        val remoteInput = RemoteInput.getResultsFromIntent(intent) ?: return
        val replyText = remoteInput.getCharSequence(StudyNotificationHelper.KEY_TEXT_REPLY)?.toString()?.trim()
        if (replyText.isNullOrEmpty()) return

        val chatId = intent.getStringExtra(EXTRA_CHAT_ID) ?: return
        val toUid = intent.getStringExtra(EXTRA_TO_UID) ?: return
        val bn = StudyNotificationHelper.isBn(context)
        val senderName = intent.getStringExtra(EXTRA_SENDER_NAME) ?: if (bn) "বন্ধু" else "Friend"
        val notifId = intent.getIntExtra(EXTRA_NOTIF_ID, 0)

        val prefs = context.getSharedPreferences(StudyNotificationHelper.PREFS_NAME, Context.MODE_PRIVATE)
        val currentUid = prefs.getString("current_uid", null) ?: return

        val pendingResult = goAsync()
        try {
            StudyApplication.ensureFirebaseInitialized(context)
            if (FirebaseApp.getApps(context).isEmpty()) {
                safeFinish(pendingResult)
                return
            }
            val db = FirebaseFirestore.getInstance()
            val serverTs = FieldValue.serverTimestamp()
            val preview = if (replyText.length > 60) replyText.take(57) + "…" else replyText

            val msgRef = db.collection("chatMeta").document(chatId).collection("messages").document()
            val metaRef = db.collection("chatMeta").document(chatId)

            val batch = db.batch()
            batch.set(
                msgRef,
                mapOf(
                    "from" to currentUid,
                    "to" to toUid,
                    "text" to replyText,
                    "ts" to serverTs
                )
            )
            val metaUpdates = hashMapOf<String, Any>(
                "participants" to listOf(currentUid, toUid),
                "lastMessage" to preview,
                "lastTs" to serverTs,
                "lastFrom" to currentUid,
                "unread" to FieldValue.arrayUnion(toUid),
                "unreadCount.$toUid" to FieldValue.increment(1),
                "unreadCount.$currentUid" to 0,
                "lastRead.$currentUid" to serverTs
            )
            batch.set(metaRef, metaUpdates, SetOptions.merge())
            batch.commit()
                .addOnSuccessListener {
                    try {
                        StudyNotificationHelper.appendSelfReplyToNotification(context, toUid, replyText)
                        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                        nm?.cancel(notifId)
                        StudyNotificationHelper.clearChatStack(toUid)
                    } catch (_: Throwable) {
                    } finally {
                        safeFinish(pendingResult)
                    }
                }
                .addOnFailureListener { err ->
                    Log.w(TAG, "Direct reply commit failed", err)
                    try {
                        StudyNotificationHelper.showGeneralNotification(
                            context,
                            if (bn) "উত্তর পাঠানো যায়নি" else "Reply failed",
                            if (bn) "$senderName-কে উত্তর পাঠাতে ইন্টারনেট চেক করুন।" else "Check your internet connection to reply to $senderName.",
                            "chat"
                        )
                    } catch (_: Throwable) {
                    } finally {
                        safeFinish(pendingResult)
                    }
                }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(context, "DirectReply", t)
            safeFinish(pendingResult)
        }
    }

    private fun handleMarkRead(context: Context, intent: Intent) {
        val chatId = intent.getStringExtra(EXTRA_CHAT_ID) ?: return
        val toUid = intent.getStringExtra(EXTRA_TO_UID) ?: ""
        val notifId = intent.getIntExtra(EXTRA_NOTIF_ID, 0)

        try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.cancel(notifId)
            if (toUid.isNotEmpty()) {
                StudyNotificationHelper.clearChatStack(toUid)
            }
        } catch (_: Throwable) {}

        val prefs = context.getSharedPreferences(StudyNotificationHelper.PREFS_NAME, Context.MODE_PRIVATE)
        val currentUid = prefs.getString("current_uid", null) ?: return

        val pendingResult = goAsync()
        try {
            StudyApplication.ensureFirebaseInitialized(context)
            if (FirebaseApp.getApps(context).isEmpty()) {
                safeFinish(pendingResult)
                return
            }
            val db = FirebaseFirestore.getInstance()
            val serverTs = FieldValue.serverTimestamp()
            db.collection("chatMeta").document(chatId)
                .set(
                    mapOf(
                        "unread" to FieldValue.arrayRemove(currentUid),
                        "unreadCount" to mapOf(currentUid to 0),
                        "lastRead" to mapOf(currentUid to serverTs)
                    ),
                    SetOptions.merge()
                )
                .addOnCompleteListener {
                    safeFinish(pendingResult)
                }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(context, "MarkRead", t)
            safeFinish(pendingResult)
        }
    }
}
