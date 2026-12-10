package com.example.ads

import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.lifecycle.Lifecycle
import com.example.StudyApplication
import com.example.StudyNotificationHelper
import com.google.android.gms.ads.AdError
import com.google.android.gms.ads.AdRequest
import com.google.android.gms.ads.FullScreenContentCallback
import com.google.android.gms.ads.LoadAdError
import com.google.android.gms.ads.MobileAds
import com.google.android.gms.ads.RequestConfiguration
import com.google.android.gms.ads.interstitial.InterstitialAd
import com.google.android.gms.ads.interstitial.InterstitialAdLoadCallback
import com.google.android.gms.ads.rewarded.RewardedAd
import com.google.android.gms.ads.rewarded.RewardedAdLoadCallback
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.lang.ref.WeakReference

/**
 * Central AdMob manager for Study Timer ("Hamja Edu").
 * - Background MobileAds SDK init with maxAdContentRating = "G"
 * - Test device IDs list support from BuildConfig / properties
 * - UMP consent-gated ad loading
 * - Try/catch wrapped with exponential backoff (max 3 attempts) & cooldown recovery
 * - Prevents background impressions, double-shows, and Activity leaks
 */
object AdManager {
    private const val TAG = "AdManager"

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mainHandler = Handler(Looper.getMainLooper())

    @Volatile
    private var sdkInitialized = false

    @Volatile
    private var sdkInitializing = false

    @Volatile
    private var activityRef: WeakReference<Activity> = WeakReference(null)

    @Volatile
    private var interstitialAd: InterstitialAd? = null

    @Volatile
    private var interstitialLoading = false

    @Volatile
    private var interstitialShowing = false

    @Volatile
    private var interstitialRetryCount = 0

    @Volatile
    private var lastInterstitialGiveUpElapsed = 0L

    @Volatile
    private var rewardedAd: RewardedAd? = null

    @Volatile
    private var rewardedLoading = false

    @Volatile
    private var rewardedShowing = false

    @Volatile
    private var rewardedRetryCount = 0

    @Volatile
    private var lastRewardedGiveUpElapsed = 0L

    @Volatile
    var onRewardedAvailabilityChanged: ((Boolean) -> Unit)? = null

    // Start on "other" so banners stay hidden on auth/splash until logged-in dashboard loads
    private val _currentScreen = MutableStateFlow("other")
    val currentScreen: StateFlow<String> = _currentScreen.asStateFlow()

    private val _consentReady = MutableStateFlow(false)
    val consentReady: StateFlow<Boolean> = _consentReady.asStateFlow()

    private val _rewardedReady = MutableStateFlow(false)
    val rewardedReady: StateFlow<Boolean> = _rewardedReady.asStateFlow()

    private val _rewardActive = MutableStateFlow(false)
    val rewardActive: StateFlow<Boolean> = _rewardActive.asStateFlow()

    private fun setRewardedReady(ready: Boolean) {
        _rewardedReady.value = ready
        mainHandler.post {
            try {
                onRewardedAvailabilityChanged?.invoke(ready)
            } catch (_: Throwable) {
            }
        }
    }

    private fun isActivitySafeAndResumed(activity: Activity?): Boolean {
        if (activity == null || activity.isFinishing || activity.isDestroyed) return false
        if (!StudyApplication.isMainActivityForeground) return false
        if (activity is ComponentActivity) {
            return activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
        }
        return true
    }

