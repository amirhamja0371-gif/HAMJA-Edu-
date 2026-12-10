package com.example.ads

import android.content.Context
import android.content.SharedPreferences
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.os.SystemClock
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Single source of truth for AdMob display frequency, user-friendly rules,
 * screen allowlists, and local-only (SharedPreferences) unlock states.
 * Never reads or writes anything to Firestore.
 */
object AdPolicy {
    private const val PREFS_NAME = "hamja_ads_prefs"

    private const val KEY_DAY_STAMP = "ads_day_stamp"
    private const val KEY_FIRST_INSTALL_WALL = "ads_first_install_wall"
    private const val KEY_TOTAL_COMPLETED_SESSIONS = "ads_total_completed_sessions"

    private const val KEY_INTERSTITIAL_COUNT = "ads_interstitial_count"
    private const val KEY_LAST_INTERSTITIAL_ELAPSED = "ads_last_interstitial_elapsed"
    private const val KEY_LAST_INTERSTITIAL_WALL = "ads_last_interstitial_wall"
    private const val KEY_INTERSTITIAL_DISMISSALS_TODAY = "ads_interstitial_dismissals_today"

    private const val KEY_REWARDED_COUNT = "ads_rewarded_count"
    private const val KEY_LAST_REWARDED_ELAPSED = "ads_last_rewarded_elapsed"
    private const val KEY_LAST_REWARDED_WALL = "ads_last_rewarded_wall"

    // 1) Premium Themes (1 ad = 24 hours)
    private const val KEY_REWARD_UNTIL_WALL = "ads_reward_until_wall"
    private const val KEY_REWARD_GRANTED_ELAPSED = "ads_reward_granted_elapsed"
    private const val KEY_REWARD_GRANTED_WALL = "ads_reward_granted_wall"

    // 2) Profile Frame (3 ads = 7 days)
    private const val KEY_FRAME_PROGRESS = "unlock_frame_progress"
    private const val KEY_FRAME_UNTIL_WALL = "unlock_frame_until_wall"
    private const val KEY_FRAME_GRANTED_ELAPSED = "unlock_frame_granted_elapsed"
    private const val KEY_FRAME_GRANTED_WALL = "unlock_frame_granted_wall"

    // 3) Supporter Badge (10 ads = permanent local unlock, max 5/day in prod)
    private const val KEY_BADGE_PROGRESS = "unlock_badge_progress"
    private const val KEY_BADGE_DAILY_COUNT = "unlock_badge_daily_count"
    private const val KEY_BADGE_UNLOCKED = "unlock_badge_unlocked"

    val BANNER_ALLOWED_SCREENS = setOf("home", "stats", "settings", "feed")
    val INTERSTITIAL_BLOCKED_SCREENS = setOf("focus", "timer", "call", "chat", "login", "auth", "other")

    private val lock = Any()

    data class UnlockResult(
        val justUnlocked: Boolean,
        val statusJson: String
    )

    private fun prefs(context: Context): SharedPreferences? {
        return try {
            val appCtx = context.applicationContext ?: context
            appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        } catch (_: Throwable) {
            null
        }
    }

    private fun todayStamp(): String {
        return try {
            SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        } catch (_: Throwable) {
            "1970-01-01"
        }
    }

    private fun ensureCurrentDayLocked(sp: SharedPreferences) {
        val today = todayStamp()
        val savedDay = sp.getString(KEY_DAY_STAMP, null)
        if (savedDay != today) {
            sp.edit()
                .putString(KEY_DAY_STAMP, today)
                .putInt(KEY_INTERSTITIAL_COUNT, 0)
                .putInt(KEY_INTERSTITIAL_DISMISSALS_TODAY, 0)
                .putInt(KEY_REWARDED_COUNT, 0)
                .putInt(KEY_BADGE_DAILY_COUNT, 0)
                .apply()
        }
    }

    fun ensureInstallTimestamp(context: Context) {
        try {
            val sp = prefs(context) ?: return
            synchronized(lock) {
                if (sp.getLong(KEY_FIRST_INSTALL_WALL, 0L) <= 0L) {
                    sp.edit().putLong(KEY_FIRST_INSTALL_WALL, System.currentTimeMillis()).apply()
                }
            }
        } catch (_: Throwable) {
        }
    }

    fun normalizeScreen(raw: String?): String {
        return when (raw?.trim()?.lowercase(Locale.US)) {
            "home", "dashboard" -> "home"
            "stats", "history", "leaderboard", "challenge", "progress" -> "stats"
            "settings", "profile" -> "settings"
            "feed" -> "feed"
            "focus", "timer" -> "focus"
            "call", "calling", "incall" -> "call"
            "chat", "bubble" -> "chat"
            else -> "other"
        }
    }

