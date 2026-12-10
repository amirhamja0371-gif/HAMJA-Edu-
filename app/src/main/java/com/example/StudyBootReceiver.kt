package com.example

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.os.UserManagerCompat

class StudyBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
        val ctx = context ?: return
        val action = intent?.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED && action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        try {
            if (!UserManagerCompat.isUserUnlocked(ctx)) return
            StudyNotificationHelper.createNotificationChannels(ctx)
            StudyReminderScheduler.rescheduleFromPrefs(ctx)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(ctx, "BootReceiver", t)
        }
    }
}