    fun initializeSdkOnce(context: Context) {
        if (sdkInitialized || sdkInitializing) return
        sdkInitializing = true
        val appCtx = context.applicationContext ?: context
        AdPolicy.ensureInstallTimestamp(appCtx)
        scope.launch {
            try {
                val cfgBuilder = RequestConfiguration.Builder()
                    .setMaxAdContentRating(RequestConfiguration.MAX_AD_CONTENT_RATING_G)
                    .setTagForChildDirectedTreatment(RequestConfiguration.TAG_FOR_CHILD_DIRECTED_TREATMENT_UNSPECIFIED)
                    .setTagForUnderAgeOfConsent(RequestConfiguration.TAG_FOR_UNDER_AGE_OF_CONSENT_UNSPECIFIED)

                val testDevices = AdConfig.testDeviceIds()
                if (testDevices.isNotEmpty()) {
                    cfgBuilder.setTestDeviceIds(testDevices)
                }

                if (AdConfig.DEBUG_MODE) {
                    Log.i(
                        TAG,
                        "AdMob DEBUG_MODE=true (Google Test IDs). To add your phone as a test device, check Logcat for 'Ads: Use RequestConfiguration.Builder().setTestDeviceIds' and put IDs in ADMOB_TEST_DEVICE_IDS."
                    )
                }

                MobileAds.setRequestConfiguration(cfgBuilder.build())
                MobileAds.initialize(appCtx) {
                    sdkInitialized = true
                    sdkInitializing = false
                    mainHandler.post {
                        try {
                            refreshRewardState(appCtx)
                            if (ConsentManager.canRequestAds(appCtx)) {
                                _consentReady.value = true
                                preloadAll(appCtx)
                            }
                        } catch (t: Throwable) {
                            Log.w(TAG, "Post-init preload skipped: ${t.message}")
                        }
                    }
                }
            } catch (t: Throwable) {
                sdkInitializing = false
                Log.w(TAG, "MobileAds init skipped safely: ${t.message}")
            }
        }
    }

    fun attachActivity(activity: Activity) {
        try {
            activityRef = WeakReference(activity)
            AdPolicy.ensureInstallTimestamp(activity)
            refreshRewardState(activity)
            initializeSdkOnce(activity)

            ConsentManager.gatherConsent(activity) { canRequest ->
                mainHandler.post {
                    try {
                        _consentReady.value = canRequest
                        if (canRequest) {
                            preloadAll(activity)
                        }
                    } catch (t: Throwable) {
                        Log.w(TAG, "Consent post-callback skipped: ${t.message}")
                    }
                }
            }
        } catch (t: Throwable) {
            Log.w(TAG, "attachActivity failed safely: ${t.message}")
        }
    }

    fun detachActivity(activity: Activity) {
        try {
            if (activityRef.get() === activity) {
                activityRef.clear()
            }
        } catch (_: Throwable) {
        }
    }

    fun setAdContext(screen: String?) {
        try {
            val normalized = AdPolicy.normalizeScreen(screen)
            _currentScreen.value = normalized
            val act = activityRef.get()
            if (act != null && ConsentManager.canRequestAds(act) && AdPolicy.isNetworkConnected(act)) {
                val now = SystemClock.elapsedRealtime()
                if (interstitialAd == null && !interstitialLoading &&
                    (lastInterstitialGiveUpElapsed == 0L || (now - lastInterstitialGiveUpElapsed) >= AdConfig.PRELOAD_RETRY_RESUME_COOLDOWN_MS)
                ) {
                    interstitialRetryCount = 0
                    loadInterstitial(act)
                }
                if (rewardedAd == null && !rewardedLoading &&
                    (lastRewardedGiveUpElapsed == 0L || (now - lastRewardedGiveUpElapsed) >= AdConfig.PRELOAD_RETRY_RESUME_COOLDOWN_MS)
                ) {
                    rewardedRetryCount = 0
                    loadRewarded(act)
                }
            }
        } catch (_: Throwable) {
        }
    }

    fun refreshRewardState(context: Context) {
        try {
            _rewardActive.value = AdPolicy.isRewardActive(context)
        } catch (_: Throwable) {
        }
    }

    fun preloadAll(context: Context) {
        loadInterstitial(context)
        loadRewarded(context)
    }

