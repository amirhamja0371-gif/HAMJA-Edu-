package com.example

import android.Manifest
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothHeadset
import android.bluetooth.BluetoothManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject

class CallAudioManager(
    context: Context,
    private val onDevicesChanged: (String) -> Unit,
    private val onVolumeChanged: (Int) -> Unit
) {
    private val appCtx: Context = context.applicationContext ?: context
    private val audioManager = appCtx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    private val powerManager = appCtx.getSystemService(Context.POWER_SERVICE) as? PowerManager
    private val mainHandler = Handler(Looper.getMainLooper())

    @Volatile
    var isInCallMode: Boolean = false
        private set

    @Volatile
    var isVideoCallMode: Boolean = false
        private set

    @Volatile
    private var activeRoute: String = "earpiece"

    private var previousAudioMode: Int = AudioManager.MODE_NORMAL
    private var focusRequest: AudioFocusRequest? = null
    private var proximityWakeLock: PowerManager.WakeLock? = null
    private var audioDeviceCallback: AudioDeviceCallback? = null
    private var volumeObserver: ContentObserver? = null
    private var headsetReceiver: BroadcastReceiver? = null
    private var listenersRegistered = false
    private var lastNotifiedVol = -1

    private val audioFocusListener = AudioManager.OnAudioFocusChangeListener { }

    fun setVideoCallMode(isVideo: Boolean) {
        isVideoCallMode = isVideo
        if (isVideo) {
            stopProximity()
        } else if (isInCallMode && activeRoute == "earpiece") {
            startProximity()
        }
    }

    fun setCallAudioMode(inCall: Boolean) {
        try {
            val am = audioManager ?: return
            if (inCall) {
                if (!isInCallMode) {
                    previousAudioMode = try { am.mode } catch (_: Throwable) { AudioManager.MODE_NORMAL }
                    isInCallMode = true
                    requestCallAudioFocus(am)
                    am.mode = AudioManager.MODE_IN_COMMUNICATION
                    registerDynamicAudioListeners(am)
                    val initial = pickBestInitialRoute()
                    applyAudioRouteInternal(initial)
                }
            } else {
                isInCallMode = false
                isVideoCallMode = false
                stopProximity()
                unregisterDynamicAudioListeners(am)
                clearCommunicationRouting(am)
                try {
                    am.mode = AudioManager.MODE_NORMAL
                } catch (_: Throwable) {
                }
                abandonCallAudioFocus(am)
                activeRoute = "earpiece"
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(appCtx, "CallAudioSetMode", t)
        }
    }

    fun setAudioDevice(type: String) {
        try {
            val clean = when (type) {
                "speaker", "bluetooth", "wired", "earpiece" -> type
                else -> "earpiece"
            }
            applyAudioRouteInternal(clean)
            if (clean == "earpiece" && isInCallMode && !isVideoCallMode) {
                startProximity()
            } else {
                stopProximity()
            }
            notifyDevicesChanged()
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(appCtx, "CallAudioSetDevice", t)
        }
    }

    fun setSpeakerphone(on: Boolean) {
        setAudioDevice(if (on) "speaker" else "earpiece")
    }

    fun isSpeakerphoneOn(): Boolean {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val comm = audioManager?.communicationDevice
                comm?.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER || activeRoute == "speaker"
            } else {
                @Suppress("DEPRECATION")
                audioManager?.isSpeakerphoneOn == true || activeRoute == "speaker"
            }
        } catch (_: Throwable) {
            activeRoute == "speaker"
        }
    }

    fun getAudioDevicesJson(): String {
        return try {
            val info = inspectAvailableDevices()
            val arr = JSONArray()
            info.devices.forEach { arr.put(it) }
            JSONObject().apply {
                put("active", activeRoute)
                put("devices", arr)
                put("bluetoothName", info.bluetoothName)
                put("wiredName", info.wiredName)
            }.toString()
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(appCtx, "CallAudioGetDevices", t)
            "{\"active\":\"earpiece\",\"devices\":[\"earpiece\",\"speaker\"],\"bluetoothName\":\"\",\"wiredName\":\"\"}"
        }
    }

    fun getCallVolumePercent(): Int {
        return try {
            val am = audioManager ?: return 80
            val max = am.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL).coerceAtLeast(1)
            val min = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                am.getStreamMinVolume(AudioManager.STREAM_VOICE_CALL).coerceIn(0, max - 1)
            } else 0
            val cur = am.getStreamVolume(AudioManager.STREAM_VOICE_CALL).coerceIn(min, max)
            val span = (max - min).coerceAtLeast(1)
            (((cur - min) * 100f) / span).toInt().coerceIn(0, 100)
        } catch (_: Throwable) {
            80
        }
    }

    fun setCallVolumePercent(percent: Int) {
        try {
            val am = audioManager ?: return
            val clamped = percent.coerceIn(0, 100)
            val max = am.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL).coerceAtLeast(1)
            val min = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                am.getStreamMinVolume(AudioManager.STREAM_VOICE_CALL).coerceIn(0, max - 1)
            } else 0
            val target = min + Math.round(((max - min) * clamped) / 100f)
            am.setStreamVolume(AudioManager.STREAM_VOICE_CALL, target.coerceIn(min, max), 0)
            lastNotifiedVol = clamped
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(appCtx, "CallAudioSetVol", t)
        }
    }

    fun adjustVolumeFromKey(direction: Int): Int {
        return try {
            val am = audioManager ?: return getCallVolumePercent()
            am.adjustStreamVolume(
                AudioManager.STREAM_VOICE_CALL,
                direction,
                AudioManager.FLAG_SHOW_UI
            )
            val pct = getCallVolumePercent()
            lastNotifiedVol = pct
            onVolumeChanged(pct)
            pct
        } catch (_: Throwable) {
            getCallVolumePercent()
        }
    }

    fun startProximity() {
        try {
            if (!isInCallMode || isVideoCallMode || activeRoute != "earpiece") {
                stopProximity()
                return
            }
            val pm = powerManager ?: return
            if (proximityWakeLock == null) {
                if (pm.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) {
                    proximityWakeLock = pm.newWakeLock(
                        PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK,
                        "HamjaEdu::CallProximity"
                    ).apply { setReferenceCounted(false) }
                }
            }
            if (proximityWakeLock?.isHeld == false) {
                proximityWakeLock?.acquire(4 * 3600 * 1000L)
            }
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(appCtx, "CallAudioStartProx", t)
        }
    }

    fun stopProximity() {
        try {
            val wl = proximityWakeLock ?: return
            if (wl.isHeld) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    wl.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY)
                } else {
                    wl.release()
                }
            }
        } catch (_: Throwable) {
            try {
                if (proximityWakeLock?.isHeld == true) proximityWakeLock?.release()
            } catch (_: Throwable) {
            }
        }
    }

    fun release() {
        setCallAudioMode(false)
    }

    private data class DeviceSnapshot(
        val devices: List<String>,
        val bluetoothName: String,
        val wiredName: String
    )

    private fun inspectAvailableDevices(): DeviceSnapshot {
        val list = mutableListOf("earpiece", "speaker")
        var btName = ""
        var wiredName = ""
        val am = audioManager ?: return DeviceSnapshot(list, btName, wiredName)

        var hasBt = false
        var hasWired = false

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val commDevs = am.availableCommunicationDevices
                for (dev in commDevs) {
                    when (dev.type) {
                        AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
                        AudioDeviceInfo.TYPE_BLE_HEADSET,
                        AudioDeviceInfo.TYPE_HEARING_AID -> {
                            hasBt = true
                            if (btName.isBlank()) {
                                val pname = dev.productName?.toString()?.trim() ?: ""
                                if (pname.isNotEmpty()) btName = pname
                            }
                        }
                        AudioDeviceInfo.TYPE_WIRED_HEADSET,
                        AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
                        AudioDeviceInfo.TYPE_USB_HEADSET -> {
                            hasWired = true
                            if (wiredName.isBlank()) {
                                val pname = dev.productName?.toString()?.trim() ?: ""
                                if (pname.isNotEmpty()) wiredName = pname
                            }
                        }
                    }
                }
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                val outs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
                for (dev in outs) {
                    when (dev.type) {
                        AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
                        AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> {
                            hasBt = true
                            if (btName.isBlank()) btName = dev.productName?.toString()?.trim() ?: ""
                        }
                        AudioDeviceInfo.TYPE_WIRED_HEADSET,
                        AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
                        AudioDeviceInfo.TYPE_USB_HEADSET -> {
                            hasWired = true
                            if (wiredName.isBlank()) wiredName = dev.productName?.toString()?.trim() ?: ""
                        }
                    }
                }
            } else {
                @Suppress("DEPRECATION")
                if (am.isWiredHeadsetOn) hasWired = true
                @Suppress("DEPRECATION")
                if (am.isBluetoothScoAvailableOffCall) hasBt = true
            }

            if (hasBt && btName.isBlank()) {
                btName = readBluetoothHeadsetNameSafe()
            }
        } catch (_: Throwable) {
        }

        if (hasBt) list.add("bluetooth")
        if (hasWired) list.add("wired")
        return DeviceSnapshot(list, btName, wiredName)
    }

    private fun readBluetoothHeadsetNameSafe(): String {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                ContextCompat.checkSelfPermission(appCtx, Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED
            ) {
                return ""
            }
            val bm = appCtx.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
            val adapter: BluetoothAdapter? = bm?.adapter
            if (adapter != null && adapter.isEnabled) {
                val state = adapter.getProfileConnectionState(android.bluetooth.BluetoothProfile.HEADSET)
                if (state == android.bluetooth.BluetoothProfile.STATE_CONNECTED) {
                    @Suppress("MissingPermission")
                    val bonded = adapter.bondedDevices
                    bonded?.firstOrNull()?.name ?: ""
                } else ""
            } else ""
        } catch (_: Throwable) {
            ""
        }
    }

    private fun pickBestInitialRoute(): String {
        val snap = inspectAvailableDevices()
        return when {
            snap.devices.contains("bluetooth") -> "bluetooth"
            snap.devices.contains("wired") -> "wired"
            isVideoCallMode && snap.devices.contains("speaker") -> "speaker"
            else -> "earpiece"
        }
    }

    private fun applyAudioRouteInternal(route: String) {
        val am = audioManager ?: return
        activeRoute = route

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                val targetTypes = when (route) {
                    "speaker" -> listOf(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)
                    "bluetooth" -> listOf(
                        AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
                        AudioDeviceInfo.TYPE_BLE_HEADSET,
                        AudioDeviceInfo.TYPE_HEARING_AID
                    )
                    "wired" -> listOf(
                        AudioDeviceInfo.TYPE_WIRED_HEADSET,
                        AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
                        AudioDeviceInfo.TYPE_USB_HEADSET
                    )
                    else -> listOf(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE)
                }
                val match = am.availableCommunicationDevices.firstOrNull { it.type in targetTypes }
                if (match != null) {
                    am.setCommunicationDevice(match)
                    return
                }
            } catch (_: Throwable) {
            }
        }

        // Legacy fallback (< Android 12 or device missing from communicationDevices list)
        try {
            @Suppress("DEPRECATION")
            when (route) {
                "speaker" -> {
                    if (am.isBluetoothScoOn) {
                        am.stopBluetoothSco()
                        am.isBluetoothScoOn = false
                    }
                    am.isSpeakerphoneOn = true
                }
                "bluetooth" -> {
                    am.isSpeakerphoneOn = false
                    val btAllowed = Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
                        ContextCompat.checkSelfPermission(appCtx, Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED
                    if (btAllowed) {
                        am.startBluetoothSco()
                        am.isBluetoothScoOn = true
                    }
                }
                else -> {
                    if (am.isBluetoothScoOn) {
                        am.stopBluetoothSco()
                        am.isBluetoothScoOn = false
                    }
                    am.isSpeakerphoneOn = false
                }
            }
        } catch (_: Throwable) {
        }
    }

    private fun clearCommunicationRouting(am: AudioManager) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                am.clearCommunicationDevice()
            }
        } catch (_: Throwable) {
        }
        try {
            @Suppress("DEPRECATION")
            if (am.isBluetoothScoOn) {
                am.stopBluetoothSco()
                am.isBluetoothScoOn = false
            }
            @Suppress("DEPRECATION")
            am.isSpeakerphoneOn = false
        } catch (_: Throwable) {
        }
    }

    private fun requestCallAudioFocus(am: AudioManager) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
                val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                    .setAudioAttributes(attrs)
                    .setAcceptsDelayedFocusGain(true)
                    .setOnAudioFocusChangeListener(audioFocusListener)
                    .build()
                focusRequest = req
                am.requestAudioFocus(req)
            } else {
                @Suppress("DEPRECATION")
                am.requestAudioFocus(
                    audioFocusListener,
                    AudioManager.STREAM_VOICE_CALL,
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
                )
            }
        } catch (_: Throwable) {
        }
    }

    private fun abandonCallAudioFocus(am: AudioManager) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                focusRequest?.let { am.abandonAudioFocusRequest(it) }
                focusRequest = null
            } else {
                @Suppress("DEPRECATION")
                am.abandonAudioFocus(audioFocusListener)
            }
        } catch (_: Throwable) {
        }
    }

    private fun registerDynamicAudioListeners(am: AudioManager) {
        if (listenersRegistered) return
        listenersRegistered = true

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                val cb = object : AudioDeviceCallback() {
                    override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
                        if (!isInCallMode) return
                        val snap = inspectAvailableDevices()
                        if (addedDevices != null) {
                            val hasNewBt = addedDevices.any {
                                it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
                                    it.type == AudioDeviceInfo.TYPE_BLE_HEADSET
                            }
                            val hasNewWired = addedDevices.any {
                                it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
                                    it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
                                    it.type == AudioDeviceInfo.TYPE_USB_HEADSET
                            }
                            when {
                                hasNewBt && snap.devices.contains("bluetooth") -> setAudioDevice("bluetooth")
                                hasNewWired && snap.devices.contains("wired") -> setAudioDevice("wired")
                                else -> notifyDevicesChanged()
                            }
                        } else {
                            notifyDevicesChanged()
                        }
                    }

                    override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
                        if (!isInCallMode) return
                        val snap = inspectAvailableDevices()
                        if (!snap.devices.contains(activeRoute)) {
                            val next = when {
                                snap.devices.contains("bluetooth") -> "bluetooth"
                                snap.devices.contains("wired") -> "wired"
                                else -> "earpiece"
                            }
                            setAudioDevice(next)
                        } else {
                            notifyDevicesChanged()
                        }
                    }
                }
                audioDeviceCallback = cb
                am.registerAudioDeviceCallback(cb, mainHandler)
            } catch (_: Throwable) {
            }
        }

        try {
            val rx = object : BroadcastReceiver() {
                override fun onReceive(context: Context?, intent: Intent?) {
                    if (!isInCallMode || intent == null) return
                    when (intent.action) {
                        Intent.ACTION_HEADSET_PLUG -> {
                            val state = intent.getIntExtra("state", -1)
                            if (state == 1) {
                                setAudioDevice("wired")
                            } else if (state == 0 && activeRoute == "wired") {
                                setAudioDevice("earpiece")
                            }
                        }
                        BluetoothHeadset.ACTION_CONNECTION_STATE_CHANGED -> {
                            val state = intent.getIntExtra(
                                BluetoothHeadset.EXTRA_STATE,
                                BluetoothHeadset.STATE_DISCONNECTED
                            )
                            if (state == BluetoothHeadset.STATE_CONNECTED) {
                                setAudioDevice("bluetooth")
                            } else if (state == BluetoothHeadset.STATE_DISCONNECTED && activeRoute == "bluetooth") {
                                val snap = inspectAvailableDevices()
                                setAudioDevice(if (snap.devices.contains("wired")) "wired" else "earpiece")
                            }
                        }
                    }
                }
            }
            headsetReceiver = rx
            val filter = IntentFilter().apply {
                addAction(Intent.ACTION_HEADSET_PLUG)
                addAction(BluetoothHeadset.ACTION_CONNECTION_STATE_CHANGED)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                appCtx.registerReceiver(rx, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                appCtx.registerReceiver(rx, filter)
            }
        } catch (_: Throwable) {
        }

        try {
            val obs = object : ContentObserver(mainHandler) {
                override fun onChange(selfChange: Boolean) {
                    if (!isInCallMode) return
                    val pct = getCallVolumePercent()
                    if (pct != lastNotifiedVol) {
                        lastNotifiedVol = pct
                        onVolumeChanged(pct)
                    }
                }
            }
            volumeObserver = obs
            appCtx.contentResolver.registerContentObserver(Settings.System.CONTENT_URI, true, obs)
        } catch (_: Throwable) {
        }
    }

    private fun unregisterDynamicAudioListeners(am: AudioManager) {
        listenersRegistered = false
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                audioDeviceCallback?.let { am.unregisterAudioDeviceCallback(it) }
            }
        } catch (_: Throwable) {
        }
        audioDeviceCallback = null

        try {
            headsetReceiver?.let { appCtx.unregisterReceiver(it) }
        } catch (_: Throwable) {
        }
        headsetReceiver = null

        try {
            volumeObserver?.let { appCtx.contentResolver.unregisterContentObserver(it) }
        } catch (_: Throwable) {
        }
        volumeObserver = null
    }

    private fun notifyDevicesChanged() {
        mainHandler.post {
            try {
                onDevicesChanged(getAudioDevicesJson())
            } catch (_: Throwable) {
            }
        }
    }
}
