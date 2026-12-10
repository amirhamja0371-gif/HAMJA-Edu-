package com.example

import android.Manifest
import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

class CallForegroundService : Service() {

    companion object {
        const val ACTION_START = "com.example.CALL_SERVICE_START"
        const val ACTION_STOP = "com.example.CALL_SERVICE_STOP"
        const val EXTRA_PEER_NAME = "extra_peer_name"
        const val EXTRA_START_TIME = "extra_start_time"
        const val EXTRA_WITH_VIDEO = "extra_with_video"
        const val NOTIFICATION_ID = 2009

        @Volatile
        var isRunning: Boolean = false
            private set

        @JvmOverloads
        fun start(context: Context, peerName: String, withVideo: Boolean = false) {
            try {
                val intent = Intent(context, CallForegroundService::class.java).apply {
                    action = ACTION_START
                    putExtra(EXTRA_PEER_NAME, peerName)
                    putExtra(EXTRA_START_TIME, System.currentTimeMillis())
                    putExtra(EXTRA_WITH_VIDEO, withVideo)
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(context, "CallFgServiceStart", t)
            }
        }

        fun stop(context: Context) {
            try {
                context.stopService(Intent(context, CallForegroundService::class.java))
            } catch (_: Throwable) {
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        try {
            StudyNotificationHelper.createNotificationChannels(this)
        } catch (_: Throwable) {
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            when (intent?.action) {
                ACTION_STOP -> {
                    stopCallForeground()
                    return START_NOT_STICKY
                }
                else -> {
                    val peerName = intent?.getStringExtra(EXTRA_PEER_NAME)?.takeIf { it.isNotBlank() }
                        ?: if (StudyNotificationHelper.isBn(this)) "বন্ধু" else "Friend"
                    val startMs = intent?.getLongExtra(EXTRA_START_TIME, System.currentTimeMillis())
                        ?: System.currentTimeMillis()
                    val withVideo = intent?.getBooleanExtra(EXTRA_WITH_VIDEO, false) ?: false
                    startInForeground(peerName, startMs, withVideo)
                }
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "CallFgServiceCmd", t)
            stopCallForeground()
        }
        return START_NOT_STICKY
    }

    private fun startInForeground(peerName: String, startMs: Long, withVideo: Boolean) {
        val notification = buildOngoingNotification(peerName, startMs, withVideo)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val hasMic = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.RECORD_AUDIO
            ) == PackageManager.PERMISSION_GRANTED
            if (!hasMic) {
                CrashLogger.recordNonFatal(
                    this,
                    "CallFgServiceNoMic",
                    SecurityException("RECORD_AUDIO not granted for microphone foreground service")
                )
                stopSelf()
                return
            }
            val hasCam = withVideo && ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.CAMERA
            ) == PackageManager.PERMISSION_GRANTED
            val fgsTypes = if (hasCam) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
            } else {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            }
            try {
                ServiceCompat.startForeground(
                    this,
                    NOTIFICATION_ID,
                    notification,
                    fgsTypes
                )
            } catch (se: SecurityException) {
                CrashLogger.recordNonFatal(this, "CallFgServiceTypeFallback", se)
                ServiceCompat.startForeground(
                    this,
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                )
            }
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        isRunning = true
    }

    private fun buildOngoingNotification(peerName: String, startMs: Long, withVideo: Boolean): Notification {
        val bn = StudyNotificationHelper.isBn(this)
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra("OPEN_TARGET", "call")
            putExtra("CALL_ACTION", "expand")
        }
        val contentPi = PendingIntent.getActivity(
            this,
            NOTIFICATION_ID,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val endIntent = Intent(this, CallActionReceiver::class.java).apply {
            action = CallActionReceiver.ACTION_END_ACTIVE_CALL
        }
        val endPi = PendingIntent.getBroadcast(
            this,
            NOTIFICATION_ID + 1,
            endIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val title = if (withVideo) {
            if (bn) "ভিডিও কল চলছে • $peerName" else "Video call in progress • $peerName"
        } else {
            if (bn) "কল চলছে • $peerName" else "Call in progress • $peerName"
        }
        val body = if (withVideo) {
            if (bn) "ভিডিও কল স্ক্রিনে ফিরতে ট্যাপ করুন" else "Tap to return to video call"
        } else {
            if (bn) "কল স্ক্রিনে ফিরতে ট্যাপ করুন" else "Tap to return to call"
        }
        val endLabel = if (bn) "শেষ করুন" else "End"

        return NotificationCompat.Builder(this, StudyNotificationHelper.CHANNEL_ACTIVE_CALL)
            .setSmallIcon(R.drawable.img_study_timer_icon)
            .setContentTitle(title)
            .setContentText(body)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setUsesChronometer(true)
            .setWhen(startMs)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(contentPi)
            .addAction(
                android.R.drawable.ic_menu_close_clear_cancel,
                endLabel,
                endPi
            )
            .setColor(Color.parseColor("#16A34A"))
            .build()
    }

    private fun stopCallForeground() {
        isRunning = false
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        } catch (_: Throwable) {
        }
        try {
            stopSelf()
        } catch (_: Throwable) {
        }
    }

    override fun onDestroy() {
        isRunning = false
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
