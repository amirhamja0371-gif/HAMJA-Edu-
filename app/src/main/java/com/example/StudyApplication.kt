package com.example

import android.app.Activity
import android.app.Application
import android.content.Context
import android.os.Bundle
import com.example.ads.AdManager
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreSettings
import com.google.firebase.firestore.PersistentCacheSettings

class StudyApplication : Application() {

    override fun onCreate() {
        super.onCreate()
        CrashLogger.install(this)

        try {
            ensureFirebaseInitialized(this)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "AppInitFirebase", t)
        }

        try {
            StudyNotificationHelper.createNotificationChannels(this)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "AppInitChannels", t)
        }

        try {
            StudyReminderScheduler.rescheduleFromPrefs(this)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "AppInitScheduler", t)
        }

        try {
            AdManager.initializeSdkOnce(this)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "AppInitAdMob", t)
        }

        try {
            registerActivityLifecycleCallbacks(object : ActivityLifecycleCallbacks {
                override fun onActivityResumed(activity: Activity) {
                    val id = System.identityHashCode(activity)
                    resumedActivityIds.add(id)
                    if (activity is MainActivity) {
                        resumedMainActivityIds.add(id)
                    }
                    syncForegroundFlags()
                }

                override fun onActivityPaused(activity: Activity) {
                    val id = System.identityHashCode(activity)
                    resumedActivityIds.remove(id)
                    if (activity is MainActivity) {
                        resumedMainActivityIds.remove(id)
                    }
                    syncForegroundFlags()
                }

                override fun onActivityStopped(activity: Activity) {
                    val id = System.identityHashCode(activity)
                    resumedActivityIds.remove(id)
                    if (activity is MainActivity) {
                        resumedMainActivityIds.remove(id)
                    }
                    syncForegroundFlags()
                }

                override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
                override fun onActivityStarted(activity: Activity) {}
                override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
                override fun onActivityDestroyed(activity: Activity) {
                    val id = System.identityHashCode(activity)
                    resumedActivityIds.remove(id)
                    if (activity is MainActivity) {
                        resumedMainActivityIds.remove(id)
                    }
                    syncForegroundFlags()
                }
            })
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "AppInitLifecycle", t)
        }
    }

    companion object {
        private val resumedActivityIds: MutableSet<Int> = java.util.Collections.synchronizedSet(mutableSetOf())
        private val resumedMainActivityIds: MutableSet<Int> = java.util.Collections.synchronizedSet(mutableSetOf())

        @Volatile
        var isAppInForeground: Boolean = false
            private set

        @Volatile
        var isMainActivityForeground: Boolean = false
            private set

        private fun syncForegroundFlags() {
            isAppInForeground = resumedActivityIds.isNotEmpty()
            isMainActivityForeground = resumedMainActivityIds.isNotEmpty()
        }

        @Volatile
        private var firestoreConfigured = false

        fun ensureFirebaseInitialized(context: Context) {
            try {
                val appCtx = context.applicationContext ?: context
                if (FirebaseApp.getApps(appCtx).isEmpty()) {
                    val options = FirebaseOptions.Builder()
                        .setApiKey("AIzaSyDOB-P5X884YsPBRUw4lwiE-Lce_8RNp_w")
                        .setApplicationId("1:219371774452:web:1ce0bc2501e5fccc0b99a1")
                        .setProjectId("guidebookbd")
                        .setStorageBucket("guidebookbd.appspot.com")
                        .setGcmSenderId("219371774452")
                        .build()
                    FirebaseApp.initializeApp(appCtx, options)
                }
                if (!firestoreConfigured && FirebaseApp.getApps(appCtx).isNotEmpty()) {
                    firestoreConfigured = true
                    try {
                        val db = FirebaseFirestore.getInstance()
                        val settings = FirebaseFirestoreSettings.Builder()
                            .setLocalCacheSettings(
                                PersistentCacheSettings.newBuilder()
                                    .setSizeBytes(FirebaseFirestoreSettings.CACHE_SIZE_UNLIMITED)
                                    .build()
                            )
                            .build()
                        db.firestoreSettings = settings
                    } catch (_: Throwable) {
                        // Already configured if Firestore instance was accessed earlier
                    }
                }
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(context, "FirebaseInit", t)
            }
        }
    }
}
