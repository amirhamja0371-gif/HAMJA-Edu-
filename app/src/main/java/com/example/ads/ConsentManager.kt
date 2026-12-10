package com.example.ads

import android.app.Activity
import android.content.Context
import android.util.Log
import com.google.android.ump.ConsentInformation
import com.google.android.ump.ConsentRequestParameters
import com.google.android.ump.UserMessagingPlatform

/**
 * Google User Messaging Platform (UMP) consent wrapper.
 * Fully exception-safe so consent/network issues never block or crash the app.
 */
object ConsentManager {
    private const val TAG = "ConsentManager"

    fun canRequestAds(context: Context): Boolean {
        return try {
            val appCtx = context.applicationContext ?: context
            UserMessagingPlatform.getConsentInformation(appCtx).canRequestAds()
        } catch (_: Throwable) {
            false
        }
    }

    fun isPrivacyOptionsRequired(context: Context): Boolean {
        return try {
            val appCtx = context.applicationContext ?: context
            UserMessagingPlatform.getConsentInformation(appCtx).privacyOptionsRequirementStatus ==
                ConsentInformation.PrivacyOptionsRequirementStatus.REQUIRED
        } catch (_: Throwable) {
            false
        }
    }

    fun gatherConsent(activity: Activity, onConsentComplete: (canRequestAds: Boolean) -> Unit) {
        try {
            val consentInfo = UserMessagingPlatform.getConsentInformation(activity)
            val params = ConsentRequestParameters.Builder()
                .setTagForUnderAgeOfConsent(false)
                .build()

            consentInfo.requestConsentInfoUpdate(
                activity,
                params,
                {
                    try {
                        UserMessagingPlatform.loadAndShowConsentFormIfRequired(activity) { formError ->
                            if (formError != null) {
                                Log.w(TAG, "UMP form error (${formError.errorCode}): ${formError.message}")
                            }
                            onConsentComplete(canRequestAds(activity))
                        }
                    } catch (t: Throwable) {
                        Log.w(TAG, "UMP show form skipped: ${t.message}")
                        onConsentComplete(canRequestAds(activity))
                    }
                },
                { requestError ->
                    Log.w(TAG, "UMP update error (${requestError.errorCode}): ${requestError.message}")
                    onConsentComplete(canRequestAds(activity))
                }
            )
        } catch (t: Throwable) {
            Log.w(TAG, "UMP gatherConsent failed safely: ${t.message}")
            onConsentComplete(false)
        }
    }

    fun showPrivacyOptionsForm(activity: Activity, onDismissed: (Boolean) -> Unit = {}) {
        try {
            UserMessagingPlatform.showPrivacyOptionsForm(activity) { formError ->
                if (formError != null) {
                    Log.w(TAG, "UMP privacy options error (${formError.errorCode}): ${formError.message}")
                }
                onDismissed(canRequestAds(activity))
            }
        } catch (t: Throwable) {
            Log.w(TAG, "UMP privacy options unavailable: ${t.message}")
            onDismissed(false)
        }
    }
}
