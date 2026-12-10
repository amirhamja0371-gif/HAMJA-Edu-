package com.example

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

class StudyTimerService : Service() {

    companion object {
        const val ACTION_START = "com.example.ACTION_START"
        const val ACTION_PAUSE = "com.example.ACTION_PAUSE"
        const val ACTION_RESUME = "com.example.ACTION_RESUME"
        const val ACTION_STOP = "com.example.ACTION_STOP"
        const val ACTION_ADD_TIME = "com.example.ACTION_ADD_TIME"

        const val EXTRA_SUBJECT = "EXTRA_SUBJECT"
        const val EXTRA_TOTAL_SEC = "EXTRA_TOTAL_SEC"
        const val EXTRA_REMAIN_SEC = "EXTRA_REMAIN_SEC"
        const val EXTRA_END_AT = "EXTRA_END_AT"

        const val NOTIFICATION_ID = 2001

        @Volatile
        var isRunning = false
            private set

        @Volatile
        var isPausedState = false
            private set

        @Volatile
        var currentSubject: String = "Study"
            private set

        @Volatile
        var remainingSeconds: Long = 0
            private set

        fun start(context: Context, subject: String, totalSec: Long, endAt: Long) {
            val intent = Intent(context, StudyTimerService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_SUBJECT, subject)
                putExtra(EXTRA_TOTAL_SEC, totalSec)
                putExtra(EXTRA_END_AT, endAt)
            }
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (e: IllegalStateException) {
                CrashLogger.recordNonFatal(context, "TimerServiceStartIllegalState", e)
            } catch (e: SecurityException) {
                CrashLogger.recordNonFatal(context, "TimerServiceStartSecurity", e)
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(context, "TimerServiceStart", t)
            }
        }

        fun pause(context: Context, remainSec: Long) {
            if (!isRunning) return
            val intent = Intent(context, StudyTimerService::class.java).apply {
                action = ACTION_PAUSE
                putExtra(EXTRA_REMAIN_SEC, remainSec)
            }
            try {
                context.startService(intent)
            } catch (e: IllegalStateException) {
                CrashLogger.recordNonFatal(context, "TimerServicePauseIllegalState", e)
            } catch (e: SecurityException) {
                CrashLogger.recordNonFatal(context, "TimerServicePauseSecurity", e)
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(context, "TimerServicePause", t)
            }
        }