    fun isBannerAllowedOnScreen(screen: String): Boolean {
        return BANNER_ALLOWED_SCREENS.contains(normalizeScreen(screen))
    }

    fun isRewardedBlockedScreen(screen: String): Boolean {
        val norm = normalizeScreen(screen)
        return norm == "focus" || norm == "call" || norm == "chat"
    }

    fun maxInterstitialPerDay(): Int {
        return if (AdConfig.DEBUG_MODE) {
            AdConfig.DEBUG_MAX_INTERSTITIAL_PER_DAY
        } else {
            AdConfig.PROD_MAX_INTERSTITIAL_PER_DAY
        }
    }

    fun interstitialCooldownMs(): Long {
        return if (AdConfig.DEBUG_MODE) {
            AdConfig.DEBUG_INTERSTITIAL_COOLDOWN_MS
        } else {
            AdConfig.PROD_INTERSTITIAL_COOLDOWN_MS
        }
    }

    fun minSessionSecForInterstitial(): Long {
        return if (AdConfig.DEBUG_MODE) {
            AdConfig.DEBUG_MIN_SESSION_SEC_FOR_INTERSTITIAL
        } else {
            AdConfig.PROD_MIN_SESSION_SEC_FOR_INTERSTITIAL
        }
    }

    fun rewardedToInterstitialGapMs(): Long {
        return if (AdConfig.DEBUG_MODE) {
            AdConfig.DEBUG_REWARDED_TO_INTERSTITIAL_GAP_MS
        } else {
            AdConfig.PROD_REWARDED_TO_INTERSTITIAL_GAP_MS
        }
    }

    fun maxRewardedPerDay(): Int {
        return if (AdConfig.DEBUG_MODE) {
            AdConfig.DEBUG_MAX_REWARDED_PER_DAY
        } else {
            AdConfig.PROD_MAX_REWARDED_PER_DAY
        }
    }

    fun maxBadgeAdsPerDay(): Int {
        return if (AdConfig.DEBUG_MODE) {
            AdConfig.DEBUG_MAX_BADGE_ADS_PER_DAY
        } else {
            AdConfig.PROD_MAX_BADGE_ADS_PER_DAY
        }
    }

    fun recordSessionCompleted(context: Context): Int {
        return try {
            val sp = prefs(context) ?: return 0
            synchronized(lock) {
                if (sp.getLong(KEY_FIRST_INSTALL_WALL, 0L) <= 0L) {
                    sp.edit().putLong(KEY_FIRST_INSTALL_WALL, System.currentTimeMillis()).apply()
                }
                val next = sp.getInt(KEY_TOTAL_COMPLETED_SESSIONS, 0) + 1
                sp.edit().putInt(KEY_TOTAL_COMPLETED_SESSIONS, next).apply()
                next
            }
        } catch (_: Throwable) {
            0
        }
    }

