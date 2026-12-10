package com.example

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.scaleIn
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Chat
import androidx.compose.material.icons.rounded.Call
import androidx.compose.material.icons.rounded.CallEnd
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.Videocam
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.ui.theme.MyApplicationTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.roundToInt

class IncomingCallActivity : ComponentActivity() {

    private var callId: String = ""
    private var callerUid: String = ""
    private var callerName: String = ""
    private var callerPhoto: String = ""
    private var callType: String = "audio"
    private var notifId: Int = 0
    private var langOverride: String? = null
    private var cancelReceiverRegistered = false

    private var callTypeState by mutableStateOf("audio")
    private var callerNameState by mutableStateOf("")
    private var callerUidState by mutableStateOf("")
    private var callerPhotoState by mutableStateOf("")

    private val autoCloseHandler = Handler(Looper.getMainLooper())
    private val autoCloseRunnable = Runnable {
        if (!isFinishing && !isDestroyed) {
            finishAndRemoveTaskSafely()
        }
    }

    private val cancelReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val targetId = intent?.getStringExtra(CallActionReceiver.EXTRA_CALL_ID) ?: ""
            if (targetId.isBlank() || targetId == callId) {
                finishAndRemoveTaskSafely()
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        CrashLogger.install(this)
        configureLockScreenWindow()

        try {
            enableEdgeToEdge()
        } catch (_: Throwable) {
        }

        extractExtras(intent)
        registerCancelReceiver()

        // Failsafe 33s auto-finish in case caller stops without push cancel reaching screen
        autoCloseHandler.postDelayed(autoCloseRunnable, 33_000L)

        val bn = StudyNotificationHelper.isBn(this, langOverride)

        setContent {
            MyApplicationTheme(darkTheme = true, dynamicColor = false) {
                IncomingCallScreen(
                    callerUid = callerUidState,
                    callerName = callerNameState.ifBlank { if (bn) "বন্ধু" else "Friend" },
                    callerPhoto = callerPhotoState,
                    isVideo = callTypeState == "video",
                    bn = bn,
                    onAccept = { mode -> acceptCall(mode) },
                    onDecline = { quickReply -> declineCall(quickReply) }
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        extractExtras(intent)
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN ||
            keyCode == KeyEvent.KEYCODE_VOLUME_UP ||
            keyCode == KeyEvent.KEYCODE_VOLUME_MUTE
        ) {
            // Silence incoming ringtone & vibration without rejecting the call
            StudyNotificationHelper.stopIncomingRingtoneAndVibe()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    private fun configureLockScreenWindow() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                setShowWhenLocked(true)
                setTurnScreenOn(true)
            } else {
                @Suppress("DEPRECATION")
                window.addFlags(
                    WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                        WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                )
            }
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "IncomingCallWindow", t)
        }
    }

    private fun extractExtras(intent: Intent?) {
        callId = intent?.getStringExtra(CallActionReceiver.EXTRA_CALL_ID) ?: ""
        callerUid = intent?.getStringExtra(CallActionReceiver.EXTRA_CALLER_UID) ?: ""
        callerName = intent?.getStringExtra(CallActionReceiver.EXTRA_CALLER_NAME) ?: ""
        callerPhoto = intent?.getStringExtra(CallActionReceiver.EXTRA_CALLER_PHOTO) ?: ""
        callType = if (intent?.getStringExtra(CallActionReceiver.EXTRA_CALL_TYPE) == "video") "video" else "audio"
        notifId = intent?.getIntExtra(CallActionReceiver.EXTRA_NOTIF_ID, 0) ?: 0
        langOverride = intent?.getStringExtra(CallActionReceiver.EXTRA_LANG)

        callerUidState = callerUid
        callerNameState = callerName
        callerPhotoState = callerPhoto
        callTypeState = callType
    }

