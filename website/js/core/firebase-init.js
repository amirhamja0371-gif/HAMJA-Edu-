(function (global) {
    'use strict';

    var firebaseConfig = {
        apiKey: "AIzaSyDOB-P5X884YsPBRUw4lwiE-Lce_8RNp_w",
        authDomain: "guidebookbd.firebaseapp.com",
        projectId: "guidebookbd",
        storageBucket: "guidebookbd.appspot.com",
        messagingSenderId: "219371774452",
        appId: "1:219371774452:web:1ce0bc2501e5fccc0b99a1"
    };

    if (!firebase.apps.length) {
        firebase.initializeApp(firebaseConfig);
    }

    var auth = firebase.auth();
    var db = firebase.firestore();
    var FV = firebase.firestore.FieldValue;

    try {
        db.enablePersistence({ synchronizeTabs: true }).catch(function (err) {
            if (err && err.code !== 'failed-precondition' && err.code !== 'unimplemented') {
                console.warn('Firestore persistence warning:', err);
            }
        });
    } catch (e) {
        console.warn('Persistence init error:', e);
    }

    // Public Cloudflare Worker endpoint for free closed-app FCM HTTP v1 push notifications.
    // Replace YOUR-SUBDOMAIN after deploying /cloudflare-worker/worker.js (zero secrets stored here).
    var DEFAULT_WORKER_BASE_URL = 'https://hamja-edu-push.YOUR-SUBDOMAIN.workers.dev';

    var serverClockOffsetMs = 0;

    function getWorkerUrl() {
        var override = '';
        try {
            override = (scStore && scStore.get ? scStore.get('sc_worker_url', '') : '') || '';
        } catch (e) {}
        return String(override || DEFAULT_WORKER_BASE_URL).replace(/\/+$/, '');
    }

    function isWorkerConfigured() {
        var u = getWorkerUrl();
        return /^https:\/\/.+/.test(u) && u.indexOf('YOUR-SUBDOMAIN') === -1 && u.indexOf('example.com') === -1;
    }

    function getMessageTime(val) {
        if (val === null || val === undefined || val === '') return 0;
        if (typeof val === 'number') {
            if (!isFinite(val) || val <= 0) return 0;
            return val < 1000000000000 ? Math.round(val * 1000) : Math.round(val);
        }
        if (typeof val === 'object') {
            if (typeof val.toMillis === 'function') {
                try {
                    var ms = val.toMillis();
                    return (typeof ms === 'number' && isFinite(ms)) ? Math.round(ms) : 0;
                } catch (e) { return 0; }
            }
            if (val instanceof Date) {
                var dms = val.getTime();
                return isFinite(dms) ? Math.round(dms) : 0;
            }
            var sec = (typeof val.seconds === 'number') ? val.seconds
                : (typeof val._seconds === 'number' ? val._seconds : null);
            if (sec !== null && isFinite(sec)) {
                var nano = Number(val.nanoseconds || val._nanoseconds || 0) || 0;
                return Math.round(sec * 1000 + nano / 1000000);
            }
            var candidates = [val.ts, val.createdAt, val.sentAt, val.serverTime, val._localTs, val._optimisticTs];
            for (var i = 0; i < candidates.length; i++) {
                if (candidates[i] !== undefined && candidates[i] !== null && candidates[i] !== val) {
                    var parsed = getMessageTime(candidates[i]);
                    if (parsed > 0) return parsed;
                }
            }
            return 0;
        }
        if (typeof val === 'string') {
            var trimmed = val.trim();
            if (!trimmed) return 0;
            if (/^\d+(\.\d+)?$/.test(trimmed)) {
                return getMessageTime(Number(trimmed));
            }
            var isoMs = Date.parse(trimmed);
            return isFinite(isoMs) && isoMs > 0 ? Math.round(isoMs) : 0;
        }
        return 0;
    }

    function observeServerTimestamp(serverVal) {
        var ms = getMessageTime(serverVal);
        if (!ms) return;
        var offset = ms - Date.now();
        if (Math.abs(offset) < 24 * 3600 * 1000) {
            serverClockOffsetMs = serverClockOffsetMs
                ? Math.round(serverClockOffsetMs * 0.6 + offset * 0.4)
                : offset;
        }
    }

    function serverNowMs() {
        return Date.now() + serverClockOffsetMs;
    }

    function syncServerClock(uid) {
        if (!uid) return Promise.resolve(serverClockOffsetMs);
        var ref = db.collection('users').doc(uid);
        var t0 = Date.now();
        return ref.set({ _clockPing: FV.serverTimestamp() }, { merge: true }).then(function () {
            return ref.get({ source: 'server' });
        }).then(function (snap) {
            var t1 = Date.now();
            var data = snap.exists ? snap.data() : null;
            if (data && data._clockPing) {
                var srvMs = getMessageTime(data._clockPing);
                if (srvMs > 0) {
                    var rttHalf = Math.round((t1 - t0) / 2);
                    var estimatedServer = srvMs + rttHalf;
                    var offset = estimatedServer - t1;
                    if (Math.abs(offset) < 24 * 3600 * 1000) {
                        serverClockOffsetMs = offset;
                    }
                }
            }
            return serverClockOffsetMs;
        }).catch(function () {
            return serverClockOffsetMs;
        });
    }

    function $(id) {
        return document.getElementById(id);
    }

    function pad(n) {
        return String(n).padStart(2, '0');
    }

    function escapeHtml(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return {
                '&': '&amp;',
                '<': '&lt;',
                '>': '&gt;',
                '"': '&quot;',
                "'": '&#39;'
            }[c];
        });
    }

    var BN_DIGITS = {
        '0': '০', '1': '১', '2': '২', '3': '৩', '4': '৪',
        '5': '৫', '6': '৬', '7': '৭', '8': '৮', '9': '৯'
    };

    function toBnDigits(str) {
        return String(str).replace(/[0-9]/g, function (d) {
            return BN_DIGITS[d] || d;
        });
    }

    function dhakaDateKey(dInput) {
        if (global.HamjaI18n && global.HamjaI18n.dhakaDateKey) {
            return global.HamjaI18n.dhakaDateKey(dInput);
        }
        var d = dInput ? new Date(dInput) : new Date();
        try {
            var parts = new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Asia/Dhaka',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit'
            }).format(d);
            if (/^\d{4}-\d{2}-\d{2}$/.test(parts)) return parts;
        } catch (e) {}
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    }

    function todayKey() {
        return dhakaDateKey(Date.now());
    }

    function dateKey(d) {
        return dhakaDateKey(d);
    }

    function fmtTime(sec) {
        if (global.HamjaI18n && global.HamjaI18n.fmtTime) {
            return global.HamjaI18n.fmtTime(sec);
        }
        sec = Math.max(0, Math.floor(sec || 0));
        var h = Math.floor(sec / 3600);
        var m = Math.floor((sec % 3600) / 60);
        var s = sec % 60;
        if (h > 0) return h + ':' + pad(m) + ':' + pad(s);
        return pad(m) + ':' + pad(s);
    }

    function fmtDuration(sec) {
        if (global.HamjaI18n && global.HamjaI18n.fmtDuration) {
            return global.HamjaI18n.fmtDuration(sec);
        }
        sec = Math.max(0, Math.floor(sec || 0));
        var h = Math.floor(sec / 3600);
        var m = Math.floor((sec % 3600) / 60);
        if (h > 0 && m > 0) return h + 'h ' + m + 'm';
        if (h > 0) return h + 'h';
        if (m > 0) return m + 'm';
        return sec + 's';
    }

    function fmtDurationBn(sec) {
        if (global.HamjaI18n && global.HamjaI18n.fmtDurationFull) {
            return global.HamjaI18n.fmtDurationFull(sec);
        }
        sec = Math.max(0, Math.floor(sec || 0));
        var h = Math.floor(sec / 3600);
        var m = Math.floor((sec % 3600) / 60);
        if (h > 0 && m > 0) return toBnDigits(h) + ' ঘণ্টা ' + toBnDigits(m) + ' মিনিট';
        if (h > 0) return toBnDigits(h) + ' ঘণ্টা';
        if (m > 0) return toBnDigits(m) + ' মিনিট';
        return toBnDigits(sec) + ' সেকেন্ড';
    }

    function timeAgoBn(ts) {
        if (global.HamjaI18n && global.HamjaI18n.timeAgo) {
            return global.HamjaI18n.timeAgo(ts);
        }
        var ms = getMessageTime(ts);
        if (!ms) return '';
        var diff = serverNowMs() - ms;
        if (diff < 45000) return 'এইমাত্র';
        var m = Math.floor(diff / 60000);
        if (m < 60) return toBnDigits(m) + ' মিনিট আগে';
        var h = Math.floor(m / 60);
        if (h < 24) return toBnDigits(h) + ' ঘণ্টা আগে';
        var dd = Math.floor(h / 24);
        if (dd === 1) return 'গতকাল';
        if (dd < 7) return toBnDigits(dd) + ' দিন আগে';
        var d = new Date(ms);
        return toBnDigits(pad(d.getDate()) + '/' + pad(d.getMonth() + 1));
    }

    function clockOf(ts) {
        if (global.HamjaI18n && global.HamjaI18n.clockOf) {
            return global.HamjaI18n.clockOf(ts);
        }
        var ms = getMessageTime(ts);
        if (!ms) return '';
        var d = new Date(ms);
        return pad(d.getHours()) + ':' + pad(d.getMinutes());
    }

    function localDateKey(dInput) {
        if (global.HamjaI18n && global.HamjaI18n.localDateKey) {
            return global.HamjaI18n.localDateKey(dInput);
        }
        var ms = dInput !== undefined ? getMessageTime(dInput) : serverNowMs();
        var d = new Date(ms || serverNowMs());
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    }

    function dateDividerLabelBn(ts) {
        if (global.HamjaI18n && global.HamjaI18n.dateDividerLabel) {
            return global.HamjaI18n.dateDividerLabel(ts);
        }
        var ms = getMessageTime(ts);
        var nowMs = serverNowMs();
        var key = localDateKey(ms);
        if (key === localDateKey(nowMs)) return 'আজ';
        if (key === localDateKey(nowMs - 86400000)) return 'গতকাল';
        var d = new Date(ms || 0);
        var months = ['জানু', 'ফেব্রু', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্টে', 'অক্টো', 'নভে', 'ডিসে'];
        return toBnDigits(d.getDate()) + ' ' + (months[d.getMonth()] || '') + ' ' + toBnDigits(d.getFullYear());
    }

    function isOnline(profile) {
        if (!profile || !profile.lastSeen) return false;
        var seenMs = getMessageTime(profile.lastSeen);
        if (!seenMs) return false;
        return (serverNowMs() - seenMs) < 3 * 60 * 1000;
    }

    function initialsOf(str) {
        if (!str) return '?';
        var parts = String(str).trim().split(/\s+/);
        var a = (parts[0] || '?')[0] || '?';
        var b = parts.length > 1 ? (parts[parts.length - 1][0] || '') : '';
        return (a + b).toUpperCase();
    }

    function avatarInnerHtml(name, photoData) {
        if (global.HamjaDataPolicy && typeof global.HamjaDataPolicy.isBasic === 'function' && global.HamjaDataPolicy.isBasic()) {
            return escapeHtml(initialsOf(name));
        }
        if (photoData && (String(photoData).indexOf('data:image/') === 0 || String(photoData).indexOf('https://') === 0)) {
            return '<img src="' + escapeHtml(photoData) + '" alt="' + escapeHtml(name || 'User') + '" loading="lazy">';
        }
        return escapeHtml(initialsOf(name));
    }

    function setAvatarEl(el, name, photoData) {
        if (!el) return;
        el.innerHTML = avatarInnerHtml(name, photoData);
    }

    function haptic(kind) {
        try {
            if (global.AndroidBridge && typeof global.AndroidBridge.haptic === 'function') {
                global.AndroidBridge.haptic(kind || 'tap');
            } else if (navigator.vibrate) {
                navigator.vibrate(kind === 'heavy' ? 20 : 8);
            }
        } catch (e) {}
    }

    function showToast(msg, kind) {
        var t = $('scToast');
        var tx = $('scToastText');
        if (!t || !tx) return;
        tx.textContent = msg;
        t.className = 'sc-toast show' + (kind ? ' ' + kind : '');
        clearTimeout(t._h);
        t._h = setTimeout(function () {
            t.classList.remove('show');
        }, 3400);
    }

    var scStore = {
        get: function (key, fallback) {
            try {
                var raw = localStorage.getItem(key);
                if (raw !== null && raw !== undefined) return raw;
            } catch (e) {}
            try {
                if (global.AndroidBridge && typeof global.AndroidBridge.getPref === 'function') {
                    var nativeVal = global.AndroidBridge.getPref(key, '__NULL__');
                    if (nativeVal !== '__NULL__') {
                        try { localStorage.setItem(key, nativeVal); } catch (e2) {}
                        return nativeVal;
                    }
                }
            } catch (e3) {}
            return fallback;
        },
        set: function (key, val) {
            var str = String(val);
            try { localStorage.setItem(key, str); } catch (e) {}
            try {
                if (global.AndroidBridge && typeof global.AndroidBridge.setPref === 'function') {
                    global.AndroidBridge.setPref(key, str);
                }
            } catch (e2) {}
        },
        getJSON: function (key, fallback) {
            try {
                var raw = scStore.get(key, '');
                if (!raw) return fallback;
                var v = JSON.parse(raw);
                return (v === null || v === undefined) ? fallback : v;
            } catch (e) {
                return fallback;
            }
        },
        setJSON: function (key, val) {
            try {
                scStore.set(key, JSON.stringify(val));
            } catch (e) {}
        }
    };

    var CACHE_KEY = 'sc_user_cache_v1';
    var memProfiles = {};
    var inflightProfiles = {};
    var saveCacheTimer = null;

    (function hydrateUserCache() {
        var saved = scStore.getJSON(CACHE_KEY, {});
        if (saved && typeof saved === 'object') {
            Object.keys(saved).forEach(function (uid) {
                if (saved[uid] && typeof saved[uid] === 'object') {
                    memProfiles[uid] = saved[uid];
                }
            });
        }
    })();

    function scheduleCachePersist() {
        clearTimeout(saveCacheTimer);
        saveCacheTimer = setTimeout(function () {
            var out = {};
            var keys = Object.keys(memProfiles).slice(0, 80);
            keys.forEach(function (uid) {
                var p = memProfiles[uid];
                if (!p) return;
                out[uid] = {
                    name: p.name || '',
                    email: p.email || '',
                    username: p.username || '',
                    bio: p.bio || '',
                    status: p.status || 'offline',
                    lastSeen: p.lastSeen || 0,
                    streak: p.streak || 0,
                    totalStudySeconds: p.totalStudySeconds || 0,
                    photoData: p.photoData || '',
                    language: p.language || '',
                    showInFeed: p.showInFeed !== false,
                    _cachedAt: p._cachedAt || Date.now()
                };
            });
            scStore.setJSON(CACHE_KEY, out);
        }, 350);
    }

    var UserCache = {
        peek: function (uid) {
            return memProfiles[uid] || null;
        },
        seed: function (uid, data) {
            if (!uid || !data) return;
            var merged = Object.assign({}, memProfiles[uid] || {}, data, { _cachedAt: Date.now() });
            memProfiles[uid] = merged;
            scheduleCachePersist();
            return merged;
        },
        get: function (uid, forceRefresh) {
            if (!uid) return Promise.resolve(null);
            var existing = memProfiles[uid];
            if (!forceRefresh && existing && existing.name && (Date.now() - (existing._cachedAt || 0) < 120000)) {
                return Promise.resolve(existing);
            }
            if (inflightProfiles[uid]) return inflightProfiles[uid];
            inflightProfiles[uid] = db.collection('users').doc(uid).get().then(function (snap) {
                delete inflightProfiles[uid];
                if (snap.exists) {
                    return UserCache.seed(uid, snap.data() || {});
                }
                return existing || null;
            }).catch(function () {
                delete inflightProfiles[uid];
                return existing || null;
            });
            return inflightProfiles[uid];
        },
        getMany: function (uids, forceRefresh) {
            if (!Array.isArray(uids) || !uids.length) return Promise.resolve({});
            var unique = [];
            uids.forEach(function (u) {
                if (u && unique.indexOf(u) === -1) unique.push(u);
            });
            return Promise.all(unique.map(function (u) {
                return UserCache.get(u, forceRefresh);
            })).then(function () {
                var result = {};
                unique.forEach(function (u) {
                    if (memProfiles[u]) result[u] = memProfiles[u];
                });
                return result;
            });
        }
    };

    var sysMedia = null;
    try {
        sysMedia = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)');
    } catch (e) {}

    function resolveThemeIsDark(mode) {
        if (mode === 'dark') return true;
        if (mode === 'light') return false;
        if (sysMedia) return !!sysMedia.matches;
        return false;
    }

    function applyAppearance(themeMode, accentColor) {
        var mode = themeMode || scStore.get('hamja_edu_theme', scStore.get('sc_theme_mode', 'light'));
        var accent = accentColor || scStore.get('hamja_edu_accent', 'blue');

        scStore.set('hamja_edu_theme', mode);
        scStore.set('sc_theme_mode', mode);
        scStore.set('hamja_edu_accent', accent);

        var isDark = resolveThemeIsDark(mode);
        if (isDark) {
            document.documentElement.setAttribute('data-theme', 'dark');
            document.documentElement.classList.add('dark-mode');
            if (document.body) document.body.classList.add('dark-mode');
        } else {
            document.documentElement.removeAttribute('data-theme');
            document.documentElement.classList.remove('dark-mode');
            if (document.body) document.body.classList.remove('dark-mode');
        }

        if (accent && accent !== 'blue') {
            document.documentElement.setAttribute('data-accent', accent);
        } else {
            document.documentElement.removeAttribute('data-accent');
        }

        var icon = $('scThemeToggleIcon') || $('scChatThemeIcon');
        if (icon) icon.className = isDark ? 'fas fa-sun' : 'fas fa-moon';
        return { mode: mode, isDark: isDark, accent: accent };
    }

    if (sysMedia && sysMedia.addEventListener) {
        sysMedia.addEventListener('change', function () {
            var m = scStore.get('hamja_edu_theme', 'light');
            if (m === 'system') applyAppearance('system');
        });
    }

    applyAppearance();

    global.HamjaCore = {
        firebaseConfig: firebaseConfig,
        auth: auth,
        db: db,
        FV: FV,
        $: $,
        pad: pad,
        escapeHtml: escapeHtml,
        toBnDigits: toBnDigits,
        dhakaDateKey: dhakaDateKey,
        todayKey: todayKey,
        dateKey: dateKey,
        fmtTime: fmtTime,
        fmtDuration: fmtDuration,
        fmtDurationBn: fmtDurationBn,
        timeAgoBn: timeAgoBn,
        clockOf: clockOf,
        dateDividerLabelBn: dateDividerLabelBn,
        isOnline: isOnline,
        initialsOf: initialsOf,
        avatarInnerHtml: avatarInnerHtml,
        setAvatarEl: setAvatarEl,
        haptic: haptic,
        showToast: showToast,
        scStore: scStore,
        UserCache: UserCache,
        applyAppearance: applyAppearance,
        WORKER_BASE_URL: DEFAULT_WORKER_BASE_URL,
        getWorkerUrl: getWorkerUrl,
        isWorkerConfigured: isWorkerConfigured,
        getMessageTime: getMessageTime,
        observeServerTimestamp: observeServerTimestamp,
        serverNowMs: serverNowMs,
        syncServerClock: syncServerClock,
        localDateKey: localDateKey
    };
})(window);
