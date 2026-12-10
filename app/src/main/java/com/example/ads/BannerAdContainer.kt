package com.example.ads

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.os.SystemClock
import android.util.DisplayMetrics
import android.util.Log
import android.view.View
import android.view.ViewGroup
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.android.gms.ads.AdListener
import com.google.android.gms.ads.AdRequest
import com.google.android.gms.ads.AdSize
import com.google.android.gms.ads.AdView
import com.google.android.gms.ads.LoadAdError
import kotlin.math.roundToInt

private const val BANNER_TAG = "BannerAdContainer"

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun BannerAdContainer(
    currentScreen: String,
    consentReady: Boolean,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val isImeOpen = WindowInsets.isImeVisible
    val isAllowedScreen = remember(currentScreen) {
        AdPolicy.isBannerAllowedOnScreen(currentScreen)
    }

    var isOnline by remember { mutableStateOf(AdPolicy.isNetworkConnected(context)) }
    var adLoaded by remember { mutableStateOf(false) }
    var lastLoadAttemptElapsed by remember { mutableLongStateOf(0L) }

    LaunchedEffect(currentScreen, consentReady) {
        isOnline = AdPolicy.isNetworkConnected(context)
    }

    val shouldShow = consentReady && isAllowedScreen && !isImeOpen && isOnline

    val adView = remember(consentReady) {
        if (!consentReady) return@remember null
        try {
            val hostActivity = context.findActivity()
            val adSize = computeAdaptiveBannerSize(hostActivity ?: context)
            AdView(context).apply {
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                )
                visibility = View.GONE
                adUnitId = AdConfig.bannerAdUnitId
                setAdSize(adSize)
                adListener = object : AdListener() {
                    override fun onAdLoaded() {
                        adLoaded = true
                        visibility = View.VISIBLE
                    }

                    override fun onAdFailedToLoad(error: LoadAdError) {
                        adLoaded = false
                        visibility = View.GONE
                        Log.w(BANNER_TAG, "Banner failed to load (code=${error.code}): ${error.message}")
                    }
                }
                if (AdPolicy.isNetworkConnected(context)) {
                    lastLoadAttemptElapsed = SystemClock.elapsedRealtime()
                    loadAd(AdRequest.Builder().build())
                }
            }
        } catch (t: Throwable) {
            Log.w(BANNER_TAG, "Banner creation skipped cleanly: ${t.message}")
            null
        }
    }

    DisposableEffect(lifecycleOwner, adView) {
        val observer = LifecycleEventObserver { _, event ->
            try {
                when (event) {
                    Lifecycle.Event.ON_RESUME -> {
                        isOnline = AdPolicy.isNetworkConnected(context)
                        if (shouldShow && adLoaded) adView?.resume()
                    }
                    Lifecycle.Event.ON_PAUSE -> adView?.pause()
                    Lifecycle.Event.ON_DESTROY -> adView?.destroy()
                    else -> Unit
                }
            } catch (_: Throwable) {
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            try {
                adView?.destroy()
            } catch (_: Throwable) {
            }
        }
    }

    LaunchedEffect(shouldShow, adView) {
        val view = adView ?: return@LaunchedEffect
        try {
            if (shouldShow) {
                view.resume()
                if (adLoaded) {
                    view.visibility = View.VISIBLE
                } else {
                    view.visibility = View.GONE
                    val now = SystemClock.elapsedRealtime()
                    if (AdPolicy.isNetworkConnected(context) &&
                        (lastLoadAttemptElapsed == 0L || (now - lastLoadAttemptElapsed) >= AdConfig.BANNER_RETRY_MIN_INTERVAL_MS)
                    ) {
                        lastLoadAttemptElapsed = now
                        view.loadAd(AdRequest.Builder().build())
                    }
                }
            } else {
                view.visibility = View.GONE
                view.pause()
            }
        } catch (_: Throwable) {
        }
    }

    if (adView != null && shouldShow) {
        Box(
            modifier = modifier
                .fillMaxWidth()
                .wrapContentHeight()
                .padding(top = if (adLoaded) 16.dp else 0.dp)
                .testTag("admob_banner_container"),
            contentAlignment = Alignment.Center
        ) {
            AndroidView(
                modifier = Modifier
                    .fillMaxWidth()
                    .wrapContentHeight(),
                factory = { adView },
                update = { view ->
                    try {
                        view.visibility = if (adLoaded && shouldShow) View.VISIBLE else View.GONE
                    } catch (_: Throwable) {
                    }
                }
            )
        }
    }
}

private fun computeAdaptiveBannerSize(context: Context): AdSize {
    return try {
        val metrics: DisplayMetrics = context.resources.displayMetrics
        val widthPx = metrics.widthPixels.toFloat().coerceAtLeast(320f)
        val density = metrics.density.coerceAtLeast(1f)
        val adWidthDp = (widthPx / density).roundToInt().coerceAtLeast(320)
        AdSize.getCurrentOrientationAnchoredAdaptiveBannerAdSize(context, adWidthDp)
    } catch (_: Throwable) {
        AdSize.BANNER
    }
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}