    private fun registerCancelReceiver() {
        if (cancelReceiverRegistered) return
        try {
            val filter = IntentFilter(CallActionReceiver.ACTION_CALL_CANCEL)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(cancelReceiver, filter, RECEIVER_NOT_EXPORTED)
            } else {
                registerReceiver(cancelReceiver, filter)
            }
            cancelReceiverRegistered = true
        } catch (_: Throwable) {
        }
    }

    private fun acceptCall(callMode: String = callType) {
        StudyNotificationHelper.markCallAnswered(this, callId, notifId)
        val resolvedMode = if (callMode == "audio") "audio" else if (callType == "video") "video" else "audio"
        val mainIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_SINGLE_TOP or
                Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra("OPEN_TARGET", "call")
            putExtra("CALL_ID", callId)
            putExtra("CALL_ACTION", "accept")
            putExtra("CALL_TYPE", callType)
            putExtra("CALL_MODE", resolvedMode)
            putExtra("CALLER_UID", callerUid)
            putExtra("CALLER_NAME", callerName)
            putExtra("CALLER_PHOTO", callerPhoto)
        }

        val km = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && km != null && km.isKeyguardLocked) {
            try {
                km.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
                    override fun onDismissSucceeded() {
                        startActivitySafe(mainIntent)
                        finishAndRemoveTaskSafely()
                    }

                    override fun onDismissCancelled() {
                        startActivitySafe(mainIntent)
                        finishAndRemoveTaskSafely()
                    }

                    override fun onDismissError() {
                        startActivitySafe(mainIntent)
                        finishAndRemoveTaskSafely()
                    }
                })
                return
            } catch (_: Throwable) {
            }
        }
        startActivitySafe(mainIntent)
        finishAndRemoveTaskSafely()
    }

    private fun startActivitySafe(intent: Intent) {
        try {
            startActivity(intent)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "IncomingAcceptStartMain", t)
        }
    }

    private fun declineCall(quickReplyKey: String?) {
        try {
            sendBroadcast(Intent(this, CallActionReceiver::class.java).apply {
                action = CallActionReceiver.ACTION_DECLINE
                putExtra(CallActionReceiver.EXTRA_CALL_ID, callId)
                putExtra(CallActionReceiver.EXTRA_CALLER_UID, callerUid)
                putExtra(CallActionReceiver.EXTRA_NOTIF_ID, notifId)
                if (!quickReplyKey.isNullOrBlank()) {
                    putExtra(CallActionReceiver.EXTRA_QUICK_REPLY, quickReplyKey)
                }
            })
        } catch (_: Throwable) {
            StudyNotificationHelper.markCallDeclined(this, callId, notifId)
        }
        finishAndRemoveTaskSafely()
    }

    private fun finishAndRemoveTaskSafely() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                finishAndRemoveTask()
            } else {
                finish()
            }
        } catch (_: Throwable) {
            try { finish() } catch (_: Throwable) {}
        }
    }

    override fun onDestroy() {
        autoCloseHandler.removeCallbacks(autoCloseRunnable)
        try {
            if (cancelReceiverRegistered) {
                cancelReceiverRegistered = false
                unregisterReceiver(cancelReceiver)
            }
        } catch (_: Throwable) {
        }
        super.onDestroy()
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun IncomingCallScreen(
    callerUid: String,
    callerName: String,
    callerPhoto: String,
    isVideo: Boolean,
    bn: Boolean,
    onAccept: (String) -> Unit,
    onDecline: (String?) -> Unit
) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val hindFont = remember {
        try {
            FontFamily(Font(R.font.hind_siliguri, FontWeight.Normal))
        } catch (_: Throwable) {
            FontFamily.Default
        }
    }

    var avatarBitmap by remember { mutableStateOf<Bitmap?>(null) }
    var visible by remember { mutableStateOf(false) }
    var showQuickReplySheet by remember { mutableStateOf(false) }

    LaunchedEffect(callerUid, callerPhoto, callerName) {
        visible = true
        avatarBitmap = withContext(Dispatchers.IO) {
            try {
                StudyNotificationHelper.loadCallerBitmap(
                    context = context,
                    name = callerName,
                    uid = callerUid,
                    photoRef = callerPhoto.ifBlank { null }
                )
            } catch (_: Throwable) {
                null
            }
        }
    }

    val infiniteTransition = rememberInfiniteTransition(label = "incomingPulse")
    val ring1 by infiniteTransition.animateFloat(
        initialValue = 0.85f,
        targetValue = 1.48f,
        animationSpec = infiniteRepeatable(
            animation = tween(1900, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "ring1"
    )
    val ring2 by infiniteTransition.animateFloat(
        initialValue = 0.85f,
        targetValue = 1.48f,
        animationSpec = infiniteRepeatable(
            animation = tween(1900, delayMillis = 620, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "ring2"
    )
    val ring3 by infiniteTransition.animateFloat(
        initialValue = 0.85f,
        targetValue = 1.48f,
        animationSpec = infiniteRepeatable(
            animation = tween(1900, delayMillis = 1240, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "ring3"
    )
    val acceptBtnPulse by infiniteTransition.animateFloat(
        initialValue = 1f,
        targetValue = 1.07f,
        animationSpec = infiniteRepeatable(
            animation = tween(750, easing = LinearEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "acceptPulse"
    )

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    colors = listOf(
                        Color(0xFF1565C0),
                        Color(0xFF0B2552),
                        Color(0xFF07132A)
                    )
                )
            )
    ) {
        // Subtle blurred background scrim from caller photo
        avatarBitmap?.let { bmp ->
            Image(
                bitmap = bmp.asImageBitmap(),
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .fillMaxSize()
                    .alpha(0.18f)
                    .then(
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) Modifier.blur(42.dp) else Modifier
                    )
            )
        }
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    Brush.verticalGradient(
                        colors = listOf(
                            Color(0x881565C0),
                            Color(0xCC0B2552),
                            Color(0xEE07132A)
                        )
                    )
                )
        )

        AnimatedVisibility(
            visible = visible,
            enter = fadeIn(tween(340)) + scaleIn(tween(360), initialScale = 0.96f),
            modifier = Modifier
                .fillMaxSize()
                .systemBarsPadding()
        ) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(horizontal = 24.dp, vertical = 20.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.SpaceBetween
            ) {
                // Top security badge
                Surface(
                    shape = RoundedCornerShape(50),
                    color = Color.White.copy(alpha = 0.14f)
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Icon(
                            imageVector = if (isVideo) Icons.Rounded.Videocam else Icons.Rounded.Lock,
                            contentDescription = null,
                            tint = Color(0xFF86EFAC),
                            modifier = Modifier.size(15.dp)
                        )
                        Text(
                            text = if (isVideo) {
                                if (bn) "এনক্রিপ্টেড ভিডিও কল" else "Encrypted video call"
                            } else {
                                if (bn) "এনক্রিপ্টেড অডিও কল" else "End-to-end encrypted"
                            },
                            fontFamily = hindFont,
                            fontSize = 12.sp,
                            color = Color.White.copy(alpha = 0.92f),
                            fontWeight = FontWeight.Medium
                        )
                    }
                }

                // Center Avatar + Rings + Caller Details
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    Box(
                        modifier = Modifier.size(210.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        listOf(ring1, ring2, ring3).forEach { sc ->
                            val alpha = ((1.48f - sc) / 0.63f).coerceIn(0f, 1f) * 0.42f
                            Box(
                                modifier = Modifier
                                    .size(140.dp)
                                    .scale(sc)
                                    .border(
                                        width = 2.dp,
                                        color = Color(0xFF60A5FA).copy(alpha = alpha),
                                        shape = CircleShape
                                    )
                            )
                        }

                        Box(
                            modifier = Modifier
                                .size(140.dp)
                                .clip(CircleShape)
                                .border(3.dp, Color.White.copy(alpha = 0.92f), CircleShape)
                                .background(Color(0xFF1E88E5)),
                            contentAlignment = Alignment.Center
                        ) {
                            val bmp = avatarBitmap
                            if (bmp != null) {
                                Image(
                                    bitmap = bmp.asImageBitmap(),
                                    contentDescription = callerName,
                                    contentScale = ContentScale.Crop,
                                    modifier = Modifier.fillMaxSize()
                                )
                            } else {
                                Text(
                                    text = callerName.trim().take(1).uppercase().ifBlank { "?" },
                                    color = Color.White,
                                    fontSize = 48.sp,
                                    fontWeight = FontWeight.Bold
                                )
                            }
                        }
                    }

                    Spacer(modifier = Modifier.height(18.dp))

                    Text(
                        text = callerName,
                        fontFamily = hindFont,
                        fontSize = 28.sp,
                        fontWeight = FontWeight.Bold,
                        color = Color.White,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        textAlign = TextAlign.Center
                    )

                    Spacer(modifier = Modifier.height(8.dp))

                    Text(
                        text = if (isVideo) {
                            if (bn) "ইনকামিং ভিডিও কল..." else "Incoming video call..."
                        } else {
                            if (bn) "ইনকামিং অডিও কল..." else "Incoming audio call..."
                        },
                        fontFamily = hindFont,
                        fontSize = 15.sp,
                        color = Color(0xFFBAE6FD),
                        fontWeight = FontWeight.Medium
                    )
                }

                // Bottom Action Area (Quick Reply + Optional Audio Answer + Slide-to-Answer + Tap Buttons)
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .widthIn(max = 460.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(16.dp)
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        OutlinedButton(
                            onClick = { showQuickReplySheet = true },
                            shape = RoundedCornerShape(50),
                            border = androidx.compose.foundation.BorderStroke(1.dp, Color.White.copy(alpha = 0.28f)),
                            colors = androidx.compose.material3.ButtonDefaults.outlinedButtonColors(
                                containerColor = Color.White.copy(alpha = 0.1f),
                                contentColor = Color.White
                            ),
                            modifier = Modifier
                                .height(48.dp)
                                .testTag("incoming_quick_reply_button")
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Rounded.Chat,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(
                                text = if (bn) "মেসেজ দিয়ে কাটুন" else "Message",
                                fontFamily = hindFont,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1
                            )
                        }

                        if (isVideo) {
                            OutlinedButton(
                                onClick = { onAccept("audio") },
                                shape = RoundedCornerShape(50),
                                border = androidx.compose.foundation.BorderStroke(1.dp, Color.White.copy(alpha = 0.34f)),
                                colors = androidx.compose.material3.ButtonDefaults.outlinedButtonColors(
                                    containerColor = Color(0xFF1E88E5).copy(alpha = 0.32f),
                                    contentColor = Color.White
                                ),
                                modifier = Modifier
                                    .height(48.dp)
                                    .testTag("incoming_accept_audio_only_button")
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.Call,
                                    contentDescription = null,
                                    modifier = Modifier.size(18.dp)
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(
                                    text = if (bn) "অডিওতে উত্তর" else "Answer Audio",
                                    fontFamily = hindFont,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 1
                                )
                            }
                        }
                    }

                    SlideToAnswerTrack(
                        label = if (isVideo) {
                            if (bn) "ভিডিও ধরতে ডানদিকে টানুন" else "Slide right for video"
                        } else {
                            if (bn) "রিসিভ করতে ডানদিকে টানুন" else "Slide right to answer"
                        },
                        hindFont = hindFont,
                        onAnswered = { onAccept(if (isVideo) "video" else "audio") }
                    )

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.SpaceEvenly,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            FilledIconButton(
                                onClick = { onDecline(null) },
                                colors = IconButtonDefaults.filledIconButtonColors(
                                    containerColor = Color(0xFFEF4444),
                                    contentColor = Color.White
                                ),
                                modifier = Modifier
                                    .size(72.dp)
                                    .testTag("incoming_decline_button")
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.CallEnd,
                                    contentDescription = if (bn) "কল কাটুন" else "Decline call",
                                    modifier = Modifier.size(32.dp)
                                )
                            }
                            Spacer(modifier = Modifier.height(8.dp))
                            Text(
                                text = if (bn) "কাটুন" else "Decline",
                                fontFamily = hindFont,
                                fontSize = 13.sp,
                                color = Color.White.copy(alpha = 0.9f),
                                fontWeight = FontWeight.Medium
                            )
                        }

                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            FilledIconButton(
                                onClick = { onAccept(if (isVideo) "video" else "audio") },
                                colors = IconButtonDefaults.filledIconButtonColors(
                                    containerColor = Color(0xFF22C55E),
                                    contentColor = Color.White
                                ),
                                modifier = Modifier
                                    .size(72.dp)
                                    .scale(acceptBtnPulse)
                                    .testTag("incoming_accept_button")
                            ) {
                                Icon(
                                    imageVector = if (isVideo) Icons.Rounded.Videocam else Icons.Rounded.Call,
                                    contentDescription = if (bn) "কল ধরুন" else "Accept call",
                                    modifier = Modifier.size(32.dp)
                                )
                            }
                            Spacer(modifier = Modifier.height(8.dp))
                            Text(
                                text = if (bn) "রিসিভ" else "Accept",
                                fontFamily = hindFont,
                                fontSize = 13.sp,
                                color = Color.White.copy(alpha = 0.9f),
                                fontWeight = FontWeight.Medium
                            )
                        }
                    }
                }
            }
        }
    }

    if (showQuickReplySheet) {
        val options = listOf(
            "callback" to if (bn) "📞 পরে কল করছি" else "📞 I'll call you back",
            "studying" to if (bn) "📚 এখন পড়ছি" else "📚 I'm studying right now",
            "busy" to if (bn) "⏳ এখন ব্যস্ত আছি" else "⏳ Busy at the moment"
        )
        ModalBottomSheet(
            onDismissRequest = { showQuickReplySheet = false },
            containerColor = Color(0xFF0F172A),
            contentColor = Color.White
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(
                    text = if (bn) "কুইক রিপ্লাই পাঠিয়ে কল কাটুন" else "Send quick reply & decline",
                    fontFamily = hindFont,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Bold,
                    color = Color.White
                )
                options.forEach { (key, label) ->
                    Surface(
                        onClick = {
                            showQuickReplySheet = false
                            onDecline(key)
                        },
                        shape = RoundedCornerShape(14.dp),
                        color = Color.White.copy(alpha = 0.08f),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(52.dp)
                            .testTag("quick_reply_$key")
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxSize()
                                .padding(horizontal = 16.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text(
                                text = label,
                                fontFamily = hindFont,
                                fontSize = 15.sp,
                                color = Color.White,
                                fontWeight = FontWeight.Medium
                            )
                            Text("↗", color = Color(0xFF93C5FD), fontSize = 16.sp)
                        }
                    }
                }
                Spacer(modifier = Modifier.height(16.dp))
            }
        }
    }
}

