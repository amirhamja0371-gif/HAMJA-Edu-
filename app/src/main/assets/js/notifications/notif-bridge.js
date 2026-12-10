(function (global) {
    'use strict';

    var Core = global.HamjaCore;
    var db = Core.db;
    var FV = Core.FV;
    var $ = Core.$;
    var scStore = Core.scStore;

    var VAPID_KEY = 'BI299IO59z0DM9Tibu2tX8xn1X35ezxzJysfrUCtZGV7ZacFhtCTSaAUknMD9EWES5j7UJijjnnVWHrMpJLKw2Q';
    var PREFS_KEY = 'sc_notif_prefs_v2';
    var TOKEN_KEY = 'sc_current_fcm_token';

    var DEFAULT_PREFS = {
        chat: true,
        reminder: true,
        reminderTime: '20:00',
        friend: true,
        friendRequest: true,
        feed: true,
        streak: true,
        timer: true,
        sound: true,
        vibrate: true,
        dndEnabled: false,
        dndStart: '23:00',
        dndEnd: '06:00'
    };

    var currentUid = null;
    var pendingFcmToken = '';
    var webMessaging = null;
    var swRegistration = null;
    var isWebPushInitialized = false;

    function tr(key, params) {
        return typeof global.t === 'function' ? global.t(key, params) : key;
    }

    function isAndroidMode() {
        return !!(global.AndroidBridge && typeof global.AndroidBridge.getFcmToken === 'function');
    }

    function getTokenDocId(token) {
        if (!token) return '';
        var safe = String(token).replace(/[^a-zA-Z0-9_-]/g, '_');
        return 'token_' + (safe.length > 40 ? safe.slice(-40) : safe);
    }

    function getPrefs() {
        var saved = scStore.getJSON(PREFS_KEY, {});
        var legacyStudy = scStore.get('sc_notif_study', null);
        var legacyChat = scStore.get('sc_notif_chat', null);
        var legacyTimer = scStore.get('sc_notif_timer', null);
        var merged = Object.assign({}, DEFAULT_PREFS, saved || {});
        if (saved.friend === undefined && legacyStudy !== null) merged.friend = legacyStudy === '1';
        if (saved.friendRequest === undefined) merged.friendRequest = true;
        if (saved.chat === undefined && legacyChat !== null) merged.chat = legacyChat === '1';
        if (saved.timer === undefined && legacyTimer !== null) merged.timer = legacyTimer === '1';
        return merged;
    }

    function syncPrefsToCloud(uid, prefs) {
        var targetUid = uid || currentUid || (Core.auth && Core.auth.currentUser && Core.auth.currentUser.uid);
        if (!targetUid) return Promise.resolve();
        prefs = prefs || getPrefs();
        var lang = (global.HamjaI18n && global.HamjaI18n.getResolvedLang)
            ? global.HamjaI18n.getResolvedLang()
            : 'bn';
        return db.collection('users').doc(targetUid).set({
            notifPrefs: {
                chat: prefs.chat !== false,
                friend: prefs.friend !== false,
                friendRequest: prefs.friendRequest !== false,
                feed: prefs.feed !== false,
                timer: prefs.timer !== false,
                reminder: prefs.reminder !== false,
                streak: prefs.streak !== false,
                sound: prefs.sound !== false,
                vibrate: prefs.vibrate !== false,
                reminderTime: prefs.reminderTime || '20:00',
                dndEnabled: !!prefs.dndEnabled,
                dndStart: prefs.dndStart || '23:00',
                dndEnd: prefs.dndEnd || '06:00'
            },
            resolvedLanguage: lang,
            notifPrefsUpdatedAt: Date.now()
        }, { merge: true }).catch(function () {});
    }

    function savePrefs(partial) {
        var next = Object.assign({}, getPrefs(), partial || {});
        scStore.setJSON(PREFS_KEY, next);
        scStore.set('sc_notif_study', next.friend ? '1' : '0');
        scStore.set('sc_notif_chat', next.chat ? '1' : '0');
        scStore.set('sc_notif_timer', next.timer ? '1' : '0');
        syncAllToNative(next);
        syncPrefsToCloud(currentUid, next);
        return next;
    }

    function syncAllToNative(prefs) {
        prefs = prefs || getPrefs();
        try {
            if (global.AndroidBridge && typeof global.AndroidBridge.syncNotificationPrefs === 'function') {
                global.AndroidBridge.syncNotificationPrefs(JSON.stringify(prefs));
            }
            if (global.AndroidBridge && typeof global.AndroidBridge.scheduleDailyReminder === 'function') {
                var parts = String(prefs.reminderTime || '20:00').split(':');
                var h = parseInt(parts[0], 10);
                var m = parseInt(parts[1], 10);
                if (isNaN(h) || h < 0 || h > 23) h = 20;
                if (isNaN(m) || m < 0 || m > 59) m = 0;
                global.AndroidBridge.scheduleDailyReminder(!!prefs.reminder, h, m);
            }
        } catch (e) {}
    }

    // =========================================================================
    // Web Push (FCM Compat in Browser / PWA)
    // =========================================================================

    function initWebPush() {
        if (isWebPushInitialized) return Promise.resolve(webMessaging);
        if (isAndroidMode()) {
            isWebPushInitialized = true;
            return Promise.resolve(null);
        }

        if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('Notification' in window)) {
            console.log('[NotifBridge] Web Push not supported in this environment');
            isWebPushInitialized = true;
            return Promise.resolve(null);
        }

        if (!global.firebase || typeof global.firebase.messaging !== 'function') {
            console.warn('[NotifBridge] firebase.messaging is not loaded');
            isWebPushInitialized = true;
            return Promise.resolve(null);
        }

        try {
            webMessaging = global.firebase.messaging();

            // Register service worker
            return navigator.serviceWorker.register('./firebase-messaging-sw.js').then(function (reg) {
                swRegistration = reg;
                console.log('[NotifBridge] FCM Service Worker registered with scope:', reg.scope);

                // Foreground message receiver
                webMessaging.onMessage(function (payload) {
                    console.log('[NotifBridge] Foreground push received:', payload);
                    onForegroundPushReceived(payload);
                });

                isWebPushInitialized = true;
                return webMessaging;
            }).catch(function (err) {
                console.warn('[NotifBridge] Service worker registration error:', err);
                isWebPushInitialized = true;
                return webMessaging;
            });
        } catch (err) {
            console.warn('[NotifBridge] initWebPush error:', err);
            isWebPushInitialized = true;
            return Promise.resolve(null);
        }
    }

    function onForegroundPushReceived(payload) {
        try {
            var data = (payload && payload.data) || {};
            var notif = (payload && payload.notification) || {};
            var type = data.type || '';

            // Handle incoming WebRTC audio call
            if (type === 'call' || type === 'incoming_call' || type === 'call_cancel') {
                if (global.HamjaCall && typeof global.HamjaCall.handlePushSignal === 'function') {
                    global.HamjaCall.handlePushSignal(data);
                }
                return;
            }

            // Respect user notification preferences
            var prefs = getPrefs();
            if (type === 'chat_message' && prefs.chat === false) return;
            if ((type === 'friend_request' || type === 'friend_accept') && prefs.friendRequest === false) return;
            if ((type === 'friend_timer_started' || type === 'friend_timer_complete') && prefs.friend === false) return;
            if ((type === 'feed_reaction' || type === 'feed_nudge') && prefs.feed === false) return;
            if (type === 'timer_complete' && prefs.timer === false) return;
            if (prefs.dndEnabled) return;

            // Check if active chat conversation is currently open
            if (type === 'chat_message') {
                var currentChatId = (global.HamjaChat && global.HamjaChat.currentChatId) || '';
                var senderUid = data.fromUid || data.senderUid || '';
                if (currentChatId && (currentChatId === data.chatId || (senderUid && currentChatId.indexOf(senderUid) !== -1))) {
                    // Chat is currently open and visible: play gentle sound if enabled, don't toast
                    if (prefs.sound !== false && typeof Core.haptic === 'function') {
                        Core.haptic('tap');
                    }
                    return;
                }
            }

            var title = notif.title || data.title || '';
            var body = notif.body || data.body || data.messagePreview || data.text || '';
            var msg = title && body ? (title + ' — ' + body) : (title || body || '');

            if (!msg) return;

            // Play sound if enabled
            if (prefs.sound !== false) {
                try {
                    var audio = new Audio('https://assets.mixkit.co/active_storage/sfx/2869/2869-preview.mp3');
                    audio.volume = 0.5;
                    audio.play().catch(function () {});
                } catch (e) {}
            }

            Core.showToast(msg, 'success');
        } catch (e) {
            console.error('[NotifBridge] onForegroundPushReceived error:', e);
        }
    }

    // =========================================================================
    // Token Management
    // =========================================================================

    function getFcmToken() {
        if (isAndroidMode()) {
            try {
                return global.AndroidBridge.getFcmToken() || '';
            } catch (e) {}
        }
        return scStore.get(TOKEN_KEY, '') || '';
    }

    function syncFcmToken(uid) {
        var targetUid = uid || currentUid || (Core.auth && Core.auth.currentUser && Core.auth.currentUser.uid);
        if (!targetUid) return Promise.resolve('');
        currentUid = targetUid;

        if (isAndroidMode()) {
            var token = getFcmToken();
            if (token) {
                return persistTokenToFirestore(targetUid, token, 'android');
            } else if (global.AndroidBridge && typeof global.AndroidBridge.refreshFcmToken === 'function') {
                global.AndroidBridge.refreshFcmToken();
            }
            return Promise.resolve(token);
        }

        // Web / PWA flow
        return initWebPush().then(function (messaging) {
            if (!messaging || typeof Notification === 'undefined' || Notification.permission !== 'granted') {
                return '';
            }
            var options = { vapidKey: VAPID_KEY };
            if (swRegistration) options.serviceWorkerRegistration = swRegistration;

            return messaging.getToken(options).then(function (currentToken) {
                if (currentToken) {
                    scStore.set(TOKEN_KEY, currentToken);
                    return persistTokenToFirestore(targetUid, currentToken, 'web').then(function () {
                        return currentToken;
                    });
                } else {
                    console.log('[NotifBridge] No registration token available');
                    return '';
                }
            }).catch(function (err) {
                console.warn('[NotifBridge] Error retrieving FCM token:', err);
                return '';
            });
        });
    }

    function persistTokenToFirestore(uid, token, platform) {
        if (!uid || !token) return Promise.resolve();
        var now = Date.now();
        var tokenDocId = getTokenDocId(token);
        platform = platform || (isAndroidMode() ? 'android' : 'web');

        // 1. Array in user doc (legacy & multi-device compatibility)
        var userDocUpdate = db.collection('users').doc(uid).set({
            fcmTokens: FV.arrayUnion(token),
            fcmTokenUpdatedAt: now
        }, { merge: true }).catch(function (err) {
            console.warn('[NotifBridge] User doc token update failed:', err && err.message);
        });

        // 2. Dedicated subcollection document with device metadata
        var subcolUpdate = db.collection('users').doc(uid).collection('fcmTokens').doc(tokenDocId).set({
            token: token,
            platform: platform,
            updatedAt: now,
            userAgent: (typeof navigator !== 'undefined' && navigator.userAgent) || ''
        }, { merge: true }).catch(function (err) {
            console.warn('[NotifBridge] Subcollection token update failed:', err && err.message);
        });

        return Promise.all([userDocUpdate, subcolUpdate]);
    }

    function removeFcmTokenFromCloud(uid) {
        var targetUid = uid || currentUid || (Core.auth && Core.auth.currentUser && Core.auth.currentUser.uid);
        var token = getFcmToken();
        if (!targetUid || !token) {
            scStore.set(TOKEN_KEY, '');
            return Promise.resolve();
        }

        var tokenDocId = getTokenDocId(token);

        var p1 = db.collection('users').doc(targetUid).update({
            fcmTokens: FV.arrayRemove(token)
        }).catch(function () {});

        var p2 = db.collection('users').doc(targetUid).collection('fcmTokens').doc(tokenDocId).delete().catch(function () {});

        scStore.set(TOKEN_KEY, '');

        var timeoutPromise = new Promise(function (resolve) { setTimeout(resolve, 1500); });
        return Promise.race([Promise.all([p1, p2]), timeoutPromise]);
    }

    // =========================================================================
    // Server Sender Dispatch (POST /notify and POST /api/send-push)
    // =========================================================================

    function dispatchPush(type, payload) {
        if (!type) return Promise.resolve({ skipped: true });
        if (!Core.isWorkerConfigured || !Core.isWorkerConfigured()) {
            return Promise.resolve({ skipped: true, reason: 'worker-unconfigured' });
        }
        var url = Core.getWorkerUrl() + '/notify';
        if (global.HamjaDataPolicy && !global.HamjaDataPolicy.canRequest(url, 'push')) {
            return Promise.resolve({ skipped: true, reason: 'data-policy-blocked' });
        }
        var user = Core.auth && Core.auth.currentUser;
        if (!user) return Promise.resolve({ skipped: true, reason: 'unauthenticated' });

        return user.getIdToken().then(function (idToken) {
            var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            var timerId = controller ? setTimeout(function () { try { controller.abort(); } catch (e) {} }, 10000) : null;
            return fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + idToken
                },
                body: JSON.stringify(Object.assign({ type: type }, payload || {})),
                signal: controller ? controller.signal : undefined
            }).then(function (resp) {
                if (timerId) clearTimeout(timerId);
                if (!resp.ok) return { ok: false, status: resp.status };
                return resp.json().catch(function () { return { ok: true }; });
            }).catch(function (err) {
                if (timerId) clearTimeout(timerId);
                try { console.warn('[NotifBridge] dispatchPush network error:', err && err.message); } catch (e) {}
                return { ok: false };
            });
        }).catch(function () {
            return { ok: false };
        });
    }

    // Token updated callback (called from AndroidBridge or web worker)
    global.onFcmTokenUpdated = function (token) {
        if (!token) return;
        var targetUid = currentUid || (Core.auth && Core.auth.currentUser && Core.auth.currentUser.uid) || '';
        if (!targetUid) {
            pendingFcmToken = token;
            return;
        }
        currentUid = targetUid;
        pendingFcmToken = '';
        persistTokenToFirestore(targetUid, token, isAndroidMode() ? 'android' : 'web');
    };

    // Foreground in-app push alert receiver (called by MainActivity when app is active)
    global.onInAppPushNotification = function (payloadJson) {
        try {
            var p = typeof payloadJson === 'string' ? JSON.parse(payloadJson) : (payloadJson || {});
            onForegroundPushReceived({ data: p });
        } catch (e) {}
    };

    // =========================================================================
    // UI Helpers & Status Banner
    // =========================================================================

    function updateNotifStatusBanner() {
        var box = $('scNotifStatus');
        if (!box) return;

        if (isAndroidMode()) {
            var ok = global.AndroidBridge.hasNotificationPermission();
            if (ok) {
                var batOk = typeof global.AndroidBridge.isBatteryOptimizationIgnored === 'function'
                    ? global.AndroidBridge.isBatteryOptimizationIgnored()
                    : true;
                if (batOk) {
                    box.className = 'sc-notif-status on';
                    box.innerHTML = '<i class="fas fa-circle-check"></i><span>' + Core.escapeHtml(tr('notif.bannerReady')) + '</span>';
                } else {
                    box.className = 'sc-notif-status off';
                    box.innerHTML = '<i class="fas fa-battery-half"></i><span>' + Core.escapeHtml(tr('notif.bannerBattery')) + '</span>' +
                        '<button type="button" id="scNotifQuickFixBtn">' + Core.escapeHtml(tr('notif.fixBtn')) + '</button>';
                    var b1 = $('scNotifQuickFixBtn');
                    if (b1) b1.addEventListener('click', openReliabilityModal);
                }
            } else {
                box.className = 'sc-notif-status denied';
                box.innerHTML = '<i class="fas fa-bell-slash"></i><span>' + Core.escapeHtml(tr('notif.bannerDenied')) + '</span>' +
                    '<button type="button" id="scNotifQuickGrantBtn">' + Core.escapeHtml(tr('notif.enableBtn')) + '</button>';
                var b2 = $('scNotifQuickGrantBtn');
                if (b2) b2.addEventListener('click', requestPermissionWithExplainer);
            }
            return;
        }

        // Web mode status banner
        if (typeof Notification === 'undefined') {
            box.className = 'sc-notif-status off';
            box.innerHTML = '<i class="fas fa-circle-info"></i><span>' + Core.escapeHtml(tr('notif.bannerWeb')) + '</span>';
            return;
        }

        if (Notification.permission === 'granted') {
            box.className = 'sc-notif-status on';
            box.innerHTML = '<i class="fas fa-circle-check"></i><span>' + Core.escapeHtml(tr('notif.bannerReady')) + ' (Web Push)</span>';
        } else if (Notification.permission === 'denied') {
            box.className = 'sc-notif-status denied';
            box.innerHTML = '<i class="fas fa-bell-slash"></i><span>' + Core.escapeHtml(tr('notif.bannerDenied')) + '</span>' +
                '<button type="button" id="scNotifQuickGrantBtn">' + Core.escapeHtml(tr('notif.enableBtn')) + '</button>';
            var bWebDenied = $('scNotifQuickGrantBtn');
            if (bWebDenied) bWebDenied.addEventListener('click', requestPermissionWithExplainer);
        } else {
            box.className = 'sc-notif-status off';
            box.innerHTML = '<i class="fas fa-bell"></i><span>' + Core.escapeHtml(tr('notif.bannerWeb')) + '</span>' +
                '<button type="button" id="scNotifQuickGrantBtn">' + Core.escapeHtml(tr('notif.enableBtn')) + '</button>';
            var bWebDefault = $('scNotifQuickGrantBtn');
            if (bWebDefault) bWebDefault.addEventListener('click', requestPermissionWithExplainer);
        }
    }

    function requestPermissionWithExplainer() {
        Core.haptic('tap');
        if (isAndroidMode()) {
            if (typeof global.AndroidBridge.hasNotificationPermission === 'function' &&
                global.AndroidBridge.hasNotificationPermission()) {
                Core.showToast(tr('notif.permAlready'), 'success');
                updateNotifStatusBanner();
                return;
            }
            if ($('scPermModal') && typeof global.openModal === 'function') {
                global.openModal('scPermModal');
            } else if (typeof global.AndroidBridge.requestNotificationPermission === 'function') {
                global.AndroidBridge.requestNotificationPermission();
            }
            return;
        }

        // Web Browser / PWA Permission Request
        if (typeof Notification === 'undefined') {
            Core.showToast('এই ব্রাউজারে নোটিফিকেশন সমর্থিত নয়', 'error');
            return;
        }

        if (Notification.permission === 'granted') {
            Core.showToast(tr('notif.permAlready'), 'success');
            syncFcmToken(currentUid);
            updateNotifStatusBanner();
            return;
        }

        if (Notification.permission === 'denied') {
            Core.showToast('ব্রাউজারের সেটিংস থেকে নোটিফিকেশন অনুমতি চালু করুন', 'error');
            return;
        }

        Notification.requestPermission().then(function (permission) {
            updateNotifStatusBanner();
            if (permission === 'granted') {
                Core.showToast(tr('notif.permGranted'), 'success');
                syncFcmToken(currentUid);
            } else {
                Core.showToast(tr('notif.permDenied'), 'error');
            }
        }).catch(function (err) {
            console.warn('[NotifBridge] requestPermission error:', err);
        });
    }

    function openReliabilityModal() {
        Core.haptic('tap');
        var guideEl = $('scOemGuideText');
        if (guideEl) {
            var mfr = (global.AndroidBridge && typeof global.AndroidBridge.getDeviceManufacturer === 'function')
                ? global.AndroidBridge.getDeviceManufacturer() : '';
            var msg = tr('notif.oemDefault');
            if (mfr.indexOf('xiaomi') !== -1 || mfr.indexOf('redmi') !== -1 || mfr.indexOf('poco') !== -1) {
                msg = tr('notif.oemXiaomi');
            } else if (mfr.indexOf('oppo') !== -1 || mfr.indexOf('realme') !== -1 || mfr.indexOf('oneplus') !== -1) {
                msg = tr('notif.oemOppo');
            } else if (mfr.indexOf('vivo') !== -1 || mfr.indexOf('iqoo') !== -1) {
                msg = tr('notif.oemVivo');
            } else if (mfr.indexOf('samsung') !== -1) {
                msg = tr('notif.oemSamsung');
            }
            guideEl.textContent = msg;
        }
        if ($('scReliabilityModal') && typeof global.openModal === 'function') {
            global.openModal('scReliabilityModal');
        }
    }

    function formatDiagTime(ts) {
        if (!ts || ts <= 0) return (global.I18n && global.I18n.getLang() === 'en' ? 'None' : 'নেই');
        try {
            var d = new Date(ts);
            var h = d.getHours(), m = d.getMinutes(), s = d.getSeconds();
            var hh = h < 10 ? '0' + h : h, mm = m < 10 ? '0' + m : m, ss = s < 10 ? '0' + s : s;
            return hh + ':' + mm + ':' + ss;
        } catch (e) {
            return String(ts);
        }
    }

    function openDiagnosticsModal() {
        Core.haptic('tap');
        var list = $('scDiagBody');
        if (!list) return;
        var isBn = !global.I18n || global.I18n.getLang() !== 'en';

        if (isAndroidMode()) {
            try {
                var d = JSON.parse(global.AndroidBridge.getNotificationDiagnostics());
                var workerOk = !!(Core.isWorkerConfigured && Core.isWorkerConfigured());
                var tokenText = d.hasFcmToken ? ('...' + (d.fcmTokenPreview || '')) : (isBn ? 'নাই' : 'None');
                var uidText = d.currentUid ? (d.currentUid.length > 8 ? d.currentUid.slice(0, 8) + '…' : d.currentUid) : (isBn ? 'লগইন নেই' : 'No user');
                var chatChannelText = (d.chatChannelImportance || 'HIGH') + ' (সাউন্ড: ' + (d.chatChannelSound ? 'চালু' : 'সাইলেন্ট') + ')';
                var bubbleChannelText = (d.bubblesChannelImportance || 'HIGH') + ' (সাউন্ড: ' + (d.bubblesChannelSound ? 'চালু' : 'সাইলেন্ট') + ')';
                if (!isBn) {
                    chatChannelText = (d.chatChannelImportance || 'HIGH') + ' (Sound: ' + (d.chatChannelSound ? 'On' : 'Silent') + ')';
                    bubbleChannelText = (d.bubblesChannelImportance || 'HIGH') + ' (Sound: ' + (d.bubblesChannelSound ? 'On' : 'Silent') + ')';
                }
                var lastRecv = (d.lastPushReceivedTs > 0)
                    ? (formatDiagTime(d.lastPushReceivedTs) + ' [' + (d.lastPushReceivedType || 'push') + ']')
                    : (isBn ? 'আসেনি' : 'None');
                var lastDisp = (d.lastPushDisplayedTs > 0)
                    ? (formatDiagTime(d.lastPushDisplayedTs) + ' [' + (d.lastPushDisplayedType || 'notif') + ']')
                    : (isBn ? 'দেখানো হয়নি' : 'None');
                var fgText = (d.isMainActivityForeground || d.isAppForeground)
                    ? (isBn ? 'Foreground (সামনে)' : 'Foreground')
                    : (isBn ? 'Background (পেছনে/বন্ধ)' : 'Background/Closed');

                list.innerHTML =
                    diagRow(tr('notif.diagPerm'), d.hasPermission ? tr('notif.diagOn') : tr('notif.diagOff')) +
                    diagRow(tr('notif.diagChannels'), chatChannelText) +
                    diagRow(tr('notif.diagBubbles'), (d.areBubblesAllowed ? '✅ ' : '⚠️ ') + bubbleChannelText) +
                    diagRow(tr('notif.diagFcm'), tokenText + ' | UID: ' + uidText) +
                    diagRow(tr('notif.diagBattery'), d.batteryUnrestricted ? tr('notif.diagUnrestricted') : tr('notif.diagRestricted')) +
                    diagRow(tr('notif.diagChatHeads'), d.chatHeadsEnabled ? (isBn ? '✅ অ্যাপে চালু' : '✅ Enabled') : (isBn ? '❌ বন্ধ' : '❌ Disabled')) +
                    diagRow(tr('notif.diagLastPushRecv'), lastRecv) +
                    diagRow(tr('notif.diagLastPushDisp'), lastDisp) +
                    diagRow(tr('notif.diagForeground'), fgText) +
                    diagRow(tr('notif.diagWorker'), workerOk ? tr('notif.diagWorkerOk') : tr('notif.diagWorkerMissing')) +
                    diagRow(tr('notif.diagDevice'), Core.escapeHtml(d.manufacturer || 'Android') + ' (API ' + (d.sdkInt || '') + ')');
            } catch (e) {
                list.innerHTML = '<div class="sc-privacy-box">' + Core.escapeHtml(tr('notif.diagErr')) + '</div>';
            }
        } else {
            // Web Push diagnostics
            var webPerm = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
            var hasSw = 'serviceWorker' in navigator ? (navigator.serviceWorker.controller ? 'Active ✅' : 'Registered ⏳') : 'Unsupported ❌';
            var currentToken = getFcmToken();
            var tokenPreview = currentToken ? ('...' + currentToken.slice(-12)) : (isBn ? 'নাই' : 'None');
            var uidVal = currentUid || (Core.auth && Core.auth.currentUser && Core.auth.currentUser.uid) || (isBn ? 'লগইন নেই' : 'No user');
            var workerStatus = (Core.isWorkerConfigured && Core.isWorkerConfigured()) ? 'Configured ✅' : 'Unconfigured ⚠️';

            list.innerHTML =
                diagRow('ব্রাউজার অনুমতি', webPerm === 'granted' ? 'চালু (Granted) ✅' : (webPerm === 'denied' ? 'ব্লক (Denied) ❌' : 'জিজ্ঞাসা বাকি (Default)')) +
                diagRow('Service Worker', hasSw) +
                diagRow('FCM Web Token', tokenPreview + ' (UID: ' + uidVal.slice(0, 8) + '…)') +
                diagRow('WebPush VAPID', 'Configured (BI299IO...) ✅') +
                diagRow('Worker API', workerStatus) +
                diagRow('ব্রাউজার প্ল্যাটফর্ম', navigator.userAgent.slice(0, 32) + '…');
        }

        if ($('scNotifDiagModal') && typeof global.openModal === 'function') {
            global.openModal('scNotifDiagModal');
        }
    }

    function diagRow(label, val) {
        return '<div class="sc-privacy-box" style="display:flex;justify-content:space-between;align-items:center;gap:10px;">' +
            '<span style="font-weight:700;font-size:.86rem;">' + Core.escapeHtml(label) + '</span>' +
            '<span style="font-size:.83rem;font-weight:600;color:var(--primary);">' + val + '</span></div>';
    }

    global.onNotificationPermissionResult = function (granted) {
        updateNotifStatusBanner();
        if (granted) {
            Core.showToast(tr('notif.permGranted'), 'success');
            if (currentUid) syncFcmToken(currentUid);
            if (global.AndroidBridge &&
                typeof global.AndroidBridge.isBatteryOptimizationIgnored === 'function' &&
                !global.AndroidBridge.isBatteryOptimizationIgnored() &&
                scStore.get('sc_battery_guide_seen', '0') !== '1') {
                scStore.set('sc_battery_guide_seen', '1');
                setTimeout(openReliabilityModal, 500);
            }
        } else {
            Core.showToast(tr('notif.permDenied'), 'error');
        }
    };

    function maybePromptOnboarding(uid) {
        currentUid = uid;
        syncAllToNative();
        syncFcmToken(uid);
        syncPrefsToCloud(uid);
        updateNotifStatusBanner();

        if (!isAndroidMode()) {
            if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
                if (scStore.get('sc_web_perm_prompted_' + uid, '0') !== '1') {
                    scStore.set('sc_web_perm_prompted_' + uid, '1');
                    setTimeout(function () {
                        requestPermissionWithExplainer();
                    }, 1200);
                }
            }
            return;
        }

        var hasPerm = typeof global.AndroidBridge.hasNotificationPermission === 'function'
            ? global.AndroidBridge.hasNotificationPermission() : true;

        if (!hasPerm && scStore.get('sc_perm_prompted_' + uid, '0') !== '1') {
            scStore.set('sc_perm_prompted_' + uid, '1');
            setTimeout(function () {
                requestPermissionWithExplainer();
            }, 900);
        }
    }

    function triggerTestPush() {
        Core.haptic('tap');
        var user = Core.auth && Core.auth.currentUser;
        if (!user) {
            Core.showToast('টেস্ট পুশ পাঠাতে আগে লগইন করুন', 'error');
            return;
        }

        if (Core.isWorkerConfigured && Core.isWorkerConfigured()) {
            Core.showToast(tr('notif.testWorkerSending'));
            dispatchPush('test', {}).then(function (res) {
                if (res && res.ok) {
                    Core.showToast(tr('notif.testWorkerOk') + ' (Sent: ' + (res.sent || 1) + ')', 'success');
                } else if (global.AndroidBridge && typeof global.AndroidBridge.sendTestNotification === 'function') {
                    global.AndroidBridge.sendTestNotification();
                    Core.showToast(tr('notif.testSent'), 'success');
                } else {
                    Core.showToast('পুশ রিকোয়েস্ট সম্পন্ন হয়েছে', 'success');
                }
            });
            return;
        }

        if (global.AndroidBridge && typeof global.AndroidBridge.sendTestNotification === 'function') {
            global.AndroidBridge.sendTestNotification();
            Core.showToast(tr('notif.testWorkerFallback'), 'success');
        } else {
            Core.showToast(tr('notif.testWebOk'), 'success');
        }
    }

    function wireModalButtons() {
        var grantNow = $('scPermGrantNow');
        if (grantNow) {
            grantNow.addEventListener('click', function () {
                if (typeof global.closeModal === 'function') global.closeModal('scPermModal');
                if (isAndroidMode() && typeof global.AndroidBridge.requestNotificationPermission === 'function') {
                    global.AndroidBridge.requestNotificationPermission();
                } else {
                    requestPermissionWithExplainer();
                }
            });
        }
        var batBtn = $('scOpenBatterySettingsBtn');
        if (batBtn) {
            batBtn.addEventListener('click', function () {
                if (global.AndroidBridge && typeof global.AndroidBridge.openBatteryOptimizationSettings === 'function') {
                    global.AndroidBridge.openBatteryOptimizationSettings();
                }
            });
        }
        var oemBtn = $('scOpenOemAutoStartBtn');
        if (oemBtn) {
            oemBtn.addEventListener('click', function () {
                if (global.AndroidBridge && typeof global.AndroidBridge.openOemAutoStartSettings === 'function') {
                    global.AndroidBridge.openOemAutoStartSettings();
                }
            });
        }
        var testBtn = $('scSendTestNotifBtn');
        if (testBtn) {
            testBtn.addEventListener('click', triggerTestPush);
        }
        var testDiagBtn = $('scDiagTestBtn');
        if (testDiagBtn) {
            testDiagBtn.addEventListener('click', triggerTestPush);
        }
        var delayTestBtn = $('scDiagDelayTestBtn');
        if (delayTestBtn) {
            delayTestBtn.addEventListener('click', function () {
                Core.haptic('tap');
                if (global.AndroidBridge && typeof global.AndroidBridge.scheduleDelayedNotification === 'function') {
                    global.AndroidBridge.scheduleDelayedNotification(10);
                } else {
                    Core.showToast(tr('notif.testWebOk'), 'info');
                }
            });
        }
        var bubbleTestBtn = $('scDiagBubbleTestBtn');
        if (bubbleTestBtn) {
            bubbleTestBtn.addEventListener('click', function () {
                Core.haptic('tap');
                if (global.AndroidBridge && typeof global.AndroidBridge.testChatBubble === 'function') {
                    global.AndroidBridge.testChatBubble();
                } else {
                    Core.showToast('Bubble test requires Android APK', 'info');
                }
            });
        }
    }

    wireModalButtons();

    try {
        if (Core.auth && typeof Core.auth.onAuthStateChanged === 'function') {
            Core.auth.onAuthStateChanged(function (user) {
                if (user && user.uid) {
                    currentUid = user.uid;
                    syncFcmToken(user.uid);
                    if (pendingFcmToken) {
                        onFcmTokenUpdated(pendingFcmToken);
                    }
                } else {
                    currentUid = null;
                }
            });
        }

        global.addEventListener('online', function () {
            var uid = currentUid || (Core.auth && Core.auth.currentUser && Core.auth.currentUser.uid);
            if (uid) syncFcmToken(uid);
        });

        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', function () {
                if (!document.hidden) {
                    updateNotifStatusBanner();
                    var uid = currentUid || (Core.auth && Core.auth.currentUser && Core.auth.currentUser.uid);
                    if (uid) syncFcmToken(uid);
                }
            });
        }

        // Listen for service worker navigation messages from notification clicks
        if ('serviceWorker' in navigator) {
            navigator.serviceWorker.addEventListener('message', function (event) {
                if (event.data && event.data.type === 'HAMJA_PUSH_NAVIGATE') {
                    var pushData = event.data.data || {};
                    if (pushData.chatId && global.location.pathname.indexOf('chat.html') !== -1) {
                        if (global.HamjaChat && typeof global.HamjaChat.openChatDirectly === 'function') {
                            global.HamjaChat.openChatDirectly(pushData.chatId);
                        }
                    }
                }
            });
        }
    } catch (e) {}

    // Eagerly initialize Web Push in background if supported
    setTimeout(function () {
        initWebPush();
    }, 500);

    global.HamjaNotif = {
        VAPID_KEY: VAPID_KEY,
        getPrefs: getPrefs,
        savePrefs: savePrefs,
        syncAllToNative: syncAllToNative,
        syncPrefsToCloud: syncPrefsToCloud,
        getFcmToken: getFcmToken,
        syncFcmToken: syncFcmToken,
        removeFcmTokenFromCloud: removeFcmTokenFromCloud,
        dispatchPush: dispatchPush,
        updateNotifStatusBanner: updateNotifStatusBanner,
        requestPermissionWithExplainer: requestPermissionWithExplainer,
        openReliabilityModal: openReliabilityModal,
        openDiagnosticsModal: openDiagnosticsModal,
        maybePromptOnboarding: maybePromptOnboarding,
        triggerTestPush: triggerTestPush,
        initWebPush: initWebPush
    };
})(window);
