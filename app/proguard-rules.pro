# Add project specific ProGuard rules here.
# Preserve JavascriptInterface methods & bridge class for WebView
-keepattributes JavascriptInterface,Annotation,Signature,InnerClasses,EnclosingMethod
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

-keep class com.example.WebAppInterface { *; }
-keepclassmembers class com.example.WebAppInterface {
    @android.webkit.JavascriptInterface <methods>;
    public *;
}

# Keep AndroidManifest entrypoints, services, receivers, and CrashLogger
-keep class com.example.StudyApplication { *; }
-keep class com.example.MainActivity { *; }
-keep class com.example.BubbleActivity { *; }
-keep class com.example.BuildConfig { *; }
-keep class com.example.CrashLogger { *; }
-keep class com.example.StudyNotificationHelper { *; }
-keep class com.example.StudyTimerService { *; }
-keep class com.example.StudyFirebaseMessagingService { *; }
-keep class com.example.NotificationActionReceiver { *; }
-keep class com.example.IncomingCallActivity { *; }
-keep class com.example.CallActionReceiver { *; }
-keep class com.example.CallForegroundService { *; }
-keep class com.example.CallAudioManager { *; }
-keep class com.example.StudyBootReceiver { *; }
-keep class com.example.StudyReminderReceiver { *; }
-keep class com.example.StudyReminderScheduler { *; }
-keep class com.example.StudyEventListener { *; }
-keep class com.example.DailyReminderBackupWorker { *; }

# Firebase & FCM Messaging
-keep class com.google.firebase.** { *; }
-dontwarn com.google.firebase.**
-dontwarn com.google.firebase.crashlytics.**
-keep class com.google.android.gms.** { *; }
-dontwarn com.google.android.gms.**

# Credential Manager & Google Identity
-keep class androidx.credentials.** { *; }
-keep class com.google.android.libraries.identity.googleid.** { *; }
-dontwarn androidx.credentials.**

# AndroidX WebKit & WorkManager
-keep class androidx.webkit.** { *; }
-keep class androidx.work.** { *; }
-dontwarn org.chromium.**

# Google AdMob & UMP SDK
-keep class com.example.ads.** { *; }
-keep class com.google.android.gms.ads.** { *; }
-keep class com.google.android.ump.** { *; }
-dontwarn com.google.android.gms.ads.**
-dontwarn com.google.android.ump.**