    fun loadInterstitial(context: Context) {
        try {
            val appCtx = context.applicationContext ?: context
            if (interstitialAd != null || interstitialLoading) return
            if (!ConsentManager.canRequestAds(appCtx) || !AdPolicy.isNetworkConnected(appCtx)) return

            interstitialLoading = true
            mainHandler.post {
                try {
                    val request = AdRequest.Builder().build()
                    InterstitialAd.load(
                        appCtx,
                        AdConfig.interstitialAdUnitId,
                        request,
                        object : InterstitialAdLoadCallback() {
                            override fun onAdLoaded(ad: InterstitialAd) {
                                interstitialAd = ad
                                interstitialLoading = false
                                interstitialRetryCount = 0
                                lastInterstitialGiveUpElapsed = 0L
                            }

                            override fun onAdFailedToLoad(error: LoadAdError) {
                                interstitialAd = null
                                interstitialLoading = false
                                Log.w(TAG, "Interstitial failed to load (code=${error.code}): ${error.message}")
                                scheduleInterstitialRetry(appCtx)
                            }
                        }
                    )
                } catch (t: Throwable) {
                    interstitialLoading = false
                    Log.w(TAG, "Interstitial load exception: ${t.message}")
                }
            }
        } catch (t: Throwable) {
            interstitialLoading = false
            Log.w(TAG, "loadInterstitial outer exception: ${t.message}")
        }
    }

    private fun scheduleInterstitialRetry(context: Context) {
        if (interstitialRetryCount >= AdConfig.RETRY_BACKOFF_MS.size) {
            lastInterstitialGiveUpElapsed = SystemClock.elapsedRealtime()
            return
        }
        val delayMs = AdConfig.RETRY_BACKOFF_MS[interstitialRetryCount]
        interstitialRetryCount++
        mainHandler.postDelayed({
            try {
                if (AdPolicy.isNetworkConnected(context)) {
                    loadInterstitial(context)
                }
            } catch (_: Throwable) {
            }
        }, delayMs)
    }

    fun loadRewarded(context: Context) {
        try {
            val appCtx = context.applicationContext ?: context
            if (rewardedAd != null || rewardedLoading) return
            if (!ConsentManager.canRequestAds(appCtx) || !AdPolicy.isNetworkConnected(appCtx)) return

            rewardedLoading = true
            mainHandler.post {
                try {
                    val request = AdRequest.Builder().build()
                    RewardedAd.load(
                        appCtx,
                        AdConfig.rewardedAdUnitId,
                        request,
                        object : RewardedAdLoadCallback() {
                            override fun onAdLoaded(ad: RewardedAd) {
                                rewardedAd = ad
                                rewardedLoading = false
                                rewardedRetryCount = 0
                                lastRewardedGiveUpElapsed = 0L
                                setRewardedReady(true)
                            }

                            override fun onAdFailedToLoad(error: LoadAdError) {
                                rewardedAd = null
                                rewardedLoading = false
                                setRewardedReady(false)
                                Log.w(TAG, "Rewarded failed to load (code=${error.code}): ${error.message}")
                                scheduleRewardedRetry(appCtx)
                            }
                        }
                    )
                } catch (t: Throwable) {
                    rewardedLoading = false
                    setRewardedReady(false)
                    Log.w(TAG, "Rewarded load exception: ${t.message}")
                }
            }
        } catch (t: Throwable) {
            rewardedLoading = false
            Log.w(TAG, "loadRewarded outer exception: ${t.message}")
        }
    }

    private fun scheduleRewardedRetry(context: Context) {
        if (rewardedRetryCount >= AdConfig.RETRY_BACKOFF_MS.size) {
            lastRewardedGiveUpElapsed = SystemClock.elapsedRealtime()
            return
        }
        val delayMs = AdConfig.RETRY_BACKOFF_MS[rewardedRetryCount]
        rewardedRetryCount++
        mainHandler.postDelayed({
            try {
                if (AdPolicy.isNetworkConnected(context)) {
                    loadRewarded(context)
                }
            } catch (_: Throwable) {
            }
        }, delayMs)
    }

