package com.example

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.os.UserManagerCompat

class StudyReminderReceiver : BroadcastReceiver() {

    companion object {
        const val ACTION_DAILY_REMINDER = "com.example.ACTION_DAILY_REMINDER"
        const val ACTION_STREAK_WARNING = "com.example.ACTION_STREAK_WARNING"
        const val ACTION_DELAYED_TEST_NOTIFICATION = "com.example.ACTION_DELAYED_TEST_NOTIFICATION"
    }

    override fun onReceive(context: Context?, intent: Intent?) {
        val ctx = context ?: return
        val action = intent?.action ?: return
        try {
            if (!UserManagerCompat.isUserUnlocked(ctx)) return
            val prefs = ctx.getSharedPreferences(StudyNotificationHelper.PREFS_NAME, Context.MODE_PRIVATE)
            when (action) {
                ACTION_DELAYED_TEST_NOTIFICATION -> {
                    val bn = StudyNotificationHelper.isBn(ctx)
                    StudyNotificationHelper.showGeneralNotification(
                        context = ctx,
                        title = if (bn) "✅ ব্যাকগ্রাউন্ড টেস্ট নোটিফিকেশন" else "✅ Background Test Notification",
                        body = if (bn) "১০ সেকেন্ডের বিলম্বিত ব্যাকগ্রাউন্ড অ্যালার্ট সফলভাবে পৌঁছেছে! 🎉" else "10-second delayed background alert arrived successfully! 🎉",
                        openTarget = "dashboard",
                        notifId = 9002
                    )
                }
                ACTION_DAILY_REMINDER -> {
                    if (prefs.getBoolean("daily_reminder_enabled", false)) {
                        val today = StudyReminderScheduler.todayDateKey()
                        prefs.edit().putString("reminder_last_fired_day", today).apply()
                        StudyNotificationHelper.showDailyStudyReminderNotification(ctx)
                        val h = prefs.getInt("daily_reminder_hour", 20)
                        val m = prefs.getInt("daily_reminder_minute", 0)
                        StudyReminderScheduler.scheduleDailyReminder(ctx, true, h, m)
                    }
                }
                ACTION_STREAK_WARNING -> {
                    if (prefs.getBoolean("notif_streak", true)) {
                        val today = StudyReminderScheduler.todayDateKey()
                        val lastStudyDate = prefs.getString("last_study_date", "") ?: ""
                        val streak = prefs.getInt("current_streak", 0)
                        if (lastStudyDate != today && streak > 0) {
                            StudyNotificationHelper.showStreakAtRiskNotification(ctx, streak)
                        }
                        StudyReminderScheduler.scheduleStreakCheck(ctx)
                    }
                }
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(ctx, "ReminderReceiver", t)
        }
    }
}
