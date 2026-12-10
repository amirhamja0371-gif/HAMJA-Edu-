(function (global) {
    'use strict';

    var PREF_KEY = 'hamja_edu_lang_pref';
    var RESOLVED_KEY = 'hamja_edu_lang';
    var PICKER_DONE_KEY = 'hamja_edu_lang_picked';

    var BN_DIGITS = {
        '0': '০', '1': '১', '2': '২', '3': '৩', '4': '৪',
        '5': '৫', '6': '৬', '7': '৭', '8': '৮', '9': '৯'
    };

    var SUBJECT_KEYS = {
        'বাংলা': 'subjects.bangla',
        'Bangla': 'subjects.bangla',
        'English': 'subjects.english',
        'ইংরেজি': 'subjects.english',
        'Mathematics': 'subjects.math',
        'গণিত': 'subjects.math',
        'Physics': 'subjects.physics',
        'পদার্থবিজ্ঞান': 'subjects.physics',
        'Chemistry': 'subjects.chemistry',
        'রসায়ন': 'subjects.chemistry',
        'Biology': 'subjects.biology',
        'জীববিজ্ঞান': 'subjects.biology',
        'ICT': 'subjects.ict',
        'Others': 'subjects.other',
        'Other': 'subjects.other',
        'অন্যান্য': 'subjects.other'
    };

    function getNativeSystemLang() {
        try {
            if (global.AndroidBridge && typeof global.AndroidBridge.getSystemLanguage === 'function') {
                return global.AndroidBridge.getSystemLanguage() === 'en' ? 'en' : 'bn';
            }
        } catch (e) {}
        var nav = (navigator.language || 'bn').toLowerCase();
        return nav.indexOf('en') === 0 ? 'en' : 'bn';
    }

    function readPrefRaw() {
        try {
            var v = localStorage.getItem(PREF_KEY);
            if (v === 'bn' || v === 'en' || v === 'system') return v;
        } catch (e) {}
        try {
            if (global.AndroidBridge && typeof global.AndroidBridge.getLanguagePref === 'function') {
                var nv = global.AndroidBridge.getLanguagePref();
                if (nv === 'bn' || nv === 'en' || nv === 'system') {
                    try { localStorage.setItem(PREF_KEY, nv); } catch (e2) {}
                    return nv;
                }
            }
        } catch (e3) {}
        return '';
    }

    function resolveLang(pref) {
        if (pref === 'bn') return 'bn';
        if (pref === 'en') return 'en';
        if (pref === 'system') return getNativeSystemLang();
        return 'bn';
    }

    var currentPref = readPrefRaw() || 'bn';
    var currentLang = resolveLang(currentPref);

    function lookup(obj, path) {
        if (!obj || !path) return undefined;
        var parts = path.split('.');
        var cur = obj;
        for (var i = 0; i < parts.length; i++) {
            if (cur && Object.prototype.hasOwnProperty.call(cur, parts[i])) {
                cur = cur[parts[i]];
            } else {
                return undefined;
            }
        }
        return cur;
    }

    function interpolate(str, params) {
        if (typeof str !== 'string') return '';
        if (!params) return str;
        return str.replace(/\{([a-zA-Z0-9_]+)\}/g, function (_, k) {
            return params[k] !== undefined && params[k] !== null ? String(params[k]) : '';
        });
    }

    function t(key, params) {
        var dicts = global.HamjaI18nData || {};
        var val = lookup(dicts[currentLang], key);
        if (val === undefined) {
            val = lookup(dicts.en, key);
        }
        if (val === undefined) {
            val = lookup(dicts.bn, key);
        }
        if (typeof val !== 'string') return key;
        return interpolate(val, params);
    }

    function toDigits(input) {
        var str = String(input == null ? '' : input);
        if (currentLang !== 'bn') return str;
        return str.replace(/[0-9]/g, function (d) { return BN_DIGITS[d] || d; });
    }

    function fmtTime(sec) {
        sec = Math.max(0, Math.floor(sec || 0));
        var h = Math.floor(sec / 3600);
        var m = Math.floor((sec % 3600) / 60);
        var s = sec % 60;
        var pad = function (n) { return String(n).padStart(2, '0'); };
        var raw = h > 0 ? (h + ':' + pad(m) + ':' + pad(s)) : (pad(m) + ':' + pad(s));
        return toDigits(raw);
    }

    function fmtDuration(sec) {
        sec = Math.max(0, Math.floor(sec || 0));
        var h = Math.floor(sec / 3600);
        var m = Math.floor((sec % 3600) / 60);
        if (currentLang === 'bn') {
            if (h > 0 && m > 0) return toDigits(h) + ' ঘণ্টা ' + toDigits(m) + ' মি.';
            if (h > 0) return toDigits(h) + ' ঘণ্টা';
            if (m > 0) return toDigits(m) + ' মি.';
            return toDigits(sec) + ' সে.';
        }
        if (h > 0 && m > 0) return h + 'h ' + m + 'm';
        if (h > 0) return h + 'h';
        if (m > 0) return m + 'm';
        return sec + 's';
    }

    function fmtDurationFull(sec) {
        sec = Math.max(0, Math.floor(sec || 0));
        var h = Math.floor(sec / 3600);
        var m = Math.floor((sec % 3600) / 60);
        if (currentLang === 'bn') {
            if (h > 0 && m > 0) return toDigits(h) + ' ঘণ্টা ' + toDigits(m) + ' মিনিট';
            if (h > 0) return toDigits(h) + ' ঘণ্টা';
            if (m > 0) return toDigits(m) + ' মিনিট';
            return toDigits(sec) + ' সেকেন্ড';
        }
        if (h > 0 && m > 0) return h + ' hr ' + m + ' min';
        if (h > 0) return h + ' hr';
        if (m > 0) return m + ' min';
        return sec + ' sec';
    }

    function normalizeTs(val) {
        if (global.HamjaCore && typeof global.HamjaCore.getMessageTime === 'function') {
            return global.HamjaCore.getMessageTime(val);
        }
        if (!val) return 0;
        if (typeof val === 'number') return val < 1000000000000 ? Math.round(val * 1000) : Math.round(val);
        if (typeof val === 'object' && typeof val.toMillis === 'function') {
            try { return Math.round(val.toMillis()); } catch (e) { return 0; }
        }
        if (typeof val === 'object' && typeof val.seconds === 'number') {
            return Math.round(val.seconds * 1000 + (Number(val.nanoseconds || 0) / 1000000));
        }
        var parsed = Date.parse(String(val));
        return isFinite(parsed) ? Math.round(parsed) : 0;
    }

    function nowServerMs() {
        return (global.HamjaCore && typeof global.HamjaCore.serverNowMs === 'function')
            ? global.HamjaCore.serverNowMs()
            : Date.now();
    }

    function timeAgo(ts) {
        var ms = normalizeTs(ts);
        if (!ms) return '';
        var diff = nowServerMs() - ms;
        if (diff < 45000) return t('time.justNow');
        var m = Math.floor(diff / 60000);
        if (m < 60) return t('time.minAgo', { n: toDigits(m) });
        var h = Math.floor(m / 60);
        if (h < 24) return t('time.hourAgo', { n: toDigits(h) });
        var dd = Math.floor(h / 24);
        if (dd === 1) return t('time.yesterday');
        if (dd < 7) return t('time.daysAgo', { n: toDigits(dd) });
        var d = new Date(ms);
        var pad = function (n) { return String(n).padStart(2, '0'); };
        return toDigits(pad(d.getDate()) + '/' + pad(d.getMonth() + 1));
    }

    function clockOf(ts) {
        var ms = normalizeTs(ts);
        if (!ms) return '';
        var d = new Date(ms);
        var pad = function (n) { return String(n).padStart(2, '0'); };
        return toDigits(pad(d.getHours()) + ':' + pad(d.getMinutes()));
    }

    function localDateKey(dInput) {
        var ms = (dInput !== undefined && dInput !== null) ? normalizeTs(dInput) : nowServerMs();
        var d = new Date(ms || nowServerMs());
        var pad = function (n) { return String(n).padStart(2, '0'); };
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    }

    function dhakaDateKey(dInput) {
        var ms = (dInput !== undefined && dInput !== null) ? normalizeTs(dInput) : nowServerMs();
        var d = new Date(ms || nowServerMs());
        try {
            var parts = new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Asia/Dhaka',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit'
            }).format(d);
            if (/^\d{4}-\d{2}-\d{2}$/.test(parts)) return parts;
        } catch (e) {}
        var pad = function (n) { return String(n).padStart(2, '0'); };
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    }

    function dateDividerLabel(ts) {
        var ms = normalizeTs(ts);
        if (!ms) return '';
        var refNow = nowServerMs();
        var key = localDateKey(ms);
        var today = localDateKey(refNow);
        var y = localDateKey(refNow - 86400000);
        if (key === today) return t('time.today');
        if (key === y) return t('time.yesterday');
        var d = new Date(ms);
        if (currentLang === 'bn') {
            var bnMonths = ['জানু', 'ফেব্রু', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্টে', 'অক্টো', 'নভে', 'ডিসে'];
            return toDigits(d.getDate()) + ' ' + (bnMonths[d.getMonth()] || '') + ' ' + toDigits(d.getFullYear());
        }
        var enMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        return d.getDate() + ' ' + (enMonths[d.getMonth()] || '') + ' ' + d.getFullYear();
    }

    function formatDateKeyTitle(key) {
        if (!key) return '';
        var today = dhakaDateKey(Date.now());
        var y = dhakaDateKey(Date.now() - 86400000);
        if (key === today) return t('feed.today');
        if (key === y) return t('feed.yesterday');
        var parts = String(key).split('-');
        if (parts.length !== 3) return toDigits(key);
        var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
        if (currentLang === 'bn') {
            var bnMonths = ['জানু', 'ফেব্রু', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্টে', 'অক্টো', 'নভে', 'ডিসে'];
            return toDigits(d.getDate()) + ' ' + (bnMonths[d.getMonth()] || '') + ' ' + toDigits(d.getFullYear());
        }
        var enMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        return d.getDate() + ' ' + (enMonths[d.getMonth()] || '') + ' ' + d.getFullYear();
    }

    function subjectLabel(raw) {
        if (!raw) return '';
        var k = SUBJECT_KEYS[String(raw).trim()];
        return k ? t(k) : String(raw);
    }

    function applyDOM() {
        document.documentElement.lang = currentLang;
        document.querySelectorAll('[data-i18n]').forEach(function (el) {
            var key = el.getAttribute('data-i18n');
            if (!key) return;
            el.textContent = t(key);
        });
        document.querySelectorAll('[data-i18n-placeholder]').forEach(function (el) {
            var key = el.getAttribute('data-i18n-placeholder');
            if (!key) return;
            el.setAttribute('placeholder', t(key));
        });
        document.querySelectorAll('[data-i18n-title]').forEach(function (el) {
            var key = el.getAttribute('data-i18n-title');
            if (!key) return;
            el.setAttribute('title', t(key));
        });
        document.querySelectorAll('[data-lang-toggle]').forEach(function (btn) {
            btn.classList.toggle('active', btn.getAttribute('data-lang-toggle') === currentLang);
        });
    }

    function syncNativeLang() {
        try {
            if (global.AndroidBridge && typeof global.AndroidBridge.setLanguage === 'function') {
                global.AndroidBridge.setLanguage(currentPref, currentLang);
            }
        } catch (e) {}
    }

    function syncCloudLang(pref) {
        try {
            var Core = global.HamjaCore;
            if (Core && Core.auth && Core.auth.currentUser && Core.db) {
                Core.db.collection('users').doc(Core.auth.currentUser.uid).set({
                    language: pref
                }, { merge: true }).catch(function () {});
            }
        } catch (e) {}
    }

    function setLang(pref, opts) {
        opts = opts || {};
        if (pref !== 'bn' && pref !== 'en' && pref !== 'system') {
            pref = 'bn';
        }
        var prevLang = currentLang;
        currentPref = pref;
        currentLang = resolveLang(pref);

        try {
            localStorage.setItem(PREF_KEY, currentPref);
            localStorage.setItem(RESOLVED_KEY, currentLang);
            localStorage.setItem(PICKER_DONE_KEY, '1');
        } catch (e) {}

        syncNativeLang();
        if (opts.persistCloud !== false) {
            syncCloudLang(currentPref);
        }

        var doApply = function () {
            applyDOM();
            if (typeof global.onLanguageChanged === 'function') {
                try { global.onLanguageChanged(currentLang, currentPref); } catch (e) {}
            }
        };

        if (!opts.silent && prevLang !== currentLang) {
            var fadeTargets = document.querySelectorAll('main, .sc-auth-gate, .sc-chat-page-shell');
            fadeTargets.forEach(function (el) { el.classList.add('sc-lang-fading'); });
            setTimeout(function () {
                doApply();
                requestAnimationFrame(function () {
                    fadeTargets.forEach(function (el) { el.classList.remove('sc-lang-fading'); });
                });
            }, 130);
        } else {
            doApply();
        }
        return currentLang;
    }

    function hasPickedInitialLang() {
        try {
            if (localStorage.getItem(PICKER_DONE_KEY) === '1') return true;
        } catch (e) {}
        return !!readPrefRaw();
    }

    function markPickerDone() {
        try { localStorage.setItem(PICKER_DONE_KEY, '1'); } catch (e) {}
    }

    // Apply immediately on parse
    document.documentElement.lang = currentLang;
    syncNativeLang();
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', applyDOM);
    } else {
        applyDOM();
    }

    global.t = t;
    global.HamjaI18n = {
        t: t,
        getPref: function () { return currentPref; },
        getLang: function () { return currentLang; },
        isBn: function () { return currentLang === 'bn'; },
        setLang: setLang,
        hasPickedInitialLang: hasPickedInitialLang,
        markPickerDone: markPickerDone,
        toDigits: toDigits,
        fmtTime: fmtTime,
        fmtDuration: fmtDuration,
        fmtDurationFull: fmtDurationFull,
        timeAgo: timeAgo,
        clockOf: clockOf,
        localDateKey: localDateKey,
        dhakaDateKey: dhakaDateKey,
        dateDividerLabel: dateDividerLabel,
        formatDateKeyTitle: formatDateKeyTitle,
        subjectLabel: subjectLabel,
        applyDOM: applyDOM
    };
})(window);
