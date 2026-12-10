package com.example

import android.content.Context
import android.os.Build
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class StudyBubblesAndServiceTest {

    @Test
    fun chatHeadsPreference_roundTripsCorrectly() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        assertFalse(StudyNotificationHelper.isChatHeadsEnabled(context))

        StudyNotificationHelper.setChatHeadsEnabled(context, true)
        assertTrue(StudyNotificationHelper.isChatHeadsEnabled(context))

        StudyNotificationHelper.setChatHeadsEnabled(context, false)
        assertFalse(StudyNotificationHelper.isChatHeadsEnabled(context))
    }

    @Test
    fun bubbleChannelsAndTimerServiceGuards_doNotThrow() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        StudyNotificationHelper.createNotificationChannels(context)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as android.app.NotificationManager
            val bubbleChannel = nm.getNotificationChannel(StudyNotificationHelper.CHANNEL_CHAT_BUBBLES)
            assertTrue(bubbleChannel != null && bubbleChannel.canBubble())
        }

        // Calling pause/update/stop when StudyTimerService is not running must safely no-op
        StudyTimerService.pause(context, 120L)
        StudyTimerService.updateTotalAndEndAt(context, 1800L, System.currentTimeMillis() + 1800_000L)
        StudyTimerService.stop(context)
        assertFalse(StudyTimerService.isRunning)
        assertEquals(0L, StudyTimerService.remainingSeconds)
    }

    @Test
    fun webAppInterface_exposesBubblePreferences() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val bridge = WebAppInterface(
            context = context,
            rootViewProvider = { null },
            onGoogleSignInRequested = {},
            onNotificationPermissionRequested = {},
            onFcmTokenRefreshRequested = {},
            onPickProfilePhotoRequested = {}
        )
        bridge.setChatHeadsEnabled(true)
        assertTrue(bridge.isChatHeadsEnabled())
        bridge.setChatHeadsEnabled(false)
        assertFalse(bridge.isChatHeadsEnabled())
        bridge.dismissChatNotification("uid1_uid2")
    }

    @Test
    fun webAppInterface_closeBubbleInvokesCallback() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        var closed = false
        val bridge = WebAppInterface(
            context = context,
            rootViewProvider = { null },
            onGoogleSignInRequested = {},
            onNotificationPermissionRequested = {},
            onFcmTokenRefreshRequested = {},
            onPickProfilePhotoRequested = {},
            onCloseBubbleRequested = { closed = true }
        )
        bridge.closeBubble()
        org.robolectric.shadows.ShadowLooper.runUiThreadTasksIncludingDelayedTasks()
        assertTrue(closed)
    }

    @Test
    fun bubbleActivity_initializesFocusableWindowForIme() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val intent = android.content.Intent(context, BubbleActivity::class.java).apply {
            putExtra(BubbleActivity.EXTRA_CHAT_ID, "u1_u2")
            putExtra(BubbleActivity.EXTRA_PEER_UID, "u2")
            putExtra(BubbleActivity.EXTRA_SENDER_NAME, "Friend")
        }
        val controller = org.robolectric.Robolectric.buildActivity(BubbleActivity::class.java, intent)
            .create()
            .start()
            .resume()
        val activity = controller.get()
        val flags = activity.window.attributes.flags
        assertEquals(0, flags and android.view.WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE)
        assertEquals(0, flags and android.view.WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM)
        controller.pause().stop().destroy()
    }

    @Test
    fun studyApplication_tracksForegroundAcrossActivities() {
        val controller = org.robolectric.Robolectric.buildActivity(BubbleActivity::class.java)
            .create()
            .start()
            .resume()
        assertTrue(StudyApplication.isAppInForeground)
        assertFalse(StudyApplication.isMainActivityForeground)
        controller.pause().stop().destroy()
        assertFalse(StudyApplication.isAppInForeground)
        assertFalse(StudyApplication.isMainActivityForeground)
    }

    @Test
    fun chatNotification_postsHighImportanceWithSenderPreviewAndDeepLink() {
        val app = ApplicationProvider.getApplicationContext<StudyApplication>()
        org.robolectric.Shadows.shadowOf(app).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        StudyNotificationHelper.createNotificationChannels(app)
        StudyNotificationHelper.setChatHeadsEnabled(app, false)

        val nm = app.getSystemService(Context.NOTIFICATION_SERVICE) as android.app.NotificationManager
        nm.cancelAll()

        val tinyPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
        StudyNotificationHelper.showChatMessageNotification(
            context = app,
            senderName = "Amina",
            messageText = "Hello exam tomorrow",
            fromUid = "u_amina",
            senderPhoto = tinyPng,
            chatId = "u_amina_u_me",
            timestamp = 1700000001000L,
            langOverride = "en",
            messagePreview = "Hello exam tomorrow",
            messageType = "text",
            msgId = "msg_unit_test_1"
        )

        val expectedId = ("chat_u_amina_u_me").hashCode()
        val posted = nm.activeNotifications.firstOrNull { it.id == expectedId }
        assertTrue("Expected chat notification to be posted synchronously", posted != null)
        val notif = posted!!.notification
        assertEquals(StudyNotificationHelper.CHANNEL_CHAT_MESSAGES, notif.channelId)
        val channel = nm.getNotificationChannel(notif.channelId)
        assertEquals(android.app.NotificationManager.IMPORTANCE_HIGH, channel?.importance)
        val extractedStyle = androidx.core.app.NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(notif)
        assertTrue("Expected MessagingStyle to be attached", extractedStyle != null)
        assertEquals("Amina", extractedStyle!!.conversationTitle?.toString())
        assertTrue(extractedStyle.messages.any { it.text?.toString() == "Hello exam tomorrow" })

        val savedIntent = org.robolectric.Shadows.shadowOf(notif.contentIntent).savedIntent
        assertEquals("chat", savedIntent.getStringExtra("OPEN_TARGET"))
        assertEquals("u_amina", savedIntent.getStringExtra("CHAT_UID"))
        assertEquals("u_amina_u_me", savedIntent.getStringExtra("CHAT_ID"))

        StudyNotificationHelper.dismissChatNotification(app, "u_amina_u_me")
        assertTrue(nm.activeNotifications.none { it.id == expectedId })
    }

    @Test
    fun chatNotification_deduplicatesRepeatedMsgIdAndRecordsFcmHandled() {
        val app = ApplicationProvider.getApplicationContext<StudyApplication>()
        org.robolectric.Shadows.shadowOf(app).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        val nm = app.getSystemService(Context.NOTIFICATION_SERVICE) as android.app.NotificationManager
        nm.cancelAll()

        val tinyPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
        StudyNotificationHelper.showChatMessageNotification(
            context = app,
            senderName = "Rafi",
            messageText = "First copy",
            fromUid = "u_rafi",
            senderPhoto = tinyPng,
            chatId = "u_me_u_rafi",
            timestamp = 1700000002000L,
            langOverride = "en",
            msgId = "msg_dup_test_99"
        )
        // Cancel before second call with identical msgId to confirm duplicate call is dropped
        nm.cancelAll()
        StudyNotificationHelper.showChatMessageNotification(
            context = app,
            senderName = "Rafi",
            messageText = "Duplicate copy",
            fromUid = "u_rafi",
            senderPhoto = tinyPng,
            chatId = "u_me_u_rafi",
            timestamp = 1700000003000L,
            langOverride = "en",
            msgId = "msg_dup_test_99"
        )
        assertEquals(0, nm.activeNotifications.size)

        StudyEventListener.markChatNotifHandled("u_me_u_rafi", 1700000003000L, "msg_dup_test_99", "Duplicate copy")
        StudyNotificationHelper.dismissChatNotification(app, "u_me_u_rafi")
    }
}