    fun onSessionCompleted(fallbackContext: Context, sessionDurationSec: Long = 0L) {
        mainHandler.post {
            try {
                val ctx = activityRef.get() ?: fallbackContext
                AdPolicy.recordSessionCompleted(ctx)

                val activity = activityRef.get()
                if (!isActivitySafeAndResumed(activity) || activity == null) {
                    return@post
                }
                if (interstitialShowing || rewardedShowing) {
                    return@post
                }
                if (!ConsentManager.canRequestAds(activity)) {
                    return@post
                }
                if (!AdPolicy.canShowInterstitial(activity, _currentScreen.value, sessionDurationSec)) {
                    loadInterstitial(activity)
                    return@post
                }
                val ad = interstitialAd
                if (ad == null) {
                    loadInterstitial(activity)
                    return@post
                }

                // Final safety re-check right before showing to prevent background/meaningless impressions
                if (!isActivitySafeAndResumed(activity)) {
                    return@post
                }

                var wasClicked = false
                interstitialShowing = true
                ad.fullScreenContentCallback = object : FullScreenContentCallback() {
                    override fun onAdShowedFullScreenContent() {
                        AdPolicy.recordInterstitialShown(activity)
                        interstitialAd = null
                    }

                    override fun onAdClicked() {
                        wasClicked = true
                    }

                    override fun onAdDismissedFullScreenContent() {
                        interstitialShowing = false
                        interstitialAd = null
                        AdPolicy.recordInterstitialOutcome(activity, wasClicked)
                        interstitialRetryCount = 0
                        loadInterstitial(activity)
                    }

                    override fun onAdFailedToShowFullScreenContent(adError: AdError) {
                        Log.w(TAG, "Interstitial failed to show: ${adError.message}")
                        interstitialShowing = false
                        interstitialAd = null
                        interstitialRetryCount = 0
                        loadInterstitial(activity)
                    }
                }
                ad.show(activity)
            } catch (t: Throwable) {
                interstitialShowing = false
                Log.w(TAG, "onSessionCompleted interstitial skipped safely: ${t.message}")
                try {
                    loadInterstitial(fallbackContext)
                } catch (_: Throwable) {
                }
            }
        }
    }

    fun showPrivacyOptionsForm(fallbackContext: Context, onComplete: (Boolean) -> Unit = {}) {
        mainHandler.post {
            try {
                val activity = activityRef.get()
                if (activity == null || activity.isFinishing || activity.isDestroyed) {
                    onComplete(false)
                    return@post
                }
                ConsentManager.showPrivacyOptionsForm(activity) { canReq ->
                    _consentReady.value = canReq
                    if (canReq) preloadAll(activity)
                    onComplete(canReq)
                }
            } catch (t: Throwable) {
                Log.w(TAG, "showPrivacyOptionsForm skipped: ${t.message}")
                onComplete(false)
            }
        }
    }