    fun canShowInterstitial(
        context: Context,
        currentScreen: String,
        sessionDurationSec: Long = Long.MAX_VALUE
    ): Boolean {
        return try {
            val normalized = normalizeScreen(currentScreen)
            if (INTERSTITIAL_BLOCKED_SCREENS.contains(normalized)) {
                return false
            }
            if (sessionDurationSec < minSessionSecForInterstitial()) {
                return false
            }
            val sp = prefs(context) ?: return false
            synchronized(lock) {
                ensureCurrentDayLocked(sp)
                val nowWall = System.currentTimeMillis()
                val nowElapsed = SystemClock.elapsedRealtime()

                var firstInstallWall = sp.getLong(KEY_FIRST_INSTALL_WALL, 0L)
                if (firstInstallWall <= 0L) {
                    firstInstallWall = nowWall
                    sp.edit().putLong(KEY_FIRST_INSTALL_WALL, firstInstallWall).apply()
                }

                // Production-only grace rules: first 2 days & first 3 completed sessions
                if (!AdConfig.DEBUG_MODE) {
                    if (nowWall >= firstInstallWall && (nowWall - firstInstallWall) < AdConfig.PROD_FIRST_INSTALL_GRACE_MS) {
                        return false
                    }
                    val totalSessions = sp.getInt(KEY_TOTAL_COMPLETED_SESSIONS, 0)
                    if (totalSessions <= AdConfig.PROD_MIN_COMPLETED_SESSIONS_BEFORE_INTERSTITIAL) {
                        return false
                    }
                    val dismissalsToday = sp.getInt(KEY_INTERSTITIAL_DISMISSALS_TODAY, 0)
                    if (dismissalsToday >= AdConfig.PROD_MAX_CONSECUTIVE_INTERSTITIAL_DISMISSALS) {
                        return false
                    }
                }

                val countToday = sp.getInt(KEY_INTERSTITIAL_COUNT, 0)
                if (countToday >= maxInterstitialPerDay()) {
                    return false
                }

                val cooldown = interstitialCooldownMs()
                val lastElapsed = sp.getLong(KEY_LAST_INTERSTITIAL_ELAPSED, 0L)
                if (lastElapsed > 0L && nowElapsed >= lastElapsed && (nowElapsed - lastElapsed) < cooldown) {
                    return false
                }
                val lastWall = sp.getLong(KEY_LAST_INTERSTITIAL_WALL, 0L)
                if (lastWall > 0L && nowWall >= lastWall && (nowWall - lastWall) < cooldown) {
                    return false
                }

                // Grace period after watching any Rewarded ad (1 hour in prod)
                val rewardGap = rewardedToInterstitialGapMs()
                val lastRewardElapsed = sp.getLong(KEY_LAST_REWARDED_ELAPSED, 0L)
                if (lastRewardElapsed > 0L && nowElapsed >= lastRewardElapsed && (nowElapsed - lastRewardElapsed) < rewardGap) {
                    return false
                }
                val lastRewardWall = sp.getLong(KEY_LAST_REWARDED_WALL, 0L)
                if (lastRewardWall > 0L && nowWall >= lastRewardWall && (nowWall - lastRewardWall) < rewardGap) {
                    return false
                }

                true
            }
        } catch (_: Throwable) {
            false
        }
    }

    fun recordInterstitialShown(context: Context) {
        try {
            val sp = prefs(context) ?: return
            synchronized(lock) {
                ensureCurrentDayLocked(sp)
                val nextCount = sp.getInt(KEY_INTERSTITIAL_COUNT, 0) + 1
                sp.edit()
                    .putInt(KEY_INTERSTITIAL_COUNT, nextCount)
                    .putLong(KEY_LAST_INTERSTITIAL_ELAPSED, SystemClock.elapsedRealtime())
                    .putLong(KEY_LAST_INTERSTITIAL_WALL, System.currentTimeMillis())
                    .apply()
            }
        } catch (_: Throwable) {
        }
    }

    fun recordInterstitialOutcome(context: Context, wasClicked: Boolean) {
        try {
            val sp = prefs(context) ?: return
            synchronized(lock) {
                ensureCurrentDayLocked(sp)
                val nextDismissals = if (wasClicked) {
                    0
                } else {
                    sp.getInt(KEY_INTERSTITIAL_DISMISSALS_TODAY, 0) + 1
                }
                sp.edit().putInt(KEY_INTERSTITIAL_DISMISSALS_TODAY, nextDismissals).apply()
            }
        } catch (_: Throwable) {
        }
    }

    private fun computeTimedRemainingLocked(
        sp: SharedPreferences,
        keyUntilWall: String,
        keyGrantedElapsed: String,
        keyGrantedWall: String,
        durationMs: Long,
        onExpired: ((SharedPreferences.Editor) -> Unit)? = null
    ): Long {
        val untilWall = sp.getLong(keyUntilWall, 0L)
        if (untilWall <= 0L) return 0L

        val grantedWall = sp.getLong(keyGrantedWall, 0L)
        val grantedElapsed = sp.getLong(keyGrantedElapsed, 0L)
        val nowWall = System.currentTimeMillis()
        val nowElapsed = SystemClock.elapsedRealtime()

        // Guard against backward wall clock tampering when device stays in same boot session
        val remaining = if (grantedElapsed > 0L && nowElapsed >= grantedElapsed) {
            val elapsedSinceGrant = nowElapsed - grantedElapsed
            (durationMs - elapsedSinceGrant).coerceAtLeast(0L)
        } else if (grantedWall > 0L && nowWall >= grantedWall) {
            (untilWall - nowWall).coerceAtLeast(0L)
        } else {
            0L
        }

        if (remaining <= 0L) {
            val ed = sp.edit()
                .remove(keyUntilWall)
                .remove(keyGrantedElapsed)
                .remove(keyGrantedWall)
            onExpired?.invoke(ed)
            ed.apply()
        }
        return remaining
    }