        fun resume(context: Context, endAt: Long) {
            val intent = Intent(context, StudyTimerService::class.java).apply {
                action = ACTION_RESUME
                putExtra(EXTRA_END_AT, endAt)
            }
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !isRunning) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (e: IllegalStateException) {
                CrashLogger.recordNonFatal(context, "TimerServiceResumeIllegalState", e)
            } catch (e: SecurityException) {
                CrashLogger.recordNonFatal(context, "TimerServiceResumeSecurity", e)
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(context, "TimerServiceResume", t)
            }
        }

        fun updateTotalAndEndAt(context: Context, totalSec: Long, endAt: Long) {
            if (!isRunning) return
            val intent = Intent(context, StudyTimerService::class.java).apply {
                action = ACTION_ADD_TIME
                putExtra(EXTRA_TOTAL_SEC, totalSec)
                putExtra(EXTRA_END_AT, endAt)
            }
            try {
                context.startService(intent)
            } catch (e: IllegalStateException) {
                CrashLogger.recordNonFatal(context, "TimerServiceAddTimeIllegalState", e)
            } catch (e: SecurityException) {
                CrashLogger.recordNonFatal(context, "TimerServiceAddTimeSecurity", e)
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(context, "TimerServiceAddTime", t)
            }
        }

        fun stop(context: Context) {
            if (!isRunning) {
                try {
                    (context.applicationContext ?: context)
                        .getSharedPreferences(StudyNotificationHelper.PREFS_NAME, Context.MODE_PRIVATE)
                        .edit()
                        .putBoolean("native_timer_active", false)
                        .putBoolean("native_timer_paused", false)
                        .apply()
                } catch (_: Throwable) {}
                try {
                    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                    nm?.cancel(NOTIFICATION_ID)
                } catch (_: Throwable) {}
                return
            }
            val intent = Intent(context, StudyTimerService::class.java).apply {
                action = ACTION_STOP
            }
            try {
                context.startService(intent)
            } catch (_: Throwable) {
                // Service may not be running
            }
        }
    }

    private var endAtMillis: Long = 0
    private var totalSec: Long = 0
    private var subject: String = "Study"
    private var isPaused = false
    private var wakeLock: PowerManager.WakeLock? = null

    private val handler = Handler(Looper.getMainLooper())
    private val tickRunnable = object : Runnable {
        override fun run() {
            if (!isRunning || isPaused) return

            val now = System.currentTimeMillis()
            val remainMillis = endAtMillis - now
            val remainSec = ((remainMillis + 999L) / 1000L).coerceAtLeast(0)
            remainingSeconds = remainSec

            if (remainSec <= 0) {
                onTimerFinished()
            } else {
                updateNotification(remainSec, paused = false)
                handler.postDelayed(this, 1000)
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        try {
            StudyNotificationHelper.createNotificationChannels(this)
            val powerManager = getSystemService(Context.POWER_SERVICE) as? PowerManager
            wakeLock = powerManager?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "StudyTimer::WakeLock")
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "TimerServiceCreate", t)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            when (intent?.action) {
                ACTION_START -> {
                    subject = intent.getStringExtra(EXTRA_SUBJECT) ?: "Study"
                    totalSec = intent.getLongExtra(EXTRA_TOTAL_SEC, 2700L).coerceAtLeast(1L)
                    endAtMillis = intent.getLongExtra(EXTRA_END_AT, System.currentTimeMillis() + totalSec * 1000L)
                    currentSubject = subject
                    isPaused = false
                    isPausedState = false
                    isRunning = true
                    remainingSeconds = ((endAtMillis - System.currentTimeMillis() + 999L) / 1000L).coerceAtLeast(0)

                    persistState()
                    startInForeground()
                    handler.removeCallbacks(tickRunnable)
                    handler.post(tickRunnable)
                    acquireWakeLock()
                }
                ACTION_PAUSE -> {
                    val remain = intent.getLongExtra(EXTRA_REMAIN_SEC, remainingSeconds).coerceAtLeast(0)
                    isPaused = true
                    isPausedState = true
                    remainingSeconds = remain
                    persistState()
                    handler.removeCallbacks(tickRunnable)
                    updateNotification(remain, paused = true)
                    releaseWakeLock()
                }
                ACTION_RESUME -> {
                    endAtMillis = intent.getLongExtra(EXTRA_END_AT, System.currentTimeMillis() + remainingSeconds * 1000L)
                    isPaused = false
                    isPausedState = false
                    isRunning = true
                    remainingSeconds = ((endAtMillis - System.currentTimeMillis() + 999L) / 1000L).coerceAtLeast(0)
                    persistState()
                    startInForeground()
                    handler.removeCallbacks(tickRunnable)
                    handler.post(tickRunnable)
                    acquireWakeLock()
                }
                ACTION_ADD_TIME -> {
                    totalSec = intent.getLongExtra(EXTRA_TOTAL_SEC, totalSec).coerceAtLeast(1L)
                    endAtMillis = intent.getLongExtra(EXTRA_END_AT, endAtMillis)
                    if (!isPaused) {
                        remainingSeconds = ((endAtMillis - System.currentTimeMillis() + 999L) / 1000L).coerceAtLeast(0)
                    }
                    persistState()
                    updateNotification(remainingSeconds, paused = isPaused)
                }
                ACTION_STOP -> {
                    stopForegroundTimer()
                }
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "TimerServiceCmd", t)
        }
        return START_STICKY
    }

    private fun startInForeground() {
        try {
            val notification = buildTimerNotification(remainingSeconds, isPaused)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                ServiceCompat.startForeground(
                    this,
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "TimerStartForeground", t)
            stopSelf()
        }
    }

    private fun updateNotification(remainSec: Long, paused: Boolean) {
        try {
            val notification = buildTimerNotification(remainSec, paused)
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            manager?.notify(NOTIFICATION_ID, notification)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "TimerUpdateNotif", t)
        }
    }

    private fun buildTimerNotification(remainSec: Long, paused: Boolean): Notification {
        val hours = remainSec / 3600
        val minutes = (remainSec % 3600) / 60
        val seconds = remainSec % 60
        val timeString = if (hours > 0) {
            String.format("%d:%02d:%02d", hours, minutes, seconds)
        } else {
            String.format("%02d:%02d", minutes, seconds)
        }

        val intent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra("OPEN_TARGET", "timer")
        }
        val pendingIntent = PendingIntent.getActivity(
            this,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val pauseOrResumeIntent = Intent(this, NotificationActionReceiver::class.java).apply {
            action = if (paused) {
                NotificationActionReceiver.ACTION_TIMER_RESUME
            } else {
                NotificationActionReceiver.ACTION_TIMER_PAUSE
            }
        }
        val pauseOrResumePi = PendingIntent.getBroadcast(
            this,
            2002,
            pauseOrResumeIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val stopIntent = Intent(this, NotificationActionReceiver::class.java).apply {
            action = NotificationActionReceiver.ACTION_TIMER_STOP
        }
        val stopPi = PendingIntent.getBroadcast(
            this,
            2003,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val bn = StudyNotificationHelper.isBn(this)
        val title = "📚 $subject"
        val statusText = if (paused) {
            if (bn) "বিরতিতে ($timeString বাকি)" else "Paused ($timeString left)"
        } else {
            if (bn) "চলমান • $timeString বাকি" else "Running • $timeString left"
        }
        val elapsed = (totalSec - remainSec).coerceIn(0L, totalSec.coerceAtLeast(1L)).toInt()

        return NotificationCompat.Builder(this, StudyNotificationHelper.CHANNEL_TIMER_RUNNING)
            .setSmallIcon(R.drawable.img_study_timer_icon)
            .setContentTitle(title)
            .setContentText(statusText)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setProgress(totalSec.coerceAtLeast(1L).toInt(), elapsed, false)
            .setContentIntent(pendingIntent)
            .addAction(
                if (paused) android.R.drawable.ic_media_play else android.R.drawable.ic_media_pause,
                if (paused) {
                    if (bn) "চালু করুন" else "Resume"
                } else {
                    if (bn) "বিরতি" else "Pause"
                },
                pauseOrResumePi
            )
            .addAction(
                android.R.drawable.ic_menu_close_clear_cancel,
                if (bn) "বন্ধ করুন" else "Stop",
                stopPi
            )
            .setColor(Color.parseColor("#1E88E5"))
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    private fun onTimerFinished() {
        val finishedSubject = subject
        val finishedDuration = totalSec
        stopForegroundTimer()
        val bn = StudyNotificationHelper.isBn(this)
        StudyNotificationHelper.showTimerCompleteNotification(
            this,
            finishedSubject,
            durationFormatted = StudyNotificationHelper.formatDuration(finishedDuration, bn)
        )

        sendBroadcast(Intent("com.example.TIMER_COMPLETED").apply {
            putExtra("SUBJECT", finishedSubject)
            putExtra("DURATION_SEC", finishedDuration)
            setPackage(packageName)
        })
    }

    private fun stopForegroundTimer() {
        isRunning = false
        isPaused = false
        isPausedState = false
        remainingSeconds = 0
        handler.removeCallbacks(tickRunnable)
        releaseWakeLock()
        clearPersistedState()
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        } catch (_: Throwable) {
        }
        try { stopSelf() } catch (_: Throwable) {}
    }

    private fun persistState() {
        try {
            getSharedPreferences(StudyNotificationHelper.PREFS_NAME, MODE_PRIVATE).edit()
                .putBoolean("native_timer_active", isRunning)
                .putBoolean("native_timer_paused", isPaused)
                .putString("native_timer_subject", subject)
                .putLong("native_timer_total_sec", totalSec)
                .putLong("native_timer_remain_sec", remainingSeconds)
                .putLong("native_timer_end_at", endAtMillis)
                .apply()
        } catch (_: Throwable) {
        }
    }

    private fun clearPersistedState() {
        try {
            getSharedPreferences(StudyNotificationHelper.PREFS_NAME, MODE_PRIVATE).edit()
                .putBoolean("native_timer_active", false)
                .putBoolean("native_timer_paused", false)
                .apply()
        } catch (_: Throwable) {
        }
    }

    private fun acquireWakeLock() {
        try {
            if (wakeLock?.isHeld == false) {
                wakeLock?.acquire(4 * 3600 * 1000L)
            }
        } catch (e: Exception) {
            e.printStackTrace()
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        } catch (e: Exception) {
            e.printStackTrace()
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        isRunning = false
        isPausedState = false
        handler.removeCallbacks(tickRunnable)
        releaseWakeLock()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
