(function () {
    'use strict';

    var Core = window.HamjaCore;
    var AuthUI = window.HamjaAuth;
    var Notif = window.HamjaNotif;
    var I18n = window.HamjaI18n;
    var DataPolicy = window.HamjaDataPolicy;
    var t = window.t;

    var auth = Core.auth;
    var db = Core.db;
    var FV = Core.FV;
    var $ = Core.$;
    var scStore = Core.scStore;
    var UserCache = Core.UserCache;

    var escapeHtml = Core.escapeHtml;
    var showToast = Core.showToast;
    var isOnline = Core.isOnline;

    var isEmbedded = !!$('scPageChat');
    var bubbleSearchParams = null;
    try {
        bubbleSearchParams = new URLSearchParams(location.search || '');
    } catch (e) { bubbleSearchParams = null; }
    var isBubbleMode = !isEmbedded && !!(bubbleSearchParams && bubbleSearchParams.get('bubble') === '1');
    var bubbleChatIdParam = (bubbleSearchParams && bubbleSearchParams.get('chatId')) || '';
    var bubblePeerUidParam = (bubbleSearchParams && (bubbleSearchParams.get('peerUid') || bubbleSearchParams.get('chat'))) || '';
    if (isBubbleMode) {
        try {
            document.documentElement.classList.add('sc-bubble-mode');
            if (document.body) document.body.classList.add('sc-bubble-mode');
        } catch (e) {}
    }
    if (!isEmbedded) {
        try {
            if (window.Android && typeof window.Android.setAdContext === 'function') {
                window.Android.setAdContext('chat');
            }
        } catch (e) {}
    }

    function getAndroidBridge() {
        return window.Android || window.AndroidBridge || null;
    }
    function dismissNativeChatNotification(cid) {
        try {
            var b = getAndroidBridge();
            if (b && typeof b.dismissChatNotification === 'function' && cid) {
                b.dismissChatNotification(String(cid));
            }
        } catch (e) {}
    }
    var PAGE_SIZE = 25;
    var EDIT_WINDOW_MS = 15 * 60 * 1000;
    var DELETE_ALL_WINDOW_MS = 60 * 60 * 1000;
    var localSeqCounter = 0;
    var relTimeTimer = null;
    var midnightTimer = null;
    var outboxFlushChain = Promise.resolve();
    var cachedOutbox = null;
    var cachedOutboxKey = '';
    var saveListCacheTimer = null;
    var lastFriendListSig = '';
    var lastHeaderSig = '';
    var lastPinnedSig = '';
    var lastComposerSig = '';
    var deliveredMarkedIds = {};
    var lastMarkedReadMaxTs = {};
    var msgClockCache = {};
    var msgClockCacheSize = 0;
    var scrollTickPending = false;
    var preloadedMsgs = {};
    var preloadInflight = {};
    var preloadLastUid = '';
    var selectedMsgIds = [];

    function canSeeOnline(uid, profile) {
        if (Core && typeof Core.isPresenceOnlineVisible === 'function') {
            return Core.isPresenceOnlineVisible(userProfile, profile, friends, uid);
        }
        return isOnline(profile, uid);
    }
    function friendStatusText(uid, profile) {
        if (Core && typeof Core.formatPresenceStatus === 'function') {
            return Core.formatPresenceStatus(userProfile, profile, friends, uid);
        }
        return isOnline(profile, uid) ? t('chat.onlineClean') : '';
    }
    function isMessageDeletedForMe(m) {
        if (!m || !currentUser || !m.deletedFor) return false;
        if (Array.isArray(m.deletedFor)) {
            return m.deletedFor.indexOf(currentUser.uid) !== -1;
        }
        if (typeof m.deletedFor === 'object') {
            return m.deletedFor[currentUser.uid] === true;
        }
        return false;
    }

    function isBasicMode() {
        return !!(DataPolicy && typeof DataPolicy.isBasic === 'function' && DataPolicy.isBasic());
    }
    function pageSize() {
        return (DataPolicy && typeof DataPolicy.getFlag === 'function' && DataPolicy.getFlag('pageSize')) || PAGE_SIZE;
    }
    function msgTime(val) {
        if (Core && typeof Core.getMessageTime === 'function') {
            return Core.getMessageTime(val);
        }
        return (typeof val === 'number' && isFinite(val)) ? val : 0;
    }
    function nowServerMs() {
        return (Core && typeof Core.serverNowMs === 'function') ? Core.serverNowMs() : Date.now();
    }
    function nextLocalSeq() {
        localSeqCounter += 1;
        return localSeqCounter;
    }
    function compareMessages(a, b) {
        var ta = msgTime(a);
        var tb = msgTime(b);
        if (ta !== tb) return ta - tb;
        var sa = (a && typeof a._localSeq === 'number') ? a._localSeq : null;
        var sb = (b && typeof b._localSeq === 'number') ? b._localSeq : null;
        if (sa !== null && sb !== null && sa !== sb) return sa - sb;
        var ida = String((a && a.id) || '');
        var idb = String((b && b.id) || '');
        return ida < idb ? -1 : (ida > idb ? 1 : 0);
    }
    var SWIPE_REPLY_THRESHOLD = 50;
    var SWIPE_REPLY_MAX = 64;
    var CLOUDINARY_UPLOAD_URL = 'https://api.cloudinary.com/v1_1/lmpdaaew/image/upload';
    var CLOUDINARY_AUDIO_UPLOAD_URL = 'https://api.cloudinary.com/v1_1/lmpdaaew/video/upload';
    var CLOUDINARY_PRESET = 'hamja-chat';
    var MAX_CHAT_PHOTOS = 5;
    var MAX_IMAGE_DIM = 1200;
    var IMAGE_QUALITY = 0.78;
    var VOICE_MAX_SEC = 120;
    var VOICE_MIN_SEC = 1;
    var VOICE_SLIDE_CANCEL_PX = 72;
    var VOICE_SPEEDS = [1, 1.5, 2];

    var currentUser = null;
    var userProfile = null;
    var friends = [];
    var friendProfiles = {};
    var friendDocIds = {};
    var friendUnsub = null;
    var chatMetaUnsub = null;
    var chatMsgUnsub = null;
    var activeFriendProfileUnsub = null;
    var activeChatUid = null;
    var activeChatId = null;
    var activeFriendName = '';
    var chatMetas = {};
    var urlChatUid = null;
    var activeFilter = 'all';

    var realtimeMsgs = [];
    var olderMsgs = [];
    var pendingMsgs = [];
    var chatMsgIndex = {};
    var knownMsgIds = {};
    var oldestCursorDoc = null;
    var hasMoreOlder = true;
    var loadingOlder = false;
    var unseenBelowCount = 0;
    var stickyAtBottom = true;
    var chatOpenedAt = 0;
    var programmaticScroll = false;
    var programmaticScrollTimer = null;

    var replyTo = null;
    var editingId = null;

    var searchState = { open: false, term: '', matches: [], idx: -1 };
    var searchTimer = null;

    var lastTypingWrite = 0;
    var typingWrittenActive = false;
    var typingHideTimer = null;
    var recordingHideTimer = null;
    var listRecordingHideTimer = null;
    var lastActivityPreviewSig = '';
    var lastHeaderActivityMode = 'normal';
    var ACTIVITY_RECORDING_STALE_MS = 8000;
    var ACTIVITY_HEARTBEAT_MS = 4000;
    var voiceRecActivity = {
        active: false,
        chatId: '',
        friendUid: '',
        lastWriteMs: 0,
        hbTimer: null
    };
    var lastTypingTextWrite = 0;
    var typingTextTimer = null;
    var latestTypingText = '';
    var lastWrittenTypingText = '';
    var lastReadWrite = 0;

    var LONG_PRESS_MS = 450;
    var MOVE_TOL = 10;
    var pressTimer = null, pressEl = null, pressX = 0, pressY = 0;
    var suppressClick = false;
    var swipeState = {
        el: null,
        wrap: null,
        hint: null,
        mid: null,
        startX: 0,
        startY: 0,
        axis: '',
        dx: 0,
        armed: false
    };

    var pendingConfirm = null;
    var sheetMsgId = null;
    var sheetOpen = false;
    var forwardingMsg = null;

    var queuedPhotos = [];
    var photoPrevViewOnce = false;
    var viewedOnceLocalCache = {};
    var loadedPhotoUrls = {};
    var photoMenuOpen = false;
    var voiceRec = {
        active: false,
        locked: false,
        cancelling: false,
        holding: false,
        recorder: null,
        stream: null,
        audioCtx: null,
        analyser: null,
        rafId: 0,
        timerId: null,
        chunks: [],
        mimeType: '',
        startTs: 0,
        elapsedSec: 0,
        pressTs: 0,
        startX: 0,
        dx: 0,
        starting: false,
        pendingStop: false,
        pendingDiscard: false,
        discardReason: ''
    };
    var voicePrev = {
        active: false,
        blob: null,
        url: '',
        duration: 0,
        mimeType: '',
        playing: false,
        viewOnce: false,
        bars: [],
        audio: null,
        rafId: 0
    };
    var audioPlayer = {
        el: null,
        activeMid: null,
        speedByMid: {},
        rafId: 0
    };
    var lastTouchPressTs = 0;
    var viewerState = {
        open: false,
        viewOnce: false,
        mid: null,
        imageUrl: '',
        caption: '',
        scale: 1,
        tx: 0,
        ty: 0,
        pinchDist: 0,
        pinchScale: 1,
        dragMode: '',
        startX: 0,
        startY: 0,
        baseTx: 0,
        baseTy: 0,
        lastTap: 0
    };
    var voVoiceState = {
        open: false,
        mid: null,
        cid: '',
        audio: null,
        playing: false,
        duration: 0,
        speedIdx: 0,
        bars: [],
        autoCloseTimer: null
    };

    function setNativeSecureScreen(enabled) {
        try {
            var b = getAndroidBridge();
            if (b && typeof b.setSecureScreen === 'function') {
                b.setSecureScreen(!!enabled);
            }
        } catch (e) {}
    }

    function viewedOnceStoreKey() {
        return currentUser ? ('sc_vo_opened_v1_' + currentUser.uid) : '';
    }
    function loadViewedOnceCache() {
        var k = viewedOnceStoreKey();
        if (!k) { viewedOnceLocalCache = {}; return viewedOnceLocalCache; }
        var obj = scStore.getJSON(k, {});
        viewedOnceLocalCache = (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : {};
        return viewedOnceLocalCache;
    }
    function isMsgViewedOnce(m) {
        if (!m || !m.viewOnce) return false;
        if (m.viewedOnce === true) return true;
        return !!(m.id && viewedOnceLocalCache && viewedOnceLocalCache[m.id] === true);
    }
    function markMsgViewedOnce(m) {
        if (!m || !m.id || !m.viewOnce || !currentUser || !activeChatId) return;
        if (m.from === currentUser.uid) return;
        if (!viewedOnceLocalCache || typeof viewedOnceLocalCache !== 'object') viewedOnceLocalCache = {};
        viewedOnceLocalCache[m.id] = true;
        var k = viewedOnceStoreKey();
        if (k) scStore.setJSON(k, viewedOnceLocalCache);
        m.viewedOnce = true;
        var cid = activeChatId;
        var mid = m.id;
        db.collection('chatMeta').doc(cid).collection('messages').doc(mid).update({
            viewedOnce: true,
            viewedOnceAt: FV.serverTimestamp(),
            viewedOnceBy: currentUser.uid
        }).catch(function () {});
    }

    function cloudinaryThumbUrl(url) {
        if (!url || typeof url !== 'string') return '';
        if (url.indexOf('/image/upload/') !== -1) {
            return url.replace('/image/upload/', '/image/upload/w_400,q_auto,f_auto/');
        }
        return url;
    }

    function isImageFile(file) {
        if (!file) return false;
        var tp = String(file.type || '').toLowerCase();
        if (tp.indexOf('image/') === 0) return true;
        var nm = String(file.name || '').toLowerCase();
        return /\.(jpg|jpeg|png|webp|gif|bmp|heic|heif)$/.test(nm);
    }

    function compressImageFile(file) {
        return new Promise(function (resolve, reject) {
            if (!isImageFile(file)) { reject('not_image'); return; }
            var srcUrl = URL.createObjectURL(file);
            var img = new Image();
            img.onload = function () {
                try {
                    var origW = img.naturalWidth || img.width || 1;
                    var origH = img.naturalHeight || img.height || 1;
                    var scale = Math.min(1, MAX_IMAGE_DIM / Math.max(origW, origH));
                    var w = Math.max(1, Math.round(origW * scale));
                    var h = Math.max(1, Math.round(origH * scale));
                    var canvas = document.createElement('canvas');
                    canvas.width = w;
                    canvas.height = h;
                    var ctx = canvas.getContext('2d');
                    ctx.fillStyle = '#FFFFFF';
                    ctx.fillRect(0, 0, w, h);
                    ctx.drawImage(img, 0, 0, w, h);
                    URL.revokeObjectURL(srcUrl);
                    canvas.toBlob(function (blob) {
                        if (!blob) { reject('compress_failed'); return; }
                        var jpegFile = blob;
                        try {
                            if (typeof File === 'function') {
                                jpegFile = new File([blob], 'chat_photo_' + Date.now() + '.jpg', { type: 'image/jpeg' });
                            } else if (!blob.type) {
                                jpegFile = new Blob([blob], { type: 'image/jpeg' });
                            }
                        } catch (e) {
                            jpegFile = blob;
                        }
                        resolve({
                            id: 'qp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
                            blob: jpegFile,
                            previewUrl: URL.createObjectURL(jpegFile),
                            width: w,
                            height: h
                        });
                    }, 'image/jpeg', IMAGE_QUALITY);
                } catch (err) {
                    URL.revokeObjectURL(srcUrl);
                    reject(err);
                }
            };
            img.onerror = function () {
                URL.revokeObjectURL(srcUrl);
                reject('load_failed');
            };
            img.src = srcUrl;
        });
    }

    function uploadToCloudinary(fileOrBlob, onProgress) {
        return new Promise(function (resolve, reject) {
            if (DataPolicy && typeof DataPolicy.canRequest === 'function' && !DataPolicy.canRequest(CLOUDINARY_UPLOAD_URL, 'media_image')) {
                reject({ code: 'blocked_basic', message: 'Blocked in Basic Mode' });
                return;
            }
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                console.error('[Cloudinary Upload Error] Offline');
                reject({ code: 'offline', message: 'Offline' });
                return;
            }
            var xhr = new XMLHttpRequest();
            xhr.open('POST', CLOUDINARY_UPLOAD_URL, true);
            xhr.timeout = 45000;
            xhr.upload.onprogress = function (e) {
                if (e.lengthComputable && typeof onProgress === 'function') {
                    var pct = Math.min(99, Math.max(1, Math.round((e.loaded / e.total) * 100)));
                    onProgress(pct);
                }
            };
            xhr.onload = function () {
                if (xhr.status >= 200 && xhr.status < 300) {
                    try {
                        var data = JSON.parse(xhr.responseText || '{}');
                        if (!data || !data.secure_url) {
                            var badMsg = (data && data.error && data.error.message) || 'Missing secure_url in response';
                            console.error('[Cloudinary Upload Error]', xhr.status, badMsg, xhr.responseText);
                            reject({ code: 'bad_response', message: badMsg });
                            return;
                        }
                        if (typeof onProgress === 'function') onProgress(100);
                        resolve({
                            imageUrl: data.secure_url,
                            thumbUrl: cloudinaryThumbUrl(data.secure_url),
                            width: Number(data.width || 0),
                            height: Number(data.height || 0)
                        });
                    } catch (e) {
                        console.error('[Cloudinary Upload Error] Parse error:', e, xhr.responseText);
                        reject({ code: 'parse_error', message: 'Invalid JSON response' });
                    }
                } else {
                    var errMsg = 'HTTP ' + xhr.status;
                    try {
                        var errJson = JSON.parse(xhr.responseText || '{}');
                        if (errJson && errJson.error && errJson.error.message) {
                            errMsg = errJson.error.message;
                        } else if (xhr.responseText) {
                            errMsg = String(xhr.responseText).slice(0, 120);
                        }
                    } catch (parseErr) {
                        if (xhr.responseText) errMsg = String(xhr.responseText).slice(0, 120);
                    }
                    console.error('[Cloudinary Upload Error]', 'status=' + xhr.status, errMsg, xhr.responseText);
                    reject({ code: 'http_' + xhr.status, message: errMsg });
                }
            };
            xhr.onerror = function () {
                var isOff = typeof navigator !== 'undefined' && navigator.onLine === false;
                var netMsg = isOff ? 'Offline' : 'Network error';
                console.error('[Cloudinary Upload Error]', netMsg);
                reject({ code: isOff ? 'offline' : 'network_error', message: netMsg });
            };
            xhr.ontimeout = function () {
                console.error('[Cloudinary Upload Error] Request timed out');
                reject({ code: 'timeout', message: 'Request timed out' });
            };
            var uploadFile = fileOrBlob;
            if (uploadFile && (!uploadFile.type || uploadFile.type !== 'image/jpeg')) {
                uploadFile = new Blob([uploadFile], { type: 'image/jpeg' });
            }
            var fd = new FormData();
            fd.append('file', uploadFile, (uploadFile && uploadFile.name) ? uploadFile.name : 'chat_photo.jpg');
            fd.append('upload_preset', CLOUDINARY_PRESET);
            xhr.send(fd);
        });
    }

    function fmtAudioTime(sec) {
        var s = Math.max(0, Math.floor(Number(sec) || 0));
        var m = Math.floor(s / 60);
        var r = s % 60;
        var out = m + ':' + (r < 10 ? '0' : '') + r;
        return (I18n && typeof I18n.toDigits === 'function') ? I18n.toDigits(out) : out;
    }

    function voiceWaveformHeights(seed, count) {
        var str = String(seed || 'voice');
        var h = 2166136261;
        for (var i = 0; i < str.length; i++) {
            h ^= str.charCodeAt(i);
            h = (h * 16777619) >>> 0;
        }
        var arr = [];
        for (var j = 0; j < count; j++) {
            h = (h * 1664525 + 1013904223) >>> 0;
            var pct = 26 + (h % 70);
            arr.push(pct);
        }
        return arr;
    }

    function pickAudioMimeType() {
        if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            return null;
        }
        if (typeof window.MediaRecorder === 'undefined') return null;
        if (typeof window.MediaRecorder.isTypeSupported !== 'function') return '';
        var candidates = [
            'audio/webm;codecs=opus',
            'audio/webm',
            'audio/mp4',
            'audio/ogg;codecs=opus',
            'audio/aac'
        ];
        for (var i = 0; i < candidates.length; i++) {
            try {
                if (window.MediaRecorder.isTypeSupported(candidates[i])) return candidates[i];
            } catch (e) {}
        }
        return '';
    }

    function audioExtFromMime(mime) {
        var m = String(mime || '').toLowerCase();
        if (m.indexOf('mp4') !== -1 || m.indexOf('aac') !== -1) return 'm4a';
        if (m.indexOf('ogg') !== -1) return 'ogg';
        return 'webm';
    }

    function uploadAudioToCloudinary(blob, mimeType, onProgress) {
        return new Promise(function (resolve, reject) {
            if (DataPolicy && typeof DataPolicy.canRequest === 'function' && !DataPolicy.canRequest(CLOUDINARY_AUDIO_UPLOAD_URL, 'media_audio')) {
                reject({ code: 'blocked_basic', message: 'Blocked in Basic Mode' });
                return;
            }
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                console.error('[Cloudinary Audio Upload Error] Offline');
                reject({ code: 'offline', message: 'Offline' });
                return;
            }
            var xhr = new XMLHttpRequest();
            xhr.open('POST', CLOUDINARY_AUDIO_UPLOAD_URL, true);
            xhr.timeout = 60000;
            xhr.upload.onprogress = function (e) {
                if (e.lengthComputable && typeof onProgress === 'function') {
                    var pct = Math.min(99, Math.max(1, Math.round((e.loaded / e.total) * 100)));
                    onProgress(pct);
                }
            };
            xhr.onload = function () {
                if (xhr.status >= 200 && xhr.status < 300) {
                    try {
                        var data = JSON.parse(xhr.responseText || '{}');
                        if (!data || !data.secure_url) {
                            var badMsg = (data && data.error && data.error.message) || 'Missing secure_url in response';
                            console.error('[Cloudinary Audio Upload Error]', xhr.status, badMsg, xhr.responseText);
                            reject({ code: 'bad_response', message: badMsg });
                            return;
                        }
                        if (typeof onProgress === 'function') onProgress(100);
                        resolve({
                            audioUrl: data.secure_url,
                            duration: Number(data.duration || 0)
                        });
                    } catch (e) {
                        console.error('[Cloudinary Audio Upload Error] Parse error:', e, xhr.responseText);
                        reject({ code: 'parse_error', message: 'Invalid JSON response' });
                    }
                } else {
                    var errMsg = 'HTTP ' + xhr.status;
                    try {
                        var errJson = JSON.parse(xhr.responseText || '{}');
                        if (errJson && errJson.error && errJson.error.message) {
                            errMsg = errJson.error.message;
                        } else if (xhr.responseText) {
                            errMsg = String(xhr.responseText).slice(0, 120);
                        }
                    } catch (parseErr) {
                        if (xhr.responseText) errMsg = String(xhr.responseText).slice(0, 120);
                    }
                    console.error('[Cloudinary Audio Upload Error]', 'status=' + xhr.status, errMsg, xhr.responseText);
                    reject({ code: 'http_' + xhr.status, message: errMsg });
                }
            };
            xhr.onerror = function () {
                var isOff = typeof navigator !== 'undefined' && navigator.onLine === false;
                var netMsg = isOff ? 'Offline' : 'Network error';
                console.error('[Cloudinary Audio Upload Error]', netMsg);
                reject({ code: isOff ? 'offline' : 'network_error', message: netMsg });
            };
            xhr.ontimeout = function () {
                console.error('[Cloudinary Audio Upload Error] Request timed out');
                reject({ code: 'timeout', message: 'Request timed out' });
            };
            var finalMime = mimeType || (blob && blob.type) || 'audio/webm';
            var ext = audioExtFromMime(finalMime);
            var uploadFile = blob;
            try {
                if (typeof File === 'function') {
                    uploadFile = new File([blob], 'voice_' + Date.now() + '.' + ext, { type: finalMime });
                } else if (!blob.type) {
                    uploadFile = new Blob([blob], { type: finalMime });
                }
            } catch (e) {
                uploadFile = blob;
            }
            var fd = new FormData();
            fd.append('file', uploadFile, (uploadFile && uploadFile.name) ? uploadFile.name : ('voice_' + Date.now() + '.' + ext));
            fd.append('upload_preset', CLOUDINARY_PRESET);
            xhr.send(fd);
        });
    }

    function openPhotoSourceMenu() {
        var menu = $('scPhotoSourceMenu');
        if (!menu) return;
        photoMenuOpen = true;
        menu.classList.add('show');
        menu.setAttribute('aria-hidden', 'false');
    }

    function closePhotoSourceMenu() {
        var menu = $('scPhotoSourceMenu');
        photoMenuOpen = false;
        if (!menu) return;
        menu.classList.remove('show');
        menu.setAttribute('aria-hidden', 'true');
    }

    function isTypingIn(meta, uid) {
        if (!meta || !meta.typing) return false;
        var ts = msgTime(meta.typing[uid]);
        return ts > 0 && (nowServerMs() - ts) < 4500;
    }

    function canViewActivity(uid, profile) {
        if (isBasicMode()) return false;
        if (!uid || (currentUser && uid === currentUser.uid)) return false;
        if (userProfile && userProfile.lastSeenPrivacy === 'nobody') return false;
        if (profile && profile.lastSeenPrivacy === 'nobody') return false;
        return true;
    }

    function getRecordingRemainingMs(meta, uid, profile) {
        if (!meta || !canViewActivity(uid, profile)) return 0;
        var act = meta.activity && meta.activity[uid];
        if (!act || act.type !== 'recording') return 0;
        var ts = msgTime(act.at);
        if (!ts) return 0;
        var diff = nowServerMs() - ts;
        if (diff < -10000 || diff > ACTIVITY_RECORDING_STALE_MS) return 0;
        return Math.max(0, ACTIVITY_RECORDING_STALE_MS - Math.max(0, diff));
    }

    function isRecordingIn(meta, uid, profile) {
        return getRecordingRemainingMs(meta, uid, profile) > 0;
    }

    function getMsgPreview(m) {
        if (!m) return t('chat.attachmentPreview');
        if (m.deleted) return t('chat.deletedText');
        if (m.viewOnce) {
            if (m.type === 'audio' || m.type === 'voice' || m.audioUrl || m._audioLocalUrl) return t('chat.viewOnceVoicePreview');
            return t('chat.viewOncePhotoPreview');
        }
        if (m.type === 'image' || m.imageUrl) return t('chat.photoPreview');
        if (m.type === 'audio' || m.type === 'voice' || m.audioUrl) return t('chat.voicePreviewReply');
        if (m.type === 'call') {
            var isVidCall = m.callType === 'video';
            if (m.callStatus === 'missed') return isVidCall ? t('call.previewMissedVideo') : t('call.previewMissedCall');
            return isVidCall ? t('call.previewVideoCall') : t('call.previewAudioCall');
        }
        var txt = String(m.text || '').trim();
        return txt ? txt : t('chat.attachmentPreview');
    }

    function copyToClipboard(text) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            return navigator.clipboard.writeText(text);
        }
        return new Promise(function (resolve, reject) {
            try {
                var ta = document.createElement('textarea');
                ta.value = text;
                ta.setAttribute('readonly', '');
                ta.style.position = 'fixed';
                ta.style.top = '-1000px';
                document.body.appendChild(ta);
                ta.select();
                document.execCommand('copy');
                document.body.removeChild(ta);
                resolve();
            } catch (e) { reject(e); }
        });
    }

    function setNativeActiveChat(uid) {
        try {
            var b = getAndroidBridge();
            if (b && typeof b.setActiveChatUid === 'function') {
                b.setActiveChatUid(uid || '');
            }
        } catch (e) {}
    }

    function chatCacheKey() {
        return currentUser ? ('sc_chat_list_cache_' + currentUser.uid) : '';
    }

    function saveChatListCache(immediate) {
        var key = chatCacheKey();
        if (!key) return;
        var writeFn = function () {
            saveListCacheTimer = null;
            var k = chatCacheKey();
            if (!k) return;
            scStore.setJSON(k, {
                friends: friends,
                chatMetas: chatMetas,
                savedAt: Date.now()
            });
        };
        if (immediate) {
            if (saveListCacheTimer) { clearTimeout(saveListCacheTimer); saveListCacheTimer = null; }
            writeFn();
            return;
        }
        if (saveListCacheTimer) clearTimeout(saveListCacheTimer);
        saveListCacheTimer = setTimeout(writeFn, 1200);
    }

    function hydrateChatListFromCache() {
        var key = chatCacheKey();
        if (!key) return false;
        var cached = scStore.getJSON(key, null);
        if (!cached || !Array.isArray(cached.friends)) return false;
        friends = cached.friends;
        chatMetas = cached.chatMetas || {};
        friends.forEach(function (uid) {
            var p = UserCache.peek(uid);
            if (p) friendProfiles[uid] = p;
        });
        renderChatFriendList();
        return friends.length > 0;
    }

    function renderChatListSkeleton() {
        var el = $('scChatFriendsList');
        if (!el) return;
        var html = '';
        for (var i = 0; i < 6; i++) {
            html += '<div style="display:flex;align-items:center;gap:12px;padding:10px 12px;">' +
                '<div class="sc-skeleton" style="width:48px;height:48px;border-radius:50%;flex:0 0 auto;"></div>' +
                '<div style="flex:1;display:flex;flex-direction:column;gap:8px;">' +
                '<div class="sc-skeleton" style="height:14px;width:58%;"></div>' +
                '<div class="sc-skeleton" style="height:12px;width:82%;"></div></div></div>';
        }
        el.innerHTML = html;
    }

    function renderMsgSkeleton() {
        var el = $('scChatMessages');
        if (!el) return;
        el.innerHTML =
            '<div style="display:flex;flex-direction:column;gap:12px;padding:12px 4px;">' +
            '<div class="sc-skeleton" style="height:44px;width:64%;border-radius:18px;"></div>' +
            '<div class="sc-skeleton" style="height:48px;width:54%;border-radius:18px;align-self:flex-end;"></div>' +
            '<div class="sc-skeleton" style="height:64px;width:72%;border-radius:18px;"></div>' +
            '<div class="sc-skeleton" style="height:40px;width:46%;border-radius:18px;align-self:flex-end;"></div>' +
            '</div>';
    }

    if (!isEmbedded) {
        AuthUI.init({
            loginTitleKey: 'auth.chatWelcomeTitle',
            loginSubKey: 'auth.chatWelcomeSub',
            signupTitleKey: 'auth.signupTitle'
        });
    }

    function openModal(id) {
        if ($('scModalBg')) $('scModalBg').classList.add('active');
        if ($(id)) $(id).classList.add('active');
    }
    function closeModal(id) {
        if ($('scModalBg')) $('scModalBg').classList.remove('active');
        if (id && $(id)) $(id).classList.remove('active');
        else document.querySelectorAll('.sc-modal').forEach(function (m) { m.classList.remove('active'); });
    }
    if (!isEmbedded) {
        window.openModal = openModal;
        window.closeModal = closeModal;
    }

    function resetAllChatSessionState() {
        currentUser = null;
        userProfile = null;
        stopRelTimeTimers();
        if (friendUnsub) { friendUnsub(); friendUnsub = null; }
        if (chatMetaUnsub) { chatMetaUnsub(); chatMetaUnsub = null; }
        if (chatMsgUnsub) { chatMsgUnsub(); chatMsgUnsub = null; }
        if (activeFriendProfileUnsub) { activeFriendProfileUnsub(); activeFriendProfileUnsub = null; }
        activeChatUid = null;
        activeChatId = null;
        activeFriendName = '';
        setNativeActiveChat('');
        if (isEmbedded) document.body.classList.remove('sc-chat-thread-open');
        chatMetas = {};
        friends = [];
        friendProfiles = {};
        friendDocIds = {};
        realtimeMsgs = [];
        olderMsgs = [];
        pendingMsgs = [];
        chatMsgIndex = {};
        knownMsgIds = {};
        preloadedMsgs = {};
        preloadInflight = {};
        preloadLastUid = '';
        cachedOutbox = null;
        cachedOutboxKey = '';
        lastFriendListSig = '';
        lastHeaderSig = '';
        lastPinnedSig = '';
        lastComposerSig = '';
        deliveredMarkedIds = {};
        lastMarkedReadMaxTs = {};
        msgClockCache = {};
        msgClockCacheSize = 0;
        typingWrittenActive = false;
        lastWrittenTypingText = '';
        if (typingHideTimer) { clearTimeout(typingHideTimer); typingHideTimer = null; }
        if (recordingHideTimer) { clearTimeout(recordingHideTimer); recordingHideTimer = null; }
        if (listRecordingHideTimer) { clearTimeout(listRecordingHideTimer); listRecordingHideTimer = null; }
        lastActivityPreviewSig = '';
        lastHeaderActivityMode = 'normal';
        if (saveListCacheTimer) { clearTimeout(saveListCacheTimer); saveListCacheTimer = null; }
        clearSelection(true);
        cancelReply();
        cancelEdit();
        clearQueuedPhotos(true);
        closePhotoSourceMenu();
        stopVoiceRecording(true, '');
        clearVoiceRecordingActivity();
        closeVoicePreview(true);
        stopAllVoicePlayback();
        closePhotoViewer();
        closeViewOnceVoiceModal();
        setNativeSecureScreen(false);
        viewedOnceLocalCache = {};
        closeReactionPopup();
        closeSheet();
        hideSearchBar();
        updateTypingPreview();
        updateOfflineBanner();
        if ($('scChatActive')) $('scChatActive').style.display = 'none';
        if ($('scChatEmptyState')) $('scChatEmptyState').style.display = 'flex';
        var layout = $('scChatLayout');
        if (layout) layout.classList.remove('show-chat');
    }

    if (!isEmbedded) {
        auth.onAuthStateChanged(function (u) {
            if (!u) {
                if (Core && typeof Core.stopPresence === 'function') Core.stopPresence();
                resetAllChatSessionState();
                if (isBubbleMode) {
                    if ($('scAuthGate')) $('scAuthGate').style.display = 'none';
                    if ($('scBubbleAuthGate')) $('scBubbleAuthGate').style.display = 'flex';
                } else {
                    if ($('scBubbleAuthGate')) $('scBubbleAuthGate').style.display = 'none';
                    if ($('scAuthGate')) $('scAuthGate').style.display = 'flex';
                }
                return;
            }
            currentUser = u;
            loadViewedOnceCache();
            if ($('scAuthGate')) $('scAuthGate').style.display = 'none';
            if ($('scBubbleAuthGate')) $('scBubbleAuthGate').style.display = 'none';

            // Instant UserCache hydration before Firestore completes
            var cachedMe = UserCache.peek(u.uid) || {};
            var instantName = cachedMe.name || u.displayName || (u.email || '').split('@')[0] || t('app.studentFallback');
            var instantPhoto = cachedMe.photoData || ((u.photoURL && String(u.photoURL).indexOf('https://') === 0) ? u.photoURL : '');
            if ($('scUserName')) $('scUserName').textContent = instantName.length > 14 ? instantName.slice(0, 13) + '…' : instantName;
            if ($('scUserAvatar')) Core.setAvatarEl($('scUserAvatar'), instantName, instantPhoto);

            var bridge = getAndroidBridge();
            if (bridge && typeof bridge.onUserAuthenticated === 'function') {
                bridge.onUserAuthenticated(u.uid, u.displayName || '', u.email || '');
            }

            if (isBubbleMode) {
                userProfile = cachedMe || { name: instantName, photoData: instantPhoto };
                afterLoginInit();
            }

            AuthUI.ensureUserDoc(u).then(function () {
                return db.collection('users').doc(u.uid).get();
            }).catch(function () {
                return db.collection('users').doc(u.uid).get({ source: 'cache' }).catch(function () { return null; });
            }).then(function (snap) {
                userProfile = (snap && typeof snap.data === 'function' ? snap.data() : null) || cachedMe || {};
                if (userProfile.language && (userProfile.language === 'bn' || userProfile.language === 'en' || userProfile.language === 'system')) {
                    if (I18n && userProfile.language !== I18n.getPref()) {
                        I18n.setLang(userProfile.language, { persistCloud: false, silent: true });
                    }
                }
                if (typeof userProfile.chatHeadsEnabled === 'boolean' && bridge && typeof bridge.setChatHeadsEnabled === 'function') {
                    bridge.setChatHeadsEnabled(userProfile.chatHeadsEnabled);
                }
                if (Object.keys(userProfile).length) {
                    UserCache.seed(u.uid, userProfile);
                }
                if (!isBubbleMode) {
                    afterLoginInit();
                }
            }).catch(function (err) {
                try { console.warn('[Chat] auth profile init fallback:', err); } catch (e) {}
                userProfile = cachedMe || {};
                if (!isBubbleMode) {
                    afterLoginInit();
                }
            });
        });
    }

    function outboxKey() {
        return currentUser ? ('sc_chat_outbox_v1_' + currentUser.uid) : '';
    }
    function loadOutbox() {
        var k = outboxKey();
        if (!k) return [];
        if (cachedOutbox !== null && cachedOutboxKey === k) {
            return cachedOutbox;
        }
        var arr = scStore.getJSON(k, []);
        cachedOutbox = Array.isArray(arr) ? arr : [];
        cachedOutboxKey = k;
        return cachedOutbox;
    }
    function saveOutbox(arr) {
        var k = outboxKey();
        var next = Array.isArray(arr) ? arr : [];
        cachedOutbox = next;
        cachedOutboxKey = k;
        if (k) scStore.setJSON(k, next);
    }
    function getOutboxForChat(cid) {
        if (!cid) return [];
        return loadOutbox().filter(function (x) { return x && x._chatId === cid; });
    }
    function updateOfflineBanner() {
        var banner = $('scChatOfflineBanner');
        var txtEl = $('scChatOfflineText');
        if (!banner || !txtEl) return;
        var outbox = loadOutbox();
        var isOff = (typeof navigator !== 'undefined' && navigator.onLine === false);
        if (isOff || outbox.length > 0) {
            txtEl.textContent = t('chat.offlineQueueBanner', { n: I18n.toDigits(outbox.length) });
            banner.style.display = 'flex';
        } else {
            banner.style.display = 'none';
        }
    }
    function enqueueOfflineText(item) {
        if (!item || !item.id || !item._chatId || !currentUser) return;
        pendingMsgs = pendingMsgs.filter(function (pm) { return pm.id !== item.id; });
        var queue = loadOutbox().filter(function (x) { return x && x.id !== item.id; });
        var qItem = Object.assign({}, item, {
            _pending: true,
            _offlineQueued: true
        });
        queue.push(qItem);
        saveOutbox(queue);
        knownMsgIds[qItem.id] = true;
        updateOfflineBanner();
        if (activeChatId === qItem._chatId) {
            renderMessages({ force: true, smooth: true });
        }
    }
    function flushOutbox() {
        if (!currentUser || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
            updateOfflineBanner();
            return Promise.resolve();
        }
        outboxFlushChain = outboxFlushChain.then(function () {
            if (!currentUser || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
            var queue = loadOutbox();
            if (!queue.length) { updateOfflineBanner(); return; }
            var idx = 0;
            function sendNext() {
                if (!currentUser || (typeof navigator !== 'undefined' && navigator.onLine === false) || idx >= queue.length) {
                    return Promise.resolve();
                }
                var item = queue[idx];
                idx += 1;
                if (!item || !item.id || !item._chatId || !item.to) {
                    saveOutbox(loadOutbox().filter(function (x) { return x && x.id !== (item && item.id); }));
                    return sendNext();
                }
                var cid = item._chatId;
                var msgRef = db.collection('chatMeta').doc(cid).collection('messages').doc(item.id);
                var metaRef = db.collection('chatMeta').doc(cid);
                var preview = String(item.text || '').length > 60 ? String(item.text || '').slice(0, 57) + '…' : String(item.text || '');
                var msgData = {
                    from: currentUser.uid,
                    to: item.to,
                    text: item.text || '',
                    ts: FV.serverTimestamp()
                };
                if (item.replyTo) msgData.replyTo = item.replyTo;
                var metaData = {
                    participants: [currentUser.uid, item.to],
                    lastMessage: preview,
                    lastTs: FV.serverTimestamp(),
                    lastFrom: currentUser.uid,
                    unread: FV.arrayUnion(item.to)
                };
                metaData['unreadCount.' + item.to] = FV.increment(1);
                var batch = db.batch();
                batch.set(msgRef, msgData);
                batch.set(metaRef, metaData, { merge: true });
                return batch.commit().then(function () {
                    saveOutbox(loadOutbox().filter(function (x) { return x && x.id !== item.id; }));
                    updateOfflineBanner();
                    sendChatPush(item.to, cid, 'text', item.text || '', nowServerMs(), !!item.replyTo, (item.replyTo && item.replyTo.from) || '', item.id || msgRef.id);
                    return sendNext();
                }).catch(function () {
                    return Promise.resolve();
                });
            }
            return sendNext();
        });
        return outboxFlushChain;
    }

    function refreshVisibleTimestamps() {
        if (!currentUser) return;
        renderChatFriendList();
        updateChatHeader();
        var msgContainer = $('scChatMessages');
        if (msgContainer && activeChatId) {
            msgContainer.querySelectorAll('.sc-date-divider').forEach(function (dv) {
                var rawMs = Number(dv.getAttribute('data-ts-ms') || 0);
                if (rawMs > 0) {
                    var span = dv.querySelector('span');
                    var lbl = I18n.dateDividerLabel(rawMs);
                    if (span && span.textContent !== lbl) span.textContent = lbl;
                }
            });
        }
    }
    function scheduleMidnightRollover() {
        if (midnightTimer) { clearTimeout(midnightTimer); midnightTimer = null; }
        var now = new Date();
        var nextMid = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1, 200);
        var waitMs = Math.max(5000, nextMid.getTime() - now.getTime());
        midnightTimer = setTimeout(function () {
            refreshVisibleTimestamps();
            scheduleMidnightRollover();
        }, waitMs);
    }
    var lastFriendPresenceRefreshAt = 0;
    function startRelTimeTimers() {
        stopRelTimeTimers();
        var tickMs = (DataPolicy && typeof DataPolicy.getFlag === 'function' && DataPolicy.getFlag('relTimeTickMs')) || 30000;
        relTimeTimer = setInterval(function () {
            if (document.hidden || !currentUser) return;
            refreshVisibleTimestamps();
            if (!isBasicMode() && friends.length && (Date.now() - lastFriendPresenceRefreshAt) >= 45000) {
                lastFriendPresenceRefreshAt = Date.now();
                UserCache.getMany(friends.slice(0, 25), true).then(function (map) {
                    if (!map) return;
                    Object.keys(map).forEach(function (uid) {
                        if (uid === activeChatUid && activeFriendProfileUnsub) return;
                        friendProfiles[uid] = map[uid];
                    });
                    renderChatFriendList();
                }).catch(function () {});
            }
        }, tickMs);
        scheduleMidnightRollover();
    }
    function stopRelTimeTimers() {
        if (relTimeTimer) { clearInterval(relTimeTimer); relTimeTimer = null; }
        if (midnightTimer) { clearTimeout(midnightTimer); midnightTimer = null; }
    }

    function updateDataModeUi() {
        if (DataPolicy && typeof DataPolicy.applyModeDom === 'function') {
            DataPolicy.applyModeDom();
        }
        updateSendBtnState();
        initReactionPopupUI();
    }

    function preloadChats(uid, friendList) {
        if (!uid || isBasicMode()) return Promise.resolve();
        var list = Array.isArray(friendList) && friendList.length ? friendList.slice() : friends.slice();
        if (!list.length && currentUser && currentUser.uid === uid) {
            hydrateChatListFromCache();
            list = friends.slice();
        }
        var metaPromise = Object.keys(chatMetas).length
            ? Promise.resolve()
            : db.collection('chatMeta').where('participants', 'array-contains', uid).get()
                .then(function (snap) {
                    snap.forEach(function (d) { chatMetas[d.id] = d.data({ serverTimestamps: 'estimate' }) || {}; });
                }).catch(function () {});

        var profPromise = list.length
            ? UserCache.getMany(list.slice(0, 15)).then(function (map) {
                friendProfiles = Object.assign({}, friendProfiles, map || {});
            }).catch(function () {})
            : Promise.resolve();

        return Promise.all([metaPromise, profPromise]).then(function () {
            var sorted = list.slice().sort(function (a, b) {
                var ma = chatMetas[chatIdFor(uid, a)];
                var mb = chatMetas[chatIdFor(uid, b)];
                return (mb ? msgTime(mb.lastTs) : 0) - (ma ? msgTime(ma.lastTs) : 0);
            }).slice(0, 3);
            return Promise.all(sorted.map(function (fUid) {
                var cid = chatIdFor(uid, fUid);
                if (preloadedMsgs[cid] || preloadInflight[cid]) return Promise.resolve();
                preloadInflight[cid] = true;
                return db.collection('chatMeta').doc(cid).collection('messages')
                    .orderBy('ts', 'asc').limitToLast(20).get()
                    .then(function (snap) {
                        var arr = [];
                        snap.forEach(function (d) {
                            var v = d.data({ serverTimestamps: 'estimate' }) || {};
                            v.id = d.id;
                            arr.push(v);
                        });
                        preloadedMsgs[cid] = arr;
                    }).catch(function () {}).then(function () {
                        delete preloadInflight[cid];
                    });
            }));
        }).catch(function () {});
    }

    function afterLoginInit() {
        if (DataPolicy && typeof DataPolicy.syncFromProfile === 'function') {
            DataPolicy.syncFromProfile(userProfile);
        }
        updateDataModeUi();
        if (!isEmbedded && DataPolicy && typeof DataPolicy.maybeShowSlowNetworkBanner === 'function') {
            DataPolicy.maybeShowSlowNetworkBanner();
        }

        if (!isEmbedded) {
            var nm = userProfile.name || (currentUser.email || '').split('@')[0] || t('app.studentFallback');
            if ($('scUserName')) $('scUserName').textContent = nm.length > 14 ? nm.slice(0, 13) + '…' : nm;
            if ($('scUserAvatar')) Core.setAvatarEl($('scUserAvatar'), nm, userProfile.photoData || '');
            Notif.maybePromptOnboarding(currentUser.uid);
            if (Core && typeof Core.startPresence === 'function') {
                Core.startPresence(currentUser.uid);
            }
        }

        try {
            var params = new URLSearchParams(location.search);
            var qPeer = params.get('peerUid') || params.get('chat') || bubblePeerUidParam || '';
            if (!qPeer) {
                var qChatId = params.get('chatId') || bubbleChatIdParam || '';
                if (qChatId && qChatId.indexOf('_') !== -1 && currentUser) {
                    var parts = qChatId.split('_');
                    qPeer = (parts[0] === currentUser.uid ? parts[1] : parts[0]) || '';
                } else if (qChatId && qChatId.indexOf('_') === -1) {
                    qPeer = qChatId;
                }
            }
            urlChatUid = qPeer || null;
        } catch (e) { urlChatUid = bubblePeerUidParam || null; }

        if (!hydrateChatListFromCache()) {
            renderChatListSkeleton();
        }
        if (!isEmbedded && Core && typeof Core.syncServerClock === 'function') {
            Core.syncServerClock(currentUser.uid);
        }
        startRelTimeTimers();
        updateOfflineBanner();
        if (currentUser && Notif && typeof Notif.syncFcmToken === 'function') {
            Notif.syncFcmToken(currentUser.uid);
        }
        if (isBubbleMode) {
            var bubbleLayout = $('scChatLayout');
            if (bubbleLayout) bubbleLayout.classList.add('show-chat');
            if (urlChatUid) {
                tryOpenUrlChat();
            }
        }
        loadFriendData();
        loadChatMetas();
        flushOutbox();

        if (!isEmbedded) {
            var idleFn = window.requestIdleCallback || function (cb) { return setTimeout(cb, 650); };
            idleFn(function () {
                if (currentUser && preloadLastUid !== currentUser.uid) {
                    preloadLastUid = currentUser.uid;
                    preloadChats(currentUser.uid, friends);
                }
            });
        }
    }

    function handleFriendSnap(snap) {
        friends = [];
        friendDocIds = {};
        snap.forEach(function (d) {
            var v = d.data() || {};
            var other = (v.users || []).find(function (x) { return x !== currentUser.uid; });
            if (other) {
                friends.push(other);
                friendDocIds[other] = d.id;
            }
        });
        UserCache.getMany(friends).then(function (map) {
            if (map) {
                Object.keys(map).forEach(function (uid) {
                    var existing = friendProfiles[uid];
                    if (uid === activeChatUid && activeFriendProfileUnsub && existing && !existing._presenceStale) {
                        friendProfiles[uid] = Object.assign({}, map[uid], existing);
                    } else {
                        friendProfiles[uid] = map[uid];
                    }
                });
            }
            saveChatListCache();
            renderChatFriendList();
            updateChatHeader();
            tryOpenUrlChat();
        });
    }

    function loadFriendData() {
        if (!currentUser) return Promise.resolve();
        if (friendUnsub) { friendUnsub(); friendUnsub = null; }
        var q = db.collection('friendships').where('users', 'array-contains', currentUser.uid);
        if (isBasicMode()) {
            return q.get().then(handleFriendSnap).catch(function () {});
        }
        friendUnsub = q.onSnapshot(handleFriendSnap, function () {});
        return Promise.resolve();
    }

    function tryOpenUrlChat() {
        if (!urlChatUid) return;
        var uid = urlChatUid;
        if (isBubbleMode || friends.indexOf(uid) !== -1 || friendProfiles[uid]) {
            urlChatUid = null;
            openChat(uid);
            if (!friendProfiles[uid]) {
                UserCache.get(uid).then(function (p) {
                    if (p) {
                        friendProfiles[uid] = p;
                        updateChatHeader();
                    }
                }).catch(function () {});
            }
        } else {
            UserCache.get(uid).then(function (p) {
                if (p) friendProfiles[uid] = p;
                urlChatUid = null;
                openChat(uid);
            }).catch(function () {
                urlChatUid = null;
                openChat(uid);
            });
        }
    }

    function chatIdFor(a, b) {
        var s = [a, b].sort();
        return s[0] + '_' + s[1];
    }

    function handleMetaSnap(snap) {
        var prevActiveRead = activeChatId && activeChatUid && chatMetas[activeChatId] && chatMetas[activeChatId].lastRead
            ? msgTime(chatMetas[activeChatId].lastRead[activeChatUid])
            : 0;
        chatMetas = {};
        snap.forEach(function (d) { chatMetas[d.id] = d.data({ serverTimestamps: 'estimate' }) || {}; });
        saveChatListCache(false);
        renderChatFriendList();
        updateChatHeader();
        updatePinnedBar();
        updateComposerState();
        if (activeChatId && activeChatUid) {
            var nextActiveRead = chatMetas[activeChatId] && chatMetas[activeChatId].lastRead
                ? msgTime(chatMetas[activeChatId].lastRead[activeChatUid])
                : 0;
            if (nextActiveRead !== prevActiveRead && realtimeMsgs.length) {
                renderMessages({ force: false, skipScroll: true });
            }
        }
    }

    function loadChatMetas() {
        if (!currentUser) return Promise.resolve();
        if (chatMetaUnsub) { chatMetaUnsub(); chatMetaUnsub = null; }
        var q = db.collection('chatMeta').where('participants', 'array-contains', currentUser.uid);
        if (isBasicMode()) {
            return q.get().then(handleMetaSnap).catch(function () {});
        }
        chatMetaUnsub = q.onSnapshot(handleMetaSnap, function () {});
        return Promise.resolve();
    }

    function unreadCountFor(meta) {
        if (!meta) return 0;
        if (meta.unreadCount && typeof meta.unreadCount[currentUser.uid] === 'number') {
            return meta.unreadCount[currentUser.uid];
        }
        if (Array.isArray(meta.unread) && meta.unread.indexOf(currentUser.uid) !== -1) return 1;
        return 0;
    }

    // Pill Filter & Expandable Search
    if ($('scToggleFriendSearch')) {
        $('scToggleFriendSearch').addEventListener('click', function () {
            Core.haptic('tap');
            var wrap = $('scChatSearchWrap');
            if (!wrap) return;
            var open = wrap.classList.toggle('open');
            if (open && $('scChatSearch')) {
                setTimeout(function () { $('scChatSearch').focus(); }, 120);
            } else if (!open && $('scChatSearch')) {
                $('scChatSearch').value = '';
                renderChatFriendList();
            }
        });
    }

    document.querySelectorAll('#scChatFilterPills .sc-chat-pill').forEach(function (pill) {
        pill.addEventListener('click', function () {
            Core.haptic('tap');
            activeFilter = pill.getAttribute('data-filter') || 'all';
            document.querySelectorAll('#scChatFilterPills .sc-chat-pill').forEach(function (x) {
                x.classList.toggle('active', x === pill);
            });
            renderChatFriendList();
        });
    });

    if ($('scNewChatBtn')) {
        $('scNewChatBtn').addEventListener('click', function () {
            Core.haptic('tap');
            if (!friends.length) {
                showToast(t('chat.addFriendFirst'));
                return;
            }
            var html = '<div class="sc-sheet-actions" id="scNewChatSheetList">';
            friends.forEach(function (uid) {
                var p = friendProfiles[uid] || UserCache.peek(uid) || {};
                var nm = p.name || p.username || t('app.friendFallback');
                var online = canSeeOnline(uid, p);
                var stText = friendStatusText(uid, p);
                html += '<button type="button" class="sc-sheet-action" data-new-uid="' + escapeHtml(uid) + '">' +
                    '<div class="sc-chat-friend-avatar' + (online ? ' online' : '') + '" style="width:36px;height:36px;font-size:.82rem;">' + Core.avatarInnerHtml(nm, p.photoData) + '</div>' +
                    '<span style="flex:1;">' + escapeHtml(nm) + '</span>' +
                    (stText ? '<span style="font-size:.76rem;color:' + (online ? '#22C55E' : 'var(--muted)') + ';">' + escapeHtml(stText) + '</span>' : '') +
                    '</button>';
            });
            html += '</div>';
            openSheet(t('chat.newChatTitle'), html);
            var listEl = $('scNewChatSheetList');
            if (listEl) {
                listEl.addEventListener('click', function (e) {
                    var btn = e.target.closest ? e.target.closest('[data-new-uid]') : null;
                    if (!btn) return;
                    var uid = btn.getAttribute('data-new-uid');
                    closeSheet();
                    openChat(uid);
                });
            }
        });
    }

    function attachSwipeAndLongPress(wrap, btn, uid) {
        var startX = 0, startY = 0, dx = 0, swiping = false, lpTimer = null;
        btn.addEventListener('touchstart', function (e) {
            if (e.touches.length !== 1) return;
            startX = e.touches[0].clientX;
            startY = e.touches[0].clientY;
            dx = 0;
            swiping = false;
            lpTimer = setTimeout(function () {
                lpTimer = null;
                Core.haptic('heavy');
                activeChatUid = uid;
                activeChatId = chatIdFor(currentUser.uid, uid);
                openProfileSheet();
            }, 520);
        }, { passive: true });

        btn.addEventListener('touchmove', function (e) {
            var touch = e.touches[0];
            if (!touch) return;
            var diffX = touch.clientX - startX;
            var diffY = touch.clientY - startY;
            if (Math.abs(diffX) > 12 || Math.abs(diffY) > 12) {
                if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
            }
            if (Math.abs(diffX) > 18 && Math.abs(diffX) > Math.abs(diffY) * 1.4) {
                swiping = true;
                dx = Math.max(-96, Math.min(96, diffX));
                btn.style.transform = 'translate3d(' + dx + 'px, 0, 0)';
            }
        }, { passive: true });

        btn.addEventListener('touchend', function () {
            if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
            btn.style.transform = '';
            if (swiping && Math.abs(dx) > 64) {
                Core.haptic('tap');
                if (dx > 0) {
                    toggleMuteFor(uid);
                } else {
                    activeChatUid = uid;
                    activeChatId = chatIdFor(currentUser.uid, uid);
                    openClearConfirm();
                }
            }
            dx = 0;
            swiping = false;
        }, { passive: true });
    }

    function renderChatFriendList() {
        var el = $('scChatFriendsList');
        if (!el || !currentUser) return;

        var q = ($('scChatSearch') && $('scChatSearch').value || '').trim().toLowerCase();
        var list = friends.slice();
        list.sort(function (a, b) {
            var ma = chatMetas[chatIdFor(currentUser.uid, a)];
            var mb = chatMetas[chatIdFor(currentUser.uid, b)];
            var ta = ma ? msgTime(ma.lastTs) : 0;
            var tb = mb ? msgTime(mb.lastTs) : 0;
            if (ta !== tb) return tb - ta;
            var pa = friendProfiles[a] || UserCache.peek(a) || {};
            var pb = friendProfiles[b] || UserCache.peek(b) || {};
            return String(pa.name || '').localeCompare(String(pb.name || ''));
        });

        list = list.filter(function (uid) {
            var p = friendProfiles[uid] || UserCache.peek(uid) || {};
            var meta = chatMetas[chatIdFor(currentUser.uid, uid)];
            if (activeFilter === 'unread' && unreadCountFor(meta) < 1) return false;
            if (activeFilter === 'online' && !canSeeOnline(uid, p)) return false;
            if (q) {
                var nameHit = String(p.name || p.username || '').toLowerCase().indexOf(q) !== -1;
                var msgHit = meta && meta.lastMessage && meta.lastMessage.toLowerCase().indexOf(q) !== -1;
                if (!nameHit && !msgHit) return false;
            }
            return true;
        });

        if (!list.length) {
            var emptyKey = 'EMPTY:' + activeFilter;
            if (lastFriendListSig === emptyKey) return;
            lastFriendListSig = emptyKey;
            var msg = activeFilter === 'unread' ? t('chat.emptyUnread')
                : (activeFilter === 'online' ? t('chat.emptyOnline')
                    : t('chat.emptyFriends'));
            el.innerHTML = '<div class="sc-empty" style="padding:28px 14px;"><i class="fas fa-user-group"></i><p>' + escapeHtml(msg) + '</p></div>';
            return;
        }

        if (listRecordingHideTimer) {
            clearTimeout(listRecordingHideTimer);
            listRecordingHideTimer = null;
        }
        var minRecRemMs = 0;

        var rows = [];
        var sigParts = [activeFilter, activeChatUid || '', (I18n && I18n.getLang) ? I18n.getLang() : '', (userProfile && userProfile.lastSeenPrivacy) || 'everyone'];
        list.forEach(function (uid) {
            var p = friendProfiles[uid] || UserCache.peek(uid) || {};
            var name = p.name || p.username || t('app.friendFallback');
            var online = canSeeOnline(uid, p);
            var cid = chatIdFor(currentUser.uid, uid);
            var meta = chatMetas[cid];
            var cnt = unreadCountFor(meta);
            var muted = !!(meta && Array.isArray(meta.muted) && meta.muted.indexOf(currentUser.uid) !== -1);
            var recRemMs = getRecordingRemainingMs(meta, uid, p);
            var recording = recRemMs > 0;
            if (recording && (!minRecRemMs || recRemMs < minRecRemMs)) minRecRemMs = recRemMs;
            var typing = !recording && isTypingIn(meta, uid);
            var blocked = !!(meta && Array.isArray(meta.blockedBy) && meta.blockedBy.length);

            var preview;
            if (recording) preview = t('chat.recordingAudio');
            else if (typing) preview = t('chat.typing');
            else if (meta && meta.lastMessage) {
                var lm = meta.lastMessage;
                if (lm === '📷 ছবি' || lm === '📷 Photo') lm = t('chat.photoPreview');
                else if (lm === '🎤 ভয়েস' || lm === '🎤 ভয়েস মেসেজ' || lm === '🎤 Voice' || lm === '🎤 Voice message') lm = t('chat.voicePreview');
                else if (lm === '① ছবি' || lm === '① Photo') lm = t('chat.viewOncePhotoPreview');
                else if (lm === '① ভয়েস মেসেজ' || lm === '① Voice message') lm = t('chat.viewOnceVoicePreview');
                else if (lm === '📞 অডিও কল' || lm === '📞 Audio call') lm = t('call.previewAudioCall');
                else if (lm === '📞 মিসড কল' || lm === '📞 Missed call') lm = t('call.previewMissedCall');
                else if (lm === '📹 ভিডিও কল' || lm === '📹 Video call') lm = t('call.previewVideoCall');
                else if (lm === '📹 মিসড ভিডিও কল' || lm === '📹 Missed video call') lm = t('call.previewMissedVideo');
                preview = (meta.lastFrom === currentUser.uid ? t('chat.youPrefix') : '') + lm;
            }
            else preview = friendStatusText(uid, p) || '';

            var timeText = (meta && meta.lastTs) ? I18n.timeAgo(meta.lastTs) : '';
            var photoKey = p.photoData ? String(p.photoData.length) : '0';
            sigParts.push([uid, name, online ? 1 : 0, cnt, muted ? 1 : 0, recording ? 1 : 0, typing ? 1 : 0, blocked ? 1 : 0, preview, timeText, photoKey].join('|'));
            rows.push({
                uid: uid,
                p: p,
                name: name,
                online: online,
                cnt: cnt,
                muted: muted,
                recording: recording,
                typing: typing,
                blocked: blocked,
                preview: preview,
                timeText: timeText
            });
        });

        if (minRecRemMs > 0) {
            listRecordingHideTimer = setTimeout(renderChatFriendList, Math.max(400, minRecRemMs + 150));
        }

        var nextListSig = sigParts.join('\x1f');
        if (nextListSig === lastFriendListSig) return;
        lastFriendListSig = nextListSig;

        var frag = document.createDocumentFragment();
        rows.forEach(function (r) {
            var wrap = document.createElement('div');
            wrap.className = 'sc-chat-swipe-wrap';
            wrap.innerHTML = '<div class="sc-chat-swipe-bg"><span><i class="fas fa-bell-slash"></i> ' + escapeHtml(t('chat.swipeMute')) + '</span><span>' + escapeHtml(t('chat.swipeClear')) + ' <i class="fas fa-broom"></i></span></div>';

            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'sc-chat-friend' + (r.uid === activeChatUid ? ' active' : '');
            var cntText = r.cnt > 99 ? (I18n.toDigits(99) + '+') : I18n.toDigits(r.cnt);
            var previewClass = r.recording ? ' recording' : (r.typing ? ' typing' : (r.cnt > 0 ? ' unread' : ''));
            var previewHtml = (r.recording ? '<i class="fas fa-microphone sc-list-rec-mic" aria-hidden="true"></i>' : '') + escapeHtml(r.preview);
            btn.innerHTML =
                '<div class="sc-chat-friend-avatar' + (r.online ? ' online' : '') + '">' + Core.avatarInnerHtml(r.name, r.p.photoData) + '</div>' +
                '<div class="sc-chat-friend-info">' +
                    '<div class="sc-chat-friend-top">' +
                        '<div class="sc-chat-friend-name">' + escapeHtml(r.name) +
                            (r.muted ? '<i class="fas fa-bell-slash sc-mute-ico"></i>' : '') +
                            (r.blocked ? '<i class="fas fa-ban sc-mute-ico"></i>' : '') +
                        '</div>' +
                        (r.timeText ? '<span class="sc-chat-friend-time">' + escapeHtml(r.timeText) + '</span>' : '') +
                    '</div>' +
                    '<div class="sc-chat-friend-bottom">' +
                        '<div class="sc-chat-friend-preview' + previewClass + '">' + previewHtml + '</div>' +
                        (r.cnt > 0 ? '<span class="sc-chat-friend-badge" style="' + (r.muted ? 'background:#94A3B8;box-shadow:none;' : '') + '">' + escapeHtml(cntText) + '</span>' : '') +
                    '</div>' +
                '</div>';

            btn.addEventListener('click', function () {
                Core.haptic('tap');
                openChat(r.uid);
            });
            attachSwipeAndLongPress(wrap, btn, r.uid);
            wrap.appendChild(btn);
            frag.appendChild(wrap);
        });
        el.innerHTML = '';
        el.appendChild(frag);
    }

    function detachActiveChatMsgListener() {
        if (chatMsgUnsub) {
            try { chatMsgUnsub(); } catch (e) {}
            chatMsgUnsub = null;
        }
    }

    function detachActiveChatProfileListener() {
        if (activeFriendProfileUnsub) {
            try { activeFriendProfileUnsub(); } catch (e) {}
            activeFriendProfileUnsub = null;
        }
    }

    function applyFetchedFriendProfile(friendUid, data, fromServer) {
        if (!friendUid || !data) return;
        var prevPhoto = (friendProfiles[friendUid] && friendProfiles[friendUid].photoData) || '';
        var seeded = (UserCache && typeof UserCache.seed === 'function')
            ? UserCache.seed(friendUid, data, { fromLive: !!fromServer })
            : data;
        friendProfiles[friendUid] = seeded || data;
        if (activeChatUid === friendUid) {
            activeFriendName = data.name || data.username || t('app.friendFallback');
            updateChatHeader();
            renderChatFriendList();
            if (prevPhoto !== (data.photoData || '') && realtimeMsgs.length) {
                renderMessages({ force: false, skipScroll: true });
            }
        } else {
            renderChatFriendList();
        }
    }

    function attachActiveChatProfileListener(friendUid) {
        detachActiveChatProfileListener();
        if (!currentUser || !friendUid || activeChatUid !== friendUid) return;
        if (isBasicMode()) {
            UserCache.get(friendUid, true).then(function (fetched) {
                if (fetched) applyFetchedFriendProfile(friendUid, fetched, true);
            }).catch(function () {});
            return;
        }
        activeFriendProfileUnsub = db.collection('users').doc(friendUid).onSnapshot(function (snap) {
            if (!snap || !snap.exists) return;
            var fromServer = !snap.metadata || !snap.metadata.fromCache;
            // Ignore stale local cache presence snapshot if we already have live profile state
            if (!fromServer && friendProfiles[friendUid] && !friendProfiles[friendUid]._presenceStale) return;
            var data = snap.data({ serverTimestamps: 'estimate' }) || {};
            if (fromServer && data.lastSeen && Core && typeof Core.observeServerTimestamp === 'function') {
                Core.observeServerTimestamp(data.lastSeen);
            }
            applyFetchedFriendProfile(friendUid, data, fromServer);
        }, function () {});
    }

    function attachActiveChatMsgListener(cid, friendUid) {
        if (!currentUser || !cid || activeChatId !== cid) return;
        detachActiveChatMsgListener();

        var ps = pageSize();
        var msgQuery = db.collection('chatMeta').doc(cid).collection('messages')
            .orderBy('ts', 'asc').limitToLast(ps);
        var needInitialScroll = !realtimeMsgs.length;

        // Instant cache-first hydration if available
        msgQuery.get({ source: 'cache' }).then(function (cacheSnap) {
            if (activeChatId !== cid || !cacheSnap || cacheSnap.empty) return;
            var cIncoming = [];
            var cDocs = [];
            cacheSnap.forEach(function (d) {
                var v = d.data({ serverTimestamps: 'estimate' }) || {};
                v.id = d.id;
                cDocs.push(d);
                cIncoming.push(v);
                knownMsgIds[v.id] = true;
            });
            if (!olderMsgs.length && cDocs.length) {
                oldestCursorDoc = cDocs[0];
                hasMoreOlder = cDocs.length >= ps;
            }
            realtimeMsgs = cIncoming;
            preloadedMsgs[cid] = cIncoming.slice();
            var keepBot = needInitialScroll || stickyAtBottom || isAtBottom();
            renderMessages({ force: keepBot, smooth: false, preserveBottom: keepBot });
            needInitialScroll = false;
        }).catch(function () {});

        chatMsgUnsub = msgQuery.onSnapshot({ includeMetadataChanges: true }, function (snap) {
            if (activeChatId !== cid) return;
            var incoming = [];
            var docs = [];
            var hasPendingWrites = !!(snap.metadata && snap.metadata.hasPendingWrites);
            var fromServer = !snap.metadata || !snap.metadata.fromCache;
            snap.forEach(function (d) {
                var v = d.data({ serverTimestamps: 'estimate' }) || {};
                v.id = d.id;
                if (fromServer && !hasPendingWrites && v.ts && Core && typeof Core.observeServerTimestamp === 'function') {
                    Core.observeServerTimestamp(v.ts);
                }
                docs.push(d);
                incoming.push(v);
            });
            if (!olderMsgs.length && docs.length) {
                oldestCursorDoc = docs[0];
                hasMoreOlder = docs.length >= ps;
            }

            var wasSticky = stickyAtBottom || isAtBottom();
            var hasNewOwn = false;
            var newFriendCount = 0;
            incoming.forEach(function (m) {
                if (!knownMsgIds[m.id]) {
                    knownMsgIds[m.id] = true;
                    if (m.from === currentUser.uid) {
                        hasNewOwn = true;
                    } else {
                        newFriendCount++;
                    }
                }
            });

            realtimeMsgs = incoming;
            preloadedMsgs[cid] = incoming.slice(-20);

            // Recipient marking deliveredAt on received messages (deduplicated)
            if (currentUser && activeChatId === cid) {
                var undeliveredRefs = [];
                snap.forEach(function (d) {
                    if (deliveredMarkedIds[d.id]) return;
                    var data = d.data({ serverTimestamps: 'estimate' }) || {};
                    if (data.from && data.from !== currentUser.uid && !data.deliveredAt && !data.deleted) {
                        deliveredMarkedIds[d.id] = true;
                        undeliveredRefs.push(d.ref);
                    }
                });
                if (undeliveredRefs.length > 0) {
                    var dBatch = db.batch();
                    undeliveredRefs.forEach(function (ref) {
                        dBatch.update(ref, { deliveredAt: FV.serverTimestamp() });
                    });
                    dBatch.commit().catch(function () {});
                }
            }

            var syncedIds = {};
            realtimeMsgs.forEach(function (m) { syncedIds[m.id] = true; });
            pendingMsgs = pendingMsgs.filter(function (pm) { return !syncedIds[pm.id]; });

            var curOutbox = loadOutbox();
            var filteredOutbox = curOutbox.filter(function (ox) { return ox && !(ox._chatId === cid && syncedIds[ox.id]); });
            if (filteredOutbox.length !== curOutbox.length) {
                saveOutbox(filteredOutbox);
                updateOfflineBanner();
            }

            if (needInitialScroll) {
                stickyAtBottom = true;
                renderMessages({ force: true, smooth: false });
            } else if (hasNewOwn) {
                stickyAtBottom = true;
                renderMessages({ force: true, smooth: true });
            } else if (newFriendCount > 0) {
                if (wasSticky) {
                    stickyAtBottom = true;
                    renderMessages({ force: true, smooth: true });
                } else {
                    renderMessages({ force: false, skipScroll: true });
                    unseenBelowCount += newFriendCount;
                    updateScrollBottomBtn();
                }
            } else {
                renderMessages({ force: wasSticky, preserveBottom: wasSticky, smooth: false });
            }
            needInitialScroll = false;
            maybeMarkRead();
        }, function () {});
    }

    function openChat(friendUid) {
        if (!currentUser || !friendUid) return;

        stopVoiceRecording(true, '');
        clearVoiceRecordingActivity();

        activeChatUid = friendUid;
        activeChatId = chatIdFor(currentUser.uid, friendUid);
        stickyAtBottom = true;
        chatOpenedAt = Date.now();
        setNativeActiveChat(friendUid);
        dismissNativeChatNotification(activeChatId);

        var p = friendProfiles[friendUid] || UserCache.peek(friendUid) || {};
        activeFriendName = p.name || p.username || t('app.friendFallback');
        attachActiveChatProfileListener(friendUid);

        clearSelection(true);
        cancelReply();
        cancelEdit();
        clearQueuedPhotos(true);
        closePhotoSourceMenu();
        closeVoicePreview(true);
        stopAllVoicePlayback();
        closePhotoViewer();
        closeViewOnceVoiceModal();
        closeReactionPopup();
        closeSheet();
        hideSearchBar();
        realtimeMsgs = [];
        olderMsgs = [];
        pendingMsgs = [];
        chatMsgIndex = {};
        knownMsgIds = {};
        deliveredMarkedIds = {};
        lastHeaderSig = '';
        lastHeaderActivityMode = 'normal';
        lastActivityPreviewSig = '';
        lastPinnedSig = '';
        lastComposerSig = '';
        typingWrittenActive = false;
        lastWrittenTypingText = '';
        oldestCursorDoc = null;
        hasMoreOlder = true;
        loadingOlder = false;
        unseenBelowCount = 0;
        updateScrollBottomBtn();
        updateOfflineBanner();

        if ($('scChatEmptyState')) $('scChatEmptyState').style.display = 'none';
        if ($('scChatActive')) $('scChatActive').style.display = 'flex';
        updateChatHeader();
        updatePinnedBar();
        if (isEmbedded) document.body.classList.add('sc-chat-thread-open');

        var layout = $('scChatLayout');
        if (layout && (isBubbleMode || window.innerWidth <= 760)) layout.classList.add('show-chat');

        var payload = { unread: FV.arrayRemove(currentUser.uid) };
        payload['unreadCount.' + currentUser.uid] = 0;
        payload['lastRead.' + currentUser.uid] = FV.serverTimestamp();
        db.collection('chatMeta').doc(activeChatId).set(payload, { merge: true }).catch(function () {});

        detachActiveChatMsgListener();
        var preloaded = preloadedMsgs[activeChatId];
        if (preloaded && preloaded.length) {
            realtimeMsgs = preloaded.slice();
            preloaded.forEach(function (pm) { knownMsgIds[pm.id] = true; });
            renderMessages({ force: true, smooth: false });
        } else {
            renderMsgSkeleton();
        }

        attachActiveChatMsgListener(activeChatId, friendUid);
        flushOutbox();

        renderChatFriendList();
        updateComposerState();
        updateSendBtnState();
    }

    function loadOlderMessages() {
        if (!currentUser || !activeChatId || loadingOlder || !hasMoreOlder || !oldestCursorDoc) return;
        loadingOlder = true;
        var ps = pageSize();
        var el = $('scChatMessages');
        var prevHeight = el ? el.scrollHeight : 0;
        var prevTop = el ? el.scrollTop : 0;

        db.collection('chatMeta').doc(activeChatId).collection('messages')
            .orderBy('ts', 'asc')
            .endBefore(oldestCursorDoc)
            .limitToLast(ps)
            .get()
            .then(function (snap) {
                var batch = [];
                var docs = [];
                snap.forEach(function (d) {
                    var v = d.data({ serverTimestamps: 'estimate' }) || {};
                    v.id = d.id;
                    docs.push(d);
                    batch.push(v);
                });
                if (docs.length) {
                    oldestCursorDoc = docs[0];
                }
                hasMoreOlder = docs.length >= ps;
                batch.forEach(function (m) { knownMsgIds[m.id] = true; });
                olderMsgs = batch.concat(olderMsgs);
                if (el) el.style.overflowAnchor = 'none';
                renderMessages({ force: false, skipScroll: true });
                if (el) {
                    var newHeight = el.scrollHeight;
                    el.scrollTop = Math.max(0, prevTop + (newHeight - prevHeight));
                    el.style.overflowAnchor = '';
                    stickyAtBottom = isAtBottom();
                }
            })
            .catch(function () {
                if (el) el.style.overflowAnchor = '';
            })
            .then(function () {
                loadingOlder = false;
            });
    }

    function closeChatOnMobile() {
        var layout = $('scChatLayout');
        if (layout) layout.classList.remove('show-chat');
        if (isEmbedded) document.body.classList.remove('sc-chat-thread-open');
        stopVoiceRecording(true, '');
        clearVoiceRecordingActivity();
        if (recordingHideTimer) { clearTimeout(recordingHideTimer); recordingHideTimer = null; }
        detachActiveChatMsgListener();
        detachActiveChatProfileListener();
        activeChatUid = null;
        activeChatId = null;
        activeFriendName = '';
        lastHeaderActivityMode = 'normal';
        lastActivityPreviewSig = '';
        stickyAtBottom = true;
        chatOpenedAt = 0;
        setNativeActiveChat('');
        realtimeMsgs = [];
        olderMsgs = [];
        pendingMsgs = [];
        chatMsgIndex = {};
        knownMsgIds = {};
        clearSelection(true);
        cancelReply();
        cancelEdit();
        clearQueuedPhotos(true);
        closePhotoSourceMenu();
        closeVoicePreview(true);
        stopAllVoicePlayback();
        closePhotoViewer();
        closeViewOnceVoiceModal();
        closeReactionPopup();
        closeSheet();
        hideSearchBar();
        updateTypingPreview();
        if ($('scChatActive')) $('scChatActive').style.display = 'none';
        if ($('scChatEmptyState')) $('scChatEmptyState').style.display = 'flex';
        renderChatFriendList();
    }

    function handleChatBack() {
        if (window.HamjaPhotoEditor && typeof window.HamjaPhotoEditor.closeActive === 'function' && window.HamjaPhotoEditor.closeActive()) {
            return true;
        }
        if (voVoiceState.open) { closeViewOnceVoiceModal(); return true; }
        if (viewerState.open) { closePhotoViewer(); return true; }
        if (photoMenuOpen) { closePhotoSourceMenu(); return true; }
        if (voiceRec.active) { stopVoiceRecording(true, ''); return true; }
        if (voicePrev.active) { closeVoicePreview(true); return true; }
        if (reactionState.open) { closeReactionPopup(); return true; }
        if (selectedMsgIds.length > 0) { clearSelection(); return true; }
        if (sheetOpen) { closeSheet(); return true; }
        if (searchState.open) { hideSearchBar(); return true; }
        if (document.querySelector('.sc-modal.active')) { closeModal(); return true; }
        if (activeChatUid && (!isEmbedded || window.innerWidth <= 760)) {
            closeChatOnMobile();
            return true;
        }
        return false;
    }
    if (!isEmbedded) {
        window.handleAndroidBack = handleChatBack;
    }

    function updateChatHeader() {
        if (!activeChatUid || !currentUser) return;
        var p = friendProfiles[activeChatUid] || UserCache.peek(activeChatUid) || {};
        var meta = chatMetas[activeChatId] || {};
        var recRemMs = getRecordingRemainingMs(meta, activeChatUid, p);
        var recording = recRemMs > 0;
        var typing = !recording && isTypingIn(meta, activeChatUid);
        var online = canSeeOnline(activeChatUid, p);
        var nm = p.name || p.username || activeFriendName || t('app.friendFallback');
        activeFriendName = nm;

        var activityMode = recording ? 'recording' : (typing ? 'typing' : 'normal');
        var statusLabel;
        var statusClass = 'sc-chat-header-status';
        if (recording) {
            statusLabel = t('chat.recordingAudio');
            statusClass = 'sc-chat-header-status recording';
        } else if (typing) {
            statusLabel = t('chat.typing');
            statusClass = 'sc-chat-header-status typing';
        } else {
            statusLabel = friendStatusText(activeChatUid, p);
        }

        var modeChanged = activityMode !== lastHeaderActivityMode;
        lastHeaderActivityMode = activityMode;
        var hdrSig = [activeChatUid, nm, p.photoData ? p.photoData.length : 0, online ? 1 : 0, activityMode, statusLabel, (userProfile && userProfile.lastSeenPrivacy) || 'everyone'].join('|');
        if (hdrSig !== lastHeaderSig) {
            lastHeaderSig = hdrSig;
            Core.setAvatarEl($('scChatHeaderAvatar'), nm, p.photoData || '');
            $('scChatHeaderAvatar').className = 'sc-chat-header-avatar' + (online ? ' online' : '');
            $('scChatHeaderName').textContent = nm;
            var st = $('scChatHeaderStatus');
            if (recording) {
                st.innerHTML = '';
                var wrap = document.createElement('span');
                wrap.className = 'sc-rec-status-inner';
                var ico = document.createElement('i');
                ico.className = 'fas fa-microphone sc-rec-status-mic';
                ico.setAttribute('aria-hidden', 'true');
                var lbl = document.createElement('span');
                lbl.textContent = statusLabel;
                wrap.appendChild(ico);
                wrap.appendChild(lbl);
                st.appendChild(wrap);
                st.setAttribute('aria-label', t('chat.recordingAudioAria', { name: nm }));
            } else {
                st.textContent = statusLabel;
                st.removeAttribute('aria-label');
            }
            st.style.display = statusLabel ? '' : 'none';
            st.className = statusClass + (modeChanged ? ' fade-in' : '');
            if (modeChanged && st.classList) {
                clearTimeout(st._fadeTimer);
                st._fadeTimer = setTimeout(function () {
                    st.classList.remove('fade-in');
                }, 240);
            }
        }

        updateTypingPreview();
        clearTimeout(recordingHideTimer);
        if (recording) {
            recordingHideTimer = setTimeout(updateChatHeader, Math.max(400, recRemMs + 150));
        }
        if (typing) {
            clearTimeout(typingHideTimer);
            typingHideTimer = setTimeout(updateChatHeader, 4600);
        }
    }

    function updatePinnedBar() {
        var bar = $('scPinnedBar');
        if (!bar) return;
        if (!activeChatId || !currentUser) {
            if (lastPinnedSig !== 'NONE') {
                lastPinnedSig = 'NONE';
                bar.style.display = 'none';
            }
            return;
        }
        var meta = chatMetas[activeChatId] || {};
        var pin = meta.pinned;
        if (!pin || !pin.id) {
            if (lastPinnedSig !== 'NONE') {
                lastPinnedSig = 'NONE';
                bar.style.display = 'none';
                bar.removeAttribute('data-pin-id');
            }
            return;
        }
        var pinName = (pin.from === currentUser.uid) ? t('app.you') : (activeFriendName || t('app.friendFallback'));
        var pinTxt = pin.text || t('chat.attachmentPreview');
        var pinSig = [activeChatId, pin.id, pinName, pinTxt].join('|');
        if (pinSig === lastPinnedSig) return;
        lastPinnedSig = pinSig;
        bar.style.display = 'flex';
        bar.setAttribute('data-pin-id', pin.id);
        $('scPinnedName').textContent = pinName;
        $('scPinnedText').textContent = pinTxt;
    }

    function chatBlockState() {
        var meta = (activeChatId && chatMetas[activeChatId]) || {};
        var arr = Array.isArray(meta.blockedBy) ? meta.blockedBy : [];
        return {
            iBlocked: arr.indexOf(currentUser.uid) !== -1,
            blockedMe: arr.indexOf(activeChatUid) !== -1
        };
    }

    function updateComposerState() {
        if (!activeChatId || !currentUser) return;
        var st = chatBlockState();
        var compSig = activeChatId + '|' + (st.iBlocked ? 1 : 0) + '|' + (st.blockedMe ? 1 : 0) + '|' + ((I18n && I18n.getLang) ? I18n.getLang() : '');
        if (compSig !== lastComposerSig) {
            lastComposerSig = compSig;
            var inp = $('scChatInput'), btn = $('scChatSend'), attachBtn = $('scChatAttachBtn'), callBtn = $('scChatCallBtn'), vCallBtn = $('scChatVideoCallBtn'), notice = $('scBlockNotice');
            if (st.iBlocked) {
                inp.disabled = true; btn.disabled = true; if (attachBtn) attachBtn.disabled = true; if (callBtn) callBtn.disabled = true; if (vCallBtn) vCallBtn.disabled = true;
                notice.classList.add('show');
                $('scBlockNoticeText').textContent = t('chat.blockedByMe');
            } else if (st.blockedMe) {
                inp.disabled = true; btn.disabled = true; if (attachBtn) attachBtn.disabled = true; if (callBtn) callBtn.disabled = true; if (vCallBtn) vCallBtn.disabled = true;
                notice.classList.add('show');
                $('scBlockNoticeText').textContent = t('chat.blockedMe');
            } else {
                inp.disabled = false; btn.disabled = false; if (attachBtn) attachBtn.disabled = false; if (callBtn) callBtn.disabled = false; if (vCallBtn) vCallBtn.disabled = false;
                notice.classList.remove('show');
            }
        }
        updateSendBtnState();
    }

    function mergedMessages() {
        var map = {};
        getOutboxForChat(activeChatId).forEach(function (m) { map[m.id] = m; });
        pendingMsgs.forEach(function (m) { map[m.id] = m; });
        olderMsgs.forEach(function (m) { map[m.id] = m; });
        realtimeMsgs.forEach(function (m) { map[m.id] = m; });
        var all = Object.keys(map).map(function (k) { return map[k]; });
        all.sort(compareMessages);
        return all;
    }

    function visibleMessages() {
        if (!currentUser || !activeChatId) return [];
        var meta = chatMetas[activeChatId] || {};
        var cleared = msgTime(meta.cleared && meta.cleared[currentUser.uid]);
        var all = mergedMessages();
        chatMsgIndex = {};
        all.forEach(function (m) { chatMsgIndex[m.id] = m; });
        return all.filter(function (m) {
            var mts = msgTime(m);
            if (mts && cleared && mts <= cleared) return false;
            if (isMessageDeletedForMe(m)) return false;
            return true;
        });
    }

    function statusTicks(m) {
        return '';
    }

    function renderStatusLineHtml(m) {
        if (!m || m.from !== currentUser.uid || m.deleted) return '';
        if (m._pending || m._uploading) {
            return '<span class="sc-status-text sending"><i class="fas fa-circle-notch fa-spin"></i> <span>' + escapeHtml(t('chat.statusSending')) + '</span></span>';
        }
        var meta = chatMetas[activeChatId] || {};
        var other = activeChatUid;
        var mts = msgTime(m);
        var readTs = msgTime(meta.lastRead && meta.lastRead[other]);
        var fp = friendProfiles[other] || UserCache.peek(other) || {};
        var deliveredTs = msgTime(m.deliveredAt);

        if (readTs && mts && readTs >= mts) {
            return '<div class="sc-status-seen-avatar" title="' + escapeHtml(t('chat.statusSeen')) + '">' +
                Core.avatarInnerHtml(activeFriendName, fp.photoData) +
            '</div>';
        }
        if (deliveredTs && mts && deliveredTs >= mts) {
            return '<span class="sc-status-text delivered">' + escapeHtml(t('chat.statusDelivered')) + '</span>';
        }
        return '<span class="sc-status-text sent">' + escapeHtml(t('chat.statusSent')) + '</span>';
    }

    function fmtClockCached(ts) {
        var ms = msgTime(ts);
        var lang = (I18n && I18n.getLang) ? I18n.getLang() : 'bn';
        var key = lang + '|' + ms;
        if (msgClockCache[key] !== undefined) return msgClockCache[key];
        var val = I18n.clockOf(ts);
        if (msgClockCacheSize > 400) {
            msgClockCache = {};
            msgClockCacheSize = 0;
        }
        msgClockCache[key] = val;
        msgClockCacheSize++;
        return val;
    }

    function highlightText(html) {
        var term = searchState.term;
        if (!term) return html;
        var esc = escapeHtml(term);
        if (!esc) return html;
        var lower = html.toLowerCase();
        var lterm = esc.toLowerCase();
        var out = '', i = 0, idx;
        while ((idx = lower.indexOf(lterm, i)) !== -1) {
            out += html.slice(i, idx) + '<mark class="sc-hl">' + html.slice(idx, idx + lterm.length) + '</mark>';
            i = idx + lterm.length;
        }
        out += html.slice(i);
        return out;
    }

    function buildMessageEl(m, isGrouped, isLatestSent) {
        var isMe = m.type === 'call' ? ((m.callerId || m.from) === currentUser.uid) : (m.from === currentUser.uid);
        var fp = friendProfiles[activeChatUid] || UserCache.peek(activeChatUid) || {};

        var hasReactions = !!(m.reactions && Object.keys(m.reactions).length > 0);
        var div = document.createElement('div');
        div.className = 'sc-chat-msg' + (isMe ? ' me' : '') + (isGrouped ? ' grouped' : '') + (m._pending ? ' pending' : '') + (hasReactions ? ' has-reactions' : '');
        div.setAttribute('data-mid', m.id);

        if (!m.deleted) {
            var hint = document.createElement('div');
            hint.className = 'sc-msg-reply-hint';
            hint.setAttribute('aria-hidden', 'true');
            hint.innerHTML = '<i class="fas fa-reply"></i>';
            div.appendChild(hint);
        }

        var swipeWrap = document.createElement('div');
        swipeWrap.className = 'sc-msg-swipe-wrap';

        var avatar = document.createElement('div');
        avatar.className = 'sc-chat-msg-avatar';
        avatar.innerHTML = Core.avatarInnerHtml(isMe ? ((userProfile && userProfile.name) || t('app.you')) : activeFriendName, isMe ? '' : fp.photoData);

        var bubble = document.createElement('div');
        bubble.className = 'sc-chat-bubble';

        if (!isMe && !isGrouped) {
            var nm = document.createElement('div');
            nm.className = 'sc-chat-name';
            nm.textContent = activeFriendName || t('app.friendFallback');
            bubble.appendChild(nm);
        }

        if (m.deleted) {
            var d = document.createElement('div');
            d.className = 'sc-deleted-text';
            d.innerHTML = '<i class="fas fa-ban"></i><span>' + escapeHtml(t('chat.deletedText')) + '</span>';
            bubble.appendChild(d);
        } else {
            if (m.forwarded) {
                var f = document.createElement('div');
                f.className = 'sc-forwarded-label';
                f.innerHTML = '<i class="fas fa-share"></i><span>' + escapeHtml(t('chat.forwarded')) + '</span>';
                bubble.appendChild(f);
            }
            var rep = m.replyTo;
            var repId = rep ? (rep.messageId || rep.id || '') : '';
            var repSender = rep ? (rep.senderName || rep.name || '') : '';
            var repPreview = rep ? (rep.textPreview || rep.text || '') : '';
            if (rep && (repId || repPreview)) {
                var q = document.createElement('div');
                q.className = 'sc-chat-reply-quote';
                q.setAttribute('data-jump', repId);
                q.innerHTML = (repSender ? '<div class="sc-chat-reply-name">' + escapeHtml(repSender) + '</div>' : '') +
                    '<div class="sc-chat-reply-text">' + escapeHtml(repPreview || t('chat.attachmentPreview')) + '</div>';
                bubble.appendChild(q);
            }
            var hasPhoto = (m.type === 'image' || !!(m.imageUrl || m._localUrl));
            var hasVoice = !hasPhoto && (m.type === 'audio' || m.type === 'voice' || !!(m.audioUrl || m._audioLocalUrl));
            var isViewOnce = !!(m.viewOnce && (hasPhoto || hasVoice));
            var basic = isBasicMode();
            if (isViewOnce) {
                bubble.classList.add('has-viewonce');
                var voOpened = isMsgViewedOnce(m);
                var voUnopenedSvg = '<svg class="sc-vo-svg" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 3a9 9 0 0 1 0 18"/><path d="M12 21a9 9 0 0 1 0-18" stroke-dasharray="2.4 3.2"/><path d="M10.5 9.5L12 8.2V16"/></svg>';
                var voOpenedSvg = '<svg class="sc-vo-svg" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 3a9 9 0 0 1 0 18"/><path d="M12 21a9 9 0 0 1 0-18" stroke-dasharray="2.4 3.2"/></svg>';

                if (m._uploadError) {
                    var voErrBtn = document.createElement('button');
                    voErrBtn.type = 'button';
                    voErrBtn.className = 'sc-msg-viewonce-card';
                    voErrBtn.setAttribute('data-retry-mid', m.id);
                    voErrBtn.innerHTML =
                        '<span class="sc-vo-card-icon">' + voUnopenedSvg + '</span>' +
                        '<span class="sc-vo-card-body">' +
                            '<span class="sc-vo-card-label">' + escapeHtml(hasPhoto ? t('chat.viewOncePhotoLabel') : t('chat.viewOnceVoiceLabel')) + '</span>' +
                            '<span class="sc-vo-card-sub">' + escapeHtml(t('chat.photoRetry')) + '</span>' +
                        '</span>' +
                        '<i class="fas fa-rotate-right sc-vo-card-media-ico" aria-hidden="true"></i>';
                    bubble.appendChild(voErrBtn);
                } else {
                    var voCard = document.createElement('button');
                    voCard.type = 'button';
                    voCard.className = 'sc-msg-viewonce-card' + (voOpened ? ' opened' : '');
                    voCard.setAttribute('data-viewonce-mid', m.id);
                    if (voOpened) voCard.setAttribute('aria-disabled', 'true');
                    var voLabel = voOpened
                        ? t('chat.viewOnceOpened')
                        : (hasPhoto ? t('chat.viewOncePhotoLabel') : t('chat.viewOnceVoiceLabel'));
                    var voSub = '';
                    if (m._uploading) {
                        var voPct = Math.min(100, Math.max(0, Number(m._progress || 0)));
                        voSub = '<span class="sc-vo-card-sub sc-vo-upload-pct">' + I18n.toDigits(voPct) + '%</span>';
                    } else if (!voOpened && hasVoice) {
                        voSub = '<span class="sc-vo-card-sub">' + escapeHtml(fmtAudioTime(m.duration || 0)) + '</span>';
                    }
                    var voRightIco = voOpened ? '' : ('<i class="fas ' + (hasPhoto ? 'fa-camera' : 'fa-microphone') + ' sc-vo-card-media-ico" aria-hidden="true"></i>');
                    voCard.innerHTML =
                        '<span class="sc-vo-card-icon">' + (voOpened ? voOpenedSvg : voUnopenedSvg) + '</span>' +
                        '<span class="sc-vo-card-body">' +
                            '<span class="sc-vo-card-label">' + escapeHtml(voLabel) + '</span>' +
                            voSub +
                        '</span>' +
                        voRightIco;
                    bubble.appendChild(voCard);
                }
            } else if (hasPhoto) {
                if (basic) {
                    var pHolder = document.createElement('button');
                    pHolder.type = 'button';
                    pHolder.className = 'sc-basic-media-placeholder';
                    pHolder.setAttribute('data-basic-photo', '1');
                    pHolder.innerHTML = '<i class="fas fa-image"></i><span>' + escapeHtml(t('chat.photoBasicPlaceholder')) + '</span>';
                    bubble.appendChild(pHolder);
                    var bCap = m.caption || m.text || '';
                    if (bCap) {
                        var bCapEl = document.createElement('div');
                        bCapEl.className = 'sc-msg-caption';
                        bCapEl.innerHTML = highlightText(escapeHtml(bCap));
                        bubble.appendChild(bCapEl);
                    }
                } else {
                    bubble.classList.add('has-photo');
                    var w = Math.max(1, Number(m.width) || 4);
                    var h = Math.max(1, Number(m.height) || 3);
                    var maxW = Math.min(240, Math.max(120, Math.round(310 * (w / h))));
                    var photoBox = document.createElement('div');
                    photoBox.className = 'sc-msg-photo-box';
                    photoBox.style.width = maxW + 'px';
                    photoBox.style.maxWidth = '100%';
                    photoBox.style.aspectRatio = w + ' / ' + h;

                    var displaySrc = m._localUrl || m.thumbUrl || m.imageUrl || '';
                    var imgEl = document.createElement('img');
                    imgEl.className = 'sc-msg-photo-img' + ((m._localUrl || loadedPhotoUrls[displaySrc]) ? ' loaded' : '');
                    imgEl.width = w;
                    imgEl.height = h;
                    imgEl.alt = m.caption ? m.caption : t('chat.photoPreview');
                    imgEl.loading = 'lazy';
                    imgEl.decoding = 'async';
                    imgEl.onload = function () {
                        loadedPhotoUrls[displaySrc] = true;
                        imgEl.classList.add('loaded');
                        if (stickyAtBottom && activeChatId) {
                            var mEl = $('scChatMessages');
                            if (mEl) {
                                programmaticScroll = true;
                                mEl.scrollTop = mEl.scrollHeight;
                                setTimeout(function () { programmaticScroll = false; }, 100);
                            }
                        }
                    };
                    imgEl.src = displaySrc;
                    photoBox.appendChild(imgEl);

                    if (m._uploading) {
                        var pct = Math.min(100, Math.max(0, Number(m._progress || 0)));
                        var circ = 125.66;
                        var offset = circ - (pct / 100) * circ;
                        var ov = document.createElement('div');
                        ov.className = 'sc-msg-photo-overlay';
                        ov.innerHTML =
                            '<div class="sc-msg-photo-ring">' +
                                '<svg viewBox="0 0 48 48"><circle class="bg" cx="24" cy="24" r="20"></circle>' +
                                '<circle class="fg" cx="24" cy="24" r="20" stroke-dasharray="' + circ + '" stroke-dashoffset="' + offset.toFixed(1) + '"></circle></svg>' +
                                '<span class="sc-msg-photo-pct">' + I18n.toDigits(pct) + '%</span>' +
                            '</div>';
                        photoBox.appendChild(ov);
                    } else if (m._uploadError) {
                        var errOv = document.createElement('div');
                        errOv.className = 'sc-msg-photo-overlay';
                        errOv.innerHTML =
                            '<button type="button" class="sc-msg-photo-retry-btn" data-retry-mid="' + escapeHtml(m.id) + '">' +
                                '<i class="fas fa-rotate-right"></i><span>' + escapeHtml(t('chat.photoRetry')) + '</span>' +
                            '</button>';
                        photoBox.appendChild(errOv);
                    }
                    bubble.appendChild(photoBox);

                    var capText = m.caption || m.text || '';
                    if (capText) {
                        var capEl = document.createElement('div');
                        capEl.className = 'sc-msg-caption';
                        capEl.innerHTML = highlightText(escapeHtml(capText));
                        bubble.appendChild(capEl);
                    }
                }
            } else if (hasVoice) {
                if (basic) {
                    var vHolder = document.createElement('button');
                    vHolder.type = 'button';
                    vHolder.className = 'sc-basic-media-placeholder';
                    vHolder.setAttribute('data-basic-voice', '1');
                    vHolder.innerHTML = '<i class="fas fa-microphone-slash"></i><span>' + escapeHtml(t('chat.voiceBasicPlaceholder')) + ' (' + escapeHtml(fmtAudioTime(m.duration || 0)) + ')</span>';
                    bubble.appendChild(vHolder);
                } else {
                    bubble.classList.add('has-voice');
                    var voiceWrap = document.createElement('div');
                    voiceWrap.className = 'sc-msg-voice';

                    var isThisActive = (audioPlayer.activeMid === m.id && audioPlayer.el);
                    var isThisPlaying = !!(isThisActive && !audioPlayer.el.paused);
                    var dur = Math.max(0, Number(m.duration || 0));
                    if (isThisActive && isFinite(audioPlayer.el.duration) && audioPlayer.el.duration > 0) {
                        dur = audioPlayer.el.duration;
                    }
                    var curT = (isThisActive && isFinite(audioPlayer.el.currentTime)) ? audioPlayer.el.currentTime : 0;
                    var playedRatio = (dur > 0 && isThisActive) ? Math.min(1, Math.max(0, curT / dur)) : 0;

                    var playWrap = document.createElement('div');
                    playWrap.className = 'sc-voice-play-wrap';
                    if (m._uploadError) {
                        playWrap.innerHTML =
                            '<button type="button" class="sc-voice-retry-pill" data-retry-mid="' + escapeHtml(m.id) + '" aria-label="' + escapeHtml(t('chat.photoRetry')) + '">' +
                                '<i class="fas fa-rotate-right"></i><span>' + escapeHtml(t('chat.photoRetry')) + '</span>' +
                            '</button>';
                    } else {
                        var vpHtml =
                            '<button type="button" class="sc-voice-play-btn' + (isThisPlaying ? ' playing' : '') + '" data-voice-play="' + escapeHtml(m.id) + '" aria-label="' + escapeHtml(isThisPlaying ? t('chat.voicePause') : t('chat.voicePlay')) + '">' +
                                '<span class="sc-vp-play" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 4 20 12 6 20 6 4"/></svg></span>' +
                                '<span class="sc-vp-pause" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="5" x2="8" y2="19"/><line x1="16" y1="5" x2="16" y2="19"/></svg></span>' +
                            '</button>';
                        if (m._uploading) {
                            var vPct = Math.min(100, Math.max(0, Number(m._progress || 0)));
                            var vCirc = 119.38;
                            var vOff = vCirc - (vPct / 100) * vCirc;
                            vpHtml +=
                                '<div class="sc-voice-upload-ring" aria-hidden="true">' +
                                    '<svg viewBox="0 0 44 44"><circle class="bg" cx="22" cy="22" r="19"></circle>' +
                                    '<circle class="fg" cx="22" cy="22" r="19" stroke-dasharray="' + vCirc + '" stroke-dashoffset="' + vOff.toFixed(1) + '"></circle></svg>' +
                                '</div>';
                        }
                        playWrap.innerHTML = vpHtml;
                    }
                    voiceWrap.appendChild(playWrap);

                    var vBody = document.createElement('div');
                    vBody.className = 'sc-voice-body';
                    var barsHeights = voiceWaveformHeights(m.id, 24);
                    var playedCount = Math.round(playedRatio * barsHeights.length);
                    var barsHtml = '<div class="sc-voice-bars" data-voice-bars="' + escapeHtml(m.id) + '">';
                    for (var bi = 0; bi < barsHeights.length; bi++) {
                        barsHtml += '<span class="sc-voice-bar' + (bi < playedCount ? ' played' : '') + '" style="height:' + barsHeights[bi] + '%;"></span>';
                    }
                    barsHtml += '</div>';

                    var spd = audioPlayer.speedByMid[m.id] || 1;
                    var displayTime = (isThisActive && curT > 0) ? curT : dur;
                    vBody.innerHTML = barsHtml +
                        '<div class="sc-voice-meta-row">' +
                            '<span class="sc-voice-dur">' + escapeHtml(fmtAudioTime(displayTime)) + '</span>' +
                            '<button type="button" class="sc-voice-speed-chip" data-voice-speed="' + escapeHtml(m.id) + '" aria-label="' + escapeHtml(t('chat.voiceSpeed')) + '">' + escapeHtml(spd + 'x') + '</button>' +
                        '</div>';
                    voiceWrap.appendChild(vBody);
                    bubble.appendChild(voiceWrap);
                }
            } else if (m.type === 'call') {
                bubble.classList.add('has-call');
                var cSt = m.callStatus || 'ended';
                var cType = m.callType === 'video' ? 'video' : 'audio';
                var cDur = Math.max(0, Number(m.durationSec || 0));
                var isMissedStyle = (cSt === 'missed' || cSt === 'declined' || cSt === 'busy') || (cSt === 'ended' && cDur === 0);
                var cTitle = cType === 'video' ? t('call.historyVideoCall') : t('call.historyAudioCall');
                if (cSt === 'missed') cTitle = isMe ? t('call.historyNoAnswer') : (cType === 'video' ? t('call.historyMissedVideo') : t('call.historyMissed'));
                else if (cSt === 'declined') cTitle = t('call.historyDeclined');
                else if (cSt === 'busy') cTitle = t('call.historyBusy');
                var cSub = cDur > 0 ? I18n.fmtTime(cDur) : t('call.historyTapBack');
                var cIconSvg = cType === 'video'
                    ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>'
                    : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/></svg>';

                var callCard = document.createElement('div');
                callCard.className = 'sc-msg-call-card';
                callCard.setAttribute('data-call-back', '1');
                callCard.setAttribute('data-call-type', cType);
                callCard.innerHTML =
                    '<div class="sc-msg-call-ico' + (isMissedStyle ? ' missed' : '') + '" aria-hidden="true">' + cIconSvg + '</div>' +
                    '<div class="sc-msg-call-info">' +
                        '<div class="sc-msg-call-title">' + escapeHtml(cTitle) + '</div>' +
                        '<div class="sc-msg-call-sub">' + escapeHtml(cSub) + '</div>' +
                    '</div>' +
                    '<button type="button" class="sc-msg-call-back" data-call-back="1" data-call-type="' + cType + '" aria-label="' + escapeHtml(cType === 'video' ? t('call.videoBtnTitle') : t('call.btnTitle')) + '">' +
                        cIconSvg +
                    '</button>';
                bubble.appendChild(callCard);
            } else {
                var emojiList = (!m.deleted && window.HamjaEmoji && typeof window.HamjaEmoji.parseEmojiOnly === 'function')
                    ? window.HamjaEmoji.parseEmojiOnly(m.text || '')
                    : null;
                if (emojiList && emojiList.length >= 1 && emojiList.length <= 3) {
                    bubble.classList.add('emoji-only');
                    var bigWrap = document.createElement('div');
                    bigWrap.className = 'sc-big-emoji-wrap ' + (emojiList.length === 1 ? 'single' : 'multi');
                    bigWrap.setAttribute('role', 'button');
                    bigWrap.setAttribute('tabindex', '0');
                    bigWrap.setAttribute('aria-label', emojiList.join(' '));
                    emojiList.forEach(function (em) {
                        if (basic) {
                            var emSpan = document.createElement('span');
                            emSpan.className = 'sc-basic-emoji ' + (emojiList.length === 1 ? 'single' : 'multi');
                            emSpan.textContent = em;
                            bigWrap.appendChild(emSpan);
                        } else {
                            var cp = window.HamjaEmoji.emojiToCodepoint(em);
                            var url = window.HamjaEmoji.getUrl(cp);
                            var bigImg = document.createElement('img');
                            bigImg.className = 'sc-big-emoji';
                            bigImg.width = emojiList.length === 1 ? 80 : 64;
                            bigImg.height = emojiList.length === 1 ? 80 : 64;
                            bigImg.src = url;
                            bigImg.alt = em;
                            bigImg.loading = 'lazy';
                            bigImg.decoding = 'async';
                            bigImg.draggable = false;
                            bigImg.onerror = function () {
                                this.onerror = null;
                                var span = document.createElement('span');
                                span.style.fontSize = (emojiList.length === 1 ? '52px' : '40px');
                                span.textContent = em;
                                this.replaceWith(span);
                            };
                            bigWrap.appendChild(bigImg);
                        }
                    });
                    if (!basic) {
                        bigWrap.addEventListener('click', function (e) {
                            e.stopPropagation();
                            if (window.HamjaEmoji) window.HamjaEmoji.replayBigEmoji(bigWrap);
                        });
                    }
                    bubble.appendChild(bigWrap);
                } else {
                    var txt = document.createElement('div');
                    txt.className = 'sc-msg-text';
                    var escTxt = highlightText(escapeHtml(m.text || ''));
                    if (window.HamjaEmoji && typeof window.HamjaEmoji.renderInlineEmojis === 'function') {
                        escTxt = window.HamjaEmoji.renderInlineEmojis(escTxt);
                    }
                    txt.innerHTML = escTxt;
                    bubble.appendChild(txt);
                }
            }
        }

        var foot = document.createElement('div');
        foot.className = 'sc-chat-time';
        var timeHtml = '<span>' + escapeHtml(fmtClockCached(m.ts)) + '</span>';
        if (m.edited && !m.deleted) timeHtml = '<span class="sc-msg-edited">' + escapeHtml(t('chat.editedTag')) + '</span>' + timeHtml;
        foot.innerHTML = timeHtml;
        bubble.appendChild(foot);

        // Message Reactions Badge
        if (!m.deleted && m.reactions && typeof m.reactions === 'object') {
            var rKeys = Object.keys(m.reactions);
            if (rKeys.length > 0) {
                var counts = {};
                rKeys.forEach(function (u) {
                    var rType = m.reactions[u];
                    if (rType) counts[rType] = (counts[rType] || 0) + 1;
                });
                var sortedTypes = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
                var badgeEl = document.createElement('div');
                badgeEl.className = 'sc-msg-reactions';
                badgeEl.setAttribute('role', 'button');
                badgeEl.setAttribute('tabindex', '0');
                badgeEl.setAttribute('data-reaction-mid', m.id);
                var iconsHtml = '<span class="sc-react-badge-icons">';
                sortedTypes.slice(0, 3).forEach(function (rType) {
                    var rObj = (window.HamjaEmoji && window.HamjaEmoji.getReaction(rType)) || { emoji: '❤️', codepoint: '2764_fe0f' };
                    if (basic) {
                        iconsHtml += '<span class="sc-basic-react-icon">' + escapeHtml(rObj.emoji) + '</span>';
                    } else {
                        iconsHtml += '<img src="' + ((window.HamjaEmoji && window.HamjaEmoji.getUrl(rObj.codepoint)) || '') + '" alt="' + escapeHtml(rObj.emoji) + '" draggable="false">';
                    }
                });
                iconsHtml += '</span>';
                if (rKeys.length > 1) {
                    iconsHtml += '<span class="sc-react-badge-count">' + I18n.toDigits(rKeys.length) + '</span>';
                }
                badgeEl.innerHTML = iconsHtml;
                badgeEl.addEventListener('click', function (e) {
                    e.stopPropagation();
                    openReactionDetailSheet(m);
                });
                bubble.appendChild(badgeEl);
            }
        }

        swipeWrap.appendChild(avatar);
        swipeWrap.appendChild(bubble);

        // Messenger-style status line for user latest sent message
        if (isLatestSent && isMe && !m.deleted) {
            var stLine = document.createElement('div');
            stLine.className = 'sc-msg-status-line';
            stLine.setAttribute('data-status-mid', m.id);
            stLine.innerHTML = renderStatusLineHtml(m);
            swipeWrap.appendChild(stLine);
        }

        div.appendChild(swipeWrap);
        return div;
    }

    function isAtBottom() {
        var el = $('scChatMessages');
        if (!el) return true;
        return (el.scrollHeight - el.scrollTop - el.clientHeight) <= 150;
    }

    function scrollMessagesToBottom(smooth) {
        var el = $('scChatMessages');
        if (!el) return;
        programmaticScroll = true;
        if (programmaticScrollTimer) clearTimeout(programmaticScrollTimer);
        programmaticScrollTimer = setTimeout(function () {
            programmaticScroll = false;
            programmaticScrollTimer = null;
        }, smooth ? 420 : 140);

        if (!smooth) {
            el.scrollTop = el.scrollHeight;
            requestAnimationFrame(function () {
                if (el && stickyAtBottom) el.scrollTop = el.scrollHeight;
                requestAnimationFrame(function () {
                    if (el && stickyAtBottom) el.scrollTop = el.scrollHeight;
                });
            });
            return;
        }
        requestAnimationFrame(function () {
            if (!el || !stickyAtBottom) return;
            if (typeof el.scrollTo === 'function') {
                el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
            } else {
                el.scrollTop = el.scrollHeight;
            }
            setTimeout(function () {
                if (el && stickyAtBottom && (el.scrollHeight - el.scrollTop - el.clientHeight) > 8) {
                    el.scrollTop = el.scrollHeight;
                }
            }, 300);
        });
    }

    function updateScrollBottomBtn() {
        var btn = $('scScrollBottomBtn');
        var badge = $('scScrollBottomBadge');
        if (!btn) return;
        var show = activeChatId && !stickyAtBottom && !isAtBottom();
        btn.classList.toggle('show', !!show);
        if (badge) {
            badge.classList.toggle('show', unseenBelowCount > 0 && !!show);
            badge.textContent = unseenBelowCount > 99 ? (I18n.toDigits(99) + '+') : I18n.toDigits(unseenBelowCount);
        }
    }

    function msgTickKey(m) {
        if (!m || m.from !== currentUser.uid || m.deleted) return '';
        if (m._pending || m._uploading) return 'p';
        var meta = chatMetas[activeChatId] || {};
        var other = activeChatUid;
        var mts = msgTime(m);
        var readTs = msgTime(meta.lastRead && meta.lastRead[other]);
        var deliveredTs = msgTime(m.deliveredAt);
        if (readTs && mts && readTs >= mts) return 'r';
        if (deliveredTs && mts && deliveredTs >= mts) return 'd';
        return 's';
    }

    function msgBaseSig(m, isGrouped) {
        var fp = friendProfiles[activeChatUid] || UserCache.peek(activeChatUid) || {};
        var rep = m.replyTo;
        var repKey = rep ? ((rep.messageId || rep.id || '') + '|' + (rep.senderName || rep.name || '') + '|' + (rep.textPreview || rep.text || '')) : '';
        var rSig = '';
        if (m.reactions && typeof m.reactions === 'object') {
            var rk = Object.keys(m.reactions).sort();
            rSig = rk.map(function (k) { return k + ':' + m.reactions[k]; }).join(',');
        }
        return [
            isGrouped ? 1 : 0,
            isBasicMode() ? 1 : 0,
            m.deleted ? 1 : 0,
            m.edited ? 1 : 0,
            m.forwarded ? 1 : 0,
            m.viewOnce ? 1 : 0,
            isMsgViewedOnce(m) ? 1 : 0,
            m.from || '',
            m.type || 'text',
            m.text || '',
            m.caption || '',
            m.imageUrl || '',
            m.thumbUrl || '',
            m._localUrl || '',
            m.audioUrl || '',
            m._audioLocalUrl || '',
            m.duration || 0,
            m.width || 0,
            m.height || 0,
            m.callType || '',
            m.callStatus || '',
            m.durationSec || 0,
            m.callerId || '',
            repKey,
            rSig,
            searchState.term || '',
            (I18n && I18n.getLang) ? I18n.getLang() : '',
            (!isGrouped && m.from !== currentUser.uid) ? (activeFriendName + '|' + (fp.photoData ? fp.photoData.length : 0)) : ''
        ].join('\x1f');
    }

    function msgFullSig(m, isGrouped, baseSig, isLatestSent) {
        return baseSig + '\x1f' + msgTime(m) + '\x1f' + (m._pending ? 1 : 0) + '\x1f' + (m._offlineQueued ? 1 : 0) + '\x1f' + (m._uploading ? 1 : 0) + '\x1f' + (m._uploadError ? 1 : 0) + '\x1f' + (m._progress || 0) + '\x1f' + (isLatestSent ? ('L:' + msgTickKey(m)) : '0') + '\x1f' + msgTime(m.deliveredAt);
    }

    function renderMessages(opt) {
        var el = $('scChatMessages');
        if (!el || !currentUser) return;

        var opts = (typeof opt === 'object' && opt !== null)
            ? opt
            : { force: !!opt, smooth: !!opt };
        var skipScroll = !!opts.skipScroll;
        var forceBottom = !!opts.force;
        var preserveBottom = !!opts.preserveBottom;
        var smooth = !!opts.smooth;

        var wasAtBottom = isAtBottom();
        var atBottom = !skipScroll && (forceBottom || stickyAtBottom || (preserveBottom && wasAtBottom));
        var prevTop = el.scrollTop;
        var list = visibleMessages();

        if (!list.length) {
            if (!el.firstElementChild || !el.firstElementChild.classList.contains('sc-empty')) {
                el.innerHTML = '<div class="sc-empty"><i class="fas fa-comment-dots"></i><p style="white-space:pre-line;">' + escapeHtml(t('chat.emptyMessages')) + '</p></div>';
            }
            searchState.matches = [];
            searchState.idx = -1;
            updateSearchCount();
            updateScrollBottomBtn();
            return;
        }

        var existingMsgs = {};
        var existingDividers = {};
        var existingHint = null;
        var curChild = el.firstElementChild;
        while (curChild) {
            if (curChild.classList.contains('sc-load-older-hint')) {
                existingHint = curChild;
            } else if (curChild.classList.contains('sc-date-divider')) {
                var dkAttr = curChild.getAttribute('data-date-key');
                if (dkAttr) existingDividers[dkAttr] = curChild;
            } else if (curChild.classList.contains('sc-chat-msg')) {
                var midAttr = curChild.getAttribute('data-mid');
                if (midAttr) existingMsgs[midAttr] = curChild;
            }
            curChild = curChild.nextElementSibling;
        }

        var desired = [];
        if (hasMoreOlder && realtimeMsgs.length >= pageSize()) {
            var hint = existingHint || document.createElement('div');
            hint.className = 'sc-load-older-hint';
            hint.textContent = loadingOlder ? t('chat.loadingOlder') : t('chat.loadOlderHint');
            desired.push(hint);
        }

        var latestSentMid = null;
        for (var lIdx = list.length - 1; lIdx >= 0; lIdx--) {
            var cand = list[lIdx];
            if (cand.from === currentUser.uid && !cand.deleted && cand.type !== 'call') {
                latestSentMid = cand.id;
                break;
            }
        }

        var prevDateKey = '';
        for (var i = 0; i < list.length; i++) {
            var m = list[i];
            var mts = msgTime(m);
            var dk = I18n.localDateKey(mts);
            if (dk !== prevDateKey) {
                prevDateKey = dk;
                var dv = existingDividers[dk];
                if (!dv) {
                    dv = document.createElement('div');
                    dv.className = 'sc-date-divider';
                    dv.setAttribute('data-date-key', dk);
                    dv.setAttribute('data-ts-ms', String(mts));
                    dv.innerHTML = '<span>' + escapeHtml(I18n.dateDividerLabel(mts)) + '</span>';
                }
                desired.push(dv);
            }
            var prev = i > 0 ? list[i - 1] : null;
            var prevMs = prev ? msgTime(prev) : 0;
            var isGrouped = !!(prev &&
                prev.from === m.from &&
                I18n.localDateKey(prevMs) === dk &&
                (mts - prevMs) < 180000);

            var isLatestSent = (m.id === latestSentMid);
            var baseSig = msgBaseSig(m, isGrouped);
            var fullSig = msgFullSig(m, isGrouped, baseSig, isLatestSent);
            var existingNode = existingMsgs[m.id];
            var node = null;

            if (existingNode && existingNode._fullSig === fullSig) {
                node = existingNode;
            } else if (existingNode && existingNode._baseSig === baseSig && !m.deleted && !m._uploading && !m._uploadError && !existingNode._hadUploadOverlay) {
                var isMe = m.type === 'call' ? ((m.callerId || m.from) === currentUser.uid) : (m.from === currentUser.uid);
                var hasReactions = !!(m.reactions && Object.keys(m.reactions).length > 0);
                existingNode.className = 'sc-chat-msg' + (isMe ? ' me' : '') + (isGrouped ? ' grouped' : '') + (m._pending ? ' pending' : '') + (hasReactions ? ' has-reactions' : '');
                var foot = existingNode.querySelector('.sc-chat-time');
                if (foot) {
                    var timeHtml = '<span>' + escapeHtml(fmtClockCached(m.ts)) + '</span>';
                    if (m.edited && !m.deleted) timeHtml = '<span class="sc-msg-edited">' + escapeHtml(t('chat.editedTag')) + '</span>' + timeHtml;
                    foot.innerHTML = timeHtml;
                }
                var existingSt = existingNode.querySelector('.sc-msg-status-line');
                if (isLatestSent && isMe) {
                    var stHtml = renderStatusLineHtml(m);
                    if (existingSt) {
                        existingSt.innerHTML = stHtml;
                    } else {
                        var wrap = existingNode.querySelector('.sc-msg-swipe-wrap') || existingNode;
                        var newSt = document.createElement('div');
                        newSt.className = 'sc-msg-status-line';
                        newSt.setAttribute('data-status-mid', m.id);
                        newSt.innerHTML = stHtml;
                        wrap.appendChild(newSt);
                    }
                } else if (existingSt) {
                    existingSt.remove();
                }
                existingNode._fullSig = fullSig;
                node = existingNode;
            } else {
                node = buildMessageEl(m, isGrouped, isLatestSent);
                node._baseSig = baseSig;
                node._fullSig = fullSig;
                node._hadUploadOverlay = !!(m._uploading || m._uploadError);
            }
            if (node) {
                node.classList.toggle('selected', selectedMsgIds.indexOf(m.id) !== -1);
            }
            desired.push(node);
        }

        for (var k = 0; k < desired.length; k++) {
            desired[k]._keepNode = true;
        }
        var walk = el.firstChild;
        while (walk) {
            var nextNode = walk.nextSibling;
            if (!walk._keepNode) {
                el.removeChild(walk);
            }
            walk = nextNode;
        }
        for (var j = 0; j < desired.length; j++) {
            var targetNode = desired[j];
            delete targetNode._keepNode;
            if (el.children[j] !== targetNode) {
                el.insertBefore(targetNode, el.children[j] || null);
            }
        }

        if (window.HamjaEmoji && typeof window.HamjaEmoji.observeInlineEmojis === 'function') {
            window.HamjaEmoji.observeInlineEmojis(el);
        }

        if (!skipScroll) {
            if (atBottom) {
                stickyAtBottom = true;
                scrollMessagesToBottom(smooth);
                unseenBelowCount = 0;
            } else {
                el.scrollTop = prevTop;
            }
        }
        updateScrollBottomBtn();
        if (selectedMsgIds.length > 0) updateSelectionActionBar();
        if (searchState.term || searchState.matches.length > 0) {
            computeSearchMatches();
        }
    }

    function maybeMarkRead() {
        if (!currentUser || !activeChatId) return;
        var now = Date.now();
        if (now - lastReadWrite < 1200) return;
        var meta = chatMetas[activeChatId] || {};
        var lastRead = msgTime(meta.lastRead && meta.lastRead[currentUser.uid]);
        var maxOther = 0;
        for (var i = 0; i < realtimeMsgs.length; i++) {
            var rm = realtimeMsgs[i];
            if (rm.from !== currentUser.uid) {
                var mts = msgTime(rm);
                if (mts > maxOther) maxOther = mts;
            }
        }
        if (!maxOther || maxOther <= lastRead) return;
        if (lastMarkedReadMaxTs[activeChatId] && maxOther <= lastMarkedReadMaxTs[activeChatId]) return;
        lastReadWrite = now;
        lastMarkedReadMaxTs[activeChatId] = maxOther;
        dismissNativeChatNotification(activeChatId);
        var payload = { unread: FV.arrayRemove(currentUser.uid) };
        payload['lastRead.' + currentUser.uid] = FV.serverTimestamp();
        payload['unreadCount.' + currentUser.uid] = 0;
        db.collection('chatMeta').doc(activeChatId).update(payload).catch(function () {
            var fb = { unread: FV.arrayRemove(currentUser.uid), lastRead: {}, unreadCount: {} };
            fb.lastRead[currentUser.uid] = FV.serverTimestamp();
            fb.unreadCount[currentUser.uid] = 0;
            db.collection('chatMeta').doc(activeChatId).set(fb, { merge: true }).catch(function () {});
        });
    }

    function syncPhotoPrevViewOnceUI() {
        var btn = $('scPhotoPreviewViewOnce');
        if (!btn) return;
        btn.classList.toggle('active', !!photoPrevViewOnce);
        btn.setAttribute('aria-pressed', photoPrevViewOnce ? 'true' : 'false');
    }

    function renderPhotoPreviewBar() {
        var bar = $('scPhotoPreviewBar');
        var list = $('scPhotoPreviewList');
        var count = $('scPhotoPreviewCount');
        var inp = $('scChatInput');
        if (!bar || !list) return;
        if (!queuedPhotos.length) {
            bar.classList.remove('show');
            list.innerHTML = '';
            if (count) count.textContent = '';
            if (inp) inp.placeholder = t('chat.composePlaceholder');
            syncPhotoPrevViewOnceUI();
            updateSendBtnState();
            return;
        }
        bar.classList.add('show');
        list.innerHTML = '';
        queuedPhotos.forEach(function (item, idx) {
            var wrap = document.createElement('div');
            wrap.className = 'sc-photo-preview-item';
            wrap.innerHTML = '<img src="' + item.previewUrl + '" alt="Selected">' +
                '<button type="button" class="sc-photo-preview-remove" data-remove-idx="' + idx + '" aria-label="Remove">' +
                '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>';
            list.appendChild(wrap);
        });
        if (count) count.textContent = t('chat.photoCountSelected', { n: I18n.toDigits(queuedPhotos.length) });
        if (inp) inp.placeholder = t('chat.photoCaptionPlaceholder');
        syncPhotoPrevViewOnceUI();
        updateSendBtnState();
    }

    function clearQueuedPhotos(revokeUrls) {
        if (revokeUrls) {
            queuedPhotos.forEach(function (it) {
                try { if (it.previewUrl) URL.revokeObjectURL(it.previewUrl); } catch (e) {}
            });
        }
        queuedPhotos = [];
        photoPrevViewOnce = false;
        syncPhotoPrevViewOnceUI();
        if ($('scChatPhotoInput')) $('scChatPhotoInput').value = '';
        if ($('scChatCameraInput')) $('scChatCameraInput').value = '';
        renderPhotoPreviewBar();
    }

    function updatePhotoProgressUI(mid, pct) {
        var el = $('scChatMessages');
        if (!el) return;
        var row = el.querySelector('[data-mid="' + cssEscape(mid) + '"]');
        if (!row) return;
        var fg = row.querySelector('.sc-msg-photo-ring circle.fg');
        var txt = row.querySelector('.sc-msg-photo-pct');
        if (fg) {
            var circ = 125.66;
            fg.setAttribute('stroke-dashoffset', (circ - (pct / 100) * circ).toFixed(1));
        }
        if (txt) txt.textContent = I18n.toDigits(pct) + '%';
        var voPct = row.querySelector('.sc-vo-upload-pct');
        if (voPct) voPct.textContent = I18n.toDigits(pct) + '%';
    }

    function executePhotoUpload(pm) {
        if (!pm || !pm._blob || !currentUser || !pm._chatId) return;
        var cid = pm._chatId;
        var toUid = pm.to;
        uploadToCloudinary(pm._blob, function (pct) {
            pm._progress = pct;
            updatePhotoProgressUI(pm.id, pct);
        }).then(function (res) {
            var w = pm.width || res.width || 800;
            var h = pm.height || res.height || 600;
            var msgData = {
                from: currentUser.uid,
                to: toUid,
                type: 'image',
                imageUrl: res.imageUrl,
                thumbUrl: res.thumbUrl,
                width: w,
                height: h,
                caption: pm.caption || '',
                text: '',
                ts: FV.serverTimestamp()
            };
            if (pm.viewOnce) {
                msgData.viewOnce = true;
                msgData.viewedOnce = false;
            }
            if (pm.replyTo) msgData.replyTo = pm.replyTo;

            var msgRef = db.collection('chatMeta').doc(cid).collection('messages').doc(pm.id);
            var metaRef = db.collection('chatMeta').doc(cid);
            var metaData = {
                participants: [currentUser.uid, toUid],
                lastMessage: pm.viewOnce ? t('chat.viewOncePhotoPreview') : t('chat.photoPreview'),
                lastTs: FV.serverTimestamp(),
                lastFrom: currentUser.uid,
                unread: FV.arrayUnion(toUid)
            };
            metaData['unreadCount.' + toUid] = FV.increment(1);

            var batch = db.batch();
            batch.set(msgRef, msgData);
            batch.set(metaRef, metaData, { merge: true });
            return batch.commit().then(function () {
                sendChatPush(toUid, cid, 'image', pm.viewOnce ? t('chat.viewOncePhotoPreview') : (pm.caption || ''), nowServerMs(), !!pm.replyTo, (pm.replyTo && pm.replyTo.from) || '', pm.id);
                if (!pm.viewOnce) {
                    loadedPhotoUrls[res.thumbUrl] = true;
                    loadedPhotoUrls[res.imageUrl] = true;
                }
                var localToRevoke = pm._localUrl;
                if (localToRevoke) {
                    setTimeout(function () {
                        try { URL.revokeObjectURL(localToRevoke); } catch (e) {}
                    }, 2000);
                }
                delete pm._blob;
                delete pm._uploading;
                delete pm._uploadError;
            });
        }).catch(function (err) {
            pm._uploading = false;
            pm._uploadError = true;
            renderMessages(false);
            var code = err && err.code ? err.code : err;
            var detail = (err && err.message) ? String(err.message).slice(0, 90) : '';
            console.error('[Chat Photo Upload Failed]', err);
            if (code === 'offline') {
                showToast(t('chat.photoOffline'), 'error');
            } else {
                showToast(t('chat.photoUploadFailed') + (detail ? ' (' + detail + ')' : ''), 'error');
            }
        });
    }

    function updateVoiceProgressUI(mid, pct) {
        var el = $('scChatMessages');
        if (!el) return;
        var row = el.querySelector('[data-mid="' + cssEscape(mid) + '"]');
        if (!row) return;
        var fg = row.querySelector('.sc-voice-upload-ring circle.fg');
        if (fg) {
            var circ = 119.38;
            fg.setAttribute('stroke-dashoffset', (circ - (pct / 100) * circ).toFixed(1));
        }
        var voPct = row.querySelector('.sc-vo-upload-pct');
        if (voPct) voPct.textContent = I18n.toDigits(pct) + '%';
    }

    function executeVoiceUpload(pm) {
        if (!pm || !pm._blob || !currentUser || !pm._chatId) return;
        var cid = pm._chatId;
        var toUid = pm.to;
        uploadAudioToCloudinary(pm._blob, pm.mimeType, function (pct) {
            pm._progress = pct;
            updateVoiceProgressUI(pm.id, pct);
        }).then(function (res) {
            var finalDur = Math.max(1, Math.round(pm.duration || res.duration || 1));
            var msgData = {
                from: currentUser.uid,
                to: toUid,
                type: 'audio',
                audioUrl: res.audioUrl,
                duration: finalDur,
                mimeType: pm.mimeType || 'audio/webm',
                text: '',
                ts: FV.serverTimestamp()
            };
            if (pm.viewOnce) {
                msgData.viewOnce = true;
                msgData.viewedOnce = false;
            }
            if (pm.replyTo) msgData.replyTo = pm.replyTo;

            var msgRef = db.collection('chatMeta').doc(cid).collection('messages').doc(pm.id);
            var metaRef = db.collection('chatMeta').doc(cid);
            var metaData = {
                participants: [currentUser.uid, toUid],
                lastMessage: pm.viewOnce ? t('chat.viewOnceVoicePreview') : t('chat.voicePreview'),
                lastTs: FV.serverTimestamp(),
                lastFrom: currentUser.uid,
                unread: FV.arrayUnion(toUid)
            };
            metaData['unreadCount.' + toUid] = FV.increment(1);

            var batch = db.batch();
            batch.set(msgRef, msgData);
            batch.set(metaRef, metaData, { merge: true });
            return batch.commit().then(function () {
                sendChatPush(toUid, cid, 'audio', pm.viewOnce ? t('chat.viewOnceVoicePreview') : '', nowServerMs(), !!pm.replyTo, (pm.replyTo && pm.replyTo.from) || '', pm.id);
                var localToRevoke = pm._audioLocalUrl;
                if (localToRevoke && audioPlayer.activeMid !== pm.id) {
                    setTimeout(function () {
                        try { URL.revokeObjectURL(localToRevoke); } catch (e) {}
                    }, 4000);
                }
                delete pm._blob;
                delete pm._uploading;
                delete pm._uploadError;
            });
        }).catch(function (err) {
            pm._uploading = false;
            pm._uploadError = true;
            renderMessages(false);
            var code = err && err.code ? err.code : err;
            var detail = (err && err.message) ? String(err.message).slice(0, 90) : '';
            console.error('[Chat Voice Upload Failed]', err);
            if (code === 'offline') {
                showToast(t('chat.photoOffline'), 'error');
            } else {
                showToast(t('chat.voiceUploadFailed') + (detail ? ' (' + detail + ')' : ''), 'error');
            }
        });
    }

    function retryMessageUpload(mid) {
        var pm = null;
        for (var i = 0; i < pendingMsgs.length; i++) {
            if (pendingMsgs[i].id === mid) { pm = pendingMsgs[i]; break; }
        }
        if (!pm || !pm._blob) return;
        Core.haptic('tap');
        pm._uploading = true;
        pm._uploadError = false;
        pm._progress = 0;
        renderMessages(false);
        if (pm.type === 'audio') {
            executeVoiceUpload(pm);
        } else {
            executePhotoUpload(pm);
        }
    }

    function isSendMode() {
        var inp = $('scChatInput');
        if (!inp) return false;
        var hasText = (inp.value || '').trim().length > 0;
        var hasPhotos = queuedPhotos.length > 0 && !editingId;
        return hasText || hasPhotos;
    }

    function updateSendBtnState() {
        var inp = $('scChatInput');
        var btn = $('scChatSend');
        if (!inp || !btn) return;
        var basic = isBasicMode();
        var isEd = !!editingId;
        var ready = isSendMode() && !inp.disabled;
        btn.classList.toggle('ready', ready);
        btn.classList.toggle('is-editing', isEd);
        btn.classList.toggle('mic-idle', !isEd && !basic && !ready && !inp.disabled && !voiceRec.active && !voicePrev.active);
        btn.setAttribute('aria-label', isEd ? t('chat.actEdit') : ((ready || basic) ? t('chat.send') : t('chat.voiceRecordBtn')));
        btn.setAttribute('title', isEd ? t('chat.actEdit') : ((ready || basic) ? t('chat.send') : t('chat.voiceRecordBtn')));
    }

    function sendChatMessage() {
        if (!currentUser) {
            showToast(t('chat.sendFailed') + ' (not-signed-in)', 'error');
            return;
        }
        if ((!activeChatUid || !activeChatId) && urlChatUid) {
            try { openChat(urlChatUid); } catch (e) {}
        }
        if (!activeChatUid || !activeChatId) {
            try { console.warn('[Chat] sendChatMessage skipped: missing activeChat', activeChatUid, activeChatId); } catch (e) {}
            showToast(t('chat.sendFailed') + ' (chat-not-ready)', 'error');
            return;
        }
        var input = $('scChatInput');
        if (!input) return;
        var text = (input.value || '').trim();

        var st = chatBlockState();
        if (st.iBlocked || st.blockedMe) { showToast(t('chat.cantSend'), 'error'); return; }

        if (queuedPhotos.length > 0 && !editingId) {
            if (isBasicMode()) {
                clearQueuedPhotos(false);
                updateSendBtnState();
                showToast(t('chat.photoDisabledBasic'), 'error');
                return;
            }
            Core.haptic('tap');
            var photosToSend = queuedPhotos.slice();
            var barViewOnce = !!photoPrevViewOnce;
            input.value = '';
            clearQueuedPhotos(false);
            clearTyping();

            var replyPayload = null;
            if (replyTo && (replyTo.messageId || replyTo.id)) {
                var rid0 = replyTo.messageId || replyTo.id;
                var rName0 = replyTo.senderName || replyTo.name || '';
                var rPrev0 = String(replyTo.textPreview || replyTo.text || '').slice(0, 140);
                replyPayload = {
                    messageId: rid0,
                    senderName: rName0,
                    textPreview: rPrev0,
                    id: rid0,
                    from: replyTo.from || '',
                    name: rName0,
                    text: rPrev0
                };
            }
            cancelReply();

            var cidPhoto = activeChatId;
            var toPhoto = activeChatUid;
            var baseTs = nowServerMs();
            var newPending = [];

            photosToSend.forEach(function (item, idx) {
                var msgRefP = db.collection('chatMeta').doc(cidPhoto).collection('messages').doc();
                var itemCap = (item.caption && String(item.caption).trim())
                    ? String(item.caption).trim()
                    : (idx === 0 ? text : '');
                var itemVo = !!(item.viewOnce || barViewOnce);
                var pm = {
                    id: msgRefP.id,
                    from: currentUser.uid,
                    to: toPhoto,
                    type: 'image',
                    width: item.width,
                    height: item.height,
                    caption: itemCap,
                    text: '',
                    ts: baseTs + idx,
                    _localSeq: nextLocalSeq(),
                    _pending: true,
                    _uploading: true,
                    _uploadError: false,
                    _progress: 0,
                    _localUrl: item.previewUrl,
                    _blob: item.blob,
                    _chatId: cidPhoto
                };
                if (itemVo) {
                    pm.viewOnce = true;
                    pm.viewedOnce = false;
                }
                if (idx === 0 && replyPayload) pm.replyTo = replyPayload;
                knownMsgIds[pm.id] = true;
                pendingMsgs.push(pm);
                newPending.push(pm);
            });

            stickyAtBottom = true;
            renderMessages({ force: true, smooth: true });
            keepInputFocus();
            newPending.forEach(function (pm) { executePhotoUpload(pm); });
            return;
        }

        if (!text) return;
        Core.haptic('tap');

        if (editingId) {
            var mid = editingId;
            var editTarget = chatMsgIndex[mid];
            if (editTarget && editTarget.ts && (nowServerMs() - msgTime(editTarget)) > EDIT_WINDOW_MS) {
                showToast(t('chat.editExpired'), 'error');
                input.value = '';
                clearTyping();
                cancelEdit();
                keepInputFocus();
                return;
            }
            input.value = '';
            clearTyping();
            cancelEdit();
            keepInputFocus();
            db.collection('chatMeta').doc(activeChatId).collection('messages').doc(mid)
                .update({ text: text, edited: true, editedAt: FV.serverTimestamp() })
                .then(function () {
                    var meta = chatMetas[activeChatId];
                    var target = chatMsgIndex[mid];
                    if (meta && target && msgTime(meta.lastTs) === msgTime(target) && meta.lastFrom === currentUser.uid) {
                        var preview = text.length > 60 ? text.slice(0, 57) + '…' : text;
                        db.collection('chatMeta').doc(activeChatId).set({ lastMessage: preview }, { merge: true }).catch(function () {});
                    }
                    showToast(t('chat.editedOk'), 'success');
                })
                .catch(function () { showToast(t('chat.editFailed'), 'error'); });
            return;
        }

        input.value = '';
        updateSendBtnState();
        clearTyping();
        keepInputFocus();

        var cid = activeChatId;
        var localTs = nowServerMs();
        var seq = nextLocalSeq();
        var preview = text.length > 60 ? text.slice(0, 57) + '…' : text;
        var msgRef = db.collection('chatMeta').doc(cid).collection('messages').doc();
        var metaRef = db.collection('chatMeta').doc(cid);

        var msgData = { from: currentUser.uid, to: activeChatUid, text: text, ts: FV.serverTimestamp() };
        if (replyTo && (replyTo.messageId || replyTo.id)) {
            var rid = replyTo.messageId || replyTo.id;
            var rName = replyTo.senderName || replyTo.name || '';
            var rPrev = String(replyTo.textPreview || replyTo.text || '').slice(0, 140);
            msgData.replyTo = {
                messageId: rid,
                senderName: rName,
                textPreview: rPrev,
                id: rid,
                from: replyTo.from || '',
                name: rName,
                text: rPrev
            };
        }

        // Optimistic UI render immediately
        var optMsg = {
            id: msgRef.id,
            from: currentUser.uid,
            to: activeChatUid,
            text: text,
            ts: localTs,
            _localTs: localTs,
            _localSeq: seq,
            _pending: true
        };
        if (msgData.replyTo) optMsg.replyTo = msgData.replyTo;
        cancelReply();

        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            enqueueOfflineText(Object.assign({ _chatId: cid }, optMsg));
            showToast(t('chat.offlineQueueBanner', { n: I18n.toDigits(loadOutbox().length) }));
            keepInputFocus();
            return;
        }

        stickyAtBottom = true;
        knownMsgIds[optMsg.id] = true;
        pendingMsgs.push(optMsg);
        renderMessages({ force: true, smooth: true });
        keepInputFocus();

        var metaData = {
            participants: [currentUser.uid, activeChatUid],
            lastMessage: preview,
            lastTs: FV.serverTimestamp(),
            lastFrom: currentUser.uid,
            unread: FV.arrayUnion(activeChatUid)
        };
        metaData['unreadCount.' + activeChatUid] = FV.increment(1);

        var targetUid = activeChatUid;
        var replyMeta = msgData.replyTo || null;
        var batch = db.batch();
        batch.set(msgRef, msgData);
        batch.set(metaRef, metaData, { merge: true });
        batch.commit().then(function () {
            sendChatPush(targetUid, cid, 'text', text, localTs, !!replyMeta, (replyMeta && replyMeta.from) || '', msgRef.id);
        }).catch(function (err) {
            var isOfflineErr = (typeof navigator !== 'undefined' && navigator.onLine === false) ||
                (err && (err.code === 'unavailable' || err.code === 'aborted'));
            if (isOfflineErr) {
                enqueueOfflineText(Object.assign({ _chatId: cid }, optMsg));
                showToast(t('chat.offlineQueueBanner', { n: I18n.toDigits(loadOutbox().length) }));
                return;
            }
            pendingMsgs = pendingMsgs.filter(function (pm) { return pm.id !== msgRef.id; });
            renderMessages(false);
            var errCode = (err && (err.code || err.message)) ? (' (' + (err.code || 'error') + ')') : '';
            showToast(t('chat.sendFailed') + errCode, 'error');
        });
    }

    function sendChatPush(toUid, chatId, msgType, text, ts, isReply, replyToUid, msgId) {
        if (!toUid || !currentUser || !window.HamjaNotif || typeof window.HamjaNotif.dispatchPush !== 'function') return;
        var senderName = (userProfile && userProfile.name) || (currentUser.email || '').split('@')[0] || t('app.friendFallback');
        var resolvedType = msgType || 'text';
        window.HamjaNotif.dispatchPush('chat_message', {
            toUid: toUid,
            chatId: chatId,
            msgId: msgId || '',
            msgType: resolvedType,
            messageType: resolvedType,
            text: text || '',
            messagePreview: text || '',
            senderName: senderName,
            ts: ts || nowServerMs(),
            isReply: !!isReply,
            replyToUid: replyToUid || ''
        });
    }

    function handleSelectedPhotoFiles(files) {
        if (isBasicMode()) { showToast(t('chat.photoDisabledBasic'), 'error'); return; }
        if (!files || !files.length) return;
        var valid = files.filter(isImageFile);
        if (valid.length < files.length) {
            showToast(t('chat.onlyImagesAllowed'), 'error');
        }
        if (!valid.length) return;

        var remaining = MAX_CHAT_PHOTOS - queuedPhotos.length;
        if (remaining <= 0) {
            showToast(t('chat.photoMaxLimit'), 'error');
            return;
        }
        if (valid.length > remaining) {
            showToast(t('chat.photoMaxLimit'), 'error');
            valid = valid.slice(0, remaining);
        }

        if (!isBasicMode() && (window.HamjaPhotoEditor || typeof window.HamjaLoadPhotoEditor === 'function')) {
            var pePromise = (window.HamjaLoadPhotoEditor && typeof window.HamjaLoadPhotoEditor === 'function')
                ? window.HamjaLoadPhotoEditor()
                : Promise.resolve(window.HamjaPhotoEditor);
            pePromise.then(function (editor) {
                if (!editor || typeof editor.open !== 'function') {
                    throw new Error('editor_unavailable');
                }
                return editor.open(valid).then(function (editedList) {
                    if (!editedList || !editedList.length) return;
                    cancelEdit();
                    editedList.forEach(function (item) {
                        if (item && item.blob && queuedPhotos.length < MAX_CHAT_PHOTOS) {
                            queuedPhotos.push({
                                id: 'qp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
                                blob: item.blob,
                                previewUrl: item.previewUrl || URL.createObjectURL(item.blob),
                                width: item.width || 800,
                                height: item.height || 600,
                                caption: item.caption || '',
                                viewOnce: !!item.viewOnce
                            });
                        }
                    });
                    if (queuedPhotos.length > 0) {
                        sendChatMessage();
                    }
                });
            }).catch(function () {
                showToast(t('photoEditor.processFailed'), 'error');
            });
            return;
        }

        Promise.all(valid.map(function (f) {
            return compressImageFile(f).catch(function () { return null; });
        })).then(function (results) {
            var added = 0;
            results.forEach(function (item) {
                if (item && queuedPhotos.length < MAX_CHAT_PHOTOS) {
                    queuedPhotos.push(item);
                    added++;
                }
            });
            if (added) {
                cancelEdit();
                renderPhotoPreviewBar();
            } else {
                showToast(t('chat.onlyImagesAllowed'), 'error');
            }
        });
    }

    if ($('scChatAttachBtn')) {
        $('scChatAttachBtn').addEventListener('click', function (e) {
            e.stopPropagation();
            if (isBasicMode()) { showToast(t('chat.photoDisabledBasic'), 'error'); return; }
            var st = chatBlockState();
            if (st.iBlocked || st.blockedMe) { showToast(t('chat.cantSend'), 'error'); return; }
            Core.haptic('tap');
            if (photoMenuOpen) closePhotoSourceMenu();
            else openPhotoSourceMenu();
        });
    }
    if ($('scPhotoPickGallery') && $('scChatPhotoInput')) {
        $('scPhotoPickGallery').addEventListener('click', function (e) {
            e.stopPropagation();
            closePhotoSourceMenu();
            if (isBasicMode()) { showToast(t('chat.photoDisabledBasic'), 'error'); return; }
            Core.haptic('tap');
            $('scChatPhotoInput').value = '';
            $('scChatPhotoInput').click();
        });
    }
    if ($('scPhotoPickCamera') && $('scChatCameraInput')) {
        $('scPhotoPickCamera').addEventListener('click', function (e) {
            e.stopPropagation();
            closePhotoSourceMenu();
            if (isBasicMode()) { showToast(t('chat.photoDisabledBasic'), 'error'); return; }
            Core.haptic('tap');
            $('scChatCameraInput').value = '';
            $('scChatCameraInput').click();
        });
    }
    if ($('scChatPhotoInput')) {
        $('scChatPhotoInput').addEventListener('change', function () {
            var files = Array.prototype.slice.call(this.files || []);
            this.value = '';
            handleSelectedPhotoFiles(files);
        });
    }
    if ($('scChatCameraInput')) {
        $('scChatCameraInput').addEventListener('change', function () {
            var files = Array.prototype.slice.call(this.files || []);
            this.value = '';
            handleSelectedPhotoFiles(files);
        });
    }
    document.addEventListener('click', function (e) {
        if (!photoMenuOpen) return;
        var menu = $('scPhotoSourceMenu');
        var attachBtn = $('scChatAttachBtn');
        if (menu && menu.contains(e.target)) return;
        if (attachBtn && attachBtn.contains(e.target)) return;
        closePhotoSourceMenu();
    });

    if ($('scPhotoPreviewList')) {
        $('scPhotoPreviewList').addEventListener('click', function (e) {
            var btn = e.target && e.target.closest ? e.target.closest('[data-remove-idx]') : null;
            if (!btn) return;
            var idx = Number(btn.getAttribute('data-remove-idx'));
            if (isNaN(idx) || idx < 0 || idx >= queuedPhotos.length) return;
            var removed = queuedPhotos.splice(idx, 1)[0];
            try { if (removed && removed.previewUrl) URL.revokeObjectURL(removed.previewUrl); } catch (err) {}
            renderPhotoPreviewBar();
        });
    }
    if ($('scPhotoPreviewViewOnce')) {
        $('scPhotoPreviewViewOnce').addEventListener('click', function () {
            Core.haptic('tap');
            photoPrevViewOnce = !photoPrevViewOnce;
            syncPhotoPrevViewOnceUI();
            showToast(photoPrevViewOnce ? t('chat.viewOncePhotoOn') : t('chat.viewOnceOff'), photoPrevViewOnce ? 'success' : '');
        });
    }

    // Voice Recording & Preview Controls
    function initRecWaveformBars() {
        var wf = $('scVoiceRecWaveform');
        if (!wf || wf.children.length) return;
        var html = '';
        for (var i = 0; i < 16; i++) html += '<span class="sc-rec-wave-bar"></span>';
        wf.innerHTML = html;
    }
    initRecWaveformBars();

    function cleanupVoiceStream() {
        if (voiceRec.rafId) { cancelAnimationFrame(voiceRec.rafId); voiceRec.rafId = 0; }
        if (voiceRec.timerId) { clearInterval(voiceRec.timerId); voiceRec.timerId = null; }
        if (voiceRec.stream) {
            try { voiceRec.stream.getTracks().forEach(function (tr) { tr.stop(); }); } catch (e) {}
            voiceRec.stream = null;
        }
        if (voiceRec.audioCtx) {
            try { voiceRec.audioCtx.close(); } catch (e) {}
            voiceRec.audioCtx = null;
        }
        voiceRec.analyser = null;
    }

    function resetVoiceRecUI() {
        var shell = $('scComposeShell');
        var bar = $('scVoiceRecordBar');
        var actBtn = $('scVoiceRecActionBtn');
        var hint = $('scVoiceSlideHint');
        if (shell) shell.classList.remove('is-recording');
        if (bar) {
            bar.classList.remove('cancelling');
            bar.setAttribute('aria-hidden', 'true');
        }
        if (actBtn) {
            actBtn.classList.remove('dragging', 'cancel-armed');
            actBtn.style.transform = '';
        }
        if (hint) {
            hint.textContent = t('chat.voiceSlideCancel');
            hint.style.opacity = '';
        }
        if ($('scVoiceRecTimer')) $('scVoiceRecTimer').textContent = fmtAudioTime(0);
        var bars = document.querySelectorAll('#scVoiceRecWaveform .sc-rec-wave-bar');
        bars.forEach(function (b) { b.style.transform = 'scaleY(0.24)'; });
        updateSendBtnState();
    }

    function tickRecWaveform() {
        if (!voiceRec.active) return;
        var bars = document.querySelectorAll('#scVoiceRecWaveform .sc-rec-wave-bar');
        if (voiceRec.analyser && bars.length) {
            var data = new Uint8Array(voiceRec.analyser.frequencyBinCount);
            voiceRec.analyser.getByteFrequencyData(data);
            var step = Math.max(1, Math.floor(data.length / bars.length));
            for (var i = 0; i < bars.length; i++) {
                var val = data[Math.min(data.length - 1, i * step)] || 0;
                var scale = 0.22 + (val / 255) * 0.92;
                bars[i].style.transform = 'scaleY(' + scale.toFixed(2) + ')';
            }
        } else if (bars.length) {
            var now = Date.now() / 160;
            for (var j = 0; j < bars.length; j++) {
                var s = 0.28 + Math.abs(Math.sin(now + j * 0.6)) * 0.55;
                bars[j].style.transform = 'scaleY(' + s.toFixed(2) + ')';
            }
        }
        voiceRec.rafId = requestAnimationFrame(tickRecWaveform);
    }

    function startVoiceRecording() {
        if (isBasicMode()) { showToast(t('chat.voiceDisabledBasic'), 'error'); return; }
        if (window.HamjaCall && typeof window.HamjaCall.isActive === 'function' && window.HamjaCall.isActive()) {
            voiceRec.holding = false;
            return;
        }
        if (voiceRec.active || voiceRec.starting || voicePrev.active) return;
        if (!currentUser || !activeChatUid || !activeChatId) return;
        var st = chatBlockState();
        if (st.iBlocked || st.blockedMe) { showToast(t('chat.cantSend'), 'error'); return; }

        if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
            voiceRec.holding = false;
            showToast(t('chat.voiceUnsupported'), 'error');
            return;
        }

        var chosenMime = pickAudioMimeType();
        if (chosenMime === null) {
            showToast(t('chat.voiceUnsupported'), 'error');
            return;
        }

        stopAllVoicePlayback();
        closePhotoSourceMenu();
        voiceRec.starting = true;
        voiceRec.pendingStop = false;
        voiceRec.pendingDiscard = false;
        voiceRec.discardReason = '';

        navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
            voiceRec.starting = false;
            var callRunning = !!(window.HamjaCall && typeof window.HamjaCall.isActive === 'function' && window.HamjaCall.isActive());
            if (callRunning || voiceRec.pendingDiscard || !activeChatId || !currentUser || isBasicMode()) {
                try { stream.getTracks().forEach(function (tr) { tr.stop(); }); } catch (e) {}
                voiceRec.holding = false;
                voiceRec.cancelling = false;
                resetVoiceRecUI();
                clearVoiceRecordingActivity();
                if (voiceRec.discardReason) showToast(voiceRec.discardReason);
                return;
            }
            if (voiceRec.pendingStop) {
                try { stream.getTracks().forEach(function (tr) { tr.stop(); }); } catch (e) {}
                voiceRec.holding = false;
                resetVoiceRecUI();
                clearVoiceRecordingActivity();
                showToast(t('chat.voiceTooShort'));
                return;
            }

            var rec = null;
            var recMime = chosenMime;
            try {
                var opts = { audioBitsPerSecond: 28000 };
                if (recMime) opts.mimeType = recMime;
                rec = new MediaRecorder(stream, opts);
            } catch (e1) {
                try {
                    rec = recMime ? new MediaRecorder(stream, { mimeType: recMime }) : new MediaRecorder(stream);
                } catch (e2) {
                    try {
                        rec = new MediaRecorder(stream);
                    } catch (e3) {
                        try { stream.getTracks().forEach(function (tr) { tr.stop(); }); } catch (e4) {}
                        resetVoiceRecUI();
                        clearVoiceRecordingActivity();
                        showToast(t('chat.voiceUnsupported'), 'error');
                        return;
                    }
                }
            }

            voiceRec.stream = stream;
            voiceRec.recorder = rec;
            voiceRec.mimeType = rec.mimeType || recMime || 'audio/webm';
            voiceRec.chunks = [];
            voiceRec.active = true;
            voiceRec.startTs = Date.now();
            voiceRec.elapsedSec = 0;

            try {
                var AC = window.AudioContext || window.webkitAudioContext;
                if (AC) {
                    voiceRec.audioCtx = new AC();
                    var src = voiceRec.audioCtx.createMediaStreamSource(stream);
                    voiceRec.analyser = voiceRec.audioCtx.createAnalyser();
                    voiceRec.analyser.fftSize = 64;
                    src.connect(voiceRec.analyser);
                }
            } catch (acErr) {
                voiceRec.analyser = null;
            }

            rec.ondataavailable = function (ev) {
                if (ev.data && ev.data.size > 0) voiceRec.chunks.push(ev.data);
            };
            rec.onstop = function () {
                var wasDiscarded = voiceRec.pendingDiscard;
                var dReason = voiceRec.discardReason;
                var rawDur = (Date.now() - voiceRec.startTs) / 1000;
                var chunks = voiceRec.chunks.slice();
                var mime = voiceRec.mimeType || 'audio/webm';
                voiceRec.active = false;
                voiceRec.locked = false;
                voiceRec.holding = false;
                voiceRec.cancelling = false;
                voiceRec.recorder = null;
                voiceRec.chunks = [];
                cleanupVoiceStream();
                resetVoiceRecUI();
                clearVoiceRecordingActivity();

                if (wasDiscarded) {
                    if (dReason) showToast(dReason);
                    return;
                }
                if (!chunks.length || rawDur < VOICE_MIN_SEC) {
                    showToast(t('chat.voiceTooShort'));
                    return;
                }
                var blob = new Blob(chunks, { type: mime });
                if (!blob.size) {
                    showToast(t('chat.voiceTooShort'));
                    return;
                }
                var durSec = Math.min(VOICE_MAX_SEC, Math.max(1, Math.round(rawDur)));
                openVoicePreview(blob, durSec, mime);
            };

            Core.haptic('tap');
            initRecWaveformBars();
            var shell = $('scComposeShell');
            var bar = $('scVoiceRecordBar');
            if (shell) shell.classList.add('is-recording');
            if (bar) bar.setAttribute('aria-hidden', 'false');
            if ($('scVoiceSlideHint')) $('scVoiceSlideHint').textContent = t('chat.voiceSlideCancel');
            if ($('scVoiceRecTimer')) $('scVoiceRecTimer').textContent = fmtAudioTime(0);
            updateSendBtnState();

            try { rec.start(200); } catch (stErr) { rec.start(); }

            if (typingWrittenActive) clearTyping();
            signalVoiceRecordingStart();

            voiceRec.timerId = setInterval(function () {
                if (!voiceRec.active) return;
                var sec = Math.floor((Date.now() - voiceRec.startTs) / 1000);
                if (sec !== voiceRec.elapsedSec) {
                    voiceRec.elapsedSec = sec;
                    if ($('scVoiceRecTimer')) $('scVoiceRecTimer').textContent = fmtAudioTime(sec);
                }
                if (sec >= VOICE_MAX_SEC) {
                    showToast(t('chat.voiceMaxReached'));
                    stopVoiceRecording(false, '');
                }
            }, 150);

            tickRecWaveform();
        }).catch(function (err) {
            voiceRec.starting = false;
            voiceRec.active = false;
            voiceRec.holding = false;
            voiceRec.locked = false;
            resetVoiceRecUI();
            clearVoiceRecordingActivity();
            var nm = err && err.name ? err.name : '';
            if (nm === 'NotAllowedError' || nm === 'PermissionDeniedError' || nm === 'SecurityError') {
                showToast(t('chat.voiceMicDenied'), 'error');
            } else if (nm === 'NotFoundError' || nm === 'DevicesNotFoundError') {
                showToast(t('chat.voiceNoMic'), 'error');
            } else {
                showToast(t('chat.voiceUnsupported'), 'error');
            }
        });
    }

    function stopVoiceRecording(discard, reasonMsg) {
        if (voiceRec.starting) {
            clearVoiceRecordingActivity();
            if (discard) {
                voiceRec.pendingDiscard = true;
                voiceRec.discardReason = reasonMsg || '';
            } else {
                voiceRec.pendingStop = true;
            }
            return;
        }
        clearVoiceRecordingActivity();
        if (!voiceRec.active) {
            voiceRec.holding = false;
            voiceRec.locked = false;
            voiceRec.cancelling = false;
            cleanupVoiceStream();
            resetVoiceRecUI();
            return;
        }
        voiceRec.pendingDiscard = !!discard;
        voiceRec.discardReason = reasonMsg || '';
        cleanupVoiceStream();
        try {
            if (voiceRec.recorder && voiceRec.recorder.state !== 'inactive') {
                voiceRec.recorder.stop();
                return;
            }
        } catch (e) {}
        voiceRec.active = false;
        voiceRec.locked = false;
        voiceRec.holding = false;
        resetVoiceRecUI();
    }

    function updateRecDragMove(clientX) {
        var actBtn = $('scVoiceRecActionBtn');
        var bar = $('scVoiceRecordBar');
        var hint = $('scVoiceSlideHint');
        var dx = Math.min(0, Math.max(-116, clientX - voiceRec.startX));
        voiceRec.dx = dx;
        if (actBtn) {
            actBtn.classList.add('dragging');
            actBtn.style.transform = 'translate3d(' + dx.toFixed(1) + 'px, 0, 0) scale(1.18)';
        }
        var armed = dx <= -VOICE_SLIDE_CANCEL_PX;
        if (armed !== voiceRec.cancelling) {
            voiceRec.cancelling = armed;
            if (armed) Core.haptic('tap');
            if (actBtn) actBtn.classList.toggle('cancel-armed', armed);
            if (bar) bar.classList.toggle('cancelling', armed);
            if (hint) hint.textContent = armed ? t('chat.voiceReleaseCancel') : t('chat.voiceSlideCancel');
        }
        if (hint) {
            hint.style.opacity = armed ? '1' : String(Math.max(0.35, 1 + dx / 130));
        }
    }

    function handleRecRelease(clientX) {
        if (!voiceRec.holding) return;
        var heldMs = Date.now() - voiceRec.pressTs;
        var wasCancelled = voiceRec.cancelling;
        var moveDist = Math.abs((typeof clientX === 'number' ? clientX : voiceRec.startX) - voiceRec.startX);
        var actBtn = $('scVoiceRecActionBtn');
        if (actBtn) {
            actBtn.classList.remove('dragging', 'cancel-armed');
            actBtn.style.transform = '';
        }
        var bar = $('scVoiceRecordBar');
        if (bar) bar.classList.remove('cancelling');

        if (wasCancelled) {
            voiceRec.holding = false;
            stopVoiceRecording(true, '');
            return;
        }
        if (voiceRec.starting) {
            voiceRec.holding = false;
            if (heldMs >= 360) {
                voiceRec.pendingStop = true;
            } else {
                voiceRec.locked = true;
            }
            return;
        }
        if (voiceRec.locked) {
            voiceRec.holding = false;
            if (moveDist < 14) {
                stopVoiceRecording(false, '');
            }
            return;
        }
        voiceRec.holding = false;
        if (heldMs >= 360) {
            stopVoiceRecording(false, '');
        } else {
            // Quick tap enters hands-free tap-to-stop mode
            voiceRec.locked = true;
        }
    }

    // Voice Preview Controller
    function syncVoicePreviewUI() {
        var playBtn = $('scVoicePrevPlay');
        var barsEl = $('scVoicePrevBars');
        var timeEl = $('scVoicePrevTime');
        if (playBtn) {
            playBtn.classList.toggle('playing', voicePrev.playing);
            playBtn.setAttribute('aria-label', voicePrev.playing ? t('chat.voicePause') : t('chat.voicePlay'));
        }
        var dur = voicePrev.duration || 0;
        var cur = (voicePrev.audio && isFinite(voicePrev.audio.currentTime)) ? voicePrev.audio.currentTime : 0;
        if (voicePrev.audio && isFinite(voicePrev.audio.duration) && voicePrev.audio.duration > 0) {
            dur = voicePrev.audio.duration;
        }
        if (barsEl && voicePrev.bars.length) {
            var ratio = dur > 0 ? Math.min(1, Math.max(0, cur / dur)) : 0;
            var playedCnt = Math.round(ratio * voicePrev.bars.length);
            var nodes = barsEl.children;
            for (var i = 0; i < nodes.length; i++) {
                nodes[i].classList.toggle('played', i < playedCnt);
            }
            barsEl.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
        }
        if (timeEl) {
            timeEl.textContent = fmtAudioTime((voicePrev.playing || cur > 0) ? cur : dur);
        }
    }

    function syncVoicePrevViewOnceUI() {
        var voBtn = $('scVoicePrevViewOnce');
        if (!voBtn) return;
        voBtn.classList.toggle('active', !!voicePrev.viewOnce);
        voBtn.setAttribute('aria-pressed', voicePrev.viewOnce ? 'true' : 'false');
    }

    function openVoicePreview(blob, duration, mimeType) {
        closeVoicePreview(true);
        var url = URL.createObjectURL(blob);
        voicePrev.active = true;
        voicePrev.blob = blob;
        voicePrev.url = url;
        voicePrev.duration = duration;
        voicePrev.mimeType = mimeType;
        voicePrev.playing = false;
        voicePrev.viewOnce = false;
        voicePrev.bars = voiceWaveformHeights('prev_' + Date.now(), 26);

        var barsEl = $('scVoicePrevBars');
        if (barsEl) {
            barsEl.innerHTML = voicePrev.bars.map(function (h) {
                return '<span class="sc-voice-bar" style="height:' + h + '%;"></span>';
            }).join('');
        }
        var au = new Audio(url);
        voicePrev.audio = au;
        au.addEventListener('timeupdate', syncVoicePreviewUI);
        au.addEventListener('ended', function () {
            voicePrev.playing = false;
            try { au.currentTime = 0; } catch (e) {}
            syncVoicePreviewUI();
        });
        au.addEventListener('pause', function () {
            voicePrev.playing = false;
            syncVoicePreviewUI();
        });
        au.addEventListener('play', function () {
            voicePrev.playing = true;
            syncVoicePreviewUI();
        });

        var shell = $('scComposeShell');
        var prevBar = $('scVoicePreviewBar');
        if (shell) shell.classList.add('is-preview');
        if (prevBar) prevBar.setAttribute('aria-hidden', 'false');
        syncVoicePrevViewOnceUI();
        syncVoicePreviewUI();
        updateSendBtnState();
    }

    function closeVoicePreview(revokeUrl) {
        if (voicePrev.audio) {
            try { voicePrev.audio.pause(); } catch (e) {}
            voicePrev.audio = null;
        }
        if (revokeUrl && voicePrev.url) {
            try { URL.revokeObjectURL(voicePrev.url); } catch (e) {}
        }
        voicePrev.active = false;
        voicePrev.blob = null;
        voicePrev.url = '';
        voicePrev.duration = 0;
        voicePrev.mimeType = '';
        voicePrev.playing = false;
        voicePrev.viewOnce = false;
        voicePrev.bars = [];
        syncVoicePrevViewOnceUI();
        var shell = $('scComposeShell');
        var prevBar = $('scVoicePreviewBar');
        if (shell) shell.classList.remove('is-preview');
        if (prevBar) prevBar.setAttribute('aria-hidden', 'true');
        updateSendBtnState();
    }

    function sendVoicePreview() {
        if (isBasicMode()) { closeVoicePreview(true); showToast(t('chat.voiceDisabledBasic'), 'error'); return; }
        if (!voicePrev.active || !voicePrev.blob || !currentUser || !activeChatUid || !activeChatId) return;
        var st = chatBlockState();
        if (st.iBlocked || st.blockedMe) { showToast(t('chat.cantSend'), 'error'); return; }
        Core.haptic('tap');

        var blob = voicePrev.blob;
        var localUrl = voicePrev.url;
        var dur = Math.max(1, Math.round(voicePrev.duration || 1));
        var mime = voicePrev.mimeType || 'audio/webm';
        var isVo = !!voicePrev.viewOnce;
        var cid = activeChatId;
        var toUid = activeChatUid;

        var replyPayload = null;
        if (replyTo && (replyTo.messageId || replyTo.id)) {
            var rid = replyTo.messageId || replyTo.id;
            var rName = replyTo.senderName || replyTo.name || '';
            var rPrev = String(replyTo.textPreview || replyTo.text || '').slice(0, 140);
            replyPayload = {
                messageId: rid,
                senderName: rName,
                textPreview: rPrev,
                id: rid,
                from: replyTo.from || '',
                name: rName,
                text: rPrev
            };
        }
        cancelReply();
        closeVoicePreview(false);

        var msgRefV = db.collection('chatMeta').doc(cid).collection('messages').doc();
        var pm = {
            id: msgRefV.id,
            from: currentUser.uid,
            to: toUid,
            type: 'audio',
            duration: dur,
            mimeType: mime,
            text: '',
            ts: nowServerMs(),
            _localSeq: nextLocalSeq(),
            _pending: true,
            _uploading: true,
            _uploadError: false,
            _progress: 0,
            _audioLocalUrl: localUrl,
            _blob: blob,
            _chatId: cid
        };
        if (isVo) {
            pm.viewOnce = true;
            pm.viewedOnce = false;
        }
        if (replyPayload) pm.replyTo = replyPayload;
        stickyAtBottom = true;
        knownMsgIds[pm.id] = true;
        pendingMsgs.push(pm);
        renderMessages({ force: true, smooth: true });
        executeVoiceUpload(pm);
    }

    function keepInputFocus() {
        var inp = $('scChatInput');
        if (!inp || inp.disabled) return;
        try {
            inp.focus({ preventScroll: true });
        } catch (e) {
            try { inp.focus(); } catch (err) {}
        }
    }

    if ($('scChatSend')) {
        $('scChatSend').addEventListener('click', function (e) {
            e.preventDefault();
            if (isSendMode()) {
                sendChatMessage();
            }
        });

        $('scChatSend').addEventListener('touchend', function (e) {
            if (isSendMode()) {
                e.preventDefault();
                sendChatMessage();
            }
        });

        $('scChatSend').addEventListener('pointerdown', function (e) {
            if (isSendMode()) {
                try {
                    var inp = $('scChatInput');
                    if (inp && document.activeElement !== inp) inp.focus();
                } catch (err) {}
            }
        });

        $('scChatSend').addEventListener('touchstart', function (e) {
            if (isBasicMode() || isSendMode() || $('scChatInput').disabled || voiceRec.active || voicePrev.active) return;
            if (!e.touches || !e.touches.length) return;
            lastTouchPressTs = Date.now();
            e.preventDefault();
            voiceRec.holding = true;
            voiceRec.pressTs = Date.now();
            voiceRec.startX = e.touches[0].clientX;
            voiceRec.dx = 0;
            voiceRec.cancelling = false;
            startVoiceRecording();
        }, { passive: false });

        $('scChatSend').addEventListener('mousedown', function (e) {
            if (isSendMode()) {
                e.preventDefault();
                return;
            }
            if (isBasicMode()) return;
            if (Date.now() - lastTouchPressTs < 600) return;
            if (e.button !== 0) return;
            if ($('scChatInput').disabled || voiceRec.active || voicePrev.active) return;
            e.preventDefault();
            voiceRec.holding = true;
            voiceRec.pressTs = Date.now();
            voiceRec.startX = e.clientX;
            voiceRec.dx = 0;
            voiceRec.cancelling = false;
            startVoiceRecording();
        });
    }

    if ($('scVoiceRecActionBtn')) {
        $('scVoiceRecActionBtn').addEventListener('touchstart', function (e) {
            if (!voiceRec.active || !e.touches || !e.touches.length) return;
            lastTouchPressTs = Date.now();
            e.preventDefault();
            voiceRec.holding = true;
            voiceRec.pressTs = Date.now();
            voiceRec.startX = e.touches[0].clientX;
            voiceRec.dx = 0;
            voiceRec.cancelling = false;
        }, { passive: false });

        $('scVoiceRecActionBtn').addEventListener('mousedown', function (e) {
            if (Date.now() - lastTouchPressTs < 600) return;
            if (!voiceRec.active || e.button !== 0) return;
            e.preventDefault();
            voiceRec.holding = true;
            voiceRec.pressTs = Date.now();
            voiceRec.startX = e.clientX;
            voiceRec.dx = 0;
            voiceRec.cancelling = false;
        });

        $('scVoiceRecActionBtn').addEventListener('click', function (e) {
            if (voiceRec.active && voiceRec.locked && !voiceRec.holding && e.detail === 0) {
                stopVoiceRecording(false, '');
            }
        });
    }

    document.addEventListener('touchmove', function (e) {
        if (!voiceRec.holding || !e.touches || !e.touches.length) return;
        updateRecDragMove(e.touches[0].clientX);
    }, { passive: true });
    document.addEventListener('mousemove', function (e) {
        if (!voiceRec.holding) return;
        updateRecDragMove(e.clientX);
    });
    document.addEventListener('touchend', function (e) {
        if (!voiceRec.holding) return;
        var cx = (e.changedTouches && e.changedTouches[0]) ? e.changedTouches[0].clientX : voiceRec.startX;
        handleRecRelease(cx);
    }, { passive: true });
    document.addEventListener('touchcancel', function () {
        if (voiceRec.holding) handleRecRelease(voiceRec.startX);
    }, { passive: true });
    document.addEventListener('mouseup', function (e) {
        if (Date.now() - lastTouchPressTs < 600) return;
        if (voiceRec.holding) handleRecRelease(e.clientX);
    });

    if ($('scVoiceRecCancelBtn')) {
        $('scVoiceRecCancelBtn').addEventListener('click', function () {
            Core.haptic('tap');
            stopVoiceRecording(true, '');
        });
    }
    if ($('scVoicePrevDelete')) {
        $('scVoicePrevDelete').addEventListener('click', function () {
            Core.haptic('tap');
            closeVoicePreview(true);
        });
    }
    if ($('scVoicePrevPlay')) {
        $('scVoicePrevPlay').addEventListener('click', function () {
            if (!voicePrev.audio) return;
            Core.haptic('tap');
            stopChatVoicePlayer();
            if (voicePrev.audio.paused) {
                voicePrev.audio.play().catch(function () {});
            } else {
                voicePrev.audio.pause();
            }
        });
    }
    if ($('scVoicePrevBars')) {
        var seekPrevAt = function (clientX) {
            if (!voicePrev.audio) return;
            var rect = $('scVoicePrevBars').getBoundingClientRect();
            if (!rect.width) return;
            var ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
            var dur = (isFinite(voicePrev.audio.duration) && voicePrev.audio.duration > 0)
                ? voicePrev.audio.duration
                : (voicePrev.duration || 0);
            if (dur > 0) {
                try { voicePrev.audio.currentTime = ratio * dur; } catch (e) {}
                syncVoicePreviewUI();
            }
        };
        $('scVoicePrevBars').addEventListener('click', function (e) { seekPrevAt(e.clientX); });
        $('scVoicePrevBars').addEventListener('touchmove', function (e) {
            if (e.touches && e.touches[0]) seekPrevAt(e.touches[0].clientX);
        }, { passive: true });
    }
    if ($('scVoicePrevViewOnce')) {
        $('scVoicePrevViewOnce').addEventListener('click', function () {
            if (!voicePrev.active) return;
            Core.haptic('tap');
            voicePrev.viewOnce = !voicePrev.viewOnce;
            syncVoicePrevViewOnceUI();
            showToast(voicePrev.viewOnce ? t('chat.viewOnceVoiceOn') : t('chat.viewOnceOff'), voicePrev.viewOnce ? 'success' : '');
        });
    }
    if ($('scVoicePrevSend')) {
        $('scVoicePrevSend').addEventListener('click', sendVoicePreview);
    }

    function syncChatViewportHeight() {
        var vh = (window.visualViewport && window.visualViewport.height)
            ? Math.round(window.visualViewport.height)
            : window.innerHeight;
        if (vh > 0) {
            document.documentElement.style.setProperty('--chat-vh', vh + 'px');
        }
        if (document.documentElement && document.documentElement.scrollTop !== 0) {
            document.documentElement.scrollTop = 0;
        }
        if (document.body && document.body.scrollTop !== 0) {
            document.body.scrollTop = 0;
        }
    }
    syncChatViewportHeight();

    function handleViewportResize() {
        var msgs = $('scChatMessages');
        var keepBottom = stickyAtBottom || (msgs ? isAtBottom() : false);
        syncChatViewportHeight();
        if (msgs && keepBottom) {
            stickyAtBottom = true;
            programmaticScroll = true;
            requestAnimationFrame(function () {
                if (msgs) msgs.scrollTop = msgs.scrollHeight;
                setTimeout(function () { programmaticScroll = false; }, 120);
            });
        }
    }
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', handleViewportResize);
    }
    window.addEventListener('resize', handleViewportResize);

    $('scChatCompose').addEventListener('submit', function (e) {
        e.preventDefault();
        if (isSendMode()) sendChatMessage();
    });
    $('scChatInput').addEventListener('focus', function () {
        setTimeout(function () {
            handleViewportResize();
        }, 120);
    });
    $('scChatInput').addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            sendChatMessage();
        }
    });
    $('scChatInput').addEventListener('input', function () {
        updateSendBtnState();
        signalTyping();
        if (this.value) signalTypingText(this.value);
        else clearTypingText();
    });

    if ($('scScrollBottomBtn')) {
        $('scScrollBottomBtn').addEventListener('click', function () {
            Core.haptic('tap');
            stickyAtBottom = true;
            unseenBelowCount = 0;
            scrollMessagesToBottom(true);
            updateScrollBottomBtn();
        });
    }

    if ($('scChatBack')) $('scChatBack').addEventListener('click', closeChatOnMobile);
    if ($('scChatSearch')) $('scChatSearch').addEventListener('input', renderChatFriendList);

    function canEmitRecordingActivity() {
        if (isBasicMode() || !currentUser) return false;
        if (userProfile && userProfile.lastSeenPrivacy === 'nobody') return false;
        if (window.HamjaCall && typeof window.HamjaCall.isActive === 'function' && window.HamjaCall.isActive()) return false;
        return true;
    }

    function writeVoiceRecordingDoc(cid, friendUid, typeVal) {
        if (!currentUser || !cid) return;
        var uid = currentUser.uid;
        var payload = { activity: {} };
        payload.activity[uid] = (typeVal === 'recording')
            ? { type: 'recording', at: FV.serverTimestamp() }
            : { type: 'none', at: 0 };
        if (typeVal === 'recording' && friendUid && !chatMetas[cid]) {
            payload.participants = [uid, friendUid].sort();
        }
        db.collection('chatMeta').doc(cid).set(payload, { merge: true }).catch(function () {});
    }

    function signalVoiceRecordingStart() {
        if (!activeChatId || !activeChatUid || !canEmitRecordingActivity()) return;
        var cid = activeChatId;
        var fUid = activeChatUid;
        if (voiceRecActivity.active && voiceRecActivity.chatId === cid) return;
        if (voiceRecActivity.active && voiceRecActivity.chatId && voiceRecActivity.chatId !== cid) {
            clearVoiceRecordingActivity();
        }
        if (voiceRecActivity.hbTimer) {
            clearInterval(voiceRecActivity.hbTimer);
            voiceRecActivity.hbTimer = null;
        }
        voiceRecActivity.active = true;
        voiceRecActivity.chatId = cid;
        voiceRecActivity.friendUid = fUid;
        voiceRecActivity.lastWriteMs = Date.now();
        writeVoiceRecordingDoc(cid, fUid, 'recording');

        voiceRecActivity.hbTimer = setInterval(function () {
            if (!voiceRec.active || !voiceRecActivity.active || activeChatId !== cid || !canEmitRecordingActivity()) {
                clearVoiceRecordingActivity();
                return;
            }
            var now = Date.now();
            if (now - voiceRecActivity.lastWriteMs < ACTIVITY_HEARTBEAT_MS - 300) return;
            voiceRecActivity.lastWriteMs = now;
            writeVoiceRecordingDoc(cid, fUid, 'recording');
        }, ACTIVITY_HEARTBEAT_MS);
    }

    function clearVoiceRecordingActivity() {
        if (voiceRecActivity.hbTimer) {
            clearInterval(voiceRecActivity.hbTimer);
            voiceRecActivity.hbTimer = null;
        }
        if (!voiceRecActivity.active) {
            voiceRecActivity.chatId = '';
            voiceRecActivity.friendUid = '';
            voiceRecActivity.lastWriteMs = 0;
            return;
        }
        var cid = voiceRecActivity.chatId;
        var fUid = voiceRecActivity.friendUid;
        voiceRecActivity.active = false;
        voiceRecActivity.chatId = '';
        voiceRecActivity.friendUid = '';
        voiceRecActivity.lastWriteMs = 0;
        if (currentUser && cid) {
            writeVoiceRecordingDoc(cid, fUid, 'none');
        }
    }

    function signalTyping() {
        if (isBasicMode() || !currentUser || !activeChatId) return;
        if (voiceRec.active) return;
        var now = nowServerMs();
        if (now - lastTypingWrite < 2800) return;
        lastTypingWrite = now;
        typingWrittenActive = true;
        var payload = { typing: {} };
        payload.typing[currentUser.uid] = now;
        db.collection('chatMeta').doc(activeChatId).set(payload, { merge: true }).catch(function () {});
    }
    function clearTyping() {
        lastTypingWrite = 0;
        latestTypingText = '';
        if (typingTextTimer) { clearTimeout(typingTextTimer); typingTextTimer = null; }
        lastTypingTextWrite = 0;
        if (!typingWrittenActive && !lastWrittenTypingText) return;
        typingWrittenActive = false;
        lastWrittenTypingText = '';
        if (!currentUser || !activeChatId) return;
        var payload = { typing: {}, typingText: {} };
        payload.typing[currentUser.uid] = 0;
        payload.typingText[currentUser.uid] = '';
        db.collection('chatMeta').doc(activeChatId).set(payload, { merge: true }).catch(function () {});
    }
    function signalTypingText(text) {
        if (isBasicMode()) return;
        latestTypingText = String(text || '').slice(0, 140);
        if (!currentUser || !activeChatId) return;
        if (latestTypingText === lastWrittenTypingText) return;
        var now = nowServerMs();
        if (now - lastTypingTextWrite >= 950) {
            lastTypingTextWrite = now;
            if (typingTextTimer) { clearTimeout(typingTextTimer); typingTextTimer = null; }
            writeTypingText(latestTypingText);
            return;
        }
        if (typingTextTimer) clearTimeout(typingTextTimer);
        typingTextTimer = setTimeout(function () {
            typingTextTimer = null;
            lastTypingTextWrite = nowServerMs();
            if (latestTypingText !== lastWrittenTypingText) {
                writeTypingText(latestTypingText);
            }
        }, 950);
    }
    function writeTypingText(text) {
        if (isBasicMode() || !currentUser || !activeChatId) return;
        var clipped = String(text || '').slice(0, 140);
        if (clipped === lastWrittenTypingText) return;
        lastWrittenTypingText = clipped;
        var payload = { typingText: {} };
        payload.typingText[currentUser.uid] = clipped;
        db.collection('chatMeta').doc(activeChatId).set(payload, { merge: true }).catch(function () {});
    }
    function clearTypingText() {
        latestTypingText = '';
        if (typingTextTimer) { clearTimeout(typingTextTimer); typingTextTimer = null; }
        lastTypingTextWrite = 0;
        if (!lastWrittenTypingText) return;
        lastWrittenTypingText = '';
        if (!currentUser || !activeChatId) return;
        var payload = { typingText: {} };
        payload.typingText[currentUser.uid] = '';
        db.collection('chatMeta').doc(activeChatId).set(payload, { merge: true }).catch(function () {});
    }
    function updateTypingPreview() {
        var box = $('scTypingPreview');
        if (!box) return;
        var msgEl = $('scChatMessages');
        var wasAtBottom = msgEl ? isAtBottom() : false;
        var prevTop = msgEl ? msgEl.scrollTop : 0;

        if (!activeChatUid || !activeChatId || !currentUser) {
            if (lastActivityPreviewSig !== 'NONE') {
                lastActivityPreviewSig = 'NONE';
                box.classList.remove('show', 'is-recording');
                box.removeAttribute('aria-label');
            }
            return;
        }
        var meta = chatMetas[activeChatId] || {};
        var p = friendProfiles[activeChatUid] || UserCache.peek(activeChatUid) || {};
        var recording = isRecordingIn(meta, activeChatUid, p);
        var typing = !recording && isTypingIn(meta, activeChatUid);
        if (!recording && !typing) {
            if (lastActivityPreviewSig !== 'NONE') {
                lastActivityPreviewSig = 'NONE';
                box.classList.remove('show', 'is-recording');
                box.removeAttribute('aria-label');
                if (!wasAtBottom && msgEl && Math.abs(msgEl.scrollTop - prevTop) > 1) {
                    msgEl.scrollTop = prevTop;
                }
            }
            return;
        }

        var friendName = activeFriendName || t('app.friendFallback');
        var txt = (!recording && meta.typingText && typeof meta.typingText[activeChatUid] === 'string')
            ? meta.typingText[activeChatUid].replace(/\s+/g, ' ').trim()
            : '';
        var nextSig = [activeChatUid, recording ? 'rec' : 'typ', friendName, txt, (I18n && I18n.getLang) ? I18n.getLang() : ''].join('|');
        if (nextSig === lastActivityPreviewSig) return;
        lastActivityPreviewSig = nextSig;

        if (recording) {
            box.classList.add('is-recording');
            box.setAttribute('aria-label', t('chat.recordingAudioAria', { name: friendName }));
            if ($('scTypingTitle')) $('scTypingTitle').textContent = t('chat.recordingAudioUser', { name: friendName });
            if ($('scTypingText')) {
                $('scTypingText').textContent = '';
                $('scTypingText').style.display = 'none';
            }
        } else {
            box.classList.remove('is-recording');
            box.removeAttribute('aria-label');
            if ($('scTypingTitle')) $('scTypingTitle').textContent = t('chat.typingUser', { name: friendName });
            if ($('scTypingText')) {
                $('scTypingText').textContent = txt ? (txt.length > 90 ? txt.slice(0, 87) + '…' : txt) : '';
                $('scTypingText').style.display = txt ? '' : 'none';
            }
        }
        box.classList.add('show');

        if (msgEl) {
            if (wasAtBottom) {
                scrollMessagesToBottom(false);
            } else if (Math.abs(msgEl.scrollTop - prevTop) > 1) {
                msgEl.scrollTop = prevTop;
            }
        }
    }

    function startReply(mid) {
        var v = chatMsgIndex[mid];
        if (!v || v.deleted) return;
        var name = v.from === currentUser.uid ? t('app.you') : (activeFriendName || t('app.friendFallback'));
        var preview = getMsgPreview(v);
        replyTo = {
            id: mid,
            messageId: mid,
            from: v.from || '',
            name: name,
            senderName: name,
            text: preview,
            textPreview: preview
        };
        $('scReplyBarName').textContent = name;
        $('scReplyBarText').textContent = preview;
        $('scReplyBar').classList.add('show');
        cancelEdit();
        var inp = $('scChatInput');
        if (inp && !inp.disabled) {
            try { inp.focus(); } catch (e) {}
        }
    }
    function cancelReply() {
        replyTo = null;
        if ($('scReplyBar')) $('scReplyBar').classList.remove('show');
    }
    if ($('scReplyBarClose')) $('scReplyBarClose').addEventListener('click', cancelReply);

    function startEdit(mid) {
        var v = chatMsgIndex[mid];
        if (!v || v.deleted || v.from !== currentUser.uid) return;
        if (v.ts && (nowServerMs() - msgTime(v)) > EDIT_WINDOW_MS) {
            showToast(t('chat.editExpired'), 'error');
            return;
        }
        editingId = mid;
        var inp = $('scChatInput');
        inp.value = v.text || '';
        updateSendBtnState();
        $('scEditBarText').textContent = String(v.text || '').slice(0, 90);
        $('scEditBar').classList.add('show');
        cancelReply();
        inp.focus();
    }
    function cancelEdit() {
        editingId = null;
        if ($('scEditBar')) $('scEditBar').classList.remove('show');
        updateSendBtnState();
    }
    if ($('scEditBarClose')) {
        $('scEditBarClose').addEventListener('click', function () {
            $('scChatInput').value = '';
            clearTyping();
            cancelEdit();
        });
    }

    function cssEscape(s) { return String(s).replace(/["\\]/g, '\\$&'); }
    function jumpToMessage(mid) {
        var el = $('scChatMessages');
        if (!mid || !el) return;
        var target = el.querySelector('[data-mid="' + cssEscape(mid) + '"]');
        if (!target) { showToast(t('chat.jumpNotFound'), 'error'); return; }
        var delta = (target.getBoundingClientRect().top - el.getBoundingClientRect().top) - (el.clientHeight / 2 - target.clientHeight / 2);
        el.scrollTo({ top: el.scrollTop + delta, behavior: 'smooth' });
        target.classList.remove('jump-highlight');
        void target.offsetWidth;
        target.classList.add('jump-highlight');
        setTimeout(function () { target.classList.remove('jump-highlight'); }, 1400);
    }

    // Message Reactions & Floating Capsule Controller
    var reactionState = {
        open: false,
        mid: null,
        hoveredKey: null,
        dragActive: false
    };

    function initReactionPopupUI() {
        var pop = $('scReactionPopup');
        var list = $('scReactionList');
        if (!pop || !list || !window.HamjaEmoji) return;
        list.innerHTML = '';
        var basic = isBasicMode();
        window.HamjaEmoji.REACTIONS.forEach(function (r, idx) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'sc-react-btn';
            btn.setAttribute('data-reaction-key', r.key);
            btn.setAttribute('aria-label', (I18n.getLang() === 'bn' ? r.bn : r.en) || r.emoji);
            btn.style.animationDelay = basic ? '0ms' : ((idx * 30) + 'ms');
            var iconHtml = basic
                ? ('<span class="sc-basic-react-icon" aria-hidden="true">' + escapeHtml(r.emoji) + '</span>')
                : ('<img src="' + window.HamjaEmoji.getUrl(r.codepoint) + '" alt="' + escapeHtml(r.emoji) + '" draggable="false">');
            btn.innerHTML =
                iconHtml +
                '<span class="sc-react-tooltip">' + escapeHtml((I18n.getLang() === 'bn' ? r.bn : r.en) || r.emoji) + '</span>';
            list.appendChild(btn);
        });

        list.onclick = function (e) {
            var btn = e.target && e.target.closest ? e.target.closest('.sc-react-btn') : null;
            if (!btn || !reactionState.mid) return;
            var rKey = btn.getAttribute('data-reaction-key');
            if (rKey) toggleReaction(reactionState.mid, rKey);
        };

        var moreBtn = $('scReactionMoreBtn');
        if (moreBtn) {
            moreBtn.onclick = function () {
                var mid = reactionState.mid;
                closeReactionPopup();
                clearSelection();
                if (mid && chatMsgIndex[mid]) openMsgMenu(chatMsgIndex[mid]);
            };
        }

        if (!pop._outsideBound) {
            pop._outsideBound = true;
            document.addEventListener('touchstart', function (e) {
                if (!reactionState.open) return;
                if (e.target && e.target.closest && e.target.closest('#scReactionPopup')) return;
                closeReactionPopup();
            }, { passive: true });
            document.addEventListener('mousedown', function (e) {
                if (!reactionState.open) return;
                if (e.target && e.target.closest && e.target.closest('#scReactionPopup')) return;
                closeReactionPopup();
            });
        }
    }

    function openReactionPopup(m, bubbleEl) {
        if (!m || !bubbleEl) return;
        var pop = $('scReactionPopup');
        if (!pop) return;
        reactionState.open = true;
        reactionState.mid = m.id;
        reactionState.hoveredKey = null;
        reactionState.dragActive = true;

        var myReaction = (m.reactions && currentUser) ? m.reactions[currentUser.uid] : null;
        var btns = pop.querySelectorAll('.sc-react-btn');
        for (var i = 0; i < btns.length; i++) {
            var b = btns[i];
            b.classList.remove('active-hover');
            b.classList.toggle('selected', b.getAttribute('data-reaction-key') === myReaction);
        }

        pop.style.display = 'flex';
        pop.classList.remove('show');
        var rect = bubbleEl.getBoundingClientRect();
        var popW = 340;
        var left = rect.left;
        if (m.from === currentUser.uid) {
            left = rect.right - popW;
        }
        var maxLeft = window.innerWidth - popW - 12;
        left = Math.max(12, Math.min(maxLeft, left));

        var top = rect.top - 54;
        if (top < 60) {
            top = rect.bottom + 8;
        }

        pop.style.left = left + 'px';
        pop.style.top = top + 'px';

        requestAnimationFrame(function () {
            pop.classList.add('show');
        });
    }

    function closeReactionPopup() {
        var pop = $('scReactionPopup');
        if (!pop) return;
        pop.classList.remove('show');
        setTimeout(function () {
            if (!reactionState.open) pop.style.display = 'none';
        }, 220);
        reactionState.open = false;
        reactionState.mid = null;
        reactionState.hoveredKey = null;
        reactionState.dragActive = false;
    }

    function toggleReaction(mid, rKey) {
        if (!activeChatId || !currentUser || !mid || !rKey) return;
        var m = chatMsgIndex[mid];
        if (!m) return;
        var curReactions = m.reactions || {};
        var existing = curReactions[currentUser.uid];
        var isRemove = (existing === rKey);

        var rObj = (window.HamjaEmoji && window.HamjaEmoji.getReaction(rKey)) || { emoji: '❤️' };
        closeReactionPopup();
        clearSelection();

        // Optimistic local update
        if (!m.reactions) m.reactions = {};
        if (isRemove) {
            delete m.reactions[currentUser.uid];
        } else {
            m.reactions[currentUser.uid] = rKey;
        }
        renderMessages({ force: false, preserveBottom: true });

        // Firestore update
        var updatePayload = {};
        var fieldPath = 'reactions.' + currentUser.uid;
        if (isRemove) {
            updatePayload[fieldPath] = FV.delete();
        } else {
            updatePayload[fieldPath] = rKey;
        }

        var msgRef = db.collection('chatMeta').doc(activeChatId).collection('messages').doc(mid);
        msgRef.update(updatePayload).then(function () {
            if (!isRemove && m.from && m.from !== currentUser.uid) {
                if (window.HamjaNotif && typeof window.HamjaNotif.dispatchPush === 'function') {
                    window.HamjaNotif.dispatchPush('message_reaction', {
                        toUid: m.from,
                        chatId: activeChatId,
                        messageId: mid,
                        reaction: rKey,
                        reactionEmoji: rObj.emoji
                    }).catch(function () {});
                }
            }
        }).catch(function (err) {
            console.error('Failed to update reaction:', err);
        });
    }

    function openReactionDetailSheet(m) {
        if (!m || !m.reactions) return;
        var reactions = m.reactions;
        var uids = Object.keys(reactions);
        if (!uids.length) return;

        var html = '<div class="sc-reaction-detail-list">';
        uids.forEach(function (uid) {
            var rKey = reactions[uid];
            var rObj = (window.HamjaEmoji && window.HamjaEmoji.getReaction(rKey)) || { emoji: '❤️', codepoint: '2764_fe0f' };
            var isMe = currentUser && uid === currentUser.uid;
            var p = (isMe ? userProfile : friendProfiles[uid]) || UserCache.peek(uid) || {};
            var name = isMe ? (t('app.you') + ' • ' + t('chat.tapToRemove')) : (p.name || (uid === activeChatUid ? activeFriendName : t('app.friendFallback')));
            var photoData = p.photoData || '';

            var rIconHtml = isBasicMode()
                ? ('<span class="sc-basic-react-icon" aria-hidden="true">' + escapeHtml(rObj.emoji) + '</span>')
                : ('<img src="' + ((window.HamjaEmoji && window.HamjaEmoji.getUrl(rObj.codepoint)) || '') + '" alt="' + escapeHtml(rObj.emoji) + '" draggable="false">');

            html +=
                '<div class="sc-reaction-user-row' + (isMe ? ' is-me' : '') + '" data-react-mid="' + escapeHtml(m.id) + '" data-react-uid="' + escapeHtml(uid) + '" data-react-key="' + escapeHtml(rKey) + '">' +
                    '<div class="sc-reaction-user-left">' +
                        '<div class="sc-reaction-user-avatar">' + Core.avatarInnerHtml(name, photoData) + '</div>' +
                        '<div class="sc-reaction-user-name">' + escapeHtml(name) + '</div>' +
                    '</div>' +
                    '<div class="sc-reaction-user-emoji">' +
                        rIconHtml +
                    '</div>' +
                '</div>';
        });
        html += '</div>';

        openSheet(t('chat.reactionsTitle') + ' (' + I18n.toDigits(uids.length) + ')', html);
    }

    // Bottom Sheet Controller
    function openSheet(title, bodyHtml) {
        $('scSheetTitle').textContent = title || '';
        $('scSheetTitle').style.display = title ? '' : 'none';
        $('scSheetBody').innerHTML = bodyHtml || '';
        $('scSheetBody').scrollTop = 0;
        $('scSheet').classList.add('show');
        $('scBackdrop').classList.add('show');
        sheetOpen = true;
    }
    function closeSheet() {
        $('scSheet').classList.remove('show');
        $('scBackdrop').classList.remove('show');
        sheetOpen = false;
        pendingConfirm = null;
        sheetMsgId = null;
    }
    if ($('scBackdrop')) $('scBackdrop').addEventListener('click', closeSheet);

    function sheetActions(items) {
        return '<div class="sc-sheet-actions">' + items.map(function (it) {
            return '<button type="button" class="sc-sheet-action' + (it.danger ? ' danger' : '') + (it.primary ? ' primary' : '') + '" data-act="' + it.act + '">' +
                '<i class="fas ' + it.icon + '"></i><span>' + it.label + '</span></button>';
        }).join('') + '</div>';
    }

    function openConfirm(title, text, okLabel, onOk, danger) {
        pendingConfirm = onOk;
        openSheet(title, '<p class="sc-sheet-text">' + escapeHtml(text) + '</p>' +
            sheetActions([
                { act: 'confirm-ok', icon: 'fa-check', label: escapeHtml(okLabel), danger: !!danger, primary: !danger },
                { act: 'confirm-cancel', icon: 'fa-times', label: escapeHtml(t('app.cancel')) }
            ]));
    }

    function openMsgMenu(m) {
        sheetMsgId = m.id;
        var isMe = m.from === currentUser.uid;
        var meta = chatMetas[activeChatId] || {};
        var pinned = !!(meta.pinned && meta.pinned.id === m.id);
        var preview = getMsgPreview(m).slice(0, 160);
        var withinEdit = m.ts ? (nowServerMs() - msgTime(m)) <= EDIT_WINDOW_MS : true;
        var acts = [];
        if (!m.deleted) {
            var isCallMsg = (m.type === 'call');
            if (!isCallMsg) {
                acts.push({ act: 'reply', icon: 'fa-reply', label: escapeHtml(t('chat.actReply')) });
                var isAudMsg = (m.type === 'audio' || m.type === 'voice');
                if (!m.viewOnce && !isAudMsg && String(m.caption || m.text || '').trim()) {
                    acts.push({ act: 'copy', icon: 'fa-copy', label: escapeHtml(t('chat.actCopy')) });
                }
                if (!m.viewOnce) {
                    acts.push({ act: 'forward', icon: 'fa-share', label: escapeHtml(t('chat.actForward')) });
                    acts.push({ act: 'pin', icon: 'fa-thumbtack', label: escapeHtml(pinned ? t('chat.actUnpin') : t('chat.actPin')) });
                }
                if (isMe && m.type !== 'image' && !isAudMsg && !m.viewOnce && withinEdit) {
                    acts.push({ act: 'edit', icon: 'fa-pen', label: escapeHtml(t('chat.actEdit')) });
                }
            }
            acts.push({ act: 'info', icon: 'fa-circle-info', label: escapeHtml(t('chat.actInfo')) });
        }
        acts.push({ act: 'delete', icon: 'fa-trash', label: escapeHtml(t('chat.actDelete')), danger: true });
        openSheet(t('chat.msgOptionsTitle'), '<div class="sc-sheet-preview">' + escapeHtml(preview) + '</div>' + sheetActions(acts));
    }

    $('scSheetBody').addEventListener('click', function (e) {
        var reactRow = e.target && e.target.closest ? e.target.closest('.sc-reaction-user-row.is-me') : null;
        if (reactRow) {
            var mid = reactRow.getAttribute('data-react-mid');
            var rKey = reactRow.getAttribute('data-react-key');
            closeSheet();
            if (mid && rKey) toggleReaction(mid, rKey);
            return;
        }
        var btn = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
        if (!btn) return;
        handleSheetAction(btn.getAttribute('data-act'));
    });

    var deleteTargetMsgs = [];

    function handleSheetAction(act) {
        var m = sheetMsgId ? chatMsgIndex[sheetMsgId] : null;
        switch (act) {
            case 'reply': if (m) { closeSheet(); startReply(m.id); } return;
            case 'copy':
                if (m) copyToClipboard(m.caption || m.text || '').then(function () { showToast(t('chat.copied'), 'success'); }).catch(function () {});
                closeSheet(); return;
            case 'forward': if (m) openForwardSheet(m); return;
            case 'pin':
                if (m) {
                    var meta = chatMetas[activeChatId] || {};
                    var pinned = !!(meta.pinned && meta.pinned.id === m.id);
                    closeSheet();
                    if (pinned) unpinMessage(); else pinMessage(m);
                }
                return;
            case 'edit': if (m) { closeSheet(); startEdit(m.id); } return;
            case 'info': if (m) openInfoSheet(m); return;
            case 'delete': if (m) openDeleteSheet(m); return;
            case 'del-me':
                var meTargets = deleteTargetMsgs.length ? deleteTargetMsgs.slice() : (m ? [m] : []);
                closeSheet();
                deleteTargetMsgs = [];
                if (meTargets.length) deleteForMeMsgs(meTargets);
                return;
            case 'del-all':
                var allTargets = deleteTargetMsgs.length ? deleteTargetMsgs.slice() : (m ? [m] : []);
                closeSheet();
                deleteTargetMsgs = [];
                if (allTargets.length) deleteForEveryoneMsgs(allTargets);
                return;
            case 'fwd-send': doForward(); return;
            case 'fwd-cancel': closeSheet(); return;
            case 'confirm-ok': var cb = pendingConfirm; closeSheet(); if (cb) cb(); return;
            case 'confirm-cancel': deleteTargetMsgs = []; closeSheet(); return;
            case 'privacy': closeSheet(); window.openPrivacyModal(); return;
            case 'mute': toggleMuteFor(activeChatUid); return;
            case 'block': toggleBlock(); return;
            case 'clear': openClearConfirm(); return;
            case 'remove': openRemoveConfirm(); return;
        }
    }

    function pinMessage(m) {
        if (!activeChatId) return;
        db.collection('chatMeta').doc(activeChatId).set({
            pinned: { id: m.id, text: getMsgPreview(m).slice(0, 140), from: m.from || '', ts: m.ts || FV.serverTimestamp(), by: currentUser.uid, at: FV.serverTimestamp() }
        }, { merge: true }).then(function () { showToast(t('chat.pinned'), 'success'); }).catch(function () {});
    }
    function unpinMessage() {
        if (!activeChatId) return;
        db.collection('chatMeta').doc(activeChatId).set({ pinned: FV.delete() }, { merge: true })
            .then(function () { showToast(t('chat.unpinned'), 'success'); }).catch(function () {});
    }

    function rowHtml(label, value) {
        return '<div class="sc-profile-row"><b>' + escapeHtml(label) + '</b><span>' + escapeHtml(value) + '</span></div>';
    }
    function openInfoSheet(m) {
        var isMe = m.from === currentUser.uid;
        var meta = chatMetas[activeChatId] || {};
        var mts = msgTime(m);
        var readTs = msgTime(meta.lastRead && meta.lastRead[activeChatUid]);
        var delivTs = msgTime(m.deliveredAt);
        var fmtInfo = (I18n && typeof I18n.formatInfoDateTime === 'function')
            ? I18n.formatInfoDateTime
            : function (ts) { return ts ? (I18n.clockOf(ts) + ' · ' + I18n.dateDividerLabel(ts)) : '—'; };
        var seenVal = (readTs && mts && readTs >= mts) ? fmtInfo(readTs) : '—';
        var delivVal = delivTs ? fmtInfo(delivTs) : '—';

        var rows = '<div class="sc-info-rows">' +
            '<div class="sc-info-row"><span class="sc-info-lbl"><i class="fas fa-user"></i> ' + escapeHtml(t('chat.infoSender')) + '</span><span class="sc-info-val">' + escapeHtml(isMe ? t('app.you') : (activeFriendName || t('app.friendFallback'))) + '</span></div>' +
            '<div class="sc-info-row"><span class="sc-info-lbl"><i class="fas fa-check"></i> ' + escapeHtml(t('chat.infoSentTime')) + '</span><span class="sc-info-val">' + escapeHtml(fmtInfo(mts)) + '</span></div>';
        if (isMe) {
            rows += '<div class="sc-info-row"><span class="sc-info-lbl"><i class="fas fa-check-double"></i> ' + escapeHtml(t('chat.infoDeliveredTime')) + '</span><span class="sc-info-val">' + escapeHtml(delivVal) + '</span></div>' +
                '<div class="sc-info-row"><span class="sc-info-lbl"><i class="fas fa-eye"></i> ' + escapeHtml(t('chat.infoSeenTime')) + '</span><span class="sc-info-val">' + escapeHtml(seenVal) + '</span></div>';
            if (m.viewOnce && m.viewedOnceAt) {
                rows += '<div class="sc-info-row"><span class="sc-info-lbl"><i class="fas fa-circle-dot"></i> ' + escapeHtml(t('chat.infoOpenedTime')) + '</span><span class="sc-info-val">' + escapeHtml(fmtInfo(m.viewedOnceAt)) + '</span></div>';
            }
        }
        if (m.edited) {
            rows += '<div class="sc-info-row"><span class="sc-info-lbl"><i class="fas fa-pen"></i> ' + escapeHtml(t('chat.infoEdited')) + '</span><span class="sc-info-val">' + escapeHtml(m.editedAt ? fmtInfo(m.editedAt) : t('chat.yes')) + '</span></div>';
        }
        rows += '</div>';
        openSheet(t('chat.infoTitle'), rows);
    }

    function openDeleteSheet(msgOrList) {
        var list = Array.isArray(msgOrList) ? msgOrList.slice() : (msgOrList ? [msgOrList] : []);
        if (!list.length) return;
        deleteTargetMsgs = list;
        var nowMs = nowServerMs();
        var canAll = list.every(function (m) {
            return m && m.from === currentUser.uid && !m.deleted && (!m.ts || (nowMs - msgTime(m)) <= DELETE_ALL_WINDOW_MS);
        });
        var acts = [{ act: 'del-me', icon: 'fa-user-slash', label: escapeHtml(t('chat.actDeleteMe')), danger: true }];
        if (canAll) {
            acts.push({ act: 'del-all', icon: 'fa-trash', label: escapeHtml(t('chat.actDeleteAll')), danger: true });
        }
        acts.push({ act: 'confirm-cancel', icon: 'fa-times', label: escapeHtml(t('app.cancel')) });
        var promptText = list.length > 1
            ? t('chat.deleteMultiPrompt', { n: I18n.toDigits(list.length) })
            : t('chat.deletePrompt');
        openSheet(t('chat.deleteTitle'), '<p class="sc-sheet-text">' + escapeHtml(promptText) + '</p>' + sheetActions(acts));
    }

    function deleteForMeMsgs(msgs) {
        if (!activeChatId || !currentUser || !msgs || !msgs.length) return;
        var batch = db.batch();
        var col = db.collection('chatMeta').doc(activeChatId).collection('messages');
        msgs.forEach(function (m) {
            if (!m || !m.id) return;
            var ref = col.doc(m.id);
            if (Array.isArray(m.deletedFor)) {
                var mergedMap = {};
                m.deletedFor.forEach(function (uid) { if (uid) mergedMap[uid] = true; });
                mergedMap[currentUser.uid] = true;
                batch.update(ref, { deletedFor: mergedMap });
            } else {
                var p = {};
                p['deletedFor.' + currentUser.uid] = true;
                batch.update(ref, p);
            }
        });
        batch.commit().then(function () {
            clearSelection();
            showToast(msgs.length > 1 ? t('chat.deletedCountMe', { n: I18n.toDigits(msgs.length) }) : t('chat.deletedMeOk'), 'success');
        }).catch(function () {});
    }
    function deleteForEveryoneMsgs(msgs) {
        if (!activeChatId || !currentUser || !msgs || !msgs.length) return;
        var meta = chatMetas[activeChatId] || {};
        var batch = db.batch();
        var col = db.collection('chatMeta').doc(activeChatId).collection('messages');
        var touchesLatest = false;
        msgs.forEach(function (m) {
            if (!m || !m.id) return;
            if (msgTime(meta.lastTs) === msgTime(m) && meta.lastFrom === currentUser.uid) {
                touchesLatest = true;
            }
            batch.update(col.doc(m.id), {
                deleted: true,
                text: '',
                caption: '',
                imageUrl: '',
                thumbUrl: '',
                audioUrl: '',
                mimeType: '',
                duration: 0,
                replyTo: FV.delete(),
                deletedAt: FV.serverTimestamp(),
                deletedBy: currentUser.uid
            });
            if (audioPlayer.activeMid === m.id) stopChatVoicePlayer();
        });
        batch.commit().then(function () {
            if (touchesLatest) {
                db.collection('chatMeta').doc(activeChatId).set({ lastMessage: t('chat.deletedText') }, { merge: true }).catch(function () {});
            }
            clearSelection();
            showToast(msgs.length > 1 ? t('chat.deletedCountAll', { n: I18n.toDigits(msgs.length) }) : t('chat.deletedAllOk'), 'success');
        }).catch(function () {});
    }

    function getSelectedMsgObjects() {
        var out = [];
        selectedMsgIds.forEach(function (id) {
            if (chatMsgIndex[id]) out.push(chatMsgIndex[id]);
        });
        return out;
    }

    function syncSelectedDomClasses() {
        var el = $('scChatMessages');
        if (!el) return;
        var map = {};
        selectedMsgIds.forEach(function (id) { map[id] = true; });
        el.querySelectorAll('.sc-chat-msg').forEach(function (row) {
            row.classList.toggle('selected', !!map[row.getAttribute('data-mid')]);
        });
    }

    function clearSelection(silent) {
        if (!selectedMsgIds.length && (!($('scChatActionBar')) || !$('scChatActionBar').classList.contains('show'))) return;
        selectedMsgIds = [];
        syncSelectedDomClasses();
        if (!silent) updateSelectionActionBar();
        else if ($('scChatActionBar')) $('scChatActionBar').classList.remove('show');
    }

    function selectSingleMessage(mid) {
        if (!mid || !chatMsgIndex[mid]) return;
        selectedMsgIds = [mid];
        syncSelectedDomClasses();
        updateSelectionActionBar();
    }

    function toggleMsgSelection(mid) {
        if (!mid || !chatMsgIndex[mid]) return;
        var idx = selectedMsgIds.indexOf(mid);
        if (idx !== -1) selectedMsgIds.splice(idx, 1);
        else selectedMsgIds.push(mid);
        syncSelectedDomClasses();
        updateSelectionActionBar();
    }

    function updateSelectionActionBar() {
        var bar = $('scChatActionBar');
        if (!bar) return;
        selectedMsgIds = selectedMsgIds.filter(function (id) { return !!chatMsgIndex[id]; });
        var list = getSelectedMsgObjects();
        var count = list.length;
        if (!count) {
            bar.classList.remove('show');
            return;
        }
        bar.classList.add('show');
        if ($('scActBarCount')) $('scActBarCount').textContent = I18n.toDigits(count);

        var single = count === 1 ? list[0] : null;
        var nowMs = nowServerMs();

        var canReply = !!(single && !single.deleted && single.type !== 'call');
        var hasCopyableText = list.some(function (m) {
            return !m.deleted && !m.viewOnce && m.type !== 'audio' && m.type !== 'voice' && m.type !== 'call' && String(m.caption || m.text || '').trim().length > 0;
        });
        var canEdit = !!(single && !single.deleted && !single.viewOnce && single.from === currentUser.uid &&
            single.type !== 'image' && single.type !== 'audio' && single.type !== 'voice' && single.type !== 'call' &&
            (!single.ts || (nowMs - msgTime(single)) <= EDIT_WINDOW_MS));
        var canInfo = !!(single && !single.deleted);
        var canMore = !!(single && !single.deleted && single.type !== 'call');

        if ($('scActBarClose')) {
            $('scActBarClose').setAttribute('title', t('chat.selCancel'));
            $('scActBarClose').setAttribute('aria-label', t('chat.selCancel'));
        }
        if ($('scActBarReply')) {
            $('scActBarReply').style.display = canReply ? 'inline-flex' : 'none';
            $('scActBarReply').setAttribute('aria-label', t('chat.actReply'));
        }
        if ($('scActBarCopy')) {
            $('scActBarCopy').style.display = hasCopyableText ? 'inline-flex' : 'none';
            $('scActBarCopy').setAttribute('aria-label', t('chat.actCopy'));
        }
        if ($('scActBarEdit')) {
            $('scActBarEdit').style.display = canEdit ? 'inline-flex' : 'none';
            $('scActBarEdit').setAttribute('aria-label', t('chat.actEdit'));
        }
        if ($('scActBarInfo')) {
            $('scActBarInfo').style.display = canInfo ? 'inline-flex' : 'none';
            $('scActBarInfo').setAttribute('aria-label', t('chat.actInfo'));
        }
        if ($('scActBarDelete')) {
            $('scActBarDelete').style.display = 'inline-flex';
            $('scActBarDelete').setAttribute('aria-label', t('chat.actDelete'));
        }
        if ($('scActBarMore')) {
            $('scActBarMore').style.display = canMore ? 'inline-flex' : 'none';
            $('scActBarMore').setAttribute('aria-label', t('chat.selMore'));
        }
    }

    if ($('scActBarClose')) {
        $('scActBarClose').addEventListener('click', function () {
            Core.haptic('tap');
            closeReactionPopup();
            clearSelection();
        });
    }
    if ($('scActBarReply')) {
        $('scActBarReply').addEventListener('click', function () {
            var list = getSelectedMsgObjects();
            if (list.length !== 1) return;
            Core.haptic('tap');
            closeReactionPopup();
            var targetId = list[0].id;
            clearSelection();
            startReply(targetId);
        });
    }
    if ($('scActBarCopy')) {
        $('scActBarCopy').addEventListener('click', function () {
            var list = getSelectedMsgObjects();
            var texts = [];
            list.forEach(function (m) {
                var s = String(m.caption || m.text || '').trim();
                if (!m.deleted && s) texts.push(s);
            });
            if (!texts.length) return;
            Core.haptic('tap');
            closeReactionPopup();
            copyToClipboard(texts.join('\n')).then(function () {
                showToast(t('chat.copied'), 'success');
            }).catch(function () {});
            clearSelection();
        });
    }
    if ($('scActBarEdit')) {
        $('scActBarEdit').addEventListener('click', function () {
            var list = getSelectedMsgObjects();
            if (list.length !== 1) return;
            Core.haptic('tap');
            closeReactionPopup();
            var targetId = list[0].id;
            clearSelection();
            startEdit(targetId);
        });
    }
    if ($('scActBarInfo')) {
        $('scActBarInfo').addEventListener('click', function () {
            var list = getSelectedMsgObjects();
            if (list.length !== 1) return;
            Core.haptic('tap');
            closeReactionPopup();
            var m = list[0];
            clearSelection();
            openInfoSheet(m);
        });
    }
    if ($('scActBarDelete')) {
        $('scActBarDelete').addEventListener('click', function () {
            var list = getSelectedMsgObjects();
            if (!list.length) return;
            Core.haptic('tap');
            closeReactionPopup();
            openDeleteSheet(list);
        });
    }
    if ($('scActBarMore')) {
        $('scActBarMore').addEventListener('click', function () {
            var list = getSelectedMsgObjects();
            if (list.length !== 1) return;
            Core.haptic('tap');
            closeReactionPopup();
            var m = list[0];
            clearSelection();
            openMsgMenu(m);
        });
    }

    function openForwardSheet(m) {
        forwardingMsg = m;
        if (!friends.length) { showToast(t('chat.fwdEmpty'), 'error'); return; }
        var html = '<p class="sc-sheet-text">' + escapeHtml(t('chat.fwdSub')) + '</p><div class="sc-sheet-actions" id="scFwdList">';
        friends.forEach(function (uid) {
            var p = friendProfiles[uid] || UserCache.peek(uid) || {};
            var nm = p.name || p.username || t('app.friendFallback');
            html += '<div class="sc-fwd-item" data-uid="' + escapeHtml(uid) + '">' +
                '<div class="sc-fwd-check"><i class="fas fa-check"></i></div>' +
                '<div class="sc-chat-friend-avatar" style="width:34px;height:34px;font-size:.78rem;">' + Core.avatarInnerHtml(nm, p.photoData) + '</div>' +
                '<div class="sc-fwd-name">' + escapeHtml(nm) + '</div></div>';
        });
        html += '</div><div style="margin-top:10px;">' + sheetActions([
            { act: 'fwd-send', icon: 'fa-paper-plane', label: escapeHtml(t('chat.fwdSend')), primary: true },
            { act: 'fwd-cancel', icon: 'fa-times', label: escapeHtml(t('app.cancel')) }
        ]) + '</div>';
        openSheet(t('chat.fwdTitle'), html);
        var list = $('scFwdList');
        if (list) list.addEventListener('click', function (e) {
            var item = e.target.closest ? e.target.closest('.sc-fwd-item') : null;
            if (item) item.classList.toggle('sel');
        });
    }

    function doForward() {
        if (!forwardingMsg || forwardingMsg.viewOnce) { closeSheet(); return; }
        var list = $('scFwdList');
        if (!list) { closeSheet(); return; }
        var selected = [];
        list.querySelectorAll('.sc-fwd-item.sel').forEach(function (it) { selected.push(it.getAttribute('data-uid')); });
        if (!selected.length) { showToast(t('chat.fwdSelectMin'), 'error'); return; }
        var isImg = forwardingMsg.type === 'image' && !!forwardingMsg.imageUrl;
        var isAud = (forwardingMsg.type === 'audio' || forwardingMsg.type === 'voice') && !!forwardingMsg.audioUrl;
        var text = String(forwardingMsg.text || '');
        var tsServer = FV.serverTimestamp();
        var preview = isImg ? t('chat.photoPreview') : (isAud ? t('chat.voicePreview') : (text.length > 60 ? text.slice(0, 57) + '…' : text));
        var batch = db.batch();
        selected.forEach(function (uid) {
            var cid = chatIdFor(currentUser.uid, uid);
            var payload = isImg ? {
                from: currentUser.uid,
                to: uid,
                type: 'image',
                imageUrl: forwardingMsg.imageUrl,
                thumbUrl: forwardingMsg.thumbUrl || '',
                width: forwardingMsg.width || 0,
                height: forwardingMsg.height || 0,
                caption: forwardingMsg.caption || '',
                text: '',
                ts: tsServer,
                forwarded: true
            } : (isAud ? {
                from: currentUser.uid,
                to: uid,
                type: 'audio',
                audioUrl: forwardingMsg.audioUrl,
                duration: Number(forwardingMsg.duration || 0),
                mimeType: forwardingMsg.mimeType || 'audio/webm',
                text: '',
                ts: tsServer,
                forwarded: true
            } : { from: currentUser.uid, to: uid, text: text, ts: tsServer, forwarded: true });
            batch.set(db.collection('chatMeta').doc(cid).collection('messages').doc(), payload);
            var metaData = { participants: [currentUser.uid, uid], lastMessage: preview, lastTs: tsServer, lastFrom: currentUser.uid, unread: FV.arrayUnion(uid) };
            metaData['unreadCount.' + uid] = FV.increment(1);
            batch.set(db.collection('chatMeta').doc(cid), metaData, { merge: true });
        });
        batch.commit().then(function () {
            closeSheet();
            showToast(t('chat.fwdDone', { n: I18n.toDigits(selected.length) }), 'success');
        }).catch(function () {});
    }

    if ($('scChatMenuBtn')) $('scChatMenuBtn').addEventListener('click', openProfileSheet);
    if ($('scChatHeaderInfo')) $('scChatHeaderInfo').addEventListener('click', openProfileSheet);
    if ($('scChatHeaderAvatar')) $('scChatHeaderAvatar').addEventListener('click', openProfileSheet);

    function openProfileSheet() {
        if (!activeChatUid || !currentUser) return;
        var p = friendProfiles[activeChatUid] || UserCache.peek(activeChatUid) || {};
        var nm = p.name || p.username || t('app.friendFallback');
        var cid = chatIdFor(currentUser.uid, activeChatUid);
        var meta = chatMetas[cid] || {};
        var online = canSeeOnline(activeChatUid, p);
        var muted = Array.isArray(meta.muted) && meta.muted.indexOf(currentUser.uid) !== -1;
        var st = chatBlockState();
        var statusLine = friendStatusText(activeChatUid, p);
        var html = '<div class="sc-profile-head"><div class="sc-profile-avatar">' + Core.avatarInnerHtml(nm, p.photoData) + '</div>' +
            '<div class="sc-profile-name">' + escapeHtml(nm) + '</div>' +
            (statusLine ? '<div class="sc-profile-status">' + escapeHtml(statusLine) + '</div>' : '') + '</div>';
        var info = '';
        if (p.username) info += rowHtml(t('chat.lblUsername'), '@' + p.username);
        if (p.bio) info += rowHtml(t('chat.lblBio'), p.bio);
        if (typeof p.streak === 'number') info += rowHtml(t('chat.lblStreak'), I18n.toDigits(p.streak) + ' ' + t('dash.daysUnit'));
        if (typeof p.totalStudySeconds === 'number') info += rowHtml(t('chat.lblTotalStudy'), I18n.fmtDurationFull(p.totalStudySeconds));
        if (info) html += '<div class="sc-profile-info">' + info + '</div>';
        html += sheetActions([
            { act: 'privacy', icon: 'fa-shield-halved', label: escapeHtml(t('chat.optPrivacy')) },
            { act: 'mute', icon: muted ? 'fa-bell' : 'fa-bell-slash', label: escapeHtml(muted ? t('chat.optUnmute') : t('chat.optMute')) },
            { act: 'block', icon: 'fa-ban', label: escapeHtml(st.iBlocked ? t('chat.optUnblock') : t('chat.optBlock')), danger: !st.iBlocked },
            { act: 'clear', icon: 'fa-broom', label: escapeHtml(t('chat.optClear')), danger: true },
            { act: 'remove', icon: 'fa-user-minus', label: escapeHtml(t('chat.optRemove')), danger: true },
            { act: 'confirm-cancel', icon: 'fa-times', label: escapeHtml(t('app.close')) }
        ]);
        openSheet(t('chat.optionsTitle'), html);
    }

    if (!isEmbedded) {
        window.openPrivacyModal = function () { openModal('scPrivacyModal'); };
        window.closePrivacyModal = function () { closeModal('scPrivacyModal'); };
        document.querySelectorAll('.sc-modal-close').forEach(function (b) { b.addEventListener('click', function () { closeModal(b.getAttribute('data-close')); }); });
        if ($('scModalBg')) $('scModalBg').addEventListener('click', function () { closeModal(); });
    }

    function toggleMuteFor(uid) {
        if (!uid || !currentUser) return;
        var cid = chatIdFor(currentUser.uid, uid);
        var meta = chatMetas[cid] || {};
        var muted = Array.isArray(meta.muted) && meta.muted.indexOf(currentUser.uid) !== -1;
        db.collection('chatMeta').doc(cid).set({ muted: muted ? FV.arrayRemove(currentUser.uid) : FV.arrayUnion(currentUser.uid) }, { merge: true })
            .then(function () { closeSheet(); showToast(muted ? t('chat.unmutedOk') : t('chat.mutedOk'), 'success'); })
            .catch(function () {});
    }

    function toggleBlock() {
        if (!activeChatId || !activeChatUid) return;
        var st = chatBlockState();
        db.collection('chatMeta').doc(activeChatId).set({ blockedBy: st.iBlocked ? FV.arrayRemove(currentUser.uid) : FV.arrayUnion(currentUser.uid) }, { merge: true })
            .then(function () { closeSheet(); updateComposerState(); showToast(st.iBlocked ? t('chat.unblockedOk') : t('chat.blockedOk'), 'success'); })
            .catch(function () {});
    }

    function openClearConfirm() {
        closeSheet();
        setTimeout(function () {
            openConfirm(t('chat.clearTitle'), t('chat.clearDesc'), t('chat.optClear'), function () {
                if (!activeChatId) return;
                var payload = { cleared: {} };
                payload.cleared[currentUser.uid] = FV.serverTimestamp();
                db.collection('chatMeta').doc(activeChatId).set(payload, { merge: true })
                    .then(function () { renderMessages(true); showToast(t('chat.clearedOk'), 'success'); }).catch(function () {});
            }, true);
        }, 200);
    }

    function openRemoveConfirm() {
        closeSheet();
        setTimeout(function () {
            openConfirm(t('chat.removeTitle'), t('chat.removeDesc'), t('chat.optRemove'), function () {
                var docId = friendDocIds[activeChatUid];
                if (!docId) return;
                db.collection('friendships').doc(docId).delete().then(function () {
                    showToast(t('chat.removedOk'), 'success');
                    var rmUid = activeChatUid;
                    closeChatOnMobile();
                    friends = friends.filter(function (x) { return x !== rmUid; });
                    renderChatFriendList();
                }).catch(function () {});
            }, true);
        }, 200);
    }

    // Header Audio & Video Call Buttons
    if ($('scChatCallBtn')) {
        $('scChatCallBtn').addEventListener('click', function () {
            Core.haptic('tap');
            if (isBasicMode()) { showToast(t('call.basicDisabled'), 'error'); return; }
            if (!activeChatUid) return;
            if (window.HamjaCall && typeof window.HamjaCall.startCall === 'function') {
                window.HamjaCall.startCall(activeChatUid, friendProfiles[activeChatUid] || UserCache.peek(activeChatUid) || {});
            }
        });
    }
    if ($('scChatVideoCallBtn')) {
        $('scChatVideoCallBtn').addEventListener('click', function () {
            Core.haptic('tap');
            if (isBasicMode()) { showToast(t('call.basicDisabled'), 'error'); return; }
            if (!activeChatUid) return;
            if (window.HamjaCall && typeof window.HamjaCall.startVideoCall === 'function') {
                window.HamjaCall.startVideoCall(activeChatUid, friendProfiles[activeChatUid] || UserCache.peek(activeChatUid) || {});
            } else if (window.HamjaCall && typeof window.HamjaCall.startCall === 'function') {
                window.HamjaCall.startCall(activeChatUid, friendProfiles[activeChatUid] || UserCache.peek(activeChatUid) || {}, { type: 'video' });
            }
        });
    }

    // In-chat Search
    if ($('scChatSearchBtn')) $('scChatSearchBtn').addEventListener('click', function () { if (searchState.open) hideSearchBar(); else showSearchBar(); });
    if ($('scSearchClose')) $('scSearchClose').addEventListener('click', hideSearchBar);
    if ($('scChatSearchInput')) {
        $('scChatSearchInput').addEventListener('input', function () {
            var val = this.value;
            clearTimeout(searchTimer);
            searchTimer = setTimeout(function () {
                searchState.term = val.trim();
                searchState.idx = -1;
                renderMessages(false);
                if (searchState.matches.length) {
                    searchState.idx = 0;
                    updateSearchCount();
                    jumpToMessage(searchState.matches[0]);
                } else updateSearchCount();
            }, 220);
        });
    }
    if ($('scSearchNext')) $('scSearchNext').addEventListener('click', function () { gotoSearchResult(1); });
    if ($('scSearchPrev')) $('scSearchPrev').addEventListener('click', function () { gotoSearchResult(-1); });

    function showSearchBar() { searchState.open = true; $('scChatSearchBar').classList.add('show'); setTimeout(function () { $('scChatSearchInput').focus(); }, 80); }
    function hideSearchBar() {
        searchState.open = false; searchState.term = ''; searchState.matches = []; searchState.idx = -1;
        $('scChatSearchBar').classList.remove('show');
        if ($('scChatSearchInput')) $('scChatSearchInput').value = '';
        updateSearchCount();
        if (activeChatId) renderMessages(false);
    }
    function computeSearchMatches() {
        if (!searchState.term) { searchState.matches = []; searchState.idx = -1; updateSearchCount(); return; }
        var term = searchState.term.toLowerCase();
        searchState.matches = visibleMessages().filter(function (m) { return !m.deleted && !m.viewOnce && String(m.text || m.caption || '').toLowerCase().indexOf(term) !== -1; }).map(function (m) { return m.id; });
        if (searchState.idx >= searchState.matches.length) searchState.idx = searchState.matches.length - 1;
        updateSearchCount();
    }
    function updateSearchCount() {
        var el = $('scSearchCount');
        if (el) el.textContent = searchState.matches.length
            ? (I18n.toDigits(searchState.idx + 1) + '/' + I18n.toDigits(searchState.matches.length))
            : I18n.toDigits('0/0');
    }
    function gotoSearchResult(dir) {
        if (!searchState.matches.length) return;
        searchState.idx = (searchState.idx + dir + searchState.matches.length) % searchState.matches.length;
        updateSearchCount();
        jumpToMessage(searchState.matches[searchState.idx]);
    }

    if ($('scPinnedBar')) {
        $('scPinnedBar').addEventListener('click', function (e) {
            if (e.target.closest && e.target.closest('.sc-pinned-unpin')) return;
            var id = this.getAttribute('data-pin-id');
            if (id) jumpToMessage(id);
        });
    }
    if ($('scPinnedUnpin')) $('scPinnedUnpin').addEventListener('click', function (e) { e.stopPropagation(); unpinMessage(); });

    // Scroll pagination + long-press message menu + Messenger Swipe-to-Reply
    var messagesEl = $('scChatMessages');
    function msgElFrom(node) {
        var el = node;
        while (el && el !== messagesEl) {
            if (el.classList && el.classList.contains('sc-chat-msg')) return el;
            el = el.parentNode;
        }
        return null;
    }
    function clearPress() { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } pressEl = null; }
    function resetSwipeVisuals() {
        if (swipeState.el) swipeState.el.classList.remove('swiping');
        if (swipeState.wrap) swipeState.wrap.style.transform = '';
        if (swipeState.hint) {
            swipeState.hint.classList.remove('armed');
            swipeState.hint.style.opacity = '';
            swipeState.hint.style.transform = '';
        }
        swipeState.el = null;
        swipeState.wrap = null;
        swipeState.hint = null;
        swipeState.mid = null;
        swipeState.axis = '';
        swipeState.dx = 0;
        swipeState.armed = false;
    }

    if (messagesEl) {
        messagesEl.addEventListener('scroll', function () {
            if (scrollTickPending) return;
            scrollTickPending = true;
            requestAnimationFrame(function () {
                scrollTickPending = false;
                if (!messagesEl) return;
                var nearBottom = isAtBottom();
                if (!programmaticScroll) {
                    stickyAtBottom = nearBottom;
                }
                if (nearBottom) unseenBelowCount = 0;
                var readyForOlder = (Date.now() - chatOpenedAt) > 1000 &&
                    !programmaticScroll &&
                    !stickyAtBottom &&
                    messagesEl.scrollHeight > messagesEl.clientHeight + 60;
                if (readyForOlder && messagesEl.scrollTop < 48 && hasMoreOlder && !loadingOlder) {
                    loadOlderMessages();
                }
                updateScrollBottomBtn();
            });
        }, { passive: true });

        messagesEl.addEventListener('touchstart', function (e) {
            if (e.touches.length !== 1) return;
            var el = msgElFrom(e.target);
            if (!el) return;
            var mid = el.getAttribute('data-mid');
            var m = mid ? chatMsgIndex[mid] : null;
            pressX = e.touches[0].clientX;
            pressY = e.touches[0].clientY;
            pressEl = el;

            if (m && !m.deleted) {
                swipeState.el = el;
                swipeState.wrap = el.querySelector('.sc-msg-swipe-wrap');
                swipeState.hint = el.querySelector('.sc-msg-reply-hint');
                swipeState.mid = mid;
                swipeState.startX = pressX;
                swipeState.startY = pressY;
                swipeState.axis = '';
                swipeState.dx = 0;
                swipeState.armed = false;
            }

            if (pressTimer) clearTimeout(pressTimer);
            pressTimer = setTimeout(function () {
                pressTimer = null;
                if (!pressEl) return;
                suppressClick = true;
                var targetBubble = pressEl.querySelector('.sc-chat-bubble') || pressEl;
                pressEl = null;
                resetSwipeVisuals();
                if (m) {
                    Core.haptic('heavy');
                    selectSingleMessage(m.id);
                    if (!m.deleted) openReactionPopup(m, targetBubble);
                }
            }, LONG_PRESS_MS);
        }, { passive: true });

        messagesEl.addEventListener('touchmove', function (e) {
            if (reactionState.open && reactionState.dragActive) {
                var touch = e.touches[0];
                var pop = $('scReactionPopup');
                if (pop && touch) {
                    var btns = pop.querySelectorAll('.sc-react-btn');
                    var hovered = null;
                    for (var bi = 0; bi < btns.length; bi++) {
                        var bRect = btns[bi].getBoundingClientRect();
                        if (touch.clientX >= bRect.left - 6 && touch.clientX <= bRect.right + 6 &&
                            touch.clientY >= bRect.top - 25 && touch.clientY <= bRect.bottom + 30) {
                            hovered = btns[bi];
                            break;
                        }
                    }
                    btns.forEach(function (b) {
                        b.classList.toggle('active-hover', b === hovered);
                    });
                    var newKey = hovered ? hovered.getAttribute('data-reaction-key') : null;
                    if (newKey !== reactionState.hoveredKey) {
                        reactionState.hoveredKey = newKey;
                        if (newKey) Core.haptic('tap');
                    }
                }
                return;
            }

            var touch = e.touches[0];
            if (!touch) return;
            var diffX = touch.clientX - pressX;
            var diffY = touch.clientY - pressY;

            if (pressEl && (Math.abs(diffX) > MOVE_TOL || Math.abs(diffY) > MOVE_TOL)) {
                clearPress();
            }

            if (!swipeState.el || !swipeState.wrap) return;
            if (!swipeState.axis) {
                if (Math.abs(diffX) < 10 && Math.abs(diffY) < 10) return;
                if (Math.abs(diffY) >= Math.abs(diffX)) {
                    swipeState.axis = 'y';
                    return;
                }
                if (diffX <= 0) {
                    swipeState.axis = 'y';
                    return;
                }
                swipeState.axis = 'x';
                swipeState.el.classList.add('swiping');
            }

            if (swipeState.axis !== 'x') return;

            var rawDx = touch.clientX - swipeState.startX;
            if (rawDx <= 0) {
                swipeState.dx = 0;
                swipeState.wrap.style.transform = 'translate3d(0, 0, 0)';
                if (swipeState.hint) {
                    swipeState.hint.style.opacity = '0';
                    swipeState.hint.classList.remove('armed');
                }
                return;
            }

            // Smooth damped rightward drag up to 64px
            var damped = Math.min(SWIPE_REPLY_MAX, rawDx * 0.72);
            swipeState.dx = damped;
            swipeState.wrap.style.transform = 'translate3d(' + damped.toFixed(1) + 'px, 0, 0)';

            var progress = Math.min(1, damped / SWIPE_REPLY_THRESHOLD);
            var isNowArmed = damped >= SWIPE_REPLY_THRESHOLD;
            if (swipeState.hint) {
                swipeState.hint.style.opacity = String(progress);
                if (isNowArmed) {
                    swipeState.hint.classList.add('armed');
                    swipeState.hint.style.transform = '';
                } else {
                    swipeState.hint.classList.remove('armed');
                    swipeState.hint.style.transform = 'scale(' + (0.55 + 0.45 * progress).toFixed(2) + ')';
                }
            }
            if (isNowArmed && !swipeState.armed) {
                swipeState.armed = true;
                Core.haptic('tap');
            } else if (!isNowArmed && swipeState.armed) {
                swipeState.armed = false;
            }
        }, { passive: true });

        var finishTouch = function () {
            clearPress();
            if (reactionState.open && reactionState.dragActive) {
                reactionState.dragActive = false;
                if (reactionState.hoveredKey && reactionState.mid) {
                    var reactMid = reactionState.mid;
                    var rKey = reactionState.hoveredKey;
                    toggleReaction(reactMid, rKey);
                    suppressClick = true;
                    setTimeout(function () { suppressClick = false; }, 320);
                    return;
                }
            }

            var triggerMid = (swipeState.axis === 'x' && swipeState.armed) ? swipeState.mid : null;
            if (swipeState.axis === 'x') {
                suppressClick = true;
                setTimeout(function () { suppressClick = false; }, 260);
            }
            resetSwipeVisuals();
            if (triggerMid) {
                startReply(triggerMid);
            }
            if (suppressClick) setTimeout(function () { suppressClick = false; }, 420);
        };
        messagesEl.addEventListener('touchend', finishTouch, { passive: true });
        messagesEl.addEventListener('touchcancel', finishTouch, { passive: true });

        messagesEl.addEventListener('contextmenu', function (e) {
            var el = msgElFrom(e.target);
            if (!el) return;
            e.preventDefault();
            var m = chatMsgIndex[el.getAttribute('data-mid')];
            if (m) {
                selectSingleMessage(m.id);
                if (!m.deleted) openReactionPopup(m, el.querySelector('.sc-chat-bubble') || el);
            }
        });
    }

    // Voice Message Bubble Playback Controller
    function syncVoiceRowUI(mid) {
        if (!mid || !messagesEl) return;
        var row = messagesEl.querySelector('[data-mid="' + cssEscape(mid) + '"]');
        if (!row) return;
        var m = chatMsgIndex[mid];
        var isActive = (audioPlayer.activeMid === mid && audioPlayer.el);
        var isPlaying = !!(isActive && !audioPlayer.el.paused);
        var playBtn = row.querySelector('.sc-voice-play-btn');
        if (playBtn) {
            playBtn.classList.toggle('playing', isPlaying);
            playBtn.setAttribute('aria-label', isPlaying ? t('chat.voicePause') : t('chat.voicePlay'));
        }
        var dur = m ? Math.max(0, Number(m.duration || 0)) : 0;
        if (isActive && isFinite(audioPlayer.el.duration) && audioPlayer.el.duration > 0) {
            dur = audioPlayer.el.duration;
        }
        var cur = (isActive && isFinite(audioPlayer.el.currentTime)) ? audioPlayer.el.currentTime : 0;
        var barsEl = row.querySelector('.sc-voice-bars');
        if (barsEl) {
            var ratio = (isActive && dur > 0) ? Math.min(1, Math.max(0, cur / dur)) : 0;
            var playedCnt = Math.round(ratio * barsEl.children.length);
            for (var i = 0; i < barsEl.children.length; i++) {
                barsEl.children[i].classList.toggle('played', i < playedCnt);
            }
        }
        var durEl = row.querySelector('.sc-voice-dur');
        if (durEl) {
            durEl.textContent = fmtAudioTime((isActive && (isPlaying || cur > 0)) ? cur : dur);
        }
        var spdEl = row.querySelector('.sc-voice-speed-chip');
        if (spdEl) {
            spdEl.textContent = (audioPlayer.speedByMid[mid] || 1) + 'x';
        }
    }

    function stopChatVoicePlayer() {
        var prevMid = audioPlayer.activeMid;
        if (audioPlayer.el) {
            try { audioPlayer.el.pause(); } catch (e) {}
            audioPlayer.el = null;
        }
        audioPlayer.activeMid = null;
        if (prevMid) syncVoiceRowUI(prevMid);
    }

    function stopAllVoicePlayback() {
        stopChatVoicePlayer();
        if (voicePrev.audio) {
            try { voicePrev.audio.pause(); } catch (e) {}
            voicePrev.playing = false;
            syncVoicePreviewUI();
        }
    }

    function toggleVoicePlayback(mid, seekRatio) {
        if (isBasicMode()) { showToast(t('chat.voiceDisabledBasic'), 'error'); return; }
        var m = chatMsgIndex[mid];
        if (!m || m.deleted || m.viewOnce) return;
        var src = m._audioLocalUrl || m.audioUrl || '';
        if (!src) return;
        Core.haptic('tap');
        if (voicePrev.audio && !voicePrev.audio.paused) {
            try { voicePrev.audio.pause(); } catch (e) {}
        }

        if (audioPlayer.activeMid === mid && audioPlayer.el) {
            if (typeof seekRatio === 'number') {
                var d0 = (isFinite(audioPlayer.el.duration) && audioPlayer.el.duration > 0) ? audioPlayer.el.duration : (m.duration || 0);
                if (d0 > 0) {
                    try { audioPlayer.el.currentTime = seekRatio * d0; } catch (e) {}
                }
                syncVoiceRowUI(mid);
                return;
            }
            if (audioPlayer.el.paused) {
                audioPlayer.el.play().catch(function () {});
            } else {
                audioPlayer.el.pause();
            }
            syncVoiceRowUI(mid);
            return;
        }

        stopChatVoicePlayer();
        var au = new Audio(src);
        audioPlayer.el = au;
        audioPlayer.activeMid = mid;
        au.playbackRate = audioPlayer.speedByMid[mid] || 1;

        var appliedSeek = false;
        au.addEventListener('loadedmetadata', function () {
            if (!appliedSeek && typeof seekRatio === 'number' && isFinite(au.duration) && au.duration > 0) {
                appliedSeek = true;
                try { au.currentTime = seekRatio * au.duration; } catch (e) {}
            }
            syncVoiceRowUI(mid);
        });
        au.addEventListener('timeupdate', function () { syncVoiceRowUI(mid); });
        au.addEventListener('play', function () { syncVoiceRowUI(mid); });
        au.addEventListener('pause', function () { syncVoiceRowUI(mid); });
        au.addEventListener('ended', function () {
            audioPlayer.activeMid = null;
            audioPlayer.el = null;
            syncVoiceRowUI(mid);
        });
        au.addEventListener('error', function () {
            audioPlayer.activeMid = null;
            audioPlayer.el = null;
            syncVoiceRowUI(mid);
        });
        au.play().catch(function () {});
        syncVoiceRowUI(mid);
    }

    function cycleVoiceSpeed(mid) {
        if (!mid) return;
        Core.haptic('tap');
        var cur = audioPlayer.speedByMid[mid] || 1;
        var idx = VOICE_SPEEDS.indexOf(cur);
        var next = VOICE_SPEEDS[(idx + 1) % VOICE_SPEEDS.length];
        audioPlayer.speedByMid[mid] = next;
        if (audioPlayer.activeMid === mid && audioPlayer.el) {
            audioPlayer.el.playbackRate = next;
        }
        syncVoiceRowUI(mid);
    }

    if (messagesEl) {
        messagesEl.addEventListener('click', function (e) {
            if (suppressClick) { e.preventDefault(); e.stopPropagation(); return; }
            if (selectedMsgIds.length > 0) {
                var selRow = msgElFrom(e.target);
                if (selRow) {
                    var smid = selRow.getAttribute('data-mid');
                    if (smid && chatMsgIndex[smid]) {
                        e.preventDefault();
                        e.stopPropagation();
                        Core.haptic('tap');
                        toggleMsgSelection(smid);
                        return;
                    }
                }
            }
            var basicPhoto = e.target && e.target.closest ? e.target.closest('[data-basic-photo]') : null;
            if (basicPhoto) {
                e.stopPropagation();
                showToast(t('chat.photoDisabledBasic'), 'error');
                return;
            }
            var basicVoice = e.target && e.target.closest ? e.target.closest('[data-basic-voice]') : null;
            if (basicVoice) {
                e.stopPropagation();
                showToast(t('chat.voiceDisabledBasic'), 'error');
                return;
            }
            var callBackEl = e.target && e.target.closest ? e.target.closest('[data-call-back]') : null;
            if (callBackEl) {
                e.stopPropagation();
                Core.haptic('tap');
                if (isBasicMode()) {
                    showToast(t('call.basicDisabled'), 'error');
                    return;
                }
                var cbType = callBackEl.getAttribute('data-call-type') === 'video' ? 'video' : 'audio';
                if (activeChatUid && window.HamjaCall && typeof window.HamjaCall.startCall === 'function') {
                    window.HamjaCall.startCall(activeChatUid, friendProfiles[activeChatUid] || UserCache.peek(activeChatUid) || {}, { type: cbType });
                }
                return;
            }
            var retryBtn = e.target && e.target.closest ? e.target.closest('[data-retry-mid]') : null;
            if (retryBtn) {
                e.stopPropagation();
                retryMessageUpload(retryBtn.getAttribute('data-retry-mid'));
                return;
            }
            var voicePlayBtn = e.target && e.target.closest ? e.target.closest('[data-voice-play]') : null;
            if (voicePlayBtn) {
                e.stopPropagation();
                toggleVoicePlayback(voicePlayBtn.getAttribute('data-voice-play'));
                return;
            }
            var voiceSpdBtn = e.target && e.target.closest ? e.target.closest('[data-voice-speed]') : null;
            if (voiceSpdBtn) {
                e.stopPropagation();
                cycleVoiceSpeed(voiceSpdBtn.getAttribute('data-voice-speed'));
                return;
            }
            var voiceBarsEl = e.target && e.target.closest ? e.target.closest('[data-voice-bars]') : null;
            if (voiceBarsEl) {
                e.stopPropagation();
                var rect = voiceBarsEl.getBoundingClientRect();
                var ratio = rect.width ? Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) : 0;
                toggleVoicePlayback(voiceBarsEl.getAttribute('data-voice-bars'), ratio);
                return;
            }
            var viewOnceCard = e.target && e.target.closest ? e.target.closest('[data-viewonce-mid]') : null;
            if (viewOnceCard) {
                e.stopPropagation();
                openViewOnceMessage(viewOnceCard.getAttribute('data-viewonce-mid'));
                return;
            }
            var photoBox = e.target && e.target.closest ? e.target.closest('.sc-msg-photo-box') : null;
            if (photoBox) {
                if (isBasicMode()) { showToast(t('chat.photoDisabledBasic'), 'error'); return; }
                var wrapEl = msgElFrom(photoBox);
                var msgObj = wrapEl ? chatMsgIndex[wrapEl.getAttribute('data-mid')] : null;
                if (msgObj && !msgObj.deleted && !msgObj.viewOnce && !msgObj._pending && !msgObj._uploadError && (msgObj.imageUrl || msgObj.thumbUrl)) {
                    openPhotoViewer(msgObj.imageUrl || msgObj.thumbUrl, msgObj.caption || msgObj.text || '');
                    return;
                }
            }
            var q = e.target && e.target.closest ? e.target.closest('.sc-chat-reply-quote') : null;
            if (q && q.getAttribute('data-jump')) jumpToMessage(q.getAttribute('data-jump'));
        });
    }

    // View Once Media Controller (WhatsApp-style)
    function syncVoVoiceModalUI() {
        var orb = $('scVoVoiceOrb');
        var ico = $('scVoVoicePlayIcon');
        var timeEl = $('scVoVoiceTime');
        var barsEl = $('scVoVoiceBars');
        var spdEl = $('scVoVoiceSpeedBtn');
        var isPlaying = !!(voVoiceState.audio && !voVoiceState.audio.paused);
        voVoiceState.playing = isPlaying;
        if (orb) orb.classList.toggle('playing', isPlaying);
        if (ico) ico.className = 'fas ' + (isPlaying ? 'fa-pause' : 'fa-play');
        var dur = voVoiceState.duration || 0;
        if (voVoiceState.audio && isFinite(voVoiceState.audio.duration) && voVoiceState.audio.duration > 0) {
            dur = voVoiceState.audio.duration;
        }
        var cur = (voVoiceState.audio && isFinite(voVoiceState.audio.currentTime)) ? voVoiceState.audio.currentTime : 0;
        if (barsEl && barsEl.children.length) {
            var ratio = dur > 0 ? Math.min(1, Math.max(0, cur / dur)) : 0;
            var playedCnt = Math.round(ratio * barsEl.children.length);
            for (var i = 0; i < barsEl.children.length; i++) {
                barsEl.children[i].classList.toggle('played', i < playedCnt);
            }
        }
        if (timeEl) {
            timeEl.textContent = fmtAudioTime((isPlaying || cur > 0) ? cur : dur);
        }
        if (spdEl) {
            spdEl.textContent = (VOICE_SPEEDS[voVoiceState.speedIdx] || 1) + 'x';
        }
    }

    function openViewOnceVoiceModal(m) {
        if (!m || !m.audioUrl) return;
        var modal = $('scViewOnceVoiceModal');
        if (!modal) return;
        closeViewOnceVoiceModal(true);
        stopAllVoicePlayback();
        markMsgViewedOnce(m);

        voVoiceState.open = true;
        voVoiceState.mid = m.id;
        voVoiceState.cid = activeChatId || '';
        voVoiceState.duration = Math.max(1, Number(m.duration || 1));
        voVoiceState.speedIdx = 0;
        voVoiceState.bars = voiceWaveformHeights(m.id, 24);

        var senderEl = $('scVoVoiceSender');
        if (senderEl) senderEl.textContent = activeFriendName || t('app.friendFallback');
        var barsEl = $('scVoVoiceBars');
        if (barsEl) {
            barsEl.innerHTML = voVoiceState.bars.map(function (h) {
                return '<span class="sc-voice-bar" style="height:' + h + '%;"></span>';
            }).join('');
        }

        var au = new Audio(m.audioUrl);
        voVoiceState.audio = au;
        au.playbackRate = VOICE_SPEEDS[voVoiceState.speedIdx] || 1;
        au.addEventListener('timeupdate', syncVoVoiceModalUI);
        au.addEventListener('play', syncVoVoiceModalUI);
        au.addEventListener('pause', syncVoVoiceModalUI);
        au.addEventListener('ended', function () {
            syncVoVoiceModalUI();
            if (voVoiceState.autoCloseTimer) clearTimeout(voVoiceState.autoCloseTimer);
            voVoiceState.autoCloseTimer = setTimeout(function () {
                closeViewOnceVoiceModal();
            }, 450);
        });
        au.addEventListener('error', function () {
            showToast(t('chat.voiceUploadFailed'), 'error');
            closeViewOnceVoiceModal();
        });

        setNativeSecureScreen(true);
        modal.classList.add('show');
        modal.setAttribute('aria-hidden', 'false');
        syncVoVoiceModalUI();
        au.play().catch(function () {});
    }

    function closeViewOnceVoiceModal(skipRender) {
        if (voVoiceState.autoCloseTimer) {
            clearTimeout(voVoiceState.autoCloseTimer);
            voVoiceState.autoCloseTimer = null;
        }
        var wasOpen = voVoiceState.open;
        if (voVoiceState.audio) {
            try { voVoiceState.audio.pause(); } catch (e) {}
            try { voVoiceState.audio.removeAttribute('src'); voVoiceState.audio.load(); } catch (e) {}
            voVoiceState.audio = null;
        }
        voVoiceState.open = false;
        voVoiceState.mid = null;
        voVoiceState.cid = '';
        voVoiceState.playing = false;
        var modal = $('scViewOnceVoiceModal');
        if (modal) {
            modal.classList.remove('show');
            modal.setAttribute('aria-hidden', 'true');
        }
        if (!viewerState.open) setNativeSecureScreen(false);
        if (wasOpen && !skipRender && activeChatId) {
            renderMessages({ force: false, skipScroll: true });
        }
    }

    if ($('scVoVoiceClose')) $('scVoVoiceClose').addEventListener('click', function () { closeViewOnceVoiceModal(); });
    if ($('scVoVoicePlayBtn')) {
        $('scVoVoicePlayBtn').addEventListener('click', function () {
            if (!voVoiceState.audio) return;
            Core.haptic('tap');
            if (voVoiceState.audio.paused) {
                voVoiceState.audio.play().catch(function () {});
            } else {
                voVoiceState.audio.pause();
            }
        });
    }
    if ($('scVoVoiceSpeedBtn')) {
        $('scVoVoiceSpeedBtn').addEventListener('click', function () {
            Core.haptic('tap');
            voVoiceState.speedIdx = (voVoiceState.speedIdx + 1) % VOICE_SPEEDS.length;
            if (voVoiceState.audio) {
                voVoiceState.audio.playbackRate = VOICE_SPEEDS[voVoiceState.speedIdx] || 1;
            }
            syncVoVoiceModalUI();
        });
    }

    function openViewOnceMessage(mid) {
        var m = mid ? chatMsgIndex[mid] : null;
        if (!m || m.deleted || m._pending || m._uploading || m._uploadError) return;
        Core.haptic('tap');
        var isVoice = (m.type === 'audio' || m.type === 'voice' || !!m.audioUrl);
        if (currentUser && m.from === currentUser.uid) {
            showToast(isVoice ? t('chat.viewOnceSenderVoiceBlock') : t('chat.viewOnceSenderPhotoBlock'));
            return;
        }
        if (isMsgViewedOnce(m)) {
            showToast(t('chat.viewOnceAlreadyOpened'));
            return;
        }
        if (isVoice) {
            if (isBasicMode()) { showToast(t('chat.voiceDisabledBasic'), 'error'); return; }
            if (!m.audioUrl) return;
            openViewOnceVoiceModal(m);
            return;
        }
        if (isBasicMode()) { showToast(t('chat.photoDisabledBasic'), 'error'); return; }
        var src = m.imageUrl || m.thumbUrl || '';
        if (!src) return;
        markMsgViewedOnce(m);
        openPhotoViewer(src, m.caption || m.text || '', { viewOnce: true, mid: m.id });
    }

    // Fullscreen Photo Viewer (Pinch-to-Zoom, Pan, Swipe-Down to Close, Download)
    function applyViewerTransform() {
        var img = $('scPhotoViewerImg');
        if (!img) return;
        img.style.transform = 'translate3d(' + viewerState.tx.toFixed(1) + 'px, ' + viewerState.ty.toFixed(1) + 'px, 0) scale(' + viewerState.scale.toFixed(3) + ')';
    }
    function openPhotoViewer(url, caption, opts) {
        var v = $('scPhotoViewer'), img = $('scPhotoViewerImg'), cap = $('scPhotoViewerCaption');
        if (!v || !img || !url) return;
        var isVo = !!(opts && opts.viewOnce);
        viewerState.open = true;
        viewerState.viewOnce = isVo;
        viewerState.mid = (opts && opts.mid) || null;
        viewerState.imageUrl = url;
        viewerState.caption = caption || '';
        viewerState.scale = 1;
        viewerState.tx = 0;
        viewerState.ty = 0;
        v.classList.toggle('is-view-once', isVo);
        if (isVo) setNativeSecureScreen(true);
        img.src = url;
        applyViewerTransform();
        v.style.background = '';
        if (cap) {
            cap.textContent = caption || '';
            cap.classList.toggle('show', !!caption);
        }
        v.classList.add('show');
    }
    function closePhotoViewer() {
        var v = $('scPhotoViewer'), img = $('scPhotoViewerImg');
        if (!v) return;
        var wasVo = !!viewerState.viewOnce;
        viewerState.open = false;
        viewerState.viewOnce = false;
        viewerState.mid = null;
        viewerState.imageUrl = '';
        viewerState.scale = 1;
        viewerState.tx = 0;
        viewerState.ty = 0;
        v.classList.remove('show', 'is-view-once');
        v.style.background = '';
        if (img) img.removeAttribute('src');
        if (!voVoiceState.open) setNativeSecureScreen(false);
        if (wasVo && activeChatId) {
            renderMessages({ force: false, skipScroll: true });
        }
    }
    function downloadViewerPhoto() {
        if (viewerState.viewOnce) return;
        var url = viewerState.imageUrl;
        if (!url) return;
        Core.haptic('tap');
        var b = getAndroidBridge();
        if (b && typeof b.downloadChatImage === 'function') {
            b.downloadChatImage(url);
            return;
        }
        showToast(t('chat.photoDownloading'));
        fetch(url).then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.blob();
        }).then(function (blob) {
            var a = document.createElement('a');
            var objUrl = URL.createObjectURL(blob);
            a.href = objUrl;
            a.download = 'hamja-edu-' + Date.now() + '.jpg';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(function () { URL.revokeObjectURL(objUrl); }, 2000);
            showToast(t('chat.photoDownloaded'), 'success');
        }).catch(function () {
            window.open(url, '_blank');
        });
    }
    if ($('scPhotoViewerClose')) $('scPhotoViewerClose').addEventListener('click', closePhotoViewer);
    if ($('scPhotoViewerDownload')) $('scPhotoViewerDownload').addEventListener('click', downloadViewerPhoto);
    if ($('scPhotoViewer')) {
        $('scPhotoViewer').addEventListener('contextmenu', function (e) {
            if (viewerState.viewOnce) e.preventDefault();
        });
    }

    var viewerStage = $('scPhotoViewerStage');
    if (viewerStage) {
        function touchDist(t1, t2) {
            var dx = t1.clientX - t2.clientX;
            var dy = t1.clientY - t2.clientY;
            return Math.sqrt(dx * dx + dy * dy);
        }
        viewerStage.addEventListener('touchstart', function (e) {
            if (!viewerState.open) return;
            viewerStage.classList.add('dragging');
            if (e.touches.length === 2) {
                viewerState.dragMode = 'pinch';
                viewerState.pinchDist = touchDist(e.touches[0], e.touches[1]);
                viewerState.pinchScale = viewerState.scale;
            } else if (e.touches.length === 1) {
                var now = Date.now();
                if (now - viewerState.lastTap < 280) {
                    viewerState.lastTap = 0;
                    viewerStage.classList.remove('dragging');
                    if (viewerState.scale > 1.05) {
                        viewerState.scale = 1;
                        viewerState.tx = 0;
                        viewerState.ty = 0;
                    } else {
                        viewerState.scale = 2.2;
                    }
                    applyViewerTransform();
                    return;
                }
                viewerState.lastTap = now;
                viewerState.dragMode = viewerState.scale > 1.02 ? 'pan' : 'dismiss';
                viewerState.startX = e.touches[0].clientX;
                viewerState.startY = e.touches[0].clientY;
                viewerState.baseTx = viewerState.tx;
                viewerState.baseTy = viewerState.ty;
            }
        }, { passive: true });

        viewerStage.addEventListener('touchmove', function (e) {
            if (!viewerState.open) return;
            if (e.touches.length === 2 && viewerState.pinchDist > 0) {
                var d = touchDist(e.touches[0], e.touches[1]);
                viewerState.scale = Math.min(4, Math.max(1, viewerState.pinchScale * (d / viewerState.pinchDist)));
                if (viewerState.scale <= 1.02) { viewerState.tx = 0; viewerState.ty = 0; }
                applyViewerTransform();
            } else if (e.touches.length === 1 && viewerState.dragMode === 'pan') {
                viewerState.tx = viewerState.baseTx + (e.touches[0].clientX - viewerState.startX);
                viewerState.ty = viewerState.baseTy + (e.touches[0].clientY - viewerState.startY);
                applyViewerTransform();
            } else if (e.touches.length === 1 && viewerState.dragMode === 'dismiss') {
                var dy = e.touches[0].clientY - viewerState.startY;
                var dx = e.touches[0].clientX - viewerState.startX;
                if (Math.abs(dy) > 8) {
                    viewerState.ty = dy;
                    viewerState.tx = dx * 0.25;
                    var alpha = Math.max(0.25, 0.96 - Math.min(0.7, Math.abs(dy) / 360));
                    $('scPhotoViewer').style.background = 'rgba(6, 10, 20, ' + alpha.toFixed(2) + ')';
                    applyViewerTransform();
                }
            }
        }, { passive: true });

        var endViewerTouch = function () {
            viewerStage.classList.remove('dragging');
            if (viewerState.dragMode === 'dismiss') {
                if (Math.abs(viewerState.ty) > 95) {
                    closePhotoViewer();
                    return;
                }
                viewerState.tx = 0;
                viewerState.ty = 0;
                $('scPhotoViewer').style.background = '';
                applyViewerTransform();
            } else if (viewerState.scale <= 1.02) {
                viewerState.scale = 1;
                viewerState.tx = 0;
                viewerState.ty = 0;
                applyViewerTransform();
            }
            viewerState.dragMode = '';
        };
        viewerStage.addEventListener('touchend', endViewerTouch, { passive: true });
        viewerStage.addEventListener('touchcancel', endViewerTouch, { passive: true });
    }

    // Bubble Mode Buttons & Standalone Theme Button / Data Mode Badge
    if ($('scBubbleLoginBtn')) {
        $('scBubbleLoginBtn').addEventListener('click', function () {
            Core.haptic('tap');
            var b = getAndroidBridge();
            if (b && typeof b.openMainApp === 'function') {
                b.openMainApp(bubbleChatIdParam || '');
            } else {
                window.location.href = 'study-timer.html';
            }
        });
    }
    if ($('scBubbleOpenAppBtn')) {
        $('scBubbleOpenAppBtn').addEventListener('click', function () {
            Core.haptic('tap');
            dismissNativeChatNotification(activeChatId);
            var b = getAndroidBridge();
            if (b && typeof b.openMainApp === 'function') {
                b.openMainApp(activeChatId || bubbleChatIdParam || '');
            } else {
                window.location.href = activeChatUid ? ('chat.html?chat=' + encodeURIComponent(activeChatUid)) : 'chat.html';
            }
        });
    }
    if ($('scBubbleCloseBtn')) {
        $('scBubbleCloseBtn').addEventListener('click', function () {
            Core.haptic('tap');
            dismissNativeChatNotification(activeChatId);
            var b = getAndroidBridge();
            if (b && typeof b.closeBubble === 'function') {
                b.closeBubble();
            }
            try { window.close(); } catch (e) {}
        });
    }

    if (!isEmbedded) {
        Core.applyAppearance();
        if ($('scChatThemeToggle')) {
            $('scChatThemeToggle').addEventListener('click', function () {
                Core.haptic('tap');
                var curDark = document.documentElement.getAttribute('data-theme') === 'dark';
                var res = Core.applyAppearance(curDark ? 'light' : 'dark');
                showToast(res.isDark ? t('settings.toastDark') : t('settings.toastLight'));
            });
        }
        if ($('scDataModeBadge')) {
            $('scDataModeBadge').addEventListener('click', function () {
                Core.haptic('tap');
                window.location.href = 'study-timer.html#profile';
            });
        }
    }
    if ($('scChatListRefreshBtn')) {
        $('scChatListRefreshBtn').addEventListener('click', function () {
            if (!currentUser) return;
            Core.haptic('tap');
            var ico = $('scChatListRefreshBtn').querySelector('i');
            if (ico) ico.classList.add('fa-spin');
            Promise.all([
                Promise.resolve(isEmbedded ? null : loadFriendData()),
                Promise.resolve(loadChatMetas())
            ]).then(function () {
                if (ico) ico.classList.remove('fa-spin');
                refreshVisibleTimestamps();
                showToast(t('chat.listRefreshed'));
            }).catch(function () {
                if (ico) ico.classList.remove('fa-spin');
            });
        });
    }

    if (DataPolicy && typeof DataPolicy.onChange === 'function') {
        DataPolicy.onChange(function () {
            updateDataModeUi();
            if (!currentUser) return;
            if (isBasicMode()) {
                clearQueuedPhotos(true);
                stopVoiceRecording(true, '');
                closeVoicePreview(true);
                stopAllVoicePlayback();
                closePhotoViewer();
            }
            if (!isEmbedded) loadFriendData();
            loadChatMetas();
            startRelTimeTimers();
            if (activeChatId && activeChatUid) {
                attachActiveChatMsgListener(activeChatId, activeChatUid);
            }
            renderChatFriendList();
            updateChatHeader();
            if (activeChatId) renderMessages({ force: true, preserveBottom: true });
        });
    }

    window.addEventListener('online', function () {
        updateOfflineBanner();
        if (currentUser && Core && typeof Core.syncServerClock === 'function') {
            Core.syncServerClock(currentUser.uid, true).then(function () {
                refreshVisibleTimestamps();
            }).catch(function () {});
        }
        flushOutbox();
    });
    window.addEventListener('offline', function () {
        updateOfflineBanner();
    });

    // Bilingual live re-render hook
    function handleLanguageChanged() {
        if (!isEmbedded && AuthUI && typeof AuthUI.refreshLabels === 'function') AuthUI.refreshLabels();
        updateDataModeUi();
        updateOfflineBanner();
        renderChatFriendList();
        updateChatHeader();
        updatePinnedBar();
        updateComposerState();
        updateTypingPreview();
        renderPhotoPreviewBar();
        if (selectedMsgIds.length > 0) updateSelectionActionBar();
        if (voiceRec.active && $('scVoiceSlideHint')) {
            $('scVoiceSlideHint').textContent = voiceRec.cancelling ? t('chat.voiceReleaseCancel') : t('chat.voiceSlideCancel');
        }
        if (voicePrev.active) syncVoicePreviewUI();
        initReactionPopupUI();
        if (activeChatId) renderMessages({ force: false, preserveBottom: true });
    }
    if (!isEmbedded) {
        window.onLanguageChanged = handleLanguageChanged;
    }

    updateDataModeUi();
    initReactionPopupUI();

    window.HamjaChat = {
        onUserAuthenticated: function (u) {
            if (!u) return;
            currentUser = u;
            updateDataModeUi();
            updateOfflineBanner();
            if (!hydrateChatListFromCache()) {
                renderChatListSkeleton();
            }
            startRelTimeTimers();
            loadChatMetas();
            flushOutbox();
            try {
                var params = new URLSearchParams(location.search);
                var qUid = params.get('chat');
                if (qUid) urlChatUid = qUid;
            } catch (e) {}
        },
        onUserLoggedOut: function () {
            resetAllChatSessionState();
        },
        setProfile: function (p) {
            userProfile = p || {};
            if (DataPolicy && typeof DataPolicy.syncFromProfile === 'function') {
                DataPolicy.syncFromProfile(userProfile);
            }
            updateDataModeUi();
            renderChatFriendList();
            updateChatHeader();
        },
        setFriends: function (list, profilesMap) {
            friends = Array.isArray(list) ? list.slice() : [];
            friendProfiles = Object.assign({}, friendProfiles, profilesMap || {});
            saveChatListCache(false);
            renderChatFriendList();
            updateChatHeader();
            tryOpenUrlChat();
        },
        onTabShown: function (extraUid) {
            syncChatViewportHeight();
            if (extraUid) {
                openChat(extraUid);
                return;
            }
            if (isEmbedded) {
                document.body.classList.toggle('sc-chat-thread-open', !!activeChatUid);
            }
            if (!hydrateChatListFromCache() && !friends.length) {
                renderChatListSkeleton();
            } else {
                renderChatFriendList();
            }
            refreshVisibleTimestamps();
            flushOutbox();
            if (activeChatId && isAtBottom()) {
                scrollMessagesToBottom(false);
            }
        },
        preload: function (uid, friendUids) {
            return preloadChats(uid, friendUids);
        },
        handleBack: handleChatBack,
        onLanguageChanged: handleLanguageChanged
    };

    // Clear active chat / recording activity / conserve Basic Mode sockets on tab visibility loss or page hide
    function stopChatRecordingOnLeave() {
        setNativeActiveChat('');
        if (voiceRec.active || voiceRec.starting) stopVoiceRecording(true, '');
        clearVoiceRecordingActivity();
    }
    window.addEventListener('pagehide', stopChatRecordingOnLeave);
    window.addEventListener('beforeunload', stopChatRecordingOnLeave);
    document.addEventListener('visibilitychange', function () {
        if (document.hidden) {
            stopChatRecordingOnLeave();
            stopAllVoicePlayback();
            if (isBasicMode()) {
                detachActiveChatMsgListener();
            }
        } else {
            if (currentUser) {
                if (Core && typeof Core.syncServerClock === 'function') {
                    Core.syncServerClock(currentUser.uid, false).then(function () {
                        refreshVisibleTimestamps();
                    }).catch(function () {});
                }
                flushOutbox();
                refreshVisibleTimestamps();
                if (activeChatUid) setNativeActiveChat(activeChatUid);
                if (isBasicMode() && activeChatId && activeChatUid && !chatMsgUnsub) {
                    attachActiveChatMsgListener(activeChatId, activeChatUid);
                }
            }
        }
    });
})();