    fun requestUnlock(
        fallbackContext: Context,
        rawItemKey: String?,
        onUnlockResult: (itemKey: String, justUnlocked: Boolean, statusJson: String) -> Unit,
        onStatusMessage: (message: String, isError: Boolean) -> Unit
    ) {
        mainHandler.post {
            try {
                val activity = activityRef.get()
                val ctxForLang = activity ?: fallbackContext
                val bn = try {
                    StudyNotificationHelper.isBn(ctxForLang)
                } catch (_: Throwable) {
                    true
                }
                val itemKey = AdPolicy.normalizeItemKey(rawItemKey)

                if (!isActivitySafeAndResumed(activity) || activity == null) {
                    return@post
                }
                if (rewardedShowing || interstitialShowing) {
                    return@post
                }
                if (AdPolicy.isRewardedBlockedScreen(_currentScreen.value)) {
                    onStatusMessage(
                        if (bn) "টাইমার, কল বা চ্যাট চলাকালীন বিজ্ঞাপন দেখানো হয় না।" else "Ads are paused during an active timer, call, or chat.",
                        false
                    )
                    return@post
                }
                if (!AdPolicy.isNetworkConnected(activity)) {
                    onStatusMessage(
                        if (bn) "বিজ্ঞাপন দেখতে ইন্টারনেট সংযোগ চালু করুন।" else "Connect to the internet to watch a rewarded ad.",
                        true
                    )
                    return@post
                }
                if (!ConsentManager.canRequestAds(activity)) {
                    onStatusMessage(
                        if (bn) "বিজ্ঞাপন প্রদর্শনের অনুমতি প্রস্তুত নয়।" else "Ad consent is not ready yet.",
                        true
                    )
                    return@post
                }
                if (!AdPolicy.canRequestRewarded(activity)) {
                    val maxTotal = AdPolicy.maxRewardedPerDay()
                    onStatusMessage(
                        if (bn) "আজকের সর্বোচ্চ ${maxTotal}টি রিওয়ার্ড বিজ্ঞাপন দেখা হয়ে গেছে।" else "Daily limit of $maxTotal rewarded ads reached.",
                        true
                    )
                    return@post
                }
                if (!AdPolicy.canRequestUnlockItem(activity, itemKey, _currentScreen.value)) {
                    if (itemKey == AdConfig.ITEM_SUPPORTER_BADGE && !AdPolicy.isUnlocked(activity, itemKey)) {
                        val badgeDaily = AdPolicy.maxBadgeAdsPerDay()
                        onStatusMessage(
                            if (bn) "ব্যাজের জন্য আজ সর্বোচ্চ ${badgeDaily}টি বিজ্ঞাপন দেখা হয়ে গেছে। আগামীকাল বাকিটা দেখতে পারবেন!" else "Daily badge limit of $badgeDaily ads reached. Continue tomorrow!",
                            false
                        )
                    } else {
                        onUnlockResult(
                            itemKey,
                            false,
                            AdPolicy.getUnlockStatusJson(activity, _rewardedReady.value, _currentScreen.value)
                        )
                    }
                    return@post
                }

                val ad = rewardedAd
                if (ad == null) {
                    rewardedRetryCount = 0
                    loadRewarded(activity)
                    onStatusMessage(
                        if (bn) "বিজ্ঞাপন লোড হচ্ছে, কয়েক সেকেন্ড পর আবার চেষ্টা করুন।" else "Ad is loading, please try again in a few seconds.",
                        false
                    )
                    return@post
                }

                var earned = false
                rewardedShowing = true
                ad.fullScreenContentCallback = object : FullScreenContentCallback() {
                    override fun onAdShowedFullScreenContent() {
                        rewardedAd = null
                        setRewardedReady(false)
                    }

                    override fun onAdDismissedFullScreenContent() {
                        rewardedShowing = false
                        rewardedAd = null
                        setRewardedReady(false)
                        rewardedRetryCount = 0
                        loadRewarded(activity)
                        if (!earned) {
                            onStatusMessage(
                                if (bn) "পুরস্কার পেতে বিজ্ঞাপনটি শেষ পর্যন্ত দেখুন।" else "Please watch the full ad to earn the unlock.",
                                false
                            )
                        }
                    }

                    override fun onAdFailedToShowFullScreenContent(adError: AdError) {
                        Log.w(TAG, "Rewarded failed to show: ${adError.message}")
                        rewardedShowing = false
                        rewardedAd = null
                        setRewardedReady(false)
                        rewardedRetryCount = 0
                        loadRewarded(activity)
                        onStatusMessage(
                            if (bn) "এই মুহূর্তে বিজ্ঞাপন দেখানো যায়নি, আবার চেষ্টা করুন।" else "Unable to display ad right now, please try again.",
                            true
                        )
                    }
                }

                ad.show(activity) {
                    earned = true
                    val result = AdPolicy.recordUnlockAdWatched(
                        context = activity,
                        rawItemKey = itemKey,
                        rewardedReady = false,
                        currentScreen = _currentScreen.value
                    )
                    refreshRewardState(activity)
                    onUnlockResult(itemKey, result.justUnlocked, result.statusJson)
                }
            } catch (t: Throwable) {
                rewardedShowing = false
                Log.w(TAG, "requestUnlock skipped safely: ${t.message}")
            }
        }
    }

    fun requestRewarded(
        fallbackContext: Context,
        onRewardEarned: (remainingMinutes: Int) -> Unit,
        onStatusMessage: (message: String, isError: Boolean) -> Unit
    ) {
        requestUnlock(
            fallbackContext = fallbackContext,
            rawItemKey = AdConfig.ITEM_PREMIUM_THEMES,
            onUnlockResult = { _, _, _ ->
                val remMins = AdPolicy.remainingRewardMinutes(fallbackContext)
                onRewardEarned(remMins)
            },
            onStatusMessage = onStatusMessage
        )
    }
}