@Composable
private fun SlideToAnswerTrack(
    label: String,
    hindFont: FontFamily,
    onAnswered: () -> Unit
) {
    val thumbSizeDp = 56.dp
    val density = LocalDensity.current
    val scope = rememberCoroutineScope()
    val offsetX = remember { Animatable(0f) }
    var triggered by remember { mutableStateOf(false) }

    BoxWithConstraints(
        modifier = Modifier
            .fillMaxWidth()
            .height(64.dp)
            .clip(RoundedCornerShape(50))
            .background(Color.White.copy(alpha = 0.14f))
            .border(1.dp, Color.White.copy(alpha = 0.22f), RoundedCornerShape(50))
            .padding(4.dp)
            .testTag("slide_to_answer_track"),
        contentAlignment = Alignment.CenterStart
    ) {
        val maxPx = with(density) { (maxWidth - thumbSizeDp).toPx().coerceAtLeast(1f) }
        val progress = (offsetX.value / maxPx).coerceIn(0f, 1f)

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 62.dp, end = 16.dp)
                .alpha((1f - progress * 1.4f).coerceIn(0f, 1f)),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center
        ) {
            Text(
                text = label,
                fontFamily = hindFont,
                fontSize = 13.sp,
                color = Color.White.copy(alpha = 0.88f),
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Spacer(modifier = Modifier.width(6.dp))
            Icon(
                imageVector = Icons.Rounded.ChevronRight,
                contentDescription = null,
                tint = Color(0xFF86EFAC),
                modifier = Modifier.size(18.dp)
            )
        }

        Box(
            modifier = Modifier
                .offset { IntOffset(offsetX.value.roundToInt(), 0) }
                .size(thumbSizeDp)
                .clip(CircleShape)
                .background(Color(0xFF22C55E))
                .pointerInput(maxPx) {
                    detectHorizontalDragGestures(
                        onDragEnd = {
                            if (triggered) return@detectHorizontalDragGestures
                            scope.launch {
                                if (offsetX.value >= maxPx * 0.72f) {
                                    triggered = true
                                    offsetX.animateTo(maxPx, tween(120))
                                    onAnswered()
                                } else {
                                    offsetX.animateTo(0f, tween(220))
                                }
                            }
                        },
                        onDragCancel = {
                            if (!triggered) {
                                scope.launch { offsetX.animateTo(0f, tween(220)) }
                            }
                        },
                        onHorizontalDrag = { _, dragAmount ->
                            if (triggered) return@detectHorizontalDragGestures
                            val next = (offsetX.value + dragAmount).coerceIn(0f, maxPx)
                            scope.launch { offsetX.snapTo(next) }
                        }
                    )
                },
            contentAlignment = Alignment.Center
        ) {
            Icon(
                imageVector = Icons.Rounded.Call,
                contentDescription = label,
                tint = Color.White,
                modifier = Modifier.size(26.dp)
            )
        }
    }
}