    fun normalizeItemKey(raw: String?): String {
        return when (raw?.trim()?.lowercase(Locale.US)) {
            AdConfig.ITEM_PROFILE_FRAME, "frame", "avatar_frame" -> AdConfig.ITEM_PROFILE_FRAME
            AdConfig.ITEM_SUPPORTER_BADGE, "badge", "supporter" -> AdConfig.ITEM_SUPPORTER_BADGE
            else -> AdConfig.ITEM_PREMIUM_THEMES
        }
    }

    fun canRequestRewarded(context: Context): Boolean {
        return try {
            val sp = prefs(context) ?: return false
            synchronized(lock) {
                ensureCurrentDayLocked(sp)
                sp.getInt(KEY_REWARDED_COUNT, 0) < maxRewardedPerDay()
            }
        } catch (_: Throwable) {
            false
        }
    }

    fun canRequestUnlockItem(context: Context, rawItemKey: String?, currentScreen: String): Boolean {
        return try {
            if (isRewardedBlockedScreen(currentScreen)) return false
            val sp = prefs(context) ?: return false
            val itemKey = normalizeItemKey(rawItemKey)
            synchronized(lock) {
                ensureCurrentDayLocked(sp)
                if (sp.getInt(KEY_REWARDED_COUNT, 0) >= maxRewardedPerDay()) return false
                when (itemKey) {
                    AdConfig.ITEM_SUPPORTER_BADGE -> {
                        if (sp.getBoolean(KEY_BADGE_UNLOCKED, false)) return false
                        sp.getInt(KEY_BADGE_DAILY_COUNT, 0) < maxBadgeAdsPerDay()
                    }
                    AdConfig.ITEM_PROFILE_FRAME -> {
                        val rem = computeTimedRemainingLocked(
                            sp,
                            KEY_FRAME_UNTIL_WALL,
                            KEY_FRAME_GRANTED_ELAPSED,
                            KEY_FRAME_GRANTED_WALL,
                            AdConfig.PROFILE_FRAME_DURATION_MS
                        ) { ed -> ed.putInt(KEY_FRAME_PROGRESS, 0) }
                        rem <= 0L
                    }
                    else -> true // premium_themes can be unlocked or extended
                }
            }
        } catch (_: Throwable) {
            false
        }
    }

    fun grantThemePreviewReward(context: Context) {
        recordUnlockAdWatched(context, AdConfig.ITEM_PREMIUM_THEMES)
    }

    fun recordUnlockAdWatched(
        context: Context,
        rawItemKey: String?,
        rewardedReady: Boolean = AdManager.rewardedReady.value,
        currentScreen: String = AdManager.currentScreen.value
    ): UnlockResult {
        return try {
            val itemKey = normalizeItemKey(rawItemKey)
            val sp = prefs(context) ?: return UnlockResult(false, "{}")
            var justUnlocked = false

            synchronized(lock) {
                ensureCurrentDayLocked(sp)
                val nowWall = System.currentTimeMillis()
                val nowElapsed = SystemClock.elapsedRealtime()
                val nextTotal = sp.getInt(KEY_REWARDED_COUNT, 0) + 1
                val ed = sp.edit()
                    .putInt(KEY_REWARDED_COUNT, nextTotal)
                    .putLong(KEY_LAST_REWARDED_ELAPSED, nowElapsed)
                    .putLong(KEY_LAST_REWARDED_WALL, nowWall)

                when (itemKey) {
                    AdConfig.ITEM_PREMIUM_THEMES -> {
                        ed.putLong(KEY_REWARD_GRANTED_WALL, nowWall)
                            .putLong(KEY_REWARD_UNTIL_WALL, nowWall + AdConfig.REWARD_DURATION_MS)
                            .putLong(KEY_REWARD_GRANTED_ELAPSED, nowElapsed)
                        justUnlocked = true
                    }
                    AdConfig.ITEM_PROFILE_FRAME -> {
                        val prev = sp.getInt(KEY_FRAME_PROGRESS, 0).coerceIn(0, AdConfig.PROFILE_FRAME_TARGET_ADS)
                        val nextProg = (prev + 1).coerceAtMost(AdConfig.PROFILE_FRAME_TARGET_ADS)
                        ed.putInt(KEY_FRAME_PROGRESS, nextProg)
                        if (nextProg >= AdConfig.PROFILE_FRAME_TARGET_ADS) {
                            ed.putLong(KEY_FRAME_GRANTED_WALL, nowWall)
                                .putLong(KEY_FRAME_UNTIL_WALL, nowWall + AdConfig.PROFILE_FRAME_DURATION_MS)
                                .putLong(KEY_FRAME_GRANTED_ELAPSED, nowElapsed)
                            justUnlocked = true
                        }
                    }
                    AdConfig.ITEM_SUPPORTER_BADGE -> {
                        val dailyBadge = sp.getInt(KEY_BADGE_DAILY_COUNT, 0) + 1
                        val prev = sp.getInt(KEY_BADGE_PROGRESS, 0).coerceIn(0, AdConfig.SUPPORTER_BADGE_TARGET_ADS)
                        val nextProg = (prev + 1).coerceAtMost(AdConfig.SUPPORTER_BADGE_TARGET_ADS)
                        ed.putInt(KEY_BADGE_DAILY_COUNT, dailyBadge)
                            .putInt(KEY_BADGE_PROGRESS, nextProg)
                        if (nextProg >= AdConfig.SUPPORTER_BADGE_TARGET_ADS) {
                            ed.putBoolean(KEY_BADGE_UNLOCKED, true)
                            justUnlocked = true
                        }
                    }
                }
                ed.apply()
            }

            UnlockResult(
                justUnlocked = justUnlocked,
                statusJson = getUnlockStatusJson(context, rewardedReady, currentScreen)
            )
        } catch (_: Throwable) {
            UnlockResult(false, "{}")
        }
    }

