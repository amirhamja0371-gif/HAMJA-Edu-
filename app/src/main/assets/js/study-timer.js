(function () {
    'use strict';

    var Core = window.HamjaCore;
    var AuthUI = window.HamjaAuth;
    var Notif = window.HamjaNotif;
    var I18n = window.HamjaI18n;
    var Metrics = window.HamjaMetrics;
    var t = window.t;
    var Feed = window.HamjaFeed;
    var DataPolicy = window.HamjaDataPolicy;

    var auth = Core.auth;
    var db = Core.db;
    var FV = Core.FV;
    var $ = Core.$;
    var scStore = Core.scStore;
    var UserCache = Core.UserCache;

    var escapeHtml = Core.escapeHtml;
    var showToast = Core.showToast;

    var FOCUS_MUSIC = 'https://mp3tourl.com/audio/1790164778793-5346137b-8dd7-460d-b4c9-a499ac329361.mp3';
    var ALARM_SOUND = 'https://mp3tourl.com/audio/1790164867972-f3f114d6-3872-4fa9-b74e-8ffbe21af797.mp3';
    var TRACKS = [
        { titleKey: 'music.trackBird', artistKey: 'music.trackBirdArtist', url: 'https://mp3tourl.com/audio/1790164923039-33690924-f6b2-4a84-a35e-ee8e44b36b56.mp3', icon: 'fa-dove' },
        { titleKey: 'music.trackMusic', artistKey: 'music.trackMusicArtist', url: 'https://mp3tourl.com/audio/1790165012227-9b9164c9-4dc2-4407-aaef-a4f3c13ab281.mp3', icon: 'fa-music' },
        { titleKey: 'music.trackStudy', artistKey: 'music.trackStudyArtist', url: FOCUS_MUSIC, icon: 'fa-headphones' }
    ];

    var currentUser = null;
    var userProfile = null;
    var currentPage = 'dashboard';
    var sessions = [];
    var friends = [];
    var friendProfiles = {};
    var friendRequests = [];
    var sentRequests = [];
    var reqUnsub = null;
    var friendsUnsub = null;
    var sentReqUnsub = null;
    var notifUnsub = null;
    var userProfileUnsub = null;
    var sessionsUnsub = null;
    var sessionsLoadedFromCloud = false;
    var sessionsServerSettled = false;
    var lastSummary = null;
    var heartbeatTimer = null;
    var dailyLbData = null;
    var lbReqSeq = 0;
    var weekMonthLbReqSeq = 0;
    var lastNotifList = [];
    var lastLbRange = 'week';
    var feedReady = false;
    var lastAnimSessions = -1;

    var musicState = { index: -1, playing: false };
    var focusMusic = new Audio(FOCUS_MUSIC);
    focusMusic.loop = true;
    focusMusic.volume = 0.7;
    var albumAudio = new Audio();
    albumAudio.volume = 0.85;
    var alarmAudio = new Audio(ALARM_SOUND);
    alarmAudio.volume = 1.0;

    var TIMER_STATE_KEY = 'sc_timer_state_v1';
    var TIMER_SOUND_KEY = 'sc_timer_sound_v1';
    var SUBJECT_TOTALS_KEY = 'sc_subject_totals_v1';
    var PENDING_SESSIONS_KEY = 'sc_pending_sessions_v1';
    var FINALIZED_SIDS_KEY = 'sc_finalized_sids_v1';
    var STOPWATCH_STALE_MS = 120000;
    var SESSION_HEARTBEAT_MS = 30000;

    var timerState = {
        mode: 'countdown',
        sessionId: null,
        subject: 'Mathematics',
        totalSec: 45 * 60,
        remainSec: 45 * 60,
        running: false,
        endAt: null,
        startedAt: null,
        pausedAt: null,
        accumulatedPausedMs: 0,
        lastHeartbeat: 0,
        notified: false
    };
    window.HamjaIsTimerRunning = function () {
        return !!(timerState && timerState.running);
    };
    var soundOn = false;
    var lastSessionHeartbeatAt = 0;
    var reconcilingSessions = false;
    var startInFlight = false;
    var timerOpLock = false;
    var lastCompletedSessionSec = 0;
    var pendingSwitchConfig = null;
    var switchModalOpen = false;
    var switchModalTick = null;
    var inflightFinalizations = {};
    var finalizedSessionIds = {};

    (function loadFinalizedSids() {
        var arr = scStore.getJSON(FINALIZED_SIDS_KEY, []);
        if (Array.isArray(arr)) {
            arr.forEach(function (id) { if (id) finalizedSessionIds[id] = true; });
        }
    })();

    function getAndroidBridge() {
        return window.Android || window.AndroidBridge || null;
    }

    function markSessionFinalizedLocally(sid) {
        if (!sid) return;
        finalizedSessionIds[sid] = true;
        var arr = scStore.getJSON(FINALIZED_SIDS_KEY, []);
        if (!Array.isArray(arr)) arr = [];
        if (arr.indexOf(sid) === -1) {
            arr.push(sid);
            if (arr.length > 120) arr = arr.slice(arr.length - 120);
            scStore.setJSON(FINALIZED_SIDS_KEY, arr);
        }
    }

    function nowMs() {
        return Core.serverNowMs ? Core.serverNowMs() : Date.now();
    }

    function wallEndFromServerEndMs(serverEndMs) {
        if (!serverEndMs || !isFinite(serverEndMs)) return null;
        var offset = (Core && typeof Core.getClockOffsetMs === 'function') ? (Number(Core.getClockOffsetMs()) || 0) : 0;
        return Math.round(serverEndMs - offset);
    }

    function isBasicMode() {
        return !!(DataPolicy && DataPolicy.isBasic());
    }

    function chunkArray(arr, size) {
        var out = [];
        for (var i = 0; i < arr.length; i += size) {
            out.push(arr.slice(i, i + size));
        }
        return out;
    }

    function uniqueFriendAndMeUids() {
        if (!currentUser) return [];
        var list = [currentUser.uid];
        (friends || []).forEach(function (f) {
            if (f && list.indexOf(f) === -1) list.push(f);
        });
        return list;
    }

    function sanitizeFeedSubject(raw) {
        var s = String(raw || 'Study').trim();
        if (!s) s = 'Study';
        return s.replace(/[.\/~*\[\]]+/g, '_').slice(0, 60);
    }

    function fmtTime(sec) { return I18n.fmtTime(sec); }
    function fmtClockFull(sec) {
        var s = Math.max(0, Math.floor(Number(sec) || 0));
        var h = Math.floor(s / 3600);
        var m = Math.floor((s % 3600) / 60);
        var r = s % 60;
        return digits(Core.pad(h) + ':' + Core.pad(m) + ':' + Core.pad(r));
    }
    function fmtDuration(sec) { return I18n.fmtDuration(sec); }
    function fmtDurationFull(sec) { return I18n.fmtDurationFull(sec); }
    function todayKey() { return I18n.dhakaDateKey(nowMs()); }
    function dateKey(d) { return I18n.dhakaDateKey(d); }
    function yesterdayKey(d) { return I18n.dhakaYesterdayKey ? I18n.dhakaYesterdayKey(d) : I18n.dhakaDateKey((Core.getMessageTime(d) || nowMs()) - 86400000); }
    function weekStartMs(d) { return I18n.dhakaWeekStartMs ? I18n.dhakaWeekStartMs(d || nowMs()) : 0; }
    function monthStartMs(d) { return I18n.dhakaMonthStartMs ? I18n.dhakaMonthStartMs(d || nowMs()) : 0; }
    function digits(v) { return I18n.toDigits(v); }
    function subjText(raw) { return I18n.subjectLabel(raw); }

    function isFriendNotifEnabled() { return Notif.getPrefs().friend !== false; }
    function isTimerNotifEnabled() { return Notif.getPrefs().timer !== false; }

    function animateIntCount(el, targetVal) {
        if (!el) return;
        targetVal = Math.max(0, Math.round(targetVal || 0));
        if (targetVal === lastAnimSessions) {
            el.textContent = digits(targetVal);
            return;
        }
        var from = lastAnimSessions >= 0 ? lastAnimSessions : 0;
        lastAnimSessions = targetVal;
        if (Math.abs(targetVal - from) <= 1) {
            el.textContent = digits(targetVal);
            return;
        }
        var startTs = performance.now ? performance.now() : Date.now();
        var dur = 360;
        function step(now) {
            var elapsed = (now || Date.now()) - startTs;
            var p = Math.min(1, elapsed / dur);
            var eased = 1 - Math.pow(1 - p, 3);
            var cur = Math.round(from + (targetVal - from) * eased);
            el.textContent = digits(cur);
            if (p < 1) requestAnimationFrame(step);
        }
        requestAnimationFrame(step);
    }

    function playAlarm() {
        try {
            alarmAudio.pause();
            alarmAudio.currentTime = 0;
            alarmAudio.volume = 1.0;
            var p = alarmAudio.play();
            if (p && p.catch) {
                p.catch(function () {
                    if (navigator.vibrate) try { navigator.vibrate([450, 180, 450, 180, 450]); } catch (e) {}
                });
            }
        } catch (e) {
            if (navigator.vibrate) try { navigator.vibrate([450, 180, 450]); } catch (e2) {}
        }
    }

    function unlockAlarmAudio() {
        try {
            alarmAudio.volume = 0;
            var p = alarmAudio.play();
            if (p && p.then) {
                p.then(function () {
                    alarmAudio.pause();
                    alarmAudio.currentTime = 0;
                    alarmAudio.volume = 1.0;
                }).catch(function () {
                    alarmAudio.volume = 1.0;
                });
            }
        } catch (e) {
            alarmAudio.volume = 1.0;
        }
    }

    // First-Launch Bilingual Gate
    function initLanguageGate() {
        var gate = $('scLangGate');
        if (!gate) return;
        if (I18n.hasPickedInitialLang()) {
            gate.style.display = 'none';
            return;
        }
        var selectedPref = I18n.getPref() === 'en' ? 'en' : 'bn';
        var opts = gate.querySelectorAll('.sc-lang-option[data-pick-lang]');
        opts.forEach(function (opt) {
            opt.classList.toggle('active', opt.getAttribute('data-pick-lang') === selectedPref);
            opt.addEventListener('click', function () {
                Core.haptic('tap');
                selectedPref = opt.getAttribute('data-pick-lang') || 'bn';
                opts.forEach(function (o) { o.classList.toggle('active', o === opt); });
                I18n.setLang(selectedPref, { persistCloud: false, silent: true });
                syncLangButtons(selectedPref);
            });
        });
        gate.style.display = 'flex';
        var cont = $('scLangContinueBtn');
        if (cont) {
            cont.addEventListener('click', function () {
                Core.haptic('success');
                I18n.setLang(selectedPref, { persistCloud: !!currentUser });
                I18n.markPickerDone();
                gate.style.display = 'none';
            });
        }
    }

    // Language Switcher Controls (Settings)
    function syncLangButtons(pref) {
        pref = pref || I18n.getPref();
        if ($('scLangBnBtn')) $('scLangBnBtn').className = pref === 'bn' ? 'sc-btn sm full' : 'sc-btn ghost sm full';
        if ($('scLangEnBtn')) $('scLangEnBtn').className = pref === 'en' ? 'sc-btn sm full' : 'sc-btn ghost sm full';
        if ($('scLangSysBtn')) $('scLangSysBtn').className = pref === 'system' ? 'sc-btn sm full' : 'sc-btn ghost sm full';
    }

    function bindLanguageButtons() {
        syncLangButtons(I18n.getPref());
        [
            ['scLangBnBtn', 'bn'],
            ['scLangEnBtn', 'en'],
            ['scLangSysBtn', 'system']
        ].forEach(function (pair) {
            var btn = $(pair[0]);
            if (!btn) return;
            btn.addEventListener('click', function () {
                Core.haptic('tap');
                var pref = pair[1];
                var resolved = I18n.setLang(pref, { persistCloud: true });
                if (userProfile) userProfile.language = pref;
                syncLangButtons(pref);
                try { if (window.HamjaAds && typeof window.HamjaAds.sync === 'function') window.HamjaAds.sync(); } catch (e) {}
                showToast(resolved === 'en' ? t('settings.langToastEn') : t('settings.langToastBn'), 'success');
            });
        });
    }

    // Navigation & Back Support
    function syncChatPageBodyClass(pageName) {
        var inChat = pageName === 'chat';
        document.body.classList.toggle('sc-page-chat-open', inChat);
        if (!inChat) {
            document.body.classList.remove('sc-chat-thread-open');
        }
    }

    function showPage(name, extraChatUid) {
        currentPage = name;
        syncChatPageBodyClass(name);
        document.querySelectorAll('.sc-page').forEach(function (p) { p.classList.remove('active'); });
        var el = $('scPage' + name.charAt(0).toUpperCase() + name.slice(1));
        if (el) el.classList.add('active');
        document.querySelectorAll('.sc-nav-item, .sc-bnav-btn').forEach(function (b) {
            b.classList.toggle('active', b.getAttribute('data-page') === name);
        });
        if (name !== 'chat' && window.innerWidth < 960) window.scrollTo({ top: 0, behavior: 'smooth' });
        if (name === 'friends') loadFriendsPage();
        if (name === 'history') renderHistory();
        if (name === 'leaderboard') loadLeaderboard(lastLbRange);
        if (name === 'profile') renderProfile();
        if (name === 'challenge') renderChallenge();
        if (name === 'timer') { renderTimerAll(); renderSubjectTotals(); Notif.updateNotifStatusBanner(); }
        if (name === 'dashboard') { renderDailyLeaderboard(); refreshDailyLeaderboard(); renderLiveStatus(); }
        if (name === 'chat' && window.HamjaChat && typeof window.HamjaChat.onTabShown === 'function') {
            window.HamjaChat.onTabShown(extraChatUid || '');
        }
        if (name === 'feed' && Feed) {
            if (!feedReady && currentUser) {
                feedReady = true;
                Feed.init({
                    getUser: function () { return currentUser; },
                    getProfile: function () { return userProfile; },
                    getFriends: function () { return friends; },
                    getFriendProfiles: function () { return friendProfiles; }
                });
            } else {
                Feed.onLangChanged();
            }
        }
        try {
            var adScreenMap = {
                dashboard: 'home',
                history: 'stats',
                leaderboard: 'stats',
                challenge: 'stats',
                profile: 'settings',
                feed: 'feed',
                timer: 'focus',
                chat: 'chat'
            };
            var mappedAdScreen = adScreenMap[name] || 'other';
            var callActive = !!(window.HamjaCall && typeof window.HamjaCall.isActive === 'function' && window.HamjaCall.isActive());
            if (!callActive) {
                if (window.Android && typeof window.Android.setAdContext === 'function') {
                    window.Android.setAdContext(mappedAdScreen);
                }
            }
            if (window.HamjaAds) {
                window.HamjaAds.notifyContext(callActive ? 'call' : mappedAdScreen);
                if (name === 'history' && typeof window.HamjaAds.sync === 'function') {
                    window.HamjaAds.sync();
                }
            }
        } catch (e) {}
    }

    if ($('scEmbeddedChatExitBtn')) {
        $('scEmbeddedChatExitBtn').addEventListener('click', function () {
            Core.haptic('tap');
            showPage('dashboard');
        });
    }

    function triggerChatPrefetch() {
        if (!currentUser || !window.HamjaChat || typeof window.HamjaChat.preload !== 'function') return;
        window.HamjaChat.preload(currentUser.uid, friends);
    }

    document.querySelectorAll('.sc-nav-item, .sc-bnav-btn').forEach(function (b) {
        if (b.getAttribute('data-page') === 'chat') {
            b.addEventListener('touchstart', triggerChatPrefetch, { passive: true });
            b.addEventListener('pointerenter', triggerChatPrefetch, { passive: true });
        }
        b.addEventListener('click', function () {
            Core.haptic('tap');
            var target = b.getAttribute('data-page');
            showPage(target);
        });
    });

    document.querySelectorAll('[data-goto]').forEach(function (b) {
        if (b.getAttribute('data-goto') === 'chat') {
            b.addEventListener('touchstart', triggerChatPrefetch, { passive: true });
            b.addEventListener('pointerenter', triggerChatPrefetch, { passive: true });
        }
        b.addEventListener('click', function () {
            Core.haptic('tap');
            var target = b.getAttribute('data-goto');
            showPage(target);
        });
    });

    // Modals & Bottom Sheets
    function openModal(id) {
        if ($('scModalBg')) $('scModalBg').classList.add('active');
        if ($(id)) $(id).classList.add('active');
    }
    function closeModal(id) {
        if ($('scModalBg')) $('scModalBg').classList.remove('active');
        if (id && $(id)) $(id).classList.remove('active');
        else document.querySelectorAll('.sc-modal').forEach(function (m) { m.classList.remove('active'); });
        if (!id || id === 'scTimerSwitchModal') {
            stopSwitchModalTick();
            switchModalOpen = false;
        }
    }
    window.openModal = openModal;
    window.closeModal = closeModal;

    document.querySelectorAll('.sc-modal-close').forEach(function (b) {
        b.addEventListener('click', function () {
            var cid = b.getAttribute('data-close');
            if (cid) closeModal(cid);
        });
    });
    document.querySelectorAll('[data-close-btn]').forEach(function (b) {
        b.addEventListener('click', function () {
            var cid = b.getAttribute('data-close-btn');
            if (cid) closeModal(cid);
        });
    });
    if ($('scModalBg')) $('scModalBg').addEventListener('click', function () {
        if (switchModalOpen) {
            cancelTimerSwitchKeepPrevious();
            return;
        }
        closeModal();
    });

    function openLogoutSheet() {
        if ($('scLogoutBackdrop')) $('scLogoutBackdrop').classList.add('show');
        if ($('scLogoutSheet')) $('scLogoutSheet').classList.add('show');
    }
    function closeLogoutSheet() {
        if ($('scLogoutBackdrop')) $('scLogoutBackdrop').classList.remove('show');
        if ($('scLogoutSheet')) $('scLogoutSheet').classList.remove('show');
    }
    if ($('scLogoutBtn')) $('scLogoutBtn').addEventListener('click', function () { Core.haptic('tap'); openLogoutSheet(); });
    if ($('scLogoutCancel')) $('scLogoutCancel').addEventListener('click', closeLogoutSheet);
    if ($('scLogoutBackdrop')) $('scLogoutBackdrop').addEventListener('click', closeLogoutSheet);
    if ($('scLogoutConfirm')) {
        $('scLogoutConfirm').addEventListener('click', function () {
            closeLogoutSheet();
            var uid = currentUser ? currentUser.uid : '';
            var offlineP = (Core && typeof Core.stopPresence === 'function')
                ? Core.stopPresence()
                : Promise.resolve();
            var removePromise = (Notif && typeof Notif.removeFcmTokenFromCloud === 'function')
                ? Notif.removeFcmTokenFromCloud(uid)
                : Promise.resolve();
            Promise.all([offlineP, removePromise]).finally(function () {
                if (window.AndroidBridge && typeof window.AndroidBridge.onUserLoggedOut === 'function') {
                    window.AndroidBridge.onUserLoggedOut();
                }
                auth.signOut();
            });
        });
    }

    window.handleAndroidBack = function () {
        if (window.HamjaPhotoEditor && window.HamjaPhotoEditor.closeActive()) {
            return true;
        }
        var openModalEl = document.querySelector('.sc-modal.active');
        if (openModalEl) {
            closeModal();
            return true;
        }
        if ($('scUnlockSheet') && $('scUnlockSheet').classList.contains('show')) {
            if (window.HamjaAds && typeof window.HamjaAds.closeConfirm === 'function') {
                window.HamjaAds.closeConfirm();
            }
            return true;
        }
        if ($('scLogoutSheet') && $('scLogoutSheet').classList.contains('show')) {
            closeLogoutSheet();
            return true;
        }
        if (currentPage === 'chat' && window.HamjaChat && typeof window.HamjaChat.handleBack === 'function') {
            if (window.HamjaChat.handleBack()) return true;
        }
        if (currentPage !== 'dashboard') {
            showPage('dashboard');
            return true;
        }
        return false;
    };

    // Init Language Gate, Switcher & Auth UI
    initLanguageGate();
    bindLanguageButtons();

    AuthUI.init({
        loginKey: 'auth.welcomeTitle',
        subKey: 'auth.welcomeSub',
        signupKey: 'auth.signupTitle'
    });

    window.onProfilePhotoUpdated = function (newUrl) {
        if (!currentUser || !newUrl) return;
        if (userProfile) userProfile.photoData = newUrl;
        UserCache.seed(currentUser.uid, { photoData: newUrl });
        var nm = (userProfile && userProfile.name) || currentUser.displayName || t('app.studentFallback');
        Core.setAvatarEl($('scUserAvatar'), nm, newUrl);
        if ($('scProfileAvatar')) Core.setAvatarEl($('scProfileAvatar'), nm, newUrl);
        if (window.HamjaChat && typeof window.HamjaChat.setProfile === 'function') {
            window.HamjaChat.setProfile(userProfile);
        }
    };

    auth.onAuthStateChanged(function (u) {
        if (!u) {
            currentUser = null;
            userProfile = null;
            sessions = [];
            sessionsLoadedFromCloud = false;
            sessionsServerSettled = false;
            lastSummary = null;
            dailyLbData = null;
            lbReqSeq++;
            weekMonthLbReqSeq++;
            feedReady = false;
            lastNotifList = [];
            if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
            stopSwitchModalTick();
            switchModalOpen = false;
            pendingSwitchConfig = null;
            startInFlight = false;
            timerOpLock = false;
            try { focusMusic.pause(); focusMusic.currentTime = 0; } catch (e) {}
            try { albumAudio.pause(); musicState.playing = false; } catch (e) {}
            try { alarmAudio.pause(); alarmAudio.currentTime = 0; } catch (e) {}
            if (Core && typeof Core.stopPresence === 'function') Core.stopPresence();
            if (notifUnsub) { notifUnsub(); notifUnsub = null; }
            if (userProfileUnsub) { userProfileUnsub(); userProfileUnsub = null; }
            if (sessionsUnsub) { sessionsUnsub(); sessionsUnsub = null; }
            if (reqUnsub) { reqUnsub(); reqUnsub = null; }
            if (friendsUnsub) { friendsUnsub(); friendsUnsub = null; }
            if (sentReqUnsub) { sentReqUnsub(); sentReqUnsub = null; }
            if (window.HamjaChat && typeof window.HamjaChat.onUserLoggedOut === 'function') {
                window.HamjaChat.onUserLoggedOut();
            }
            if (Feed && Feed.reset) Feed.reset();
            stopFriendEventListener();
            stopLiveListener();
            var brLogout = getAndroidBridge();
            if (brLogout && typeof brLogout.onUserLoggedOut === 'function') {
                try { brLogout.onUserLoggedOut(); } catch (e) {}
            }
            if ($('scAuthGate')) $('scAuthGate').style.display = 'flex';
            try {
                if (window.HamjaAds && typeof window.HamjaAds.notifyContext === 'function') {
                    window.HamjaAds.notifyContext('auth');
                } else if (brLogout && typeof brLogout.setAdContext === 'function') {
                    brLogout.setAdContext('auth');
                }
            } catch (e) {}
            return;
        }

        currentUser = u;
        if ($('scAuthGate')) $('scAuthGate').style.display = 'none';

        // Instant cached header avatar & name hydration (prevents '?' flash)
        var cachedMe = UserCache.peek(u.uid) || {};
        var instantName = cachedMe.name || u.displayName || (u.email || '').split('@')[0] || t('app.studentFallback');
        if ($('scUserName')) $('scUserName').textContent = instantName.length > 14 ? instantName.slice(0, 13) + '…' : instantName;
        var instantPhoto = cachedMe.photoData || ((u.photoURL && String(u.photoURL).indexOf('https://') === 0) ? u.photoURL : '');
        if ($('scUserAvatar')) Core.setAvatarEl($('scUserAvatar'), instantName, instantPhoto);

        var brAuth = getAndroidBridge();
        if (brAuth && typeof brAuth.onUserAuthenticated === 'function') {
            try { brAuth.onUserAuthenticated(u.uid, u.displayName || '', u.email || ''); } catch (e) {}
        }
        if (window.HamjaChat && typeof window.HamjaChat.onUserAuthenticated === 'function') {
            window.HamjaChat.onUserAuthenticated(u);
        }

        AuthUI.ensureUserDoc(u).then(function () {
            var uRef = db.collection('users').doc(u.uid);
            return uRef.get({ source: 'server' }).catch(function () {
                return uRef.get();
            });
        }).then(function (snap) {
            userProfile = snap.data() || {};
            UserCache.seed(u.uid, userProfile);
            if (userProfile.language && (userProfile.language === 'bn' || userProfile.language === 'en' || userProfile.language === 'system')) {
                if (userProfile.language !== I18n.getPref()) {
                    I18n.setLang(userProfile.language, { persistCloud: false, silent: true });
                }
                I18n.markPickerDone();
                if ($('scLangGate')) $('scLangGate').style.display = 'none';
            }
            afterLoginInit();
        }).catch(function () {
            showToast(t('settings.profileLoadErr'), 'error');
        });
    });

    function updateGreeting() {
        if (!currentUser || !userProfile) {
            if ($('scGreeting')) $('scGreeting').textContent = t('dash.greetingDefault');
            return;
        }
        var nm = userProfile.name || (currentUser.email || '').split('@')[0] || t('app.studentFallback');
        if ($('scGreeting')) {
            $('scGreeting').textContent = t('dash.greeting', { name: nm.split(' ')[0] });
        }
    }

    function syncFeedPrivacySwitch() {
        var el = $('scPrivacyFeedVis');
        if (!el) return;
        el.checked = userProfile ? userProfile.showInFeed !== false : true;
    }

    function syncLastSeenPrivacyButtons() {
        var grp = $('scPrivacyLastSeenGroup');
        if (!grp) return;
        var val = (userProfile && userProfile.lastSeenPrivacy) || 'everyone';
        grp.querySelectorAll('.sc-privacy-seg-btn').forEach(function (btn) {
            btn.classList.toggle('active', btn.getAttribute('data-last-seen') === val);
        });
    }

    function startHeartbeatTimer() {
        if (heartbeatTimer) {
            clearInterval(heartbeatTimer);
            heartbeatTimer = null;
        }
    }

    function subscribeUserProfile() {
        if (userProfileUnsub) { userProfileUnsub(); userProfileUnsub = null; }
        if (!currentUser || isBasicMode()) return;
        userProfileUnsub = db.collection('users').doc(currentUser.uid).onSnapshot(function (snap) {
            if (!snap.exists) return;
            var nextData = snap.data() || {};
            userProfile = Object.assign({}, userProfile || {}, nextData);
            UserCache.seed(currentUser.uid, userProfile);
            if (window.AndroidBridge && typeof window.AndroidBridge.syncStudyProgress === 'function') {
                window.AndroidBridge.syncStudyProgress(userProfile.lastStudyDate || '', userProfile.streak || 0);
            }
            renderAll();
        }, function () {});
    }

    function afterLoginInit() {
        if (DataPolicy && DataPolicy.syncFromProfile) {
            DataPolicy.syncFromProfile(userProfile);
        }
        var nm = userProfile.name || (currentUser.email || '').split('@')[0] || t('app.studentFallback');
        $('scUserName').textContent = nm.length > 14 ? nm.slice(0, 13) + '…' : nm;
        Core.setAvatarEl($('scUserAvatar'), nm, userProfile.photoData || '');

        updateGreeting();
        syncLangButtons(I18n.getPref());
        syncDataModeButtons();
        syncFeedPrivacySwitch();
        syncLastSeenPrivacyButtons();

        if (Core && typeof Core.startPresence === 'function') {
            Core.startPresence(currentUser.uid);
        }
        if (window.HamjaChat && typeof window.HamjaChat.setProfile === 'function') {
            window.HamjaChat.setProfile(userProfile);
        }

        subscribeUserProfile();
        loadSessions(true);
        Notif.maybePromptOnboarding(currentUser.uid);

        var postClockInit = function () {
            flushPendingSessions().finally(function () {
                reconcileActiveSessionsOnStartup();
            });
        };
        if (Core.syncServerClock) {
            Core.syncServerClock(currentUser.uid).then(postClockInit, postClockInit);
        } else {
            postClockInit();
        }

        if (Feed && Feed.init) {
            feedReady = true;
            Feed.init({
                getUser: function () { return currentUser; },
                getProfile: function () { return userProfile; },
                getFriends: function () { return friends; },
                getFriendProfiles: function () { return friendProfiles; },
                getSelfTodaySummary: function () {
                    if (!sessionsLoadedFromCloud || !lastSummary) return null;
                    var b = (lastSummary.byDate && lastSummary.byDate[lastSummary.todayKey]) || {};
                    return {
                        settled: true,
                        totalSec: lastSummary.todaySec || 0,
                        sessionsCount: lastSummary.todaySessionsCount || 0,
                        subjects: lastSummary.todayFeedSubjects || {},
                        lastSubject: b.lastSubject || 'Study',
                        updatedAt: b.updatedAt || 0,
                        streak: lastSummary.streak || 0,
                        creditedSessionIds: b.creditedSessionIds || []
                    };
                },
                isSessionFinalized: function (sid) {
                    return !!(sid && finalizedSessionIds[sid]);
                }
            });
        }

        if (window.AndroidBridge && typeof window.AndroidBridge.syncStudyProgress === 'function') {
            window.AndroidBridge.syncStudyProgress(userProfile.lastStudyDate || '', userProfile.streak || 0);
        }

        heartbeat();
        startHeartbeatTimer();

        $('scEditName').value = nm;
        $('scEditBio').value = userProfile.bio || '';
        $('scEditStatus').value = userProfile.status || 'online';

        db.collection('studyGoals').doc(currentUser.uid).get().then(function (snap) {
            if (snap.exists && snap.data().dailyMinutes) {
                $('scGoalInput').value = snap.data().dailyMinutes;
            }
            renderGoal();
        }).catch(function () {});

        renderAll();
        refreshDailyLeaderboard();
        applyDataModeBehavior();
        try {
            var initAdMap = {
                dashboard: 'home',
                history: 'stats',
                leaderboard: 'stats',
                challenge: 'stats',
                profile: 'settings',
                feed: 'feed',
                timer: 'focus',
                chat: 'chat'
            };
            var initScreen = initAdMap[currentPage] || 'home';
            var callActiveNow = !!(window.HamjaCall && typeof window.HamjaCall.isActive === 'function' && window.HamjaCall.isActive());
            if (window.HamjaAds && typeof window.HamjaAds.notifyContext === 'function') {
                window.HamjaAds.notifyContext(callActiveNow ? 'call' : initScreen);
                if (typeof window.HamjaAds.sync === 'function') window.HamjaAds.sync();
            } else if (!callActiveNow && window.Android && typeof window.Android.setAdContext === 'function') {
                window.Android.setAdContext(initScreen);
            }
        } catch (e) {}

        if (Core && typeof Core.perfMark === 'function') Core.perfMark('app_ready');
        var scheduleIdle = window.requestIdleCallback || function (cb) { return setTimeout(cb, 320); };
        scheduleIdle(function () {
            triggerChatPrefetch();
        });
    }

    function heartbeat() {
        if (!currentUser || document.hidden) return;
        if (Core && typeof Core.writePresence === 'function') {
            Core.writePresence(currentUser.uid, true, false);
        }
    }

    // Subject Totals & Idempotent Pending Offline Queue
    function getSubjectTotals() {
        var map = scStore.getJSON(SUBJECT_TOTALS_KEY, {});
        return (typeof map === 'object' && map !== null && !Array.isArray(map)) ? map : {};
    }
    function addSubjectTotal(subject, sec) {
        if (!subject || !sec || sec < 1) return;
        var map = getSubjectTotals();
        map[subject] = (map[subject] || 0) + sec;
        scStore.setJSON(SUBJECT_TOTALS_KEY, map);
    }
    function syncSubjectTotalsFromSessions(list) {
        var map = {};
        (list || []).forEach(function (s) {
            if (!s || !s.durationSec) return;
            var subj = s.subject || 'Study';
            map[subj] = (map[subj] || 0) + Number(s.durationSec || 0);
        });
        scStore.setJSON(SUBJECT_TOTALS_KEY, map);
        renderSubjectTotals();
        renderSubjectTotalsPreview();
    }
    function queuePendingSession(itemOrSubj, durationSec, completedAt) {
        var item = (typeof itemOrSubj === 'object' && itemOrSubj !== null)
            ? itemOrSubj
            : { subject: itemOrSubj, durationSec: durationSec, completedAt: completedAt };
        if (!item || !(Number(item.durationSec) >= 1)) return;
        var uid = item.uid || (currentUser ? currentUser.uid : '');
        var endAt = Core.getMessageTime(item.completedAt) || nowMs();
        var sid = item.sessionId || ('sess_' + (uid || 'anon') + '_' + (item.startedAt || endAt) + '_' + Math.floor(item.durationSec));
        var payload = {
            sessionId: sid,
            uid: uid,
            subject: String(item.subject || 'Study').trim() || 'Study',
            mode: item.mode === 'stopwatch' ? 'stopwatch' : 'countdown',
            startedAt: Number(item.startedAt) || Math.max(0, endAt - Math.floor(item.durationSec) * 1000),
            plannedDurationSec: Number(item.plannedDurationSec) || Math.floor(item.durationSec),
            durationSec: Math.floor(item.durationSec),
            completedAt: endAt,
            userName: item.userName || (userProfile && userProfile.name) || 'Student',
            showInFeed: item.showInFeed !== false
        };
        var arr = scStore.getJSON(PENDING_SESSIONS_KEY, []);
        if (!Array.isArray(arr)) arr = [];
        if (arr.some(function (x) { return x && x.sessionId === sid; })) return;
        arr.push(payload);
        scStore.setJSON(PENDING_SESSIONS_KEY, arr);
    }
    function removePendingSessionById(sid) {
        if (!sid) return;
        var arr = scStore.getJSON(PENDING_SESSIONS_KEY, []);
        if (!Array.isArray(arr) || !arr.length) return;
        var next = arr.filter(function (x) { return x && x.sessionId !== sid; });
        if (next.length !== arr.length) scStore.setJSON(PENDING_SESSIONS_KEY, next);
    }
    function flushPendingSessions() {
        if (!currentUser) return Promise.resolve();
        var arr = scStore.getJSON(PENDING_SESSIONS_KEY, []);
        if (!Array.isArray(arr) || !arr.length) return Promise.resolve();
        var uid = currentUser.uid;
        var myItems = arr.filter(function (s) {
            return s && s.durationSec >= 1 && (!s.uid || s.uid === uid);
        });
        if (!myItems.length) return Promise.resolve();

        return myItems.reduce(function (chain, s) {
            return chain.then(function () {
                var endMs = Core.getMessageTime(s.completedAt) || nowMs();
                var sid = s.sessionId || ('sess_' + uid + '_' + (s.startedAt || endMs) + '_' + Math.floor(s.durationSec));
                return finalizeStudySession(sid, endMs, 'completed', s.durationSec, s).then(function () {
                    removePendingSessionById(sid);
                }).catch(function () {});
            });
        }, Promise.resolve());
    }

    function applySessionsSnap(snap) {
        if (!snap) return;
        var fromCache = !!(snap.metadata && snap.metadata.fromCache);
        if (!fromCache) {
            sessionsServerSettled = true;
        } else if (!sessionsServerSettled && snap.empty && sessions.length > 0) {
            return;
        }

        var rawDocs = [];
        var seen = {};
        snap.forEach(function (d) {
            if (seen[d.id]) return;
            seen[d.id] = true;
            rawDocs.push({ id: d.id, data: d.data() || {} });
        });

        var uid = currentUser ? currentUser.uid : '';
        var summary = (Metrics && typeof Metrics.computeUserStudySummary === 'function')
            ? Metrics.computeUserStudySummary(rawDocs, uid, nowMs())
            : null;

        if (summary) {
            lastSummary = summary;
            sessions = summary.keptSessions.map(function (s) {
                return {
                    id: s.id,
                    clientSessionKey: s.clientSessionKey,
                    subject: s.subject,
                    durationSec: s.durationSec,
                    completedAt: s.completedAt,
                    startedAt: s.startedAt,
                    mode: s.mode
                };
            });
        } else {
            var next = [];
            rawDocs.forEach(function (d) {
                var v = d.data || {};
                if (v.duplicate === true || v.status === 'running' || v.status === 'stopped' || v.status === 'cancelled') return;
                var dur = Number(v.durationSec) || 0;
                if (dur <= 0) return;
                next.push({
                    id: d.id,
                    subject: v.subject || 'Study',
                    durationSec: dur,
                    completedAt: Core.getMessageTime(v.completedAt || v.endedAt || v.startedAt),
                    startedAt: Core.getMessageTime(v.startedAt),
                    mode: v.mode || 'countdown'
                });
            });
            next.sort(function (a, b) {
                if ((b.completedAt || 0) !== (a.completedAt || 0)) return (b.completedAt || 0) - (a.completedAt || 0);
                return (b.startedAt || 0) - (a.startedAt || 0);
            });
            sessions = next;
        }

        sessionsLoadedFromCloud = true;
        if (!fromCache) {
            syncSubjectTotalsFromSessions(sessions);
        }
        renderAll();
        if (feedReady && Feed && Feed.onLangChanged) {
            Feed.onLangChanged();
        }
    }

    function loadSessions(forceServer) {
        if (!currentUser) return Promise.resolve();
        // Single-field query (uid == currentUser.uid) requires ZERO composite indexes
        var q = db.collection('studySessions').where('uid', '==', currentUser.uid);

        if (isBasicMode()) {
            if (sessionsUnsub) { sessionsUnsub(); sessionsUnsub = null; }
            var req = forceServer ? q.get({ source: 'server' }).catch(function () { return q.get(); }) : q.get();
            return req.then(applySessionsSnap).catch(function () {});
        }

        if (!sessionsUnsub) {
            sessionsUnsub = q.onSnapshot(function (snap) {
                applySessionsSnap(snap);
            }, function () {});
        }
        if (forceServer) {
            return q.get({ source: 'server' }).then(applySessionsSnap).catch(function () {});
        }
        return Promise.resolve();
    }

    function finalizeStudySession(sessionId, endedAtMs, targetStatus, overrideDurationSec, fallbackMeta) {
        if (!currentUser || !sessionId) return Promise.resolve({ alreadyFinalized: true, durSec: 0 });
        if (finalizedSessionIds[sessionId] && targetStatus === 'completed') {
            return Promise.resolve({ alreadyFinalized: true, durSec: 0 });
        }
        if (inflightFinalizations[sessionId]) {
            return inflightFinalizations[sessionId];
        }

        var uid = currentUser.uid;
        var sessionRef = db.collection('studySessions').doc(sessionId);
        var userRef = db.collection('users').doc(uid);
        var endMs = Core.getMessageTime(endedAtMs) || nowMs();

        var txPromise = db.runTransaction(function (tx) {
            return tx.get(sessionRef).then(function (sessSnap) {
                var s;
                var existed = sessSnap.exists;
                if (existed) {
                    s = sessSnap.data() || {};
                    if (s.duplicate === true) {
                        return { alreadyFinalized: true, durSec: 0, subject: s.subject || 'Study' };
                    }
                    if (s.finalized === true || s.status === 'completed' || s.status === 'stopped' || s.status === 'cancelled') {
                        return { alreadyFinalized: true, durSec: Number(s.durationSec) || 0, subject: s.subject || 'Study' };
                    }
                } else {
                    if (targetStatus === 'stopped' || targetStatus === 'cancelled' || !fallbackMeta || !(Number(fallbackMeta.durationSec) >= 1)) {
                        return { alreadyFinalized: true, durSec: 0 };
                    }
                    s = {
                        uid: uid,
                        userName: fallbackMeta.userName || (userProfile && userProfile.name) || 'Student',
                        subject: fallbackMeta.subject || 'Study',
                        mode: fallbackMeta.mode === 'stopwatch' ? 'stopwatch' : 'countdown',
                        startedAt: Number(fallbackMeta.startedAt) || Math.max(0, endMs - Number(fallbackMeta.durationSec) * 1000),
                        plannedDurationSec: Number(fallbackMeta.plannedDurationSec) || Number(fallbackMeta.durationSec),
                        accumulatedPausedMs: 0,
                        pausedAt: 0,
                        feedCredited: false,
                        showInFeed: fallbackMeta.showInFeed !== false
                    };
                }

                var mode = s.mode === 'stopwatch' ? 'stopwatch' : 'countdown';
                var startedAt = Core.getMessageTime(s.startedAt) || endMs;
                var accPause = Number(s.accumulatedPausedMs) || 0;
                var pausedAt = Core.getMessageTime(s.pausedAt) || 0;
                var calcEnd = pausedAt ? Math.min(endMs, pausedAt) : endMs;
                var rawElapsed = Math.max(0, Math.floor((calcEnd - startedAt - accPause) / 1000));
                var durSec = typeof overrideDurationSec === 'number'
                    ? Math.max(0, Math.floor(overrideDurationSec))
                    : (mode === 'countdown' && targetStatus === 'completed' && s.plannedDurationSec
                        ? Math.max(1, Math.min(Number(s.plannedDurationSec), rawElapsed || Number(s.plannedDurationSec)))
                        : rawElapsed);

                if (targetStatus === 'stopped' || targetStatus === 'cancelled' || durSec < 1) {
                    if (existed) {
                        tx.update(sessionRef, {
                            status: 'cancelled',
                            endedAt: endMs,
                            completedAt: endMs,
                            durationSec: 0,
                            finalized: true
                        });
                    }
                    return { alreadyFinalized: false, durSec: 0, subject: s.subject || 'Study', status: 'cancelled' };
                }

                var tk = dateKey(endMs);
                var yKey = yesterdayKey(endMs);
                var subj = String(s.subject || 'Study').trim() || 'Study';
                var cleanSubj = sanitizeFeedSubject(subj);
                var feedRef = db.collection('studyFeed').doc(tk).collection('entries').doc(uid);
                var canonKey = String(s.clientSessionKey || sessionId);

                return tx.get(userRef).then(function (uSnap) {
                    var uData = uSnap.exists ? (uSnap.data() || {}) : {};
                    var last = uData.lastStudyDate || '';
                    var streak = Number(uData.streak) || 0;
                    var shouldAdvanceStreak = (!last || tk >= last);
                    if (shouldAdvanceStreak && last !== tk) {
                        streak = (last === yKey) ? (streak + 1) : 1;
                    }
                    var shouldCreditFeed = !s.feedCredited && uData.showInFeed !== false && s.showInFeed !== false;

                    var readFeedPromise = shouldCreditFeed ? tx.get(feedRef) : Promise.resolve(null);
                    return readFeedPromise.then(function (fSnap) {
                        var sessionPayload = {
                            status: 'completed',
                            endedAt: endMs,
                            completedAt: endMs,
                            durationSec: durSec,
                            finalized: true,
                            feedCredited: shouldCreditFeed ? true : !!s.feedCredited,
                            clientSessionKey: canonKey
                        };
                        if (existed) {
                            tx.update(sessionRef, sessionPayload);
                        } else {
                            tx.set(sessionRef, Object.assign({
                                uid: uid,
                                userName: s.userName || 'Student',
                                subject: subj,
                                mode: mode,
                                startedAt: startedAt,
                                plannedDurationSec: Number(s.plannedDurationSec) || durSec,
                                pausedAt: null,
                                accumulatedPausedMs: 0,
                                lastHeartbeat: endMs,
                                showInFeed: s.showInFeed !== false
                            }, sessionPayload));
                        }

                        var userPatch = { totalStudySeconds: FV.increment(durSec) };
                        if (shouldAdvanceStreak) {
                            userPatch.lastStudyDate = tk;
                            userPatch.streak = streak;
                        }
                        tx.set(userRef, userPatch, { merge: true });

                        if (shouldCreditFeed) {
                            if (fSnap && fSnap.exists) {
                                var fData = fSnap.data() || {};
                                var credited = Array.isArray(fData.creditedSessionIds) ? fData.creditedSessionIds : [];
                                var alreadyCreditedFeed = credited.indexOf(sessionId) !== -1 || credited.indexOf(canonKey) !== -1;
                                if (!alreadyCreditedFeed) {
                                    var nextCredited = credited.slice(-149);
                                    nextCredited.push(sessionId);
                                    if (canonKey && canonKey !== sessionId && nextCredited.indexOf(canonKey) === -1) {
                                        nextCredited.push(canonKey);
                                    }
                                    var feedPatch = {
                                        name: uData.name || s.userName || 'Student',
                                        photoData: uData.photoData || '',
                                        streak: streak,
                                        totalSec: FV.increment(durSec),
                                        sessionsCount: FV.increment(1),
                                        lastSubject: subj,
                                        creditedSessionIds: nextCredited,
                                        showInFeed: true,
                                        updatedAt: endMs
                                    };
                                    feedPatch['subjects.' + cleanSubj] = FV.increment(durSec);
                                    tx.update(feedRef, feedPatch);
                                }
                            } else {
                                var subjectsInit = {};
                                subjectsInit[cleanSubj] = durSec;
                                var initCredited = [sessionId];
                                if (canonKey && canonKey !== sessionId) initCredited.push(canonKey);
                                tx.set(feedRef, {
                                    uid: uid,
                                    name: uData.name || s.userName || 'Student',
                                    photoData: uData.photoData || '',
                                    streak: streak,
                                    totalSec: durSec,
                                    sessionsCount: 1,
                                    lastSubject: subj,
                                    subjects: subjectsInit,
                                    creditedSessionIds: initCredited,
                                    showInFeed: true,
                                    updatedAt: endMs
                                }, { merge: true });
                            }
                        }

                        return {
                            alreadyFinalized: false,
                            durSec: durSec,
                            subject: subj,
                            streak: streak,
                            dateKey: tk,
                            status: 'completed'
                        };
                    });
                });
            });
        }).then(function (res) {
            markSessionFinalizedLocally(sessionId);
            removePendingSessionById(sessionId);
            if (!res) return res;
            try {
                if (!res.alreadyFinalized && res.durSec > 0) {
                    var prevTodaySec = getDayTotal(todayKey());
                    var dailyGoalMin = parseInt($('scGoalInput').value, 10) || 120;
                    var dailyGoalSec = dailyGoalMin * 60;

                    if (userProfile) {
                        if (!userProfile.lastStudyDate || (res.dateKey && res.dateKey >= userProfile.lastStudyDate)) {
                            userProfile.lastStudyDate = res.dateKey || todayKey();
                            userProfile.streak = res.streak || userProfile.streak || 1;
                        }
                        userProfile.totalStudySeconds = (userProfile.totalStudySeconds || 0) + res.durSec;
                    }
                    addSubjectTotal(res.subject, res.durSec);
                    renderSubjectTotals();
                    renderSubjectTotalsPreview();

                    if (window.AndroidBridge && typeof window.AndroidBridge.syncStudyProgress === 'function') {
                        window.AndroidBridge.syncStudyProgress(res.dateKey || todayKey(), res.streak || 1);
                    }
                    if (prevTodaySec < dailyGoalSec && (prevTodaySec + res.durSec) >= dailyGoalSec) {
                        if (window.AndroidBridge && typeof window.AndroidBridge.showGeneralNotification === 'function') {
                            window.AndroidBridge.showGeneralNotification(
                                t('timer.goalAchievedTitle'),
                                t('timer.goalAchievedBody', { time: fmtDurationFull(dailyGoalSec) }),
                                'dashboard'
                            );
                        }
                    }
                    sendNotification(
                        t('timer.sessionNotifTitle'),
                        t('timer.sessionNotifBody', { subject: subjText(res.subject), time: fmtDuration(res.durSec) })
                    );
                }
                if (currentUser) {
                    liveStartedAtSentSid = '';
                    delete liveDisplayFloor[currentUser.uid];
                    db.collection(LIVE_COLLECTION).doc(currentUser.uid).delete().catch(function () {});
                }
                if (isBasicMode()) loadSessions(true);
                refreshDailyLeaderboard();
            } catch (uiErr) {
                console.warn('Post-finalize UI update warning:', uiErr);
            }
            return res;
        }).catch(function (err) {
            if (targetStatus === 'completed' && typeof overrideDurationSec === 'number' && overrideDurationSec >= 1) {
                queuePendingSession(Object.assign({}, fallbackMeta || {}, {
                    sessionId: sessionId,
                    uid: uid,
                    durationSec: overrideDurationSec,
                    completedAt: endMs
                }));
            }
            throw err;
        });

        inflightFinalizations[sessionId] = txPromise;
        var clearLock = function () { delete inflightFinalizations[sessionId]; };
        txPromise.then(clearLock, clearLock);
        return txPromise;
    }

    function saveSession(subject, durationSec, completedAt, explicitSessionId, extraMeta) {
        completedAt = Core.getMessageTime(completedAt) || nowMs();
        if (!subject) subject = 'Study';
        if (!durationSec || durationSec < 1) return Promise.resolve();
        var uid = currentUser ? currentUser.uid : '';
        var dur = Math.floor(durationSec);
        var sid = explicitSessionId || ('sess_' + (uid || 'local') + '_' + ((extraMeta && extraMeta.startedAt) || completedAt) + '_' + dur);

        var meta = Object.assign({
            sessionId: sid,
            uid: uid,
            subject: subject,
            mode: timerState.mode || 'countdown',
            startedAt: (extraMeta && extraMeta.startedAt) || Math.max(0, completedAt - dur * 1000),
            plannedDurationSec: (extraMeta && extraMeta.plannedDurationSec) || dur,
            durationSec: dur,
            completedAt: completedAt,
            userName: (userProfile && userProfile.name) || 'Student',
            showInFeed: !(userProfile && userProfile.showInFeed === false)
        }, extraMeta || {});

        if (!currentUser) {
            addSubjectTotal(subject, dur);
            renderSubjectTotals();
            renderSubjectTotalsPreview();
            queuePendingSession(meta);
            return Promise.resolve();
        }

        return finalizeStudySession(sid, completedAt, 'completed', dur, meta).catch(function () {});
    }

    function getDayTotal(dateKeyStr) {
        if (sessionsLoadedFromCloud && lastSummary && lastSummary.byDate) {
            return (lastSummary.byDate[dateKeyStr] && lastSummary.byDate[dateKeyStr].totalSec) || 0;
        }
        return sessions.filter(function (s) {
            return dateKey(s.completedAt) === dateKeyStr;
        }).reduce(function (sum, s) { return sum + (s.durationSec || 0); }, 0);
    }
    function getWeekTotal() {
        if (sessionsLoadedFromCloud && lastSummary) return lastSummary.weekSec || 0;
        var ws = weekStartMs(nowMs());
        return sessions.filter(function (s) { return (s.completedAt || 0) >= ws; })
            .reduce(function (sum, s) { return sum + (s.durationSec || 0); }, 0);
    }
    function getMonthTotal() {
        if (sessionsLoadedFromCloud && lastSummary) return lastSummary.monthSec || 0;
        var ms = monthStartMs(nowMs());
        return sessions.filter(function (s) { return (s.completedAt || 0) >= ms; })
            .reduce(function (sum, s) { return sum + (s.durationSec || 0); }, 0);
    }
    function getTopSubject() {
        if (sessionsLoadedFromCloud && lastSummary) return lastSummary.topSubject || null;
        var map = {};
        sessions.forEach(function (s) { map[s.subject] = (map[s.subject] || 0) + s.durationSec; });
        var best = null, max = 0;
        for (var k in map) { if (map[k] > max) { max = map[k]; best = k; } }
        return best;
    }

    function formatSessionDate(ts) {
        var key = dateKey(ts);
        var tk = todayKey();
        if (key === tk) return t('time.today');
        var yKey = yesterdayKey(tk);
        if (key === yKey) return t('time.yesterday');
        var parts = I18n.dhakaCalendarParts ? I18n.dhakaCalendarParts(ts) : null;
        if (parts) return digits(Core.pad(parts.day) + '/' + Core.pad(parts.month));
        var d = new Date(ts);
        return digits(Core.pad(d.getDate()) + '/' + Core.pad(d.getMonth() + 1));
    }

    function renderAll() {
        var todayTotal = getDayTotal(todayKey());
        var canonStreak = (sessionsLoadedFromCloud && lastSummary)
            ? (lastSummary.streak || 0)
            : ((userProfile && userProfile.streak) || 0);
        var canonTotal = (sessionsLoadedFromCloud && lastSummary)
            ? (lastSummary.totalSec || 0)
            : ((userProfile && userProfile.totalStudySeconds) || 0);

        if ($('scStatToday')) $('scStatToday').textContent = fmtDuration(todayTotal);
        if ($('scStatStreak')) $('scStatStreak').textContent = digits(canonStreak) + ' ' + t('dash.daysUnit');
        if ($('scStatTotal')) $('scStatTotal').textContent = fmtDuration(canonTotal);
        if ($('scStatSessions')) animateIntCount($('scStatSessions'), sessions.length);

        renderGoal();
        renderRecent();
        renderDailyLeaderboard();
        if ($('scPageHistory') && $('scPageHistory').classList.contains('active')) renderHistory();
        if ($('scPageChallenge') && $('scPageChallenge').classList.contains('active')) renderChallenge();
        if ($('scPageProfile') && $('scPageProfile').classList.contains('active')) renderProfile();
        try { if (window.HamjaAds && typeof window.HamjaAds.sync === 'function') window.HamjaAds.sync(); } catch (e) {}
    }

    function renderRecent() {
        var el = $('scRecentSessions');
        if (!el) return;
        if (!sessions.length) {
            el.innerHTML = '<div class="sc-empty"><i class="fas fa-hourglass-start"></i><p>' + escapeHtml(t('dash.recentEmpty')) + '</p></div>';
            return;
        }
        el.innerHTML = '';
        sessions.slice(0, 5).forEach(function (s) {
            var when = formatSessionDate(s.completedAt);
            var div = document.createElement('div');
            div.className = 'sc-item';
            div.innerHTML =
                '<div class="sc-item-avatar"><i class="fas fa-book"></i></div>' +
                '<div class="sc-item-info"><div class="sc-item-name">' + escapeHtml(subjText(s.subject)) + '</div><div class="sc-item-meta">' + escapeHtml(when) + '</div></div>' +
                '<div style="font-weight:700;color:var(--green);">' + escapeHtml(fmtDuration(s.durationSec)) + '</div>';
            el.appendChild(div);
        });
    }

    function renderHistory() {
        if ($('scHiToday')) $('scHiToday').textContent = fmtDuration(getDayTotal(todayKey()));
        if ($('scHiWeek')) $('scHiWeek').textContent = fmtDuration(getWeekTotal());
        if ($('scHiMonth')) $('scHiMonth').textContent = fmtDuration(getMonthTotal());
        var top = getTopSubject();
        if ($('scHiTop')) $('scHiTop').textContent = top ? subjText(top) : '—';

        var el = $('scHistoryList');
        if (!el) return;
        if (!sessions.length) {
            el.innerHTML = '<div class="sc-empty"><i class="fas fa-clock-rotate-left"></i><p>' + escapeHtml(t('history.empty')) + '</p></div>';
            return;
        }
        el.innerHTML = '';
        var tk = todayKey();
        var yKey = yesterdayKey(tk);
        sessions.forEach(function (s) {
            var dk = dateKey(s.completedAt);
            var parts = I18n.dhakaCalendarParts ? I18n.dhakaCalendarParts(s.completedAt) : null;
            var d = new Date(s.completedAt);
            var when = dk === tk
                ? t('time.today')
                : (dk === yKey
                    ? t('time.yesterday')
                    : digits(parts
                        ? (Core.pad(parts.day) + '/' + Core.pad(parts.month) + '/' + parts.year)
                        : (Core.pad(d.getDate()) + '/' + Core.pad(d.getMonth() + 1) + '/' + d.getFullYear())));
            var div = document.createElement('div');
            div.className = 'sc-item';
            div.innerHTML =
                '<div class="sc-item-avatar"><i class="fas fa-book"></i></div>' +
                '<div class="sc-item-info"><div class="sc-item-name">' + escapeHtml(subjText(s.subject)) + '</div><div class="sc-item-meta">' + escapeHtml(when) + '</div></div>' +
                '<div style="font-weight:700;color:var(--green);">' + escapeHtml(fmtDuration(s.durationSec)) + '</div>';
            el.appendChild(div);
        });
    }

    function renderGoal() {
        var goalInp = $('scGoalInput');
        var daily = (goalInp ? parseInt(goalInp.value, 10) : 120) || 120;
        var dailySec = daily * 60;
        var todaySec = getDayTotal(todayKey());
        var pct = Math.min(100, Math.round((todaySec / dailySec) * 100));
        var targetFmt = fmtDuration(dailySec);

        if ($('scGoalLabel')) $('scGoalLabel').textContent = t('dash.dailyGoalPrefix') + targetFmt;
        if ($('scGoalPercent')) $('scGoalPercent').textContent = digits(pct) + '%';
        if ($('scGoalFill')) $('scGoalFill').style.width = pct + '%';
        if ($('scGoalProgress')) $('scGoalProgress').textContent = fmtDuration(todaySec) + ' / ' + targetFmt;

        var ring = $('scGoalRingFill');
        var ringPct = $('scGoalRingPct');
        if (ring) {
            var circ = 201.06;
            ring.setAttribute('stroke-dashoffset', String(circ * (1 - pct / 100)));
        }
        if (ringPct) ringPct.textContent = digits(pct) + '%';
    }

    function renderChallenge() {
        var goalInp = $('scGoalInput');
        var daily = (goalInp ? parseInt(goalInp.value, 10) : 120) || 120;
        var dailySec = daily * 60;
        var todaySec = getDayTotal(todayKey());
        var pct = Math.min(100, Math.round((todaySec / dailySec) * 100));
        if ($('scChGoalLabel')) $('scChGoalLabel').textContent = fmtDuration(todaySec) + ' / ' + fmtDuration(dailySec);
        if ($('scChGoalPct')) $('scChGoalPct').textContent = digits(pct) + '%';
        if ($('scChGoalFill')) $('scChGoalFill').style.width = pct + '%';

        var grid = $('scStreakGrid');
        if (!grid) return;
        grid.innerHTML = '';
        var refNow = nowMs();
        var dayNames = I18n.isBn() ? ['র', 'সো', 'ম', 'বু', 'বৃ', 'শু', 'শ'] : ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
        for (var i = 6; i >= 0; i--) {
            var dayMs = refNow - i * 86400000;
            var parts = I18n.dhakaCalendarParts ? I18n.dhakaCalendarParts(dayMs) : null;
            var dk = parts ? parts.dateKey : dateKey(dayMs);
            var wd = parts ? parts.weekday : new Date(dayMs).getDay();
            var has = getDayTotal(dk) > 0;
            var div = document.createElement('div');
            div.className = 'sc-streak-day' + (has ? ' done' : '') + (i === 0 ? ' today' : '');
            div.innerHTML = '<span>' + (has ? '🔥' : '·') + '</span>' + dayNames[wd];
            grid.appendChild(div);
        }
        var canonStreak = (sessionsLoadedFromCloud && lastSummary)
            ? (lastSummary.streak || 0)
            : ((userProfile && userProfile.streak) || 0);
        if ($('scStreakNum')) $('scStreakNum').textContent = digits(canonStreak) + ' ' + t('dash.daysUnit');
    }

    $('scSaveGoalBtn').addEventListener('click', function () {
        var v = parseInt($('scGoalInput').value, 10);
        if (!v || v < 10) { showToast(t('challenge.minGoalErr'), 'error'); return; }
        db.collection('studyGoals').doc(currentUser.uid).set({ dailyMinutes: v }, { merge: true })
            .then(function () { showToast(t('challenge.goalSaved'), 'success'); renderAll(); })
            .catch(function () { showToast(t('challenge.saveErr'), 'error'); });
    });

    // Daily Leaderboard
    function scDlbSubjectLine(subjects) {
        var keys = Object.keys(subjects || {});
        if (!keys.length) return t('dash.lbNoStudy');
        keys.sort(function (a, b) { return subjects[b] - subjects[a]; });
        var parts = keys.slice(0, 3).map(function (k) { return escapeHtml(subjText(k)) + ' ' + escapeHtml(fmtDuration(subjects[k])); });
        return '📚 ' + parts.join(' • ') + (keys.length > 3 ? ' +' + digits(keys.length - 3) : '');
    }

    function scDlbRowHtml(r, rank, maxTotal) {
        var pct = maxTotal > 0 ? Math.max(2, Math.round((r.total / maxTotal) * 100)) : 0;
        var isTop = rank <= 3;
        var cls = 'sc-dlb-row' + (isTop ? ' rank-' + rank : '') + (r.me ? ' me' : '');
        var badge = isTop
            ? '<div class="sc-dlb-medal">' + (rank === 1 ? '🥇' : rank === 2 ? '🥈' : '🥉') + '</div>'
            : '<div class="sc-dlb-rank">' + escapeHtml(digits(rank)) + '</div>';
        return '<div class="' + cls + '">' + badge +
            '<div class="sc-dlb-info">' +
                '<div class="sc-dlb-name">' + escapeHtml(r.name) + (r.me ? '<span class="sc-dlb-you-tag">' + escapeHtml(t('app.youTag')) + '</span>' : '') + '</div>' +
                '<div class="sc-dlb-subjects">' + scDlbSubjectLine(r.subjects) + '</div>' +
                '<div class="sc-dlb-bar"><i style="width:' + pct + '%;"></i></div>' +
            '</div>' +
            '<div class="sc-dlb-total">' + escapeHtml(fmtDuration(r.total)) + '</div></div>';
    }

    function computeDailyLeaderboardData(completedDocs, runningDocs, startOfDay, curNow) {
        var allCompleted = (completedDocs || []).slice();
        if (currentUser && Array.isArray(sessions)) {
            sessions.forEach(function (s) {
                if (!s || !s.id) return;
                if ((s.completedAt || 0) >= startOfDay && (s.durationSec || 0) > 0) {
                    allCompleted.push({
                        id: s.id,
                        data: {
                            uid: currentUser.uid,
                            subject: s.subject,
                            durationSec: s.durationSec,
                            completedAt: s.completedAt,
                            startedAt: s.startedAt,
                            mode: s.mode || 'countdown',
                            finalized: true,
                            clientSessionKey: s.clientSessionKey || s.id
                        }
                    });
                }
            });
        }

        if (Metrics && typeof Metrics.computeLeaderboardTotals === 'function') {
            dailyLbData = Metrics.computeLeaderboardTotals(allCompleted, runningDocs || [], startOfDay, curNow, dateKey(curNow));
        } else {
            dailyLbData = {};
        }
        renderDailyLeaderboard();
    }

    function refreshDailyLeaderboard() {
        if (!currentUser) return;
        var reqId = ++lbReqSeq;
        var curNow = nowMs();
        var startOfDay = (I18n.dhakaDayRangeMs ? I18n.dhakaDayRangeMs(curNow).startMs : 0);
        if (!startOfDay) {
            var dFallback = new Date(curNow + 6 * 3600 * 1000);
            startOfDay = Date.UTC(dFallback.getUTCFullYear(), dFallback.getUTCMonth(), dFallback.getUTCDate()) - 6 * 3600 * 1000;
        }
        var uids = uniqueFriendAndMeUids();
        var chunks = chunkArray(uids, 10);

        var getOpts = { source: 'server' };
        var completedPromises = chunks.map(function (chunk) {
            var q = db.collection('studySessions')
                .where('uid', 'in', chunk)
                .where('completedAt', '>=', startOfDay)
                .limit(200);
            return q.get(getOpts).catch(function () { return q.get(); });
        });
        var runningPromises = chunks.map(function (chunk) {
            var q = db.collection('studySessions')
                .where('uid', 'in', chunk)
                .where('status', '==', 'running')
                .limit(20);
            return q.get(getOpts).catch(function () { return q.get(); });
        });

        Promise.all([Promise.all(completedPromises), Promise.all(runningPromises)]).then(function (both) {
            if (reqId !== lbReqSeq) return;
            var compDocs = [], runDocs = [];
            both[0].forEach(function (snap) {
                snap.forEach(function (d) { compDocs.push({ id: d.id, data: d.data() || {} }); });
            });
            both[1].forEach(function (snap) {
                snap.forEach(function (d) { runDocs.push({ id: d.id, data: d.data() || {} }); });
            });
            computeDailyLeaderboardData(compDocs, runDocs, startOfDay, curNow);
        }).catch(function () {
            // Index-free fallback: single-field per-UID queries never require composite indexes
            Promise.all(uids.map(function (u) {
                var q = db.collection('studySessions').where('uid', '==', u);
                return q.get(getOpts).catch(function () { return q.get().catch(function () { return null; }); });
            })).then(function (snaps) {
                if (reqId !== lbReqSeq) return;
                var anyValid = false;
                var compDocs = [], runDocs = [];
                snaps.forEach(function (snap) {
                    if (!snap) return;
                    anyValid = true;
                    snap.forEach(function (d) {
                        var v = d.data() || {};
                        if (v.duplicate === true) return;
                        if (v.status === 'running' && v.finalized !== true) {
                            runDocs.push({ id: d.id, data: v });
                        } else if (v.status !== 'stopped' && v.status !== 'cancelled') {
                            var compAt = Core.getMessageTime(v.completedAt || v.endedAt || v.startedAt);
                            if (compAt >= startOfDay) {
                                compDocs.push({ id: d.id, data: v });
                            }
                        }
                    });
                });
                if (!anyValid && dailyLbData !== null) return;
                computeDailyLeaderboardData(compDocs, runDocs, startOfDay, curNow);
            }).catch(function () {
                if (reqId === lbReqSeq && dailyLbData === null) {
                    computeDailyLeaderboardData([], [], startOfDay, curNow);
                }
            });
        });
    }

    function renderDailyLeaderboard() {
        var el = $('scDlbBody');
        if (!el || !currentUser) return;
        if (dailyLbData === null) {
            el.innerHTML = '<div class="sc-skeleton" style="height:62px;margin-bottom:8px;"></div><div class="sc-skeleton" style="height:62px;"></div>';
            return;
        }
        var participants = [{ uid: currentUser.uid, name: (userProfile && userProfile.name) || t('app.you'), me: true }];
        friends.forEach(function (uid) {
            var p = friendProfiles[uid] || UserCache.peek(uid) || {};
            participants.push({ uid: uid, name: p.name || p.username || t('app.friendFallback'), me: false });
        });
        var rows = participants.map(function (p) {
            var d = dailyLbData[p.uid] || { total: 0, subjects: {} };
            return { uid: p.uid, name: p.name, me: p.me, total: d.total || 0, subjects: d.subjects || {} };
        }).filter(function (r) { return r.total > 0 || r.me; });
        rows.sort(function (a, b) {
            if (b.total !== a.total) return b.total - a.total;
            var nm = String(a.name).localeCompare(String(b.name));
            return nm !== 0 ? nm : String(a.uid).localeCompare(String(b.uid));
        });

        if (!rows.some(function (r) { return r.total > 0; })) {
            el.innerHTML = '<div class="sc-empty" style="padding:22px 12px;"><i class="fas fa-trophy"></i><p>' + escapeHtml(t('dash.lbEmpty')).replace(/\n/g, '<br>') + '</p></div>';
            return;
        }
        var maxTotal = rows.reduce(function (m, r) { return Math.max(m, r.total); }, 0);
        var html = '<div class="sc-dlb-podium">';
        rows.slice(0, Math.min(3, rows.length)).forEach(function (r, i) { html += scDlbRowHtml(r, i + 1, maxTotal); });
        html += '</div>';
        if (rows.length > 3) {
            html += '<div class="sc-dlb-list" style="margin-top:9px;">';
            rows.slice(3).forEach(function (r, i) { html += scDlbRowHtml(r, i + 4, maxTotal); });
            html += '</div>';
        }
        var myIdx = 0;
        rows.forEach(function (r, i) { if (r.me) myIdx = i; });
        var me = rows[myIdx];
        var gapHtml = myIdx === 0
            ? '<div class="sc-dlb-you-gap"><i class="fas fa-crown"></i> ' + escapeHtml(t('dash.lbFirstHint')) + '</div>'
            : (myIdx > 2 && rows[2] && rows[2].total > me.total
                ? '<div class="sc-dlb-you-gap"><i class="fas fa-arrow-up"></i> ' + escapeHtml(t('dash.lbTop3Hint', { time: fmtDuration(rows[2].total - me.total) })) + '</div>'
                : '');
        html += '<div class="sc-dlb-you"><div class="sc-dlb-you-left"><span>' + escapeHtml(t('dash.lbYourRank')) + '</span><span class="sc-dlb-you-rank">#' + escapeHtml(digits(myIdx + 1)) + '</span></div>' +
            '<div class="sc-dlb-you-time">' + escapeHtml(fmtDuration(me.total)) + '</div></div>' + gapHtml;
        el.innerHTML = html;
    }

    if ($('scDlbRefresh')) {
        $('scDlbRefresh').addEventListener('click', function () {
            Core.haptic('tap');
            var b = $('scDlbRefresh');
            b.classList.add('spinning');
            dailyLbData = null;
            renderDailyLeaderboard();
            refreshDailyLeaderboard();
            setTimeout(function () { b.classList.remove('spinning'); }, 800);
        });
    }

    // Timer Logic & Native Foreground Service Sync (Timestamp-Driven)
    function saveTimerState() {
        scStore.setJSON(TIMER_STATE_KEY, {
            mode: timerState.mode || 'countdown',
            sessionId: timerState.sessionId || null,
            subject: timerState.subject,
            totalSec: timerState.totalSec,
            remainSec: timerState.remainSec,
            running: timerState.running,
            endAt: timerState.endAt,
            startedAt: timerState.startedAt,
            pausedAt: timerState.pausedAt || null,
            accumulatedPausedMs: timerState.accumulatedPausedMs || 0,
            lastHeartbeat: timerState.lastHeartbeat || 0,
            notified: !!timerState.notified
        });
    }

    function loadSoundPref() {
        soundOn = scStore.get(TIMER_SOUND_KEY, '0') === '1';
        updateSoundUI();
    }
    function saveSoundPref() {
        scStore.set(TIMER_SOUND_KEY, soundOn ? '1' : '0');
    }

    function getEffectiveEndMs() {
        if (!timerState.startedAt || timerState.mode === 'stopwatch') return 0;
        return timerState.startedAt + (timerState.totalSec * 1000) + (timerState.accumulatedPausedMs || 0);
    }

    function getElapsedSec() {
        if (!timerState.startedAt) return 0;
        var refMs = timerState.running ? nowMs() : (timerState.pausedAt || nowMs());
        var elapsed = Math.max(0, Math.floor((refMs - timerState.startedAt - (timerState.accumulatedPausedMs || 0)) / 1000));
        if (timerState.mode === 'countdown' && timerState.totalSec > 0) {
            return Math.min(timerState.totalSec, elapsed);
        }
        return elapsed;
    }

    function getLiveRemainSec() {
        if (timerState.mode === 'stopwatch') return 0;
        if (timerState.running && timerState.startedAt) {
            var remMs = getEffectiveEndMs() - nowMs();
            return Math.max(0, Math.ceil(remMs / 1000));
        }
        return Math.max(0, timerState.remainSec);
    }

    function getDisplaySec() {
        if (timerState.mode === 'stopwatch') {
            return timerState.startedAt ? getElapsedSec() : 0;
        }
        return timerState.startedAt ? getLiveRemainSec() : Math.max(0, timerState.remainSec);
    }

    function readTimerInputs() {
        var h = Math.max(0, parseInt($('scTimerH').value, 10) || 0);
        var m = Math.min(59, Math.max(0, parseInt($('scTimerM').value, 10) || 0));
        var s = Math.min(59, Math.max(0, parseInt($('scTimerS').value, 10) || 0));
        return h * 3600 + m * 60 + s;
    }
    function setTimerInputsFromSec(totalSec) {
        totalSec = Math.max(0, Math.floor(totalSec));
        $('scTimerH').value = Math.floor(totalSec / 3600);
        $('scTimerM').value = Math.floor((totalSec % 3600) / 60);
        $('scTimerS').value = totalSec % 60;
    }
    function syncTimerFromInputs() {
        var total = Math.max(1, readTimerInputs());
        timerState.totalSec = total;
        timerState.remainSec = total;
    }
    function markCustomPreset() {
        document.querySelectorAll('#scTimePresets .sc-chip').forEach(function (x) {
            x.classList.toggle('active', x.getAttribute('data-sec') === '0');
        });
    }
    function updateRing() {
        var circumference = 2 * Math.PI * 88;
        var el = $('scRingFill');
        if (!el) return;
        if (timerState.mode === 'stopwatch') {
            var secInMin = timerState.startedAt ? (getElapsedSec() % 60) : 0;
            var swPct = timerState.startedAt ? Math.max(0.03, secInMin / 60) : 1;
            el.setAttribute('stroke-dashoffset', circumference * (1 - swPct));
            return;
        }
        var disp = getDisplaySec();
        var pct = timerState.totalSec > 0 ? Math.max(0, Math.min(1, disp / timerState.totalSec)) : 0;
        el.setAttribute('stroke-dashoffset', circumference * (1 - pct));
    }
    function renderTimerDisplay() {
        $('scTimerDisplay').textContent = fmtTime(getDisplaySec());
        $('scTimerDisplaySubject').textContent = timerState.subject ? subjText(timerState.subject) : t('timer.selectSubject');
        updateRing();
    }
    function renderSubjectTotalsPreview() {
        var el = $('scSubjectTotalsPreview');
        if (!el) return;
        var subj = ($('scTimerSubject').value || '').trim() || timerState.subject || '';
        if (!subj) {
            el.innerHTML = '<i class="fas fa-circle-info"></i> ' + escapeHtml(t('timer.selectSubject'));
            return;
        }
        var sec = getSubjectTotals()[subj] || 0;
        el.innerHTML = sec > 0
            ? '<i class="fas fa-chart-simple" style="color:var(--primary);"></i> ' + escapeHtml(t('timer.savedPreview', { subject: subjText(subj), time: fmtDuration(sec) }))
            : '<i class="fas fa-circle-info"></i> ' + escapeHtml(t('timer.noSavedPreview', { subject: subjText(subj) }));
    }
    function renderSubjectTotals() {
        var el = $('scSubjectTotalsList');
        if (!el) return;
        var totals = getSubjectTotals();
        var keys = Object.keys(totals);
        if (!keys.length) {
            el.innerHTML = '<div class="sc-empty"><i class="fas fa-book"></i><p>' + escapeHtml(t('timer.subjectTotalsEmpty')) + '</p></div>';
            return;
        }
        keys.sort(function (a, b) { return totals[b] - totals[a]; });
        el.innerHTML = '';
        keys.forEach(function (k) {
            var div = document.createElement('div');
            div.className = 'sc-item';
            div.innerHTML = '<div class="sc-item-avatar"><i class="fas fa-book"></i></div>' +
                '<div class="sc-item-info"><div class="sc-item-name">' + escapeHtml(subjText(k)) + '</div><div class="sc-item-meta">' + escapeHtml(t('timer.totalSavedMeta')) + '</div></div>' +
                '<div style="font-weight:700;color:var(--green);white-space:nowrap;">' + escapeHtml(fmtDuration(totals[k])) + '</div>';
            el.appendChild(div);
        });
    }
    function updateSoundUI() {
        var b = $('scSoundToggle');
        if (!b) return;
        if (soundOn) {
            b.innerHTML = '<i class="fas fa-volume-high"></i> <span>' + escapeHtml(t('timer.musicOn')) + '</span>';
            b.style.background = 'var(--grad-green)';
            b.style.color = '#fff';
            b.style.borderColor = 'transparent';
        } else {
            b.innerHTML = '<i class="fas fa-volume-xmark"></i> <span>' + escapeHtml(t('timer.musicOff')) + '</span>';
            b.style.background = '';
            b.style.color = '';
            b.style.borderColor = '';
        }
    }
    function syncSubjectChips() {
        var cur = (timerState.subject || '').trim();
        document.querySelectorAll('#scSubjectChips .sc-chip').forEach(function (c) {
            c.classList.toggle('active', c.getAttribute('data-sub') === cur);
        });
    }
    function syncModeUI(started) {
        var isStopwatch = timerState.mode === 'stopwatch';
        document.querySelectorAll('#scTimerModeRow .sc-chip').forEach(function (c) {
            c.classList.toggle('active', c.getAttribute('data-mode') === (isStopwatch ? 'stopwatch' : 'countdown'));
            c.disabled = false;
            c.style.opacity = '';
        });
        if ($('scTimerDurationWrap')) $('scTimerDurationWrap').style.display = isStopwatch ? 'none' : '';
        if ($('scStopwatchHint')) $('scStopwatchHint').style.display = isStopwatch ? '' : 'none';
        if ($('scTimerAddRow')) $('scTimerAddRow').style.display = isStopwatch ? 'none' : '';
    }
    function renderTimerAll() {
        var running = !!timerState.running;
        var started = !!timerState.startedAt;
        var paused = started && !running;
        var isStopwatch = timerState.mode === 'stopwatch';
        var subjInput = $('scTimerSubject');
        if (subjInput && document.activeElement !== subjInput && timerState.subject && !switchModalOpen) {
            subjInput.value = timerState.subject;
        }
        if ($('scTimerStart')) $('scTimerStart').style.display = started ? 'none' : '';
        if ($('scTimerPause')) $('scTimerPause').style.display = running ? '' : 'none';
        if ($('scTimerResume')) $('scTimerResume').style.display = paused ? '' : 'none';
        if ($('scTimerStatus')) {
            if (isStopwatch) {
                $('scTimerStatus').textContent = running ? t('timer.stopwatchStatus') : (paused ? t('timer.stopwatchPaused') : t('timer.modeStopwatch'));
            } else {
                $('scTimerStatus').textContent = running ? t('timer.statusRunning') : (paused ? t('timer.statusPaused') : t('timer.statusReady'));
            }
        }
        if ($('scSaveRow')) $('scSaveRow').style.display = started ? '' : 'none';
        ['scTimerSubject', 'scTimerH', 'scTimerM', 'scTimerS'].forEach(function (id) {
            if ($(id)) $(id).disabled = false;
        });
        document.querySelectorAll('#scSubjectChips .sc-chip, #scTimePresets .sc-chip').forEach(function (c) {
            c.disabled = false;
            c.style.opacity = '';
        });
        syncModeUI(started);
        syncSubjectChips();
        updateSoundUI();
        renderTimerDisplay();
        renderSubjectTotalsPreview();
    }

    function notifyFriendsTimerStarted(subject, durationSec, mode) {
        if (!currentUser || !friends.length || timerState.notified) return;
        timerState.notified = true;
        var myName = (userProfile && userProfile.name) || 'Friend';
        db.collection('friendTimerEvents').add({
            type: 'start',
            mode: mode || 'countdown',
            fromUid: currentUser.uid,
            fromName: myName,
            subject: subject || 'Study',
            durationSec: durationSec || 0,
            friendUids: friends.slice(),
            createdAt: Date.now(),
            notified: false
        }).catch(function () {});
        if (Notif && typeof Notif.dispatchPush === 'function') {
            Notif.dispatchPush('friend_timer_started', {
                subject: subject || 'Study',
                durationSec: durationSec || 0,
                mode: mode || 'countdown',
                fromName: myName,
                friendUids: friends.slice()
            });
        }
    }

    function notifyFriendsTimerCompleted(subject, durationSec) {
        if (!currentUser || !friends.length) return;
        var myName = (userProfile && userProfile.name) || 'Friend';
        db.collection('friendTimerEvents').add({
            type: 'completion',
            fromUid: currentUser.uid,
            fromName: myName,
            subject: subject || 'Study',
            durationSec: durationSec || 0,
            friendUids: friends.slice(),
            createdAt: Date.now(),
            notified: false
        }).catch(function () {});
        if (Notif && typeof Notif.dispatchPush === 'function') {
            Notif.dispatchPush('friend_timer_complete', {
                subject: subject || 'Study',
                durationSec: durationSec || 0,
                fromName: myName,
                friendUids: friends.slice()
            });
        }
    }

    function updateSessionHeartbeat(force) {
        if (!currentUser || !timerState.startedAt || !timerState.running || !timerState.sessionId) return;
        if (!force && document.hidden) return;
        var tNow = Date.now();
        if (!force && (tNow - lastSessionHeartbeatAt) < SESSION_HEARTBEAT_MS) return;
        lastSessionHeartbeatAt = tNow;
        var sNow = nowMs();
        timerState.lastHeartbeat = sNow;
        saveTimerState();

        db.collection('studySessions').doc(timerState.sessionId).update({
            lastHeartbeat: sNow
        }).catch(function () {});
        pushLiveStatus();
    }

    function reconcileActiveSessionsOnStartup() {
        if (!currentUser || reconcilingSessions) return;
        reconcilingSessions = true;
        var uid = currentUser.uid;
        var q = db.collection('studySessions').where('uid', '==', uid);
        q.get({ source: 'server' }).catch(function () { return q.get(); }).then(function (snap) {
            var curNow = nowMs();
            var runningDocs = [];
            var activeFound = null;
            var finalizePromises = [];

            snap.forEach(function (d) {
                var v = d.data() || {};
                if (v.duplicate === true || v.finalized === true || v.status !== 'running') return;
                runningDocs.push({ id: d.id, data: v });
                var mode = v.mode === 'stopwatch' ? 'stopwatch' : 'countdown';
                var startedAt = Core.getMessageTime(v.startedAt || v.startedAtServer) || 0;
                if (!startedAt) return;
                var accPause = Number(v.accumulatedPausedMs) || 0;
                var pausedAt = Core.getMessageTime(v.pausedAt) || 0;

                if (mode === 'countdown') {
                    var planned = Math.max(1, Number(v.plannedDurationSec) || 0);
                    var effEnd = startedAt + planned * 1000 + accPause;
                    if (!pausedAt && curNow >= effEnd) {
                        finalizePromises.push(finalizeStudySession(d.id, effEnd, 'completed', planned));
                        if (timerState.sessionId === d.id) {
                            timerState.running = false;
                            timerState.startedAt = null;
                            timerState.sessionId = null;
                            timerState.endAt = null;
                            timerState.pausedAt = null;
                            timerState.accumulatedPausedMs = 0;
                            timerState.remainSec = timerState.totalSec;
                            saveTimerState();
                            if (window.AndroidBridge && typeof window.AndroidBridge.stopBackgroundTimer === 'function') {
                                window.AndroidBridge.stopBackgroundTimer();
                            }
                        }
                        return;
                    }
                } else {
                    var lastHb = Core.getMessageTime(v.lastHeartbeat) || startedAt;
                    if (!pausedAt && (curNow - lastHb) > STOPWATCH_STALE_MS) {
                        var swElapsed = Math.max(0, Math.floor((lastHb - startedAt - accPause) / 1000));
                        finalizePromises.push(
                            finalizeStudySession(d.id, lastHb, swElapsed >= 1 ? 'completed' : 'cancelled', swElapsed).then(function (res) {
                                if (res && !res.alreadyFinalized && res.durSec >= 1) {
                                    showToast(t('timer.stopwatchStaleRecovered', { time: fmtDuration(res.durSec) }), 'success');
                                }
                            })
                        );
                        if (timerState.sessionId === d.id) {
                            timerState.running = false;
                            timerState.startedAt = null;
                            timerState.sessionId = null;
                            timerState.endAt = null;
                            timerState.pausedAt = null;
                            timerState.accumulatedPausedMs = 0;
                            timerState.remainSec = 0;
                            saveTimerState();
                        }
                        return;
                    }
                }

                if (!activeFound || startedAt > (activeFound.startedAt || 0)) {
                    activeFound = Object.assign({ id: d.id }, v, { startedAt: startedAt });
                }
            });

            // Recover or close any older orphaned running docs without dropping real elapsed time
            runningDocs.forEach(function (item) {
                if (activeFound && item.id === activeFound.id) return;
                if (timerState.sessionId && item.id === timerState.sessionId) return;
                var dv = item.data || {};
                var sAt = Core.getMessageTime(dv.startedAt || dv.startedAtServer) || 0;
                var m = dv.mode === 'stopwatch' ? 'stopwatch' : 'countdown';
                var p = Core.getMessageTime(dv.pausedAt) || 0;
                var acc = Number(dv.accumulatedPausedMs) || 0;
                if (m === 'countdown' && sAt) {
                    var pl = Math.max(1, Number(dv.plannedDurationSec) || 0);
                    var ee = sAt + pl * 1000 + acc;
                    if (!p && curNow >= ee) return; // already finalizing above
                }
                if (m === 'stopwatch' && sAt) {
                    var lhb = Core.getMessageTime(dv.lastHeartbeat) || sAt;
                    if (!p && (curNow - lhb) > STOPWATCH_STALE_MS) return; // already finalizing above
                }
                var refEnd = p || Core.getMessageTime(dv.lastHeartbeat) || curNow;
                var recEl = sAt ? Math.max(0, Math.floor((refEnd - sAt - acc) / 1000)) : 0;
                if (m === 'countdown' && dv.plannedDurationSec) {
                    recEl = Math.min(Math.max(1, Number(dv.plannedDurationSec)), recEl);
                }
                finalizePromises.push(
                    finalizeStudySession(item.id, refEnd, recEl >= 1 ? 'completed' : 'cancelled', recEl).catch(function () {})
                );
            });

            if (activeFound && !timerState.startedAt) {
                var aMode = activeFound.mode === 'stopwatch' ? 'stopwatch' : 'countdown';
                var aPausedAt = Core.getMessageTime(activeFound.pausedAt) || null;
                var aAcc = Number(activeFound.accumulatedPausedMs) || 0;
                var aTotal = aMode === 'countdown' ? Math.max(1, Number(activeFound.plannedDurationSec) || 2700) : 0;
                timerState.mode = aMode;
                timerState.sessionId = activeFound.id;
                timerState.subject = activeFound.subject || 'Study';
                timerState.totalSec = aTotal;
                timerState.startedAt = activeFound.startedAt;
                timerState.pausedAt = aPausedAt;
                timerState.accumulatedPausedMs = aAcc;
                timerState.lastHeartbeat = Core.getMessageTime(activeFound.lastHeartbeat) || activeFound.startedAt;
                timerState.running = !aPausedAt;
                if (aMode === 'countdown') {
                    var effEndMs = activeFound.startedAt + aTotal * 1000 + aAcc;
                    var remS = Math.max(0, Math.ceil((effEndMs - (aPausedAt || curNow)) / 1000));
                    timerState.remainSec = remS;
                    timerState.endAt = !aPausedAt ? wallEndFromServerEndMs(effEndMs) : null;
                    if (timerState.running && window.AndroidBridge && typeof window.AndroidBridge.startBackgroundTimer === 'function') {
                        window.AndroidBridge.startBackgroundTimer(timerState.subject, aTotal, timerState.endAt);
                    }
                } else {
                    timerState.remainSec = 0;
                    timerState.endAt = null;
                }
                saveTimerState();
                renderTimerAll();
            } else if (!activeFound && !timerState.startedAt) {
                db.collection(LIVE_COLLECTION).doc(uid).delete().catch(function () {});
            } else if (timerState.sessionId) {
                db.collection('studySessions').doc(timerState.sessionId).get().then(function (docSnap) {
                    if (docSnap.exists) {
                        var dv = docSnap.data() || {};
                        if (dv.duplicate === true || dv.finalized === true || dv.status === 'completed' || dv.status === 'stopped' || dv.status === 'cancelled') {
                            timerState.running = false;
                            timerState.startedAt = null;
                            timerState.sessionId = null;
                            timerState.endAt = null;
                            timerState.pausedAt = null;
                            timerState.accumulatedPausedMs = 0;
                            timerState.remainSec = timerState.mode === 'stopwatch' ? 0 : timerState.totalSec;
                            saveTimerState();
                            renderTimerAll();
                            if (window.AndroidBridge && typeof window.AndroidBridge.stopBackgroundTimer === 'function') {
                                window.AndroidBridge.stopBackgroundTimer();
                            }
                        }
                    }
                }).catch(function () {});
            }

            if (finalizePromises.length) {
                Promise.all(finalizePromises).then(function () {
                    renderTimerAll();
                    refreshDailyLeaderboard();
                }).catch(function () {
                    renderTimerAll();
                });
            } else {
                renderTimerAll();
            }
        }).catch(function () {}).finally(function () {
            reconcilingSessions = false;
        });
    }

    function snapshotActiveTimerState(refServerMs) {
        var curMs = refServerMs || nowMs();
        var isPaused = !timerState.running;
        var effectiveEndRef = isPaused ? (timerState.pausedAt || curMs) : curMs;
        var el = timerState.startedAt
            ? Math.max(0, Math.floor((effectiveEndRef - timerState.startedAt - (timerState.accumulatedPausedMs || 0)) / 1000))
            : 0;
        if (timerState.mode === 'countdown' && timerState.totalSec > 0) {
            el = Math.min(timerState.totalSec, el);
        }
        return {
            sid: timerState.sessionId || null,
            subject: (timerState.subject || '').trim() || 'Study',
            mode: timerState.mode === 'stopwatch' ? 'stopwatch' : 'countdown',
            startedAt: timerState.startedAt || curMs,
            totalSec: timerState.totalSec || 0,
            pausedAt: timerState.pausedAt || null,
            accumulatedPausedMs: timerState.accumulatedPausedMs || 0,
            isPaused: isPaused,
            elapsedSec: el,
            endedAtMs: effectiveEndRef
        };
    }

    function clearActiveTimerLocalState(nextConfig) {
        try { focusMusic.pause(); focusMusic.currentTime = 0; } catch (e) {}
        try { alarmAudio.pause(); alarmAudio.currentTime = 0; } catch (e) {}
        timerState.running = false;
        timerState.endAt = null;
        timerState.startedAt = null;
        timerState.pausedAt = null;
        timerState.accumulatedPausedMs = 0;
        timerState.lastHeartbeat = 0;
        timerState.sessionId = null;
        timerState.notified = false;
        if (nextConfig) {
            if (nextConfig.mode === 'stopwatch' || nextConfig.mode === 'countdown') {
                timerState.mode = nextConfig.mode;
            }
            if (typeof nextConfig.subject === 'string') {
                timerState.subject = nextConfig.subject;
            }
            if (timerState.mode === 'stopwatch') {
                timerState.totalSec = 0;
                timerState.remainSec = 0;
            } else if (typeof nextConfig.totalSec === 'number' && nextConfig.totalSec >= 1) {
                timerState.totalSec = Math.floor(nextConfig.totalSec);
                timerState.remainSec = Math.floor(nextConfig.totalSec);
                setTimerInputsFromSec(timerState.totalSec);
                markPresetMatchingSec(timerState.totalSec);
            } else {
                var fallbackTotal = Math.max(1, timerState.totalSec || 2700);
                timerState.totalSec = fallbackTotal;
                timerState.remainSec = fallbackTotal;
                setTimerInputsFromSec(fallbackTotal);
                markPresetMatchingSec(fallbackTotal);
            }
            if ($('scTimerSubject')) $('scTimerSubject').value = timerState.subject || '';
            syncSubjectChips();
        } else {
            timerState.remainSec = timerState.mode === 'stopwatch' ? 0 : timerState.totalSec;
        }
        saveTimerState();
        renderTimerAll();
        var br = getAndroidBridge();
        if (br && typeof br.stopBackgroundTimer === 'function') {
            try { br.stopBackgroundTimer(); } catch (e) {}
        }
    }

    function finalizeOrDiscardSnapshot(snap, shouldSave) {
        if (!snap) return Promise.resolve({ durSec: 0 });
        var hasValidElapsed = shouldSave && snap.elapsedSec >= 1;
        if (hasValidElapsed) {
            if (currentUser && snap.sid && snap.sid.indexOf('local_') !== 0 && snap.sid.indexOf('sess_local_') !== 0) {
                return finalizeStudySession(snap.sid, snap.endedAtMs, 'completed', snap.elapsedSec, {
                    sessionId: snap.sid,
                    subject: snap.subject,
                    durationSec: snap.elapsedSec,
                    completedAt: snap.endedAtMs,
                    startedAt: snap.startedAt,
                    plannedDurationSec: snap.totalSec,
                    mode: snap.mode
                }).catch(function () {
                    addSubjectTotal(snap.subject, snap.elapsedSec);
                    renderSubjectTotals();
                    renderSubjectTotalsPreview();
                    return { durSec: snap.elapsedSec, offlineQueued: true };
                });
            }
            return saveSession(snap.subject, snap.elapsedSec, snap.endedAtMs, snap.sid, {
                startedAt: snap.startedAt,
                plannedDurationSec: snap.totalSec,
                mode: snap.mode
            }).then(function () {
                return { durSec: snap.elapsedSec };
            });
        }
        if (currentUser) {
            liveStartedAtSentSid = '';
            delete liveDisplayFloor[currentUser.uid];
            db.collection(LIVE_COLLECTION).doc(currentUser.uid).delete().catch(function () {});
            if (snap.sid && snap.sid.indexOf('local_') !== 0 && snap.sid.indexOf('sess_local_') !== 0) {
                return finalizeStudySession(snap.sid, snap.endedAtMs, 'cancelled', 0).catch(function () {
                    return { durSec: 0, status: 'cancelled' };
                });
            }
        }
        return Promise.resolve({ durSec: 0, status: 'cancelled' });
    }

    function markPresetMatchingSec(sec) {
        var found = false;
        document.querySelectorAll('#scTimePresets .sc-chip').forEach(function (x) {
            var s = parseInt(x.getAttribute('data-sec'), 10);
            var isMatch = (s > 0 && s === sec);
            if (isMatch) found = true;
            x.classList.toggle('active', isMatch);
        });
        if (!found) markCustomPreset();
    }

    function restoreSetupInputsToActiveTimer() {
        var sub = timerState.subject || '';
        if ($('scTimerSubject')) $('scTimerSubject').value = sub;
        syncSubjectChips();
        if (timerState.mode === 'countdown') {
            var tot = Math.max(1, timerState.totalSec || 2700);
            setTimerInputsFromSec(tot);
            markPresetMatchingSec(tot);
        }
        syncModeUI(!!timerState.startedAt);
        renderSubjectTotalsPreview();
    }

    function stopSwitchModalTick() {
        if (switchModalTick) {
            clearInterval(switchModalTick);
            switchModalTick = null;
        }
    }

    function updateSwitchModalPrompt() {
        if (!timerState.startedAt) return;
        var el = getElapsedSec();
        var subLabel = subjText((timerState.subject || '').trim() || 'Study');
        var timeText = fmtClockFull(el);
        var promptKey = timerState.running ? 'timer.switchRunningPrompt' : 'timer.switchPausedPrompt';
        if ($('scTimerSwitchPrompt')) {
            $('scTimerSwitchPrompt').textContent = t(promptKey, { subject: subLabel, time: timeText });
        }
        if ($('scTimerSwitchDiscardPrompt')) {
            $('scTimerSwitchDiscardPrompt').textContent = t('timer.switchDiscardConfirmPrompt', {
                subject: subLabel,
                time: timeText
            });
        }
    }

    function cancelTimerSwitchKeepPrevious() {
        pendingSwitchConfig = null;
        switchModalOpen = false;
        stopSwitchModalTick();
        restoreSetupInputsToActiveTimer();
        closeModal('scTimerSwitchModal');
    }

    function setSwitchModalBusy(busy) {
        ['scSwitchSaveStartBtn', 'scSwitchContinueBtn', 'scSwitchDiscardBtn', 'scSwitchKeepBtn', 'scSwitchConfirmDiscardBtn'].forEach(function (id) {
            if ($(id)) $(id).disabled = !!busy;
        });
    }

    function requestTimerSwitch(partialConfig) {
        if (!timerState.startedAt) return;
        if (timerOpLock || startInFlight) return;
        Core.haptic('tap');

        var curMode = (partialConfig && (partialConfig.mode === 'stopwatch' || partialConfig.mode === 'countdown'))
            ? partialConfig.mode
            : timerState.mode;
        var rawSubj = (partialConfig && typeof partialConfig.subject === 'string')
            ? partialConfig.subject.trim()
            : (($('scTimerSubject') && $('scTimerSubject').value.trim()) || timerState.subject || 'Study');
        var nextSubj = rawSubj || 'Study';
        var nextTotal = (partialConfig && typeof partialConfig.totalSec === 'number')
            ? partialConfig.totalSec
            : (curMode === 'stopwatch' ? 0 : (readTimerInputs() || timerState.totalSec || 2700));

        pendingSwitchConfig = {
            subject: nextSubj,
            mode: curMode,
            totalSec: curMode === 'stopwatch' ? 0 : Math.max(1, nextTotal),
            autoStart: !(partialConfig && partialConfig.autoStart === false)
        };

        switchModalOpen = true;
        if ($('scTimerSwitchStep1')) $('scTimerSwitchStep1').style.display = '';
        if ($('scTimerSwitchStep2')) $('scTimerSwitchStep2').style.display = 'none';
        setSwitchModalBusy(false);

        var nextPill = $('scTimerSwitchNextPill');
        if (nextPill) {
            var durSummary = pendingSwitchConfig.mode === 'stopwatch'
                ? t('timer.modeStopwatch')
                : fmtDuration(pendingSwitchConfig.totalSec);
            nextPill.textContent = t('timer.switchNextLabel', {
                subject: subjText(pendingSwitchConfig.subject) + ' • ' + durSummary
            });
            nextPill.style.display = 'inline-flex';
        }

        updateSwitchModalPrompt();
        stopSwitchModalTick();
        switchModalTick = setInterval(function () {
            if (!switchModalOpen || !timerState.startedAt) {
                stopSwitchModalTick();
                return;
            }
            updateSwitchModalPrompt();
        }, 1000);
        openModal('scTimerSwitchModal');
    }

    function executeTimerSwitch(savePrevious) {
        if (timerOpLock || startInFlight) return;
        if (!timerState.startedAt) {
            closeModal('scTimerSwitchModal');
            return;
        }
        timerOpLock = true;
        setSwitchModalBusy(true);
        stopSwitchModalTick();

        var targetConfig = pendingSwitchConfig || {
            subject: (($('scTimerSubject') && $('scTimerSubject').value.trim()) || 'Study'),
            mode: timerState.mode,
            totalSec: timerState.mode === 'stopwatch' ? 0 : (readTimerInputs() || timerState.totalSec || 2700),
            autoStart: true
        };
        pendingSwitchConfig = null;
        var snap = snapshotActiveTimerState(nowMs());

        // Clear active state & stop native service immediately under lock
        clearActiveTimerLocalState(targetConfig);
        closeModal('scTimerSwitchModal');

        finalizeOrDiscardSnapshot(snap, savePrevious).then(function (res) {
            if (savePrevious && snap.elapsedSec >= 1) {
                var br = getAndroidBridge();
                if (br && typeof br.showTimerCompleteNotification === 'function' && isTimerNotifEnabled()) {
                    try { br.showTimerCompleteNotification(subjText(snap.subject), snap.elapsedSec); } catch (e) {}
                }
                notifyFriendsTimerCompleted(snap.subject, snap.elapsedSec);
                showToast(t('timer.switchSavedToast', {
                    prevSubject: subjText(snap.subject),
                    time: fmtDuration(res && res.durSec ? res.durSec : snap.elapsedSec)
                }), 'success');
            } else {
                showToast(t('timer.switchDiscardedToast'));
            }
        }).catch(function () {
            // Offline pending session already safely queued in finalizeStudySession catch
        }).finally(function () {
            timerOpLock = false;
            setSwitchModalBusy(false);
            if (targetConfig.autoStart) {
                startTimer();
            } else {
                var inp = $('scTimerSubject');
                if (inp && !targetConfig.subject) {
                    inp.value = '';
                    try { inp.focus(); } catch (e) {}
                }
            }
        });
    }

    function startTimer() {
        Core.haptic('tap');
        if (startInFlight || timerOpLock) return;
        if (timerState.startedAt) {
            requestTimerSwitch({
                subject: (($('scTimerSubject') && $('scTimerSubject').value.trim()) || timerState.subject || 'Study'),
                mode: timerState.mode,
                totalSec: timerState.mode === 'stopwatch' ? 0 : (readTimerInputs() || timerState.totalSec || 2700),
                autoStart: true
            });
            return;
        }
        var isStopwatch = timerState.mode === 'stopwatch';
        var total = isStopwatch ? 0 : readTimerInputs();
        if (!isStopwatch && total < 1) { showToast(t('timer.errMinTime'), 'error'); return; }
        startInFlight = true;
        try {
            unlockAlarmAudio();

            var startNow = nowMs();
            var subj = ($('scTimerSubject') && $('scTimerSubject').value ? $('scTimerSubject').value.trim() : '') || 'Study';
            var newSessionId = currentUser
                ? db.collection('studySessions').doc().id
                : ('sess_local_' + startNow + '_' + Math.random().toString(36).slice(2, 7));

            liveStartedAtSentSid = '';
            timerState.subject = subj;
            timerState.sessionId = newSessionId;
            timerState.totalSec = total;
            timerState.remainSec = total;
            timerState.startedAt = startNow;
            timerState.pausedAt = null;
            timerState.accumulatedPausedMs = 0;
            timerState.lastHeartbeat = startNow;
            timerState.running = true;
            timerState.endAt = isStopwatch ? null : wallEndFromServerEndMs(startNow + total * 1000);
            timerState.notified = false;
            lastSessionHeartbeatAt = Date.now();
            saveTimerState();
            renderTimerAll();

            if (soundOn && !isBasicMode()) try { focusMusic.currentTime = 0; focusMusic.play().catch(function () {}); } catch (e) {}

            if (currentUser) {
                db.collection('studySessions').doc(newSessionId).set({
                    uid: currentUser.uid,
                    userName: (userProfile && userProfile.name) || (currentUser.email || '').split('@')[0] || 'Student',
                    subject: subj,
                    mode: timerState.mode,
                    startedAt: startNow,
                    startedAtServer: FV.serverTimestamp(),
                    plannedDurationSec: total,
                    endedAt: null,
                    pausedAt: null,
                    accumulatedPausedMs: 0,
                    status: 'running',
                    lastHeartbeat: startNow,
                    finalized: false,
                    feedCredited: false,
                    clientSessionKey: newSessionId,
                    showInFeed: !(userProfile && userProfile.showInFeed === false)
                }).catch(function () {});

                // Safely close any truly orphaned pre-existing running docs WITHOUT erasing real elapsed study time
                db.collection('studySessions')
                    .where('uid', '==', currentUser.uid)
                    .where('status', '==', 'running')
                    .limit(10)
                    .get()
                    .then(function (snap) {
                        snap.forEach(function (d) {
                            if (d.id === newSessionId) return;
                            var dv = d.data() || {};
                            if (dv.finalized === true || dv.duplicate === true) return;
                            var sAt = Core.getMessageTime(dv.startedAt || dv.startedAtServer) || 0;
                            var pAt = Core.getMessageTime(dv.pausedAt) || 0;
                            var acc = Number(dv.accumulatedPausedMs) || 0;
                            var endRef = pAt || Core.getMessageTime(dv.lastHeartbeat) || startNow;
                            var recEl = sAt ? Math.max(0, Math.floor((endRef - sAt - acc) / 1000)) : 0;
                            if (dv.mode !== 'stopwatch' && dv.plannedDurationSec) {
                                recEl = Math.min(Math.max(1, Number(dv.plannedDurationSec)), recEl);
                            }
                            finalizeStudySession(
                                d.id,
                                endRef,
                                recEl >= 1 ? 'completed' : 'cancelled',
                                recEl
                            ).catch(function () {});
                        });
                    }).catch(function () {});
            }

            notifyFriendsTimerStarted(subj, total, timerState.mode);
            var brStart = getAndroidBridge();
            if (!isStopwatch && brStart && typeof brStart.startBackgroundTimer === 'function') {
                try { brStart.startBackgroundTimer(subj, total, timerState.endAt); } catch (e) {}
            }
            if (brStart && typeof brStart.showTimerStartedNotification === 'function' && isTimerNotifEnabled()) {
                try { brStart.showTimerStartedNotification(subjText(subj), isStopwatch ? 0 : total); } catch (e) {}
            }
            pushLiveStatus();
            showToast(isStopwatch ? t('timer.stopwatchStatus') : t('timer.toastStarted', { time: fmtDuration(total) }));
        } finally {
            startInFlight = false;
        }
    }

    function pauseTimer() {
        Core.haptic('tap');
        if (!timerState.running || !timerState.startedAt) return;
        var pauseNow = nowMs();
        timerState.remainSec = timerState.mode === 'stopwatch' ? 0 : getLiveRemainSec();
        timerState.running = false;
        timerState.pausedAt = pauseNow;
        timerState.endAt = null;
        try { focusMusic.pause(); } catch (e) {}
        saveTimerState();
        renderTimerAll();
        if (switchModalOpen) updateSwitchModalPrompt();

        if (currentUser && timerState.sessionId && timerState.sessionId.indexOf('local_') !== 0 && timerState.sessionId.indexOf('sess_local_') !== 0) {
            db.collection('studySessions').doc(timerState.sessionId).update({
                pausedAt: pauseNow,
                lastHeartbeat: pauseNow
            }).catch(function () {});
        }

        var brPause = getAndroidBridge();
        if (timerState.mode !== 'stopwatch' && brPause && typeof brPause.pauseBackgroundTimer === 'function') {
            try { brPause.pauseBackgroundTimer(timerState.remainSec); } catch (e) {}
        }
        pushLiveStatus();
        showToast(t('timer.toastPaused'));
    }

    function resumeTimer() {
        Core.haptic('tap');
        if (timerState.running || !timerState.startedAt) return;
        var resNow = nowMs();
        if (timerState.pausedAt) {
            timerState.accumulatedPausedMs = (timerState.accumulatedPausedMs || 0) + Math.max(0, resNow - timerState.pausedAt);
        }
        timerState.pausedAt = null;
        timerState.running = true;
        timerState.lastHeartbeat = resNow;
        lastSessionHeartbeatAt = Date.now();
        if (timerState.mode !== 'stopwatch') {
            var rem = getLiveRemainSec();
            timerState.remainSec = rem;
            timerState.endAt = wallEndFromServerEndMs(getEffectiveEndMs()) || (Date.now() + Math.max(1, rem) * 1000);
        } else {
            timerState.endAt = null;
        }
        if (soundOn && !isBasicMode()) try { focusMusic.play().catch(function () {}); } catch (e) {}
        saveTimerState();
        renderTimerAll();
        if (switchModalOpen) updateSwitchModalPrompt();

        if (currentUser && timerState.sessionId && timerState.sessionId.indexOf('local_') !== 0 && timerState.sessionId.indexOf('sess_local_') !== 0) {
            db.collection('studySessions').doc(timerState.sessionId).update({
                pausedAt: null,
                accumulatedPausedMs: timerState.accumulatedPausedMs || 0,
                lastHeartbeat: resNow
            }).catch(function () {});
        }

        var brRes = getAndroidBridge();
        if (timerState.mode !== 'stopwatch' && brRes && typeof brRes.resumeBackgroundTimer === 'function') {
            try { brRes.resumeBackgroundTimer(timerState.endAt); } catch (e) {}
        }
        pushLiveStatus();
        showToast(t('timer.toastResumed'));
    }

    function resetTimer() {
        Core.haptic('tap');
        if (timerOpLock) return;
        var prevSessionId = timerState.sessionId;
        clearActiveTimerLocalState({
            subject: timerState.subject,
            mode: timerState.mode,
            totalSec: timerState.mode === 'stopwatch' ? 0 : (readTimerInputs() || timerState.totalSec || 2700)
        });
        if (currentUser && prevSessionId && prevSessionId.indexOf('local_') !== 0 && prevSessionId.indexOf('sess_local_') !== 0) {
            finalizeStudySession(prevSessionId, nowMs(), 'cancelled', 0).catch(function () {});
        } else {
            pushLiveStatus();
        }
    }

    function addTimeToTimer(sec) {
        if (timerState.mode === 'stopwatch') return;
        sec = parseInt(sec, 10) || 0;
        if (sec < 1) { showToast(t('timer.errValidTime'), 'error'); return; }
        if (timerState.startedAt) {
            timerState.totalSec += sec;
            timerState.remainSec = getLiveRemainSec() + sec;
            if (timerState.running) {
                timerState.endAt = wallEndFromServerEndMs(getEffectiveEndMs()) || (Date.now() + timerState.remainSec * 1000);
                var brAdd = getAndroidBridge();
                if (brAdd && typeof brAdd.addBackgroundTimerTime === 'function') {
                    try { brAdd.addBackgroundTimerTime(timerState.totalSec, timerState.endAt); } catch (e) {}
                }
            }
            if (currentUser && timerState.sessionId && timerState.sessionId.indexOf('local_') !== 0 && timerState.sessionId.indexOf('sess_local_') !== 0) {
                db.collection('studySessions').doc(timerState.sessionId).update({
                    plannedDurationSec: timerState.totalSec
                }).catch(function () {});
            }
            saveTimerState();
            renderTimerAll();
            pushLiveStatus();
            showToast(t('timer.toastAdded', { time: fmtDuration(sec) }), 'success');
        } else {
            var total = readTimerInputs() + sec;
            setTimerInputsFromSec(total);
            syncTimerFromInputs();
            markCustomPreset();
            saveTimerState();
            renderTimerAll();
            showToast(t('timer.toastAdded', { time: fmtDuration(sec) }), 'success');
        }
    }

    function completeOrSaveSession(subject, elapsedSec, endedAtMs, openCompleteModal, explicitSid, meta) {
        var sid = explicitSid;
        var p;
        if (currentUser && sid && sid.indexOf('local_') !== 0 && sid.indexOf('sess_local_') !== 0) {
            p = finalizeStudySession(sid, endedAtMs, 'completed', elapsedSec, Object.assign({
                sessionId: sid,
                subject: subject,
                durationSec: elapsedSec,
                completedAt: endedAtMs
            }, meta || {})).catch(function () {});
        } else {
            p = saveSession(subject, elapsedSec, endedAtMs, sid, meta);
        }
        if (openCompleteModal) {
            lastCompletedSessionSec = Math.max(0, Math.round(Number(elapsedSec) || 0));
            if ($('scCompleteSubject')) $('scCompleteSubject').textContent = subjText(subject);
            if ($('scCompleteTime')) $('scCompleteTime').textContent = fmtTime(elapsedSec);
            try {
                if (window.HamjaAds && typeof window.HamjaAds.sync === 'function') {
                    window.HamjaAds.sync();
                }
            } catch (e) {}
            openModal('scCompleteModal');
        }
        return p;
    }

    function saveAndFinishStudy() {
        if (timerOpLock) return;
        var el = getElapsedSec();
        if (!timerState.startedAt || el < 1) { showToast(t('timer.errNoElapsed'), 'error'); return; }
        timerOpLock = true;
        try {
            var subject = timerState.subject || 'Study';
            var sid = timerState.sessionId;
            var stAt = timerState.startedAt;
            var pTotal = timerState.totalSec;
            var modeSnap = timerState.mode || 'countdown';
            var endedAtMs = timerState.running ? nowMs() : (timerState.pausedAt || nowMs());

            clearActiveTimerLocalState({
                subject: subject,
                mode: modeSnap,
                totalSec: pTotal
            });
            completeOrSaveSession(subject, el, endedAtMs, true, sid, { startedAt: stAt, plannedDurationSec: pTotal, mode: modeSnap });

            var brFin = getAndroidBridge();
            if (brFin && typeof brFin.showTimerCompleteNotification === 'function' && isTimerNotifEnabled()) {
                try { brFin.showTimerCompleteNotification(subjText(subject), el); } catch (e) {}
            }
            notifyFriendsTimerCompleted(subject, el);
        } finally {
            timerOpLock = false;
        }
    }

    function saveAndChangeSubject() {
        if (timerOpLock || startInFlight) return;
        if (!timerState.startedAt) {
            var inp = $('scTimerSubject');
            if (inp) { inp.value = ''; try { inp.focus(); } catch (e) {} }
            return;
        }
        requestTimerSwitch({
            subject: (($('scTimerSubject') && $('scTimerSubject').value.trim()) || ''),
            mode: timerState.mode,
            totalSec: timerState.mode === 'stopwatch' ? 0 : (readTimerInputs() || timerState.totalSec || 2700),
            autoStart: false
        });
    }

    function onTimerComplete() {
        if (timerOpLock || !timerState.startedAt || timerState.mode === 'stopwatch') return;
        timerOpLock = true;
        try {
            if (switchModalOpen) {
                pendingSwitchConfig = null;
                switchModalOpen = false;
                stopSwitchModalTick();
                closeModal('scTimerSwitchModal');
            }
            var subject = timerState.subject || 'Study';
            var elapsed = Math.max(1, timerState.totalSec);
            var sid = timerState.sessionId;
            var stAt = timerState.startedAt;
            var pTotal = timerState.totalSec;
            var endedAtMs = getEffectiveEndMs() || nowMs();

            clearActiveTimerLocalState({
                subject: subject,
                mode: 'countdown',
                totalSec: pTotal
            });

            completeOrSaveSession(subject, elapsed, endedAtMs, true, sid, { startedAt: stAt, plannedDurationSec: pTotal, mode: 'countdown' });
            playAlarm();

            var brComp = getAndroidBridge();
            if (brComp && typeof brComp.showTimerCompleteNotification === 'function' && isTimerNotifEnabled()) {
                try { brComp.showTimerCompleteNotification(subjText(subject), elapsed); } catch (e) {}
            }
            notifyFriendsTimerCompleted(subject, elapsed);
            showToast(t('timer.toastCompleted', { time: fmtDuration(elapsed) }), 'success');
        } finally {
            timerOpLock = false;
        }
    }
    window.onTimerComplete = onTimerComplete;

    // Sync actions triggered from Notification Pause / Resume / Stop buttons
    window.onNativeTimerAction = function (action, remainSec, endAt) {
        if (action === 'pause') {
            pauseTimer();
        } else if (action === 'resume') {
            resumeTimer();
        } else if (action === 'stop') {
            resetTimer();
        }
    };

    setInterval(function () {
        if (!timerState.running || !timerState.startedAt || document.hidden) return;
        if (timerState.mode === 'stopwatch') {
            if ($('scTimerDisplay')) $('scTimerDisplay').textContent = fmtTime(getElapsedSec());
            updateRing();
            updateSessionHeartbeat(false);
            return;
        }
        var rem = getLiveRemainSec();
        if (rem !== timerState.remainSec) {
            timerState.remainSec = rem;
            if ($('scTimerDisplay')) $('scTimerDisplay').textContent = fmtTime(rem);
            updateRing();
        }
        updateSessionHeartbeat(false);
        if (rem <= 0) onTimerComplete();
    }, 250);

    function flushTimerHeartbeatOnHide() {
        if (timerState.startedAt) {
            if (timerState.running) timerState.lastHeartbeat = nowMs();
            saveTimerState();
        }
        if (!currentUser || !timerState.startedAt || !timerState.sessionId) return;
        if (timerState.running) {
            var sNow = nowMs();
            if (timerState.sessionId.indexOf('local_') !== 0 && timerState.sessionId.indexOf('sess_local_') !== 0) {
                db.collection('studySessions').doc(timerState.sessionId).update({
                    lastHeartbeat: sNow
                }).catch(function () {});
            }
            pushLiveStatus();
        }
    }

    document.addEventListener('visibilitychange', function () {
        if (document.hidden) {
            flushTimerHeartbeatOnHide();
            return;
        }
        if (currentUser) {
            var syncDone = function () {
                if (timerState.running && timerState.startedAt) {
                    if (timerState.mode === 'countdown' && getLiveRemainSec() <= 0) {
                        onTimerComplete();
                        return;
                    }
                    renderTimerDisplay();
                    updateSessionHeartbeat(true);
                }
                reconcileActiveSessionsOnStartup();
            };
            if (Core.syncServerClock) {
                Core.syncServerClock(currentUser.uid, false).then(syncDone, syncDone);
            } else {
                syncDone();
            }
        }
    });

    window.addEventListener('pagehide', function () {
        flushTimerHeartbeatOnHide();
    });

    window.addEventListener('online', function () {
        if (!currentUser) return;
        var runOnlineSync = function () {
            flushPendingSessions().finally(function () {
                reconcileActiveSessionsOnStartup();
                loadSessions(true);
                refreshDailyLeaderboard();
                if (Feed && Feed.refresh) Feed.refresh();
            });
        };
        if (Core.syncServerClock) {
            Core.syncServerClock(currentUser.uid, true).then(runOnlineSync, runOnlineSync);
        } else {
            runOnlineSync();
        }
    });

    function restoreTimerState() {
        loadSoundPref();
        var s = scStore.getJSON(TIMER_STATE_KEY, null);
        if (s && typeof s === 'object') {
            timerState.mode = (s.mode === 'stopwatch') ? 'stopwatch' : 'countdown';
            timerState.sessionId = s.sessionId || null;
            timerState.subject = (typeof s.subject === 'string') ? s.subject : 'Mathematics';
            timerState.totalSec = (typeof s.totalSec === 'number' && s.totalSec >= 0) ? s.totalSec : 2700;
            if (timerState.mode === 'countdown' && timerState.totalSec < 1) timerState.totalSec = 2700;
            timerState.remainSec = (typeof s.remainSec === 'number' && s.remainSec >= 0) ? s.remainSec : timerState.totalSec;
            timerState.running = !!s.running;
            timerState.endAt = (typeof s.endAt === 'number' && s.endAt > 0) ? s.endAt : null;
            timerState.startedAt = (typeof s.startedAt === 'number' && s.startedAt > 0) ? s.startedAt : null;
            timerState.pausedAt = (typeof s.pausedAt === 'number' && s.pausedAt > 0) ? s.pausedAt : null;
            timerState.accumulatedPausedMs = (typeof s.accumulatedPausedMs === 'number' && s.accumulatedPausedMs > 0) ? s.accumulatedPausedMs : 0;
            timerState.lastHeartbeat = (typeof s.lastHeartbeat === 'number' && s.lastHeartbeat > 0) ? s.lastHeartbeat : 0;
            timerState.notified = !!s.notified;

            if (timerState.mode === 'countdown' && timerState.running && timerState.startedAt) {
                var effEnd = getEffectiveEndMs();
                var cur = nowMs();
                if (cur >= effEnd) {
                    var subj = timerState.subject || 'Study';
                    var el = timerState.totalSec;
                    var sid = timerState.sessionId;
                    var stAt = timerState.startedAt;
                    timerState.running = false;
                    timerState.endAt = null;
                    timerState.startedAt = null;
                    timerState.pausedAt = null;
                    timerState.accumulatedPausedMs = 0;
                    timerState.sessionId = null;
                    timerState.remainSec = timerState.totalSec;
                    timerState.notified = false;
                    saveTimerState();
                    if (el > 0) {
                        var canonSid = (sid && sid.indexOf('local_') !== 0 && sid.indexOf('sess_local_') !== 0)
                            ? sid
                            : ('sess_' + (currentUser ? currentUser.uid : 'local') + '_' + stAt + '_' + el);
                        completeOrSaveSession(subj, el, effEnd, false, canonSid, {
                            startedAt: stAt,
                            plannedDurationSec: el,
                            mode: 'countdown'
                        });
                    }
                } else {
                    var remSec = Math.ceil((effEnd - cur) / 1000);
                    timerState.remainSec = remSec;
                    timerState.endAt = wallEndFromServerEndMs(effEnd) || (Date.now() + remSec * 1000);
                }
            }
        }
        setTimerInputsFromSec(timerState.mode === 'countdown' ? timerState.totalSec : 2700);
        if ($('scTimerSubject')) $('scTimerSubject').value = timerState.subject || '';
        renderTimerAll();
        renderSubjectTotals();
    }

    if ($('scTimerModeRow')) {
        $('scTimerModeRow').addEventListener('click', function (e) {
            var c = e.target && e.target.closest ? e.target.closest('.sc-chip') : null;
            if (!c) return;
            Core.haptic('tap');
            var nextMode = c.getAttribute('data-mode') === 'stopwatch' ? 'stopwatch' : 'countdown';
            if (timerState.startedAt) {
                requestTimerSwitch({
                    mode: nextMode,
                    totalSec: nextMode === 'stopwatch' ? 0 : (readTimerInputs() || timerState.totalSec || 2700),
                    autoStart: true
                });
                return;
            }
            timerState.mode = nextMode;
            if (nextMode === 'stopwatch') {
                timerState.totalSec = 0;
                timerState.remainSec = 0;
            } else {
                var total = Math.max(1, readTimerInputs() || 2700);
                timerState.totalSec = total;
                timerState.remainSec = total;
            }
            saveTimerState();
            renderTimerAll();
        });
    }

    if ($('scSubjectChips')) {
        $('scSubjectChips').addEventListener('click', function (e) {
            var c = e.target && e.target.closest ? e.target.closest('.sc-chip') : null;
            if (!c) return;
            var sub = c.getAttribute('data-sub') || 'Study';
            if (timerState.startedAt) {
                requestTimerSwitch({ subject: sub, autoStart: true });
                return;
            }
            document.querySelectorAll('#scSubjectChips .sc-chip').forEach(function (x) { x.classList.remove('active'); });
            c.classList.add('active');
            if ($('scTimerSubject')) $('scTimerSubject').value = sub;
            timerState.subject = sub;
            saveTimerState();
            renderTimerDisplay();
            renderSubjectTotalsPreview();
        });
    }

    if ($('scTimerSubject')) {
        $('scTimerSubject').addEventListener('input', function () {
            if (timerState.startedAt) return;
            timerState.subject = $('scTimerSubject').value.trim();
            syncSubjectChips();
            saveTimerState();
            renderTimerDisplay();
            renderSubjectTotalsPreview();
        });
        $('scTimerSubject').addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter' && timerState.startedAt) {
                ev.preventDefault();
                requestTimerSwitch({
                    subject: $('scTimerSubject').value.trim() || timerState.subject || 'Study',
                    autoStart: true
                });
            }
        });
        $('scTimerSubject').addEventListener('change', function () {
            if (!timerState.startedAt || switchModalOpen) return;
            var val = $('scTimerSubject').value.trim();
            if (val && val !== (timerState.subject || '').trim()) {
                requestTimerSwitch({ subject: val, autoStart: true });
            }
        });
    }

    if ($('scTimePresets')) {
        $('scTimePresets').addEventListener('click', function (e) {
            var c = e.target && e.target.closest ? e.target.closest('.sc-chip') : null;
            if (!c) return;
            var sec = parseInt(c.getAttribute('data-sec'), 10);
            if (timerState.startedAt) {
                if (sec > 0) {
                    requestTimerSwitch({ mode: 'countdown', totalSec: sec, autoStart: true });
                } else if ($('scTimerH')) {
                    try { $('scTimerH').focus(); } catch (err) {}
                }
                return;
            }
            document.querySelectorAll('#scTimePresets .sc-chip').forEach(function (x) { x.classList.remove('active'); });
            c.classList.add('active');
            if (sec > 0) {
                setTimerInputsFromSec(sec);
                syncTimerFromInputs();
                saveTimerState();
                renderTimerAll();
            } else if ($('scTimerH')) {
                try { $('scTimerH').focus(); } catch (err) {}
            }
        });
    }

    ['scTimerH', 'scTimerM', 'scTimerS'].forEach(function (id) {
        var inpEl = $(id);
        if (!inpEl) return;
        inpEl.addEventListener('input', function () {
            if (timerState.startedAt) return;
            markCustomPreset();
            syncTimerFromInputs();
            saveTimerState();
            renderTimerDisplay();
        });
        inpEl.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter' && timerState.startedAt) {
                ev.preventDefault();
                var sec = readTimerInputs();
                if (sec >= 1) requestTimerSwitch({ mode: 'countdown', totalSec: sec, autoStart: true });
            }
        });
        inpEl.addEventListener('change', function () {
            if (!timerState.startedAt || switchModalOpen) return;
            var sec = readTimerInputs();
            if (sec >= 1 && (sec !== timerState.totalSec || timerState.mode !== 'countdown')) {
                requestTimerSwitch({ mode: 'countdown', totalSec: sec, autoStart: true });
            }
        });
    });

    if ($('scTimerStart')) $('scTimerStart').addEventListener('click', startTimer);
    if ($('scTimerPause')) $('scTimerPause').addEventListener('click', pauseTimer);
    if ($('scTimerResume')) $('scTimerResume').addEventListener('click', resumeTimer);
    if ($('scTimerReset')) $('scTimerReset').addEventListener('click', function () {
        var el = getElapsedSec();
        if (timerState.startedAt && el >= 1) {
            if (!confirm(t('timer.resetConfirm', { time: fmtDuration(el) }))) return;
        }
        resetTimer();
    });
    document.querySelectorAll('[data-add-sec]').forEach(function (b) {
        b.addEventListener('click', function () { addTimeToTimer(parseInt(b.getAttribute('data-add-sec'), 10)); });
    });
    if ($('scAddCustomBtn')) $('scAddCustomBtn').addEventListener('click', function () {
        var v = prompt(t('timer.addCustomPrompt'), '15');
        if (v === null) return;
        var m = parseInt(v, 10);
        if (!m || m < 1 || m > 600) { showToast(t('timer.addCustomRange'), 'error'); return; }
        addTimeToTimer(m * 60);
    });
    if ($('scTimerSaveFinish')) $('scTimerSaveFinish').addEventListener('click', saveAndFinishStudy);
    if ($('scTimerSaveChange')) $('scTimerSaveChange').addEventListener('click', saveAndChangeSubject);

    if ($('scSwitchSaveStartBtn')) $('scSwitchSaveStartBtn').addEventListener('click', function () { executeTimerSwitch(true); });
    if ($('scSwitchContinueBtn')) $('scSwitchContinueBtn').addEventListener('click', cancelTimerSwitchKeepPrevious);
    if ($('scTimerSwitchCloseX')) $('scTimerSwitchCloseX').addEventListener('click', cancelTimerSwitchKeepPrevious);
    if ($('scSwitchDiscardBtn')) $('scSwitchDiscardBtn').addEventListener('click', function () {
        updateSwitchModalPrompt();
        if ($('scTimerSwitchStep1')) $('scTimerSwitchStep1').style.display = 'none';
        if ($('scTimerSwitchStep2')) $('scTimerSwitchStep2').style.display = '';
    });
    if ($('scSwitchKeepBtn')) $('scSwitchKeepBtn').addEventListener('click', function () {
        if ($('scTimerSwitchStep2')) $('scTimerSwitchStep2').style.display = 'none';
        if ($('scTimerSwitchStep1')) $('scTimerSwitchStep1').style.display = '';
    });
    if ($('scSwitchConfirmDiscardBtn')) $('scSwitchConfirmDiscardBtn').addEventListener('click', function () { executeTimerSwitch(false); });
    $('scSoundToggle').addEventListener('click', function () {
        if (isBasicMode()) {
            showToast(t('music.basicDisabled'));
            return;
        }
        soundOn = !soundOn;
        saveSoundPref();
        updateSoundUI();
        showToast(soundOn ? t('timer.toastMusicOn') : t('timer.toastMusicOff'));
    });
    $('scCompleteOk').addEventListener('click', function () {
        try { alarmAudio.pause(); alarmAudio.currentTime = 0; } catch (e) {}
        closeModal('scCompleteModal');
        var completedSec = lastCompletedSessionSec || 0;
        lastCompletedSessionSec = 0;
        try {
            if (window.HamjaAds && typeof window.HamjaAds.notifySessionCompleted === 'function') {
                window.HamjaAds.notifySessionCompleted(completedSec);
            } else if (window.Android && typeof window.Android.notifySessionCompletedWithDuration === 'function') {
                window.Android.notifySessionCompletedWithDuration(completedSec);
            } else if (window.Android && typeof window.Android.notifySessionCompleted === 'function') {
                window.Android.notifySessionCompleted();
            }
        } catch (e) {}
    });

    // Music Player (exact MP3 URLs preserved)
    function renderTrackList() {
        var el = $('scTrackList');
        if (!el) return;
        el.innerHTML = '';
        TRACKS.forEach(function (tr, i) {
            var div = document.createElement('div');
            div.className = 'sc-track' + (i === musicState.index ? ' active' : '') + (i === musicState.index && musicState.playing ? ' playing' : '');
            div.innerHTML = '<div class="sc-track-icon"><i class="fas ' + tr.icon + '"></i></div>' +
                '<div class="sc-track-info"><div class="sc-track-title">' + escapeHtml(t(tr.titleKey)) + '</div><div class="sc-track-sub">' + escapeHtml(t(tr.artistKey)) + '</div></div>' +
                '<div class="sc-track-eq"><i></i><i></i><i></i><i></i></div>';
            div.addEventListener('click', function () { playTrack(i); });
            el.appendChild(div);
        });
    }
    function playTrack(i) {
        if (i < 0 || i >= TRACKS.length) return;
        if (isBasicMode() || (DataPolicy && !DataPolicy.canRequest(TRACKS[i].url, 'media_audio'))) {
            showToast(t('music.basicDisabled'));
            return;
        }
        musicState.index = i;
        musicState.playing = true;
        albumAudio.src = TRACKS[i].url;
        albumAudio.play().catch(function () {});
        updatePlayerUI();
        renderTrackList();
    }
    function updatePlayerUI() {
        var tr = TRACKS[musicState.index];
        if (tr) {
            $('scPlayerTitle').textContent = t(tr.titleKey);
            $('scPlayerArtist').textContent = t(tr.artistKey);
            $('scPlayerCover').innerHTML = '<i class="fas ' + tr.icon + '"></i>';
            $('scPlayerPlay').innerHTML = musicState.playing ? '<i class="fas fa-pause"></i>' : '<i class="fas fa-play"></i>';
        } else {
            $('scPlayerTitle').textContent = t('music.selectTrack');
            $('scPlayerArtist').textContent = t('music.artistDefault');
            $('scPlayerCover').innerHTML = '<i class="fas fa-music"></i>';
            $('scPlayerPlay').innerHTML = '<i class="fas fa-play"></i>';
        }
        if (!albumAudio.duration) {
            $('scPlayerCurrent').textContent = fmtTime(0);
            $('scPlayerDuration').textContent = fmtTime(0);
        }
    }
    $('scPlayerPlay').addEventListener('click', function () {
        if (isBasicMode()) { showToast(t('music.basicDisabled')); return; }
        if (musicState.index < 0) { playTrack(0); return; }
        if (musicState.playing) { albumAudio.pause(); musicState.playing = false; }
        else { albumAudio.play().catch(function () {}); musicState.playing = true; }
        updatePlayerUI();
        renderTrackList();
    });
    $('scPlayerPrev').addEventListener('click', function () { playTrack(musicState.index <= 0 ? TRACKS.length - 1 : musicState.index - 1); });
    $('scPlayerNext').addEventListener('click', function () { playTrack((musicState.index + 1) % TRACKS.length); });
    albumAudio.addEventListener('timeupdate', function () {
        if (albumAudio.duration) {
            $('scPlayerSeek').value = (albumAudio.currentTime / albumAudio.duration) * 100;
            $('scPlayerCurrent').textContent = fmtTime(albumAudio.currentTime);
            $('scPlayerDuration').textContent = fmtTime(albumAudio.duration);
        }
    });
    albumAudio.addEventListener('ended', function () { $('scPlayerNext').click(); });
    albumAudio.addEventListener('play', function () { musicState.playing = true; updatePlayerUI(); renderTrackList(); });
    albumAudio.addEventListener('pause', function () { musicState.playing = false; updatePlayerUI(); renderTrackList(); });
    $('scPlayerSeek').addEventListener('input', function () {
        if (albumAudio.duration) albumAudio.currentTime = ($('scPlayerSeek').value / 100) * albumAudio.duration;
    });
    $('scPlayerVol').addEventListener('input', function () {
        albumAudio.volume = parseFloat($('scPlayerVol').value);
        $('scVolIcon').className = 'fas ' + (albumAudio.volume === 0 ? 'fa-volume-mute' : (albumAudio.volume < 0.5 ? 'fa-volume-down' : 'fa-volume-up'));
    });
    $('scVolIcon').addEventListener('click', function () {
        if (albumAudio.volume > 0) { $('scPlayerVol').value = 0; albumAudio.volume = 0; $('scVolIcon').className = 'fas fa-volume-mute'; }
        else { $('scPlayerVol').value = 0.85; albumAudio.volume = 0.85; $('scVolIcon').className = 'fas fa-volume-up'; }
    });

    // Friends
    function applyReqSnap(snap) {
        friendRequests = [];
        snap.forEach(function (d) { var v = d.data() || {}; v.id = d.id; friendRequests.push(v); });
        renderRequests();
    }
    function applyFriendsSnap(snap) {
        friends = [];
        snap.forEach(function (d) {
            var v = d.data() || {};
            var other = (v.users || []).find(function (x) { return x !== currentUser.uid; });
            if (other) friends.push(other);
        });
        UserCache.getMany(friends).then(function (map) {
            friendProfiles = map || {};
            renderFriends();
            refreshDailyLeaderboard();
            if (liveStarted) startLiveListener();
            else renderLiveStatus();
            if (Feed && Feed.onLangChanged) Feed.onLangChanged();
            if (window.HamjaChat && typeof window.HamjaChat.setFriends === 'function') {
                window.HamjaChat.setFriends(friends, friendProfiles);
            }
        });
    }
    function applySentReqSnap(snap) {
        sentRequests = [];
        snap.forEach(function (d) { var v = d.data() || {}; v.id = d.id; sentRequests.push(v); });
    }

    function loadFriendData() {
        if (!currentUser) return;
        if (reqUnsub) { reqUnsub(); reqUnsub = null; }
        if (friendsUnsub) { friendsUnsub(); friendsUnsub = null; }
        if (sentReqUnsub) { sentReqUnsub(); sentReqUnsub = null; }

        var reqQ = db.collection('friendRequests').where('to', '==', currentUser.uid).where('status', '==', 'pending');
        var frQ = db.collection('friendships').where('users', 'array-contains', currentUser.uid);
        var sentQ = db.collection('friendRequests').where('from', '==', currentUser.uid);

        if (isBasicMode()) {
            reqQ.get().then(applyReqSnap).catch(function () {});
            frQ.get().then(applyFriendsSnap).catch(function () {});
            sentQ.get().then(applySentReqSnap).catch(function () {});
            return;
        }

        reqUnsub = reqQ.onSnapshot(applyReqSnap, function () {});
        friendsUnsub = frQ.onSnapshot(applyFriendsSnap, function () {});
        sentReqUnsub = sentQ.onSnapshot(applySentReqSnap, function () {});
    }

    function renderRequests() {
        var el = $('scRequestsList');
        $('scReqCount').textContent = friendRequests.length ? '(' + digits(friendRequests.length) + ')' : '';
        if (!friendRequests.length) {
            el.innerHTML = '<div class="sc-empty"><i class="fas fa-inbox"></i><p>' + escapeHtml(t('friends.noRequests')) + '</p></div>';
            return;
        }
        el.innerHTML = '';
        friendRequests.forEach(function (r) {
            var div = document.createElement('div');
            div.className = 'sc-item';
            var name = r.fromName || r.fromEmail || t('app.friendFallback');
            div.innerHTML =
                '<div class="sc-item-avatar">' + Core.avatarInnerHtml(name, '') + '</div>' +
                '<div class="sc-item-info"><div class="sc-item-name">' + escapeHtml(name) + '</div><div class="sc-item-meta">' + escapeHtml(t('friends.requestDesc')) + '</div></div>' +
                '<div class="sc-item-actions"><button class="sc-mini-btn ok" data-act="acc" aria-label="Accept"><i class="fas fa-check"></i></button>' +
                '<button class="sc-mini-btn no" data-act="rej" aria-label="Reject"><i class="fas fa-times"></i></button></div>';
            div.querySelector('[data-act="acc"]').addEventListener('click', function () { acceptRequest(r); });
            div.querySelector('[data-act="rej"]').addEventListener('click', function () { rejectRequest(r); });
            el.appendChild(div);
        });
    }

    function statusText(st) {
        if (st === 'studying') return t('settings.statusStudying');
        if (st === 'break') return t('settings.statusBreak');
        if (st === 'offline') return t('settings.statusOffline');
        return t('settings.statusOnline');
    }

    function renderFriends() {
        var el = $('scFriendsList');
        if (!el) return;
        $('scFriendCount').textContent = friends.length ? '(' + digits(friends.length) + ')' : '';
        $('scProfileFriends').textContent = digits(friends.length);
        if (!friends.length) {
            el.innerHTML = '<div class="sc-empty"><i class="fas fa-user-group"></i><p>' + escapeHtml(t('friends.noFriends')) + '</p></div>';
            return;
        }
        el.innerHTML = '';
        friends.forEach(function (uid) {
            var p = friendProfiles[uid] || UserCache.peek(uid) || {};
            var name = p.name || p.username || t('app.friendFallback');
            var online = Core.isPresenceOnlineVisible
                ? Core.isPresenceOnlineVisible(userProfile, p, friends, uid)
                : Core.isOnline(p);
            var stLabel = online ? t('chat.online') : statusText(p.status || 'offline');
            var div = document.createElement('div');
            div.className = 'sc-item';
            div.innerHTML =
                '<div class="sc-item-avatar' + (online ? ' online' : '') + '">' + Core.avatarInnerHtml(name, p.photoData) + '</div>' +
                '<div class="sc-item-info"><div class="sc-item-name">' + escapeHtml(name) + '</div>' +
                '<div class="sc-item-meta">' + escapeHtml(stLabel) + (p.bio ? ' • ' + escapeHtml(p.bio) : '') + '</div></div>' +
                '<div class="sc-item-actions">' +
                '<button class="sc-mini-btn neutral" data-act="chat" title="' + escapeHtml(t('nav.chat')) + '" aria-label="Chat"><i class="fas fa-comment"></i></button>' +
                '<button class="sc-mini-btn neutral" data-act="rm" title="' + escapeHtml(t('chat.optRemove')) + '" aria-label="Remove"><i class="fas fa-user-minus"></i></button></div>';
            div.querySelector('[data-act="rm"]').addEventListener('click', function () {
                if (confirm(t('friends.removeConfirm', { name: name }))) removeFriend(uid);
            });
            div.querySelector('[data-act="chat"]').addEventListener('click', function () {
                showPage('chat', uid);
            });
            el.appendChild(div);
        });
    }

    function loadFriendsPage() { if ($('scSearchResults')) $('scSearchResults').innerHTML = ''; }

    $('scFriendSearchBtn').addEventListener('click', function () {
        var q = $('scFriendSearch').value.trim().toLowerCase();
        if (!q) { showToast(t('friends.typeSomething'), 'error'); return; }
        var el = $('scSearchResults');
        el.innerHTML = '<div class="sc-skeleton" style="height:60px;"></div>';

        db.collection('users').limit(60).get().then(function (snap) {
            var results = [];
            snap.forEach(function (d) {
                if (d.id === currentUser.uid) return;
                var v = d.data() || {};
                UserCache.seed(d.id, v);
                if ((v.name || '').toLowerCase().indexOf(q) !== -1 ||
                    (v.email || '').toLowerCase().indexOf(q) !== -1 ||
                    (v.username || '').toLowerCase().indexOf(q) !== -1) {
                    results.push({ uid: d.id, data: v });
                }
            });
            if (!results.length) {
                el.innerHTML = '<div class="sc-empty"><i class="fas fa-user-slash"></i><p>' + escapeHtml(t('friends.noSearchMatch')) + '</p></div>';
                return;
            }
            el.innerHTML = '';
            results.slice(0, 10).forEach(function (r) {
                var name = r.data.name || r.data.email || t('app.friendFallback');
                var isFriend = friends.indexOf(r.uid) !== -1;
                var isPending = sentRequests.some(function (s) { return s.to === r.uid && s.status === 'pending'; });
                var btn = isFriend ? '<span style="font-size:.8rem;color:var(--green);font-weight:700;">' + escapeHtml(t('friends.alreadyFriend')) + '</span>'
                    : isPending ? '<span style="font-size:.8rem;color:#F59E0B;font-weight:700;">' + escapeHtml(t('friends.pendingSent')) + '</span>'
                    : '<button class="sc-mini-btn ok" data-act="add" aria-label="Add friend"><i class="fas fa-user-plus"></i></button>';
                var div = document.createElement('div');
                div.className = 'sc-item';
                div.innerHTML = '<div class="sc-item-avatar">' + Core.avatarInnerHtml(name, r.data.photoData) + '</div>' +
                    '<div class="sc-item-info"><div class="sc-item-name">' + escapeHtml(name) + '</div>' +
                    '<div class="sc-item-meta">' + escapeHtml(r.data.email || '') + '</div></div>' +
                    '<div class="sc-item-actions">' + btn + '</div>';
                var addBtn = div.querySelector('[data-act="add"]');
                if (addBtn) addBtn.addEventListener('click', function () { sendFriendRequest(r.uid, r.data); });
                el.appendChild(div);
            });
        }).catch(function () {
            el.innerHTML = '<div class="sc-empty"><i class="fas fa-triangle-exclamation"></i><p>' + escapeHtml(t('friends.searchErr')) + '</p></div>';
        });
    });

    function sendFriendRequest(toUid, toData) {
        var id = currentUser.uid + '_' + toUid;
        var myName = (userProfile && userProfile.name) || t('app.friendFallback');
        db.collection('friendRequests').doc(id).set({
            from: currentUser.uid,
            fromName: userProfile.name || '',
            fromEmail: userProfile.email || '',
            to: toUid,
            toName: toData.name || '',
            status: 'pending',
            createdAt: Date.now()
        }).then(function () {
            showToast(t('friends.reqSent'), 'success');
            sendNotificationTo(
                toUid,
                t('friends.notifReqTitle'),
                t('friends.notifReqBody', { name: myName }),
                { type: 'friend_request', fromUid: currentUser.uid, fromName: myName }
            );
            if (Notif && typeof Notif.dispatchPush === 'function') {
                Notif.dispatchPush('friend_request', { toUid: toUid, fromName: myName });
            }
            $('scFriendSearchBtn').click();
        }).catch(function () { showToast(t('friends.reqSendErr'), 'error'); });
    }

    function acceptRequest(req) {
        var sorted = [req.from, currentUser.uid].sort();
        var myName = (userProfile && userProfile.name) || t('app.friendFallback');
        var batch = db.batch();
        batch.update(db.collection('friendRequests').doc(req.id), { status: 'accepted' });
        batch.set(db.collection('friendships').doc(sorted[0] + '_' + sorted[1]), { users: [req.from, currentUser.uid], createdAt: Date.now() });
        batch.commit().then(function () {
            showToast(t('friends.reqAccepted'), 'success');
            sendNotificationTo(
                req.from,
                t('friends.notifAccTitle'),
                t('friends.notifAccBody', { name: myName }),
                { type: 'friend_accept', fromUid: currentUser.uid, fromName: myName }
            );
            if (Notif && typeof Notif.dispatchPush === 'function') {
                Notif.dispatchPush('friend_accept', { toUid: req.from, fromName: myName });
            }
        }).catch(function () {});
    }

    function rejectRequest(req) {
        db.collection('friendRequests').doc(req.id).set({ status: 'rejected' }, { merge: true })
            .then(function () { showToast(t('friends.reqRejected')); }).catch(function () {});
    }

    function removeFriend(uid) {
        var sorted = [uid, currentUser.uid].sort();
        db.collection('friendships').doc(sorted[0] + '_' + sorted[1]).delete()
            .then(function () { showToast(t('friends.friendRemoved')); }).catch(function () {});
    }

    // Notifications Center
    function applyNotificationsSnap(snap) {
        var list = [];
        snap.forEach(function (d) { var v = d.data() || {}; v.id = d.id; list.push(v); });
        list.sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
        lastNotifList = list;
        renderNotifications(list);
    }

    function listenNotifications() {
        if (notifUnsub) { notifUnsub(); notifUnsub = null; }
        if (!currentUser) return;
        var q = db.collection('notifications').where('to', '==', currentUser.uid).limit(30);
        if (isBasicMode()) {
            q.get().then(applyNotificationsSnap).catch(function () {});
            return;
        }
        notifUnsub = q.onSnapshot(applyNotificationsSnap, function () {});
    }

    function renderNotifications(list) {
        list = list || lastNotifList || [];
        var unread = list.filter(function (n) { return !n.read; }).length;
        var badge = $('scNotifBadge');
        if (badge) {
            if (unread > 0) { badge.style.display = ''; badge.textContent = digits(unread); }
            else badge.style.display = 'none';
        }

        var el = $('scNotifList');
        if (!el) return;
        if (!list.length) {
            el.innerHTML = '<div class="sc-empty"><i class="fas fa-bell-slash"></i><p>' + escapeHtml(t('notif.empty')) + '</p></div>';
            return;
        }
        el.innerHTML = '';
        list.forEach(function (n) {
            var div = document.createElement('div');
            div.className = 'sc-item';
            div.innerHTML =
                '<div class="sc-item-avatar" style="background:var(--grad-accent);"><i class="fas fa-bell"></i></div>' +
                '<div class="sc-item-info"><div class="sc-item-name">' + escapeHtml(n.title || t('notif.centerTitle')) + '</div>' +
                '<div class="sc-item-meta">' + escapeHtml(n.body || '') + '</div>' +
                '<div class="sc-item-meta" style="font-size:.7rem;opacity:.75;">' + escapeHtml(I18n.timeAgo(n.ts)) + '</div></div>';
            el.appendChild(div);
        });
    }

    function sendNotification(title, body, extra) { return sendNotificationTo(currentUser.uid, title, body, extra); }
    function sendNotificationTo(uid, title, body, extra) {
        var doc = Object.assign({ to: uid, title: title, body: body, ts: Date.now(), read: false }, extra || {});
        return db.collection('notifications').add(doc).catch(function () {});
    }

    $('scNotifBtn').addEventListener('click', function () {
        Core.haptic('tap');
        openModal('scNotifModal');
        if (!currentUser) return;
        if (isBasicMode()) {
            listenNotifications();
        }
        db.collection('notifications').where('to', '==', currentUser.uid).where('read', '==', false).get().then(function (snap) {
            if (snap.empty) return;
            var batch = db.batch();
            snap.forEach(function (d) { batch.update(d.ref, { read: true }); });
            return batch.commit();
        }).catch(function () {});
    });

    // Weekly / Monthly Leaderboard (Dhaka TZ cutoff + index-free fallback)
    function renderLeaderboardFromDocs(docItems, cutoff, el) {
        var totals = {};
        if (Metrics && typeof Metrics.deduplicateCompletedSessions === 'function') {
            var dedup = Metrics.deduplicateCompletedSessions(docItems || [], '');
            dedup.kept.forEach(function (item) {
                if (!item || item.completedAt < cutoff || !item.uid) return;
                totals[item.uid] = (totals[item.uid] || 0) + item.durationSec;
            });
        } else {
            var seen = {};
            (docItems || []).forEach(function (item) {
                if (!item || seen[item.id]) return;
                seen[item.id] = true;
                var v = item.data || {};
                if (v.duplicate === true || v.status === 'running' || v.status === 'stopped' || v.status === 'cancelled') return;
                var compAt = Core.getMessageTime(v.completedAt || v.endedAt || v.startedAt);
                if (compAt < cutoff) return;
                var dur = Number(v.durationSec) || 0;
                if (dur > 0 && v.uid) {
                    totals[v.uid] = (totals[v.uid] || 0) + dur;
                }
            });
        }
        var uids = Object.keys(totals).filter(function (u) { return totals[u] > 0; });
        if (!uids.length) {
            el.innerHTML = '<div class="sc-empty"><i class="fas fa-trophy"></i><p>' + escapeHtml(t('leaderboard.empty')) + '</p></div>';
            return;
        }
        UserCache.getMany(uids).then(function (profiles) {
            var arr = uids.map(function (u) {
                var d = profiles[u] || {};
                return { uid: u, name: d.name || d.username || t('app.studentFallback'), photoData: d.photoData || '', total: totals[u] };
            });
            arr.sort(function (a, b) {
                if (b.total !== a.total) return b.total - a.total;
                var nm = String(a.name).localeCompare(String(b.name));
                return nm !== 0 ? nm : String(a.uid).localeCompare(String(b.uid));
            });
            el.innerHTML = '';
            arr.slice(0, 30).forEach(function (u, i) {
                var rank = i + 1;
                var cls = rank === 1 ? 'r1' : rank === 2 ? 'r2' : rank === 3 ? 'r3' : '';
                var me = u.uid === currentUser.uid ? ' me' : '';
                var div = document.createElement('div');
                div.className = 'sc-lb-row' + me;
                div.innerHTML = '<div class="sc-lb-rank ' + cls + '">' + escapeHtml(digits(rank)) + '</div>' +
                    '<div class="sc-item-avatar">' + Core.avatarInnerHtml(u.name, u.photoData) + '</div>' +
                    '<div class="sc-item-info"><div class="sc-item-name">' + escapeHtml(u.name) + (me ? ' (' + escapeHtml(t('app.youTag')) + ')' : '') + '</div></div>' +
                    '<div style="font-weight:700;color:var(--green);">' + escapeHtml(fmtDuration(u.total)) + '</div>';
                el.appendChild(div);
            });
        });
    }

    function loadLeaderboard(range) {
        lastLbRange = range === 'month' ? 'month' : 'week';
        var reqId = ++weekMonthLbReqSeq;
        var el = $('scLeaderboardList');
        el.innerHTML = '<div class="sc-skeleton" style="height:60px;margin-bottom:8px;"></div><div class="sc-skeleton" style="height:60px;"></div>';
        var curNow = nowMs();
        var cutoff = lastLbRange === 'month' ? monthStartMs(curNow) : weekStartMs(curNow);
        var uids = uniqueFriendAndMeUids();
        var chunks = chunkArray(uids, 10);
        var getOpts = { source: 'server' };

        Promise.all(chunks.map(function (chunk) {
            var q = db.collection('studySessions')
                .where('uid', 'in', chunk)
                .where('completedAt', '>=', cutoff)
                .limit(300);
            return q.get(getOpts).catch(function () { return q.get(); });
        })).then(function (snaps) {
            if (reqId !== weekMonthLbReqSeq) return;
            var docs = [];
            snaps.forEach(function (snap) {
                snap.forEach(function (d) { docs.push({ id: d.id, data: d.data() || {} }); });
            });
            renderLeaderboardFromDocs(docs, cutoff, el);
        }).catch(function () {
            Promise.all(uids.map(function (u) {
                var q = db.collection('studySessions').where('uid', '==', u);
                return q.get(getOpts).catch(function () { return q.get().catch(function () { return null; }); });
            })).then(function (snaps) {
                if (reqId !== weekMonthLbReqSeq) return;
                var docs = [];
                snaps.forEach(function (snap) {
                    if (!snap) return;
                    snap.forEach(function (d) { docs.push({ id: d.id, data: d.data() || {} }); });
                });
                renderLeaderboardFromDocs(docs, cutoff, el);
            }).catch(function () {
                if (reqId === weekMonthLbReqSeq) {
                    el.innerHTML = '<div class="sc-empty"><i class="fas fa-triangle-exclamation"></i><p>' + escapeHtml(t('leaderboard.loadFailed')) + '</p></div>';
                }
            });
        });
    }

    $('scLbWeekBtn').addEventListener('click', function () {
        $('scLbWeekBtn').className = 'sc-btn sm';
        $('scLbMonthBtn').className = 'sc-btn ghost sm';
        loadLeaderboard('week');
    });
    $('scLbMonthBtn').addEventListener('click', function () {
        $('scLbWeekBtn').className = 'sc-btn ghost sm';
        $('scLbMonthBtn').className = 'sc-btn sm';
        loadLeaderboard('month');
    });

    // Profile, Photo Picker & Privacy Visibility
    function renderProfile() {
        if (!userProfile) return;
        var nm = userProfile.name || t('app.studentFallback');
        Core.setAvatarEl($('scProfileAvatar'), nm, userProfile.photoData || '');
        $('scProfileName').textContent = nm;
        $('scProfileEmail').textContent = userProfile.email || '';
        var st = userProfile.status || 'online';
        $('scProfileStatus').textContent = statusText(st);
        $('scProfileFriends').textContent = digits(friends.length);
        var canonStreak = (sessionsLoadedFromCloud && lastSummary)
            ? (lastSummary.streak || 0)
            : (userProfile.streak || 0);
        var canonTotal = (sessionsLoadedFromCloud && lastSummary)
            ? (lastSummary.totalSec || 0)
            : (userProfile.totalStudySeconds || 0);
        $('scProfileStreak').textContent = digits(canonStreak);
        $('scProfileTotal').textContent = fmtDuration(canonTotal);
        $('scEditName').value = nm;
        $('scEditBio').value = userProfile.bio || '';
        $('scEditStatus').value = st;
        syncLangButtons(I18n.getPref());
        syncFeedPrivacySwitch();
        try { if (window.HamjaAds && typeof window.HamjaAds.sync === 'function') window.HamjaAds.sync(); } catch (e) {}
    }

    function saveNewPhotoData(dataUrl) {
        if (!currentUser || !dataUrl) return;
        db.collection('users').doc(currentUser.uid).set({ photoData: dataUrl }, { merge: true }).then(function () {
            userProfile.photoData = dataUrl;
            UserCache.seed(currentUser.uid, userProfile);
            Core.setAvatarEl($('scProfileAvatar'), userProfile.name, dataUrl);
            Core.setAvatarEl($('scUserAvatar'), userProfile.name, dataUrl);
            if (Feed && Feed.onLangChanged) Feed.onLangChanged();
            showToast(t('settings.photoUpdated'), 'success');
        }).catch(function () {
            showToast(t('settings.photoErr'), 'error');
        });
    }

    window.onProfilePhotoPicked = saveNewPhotoData;

    if ($('scPickAvatarBtn')) {
        $('scPickAvatarBtn').addEventListener('click', function () {
            Core.haptic('tap');
            if (window.AndroidBridge && typeof window.AndroidBridge.pickProfilePhoto === 'function') {
                window.AndroidBridge.pickProfilePhoto();
            } else if ($('scWebPhotoInput')) {
                $('scWebPhotoInput').click();
            }
        });
    }
    if ($('scWebPhotoInput')) {
        $('scWebPhotoInput').addEventListener('change', function () {
            var file = this.files && this.files[0];
            if (!file) return;
            if (window.HamjaPhotoEditor || typeof window.HamjaLoadPhotoEditor === 'function') {
                var pePromise = (typeof window.HamjaLoadPhotoEditor === 'function')
                    ? window.HamjaLoadPhotoEditor()
                    : Promise.resolve(window.HamjaPhotoEditor);
                pePromise.then(function (editor) {
                    if (editor && typeof editor.openAvatarCrop === 'function') {
                        editor.openAvatarCrop(file).then(function (res) {
                            if (res && res.dataUrl) {
                                saveNewPhotoData(res.dataUrl);
                            }
                        });
                    }
                }).catch(function () {});
                return;
            }
            var reader = new FileReader();
            reader.onload = function (ev) {
                var img = new Image();
                img.onload = function () {
                    var max = 220;
                    var ratio = Math.min(max / img.width, max / img.height, 1);
                    var canvas = document.createElement('canvas');
                    canvas.width = Math.max(1, Math.round(img.width * ratio));
                    canvas.height = Math.max(1, Math.round(img.height * ratio));
                    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
                    saveNewPhotoData(canvas.toDataURL('image/jpeg', 0.78));
                };
                img.src = ev.target.result;
            };
            reader.readAsDataURL(file);
        });
    }

    $('scSaveProfileBtn').addEventListener('click', function () {
        Core.haptic('tap');
        var name = $('scEditName').value.trim();
        var bio = $('scEditBio').value.trim();
        var status = $('scEditStatus').value;
        if (name.length < 2) { showToast(t('settings.nameMinErr'), 'error'); return; }
        db.collection('users').doc(currentUser.uid).set({ name: name, bio: bio, status: status }, { merge: true }).then(function () {
            userProfile.name = name;
            userProfile.bio = bio;
            userProfile.status = status;
            UserCache.seed(currentUser.uid, userProfile);
            $('scUserName').textContent = name.length > 14 ? name.slice(0, 13) + '…' : name;
            Core.setAvatarEl($('scUserAvatar'), name, userProfile.photoData || '');
            showToast(t('settings.profileSaved'), 'success');
            updateGreeting();
            renderProfile();
            renderDailyLeaderboard();
            if (Feed && Feed.onLangChanged) Feed.onLangChanged();
            pushLiveStatus();
        }).catch(function () { showToast(t('challenge.saveErr'), 'error'); });
    });

    if ($('scPrivacyFeedVis')) {
        $('scPrivacyFeedVis').addEventListener('change', function () {
            if (!currentUser) return;
            Core.haptic('tap');
            var visible = !!$('scPrivacyFeedVis').checked;
            db.collection('users').doc(currentUser.uid).set({ showInFeed: visible }, { merge: true }).then(function () {
                if (userProfile) userProfile.showInFeed = visible;
                var dk = todayKey();
                db.collection('studyFeed').doc(dk).collection('entries').doc(currentUser.uid)
                    .set({ showInFeed: visible }, { merge: true }).catch(function () {});
                if (Feed && Feed.onLangChanged) Feed.onLangChanged();
                showToast(visible ? t('settings.notifToggleOn') : t('settings.notifToggleOff'));
            }).catch(function () {
                showToast(t('challenge.saveErr'), 'error');
            });
        });
    }

    if ($('scPrivacyLastSeenGroup')) {
        $('scPrivacyLastSeenGroup').addEventListener('click', function (ev) {
            var btn = ev.target && ev.target.closest ? ev.target.closest('[data-last-seen]') : null;
            if (!btn || !currentUser) return;
            var nextVal = btn.getAttribute('data-last-seen');
            if (['everyone', 'friends', 'nobody'].indexOf(nextVal) === -1) return;
            Core.haptic('tap');
            db.collection('users').doc(currentUser.uid).set({ lastSeenPrivacy: nextVal }, { merge: true }).then(function () {
                if (userProfile) userProfile.lastSeenPrivacy = nextVal;
                UserCache.seed(currentUser.uid, { lastSeenPrivacy: nextVal });
                syncLastSeenPrivacyButtons();
                renderFriends();
                if (window.HamjaChat && typeof window.HamjaChat.setProfile === 'function') {
                    window.HamjaChat.setProfile(userProfile);
                }
                showToast(t('settings.lastSeenSaved'), 'success');
            }).catch(function () {
                showToast(t('challenge.saveErr'), 'error');
            });
        });
    }

    if ($('scPrivacyBtn')) $('scPrivacyBtn').addEventListener('click', function () { openModal('scPrivacyModal'); });
    if ($('scAdPrivacyBtn')) $('scAdPrivacyBtn').addEventListener('click', function () {
        if (window.HamjaAds && typeof window.HamjaAds.openPrivacySettings === 'function') {
            window.HamjaAds.openPrivacySettings();
        } else {
            openModal('scPrivacyModal');
        }
    });
    if ($('scEnablePushBtn')) $('scEnablePushBtn').addEventListener('click', Notif.requestPermissionWithExplainer);
    if ($('scReliabilityGuideBtn')) $('scReliabilityGuideBtn').addEventListener('click', Notif.openReliabilityModal);
    if ($('scNotifDiagBtn')) $('scNotifDiagBtn').addEventListener('click', Notif.openDiagnosticsModal);

    // Data Mode Controls (Normal Mode vs Basic Mode)
    function syncDataModeButtons() {
        var basic = isBasicMode();
        if ($('scDataNormalBtn')) $('scDataNormalBtn').classList.toggle('active', !basic);
        if ($('scDataBasicBtn')) $('scDataBasicBtn').classList.toggle('active', basic);
        if ($('scLiveBasicHint')) $('scLiveBasicHint').style.display = basic ? 'flex' : 'none';
        if (DataPolicy && DataPolicy.applyModeDom) DataPolicy.applyModeDom();
    }

    function applyDataModeBehavior() {
        syncDataModeButtons();
        if (isBasicMode()) {
            try { focusMusic.pause(); } catch (e) {}
            try { albumAudio.pause(); musicState.playing = false; updatePlayerUI(); renderTrackList(); } catch (e) {}
        }
        if (currentUser) {
            var nm = (userProfile && userProfile.name) || (currentUser.email || '').split('@')[0] || t('app.studentFallback');
            Core.setAvatarEl($('scUserAvatar'), nm, userProfile ? (userProfile.photoData || '') : '');
            if ($('scProfileAvatar')) Core.setAvatarEl($('scProfileAvatar'), nm, userProfile ? (userProfile.photoData || '') : '');
            renderFriends();
            renderDailyLeaderboard();
            startHeartbeatTimer();
            loadFriendData();
            listenNotifications();
            startFriendEventListener();
            startLiveListener();
        }
    }

    if ($('scDataNormalBtn')) {
        $('scDataNormalBtn').addEventListener('click', function () {
            Core.haptic('tap');
            if (DataPolicy) DataPolicy.setMode('normal', { persistCloud: true });
            if (userProfile) userProfile.dataMode = 'normal';
            applyDataModeBehavior();
            showToast(t('dataMode.toastNormalOn'), 'success');
        });
    }
    if ($('scDataBasicBtn')) {
        $('scDataBasicBtn').addEventListener('click', function () {
            Core.haptic('tap');
            if (DataPolicy) DataPolicy.setMode('basic', { persistCloud: true });
            if (userProfile) userProfile.dataMode = 'basic';
            applyDataModeBehavior();
            showToast(t('dataMode.toastBasicOn'), 'success');
        });
    }
    if ($('scDataModeBadge')) {
        $('scDataModeBadge').addEventListener('click', function () {
            Core.haptic('tap');
            showPage('profile');
            setTimeout(function () {
                var card = $('scDataModeCard');
                if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }, 80);
        });
    }
    if (DataPolicy && DataPolicy.onChange) {
        DataPolicy.onChange(function () {
            syncDataModeButtons();
        });
    }
    if (DataPolicy && DataPolicy.maybeShowSlowNetworkBanner) {
        DataPolicy.maybeShowSlowNetworkBanner($('scSlowNetBannerHost'));
    }

    // Theme & Accent Controls
    function syncThemeButtons(mode, accent) {
        if ($('scThemeLightBtn')) $('scThemeLightBtn').className = mode === 'light' ? 'sc-btn sm full' : 'sc-btn ghost sm full';
        if ($('scThemeDarkBtn')) $('scThemeDarkBtn').className = mode === 'dark' ? 'sc-btn sm full' : 'sc-btn ghost sm full';
        if ($('scThemeSystemBtn')) $('scThemeSystemBtn').className = mode === 'system' ? 'sc-btn sm full' : 'sc-btn ghost sm full';
        document.querySelectorAll('#scAccentRow .sc-accent-dot').forEach(function (dot) {
            dot.classList.toggle('active', dot.getAttribute('data-accent') === accent);
        });
    }

    var initApp = Core.applyAppearance();
    syncThemeButtons(initApp.mode, initApp.accent);

    if ($('scThemeToggleBtn')) {
        $('scThemeToggleBtn').addEventListener('click', function () {
            Core.haptic('tap');
            var curDark = document.documentElement.getAttribute('data-theme') === 'dark';
            var next = Core.applyAppearance(curDark ? 'light' : 'dark');
            syncThemeButtons(next.mode, next.accent);
            showToast(next.isDark ? t('settings.toastDark') : t('settings.toastLight'));
        });
    }
    if ($('scThemeLightBtn')) $('scThemeLightBtn').addEventListener('click', function () { var r = Core.applyAppearance('light'); syncThemeButtons(r.mode, r.accent); showToast(t('settings.toastLight')); });
    if ($('scThemeDarkBtn')) $('scThemeDarkBtn').addEventListener('click', function () { var r = Core.applyAppearance('dark'); syncThemeButtons(r.mode, r.accent); showToast(t('settings.toastDark')); });
    if ($('scThemeSystemBtn')) $('scThemeSystemBtn').addEventListener('click', function () { var r = Core.applyAppearance('system'); syncThemeButtons(r.mode, r.accent); showToast(t('settings.toastSystem')); });

    document.querySelectorAll('#scAccentRow .sc-accent-dot').forEach(function (dot) {
        dot.addEventListener('click', function () {
            Core.haptic('tap');
            var acc = dot.getAttribute('data-accent');
            if (window.HamjaAds && typeof window.HamjaAds.isAccentAllowed === 'function' && !window.HamjaAds.isAccentAllowed(acc)) {
                if (typeof window.HamjaAds.openConfirm === 'function') {
                    window.HamjaAds.openConfirm('premium_themes', acc);
                }
                return;
            }
            var r = Core.applyAppearance(null, acc);
            syncThemeButtons(r.mode, r.accent);
            showToast(t('settings.toastAccent'), 'success');
        });
    });

    // Notification Settings Bindings
    function initNotificationControls() {
        var p = Notif.getPrefs();
        var map = [
            ['scNotifChatPref', 'chat'],
            ['scNotifReminderPref', 'reminder'],
            ['scNotifStudyPref', 'friend'],
            ['scNotifFriendReqPref', 'friendRequest'],
            ['scNotifFeedPref', 'feed'],
            ['scNotifStreakPref', 'streak'],
            ['scNotifTimerPref', 'timer'],
            ['scNotifSoundPref', 'sound'],
            ['scNotifVibratePref', 'vibrate'],
            ['scNotifDndPref', 'dndEnabled']
        ];
        map.forEach(function (pair) {
            var el = $(pair[0]);
            if (!el) return;
            el.checked = !!p[pair[1]];
            el.addEventListener('change', function () {
                Core.haptic('tap');
                var patch = {};
                patch[pair[1]] = el.checked;
                var updated = Notif.savePrefs(patch);
                if (pair[1] === 'dndEnabled' && $('scDndTimesRow')) {
                    $('scDndTimesRow').style.display = updated.dndEnabled ? 'grid' : 'none';
                }
                showToast(el.checked ? t('settings.notifToggleOn') : t('settings.notifToggleOff'));
            });
        });

        if ($('scDndTimesRow')) $('scDndTimesRow').style.display = p.dndEnabled ? 'grid' : 'none';
        if ($('scReminderTimeInput')) {
            $('scReminderTimeInput').value = p.reminderTime || '20:00';
            $('scReminderTimeInput').addEventListener('change', function () {
                Notif.savePrefs({ reminderTime: $('scReminderTimeInput').value || '20:00' });
                showToast(t('settings.reminderTimeSaved'), 'success');
            });
        }
        if ($('scDndStart')) {
            $('scDndStart').value = p.dndStart || '23:00';
            $('scDndStart').addEventListener('change', function () {
                Notif.savePrefs({ dndStart: $('scDndStart').value || '23:00' });
            });
        }
        if ($('scDndEnd')) {
            $('scDndEnd').value = p.dndEnd || '06:00';
            $('scDndEnd').addEventListener('change', function () {
                Notif.savePrefs({ dndEnd: $('scDndEnd').value || '06:00' });
            });
        }
    }
    initNotificationControls();

    function refreshChatHeadsUi() {
        var br = getAndroidBridge();
        var groupTitle = $('scChatHeadsGroupTitle');
        var card = $('scChatHeadsCard');
        var supported = !!(br && typeof br.areBubblesAllowed === 'function' && typeof br.isChatHeadsEnabled === 'function');
        if (groupTitle) groupTitle.style.display = supported ? '' : 'none';
        if (card) card.style.display = supported ? '' : 'none';
        if (!supported) return;

        try {
            var enabled = !!br.isChatHeadsEnabled();
            if ($('scChatHeadsPref')) $('scChatHeadsPref').checked = enabled;
        } catch (e) {}

        try {
            var osAllowed = !!br.areBubblesAllowed();
            var stEl = $('scChatHeadsOsStatus');
            if (stEl) {
                stEl.textContent = osAllowed ? t('settings.chatHeadsStatusOn') : t('settings.chatHeadsStatusOff');
                stEl.classList.toggle('ok', osAllowed);
            }
        } catch (e) {}
    }

    function initChatHeadsControls() {
        var br = getAndroidBridge();
        if (!br || typeof br.areBubblesAllowed !== 'function') return;
        refreshChatHeadsUi();

        if ($('scChatHeadsPref')) {
            $('scChatHeadsPref').addEventListener('change', function () {
                Core.haptic('tap');
                var enabled = !!$('scChatHeadsPref').checked;
                try {
                    if (typeof br.setChatHeadsEnabled === 'function') br.setChatHeadsEnabled(enabled);
                } catch (e) {}
                if (currentUser) {
                    db.collection('users').doc(currentUser.uid).set({ chatHeadsEnabled: enabled }, { merge: true }).catch(function () {});
                    if (userProfile) userProfile.chatHeadsEnabled = enabled;
                }
                showToast(enabled ? t('settings.chatHeadsEnabledToast') : t('settings.chatHeadsDisabledToast'));
                refreshChatHeadsUi();
            });
        }
        if ($('scChatHeadsSettingsBtn')) {
            $('scChatHeadsSettingsBtn').addEventListener('click', function () {
                Core.haptic('tap');
                try {
                    if (typeof br.openBubbleSettings === 'function') br.openBubbleSettings();
                } catch (e) {}
            });
        }
        window.addEventListener('focus', refreshChatHeadsUi);
        document.addEventListener('visibilitychange', function () {
            if (!document.hidden) refreshChatHeadsUi();
        });
    }
    initChatHeadsControls();

    if ($('scUserChip')) $('scUserChip').addEventListener('click', function () { showPage('profile'); });

    renderTrackList();
    updatePlayerUI();
    restoreTimerState();
    renderSubjectTotals();
    renderSubjectTotalsPreview();

    function handleNotifHashNav() {
        var h = (location.hash || '').replace('#', '').trim();
        if (!h) return;
        if (h === 'chat') {
            setTimeout(function () { showPage('chat'); }, 150);
            try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
            return;
        }
        if (h === 'requests') {
            setTimeout(function () {
                showPage('friends');
                var reqEl = $('scRequestsList');
                if (reqEl && reqEl.scrollIntoView) reqEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }, 350);
            try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
            return;
        }
        var valid = ['dashboard', 'timer', 'feed', 'music', 'friends', 'challenge', 'history', 'leaderboard', 'profile'];
        if (valid.indexOf(h) !== -1) {
            setTimeout(function () { showPage(h); }, 350);
            try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
        }
    }
    window.addEventListener('load', handleNotifHashNav);
    window.addEventListener('hashchange', handleNotifHashNav);
    document.addEventListener('click', function once() { unlockAlarmAudio(); }, { once: true });

    // Live Study Status (chunked uid-in listeners + timestamp elapsed calculation)
    var LIVE_COLLECTION = 'liveStudyStatus';
    var LIVE_HEARTBEAT_MS = 30000;
    var liveUnsubs = [];
    var liveStarted = false;
    var liveFriendStatus = {};
    var liveDisplayFloor = {};
    var liveStartedAtSentSid = '';
    var liveLastSig = '';
    var liveLastPushAt = 0;

    function liveFmtClock(sec) {
        if (typeof sec !== 'number' || !isFinite(sec) || sec < 0) return '—';
        sec = Math.max(0, Math.floor(sec));
        return digits(Core.pad(Math.floor(sec / 3600)) + ':' + Core.pad(Math.floor((sec % 3600) / 60)) + ':' + Core.pad(sec % 60));
    }
    function liveSig() {
        return [
            timerState.startedAt ? '1' : '0',
            timerState.running ? '1' : '0',
            timerState.mode || 'countdown',
            timerState.subject || '',
            timerState.startedAt || 0,
            timerState.accumulatedPausedMs || 0,
            timerState.totalSec || 0
        ].join('|');
    }
    function pushLiveStatus() {
        if (!currentUser) return;
        var doc = db.collection(LIVE_COLLECTION).doc(currentUser.uid);
        var started = !!timerState.startedAt;
        var curNow = nowMs();
        liveLastPushAt = Date.now();
        if (!started) {
            liveStartedAtSentSid = '';
            delete liveDisplayFloor[currentUser.uid];
            doc.delete().catch(function () {});
            return;
        }
        var el = getElapsedSec();
        var sid = timerState.sessionId || '';
        var payload = {
            uid: currentUser.uid,
            sessionId: sid,
            name: (userProfile && userProfile.name) || (currentUser.email || '').split('@')[0] || 'Student',
            subject: timerState.subject || 'Study',
            mode: timerState.mode || 'countdown',
            status: timerState.running ? 'studying' : 'paused',
            startedAt: timerState.startedAt,
            pausedAt: timerState.pausedAt || null,
            accumulatedPausedMs: timerState.accumulatedPausedMs || 0,
            plannedDurationSec: timerState.totalSec || 0,
            elapsedSec: el,
            lastHeartbeat: curNow,
            updatedAt: curNow,
            updatedAtServer: FV.serverTimestamp()
        };
        if (liveStartedAtSentSid !== sid) {
            payload.startedAtServer = FV.serverTimestamp();
            liveStartedAtSentSid = sid;
        }
        doc.set(payload, { merge: true }).catch(function () {});
    }
    function applyLiveChunkSnap(chunk, snap) {
        var fromCache = !!(snap && snap.metadata && snap.metadata.fromCache);
        var chunkSet = {};
        chunk.forEach(function (u) { chunkSet[u] = true; });
        var prevByUid = {};
        Object.keys(liveFriendStatus).forEach(function (u) {
            if (chunkSet[u]) {
                prevByUid[u] = liveFriendStatus[u];
                delete liveFriendStatus[u];
            }
        });
        var recvAt = Date.now();
        var seenInSnap = {};
        snap.forEach(function (d) {
            var v = d.data() || {};
            var uid = v.uid || d.id;
            v.uid = uid;
            seenInSnap[uid] = true;
            var prev = prevByUid[uid];
            var newUpd = Core.getMessageTime(v.updatedAtServer) || Core.getMessageTime(v.updatedAt || v.lastHeartbeat) || 0;
            var prevUpd = prev ? (Core.getMessageTime(prev.updatedAtServer) || Core.getMessageTime(prev.updatedAt || prev.lastHeartbeat) || 0) : 0;

            if (fromCache && prev && (
                (!prev._fromCache && (recvAt - (prev._localRecvAt || 0)) < 90000 && newUpd <= prevUpd) ||
                (prevUpd > 0 && newUpd > 0 && newUpd < prevUpd)
            )) {
                liveFriendStatus[uid] = prev;
                return;
            }

            var sameSession = !!(prev &&
                (prev.sessionId || '') === (v.sessionId || '') &&
                (prev.subject || '') === (v.subject || '') &&
                (Core.getMessageTime(prev.startedAt) || 0) === (Core.getMessageTime(v.startedAt) || 0));
            var sameHb = sameSession && prev.status === v.status &&
                Number(prev.lastHeartbeat || 0) === Number(v.lastHeartbeat || 0);

            v._fromCache = fromCache;
            v._localRecvAt = (sameHb && prev._localRecvAt) ? prev._localRecvAt : recvAt;
            v._baseElapsedSec = Number(v.elapsedSec) || 0;
            liveFriendStatus[uid] = v;
        });

        // If an un-settled initial cache snapshot omitted a known active user, keep until server confirms
        Object.keys(prevByUid).forEach(function (u) {
            if (!seenInSnap[u] && fromCache && !prevByUid[u]._fromCache && (recvAt - (prevByUid[u]._localRecvAt || 0)) < 90000) {
                liveFriendStatus[u] = prevByUid[u];
            } else if (!seenInSnap[u] && !fromCache) {
                delete liveDisplayFloor[u];
            }
        });
        renderLiveStatus();
    }
    function refreshLiveStatusOnce() {
        if (!currentUser) return Promise.resolve();
        var chunks = chunkArray(uniqueFriendAndMeUids(), 10);
        return Promise.all(chunks.map(function (chunk) {
            var q = db.collection(LIVE_COLLECTION).where('uid', 'in', chunk);
            return q.get({ source: 'server' }).catch(function () { return q.get(); }).then(function (snap) {
                applyLiveChunkSnap(chunk, snap);
            }).catch(function () {});
        })).then(function () { renderLiveStatus(); });
    }
    if ($('scLiveRefreshBtn')) {
        $('scLiveRefreshBtn').addEventListener('click', function () {
            Core.haptic('tap');
            var btn = $('scLiveRefreshBtn');
            if (btn) btn.classList.add('spinning');
            refreshLiveStatusOnce().finally(function () {
                setTimeout(function () { if (btn) btn.classList.remove('spinning'); }, 550);
            });
        });
    }
    function startLiveListener() {
        stopLiveListener();
        if (!currentUser) return;
        if (isBasicMode()) {
            refreshLiveStatusOnce();
            return;
        }
        var chunks = chunkArray(uniqueFriendAndMeUids(), 10);
        chunks.forEach(function (chunk) {
            var unsub = db.collection(LIVE_COLLECTION)
                .where('uid', 'in', chunk)
                .onSnapshot(function (snap) {
                    applyLiveChunkSnap(chunk, snap);
                }, function () { renderLiveStatus(); });
            liveUnsubs.push(unsub);
        });
    }
    function stopLiveListener() {
        liveUnsubs.forEach(function (u) { try { u(); } catch (e) {} });
        liveUnsubs = [];
        liveFriendStatus = {};
        liveDisplayFloor = {};
        renderLiveStatus();
    }
    function liveElapsedSec(v) {
        if (!v) return -1;
        var curNow = nowMs();
        var sAt = Core.getMessageTime(v.startedAt || v.startTime || v.startedAtServer);
        var pAt = Core.getMessageTime(v.pausedAt);
        var uAt = Core.getMessageTime(v.updatedAtServer) || Core.getMessageTime(v.updatedAt || v.lastHeartbeat);
        var accPause = Number(v.accumulatedPausedMs) || 0;
        var isPaused = (v.status === 'paused' || pAt > 0);
        var hasElapsedField = typeof v.elapsedSec === 'number' && isFinite(v.elapsedSec) && v.elapsedSec >= 0;
        var baseElapsed = hasElapsedField ? Math.floor(v.elapsedSec) : 0;

        if (!sAt && (!hasElapsedField || baseElapsed <= 0)) {
            return -1;
        }

        var sidKey = String(v.sessionId || '') + '|' + String(v.subject || '') + '|' + String(sAt || 0);
        var uid = v.uid || '';
        var floorObj = uid ? liveDisplayFloor[uid] : null;
        if (floorObj && floorObj.sidKey !== sidKey) {
            floorObj = null;
            if (uid) delete liveDisplayFloor[uid];
        }

        var el = 0;
        if (isPaused) {
            if (sAt && pAt && pAt >= sAt) {
                el = Math.max(0, Math.floor((pAt - sAt - accPause) / 1000));
            } else {
                el = baseElapsed;
            }
        } else {
            var fromStart = sAt ? Math.floor((curNow - sAt - accPause) / 1000) : -1;
            var sinceRecv = v._localRecvAt ? Math.max(0, Math.floor((Date.now() - v._localRecvAt) / 1000)) : 0;
            var sinceUpd = (uAt && curNow >= uAt) ? Math.max(0, Math.floor((curNow - uAt) / 1000)) : sinceRecv;
            var monotonicFromHb = baseElapsed + Math.max(sinceUpd, sinceRecv);
            if (!sAt || fromStart < 0 || (baseElapsed > 0 && fromStart + 5 < baseElapsed)) {
                el = monotonicFromHb;
            } else {
                el = Math.max(0, fromStart);
            }
            if (floorObj && el < floorObj.maxSec) {
                el = floorObj.maxSec;
            }
        }

        if (v.mode !== 'stopwatch' && Number(v.plannedDurationSec) > 0) {
            el = Math.min(Number(v.plannedDurationSec), Math.max(0, el));
        } else {
            el = Math.max(0, el);
        }

        if (uid && !isPaused) {
            liveDisplayFloor[uid] = { sidKey: sidKey, maxSec: el };
        }
        return el;
    }
    function isLiveEntryActive(v, curNow) {
        if (!v || v.duplicate === true) return false;
        if (v.status === 'stopped' || v.status === 'completed' || v.status === 'cancelled') return false;
        var sAt = Core.getMessageTime(v.startedAt || v.startTime || v.startedAtServer);
        var uAt = Core.getMessageTime(v.updatedAtServer) || Core.getMessageTime(v.updatedAt || v.lastHeartbeat);
        if (!sAt && typeof v.elapsedSec !== 'number') return false;
        var mode = v.mode === 'stopwatch' ? 'stopwatch' : 'countdown';
        var accPause = Number(v.accumulatedPausedMs) || 0;
        var pAt = Core.getMessageTime(v.pausedAt);
        var isPaused = v.status === 'paused' || pAt > 0;
        var lastHb = Core.getMessageTime(v.lastHeartbeat) || uAt || sAt;

        if (!isPaused && lastHb && lastHb <= curNow + 10000 && (curNow - lastHb) > STOPWATCH_STALE_MS) {
            return false;
        }
        if (isPaused && lastHb && (curNow - lastHb) > 12 * 3600 * 1000) {
            return false;
        }

        if (mode === 'countdown') {
            var planned = Number(v.plannedDurationSec) || 0;
            if (planned > 0 && !isPaused) {
                if (sAt && sAt <= curNow + 10000) {
                    var effEnd = sAt + planned * 1000 + accPause;
                    if (curNow >= effEnd) return false;
                } else {
                    var curEl = liveElapsedSec(v);
                    if (curEl >= 0 && curEl >= planned) return false;
                }
            }
            return true;
        }
        return true;
    }
    function renderLiveStatus() {
        var el = $('scLiveList');
        var cnt = $('scLiveCount');
        if (!el) return;
        if (!currentUser) { el.innerHTML = ''; if (cnt) cnt.textContent = '—'; return; }
        var curNow = nowMs();
        var rows = [];
        Object.keys(liveFriendStatus).forEach(function (uid) {
            var v = liveFriendStatus[uid];
            if (!isLiveEntryActive(v, curNow)) return;
            var isMe = uid === currentUser.uid;
            if (!isMe && friends.indexOf(uid) === -1) return;
            rows.push({ uid: uid, v: v, me: isMe, sec: liveElapsedSec(v) });
        });
        rows.sort(function (a, b) {
            if (a.me !== b.me) return a.me ? -1 : 1;
            if (b.sec !== a.sec) return b.sec - a.sec;
            return String(a.uid).localeCompare(String(b.uid));
        });
        if (cnt) cnt.textContent = rows.length ? t('dash.liveCountActive', { n: digits(rows.length) }) : t('dash.liveCountNone');
        if (!rows.length) {
            el.innerHTML = '<div class="sc-empty" style="padding:22px 12px;"><i class="fas fa-book-open-reader"></i><p>' + escapeHtml(t('dash.liveEmpty')).replace(/\n/g, '<br>') + '</p></div>';
            return;
        }

        var existingRows = el.querySelectorAll('.sc-live-row[data-live-uid]');
        var canPatch = existingRows.length === rows.length;
        if (canPatch) {
            for (var idx = 0; idx < rows.length; idx++) {
                if (existingRows[idx].getAttribute('data-live-uid') !== rows[idx].uid) {
                    canPatch = false;
                    break;
                }
            }
        }
        if (canPatch) {
            rows.forEach(function (r, idx) {
                var row = existingRows[idx];
                var v = r.v;
                var paused = v.status === 'paused';
                row.className = 'sc-live-row' + (r.me ? ' me' : '') + (paused ? ' paused' : '');
                var dot = row.querySelector('.sc-live-dot');
                if (dot) dot.className = 'sc-live-dot' + (paused ? ' paused' : '');
                var subEl = row.querySelector('.sc-live-sub');
                var subj = subjText(v.subject || 'Study');
                var subLine = paused ? t('dash.livePaused', { subject: subj }) : t('dash.liveStudying', { subject: subj });
                if (subEl) subEl.textContent = subLine;
                var timeEl = row.querySelector('.sc-live-time');
                if (timeEl) timeEl.textContent = liveFmtClock(r.sec);
            });
            return;
        }

        el.innerHTML = '';
        rows.forEach(function (r) {
            var v = r.v;
            var paused = v.status === 'paused';
            var row = document.createElement('div');
            row.className = 'sc-live-row' + (r.me ? ' me' : '') + (paused ? ' paused' : '');
            row.setAttribute('data-live-uid', r.uid);
            var subj = subjText(v.subject || 'Study');
            var subLine = paused ? t('dash.livePaused', { subject: subj }) : t('dash.liveStudying', { subject: subj });
            row.innerHTML = '<span class="sc-live-dot' + (paused ? ' paused' : '') + '"></span>' +
                '<div class="sc-live-info"><div class="sc-live-name"><span>' + escapeHtml(v.name || t('app.friendFallback')) + '</span>' + (r.me ? '<span class="sc-dlb-you-tag">' + escapeHtml(t('app.youTag')) + '</span>' : '') + '</div>' +
                '<div class="sc-live-sub">' + escapeHtml(subLine) + '</div></div>' +
                '<div class="sc-live-time" data-uid="' + escapeHtml(r.uid) + '">' + escapeHtml(liveFmtClock(r.sec)) + '</div>';
            el.appendChild(row);
        });
    }

    setInterval(function () {
        if (currentUser && !liveStarted) {
            liveStarted = true; liveLastSig = ''; liveLastPushAt = 0;
            startLiveListener(); pushLiveStatus(); liveLastSig = liveSig();
        } else if (!currentUser && liveStarted) {
            liveStarted = false; stopLiveListener();
        }
        if (!currentUser || document.hidden) return;
        var sig = liveSig();
        if (sig !== liveLastSig) {
            liveLastSig = sig;
            pushLiveStatus();
        } else if (timerState.startedAt && timerState.running && (Date.now() - liveLastPushAt) >= LIVE_HEARTBEAT_MS) {
            pushLiveStatus();
        }
    }, 2000);

    setInterval(function () {
        if (document.hidden || currentPage !== 'dashboard') return;
        var list = $('scLiveList');
        if (!list) return;
        var curNow = nowMs();
        var needsPrune = false;
        list.querySelectorAll('.sc-live-time').forEach(function (node) {
            var v = liveFriendStatus[node.getAttribute('data-uid')];
            if (!v || !isLiveEntryActive(v, curNow)) {
                needsPrune = true;
                return;
            }
            node.textContent = liveFmtClock(liveElapsedSec(v));
        });
        if (needsPrune) renderLiveStatus();
    }, 1000);

    var friendEventUnsub = null;
    var seenFriendEvents = {};
    function startFriendEventListener() {
        stopFriendEventListener();
        if (!currentUser || isBasicMode()) return;
        friendEventUnsub = db.collection('friendTimerEvents')
            .where('friendUids', 'array-contains', currentUser.uid)
            .limit(30)
            .onSnapshot(function (snap) {
                snap.docChanges().forEach(function (ch) {
                    if (ch.type !== 'added') return;
                    if (seenFriendEvents[ch.doc.id]) return;
                    seenFriendEvents[ch.doc.id] = true;
                    var v = ch.doc.data() || {};
                    if (!v.fromUid || v.fromUid === currentUser.uid) return;
                    if (Date.now() - (v.createdAt || 0) > 120000) return;
                    if (!isFriendNotifEnabled()) return;
                    var name = v.fromName || t('app.friendFallback');
                    var subj = subjText(v.subject || 'Study');
                    var durStr = fmtDurationFull(v.durationSec || 0);
                    if (v.type === 'completion') {
                        showToast(t('friends.eventComplete', { name: name, subject: subj, time: durStr }), 'success');
                    } else {
                        showToast(t('friends.eventStart', { name: name, subject: subj, time: durStr }), 'success');
                    }
                });
            }, function () {});
    }
    function stopFriendEventListener() { if (friendEventUnsub) { friendEventUnsub(); friendEventUnsub = null; } }

    document.addEventListener('visibilitychange', function () {
        if (!currentUser) return;
        if (document.hidden) {
            if (isBasicMode()) {
                stopLiveListener();
                stopFriendEventListener();
            }
        } else {
            if (isBasicMode()) {
                heartbeat();
                if (currentPage === 'dashboard') refreshLiveStatusOnce();
            } else if (liveStarted) {
                heartbeat();
                renderLiveStatus();
            }
        }
    });

    // Live Bilingual Re-Render Hook (no page reload required)
    window.onLanguageChanged = function (lang, pref) {
        if (AuthUI && AuthUI.refreshAuthLabels) AuthUI.refreshAuthLabels();
        syncLangButtons(pref);
        syncDataModeButtons();
        updateGreeting();
        renderAll();
        renderTrackList();
        updatePlayerUI();
        renderTimerAll();
        renderSubjectTotals();
        renderFriends();
        renderRequests();
        renderLiveStatus();
        renderNotifications(lastNotifList);
        if (currentPage === 'leaderboard') loadLeaderboard(lastLbRange);
        if (Feed && Feed.onLangChanged) Feed.onLangChanged();
        if (window.HamjaChat && typeof window.HamjaChat.onLanguageChanged === 'function') {
            window.HamjaChat.onLanguageChanged(lang, pref);
        }
        if (Notif && Notif.updateNotifStatusBanner) Notif.updateNotifStatusBanner();
        if (currentUser && Notif && Notif.syncPrefsToCloud) Notif.syncPrefsToCloud(currentUser.uid);
    };

    // ============================================================
    // Hidden Per-User Data Recalculation Tool (7-Tap Version Trigger)
    // "আজকের ডাটা পুনর্গণনা" — Strictly recalculates ONLY currentUser.uid's own data.
    // NEVER deletes any session documents; duplicates are only marked duplicate: true.
    // ============================================================
    var repairPlan = null;
    var repairBackupDone = false;

    function runRepairDryRun() {
        if (!currentUser || !currentUser.uid) {
            return Promise.reject(new Error('not-logged-in'));
        }
        var uid = currentUser.uid;
        var statusEl = $('scRepairStatus');
        var backupBtn = $('scRepairBackupBtn');
        var applyBtn = $('scRepairApplyBtn');
        repairPlan = null;
        repairBackupDone = false;
        if (backupBtn) backupBtn.disabled = true;
        if (applyBtn) applyBtn.disabled = true;
        if (statusEl) statusEl.innerHTML = '⏳ আপনার ডাটা স্ক্যান করা হচ্ছে…';

        var sessReq = db.collection('studySessions').where('uid', '==', uid).get({ source: 'server' })
            .catch(function () { return db.collection('studySessions').where('uid', '==', uid).get(); });
        var userReq = db.collection('users').doc(uid).get({ source: 'server' })
            .catch(function () { return db.collection('users').doc(uid).get(); });

        return Promise.all([sessReq, userReq]).then(function (pair) {
            var sessSnap = pair[0];
            var uSnap = pair[1];
            var uData = uSnap.exists ? (uSnap.data() || {}) : {};
            var rawDocs = [];
            var validUnfilteredCount = 0;

            sessSnap.forEach(function (d) {
                var v = d.data() || {};
                rawDocs.push({ id: d.id, data: v });
                if (v.duplicate !== true && v.status !== 'running' && v.status !== 'stopped' && v.status !== 'cancelled' && Number(v.durationSec) >= 1) {
                    validUnfilteredCount++;
                }
            });

            var refNow = nowMs();
            var summary = Metrics.computeUserStudySummary(rawDocs, uid, refNow);
            var stuckRunningDocs = Metrics.detectStuckRunningDocs(rawDocs, timerState.sessionId || null, refNow, STOPWATCH_STALE_MS);
            var duplicateDocs = summary.duplicateSessions || [];

            var checkDateKeys = Object.keys(summary.dateSet || {});
            for (var dOff = 0; dOff < 30; dOff++) {
                var dkRecent = dateKey(refNow - dOff * 86400000);
                if (checkDateKeys.indexOf(dkRecent) === -1) checkDateKeys.push(dkRecent);
            }

            return Promise.all(checkDateKeys.map(function (dk) {
                return db.collection('studyFeed').doc(dk).collection('entries').doc(uid).get({ source: 'server' })
                    .catch(function () { return db.collection('studyFeed').doc(dk).collection('entries').doc(uid).get(); })
                    .then(function (fSnap) { return { dateKey: dk, exists: fSnap.exists, data: fSnap.exists ? (fSnap.data() || {}) : null }; })
                    .catch(function () { return { dateKey: dk, exists: false, data: null }; });
            })).then(function (feedSnaps) {
                var existingFeed = {};
                feedSnaps.forEach(function (fs) { if (fs.exists) existingFeed[fs.dateKey] = fs.data; });

                var tk = summary.todayKey || todayKey();
                var todayBucket = (summary.byDate && summary.byDate[tk]) || null;
                var beforeTodayFeedSec = (existingFeed[tk] && existingFeed[tk].totalSec) ? Number(existingFeed[tk].totalSec) : 0;
                var beforeTodayFeedSessions = (existingFeed[tk] && existingFeed[tk].sessionsCount) ? Number(existingFeed[tk].sessionsCount) : 0;
                var afterTodaySec = summary.todaySec || 0;
                var afterTodaySessions = summary.todaySessionsCount || 0;
                var dupExtraSec = duplicateDocs.reduce(function (s, x) { return s + (x.durationSec || 0); }, 0);

                // Count unfiltered today total BEFORE dedup (including duplicates marked only in this scan)
                var beforeTodayRawSec = afterTodaySec;
                var beforeTodayRawCount = afterTodaySessions;
                duplicateDocs.forEach(function (d) {
                    var effTs = d.completedAt || d.startedAt || refNow;
                    if (dateKey(effTs) === tk) {
                        beforeTodayRawSec += (d.durationSec || 0);
                        beforeTodayRawCount += 1;
                    }
                });

                var todaySubjLines = [];
                var todaySubjMap = summary.todaySubjects || {};
                Object.keys(todaySubjMap).sort(function (a, b) { return todaySubjMap[b] - todaySubjMap[a]; }).forEach(function (k) {
                    todaySubjLines.push(subjText(k) + ': ' + fmtDurationFull(todaySubjMap[k]));
                });

                repairPlan = {
                    uid: uid,
                    todayKey: tk,
                    scannedAt: Date.now(),
                    rawSessionCount: rawDocs.length,
                    validCount: validUnfilteredCount,
                    keptCount: summary.keptSessions.length,
                    duplicateDocs: duplicateDocs,
                    stuckRunningDocs: stuckRunningDocs,
                    dupExtraSec: dupExtraSec,
                    byDate: summary.byDate,
                    checkDateKeys: checkDateKeys,
                    existingFeed: existingFeed,
                    beforeUser: {
                        totalStudySeconds: Number(uData.totalStudySeconds) || 0,
                        lastStudyDate: uData.lastStudyDate || '',
                        streak: Number(uData.streak) || 0,
                        name: uData.name || 'Student',
                        photoData: uData.photoData || '',
                        showInFeed: uData.showInFeed !== false
                    },
                    afterUser: {
                        totalStudySeconds: summary.totalSec,
                        lastStudyDate: summary.latestDateKey,
                        streak: summary.streak
                    },
                    beforeTodayFeedSec: beforeTodayFeedSec,
                    beforeTodayFeedSessions: beforeTodayFeedSessions,
                    beforeTodayRawSec: beforeTodayRawSec,
                    beforeTodayRawCount: beforeTodayRawCount,
                    afterTodayFeedSec: afterTodaySec,
                    afterTodaySessions: afterTodaySessions,
                    todaySubjects: todaySubjMap,
                    todaySubjLines: todaySubjLines,
                    subjTotals: summary.subjectTotals,
                    backupPayload: {
                        exportedAt: new Date().toISOString(),
                        uid: uid,
                        userProfile: uData,
                        studySessions: rawDocs,
                        studyFeedEntries: existingFeed,
                        localSubjectTotals: getSubjectTotals()
                    }
                };

                // Strictly PII-free console dry-run report (no email, name, or tokens)
                console.log('[HamjaRepair] DryRun', {
                    dateKey: tk,
                    validCompletedCount: validUnfilteredCount,
                    keptCount: summary.keptSessions.length,
                    duplicateFlaggedCount: duplicateDocs.length,
                    stuckRunningCount: stuckRunningDocs.length,
                    todayTotalBeforeSec: beforeTodayFeedSec,
                    todayTotalAfterSec: afterTodaySec,
                    todaySessionsBefore: beforeTodayFeedSessions,
                    todaySessionsAfter: afterTodaySessions,
                    todaySubjectsAfter: todaySubjMap,
                    overallBeforeSec: repairPlan.beforeUser.totalStudySeconds,
                    overallAfterSec: summary.totalSec,
                    streakBefore: repairPlan.beforeUser.streak,
                    streakAfter: summary.streak
                });

                if (statusEl) {
                    statusEl.innerHTML =
                        '<div><strong>পাওয়া সেশন:</strong> ' + digits(validUnfilteredCount) + 'টি | ডুপ্লিকেট (<code>duplicate: true</code> হবে): <strong>' + digits(duplicateDocs.length) + 'টি</strong>' +
                        (dupExtraSec > 0 ? (' (' + escapeHtml(fmtDurationFull(dupExtraSec)) + ')') : '') + ' | স্টাক running: <strong>' + digits(stuckRunningDocs.length) + 'টি</strong></div>' +
                        '<div style="margin-top:6px;"><strong>আজকের ফিড/মোট:</strong> ' + escapeHtml(fmtDurationFull(beforeTodayFeedSec)) + ' (' + digits(beforeTodayFeedSessions) + ' সেশন) → <strong>' + escapeHtml(fmtDurationFull(afterTodaySec)) + ' (' + digits(afterTodaySessions) + ' সেশন)</strong></div>' +
                        '<div><strong>আজকের বিষয়:</strong> ' + (todaySubjLines.length ? escapeHtml(todaySubjLines.join(' • ')) : '—') + '</div>' +
                        '<div style="margin-top:4px;"><strong>সর্বমোট সময়:</strong> ' + escapeHtml(fmtDurationFull(repairPlan.beforeUser.totalStudySeconds)) + ' → <strong>' + escapeHtml(fmtDurationFull(summary.totalSec)) + '</strong></div>' +
                        '<div><strong>স্ট্রিক:</strong> ' + digits(repairPlan.beforeUser.streak) + ' → <strong>' + digits(summary.streak) + '</strong> (' + escapeHtml(summary.latestDateKey || '—') + ')</div>' +
                        '<div style="margin-top:6px;color:var(--muted);font-size:.78rem;">কোনো ডাটা ডিলিট হবে না। ধাপ ২-এ JSON ব্যাকআপ ডাউনলোড করলে সেভ বাটন চালু হবে।</div>';
                }
                if (backupBtn) backupBtn.disabled = false;
                if (applyBtn) applyBtn.disabled = true;
                return repairPlan;
            });
        }).catch(function (err) {
            if (statusEl) statusEl.textContent = 'স্ক্যান ব্যর্থ হয়েছে: ' + (err && err.message ? err.message : 'Error');
            throw err;
        });
    }

    function downloadRepairBackup() {
        if (!repairPlan) return;
        var jsonStr = JSON.stringify(repairPlan.backupPayload, null, 2);
        try { localStorage.setItem('sc_repair_last_backup_v1', jsonStr); } catch (e) {}
        var fileName = 'hamja-study-backup-' + repairPlan.uid.slice(0, 8) + '-' + todayKey() + '.json';
        try {
            var blob = new Blob([jsonStr], { type: 'application/json' });
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = fileName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) {} }, 2000);
        } catch (e) {}
        repairBackupDone = true;
        if ($('scRepairApplyBtn')) $('scRepairApplyBtn').disabled = false;
        showToast('ব্যাকআপ JSON সংরক্ষিত হয়েছে। এখন পুনর্গণনা সেভ করতে পারেন।', 'success');
    }

    function applyRepairChanges() {
        if (!currentUser || !repairPlan || repairPlan.uid !== currentUser.uid) {
            return Promise.reject(new Error('Scan required'));
        }
        if (!repairBackupDone) {
            showToast('আগে ধাপ ২-এর JSON ব্যাকআপ ডাউনলোড করুন।', 'error');
            return Promise.reject(new Error('Backup required'));
        }
        var uid = currentUser.uid;
        var statusEl = $('scRepairStatus');
        var applyBtn = $('scRepairApplyBtn');
        if (applyBtn) applyBtn.disabled = true;
        if (statusEl) statusEl.innerHTML = '⏳ আপনার ডাটা পুনর্গণনা ও সেভ করা হচ্ছে…';

        var appliedAt = nowMs();
        var ops = [];

        // NEVER delete studySessions docs — strictly mark duplicate: true for auditability
        repairPlan.duplicateDocs.forEach(function (dup) {
            ops.push({
                type: 'update',
                ref: db.collection('studySessions').doc(dup.id),
                data: {
                    duplicate: true,
                    excludedAt: appliedAt,
                    excludedReason: 'duplicate_repair'
                }
            });
        });

        // Clean up stuck/orphaned running sessions owned by currentUser without deleting them
        (repairPlan.stuckRunningDocs || []).forEach(function (st) {
            ops.push({
                type: 'update',
                ref: db.collection('studySessions').doc(st.id),
                data: {
                    status: 'stopped',
                    endedAt: appliedAt,
                    finalized: true,
                    excludedReason: 'stuck_running_cleanup'
                }
            });
        });

        repairPlan.checkDateKeys.forEach(function (dk) {
            var bucket = repairPlan.byDate[dk];
            var fRef = db.collection('studyFeed').doc(dk).collection('entries').doc(uid);
            var prevEntry = repairPlan.existingFeed[dk];
            if (!bucket || bucket.totalSec <= 0) {
                if (prevEntry && (prevEntry.totalSec > 0 || prevEntry.sessionsCount > 0)) {
                    ops.push({
                        type: 'setMerge',
                        ref: fRef,
                        data: {
                            uid: uid,
                            totalSec: 0,
                            sessionsCount: 0,
                            subjects: {},
                            creditedSessionIds: [],
                            updatedAt: appliedAt
                        }
                    });
                }
            } else if (repairPlan.beforeUser.showInFeed !== false || prevEntry) {
                ops.push({
                    type: 'set',
                    ref: fRef,
                    data: {
                        uid: uid,
                        name: repairPlan.beforeUser.name || 'Student',
                        photoData: repairPlan.beforeUser.photoData || '',
                        streak: repairPlan.afterUser.streak,
                        totalSec: bucket.totalSec,
                        sessionsCount: bucket.sessionsCount,
                        lastSubject: bucket.lastSubject,
                        subjects: bucket.subjects,
                        creditedSessionIds: (bucket.creditedSessionIds || []).slice(-150),
                        showInFeed: prevEntry ? (prevEntry.showInFeed !== false) : (repairPlan.beforeUser.showInFeed !== false),
                        updatedAt: bucket.updatedAt
                    }
                });
            }
        });

        ops.push({
            type: 'setMerge',
            ref: db.collection('users').doc(uid),
            data: {
                totalStudySeconds: repairPlan.afterUser.totalStudySeconds,
                lastStudyDate: repairPlan.afterUser.lastStudyDate,
                streak: repairPlan.afterUser.streak
            }
        });

        var chain = Promise.resolve();
        for (var i = 0; i < ops.length; i += 400) {
            (function (slice) {
                chain = chain.then(function () {
                    var batch = db.batch();
                    slice.forEach(function (op) {
                        if (op.type === 'update') batch.update(op.ref, op.data);
                        else if (op.type === 'setMerge') batch.set(op.ref, op.data, { merge: true });
                        else batch.set(op.ref, op.data);
                    });
                    return batch.commit();
                });
            })(ops.slice(i, i + 400));
        }

        return chain.then(function () {
            scStore.setJSON(SUBJECT_TOTALS_KEY, repairPlan.subjTotals || {});
            scStore.setJSON(PENDING_SESSIONS_KEY, []);
            repairPlan.checkDateKeys.forEach(function (dk) {
                if (Feed && Feed.clearDateCache) Feed.clearDateCache(uid, dk);
            });
            if (userProfile) {
                userProfile.totalStudySeconds = repairPlan.afterUser.totalStudySeconds;
                userProfile.lastStudyDate = repairPlan.afterUser.lastStudyDate;
                userProfile.streak = repairPlan.afterUser.streak;
            }
            if ((repairPlan.stuckRunningDocs || []).length && !timerState.startedAt) {
                db.collection(LIVE_COLLECTION).doc(uid).delete().catch(function () {});
            }
            renderSubjectTotals();
            renderSubjectTotalsPreview();
            return loadSessions(true);
        }).then(function () {
            refreshDailyLeaderboard();
            if (Feed && Feed.refresh) Feed.refresh();
            renderAll();

            // Strictly PII-free completion log
            console.log('[HamjaRepair] Applied', {
                dateKey: repairPlan.todayKey,
                markedDuplicateCount: repairPlan.duplicateDocs.length,
                closedStuckRunningCount: (repairPlan.stuckRunningDocs || []).length,
                deletedDocsCount: 0,
                todayTotalBeforeSec: repairPlan.beforeTodayFeedSec,
                todayTotalAfterSec: repairPlan.afterTodayFeedSec,
                todaySessionsBefore: repairPlan.beforeTodayFeedSessions,
                todaySessionsAfter: repairPlan.afterTodaySessions,
                overallBeforeSec: repairPlan.beforeUser.totalStudySeconds,
                overallAfterSec: repairPlan.afterUser.totalStudySeconds,
                streakBefore: repairPlan.beforeUser.streak,
                streakAfter: repairPlan.afterUser.streak
            });

            if (statusEl) {
                statusEl.innerHTML =
                    '<div style="color:var(--green);font-weight:700;">✅ পুনর্গণনা সম্পন্ন (কোনো ডাটা ডিলিট হয়নি)!</div>' +
                    '<div style="margin-top:6px;">চিহ্নিত ডুপ্লিকেট (<code>duplicate: true</code>): <strong>' + digits(repairPlan.duplicateDocs.length) + 'টি</strong> | স্টাক running বন্ধ: <strong>' + digits((repairPlan.stuckRunningDocs || []).length) + 'টি</strong></div>' +
                    '<div>আজকের ফিড/মোট: ' + escapeHtml(fmtDurationFull(repairPlan.beforeTodayFeedSec)) + ' (' + digits(repairPlan.beforeTodayFeedSessions) + ') → <strong>' + escapeHtml(fmtDurationFull(repairPlan.afterTodayFeedSec)) + ' (' + digits(repairPlan.afterTodaySessions) + ')</strong></div>' +
                    '<div>সর্বমোট সময়: ' + escapeHtml(fmtDurationFull(repairPlan.beforeUser.totalStudySeconds)) + ' → <strong>' + escapeHtml(fmtDurationFull(repairPlan.afterUser.totalStudySeconds)) + '</strong></div>' +
                    '<div>স্ট্রিক: ' + digits(repairPlan.beforeUser.streak) + ' → <strong>' + digits(repairPlan.afterUser.streak) + '</strong></div>';
            }
            showToast('আপনার স্টাডি ডাটা সফলভাবে পুনর্গণনা হয়েছে।', 'success');
            return repairPlan;
        }).catch(function (err) {
            if (statusEl) statusEl.textContent = 'পুনর্গণনা ব্যর্থ হয়েছে: ' + (err && err.message ? err.message : 'Error');
            if (applyBtn) applyBtn.disabled = false;
            throw err;
        });
    }

    (function bindHiddenRepairTool() {
        var tapCount = 0;
        var tapWindowStart = 0;
        var tapEl = $('scAppVersionTap');
        if (tapEl) {
            tapEl.addEventListener('click', function () {
                var now = Date.now();
                if (!tapWindowStart || (now - tapWindowStart) > 5000) {
                    tapWindowStart = now;
                    tapCount = 0;
                }
                tapCount++;
                if (tapCount >= 7) {
                    tapCount = 0;
                    tapWindowStart = 0;
                    Core.haptic('success');
                    if (window.HamjaNotif && typeof window.HamjaNotif.openDiagnosticsModal === 'function') {
                        window.HamjaNotif.openDiagnosticsModal();
                    } else if (currentUser) {
                        openModal('scRepairModal');
                    }
                }
            });
        }
        if ($('scRepairScanBtn')) $('scRepairScanBtn').addEventListener('click', function () { runRepairDryRun().catch(function () {}); });
        if ($('scRepairBackupBtn')) $('scRepairBackupBtn').addEventListener('click', downloadRepairBackup);
        if ($('scRepairApplyBtn')) $('scRepairApplyBtn').addEventListener('click', function () { applyRepairChanges().catch(function () {}); });
    })();

    window.HamjaRepair = {
        open: function () { if (currentUser) openModal('scRepairModal'); },
        dryRun: runRepairDryRun,
        downloadBackup: downloadRepairBackup,
        apply: applyRepairChanges
    };
})();
