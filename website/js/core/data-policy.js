(function (global) {
    'use strict';

    var MODE_NORMAL = 'normal';
    var MODE_BASIC = 'basic';
    var STORAGE_KEY = 'hamja_data_mode';
    var PROMPT_DISMISS_KEY = 'hamja_basic_prompt_dismissed_at';
    var PROMPT_COOLDOWN_MS = 24 * 60 * 60 * 1000;

    var FEATURE_FLAGS = {
        normal: {
            photos: true,
            voice: true,
            calls: true,
            animatedEmoji: true,
            profilePhotos: true,
            studyMusic: true,
            typingIndicator: true,
            realtimeFeed: true,
            realtimeChatList: true,
            realtimeLiveStatus: true,
            realtimeFriendEvents: true,
            heavyAnimations: true,
            pageSize: 25,
            relTimeTickMs: 30000,
            heartbeatMs: 45000
        },
        basic: {
            photos: false,
            voice: false,
            calls: false,
            animatedEmoji: false,
            profilePhotos: false,
            studyMusic: false,
            typingIndicator: false,
            realtimeFeed: false,
            realtimeChatList: false,
            realtimeLiveStatus: false,
            realtimeFriendEvents: false,
            heavyAnimations: false,
            pageSize: 15,
            relTimeTickMs: 60000,
            heartbeatMs: 180000
        }
    };

    var ALLOW_LIST = {
        normal: {
            auth: true,
            firestore: true,
            push: true,
            media_image: true,
            media_audio: true,
            emoji_anim: true,
            call_turn: true,
            music_stream: true,
            avatar_remote: true
        },
        basic: {
            auth: true,
            firestore: true,
            push: true,
            media_image: false,
            media_audio: false,
            emoji_anim: false,
            call_turn: false,
            music_stream: false,
            avatar_remote: false
        }
    };

    // Future zero-rating / sponsored data integration structure (inactive by default).
    // IMPORTANT: Actual zero-rating requires telecom operator partnership and server/proxy whitelisting.
    var sponsoredConfig = {
        enabled: false,
        operatorId: '',
        proxyHost: '',
        zeroRatedHosts: [],
        note: 'Inactive. Zero-rating requires telecom operator agreement and server-side whitelisting.'
    };

    var listeners = [];
    var bannerDismissedSession = false;

    function normalizeMode(mode) {
        return mode === MODE_BASIC ? MODE_BASIC : MODE_NORMAL;
    }

    function readStoredMode() {
        try {
            if (global.HamjaCore && global.HamjaCore.scStore) {
                var v = global.HamjaCore.scStore.get(STORAGE_KEY, '');
                if (v === MODE_BASIC || v === MODE_NORMAL) return v;
            } else if (typeof localStorage !== 'undefined') {
                var lv = localStorage.getItem(STORAGE_KEY);
                if (lv === MODE_BASIC || lv === MODE_NORMAL) return lv;
            }
        } catch (e) {}
        return '';
    }

    function writeStoredMode(mode) {
        var clean = normalizeMode(mode);
        try {
            if (global.HamjaCore && global.HamjaCore.scStore) {
                global.HamjaCore.scStore.set(STORAGE_KEY, clean);
            } else if (typeof localStorage !== 'undefined') {
                localStorage.setItem(STORAGE_KEY, clean);
            }
        } catch (e) {}
    }

    var currentMode = normalizeMode(readStoredMode() || MODE_NORMAL);

    function tr(key, fallback) {
        if (typeof global.t === 'function') {
            var res = global.t(key);
            if (res && res !== key) return res;
        }
        return fallback || key;
    }

    function getMode() {
        return currentMode;
    }

    function isBasic() {
        return currentMode === MODE_BASIC;
    }

    function isFeatureEnabled(flagKey) {
        var set = FEATURE_FLAGS[currentMode] || FEATURE_FLAGS.normal;
        return !!set[flagKey];
    }

    function getFlag(flagKey) {
        var set = FEATURE_FLAGS[currentMode] || FEATURE_FLAGS.normal;
        return set[flagKey];
    }

    function inferCategoryFromUrl(url) {
        var u = String(url || '').toLowerCase();
        if (!u) return 'unknown';
        if (u.indexOf('fonts.gstatic.com/s/e/notoemoji') !== -1) return 'emoji_anim';
        if (u.indexOf('cloudinary.com') !== -1) {
            return (u.indexOf('/video/upload') !== -1 || /\.(mp3|m4a|ogg|webm|wav|aac)(\?|$)/.test(u))
                ? 'media_audio'
                : 'media_image';
        }
        if (u.indexOf('mp3tourl.com') !== -1 || /\.(mp3|m4a|ogg)(\?|$)/.test(u)) return 'music_stream';
        if (u.indexOf('/ice-servers') !== -1) return 'call_turn';
        if (u.indexOf('/notify') !== -1 || u.indexOf('workers.dev') !== -1) return 'push';
        if (u.indexOf('firestore.googleapis.com') !== -1 || u.indexOf('identitytoolkit.googleapis.com') !== -1 || u.indexOf('securetoken.googleapis.com') !== -1) {
            return 'firestore';
        }
        return 'unknown';
    }

    function canRequest(url, category) {
        if (currentMode !== MODE_BASIC) return true;
        var cat = category || inferCategoryFromUrl(url);
        var rules = ALLOW_LIST.basic;
        if (Object.prototype.hasOwnProperty.call(rules, cat)) {
            return !!rules[cat];
        }
        return true;
    }

    function guardedFetch(url, options, category) {
        if (!canRequest(url, category)) {
            return Promise.reject(new Error('Blocked by Basic Mode data policy'));
        }
        return fetch(url, options);
    }

    function applyModeDom() {
        if (typeof document === 'undefined' || !document.documentElement) return;
        document.documentElement.setAttribute('data-data-mode', currentMode);
        var badge = document.getElementById('scDataModeBadge');
        if (badge) {
            badge.style.display = currentMode === MODE_BASIC ? 'inline-flex' : 'none';
            var lbl = badge.querySelector('.sc-data-badge-text');
            if (lbl) lbl.textContent = tr('dataMode.badgeShort', 'Basic');
            badge.setAttribute('title', tr('dataMode.basicTitle', 'Basic Mode'));
        }
        var slowBanner = document.getElementById('scSlowNetBanner');
        if (slowBanner && currentMode === MODE_BASIC) {
            slowBanner.style.display = 'none';
        }
    }

    function syncCloudMode(mode) {
        try {
            var Core = global.HamjaCore;
            if (Core && Core.auth && Core.auth.currentUser && Core.db) {
                Core.db.collection('users').doc(Core.auth.currentUser.uid).set({
                    dataMode: normalizeMode(mode)
                }, { merge: true }).catch(function () {});
            }
        } catch (e) {}
    }

    function notifyListeners(mode, prev) {
        for (var i = 0; i < listeners.length; i++) {
            try { listeners[i](mode, prev); } catch (e) {}
        }
    }

    function setMode(mode, opts) {
        opts = opts || {};
        var next = normalizeMode(mode);
        var prev = currentMode;
        currentMode = next;
        writeStoredMode(next);
        applyModeDom();
        if (opts.persistCloud !== false) {
            syncCloudMode(next);
        }
        if (prev !== next || opts.forceNotify) {
            notifyListeners(next, prev);
        }
        return next;
    }

    function syncFromProfile(profile) {
        if (!profile || (profile.dataMode !== MODE_BASIC && profile.dataMode !== MODE_NORMAL)) {
            return currentMode;
        }
        var stored = readStoredMode();
        if (!stored) {
            return setMode(profile.dataMode, { persistCloud: false, silent: true });
        }
        return currentMode;
    }

    function onChange(fn) {
        if (typeof fn === 'function' && listeners.indexOf(fn) === -1) {
            listeners.push(fn);
        }
        return function () {
            var idx = listeners.indexOf(fn);
            if (idx !== -1) listeners.splice(idx, 1);
        };
    }

    function isSlowConnection() {
        try {
            var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
            if (!conn) return false;
            if (conn.saveData === true) return true;
            var eff = String(conn.effectiveType || '').toLowerCase();
            return eff === '2g' || eff === 'slow-2g';
        } catch (e) {
            return false;
        }
    }

    function readDismissedAt() {
        try {
            var raw = (global.HamjaCore && global.HamjaCore.scStore)
                ? global.HamjaCore.scStore.get(PROMPT_DISMISS_KEY, '0')
                : localStorage.getItem(PROMPT_DISMISS_KEY);
            return Number(raw || 0) || 0;
        } catch (e) {
            return 0;
        }
    }

    function writeDismissedAt(ts) {
        try {
            if (global.HamjaCore && global.HamjaCore.scStore) {
                global.HamjaCore.scStore.set(PROMPT_DISMISS_KEY, String(ts));
            } else if (typeof localStorage !== 'undefined') {
                localStorage.setItem(PROMPT_DISMISS_KEY, String(ts));
            }
        } catch (e) {}
    }

    function maybeShowSlowNetworkBanner() {
        if (typeof document === 'undefined') return;
        var host = document.getElementById('scSlowNetBannerHost');
        if (!host) return;
        if (currentMode === MODE_BASIC || bannerDismissedSession || !isSlowConnection()) {
            host.innerHTML = '';
            return;
        }
        var lastDismiss = readDismissedAt();
        if (lastDismiss && (Date.now() - lastDismiss) < PROMPT_COOLDOWN_MS) {
            return;
        }

        host.innerHTML =
            '<div class="sc-slow-net-banner" id="scSlowNetBanner" role="region">' +
                '<div class="sc-slow-net-ico"><i class="fas fa-gauge-simple"></i></div>' +
                '<div class="sc-slow-net-body">' +
                    '<div class="sc-slow-net-text" id="scSlowNetText"></div>' +
                    '<div class="sc-slow-net-actions">' +
                        '<button type="button" class="sc-btn sm" id="scSlowNetEnableBtn"></button>' +
                        '<button type="button" class="sc-btn ghost sm" id="scSlowNetDismissBtn"></button>' +
                    '</div>' +
                '</div>' +
            '</div>';

        var txt = document.getElementById('scSlowNetText');
        var enBtn = document.getElementById('scSlowNetEnableBtn');
        var disBtn = document.getElementById('scSlowNetDismissBtn');
        if (txt) txt.textContent = tr('dataMode.slowNetPrompt', 'নেটওয়ার্ক ধীর বা Data Saver চালু। কম ডাটা ব্যবহারে Basic Mode চালু করতে পারেন।');
        if (enBtn) {
            enBtn.textContent = tr('dataMode.enableBasicBtn', 'Basic Mode চালু করুন');
            enBtn.addEventListener('click', function () {
                setMode(MODE_BASIC, { persistCloud: true });
                host.innerHTML = '';
                if (global.HamjaCore && global.HamjaCore.showToast) {
                    global.HamjaCore.showToast(tr('dataMode.toastBasicOn', 'Basic Mode চালু হয়েছে — কম ডাটা মোড'), 'success');
                }
            });
        }
        if (disBtn) {
            disBtn.textContent = tr('dataMode.dismissBtn', 'পরে');
            disBtn.addEventListener('click', function () {
                bannerDismissedSession = true;
                writeDismissedAt(Date.now());
                host.innerHTML = '';
            });
        }
    }

    function bindConnectionWatcher() {
        try {
            var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
            if (conn && typeof conn.addEventListener === 'function') {
                conn.addEventListener('change', maybeShowSlowNetworkBanner);
            }
        } catch (e) {}
    }

    applyModeDom();
    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', function () {
                applyModeDom();
                maybeShowSlowNetworkBanner();
                bindConnectionWatcher();
            });
        } else {
            applyModeDom();
            maybeShowSlowNetworkBanner();
            bindConnectionWatcher();
        }
    }

    var api = {
        MODE_NORMAL: MODE_NORMAL,
        MODE_BASIC: MODE_BASIC,
        FEATURE_FLAGS: FEATURE_FLAGS,
        ALLOW_LIST: ALLOW_LIST,
        sponsoredNetwork: false,
        sponsoredConfig: sponsoredConfig,
        getMode: getMode,
        isBasic: isBasic,
        setMode: setMode,
        syncFromProfile: syncFromProfile,
        isFeatureEnabled: isFeatureEnabled,
        getFlag: getFlag,
        canRequest: canRequest,
        guardedFetch: guardedFetch,
        isSlowConnection: isSlowConnection,
        maybeShowSlowNetworkBanner: maybeShowSlowNetworkBanner,
        applyModeDom: applyModeDom,
        onChange: onChange
    };

    global.HamjaDataPolicy = api;
    if (global.HamjaCore) {
        global.HamjaCore.DataPolicy = api;
    }
})(typeof window !== 'undefined' ? window : global);