    fun remainingRewardMs(context: Context): Long {
        return try {
            val sp = prefs(context) ?: return 0L
            synchronized(lock) {
                computeTimedRemainingLocked(
                    sp,
                    KEY_REWARD_UNTIL_WALL,
                    KEY_REWARD_GRANTED_ELAPSED,
                    KEY_REWARD_GRANTED_WALL,
                    AdConfig.REWARD_DURATION_MS
                )
            }
        } catch (_: Throwable) {
            0L
        }
    }

    fun isRewardActive(context: Context): Boolean = remainingRewardMs(context) > 0L

    fun isUnlocked(context: Context, rawItemKey: String?): Boolean {
        return try {
            val itemKey = normalizeItemKey(rawItemKey)
            val sp = prefs(context) ?: return false
            synchronized(lock) {
                when (itemKey) {
                    AdConfig.ITEM_PREMIUM_THEMES -> computeTimedRemainingLocked(
                        sp,
                        KEY_REWARD_UNTIL_WALL,
                        KEY_REWARD_GRANTED_ELAPSED,
                        KEY_REWARD_GRANTED_WALL,
                        AdConfig.REWARD_DURATION_MS
                    ) > 0L
                    AdConfig.ITEM_PROFILE_FRAME -> computeTimedRemainingLocked(
                        sp,
                        KEY_FRAME_UNTIL_WALL,
                        KEY_FRAME_GRANTED_ELAPSED,
                        KEY_FRAME_GRANTED_WALL,
                        AdConfig.PROFILE_FRAME_DURATION_MS
                    ) { ed -> ed.putInt(KEY_FRAME_PROGRESS, 0) } > 0L
                    AdConfig.ITEM_SUPPORTER_BADGE -> sp.getBoolean(KEY_BADGE_UNLOCKED, false)
                    else -> false
                }
            }
        } catch (_: Throwable) {
            false
        }
    }

    fun remainingRewardMinutes(context: Context): Int {
        val remMs = remainingRewardMs(context)
        if (remMs <= 0L) return 0
        return ((remMs + 59_999L) / 60_000L).toInt().coerceAtLeast(1)
    }

