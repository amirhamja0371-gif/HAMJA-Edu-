package com.example.ads

import android.content.Context
import com.example.BuildConfig
import com.example.R
import com.example.StudyNotificationHelper

/**
 * Centralized Google AdMob configuration.
 * - Reads BuildConfig values populated from admob.properties / local.properties / gradle.properties
 * - Debug builds ALWAYS use Google Official Test IDs and DEBUG_MODE = true
 * - Release builds use production IDs and DEBUG_MODE = false
 * - Falls back safely to official test IDs if any property is missing or malformed
 */
object AdConfig {
    // Debug build enables relaxed QA caps; release build enforces strict user-friendly caps.
    val DEBUG_MODE: Boolean = BuildConfig.ADMOB_DEBUG_MODE

    // Google Official Test IDs (fallback safety net)
    const val TEST_APP_ID = "ca-app-pub-3940256099942544~3347511713"
    private const val TEST_BANNER_UNIT_ID = "ca-app-pub-3940256099942544/9214589741"
    private const val TEST_INTERSTITIAL_UNIT_ID = "ca-app-pub-3940256099942544/1033173712"
    private const val TEST_REWARDED_UNIT_ID = "ca-app-pub-3940256099942544/5224354917"

    val appId: String
        get() = BuildConfig.ADMOB_APP_ID.takeIf { it.contains("~") } ?: TEST_APP_ID

    val bannerAdUnitId: String
        get() = BuildConfig.ADMOB_BANNER_UNIT_ID.takeIf { it.contains("/") } ?: TEST_BANNER_UNIT_ID

    val interstitialAdUnitId: String
        get() = BuildConfig.ADMOB_INTERSTITIAL_UNIT_ID.takeIf { it.contains("/") } ?: TEST_INTERSTITIAL_UNIT_ID

    val rewardedAdUnitId: String
        get() = BuildConfig.ADMOB_REWARDED_UNIT_ID.takeIf { it.contains("/") } ?: TEST_REWARDED_UNIT_ID

    fun testDeviceIds(): List<String> {
        return try {
            BuildConfig.ADMOB_TEST_DEVICE_IDS
                .split(",")
                .map { it.trim() }
                .filter { it.isNotEmpty() }
        } catch (_: Throwable) {
            emptyList()
        }
    }

    // Production Interstitial policy limits
    const val PROD_MAX_INTERSTITIAL_PER_DAY = 2
    const val PROD_INTERSTITIAL_COOLDOWN_MS = 15L * 60L * 1000L // 15 minutes
    const val PROD_MIN_SESSION_SEC_FOR_INTERSTITIAL = 15L * 60L // >= 15 minutes
    const val PROD_FIRST_INSTALL_GRACE_MS = 2L * 24L * 60L * 60L * 1000L // First 2 days: no interstitial
    const val PROD_MIN_COMPLETED_SESSIONS_BEFORE_INTERSTITIAL = 3 // First 3 sessions: no interstitial
    const val PROD_REWARDED_TO_INTERSTITIAL_GAP_MS = 60L * 60L * 1000L // 1 hour after Rewarded ad
    const val PROD_MAX_CONSECUTIVE_INTERSTITIAL_DISMISSALS = 2 // Stop today if closed twice in a row

    // Debug / QA Interstitial policy limits (active only in debug builds)
    const val DEBUG_MAX_INTERSTITIAL_PER_DAY = 25
    const val DEBUG_INTERSTITIAL_COOLDOWN_MS = 5_000L
    const val DEBUG_MIN_SESSION_SEC_FOR_INTERSTITIAL = 10L
    const val DEBUG_REWARDED_TO_INTERSTITIAL_GAP_MS = 10_000L

    // Rewarded daily limits
    const val PROD_MAX_REWARDED_PER_DAY = 8
    const val PROD_MAX_BADGE_ADS_PER_DAY = 5
    const val DEBUG_MAX_REWARDED_PER_DAY = 40
    const val DEBUG_MAX_BADGE_ADS_PER_DAY = 25

    // Premium Unlock item keys & rules
    const val ITEM_PREMIUM_THEMES = "premium_themes"
    const val ITEM_PROFILE_FRAME = "profile_frame"
    const val ITEM_SUPPORTER_BADGE = "supporter_badge"

    // Unlock durations & required ad counts
    const val REWARD_DURATION_MS = 24L * 60L * 60L * 1000L // 24 hours for premium themes
    const val PROFILE_FRAME_TARGET_ADS = 3
    const val PROFILE_FRAME_DURATION_MS = 7L * 24L * 60L * 60L * 1000L // 7 days for profile frame
    const val SUPPORTER_BADGE_TARGET_ADS = 10 // 10 ads = permanent local unlock

    // Configurable badge display name (keep non-identity-verification wording)
    const val SUPPORTER_BADGE_NAME_BN = "সাপোর্টার ব্যাজ"
    const val SUPPORTER_BADGE_NAME_EN = "Supporter Badge"

    fun getSupporterBadgeName(context: Context): String {
        return try {
            val bn = StudyNotificationHelper.isBn(context)
            if (bn) SUPPORTER_BADGE_NAME_BN else context.getString(R.string.supporter_badge_name)
        } catch (_: Throwable) {
            SUPPORTER_BADGE_NAME_EN
        }
    }

    // Exponential backoff retry schedule (max 3 attempts) & cooldown before next screen retry
    val RETRY_BACKOFF_MS = longArrayOf(10_000L, 30_000L, 60_000L)
    const val PRELOAD_RETRY_RESUME_COOLDOWN_MS = 120_000L
    const val BANNER_RETRY_MIN_INTERVAL_MS = 30_000L
}
