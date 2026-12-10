package com.example

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.os.UserManagerCompat
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.concurrent.TimeUnit

object StudyReminderScheduler {
    private const val REQ_DAILY_REMINDER = 5001
    private const val REQ_STREAK_WARNING = 5002
    private const val WORK_REMINDER_BACKUP = "study_daily_reminder_backup"

    fun scheduleDailyReminder(context: Context, enabled: Boolean, hour: Int, minute: Int) {
        try {
            if (!UserManagerCompat.isUserUnlocked(context)) return
            val prefs = context.getSharedPreferences(StudyNotificationHelper.PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit()
                .putBoolean("daily_reminder_enabled", enabled)
                .putInt("daily_reminder_hour", hour.coerceIn(0, 23))
                .putInt("daily_reminder_minute", minute.coerceIn(0, 59))
                .apply()

            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
            val intent = Intent(context, StudyReminderReceiver::class.java).apply {
                action = StudyReminderReceiver.ACTION_DAILY_REMINDER
            }
            val pi = PendingIntent.getBroadcast(
                context,
                REQ_DAILY_REMINDER,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            try { alarmManager?.cancel(pi) } catch (_: Throwable) {}

            if (!enabled) {
                try {
                    WorkManager.getInstance(context).cancelUniqueWork(WORK_REMINDER_BACKUP)
                } catch (_: Throwable) {}
                return
            }

            val now = Calendar.getInstance()
            val target = Calendar.getInstance().apply {
                set(Calendar.HOUR_OF_DAY, hour.coerceIn(0, 23))
                set(Calendar.MINUTE, minute.coerceIn(0, 59))
                set(Calendar.SECOND, 0)
                set(Calendar.MILLISECOND, 0)
                if (timeInMillis <= now.timeInMillis + 5000) {
                    add(Calendar.DAY_OF_YEAR, 1)
                }
            }

            if (alarmManager != null) {
                scheduleAllowWhileIdle(alarmManager, target.timeInMillis, pi)
            }
            scheduleStreakCheck(context)
            scheduleWorkManagerBackup(context, hour, minute)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(context, "ScheduleDailyReminder", t)
        }
    }

    fun scheduleStreakCheck(context: Context) {
        try {
            if (!UserManagerCompat.isUserUnlocked(context)) return
            val prefs = context.getSharedPreferences(StudyNotificationHelper.PREFS_NAME, Context.MODE_PRIVATE)
            if (!prefs.getBoolean("notif_streak", true)) return

            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val intent = Intent(context, StudyReminderReceiver::class.java).apply {
                action = StudyReminderReceiver.ACTION_STREAK_WARNING
            }
            val pi = PendingIntent.getBroadcast(
                context,
                REQ_STREAK_WARNING,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            try { alarmManager.cancel(pi) } catch (_: Throwable) {}

            val now = Calendar.getInstance()
            val target = Calendar.getInstance().apply {
                set(Calendar.HOUR_OF_DAY, 21)
                set(Calendar.MINUTE, 15)
                set(Calendar.SECOND, 0)
                set(Calendar.MILLISECOND, 0)
                if (timeInMillis <= now.timeInMillis + 5000) {
                    add(Calendar.DAY_OF_YEAR, 1)
                }
            }
            scheduleAllowWhileIdle(alarmManager, target.timeInMillis, pi)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(context, "ScheduleStreak", t)
        }
    }

    fun rescheduleFromPrefs(context: Context) {
        try {
            if (!UserManagerCompat.isUserUnlocked(context)) return
            val prefs = context.getSharedPreferences(StudyNotificationHelper.PREFS_NAME, Context.MODE_PRIVATE)
            val enabled = prefs.getBoolean("daily_reminder_enabled", false)
            val hour = prefs.getInt("daily_reminder_hour", 20)
            val minute = prefs.getInt("daily_reminder_minute", 0)
            if (enabled) {
                scheduleDailyReminder(context, true, hour, minute)
            } else {
                scheduleStreakCheck(context)
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(context, "ReschedulePrefs", t)
        }
    }

    private fun scheduleAllowWhileIdle(alarmManager: AlarmManager, triggerAtMillis: Long, pi: PendingIntent) {
        try {
            val canExact = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                alarmManager.canScheduleExactAlarms()
            } else {
                true
            }
            if (canExact) {
                alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pi)
            } else {
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pi)
            }
        } catch (_: Throwable) {
            try {
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pi)
            } catch (_: Throwable) {
            }
        }
    }

    private fun scheduleWorkManagerBackup(context: Context, hour: Int, minute: Int) {
        try {
            val now = Calendar.getInstance()
            val target = Calendar.getInstance().apply {
                set(Calendar.HOUR_OF_DAY, hour.coerceIn(0, 23))
                set(Calendar.MINUTE, minute.coerceIn(0, 59))
                set(Calendar.SECOND, 0)
                if (timeInMillis <= now.timeInMillis) {
                    add(Calendar.DAY_OF_YEAR, 1)
                }
            }
            val initialDelayMs = (target.timeInMillis - now.timeInMillis).coerceAtLeast(60_000L)
            val work = PeriodicWorkRequestBuilder<DailyReminderBackupWorker>(24, TimeUnit.HOURS)
                .setInitialDelay(initialDelayMs, TimeUnit.MILLISECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                WORK_REMINDER_BACKUP,
                ExistingPeriodicWorkPolicy.UPDATE,
                work
            )
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(context, "WorkManagerBackup", t)
        }
    }

    fun todayDateKey(): String {
        return SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
    }
}

class DailyReminderBackupWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {
    override suspend fun doWork(): Result {
        return try {
            if (!UserManagerCompat.isUserUnlocked(applicationContext)) return Result.success()
            val prefs = applicationContext.getSharedPreferences(StudyNotificationHelper.PREFS_NAME, Context.MODE_PRIVATE)
            if (!prefs.getBoolean("daily_reminder_enabled", false)) return Result.success()

            val today = StudyReminderScheduler.todayDateKey()
            val lastFired = prefs.getString("reminder_last_fired_day", "")
            if (lastFired != today) {
                prefs.edit().putString("reminder_last_fired_day", today).apply()
                StudyNotificationHelper.showDailyStudyReminderNotification(applicationContext)
            }
            Result.success()
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(applicationContext, "ReminderWorker", t)
            Result.success()
        }
    }
}