    fun getUnlockStatusJson(
        context: Context,
        rewardedReady: Boolean = AdManager.rewardedReady.value,
        currentScreen: String = AdManager.currentScreen.value
    ): String {
        return try {
            val sp = prefs(context) ?: return "{}"
            val badgeName = AdConfig.getSupporterBadgeName(context)
            synchronized(lock) {
                ensureCurrentDayLocked(sp)

                val dailyTotal = sp.getInt(KEY_REWARDED_COUNT, 0)
                val dailyLimit = maxRewardedPerDay()
                val blockedByScreen = isRewardedBlockedScreen(currentScreen)
                val netOk = isNetworkConnected(context)

                val themeRemMs = computeTimedRemainingLocked(
                    sp,
                    KEY_REWARD_UNTIL_WALL,
                    KEY_REWARD_GRANTED_ELAPSED,
                    KEY_REWARD_GRANTED_WALL,
                    AdConfig.REWARD_DURATION_MS
                )
                val themeUnlocked = themeRemMs > 0L
                val themeRemMins = if (themeRemMs > 0L) ((themeRemMs + 59_999L) / 60_000L).toInt().coerceAtLeast(1) else 0

                val frameRemMs = computeTimedRemainingLocked(
                    sp,
                    KEY_FRAME_UNTIL_WALL,
                    KEY_FRAME_GRANTED_ELAPSED,
                    KEY_FRAME_GRANTED_WALL,
                    AdConfig.PROFILE_FRAME_DURATION_MS
                ) { ed -> ed.putInt(KEY_FRAME_PROGRESS, 0) }
                val frameUnlocked = frameRemMs > 0L
                val frameProgress = if (frameUnlocked) {
                    AdConfig.PROFILE_FRAME_TARGET_ADS
                } else {
                    sp.getInt(KEY_FRAME_PROGRESS, 0).coerceIn(0, AdConfig.PROFILE_FRAME_TARGET_ADS)
                }
                val frameRemHours = if (frameRemMs > 0L) ((frameRemMs + 3_599_999L) / 3_600_000L).toInt().coerceAtLeast(1) else 0

                val badgeUnlocked = sp.getBoolean(KEY_BADGE_UNLOCKED, false)
                val badgeProgress = if (badgeUnlocked) {
                    AdConfig.SUPPORTER_BADGE_TARGET_ADS
                } else {
                    sp.getInt(KEY_BADGE_PROGRESS, 0).coerceIn(0, AdConfig.SUPPORTER_BADGE_TARGET_ADS)
                }
                val badgeDailyCount = sp.getInt(KEY_BADGE_DAILY_COUNT, 0)
                val badgeDailyLimit = maxBadgeAdsPerDay()

                val root = JSONObject()
                root.put("rewardedReady", rewardedReady)
                root.put("networkConnected", netOk)
                root.put("blockedByScreen", blockedByScreen)
                root.put("currentScreen", normalizeScreen(currentScreen))
                root.put("dailyTotalCount", dailyTotal)
                root.put("dailyTotalLimit", dailyLimit)
                root.put("canWatchMoreToday", dailyTotal < dailyLimit)
                root.put("debugMode", AdConfig.DEBUG_MODE)

                val themesObj = JSONObject().apply {
                    put("unlocked", themeUnlocked)
                    put("progress", if (themeUnlocked) 1 else 0)
                    put("target", 1)
                    put("remainingMs", themeRemMs)
                    put("remainingMinutes", themeRemMins)
                    put("canWatch", !blockedByScreen && dailyTotal < dailyLimit)
                }
                val frameObj = JSONObject().apply {
                    put("unlocked", frameUnlocked)
                    put("progress", frameProgress)
                    put("target", AdConfig.PROFILE_FRAME_TARGET_ADS)
                    put("remainingMs", frameRemMs)
                    put("remainingHours", frameRemHours)
                    put("canWatch", !blockedByScreen && !frameUnlocked && dailyTotal < dailyLimit)
                }
                val badgeObj = JSONObject().apply {
                    put("name", badgeName)
                    put("unlocked", badgeUnlocked)
                    put("permanent", true)
                    put("progress", badgeProgress)
                    put("target", AdConfig.SUPPORTER_BADGE_TARGET_ADS)
                    put("dailyCount", badgeDailyCount)
                    put("dailyLimit", badgeDailyLimit)
                    put("dailyLimitReached", badgeDailyCount >= badgeDailyLimit)
                    put("canWatch", !blockedByScreen && !badgeUnlocked && dailyTotal < dailyLimit && badgeDailyCount < badgeDailyLimit)
                }

                val itemsObj = JSONObject().apply {
                    put(AdConfig.ITEM_PREMIUM_THEMES, themesObj)
                    put(AdConfig.ITEM_PROFILE_FRAME, frameObj)
                    put(AdConfig.ITEM_SUPPORTER_BADGE, badgeObj)
                }
                root.put("items", itemsObj)
                root.toString()
            }
        } catch (_: Throwable) {
            "{}"
        }
    }

    fun isNetworkConnected(context: Context): Boolean {
        return try {
            val appCtx = context.applicationContext ?: context
            val cm = appCtx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                ?: return false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                val network = cm.activeNetwork ?: return false
                val caps = cm.getNetworkCapabilities(network) ?: return false
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            } else {
                @Suppress("DEPRECATION")
                cm.activeNetworkInfo?.isConnected == true
            }
        } catch (_: Throwable) {
            false
        }
    }
}
