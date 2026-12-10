package com.example

import android.content.Context
import android.os.Build
import android.util.Log
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

object CrashLogger {
    private const val TAG = "HamjaCrashLogger"
    private const val DIR_NAME = "crash_logs"
    private const val FILE_NAME = "last_crash.txt"
    private const val MAX_FILE_BYTES = 64 * 1024L

    @Volatile
    private var installed = false

    fun install(context: Context) {
        if (installed) return
        synchronized(this) {
            if (installed) return
            val appCtx = context.applicationContext ?: context
            val previousHandler = Thread.getDefaultUncaughtExceptionHandler()
            Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
                try {
                    writeReport(appCtx, "UNCAUGHT[${thread.name}]", throwable)
                } catch (_: Throwable) {
                } finally {
                    previousHandler?.uncaughtException(thread, throwable)
                }
            }
            installed = true
        }
    }

    fun recordNonFatal(context: Context?, tag: String, throwable: Throwable) {
        Log.e(TAG, "[$tag] ${throwable.message}", throwable)
        if (context == null) return
        try {
            writeReport(context.applicationContext ?: context, "NON_FATAL[$tag]", throwable)
        } catch (_: Throwable) {
        }
    }

    fun readLastCrash(context: Context): String {
        return try {
            val file = File(File(context.filesDir, DIR_NAME), FILE_NAME)
            if (file.exists()) file.readText() else ""
        } catch (_: Throwable) {
            ""
        }
    }

    fun clearLastCrash(context: Context) {
        try {
            val file = File(File(context.filesDir, DIR_NAME), FILE_NAME)
            if (file.exists()) file.delete()
        } catch (_: Throwable) {
        }
    }

    private fun writeReport(context: Context, kind: String, throwable: Throwable) {
        val dir = File(context.filesDir, DIR_NAME)
        if (!dir.exists()) dir.mkdirs()
        val file = File(dir, FILE_NAME)

        val sw = StringWriter()
        throwable.printStackTrace(PrintWriter(sw))
        val ts = SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US).format(Date())
        val abis = try {
            Build.SUPPORTED_ABIS?.joinToString(",") ?: "unknown"
        } catch (_: Throwable) {
            "unknown"
        }

        val entry = buildString {
            append("=== ").append(kind).append(" @ ").append(ts).append(" ===\n")
            append("Device: ").append(Build.MANUFACTURER).append(' ').append(Build.MODEL)
                .append(" (SDK ").append(Build.VERSION.SDK_INT).append(", ABI ").append(abis).append(")\n")
            append(sw.toString()).append('\n')
        }

        val existing = if (file.exists() && file.length() < MAX_FILE_BYTES) {
            try { file.readText() } catch (_: Throwable) { "" }
        } else {
            ""
        }
        val combined = (entry + existing).take(MAX_FILE_BYTES.toInt())
        file.writeText(combined)
    }
}
