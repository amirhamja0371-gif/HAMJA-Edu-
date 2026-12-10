(function () {
    'use strict';

    var Core = window.HamjaCore;
    var AuthUI = window.HamjaAuth;
    var Notif = window.HamjaNotif;
    var I18n = window.HamjaI18n;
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
    var heartbeatTimer = null;
    var dailyLbData = null;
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
    var soundOn = false;
    var lastSessionHeartbeatAt = 0;
    var reconcilingSessions = false;

    function nowMs() {
        return Core.serverNowMs ? Core.serverNowMs() : Date.now();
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
    function fmtDuration(sec) { return I18n.fmtDuration(sec); }
    function fmtDurationFull(sec) { return I18n.fmtDurationFull(sec); }
    function todayKey() { return I18n.dhakaDateKey(); }
    function dateKey(d) { return I18n.dhakaDateKey(d); }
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
                showToast(resolved === 'en' ? t('settings.langToastEn') : t('settings.langToastBn'), 'success');
            });
        });
    }

    // Navigation & Back Support
    function showPage(name) {
        currentPage = name;
        document.querySelectorAll('.sc-page').forEach(function (p) { p.classList.remove('active'); });
        var el = $('scPage' + name.charAt(0).toUpperCase() + name.slice(1));
        if (el) el.classList.add('active');
        document.querySelectorAll('.sc-nav-item, .sc-bnav-btn').forEach(function (b) {
            b.classList.toggle('active', b.getAttribute('data-page') === name);
        });
        if (window.innerWidth < 960) window.scrollTo({ top: 0, behavior: 'smooth' });
        if (name === 'friends') loadFriendsPage();
        if (name === 'history') renderHistory();
        if (name === 'leaderboard') loadLeaderboard(lastLbRange);
        if (name === 'profile') renderProfile();
        if (name === 'challenge') renderChallenge();
        if (name === 'timer') { renderTimerAll(); renderSubjectTotals(); Notif.updateNotifStatusBanner(); }
        if (name === 'dashboard') { renderDailyLeaderboard(); refreshDailyLeaderboard(); renderLiveStatus(); }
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
        if (name === 'chat' && window.onLanguageChanged) {
            window.onLanguageChanged();
        }
    }
    window.showStudyPage = showPage;

    document.querySelectorAll('.sc-nav-item, .sc-bnav-btn').forEach(function (b) {
        b.addEventListener('click', function () {
            Core.haptic('tap');
            var target = b.getAttribute('data-page');
            if (target === 'chat') {
                if ($('scPageChat')) {
                    showPage('chat');
                    return;
                }
                window.location.href = 'chat.html';
                return;
            }
            showPage(target);
        });
    });

    document.querySelectorAll('[data-goto]').forEach(function (b) {
        b.addEventListener('click', function () {
            Core.haptic('tap');
            var target = b.getAttribute('data-goto');
            if (target === 'chat') {
                if ($('scPageChat')) {
                    showPage('chat');
                    return;
                }
                window.location.href = 'chat.html';
                return;
            }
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
    }
    window.openModal = openModal;
    window.closeModal = closeModal;

    document.querySelectorAll('.sc-modal-close').forEach(function (b) {
        b.addEventListener('click', function () { closeModal(b.getAttribute('data-close')); });
    });
    document.querySelectorAll('[data-close-btn]').forEach(function (b) {
        b.addEventListener('click', function () { closeModal(b.getAttribute('data-close-btn')); });
    });
    if ($('scModalBg')) $('scModalBg').addEventListener('click', function () { closeModal(); });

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
            var removePromise = (Notif && typeof Notif.removeFcmTokenFromCloud === 'function')
                ? Notif.removeFcmTokenFromCloud(uid)
                : Promise.resolve();
            removePromise.finally(function () {
                if (window.AndroidBridge && typeof window.AndroidBridge.onUserLoggedOut === 'function') {
                    window.AndroidBridge.onUserLoggedOut();
                }
                auth.signOut();
            });
        });
    }

    window.handleAndroidBack = function () {
        var openModalEl = document.querySelector('.sc-modal.active');
        if (openModalEl) {
            closeModal();
            return true;
        }
        if ($('scLogoutSheet') && $('scLogoutSheet').classList.contains('show')) {
            closeLogoutSheet();
            return true;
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

    auth.onAuthStateChanged(function (u) {
        if (!u) {
            currentUser = null;
            userProfile = null;
            dailyLbData = null;
            feedReady = false;
            lastNotifList = [];
            if (heartbeatTimer) clearInterval(heartbeatTimer);
            if (notifUnsub) { notifUnsub(); notifUnsub = null; }
            if (reqUnsub) { reqUnsub(); reqUnsub = null; }
            if (friendsUnsub) { friendsUnsub(); friendsUnsub = null; }
            if (sentReqUnsub) { sentReqUnsub(); sentReqUnsub = null; }
            if (Feed && Feed.reset) Feed.reset();
            stopFriendEventListener();
            stopLiveListener();
            if (window.AndroidBridge && typeof window.AndroidBridge.onUserLoggedOut === 'function') {
                window.AndroidBridge.onUserLoggedOut();
            }
            if ($('scAuthGate')) $('scAuthGate').style.display = 'flex';
            return;
        }

        currentUser = u;
        if ($('scAuthGate')) $('scAuthGate').style.display = 'none';

        if (window.AndroidBridge && typeof window.AndroidBridge.onUserAuthenticated === 'function') {
            window.AndroidBridge.onUserAuthenticated(u.uid, u.displayName || '', u.email || '');
        }

        AuthUI.ensureUserDoc(u).then(function () {
            return db.collection('users').doc(u.uid).get();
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

    function startHeartbeatTimer() {
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        var ms = (DataPolicy && DataPolicy.getFlag('heartbeatMs')) || 45000;
        heartbeatTimer = setInterval(heartbeat, ms);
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

        flushPendingSessions();
        loadSessions();
        Notif.maybePromptOnboarding(currentUser.uid);

        if (Core.syncServerClock) {
            Core.syncServerClock(currentUser.uid).then(function () {
                reconcileActiveSessionsOnStartup();
            });
        } else {
            reconcileActiveSessionsOnStartup();
        }

        if (Feed && Feed.init) {
            feedReady = true;
            Feed.init({
                getUser: function () { return currentUser; },
                getProfile: function () { return userProfile; },
                getFriends: function () { return friends; },
                getFriendProfiles: function () { return friendProfiles; }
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
    }

    function heartbeat() {
        if (!currentUser || document.hidden) return;
        db.collection('users').doc(currentUser.uid).set({ lastSeen: Date.now() }, { merge: true }).catch(function () {});
    }

    // Subject Totals & Pending Offline Queue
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
    function queuePendingSession(subject, durationSec, completedAt) {
        var arr = scStore.getJSON(PENDING_SESSIONS_KEY, []);
        if (!Array.isArray(arr)) arr = [];
        arr.push({ subject: subject, durationSec: durationSec, completedAt: completedAt });
        scStore.setJSON(PENDING_SESSIONS_KEY, arr);
    }
    function flushPendingSessions() {
        if (!currentUser) return;
        var arr = scStore.getJSON(PENDING_SESSIONS_KEY, []);
        if (!Array.isArray(arr) || !arr.length) return;
        scStore.setJSON(PENDING_SESSIONS_KEY, []);
        arr.forEach(function (s) {
            if (!s || !s.durationSec) return;
            persistSessionToCloud(s.subject, s.durationSec, s.completedAt || Date.now()).catch(function () {});
        });
    }

    function loadSessions() {
        if (!currentUser) return;
        db.collection('studySessions')
            .where('uid', '==', currentUser.uid)
            .orderBy('completedAt', 'desc')
            .limit(200)
            .get().then(function (snap) {
                sessions = [];
                snap.forEach(function (d) {
                    var v = d.data() || {};
                    if (v.status === 'running' || v.status === 'stopped') return;
                    if ((v.durationSec || 0) <= 0) return;
                    sessions.push({
                        id: d.id,
                        subject: v.subject || 'Study',
                        durationSec: v.durationSec || 0,
                        completedAt: v.completedAt || v.endedAt || 0
                    });
                });
                renderAll();
            }).catch(function () {});
    }

    function finalizeStudySession(sessionId, endedAtMs, targetStatus, overrideDurationSec) {
        if (!currentUser || !sessionId) return Promise.resolve({ alreadyFinalized: true, durSec: 0 });
        var uid = currentUser.uid;
        var sessionRef = db.collection('studySessions').doc(sessionId);
        var userRef = db.collection('users').doc(uid);
        var endMs = Number(endedAtMs) || nowMs();

        return db.runTransaction(function (tx) {
            return tx.get(sessionRef).then(function (sessSnap) {
                if (!sessSnap.exists) {
                    return { alreadyFinalized: true, durSec: 0 };
                }
                var s = sessSnap.data() || {};
                if (s.finalized === true || s.status === 'completed' || s.status === 'stopped') {
                    return { alreadyFinalized: true, durSec: Number(s.durationSec) || 0, subject: s.subject || 'Study' };
                }

                var mode = s.mode === 'stopwatch' ? 'stopwatch' : 'countdown';
                var startedAt = Number(s.startedAt) || endMs;
                var accPause = Number(s.accumulatedPausedMs) || 0;
                var pausedAt = Number(s.pausedAt) || 0;
                var calcEnd = pausedAt ? Math.min(endMs, pausedAt) : endMs;
                var rawElapsed = Math.max(0, Math.floor((calcEnd - startedAt - accPause) / 1000));
                var durSec = typeof overrideDurationSec === 'number'
                    ? Math.max(0, Math.floor(overrideDurationSec))
                    : (mode === 'countdown' && targetStatus === 'completed' && s.plannedDurationSec
                        ? Math.max(1, Math.min(Number(s.plannedDurationSec), rawElapsed || Number(s.plannedDurationSec)))
                        : rawElapsed);

                if (targetStatus === 'stopped' || durSec < 1) {
                    tx.update(sessionRef, {
                        status: 'stopped',
                        endedAt: endMs,
                        completedAt: endMs,
                        durationSec: 0,
                        finalized: true
                    });
                    return { alreadyFinalized: false, durSec: 0, subject: s.subject || 'Study', status: 'stopped' };
                }

                var tk = dateKey(new Date(endMs));
                var yKey = dateKey(new Date(endMs - 86400000));
                var subj = String(s.subject || 'Study').trim() || 'Study';
                var cleanSubj = sanitizeFeedSubject(subj);
                var feedRef = db.collection('studyFeed').doc(tk).collection('entries').doc(uid);

                return tx.get(userRef).then(function (uSnap) {
                    var uData = uSnap.exists ? (uSnap.data() || {}) : {};
                    var last = uData.lastStudyDate || '';
                    var streak = Number(uData.streak) || 0;
                    if (last !== tk) {
                        streak = (last === yKey) ? (streak + 1) : 1;
                    }
                    var shouldCreditFeed = !s.feedCredited && uData.showInFeed !== false && s.showInFeed !== false;

                    var readFeedPromise = shouldCreditFeed ? tx.get(feedRef) : Promise.resolve(null);
                    return readFeedPromise.then(function (fSnap) {
                        tx.update(sessionRef, {
                            status: 'completed',
                            endedAt: endMs,
                            completedAt: endMs,
                            durationSec: durSec,
                            finalized: true,
                            feedCredited: shouldCreditFeed ? true : !!s.feedCredited
                        });

                        tx.set(userRef, {
                            totalStudySeconds: FV.increment(durSec),
                            lastStudyDate: tk,
                            streak: streak
                        }, { merge: true });

                        if (shouldCreditFeed) {
                            if (fSnap && fSnap.exists) {
                                var feedPatch = {
                                    name: uData.name || s.userName || 'Student',
                                    photoData: uData.photoData || '',
                                    streak: streak,
                                    totalSec: FV.increment(durSec),
                                    sessionsCount: FV.increment(1),
                                    lastSubject: subj,
                                    showInFeed: true,
                                    updatedAt: endMs
                                };
                                feedPatch['subjects.' + cleanSubj] = FV.increment(durSec);
                                tx.update(feedRef, feedPatch);
                            } else {
                                var subjectsInit = {};
                                subjectsInit[cleanSubj] = durSec;
                                tx.set(feedRef, {
                                    uid: uid,
                                    name: uData.name || s.userName || 'Student',
                                    photoData: uData.photoData || '',
                                    streak: streak,
                                    totalSec: durSec,
                                    sessionsCount: 1,
                                    lastSubject: subj,
                                    subjects: subjectsInit,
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
            if (!res) return res;
            if (!res.alreadyFinalized && res.durSec > 0) {
                var prevTodaySec = getDayTotal(todayKey());
                var dailyGoalMin = parseInt($('scGoalInput').value, 10) || 120;
                var dailyGoalSec = dailyGoalMin * 60;

                if (userProfile) {
                    userProfile.lastStudyDate = res.dateKey || todayKey();
                    userProfile.streak = res.streak || userProfile.streak || 1;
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
                db.collection(LIVE_COLLECTION).doc(currentUser.uid).delete().catch(function () {});
            }
            loadSessions();
            refreshDailyLeaderboard();
            return res;
        });
    }

    function persistSessionToCloud(subject, durationSec, completedAt) {
        if (!currentUser) return Promise.reject(new Error('not-logged-in'));
        var prevTodaySec = getDayTotal(todayKey());
        var dailyGoalMin = parseInt($('scGoalInput').value, 10) || 120;
        var dailyGoalSec = dailyGoalMin * 60;

        return db.collection('studySessions').add({
            uid: currentUser.uid,
            subject: subject,
            mode: timerState.mode || 'countdown',
            durationSec: durationSec,
            completedAt: completedAt,
            endedAt: completedAt,
            status: 'completed',
            finalized: true,
            feedCredited: true
        }).then(function () {
            return db.collection('users').doc(currentUser.uid).set({
                totalStudySeconds: FV.increment(durationSec)
            }, { merge: true });
        }).then(function () {
            var tk = todayKey();
            var last = userProfile.lastStudyDate || '';
            var streak = userProfile.streak || 0;
            if (last !== tk) {
                var y = new Date();
                y.setDate(y.getDate() - 1);
                streak = (last === dateKey(y)) ? (streak + 1) : 1;
            }
            userProfile.lastStudyDate = tk;
            userProfile.streak = streak;
            userProfile.totalStudySeconds = (userProfile.totalStudySeconds || 0) + durationSec;

            if (Feed && Feed.recordSessionToFeed) {
                Feed.recordSessionToFeed(currentUser.uid, userProfile, subject, durationSec, streak);
            }

            if (window.AndroidBridge && typeof window.AndroidBridge.syncStudyProgress === 'function') {
                window.AndroidBridge.syncStudyProgress(tk, streak);
            }

            if (prevTodaySec < dailyGoalSec && (prevTodaySec + durationSec) >= dailyGoalSec) {
                if (window.AndroidBridge && typeof window.AndroidBridge.showGeneralNotification === 'function') {
                    window.AndroidBridge.showGeneralNotification(
                        t('timer.goalAchievedTitle'),
                        t('timer.goalAchievedBody', { time: fmtDurationFull(dailyGoalSec) }),
                        'dashboard'
                    );
                }
            }

            return db.collection('users').doc(currentUser.uid).set({
                lastStudyDate: tk,
                streak: streak
            }, { merge: true });
        });
    }

    function saveSession(subject, durationSec, completedAt) {
        completedAt = completedAt || nowMs();
        if (!subject) subject = 'Study';
        if (!durationSec || durationSec < 1) return Promise.resolve();

        addSubjectTotal(subject, durationSec);
        renderSubjectTotals();
        renderSubjectTotalsPreview();

        if (!currentUser) {
            queuePendingSession(subject, durationSec, completedAt);
            return Promise.resolve();
        }

        return persistSessionToCloud(subject, durationSec, completedAt).then(function () {
            loadSessions();
            sendNotification(
                t('timer.sessionNotifTitle'),
                t('timer.sessionNotifBody', { subject: subjText(subject), time: fmtDuration(durationSec) })
            );
            refreshDailyLeaderboard();
        }).catch(function () {});
    }

    function getDayTotal(dateKeyStr) {
        return sessions.filter(function (s) {
            return dateKey(new Date(s.completedAt)) === dateKeyStr;
        }).reduce(function (sum, s) { return sum + (s.durationSec || 0); }, 0);
    }
    function getWeekTotal() {
        var now = new Date();
        var weekStart = new Date(now);
        weekStart.setDate(now.getDate() - now.getDay());
        weekStart.setHours(0, 0, 0, 0);
        return sessions.filter(function (s) { return s.completedAt >= weekStart.getTime(); })
            .reduce(function (sum, s) { return sum + (s.durationSec || 0); }, 0);
    }
    function getMonthTotal() {
        var now = new Date();
        var monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
        return sessions.filter(function (s) { return s.completedAt >= monthStart; })
            .reduce(function (sum, s) { return sum + (s.durationSec || 0); }, 0);
    }
    function getTopSubject() {
        var map = {};
        sessions.forEach(function (s) { map[s.subject] = (map[s.subject] || 0) + s.durationSec; });
        var best = null, max = 0;
        for (var k in map) { if (map[k] > max) { max = map[k]; best = k; } }
        return best;
    }

    function formatSessionDate(ts) {
        var d = new Date(ts);
        var key = dateKey(d);
        if (key === todayKey()) return t('time.today');
        var yKey = dateKey(Date.now() - 86400000);
        if (key === yKey) return t('time.yesterday');
        return digits(Core.pad(d.getDate()) + '/' + Core.pad(d.getMonth() + 1));
    }

    function renderAll() {
        var todayTotal = getDayTotal(todayKey());
        $('scStatToday').textContent = fmtDuration(todayTotal);
        $('scStatStreak').textContent = digits((userProfile && userProfile.streak) || 0) + ' ' + t('dash.daysUnit');
        $('scStatTotal').textContent = fmtDuration((userProfile && userProfile.totalStudySeconds) || 0);
        animateIntCount($('scStatSessions'), sessions.length);

        renderGoal();
        renderRecent();
        renderDailyLeaderboard();
        if ($('scPageHistory').classList.contains('active')) renderHistory();
        if ($('scPageChallenge').classList.contains('active')) renderChallenge();
        if ($('scPageProfile').classList.contains('active')) renderProfile();
    }

    function renderRecent() {
        var el = $('scRecentSessions');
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
        $('scHiToday').textContent = fmtDuration(getDayTotal(todayKey()));
        $('scHiWeek').textContent = fmtDuration(getWeekTotal());
        $('scHiMonth').textContent = fmtDuration(getMonthTotal());
        var top = getTopSubject();
        $('scHiTop').textContent = top ? subjText(top) : '—';

        var el = $('scHistoryList');
        if (!sessions.length) {
            el.innerHTML = '<div class="sc-empty"><i class="fas fa-clock-rotate-left"></i><p>' + escapeHtml(t('history.empty')) + '</p></div>';
            return;
        }
        el.innerHTML = '';
        sessions.forEach(function (s) {
            var d = new Date(s.completedAt);
            var when = dateKey(d) === todayKey()
                ? t('time.today')
                : (dateKey(d) === dateKey(Date.now() - 86400000)
                    ? t('time.yesterday')
                    : digits(Core.pad(d.getDate()) + '/' + Core.pad(d.getMonth() + 1) + '/' + d.getFullYear()));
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
        var daily = parseInt($('scGoalInput').value, 10) || 120;
        var dailySec = daily * 60;
        var todaySec = getDayTotal(todayKey());
        var pct = Math.min(100, Math.round((todaySec / dailySec) * 100));
        var targetFmt = fmtDuration(dailySec);

        $('scGoalLabel').textContent = t('dash.dailyGoalPrefix') + targetFmt;
        $('scGoalPercent').textContent = digits(pct) + '%';
        $('scGoalFill').style.width = pct + '%';
        $('scGoalProgress').textContent = fmtDuration(todaySec) + ' / ' + targetFmt;

        var ring = $('scGoalRingFill');
        var ringPct = $('scGoalRingPct');
        if (ring) {
            var circ = 201.06;
            ring.setAttribute('stroke-dashoffset', String(circ * (1 - pct / 100)));
        }
        if (ringPct) ringPct.textContent = digits(pct) + '%';
    }

    function renderChallenge() {
        var daily = parseInt($('scGoalInput').value, 10) || 120;
        var dailySec = daily * 60;
        var todaySec = getDayTotal(todayKey());
        var pct = Math.min(100, Math.round((todaySec / dailySec) * 100));
        $('scChGoalLabel').textContent = fmtDuration(todaySec) + ' / ' + fmtDuration(dailySec);
        $('scChGoalPct').textContent = digits(pct) + '%';
        $('scChGoalFill').style.width = pct + '%';

        var grid = $('scStreakGrid');
        grid.innerHTML = '';
        var today = new Date();
        var dayNames = I18n.isBn() ? ['র', 'সো', 'ম', 'বু', 'বৃ', 'শু', 'শ'] : ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
        for (var i = 6; i >= 0; i--) {
            var d = new Date(today);
            d.setDate(today.getDate() - i);
            var has = getDayTotal(dateKey(d)) > 0;
            var div = document.createElement('div');
            div.className = 'sc-streak-day' + (has ? ' done' : '') + (i === 0 ? ' today' : '');
            div.innerHTML = '<span>' + (has ? '🔥' : '·') + '</span>' + dayNames[d.getDay()];
            grid.appendChild(div);
        }
        $('scStreakNum').textContent = digits((userProfile && userProfile.streak) || 0) + ' ' + t('dash.daysUnit');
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

    function refreshDailyLeaderboard() {
        if (!currentUser) return;
        var now = new Date();
        var startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        var curNow = nowMs();
        var uids = uniqueFriendAndMeUids();
        var chunks = chunkArray(uids, 10);

        var completedPromises = chunks.map(function (chunk) {
            return db.collection('studySessions')
                .where('uid', 'in', chunk)
                .where('completedAt', '>=', startOfDay)
                .limit(200)
                .get();
        });
        var runningPromises = chunks.map(function (chunk) {
            return db.collection('studySessions')
                .where('uid', 'in', chunk)
                .where('status', '==', 'running')
                .limit(20)
                .get();
        });

        Promise.all([Promise.all(completedPromises), Promise.all(runningPromises)]).then(function (both) {
            var data = {};
            var seenIds = {};

            function credit(uid, subj, dur) {
                if (!uid || !dur || dur < 1) return;
                if (!data[uid]) data[uid] = { total: 0, subjects: {} };
                data[uid].total += dur;
                var s = subj || 'Study';
                data[uid].subjects[s] = (data[uid].subjects[s] || 0) + dur;
            }

            both[0].forEach(function (snap) {
                snap.forEach(function (d) {
                    if (seenIds[d.id]) return;
                    seenIds[d.id] = true;
                    var v = d.data() || {};
                    if (v.status === 'stopped') return;
                    credit(v.uid, v.subject, v.durationSec || 0);
                });
            });

            both[1].forEach(function (snap) {
                snap.forEach(function (d) {
                    if (seenIds[d.id]) return;
                    var v = d.data() || {};
                    if (v.finalized === true || v.status !== 'running' || !v.startedAt) return;
                    var accPause = Number(v.accumulatedPausedMs) || 0;
                    var pausedAt = Number(v.pausedAt) || 0;
                    if (v.mode === 'stopwatch') {
                        var lastHb = Number(v.lastHeartbeat) || v.startedAt;
                        var ref = pausedAt ? pausedAt : ((curNow - lastHb) > STOPWATCH_STALE_MS ? lastHb : curNow);
                        if (ref < startOfDay) return;
                        var swDur = Math.max(0, Math.floor((ref - v.startedAt - accPause) / 1000));
                        credit(v.uid, v.subject, swDur);
                    } else {
                        var planned = Math.max(1, Number(v.plannedDurationSec) || 0);
                        var effEnd = v.startedAt + planned * 1000 + accPause;
                        if (!pausedAt && curNow >= effEnd && effEnd >= startOfDay) {
                            credit(v.uid, v.subject, planned);
                        } else {
                            var cRef = pausedAt ? pausedAt : curNow;
                            if (cRef < startOfDay) return;
                            var cDur = Math.min(planned, Math.max(0, Math.floor((cRef - v.startedAt - accPause) / 1000)));
                            credit(v.uid, v.subject, cDur);
                        }
                    }
                });
            });

            dailyLbData = data;
            renderDailyLeaderboard();
        }).catch(function () {
            if (dailyLbData === null) dailyLbData = {};
            renderDailyLeaderboard();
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
        rows.sort(function (a, b) { return b.total !== a.total ? b.total - a.total : String(a.name).localeCompare(String(b.name)); });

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
            c.disabled = !!started;
            c.style.opacity = started ? '.5' : '';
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
        if (subjInput && document.activeElement !== subjInput && timerState.subject) {
            subjInput.value = timerState.subject;
        }
        $('scTimerStart').style.display = started ? 'none' : '';
        $('scTimerPause').style.display = running ? '' : 'none';
        $('scTimerResume').style.display = paused ? '' : 'none';
        if (isStopwatch) {
            $('scTimerStatus').textContent = running ? t('timer.stopwatchStatus') : (paused ? t('timer.stopwatchPaused') : t('timer.modeStopwatch'));
        } else {
            $('scTimerStatus').textContent = running ? t('timer.statusRunning') : (paused ? t('timer.statusPaused') : t('timer.statusReady'));
        }
        if ($('scSaveRow')) $('scSaveRow').style.display = started ? '' : 'none';
        ['scTimerSubject', 'scTimerH', 'scTimerM', 'scTimerS'].forEach(function (id) {
            if ($(id)) $(id).disabled = started;
        });
        document.querySelectorAll('#scSubjectChips .sc-chip, #scTimePresets .sc-chip').forEach(function (c) {
            c.disabled = started;
            c.style.opacity = started ? '.5' : '';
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
        db.collection('studySessions')
            .where('uid', '==', currentUser.uid)
            .where('status', '==', 'running')
            .limit(10)
            .get().then(function (snap) {
                var curNow = nowMs();
                var activeFound = null;
                var finalizePromises = [];

                snap.forEach(function (d) {
                    var v = d.data() || {};
                    if (v.finalized === true) return;
                    var mode = v.mode === 'stopwatch' ? 'stopwatch' : 'countdown';
                    var startedAt = Number(v.startedAt) || 0;
                    if (!startedAt) return;
                    var accPause = Number(v.accumulatedPausedMs) || 0;
                    var pausedAt = Number(v.pausedAt) || 0;

                    if (mode === 'countdown') {
                        var planned = Math.max(1, Number(v.plannedDurationSec) || 0);
                        var effEnd = startedAt + planned * 1000 + accPause;
                        if (!pausedAt && curNow >= effEnd) {
                            finalizePromises.push(
                                finalizeStudySession(d.id, effEnd, 'completed', planned)
                            );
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
                        var lastHb = Number(v.lastHeartbeat) || startedAt;
                        if (!pausedAt && (curNow - lastHb) > STOPWATCH_STALE_MS) {
                            var swElapsed = Math.max(0, Math.floor((lastHb - startedAt - accPause) / 1000));
                            finalizePromises.push(
                                finalizeStudySession(d.id, lastHb, swElapsed >= 1 ? 'completed' : 'stopped', swElapsed).then(function (res) {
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
                        activeFound = Object.assign({ id: d.id }, v);
                    }
                });

                if (activeFound && !timerState.startedAt) {
                    var aMode = activeFound.mode === 'stopwatch' ? 'stopwatch' : 'countdown';
                    var aPausedAt = Number(activeFound.pausedAt) || null;
                    var aAcc = Number(activeFound.accumulatedPausedMs) || 0;
                    var aTotal = aMode === 'countdown' ? Math.max(1, Number(activeFound.plannedDurationSec) || 2700) : 0;
                    timerState.mode = aMode;
                    timerState.sessionId = activeFound.id;
                    timerState.subject = activeFound.subject || 'Study';
                    timerState.totalSec = aTotal;
                    timerState.startedAt = activeFound.startedAt;
                    timerState.pausedAt = aPausedAt;
                    timerState.accumulatedPausedMs = aAcc;
                    timerState.lastHeartbeat = Number(activeFound.lastHeartbeat) || activeFound.startedAt;
                    timerState.running = !aPausedAt;
                    if (aMode === 'countdown') {
                        var effEndMs = activeFound.startedAt + aTotal * 1000 + aAcc;
                        var remS = Math.max(0, Math.ceil((effEndMs - (aPausedAt || curNow)) / 1000));
                        timerState.remainSec = remS;
                        timerState.endAt = !aPausedAt ? (Date.now() + remS * 1000) : null;
                        if (timerState.running && window.AndroidBridge && typeof window.AndroidBridge.startBackgroundTimer === 'function') {
                            window.AndroidBridge.startBackgroundTimer(timerState.subject, aTotal, timerState.endAt);
                        }
                    } else {
                        timerState.remainSec = 0;
                        timerState.endAt = null;
                    }
                    saveTimerState();
                    renderTimerAll();
                } else if (timerState.sessionId) {
                    db.collection('studySessions').doc(timerState.sessionId).get().then(function (docSnap) {
                        if (docSnap.exists) {
                            var dv = docSnap.data() || {};
                            if (dv.finalized === true || dv.status === 'completed' || dv.status === 'stopped') {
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
                    });
                } else {
                    renderTimerAll();
                }
            }).catch(function () {}).finally(function () {
                reconcilingSessions = false;
            });
    }

    function startTimer() {
        Core.haptic('tap');
        if (timerState.startedAt) { showToast(t('timer.errAlreadyRunning'), 'error'); return; }
        var isStopwatch = timerState.mode === 'stopwatch';
        var total = isStopwatch ? 0 : readTimerInputs();
        if (!isStopwatch && total < 1) { showToast(t('timer.errMinTime'), 'error'); return; }
        unlockAlarmAudio();

        var startNow = nowMs();
        var subj = ($('scTimerSubject').value || '').trim() || 'Study';
        var newSessionId = currentUser ? db.collection('studySessions').doc().id : ('local_' + startNow);

        timerState.subject = subj;
        timerState.sessionId = newSessionId;
        timerState.totalSec = total;
        timerState.remainSec = total;
        timerState.startedAt = startNow;
        timerState.pausedAt = null;
        timerState.accumulatedPausedMs = 0;
        timerState.lastHeartbeat = startNow;
        timerState.running = true;
        timerState.endAt = isStopwatch ? null : (Date.now() + total * 1000);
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
                showInFeed: !(userProfile && userProfile.showInFeed === false)
            }).catch(function () {});
        }

        notifyFriendsTimerStarted(subj, total, timerState.mode);
        if (!isStopwatch && window.AndroidBridge && typeof window.AndroidBridge.startBackgroundTimer === 'function') {
            window.AndroidBridge.startBackgroundTimer(subj, total, timerState.endAt);
        }
        if (window.AndroidBridge && typeof window.AndroidBridge.showTimerStartedNotification === 'function' && isTimerNotifEnabled()) {
            window.AndroidBridge.showTimerStartedNotification(subjText(subj), isStopwatch ? 0 : total);
        }
        pushLiveStatus();
        showToast(isStopwatch ? t('timer.stopwatchStatus') : t('timer.toastStarted', { time: fmtDuration(total) }));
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

        if (currentUser && timerState.sessionId && timerState.sessionId.indexOf('local_') !== 0) {
            db.collection('studySessions').doc(timerState.sessionId).update({
                pausedAt: pauseNow,
                lastHeartbeat: pauseNow
            }).catch(function () {});
        }

        if (timerState.mode !== 'stopwatch' && window.AndroidBridge && typeof window.AndroidBridge.pauseBackgroundTimer === 'function') {
            window.AndroidBridge.pauseBackgroundTimer(timerState.remainSec);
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
            timerState.endAt = Date.now() + Math.max(1, rem) * 1000;
        } else {
            timerState.endAt = null;
        }
        if (soundOn && !isBasicMode()) try { focusMusic.play().catch(function () {}); } catch (e) {}
        saveTimerState();
        renderTimerAll();

        if (currentUser && timerState.sessionId && timerState.sessionId.indexOf('local_') !== 0) {
            db.collection('studySessions').doc(timerState.sessionId).update({
                pausedAt: null,
                accumulatedPausedMs: timerState.accumulatedPausedMs || 0,
                lastHeartbeat: resNow
            }).catch(function () {});
        }

        if (timerState.mode !== 'stopwatch' && window.AndroidBridge && typeof window.AndroidBridge.resumeBackgroundTimer === 'function') {
            window.AndroidBridge.resumeBackgroundTimer(timerState.endAt);
        }
        pushLiveStatus();
        showToast(t('timer.toastResumed'));
    }

    function resetTimer() {
        Core.haptic('tap');
        var prevSessionId = timerState.sessionId;
        try { focusMusic.pause(); focusMusic.currentTime = 0; } catch (e) {}
        try { alarmAudio.pause(); alarmAudio.currentTime = 0; } catch (e) {}
        timerState.running = false;
        timerState.endAt = null;
        timerState.startedAt = null;
        timerState.pausedAt = null;
        timerState.accumulatedPausedMs = 0;
        timerState.sessionId = null;
        timerState.notified = false;
        var total = timerState.mode === 'stopwatch' ? 0 : (readTimerInputs() || timerState.totalSec || 1);
        timerState.totalSec = total;
        timerState.remainSec = total;
        saveTimerState();
        renderTimerAll();
        if (window.AndroidBridge && typeof window.AndroidBridge.stopBackgroundTimer === 'function') {
            window.AndroidBridge.stopBackgroundTimer();
        }
        if (currentUser && prevSessionId && prevSessionId.indexOf('local_') !== 0) {
            finalizeStudySession(prevSessionId, nowMs(), 'stopped', 0).catch(function () {});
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
                timerState.endAt = Date.now() + timerState.remainSec * 1000;
                if (window.AndroidBridge && typeof window.AndroidBridge.addBackgroundTimerTime === 'function') {
                    window.AndroidBridge.addBackgroundTimerTime(timerState.totalSec, timerState.endAt);
                }
            }
            if (currentUser && timerState.sessionId && timerState.sessionId.indexOf('local_') !== 0) {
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

    function completeOrSaveSession(subject, elapsedSec, endedAtMs, openCompleteModal) {
        var sid = timerState.sessionId;
        if (currentUser && sid && sid.indexOf('local_') !== 0) {
            finalizeStudySession(sid, endedAtMs, 'completed', elapsedSec).catch(function () {
                saveSession(subject, elapsedSec, endedAtMs);
            });
        } else {
            saveSession(subject, elapsedSec, endedAtMs);
        }
        if (openCompleteModal) {
            $('scCompleteSubject').textContent = subjText(subject);
            $('scCompleteTime').textContent = fmtTime(elapsedSec);
            openModal('scCompleteModal');
        }
    }

    function saveAndFinishStudy() {
        var el = getElapsedSec();
        if (!timerState.startedAt || el < 1) { showToast(t('timer.errNoElapsed'), 'error'); return; }
        var subject = timerState.subject || 'Study';
        var endedAtMs = nowMs();
        timerState.running = false;
        timerState.endAt = null;
        try { focusMusic.pause(); focusMusic.currentTime = 0; } catch (e) {}

        completeOrSaveSession(subject, el, endedAtMs, true);

        if (window.AndroidBridge && typeof window.AndroidBridge.stopBackgroundTimer === 'function') {
            window.AndroidBridge.stopBackgroundTimer();
        }
        if (window.AndroidBridge && typeof window.AndroidBridge.showTimerCompleteNotification === 'function' && isTimerNotifEnabled()) {
            window.AndroidBridge.showTimerCompleteNotification(subjText(subject), el);
        }
        notifyFriendsTimerCompleted(subject, el);

        timerState.startedAt = null;
        timerState.pausedAt = null;
        timerState.accumulatedPausedMs = 0;
        timerState.sessionId = null;
        timerState.remainSec = timerState.mode === 'stopwatch' ? 0 : timerState.totalSec;
        timerState.notified = false;
        saveTimerState();
        renderTimerAll();
    }

    function saveAndChangeSubject() {
        var el = getElapsedSec();
        if (!timerState.startedAt || el < 1) { showToast(t('timer.errNoElapsed'), 'error'); return; }
        var subject = timerState.subject || 'Study';
        var endedAtMs = nowMs();
        timerState.running = false;
        timerState.endAt = null;
        try { focusMusic.pause(); focusMusic.currentTime = 0; } catch (e) {}

        completeOrSaveSession(subject, el, endedAtMs, false);

        if (window.AndroidBridge && typeof window.AndroidBridge.stopBackgroundTimer === 'function') {
            window.AndroidBridge.stopBackgroundTimer();
        }
        if (window.AndroidBridge && typeof window.AndroidBridge.showTimerCompleteNotification === 'function' && isTimerNotifEnabled()) {
            window.AndroidBridge.showTimerCompleteNotification(subjText(subject), el);
        }
        notifyFriendsTimerCompleted(subject, el);

        timerState.startedAt = null;
        timerState.pausedAt = null;
        timerState.accumulatedPausedMs = 0;
        timerState.sessionId = null;
        timerState.remainSec = timerState.mode === 'stopwatch' ? 0 : timerState.totalSec;
        timerState.subject = '';
        timerState.notified = false;
        saveTimerState();
        renderTimerAll();
        showToast(t('timer.toastSavedNext', { subject: subjText(subject), time: fmtDuration(el) }), 'success');
        var inp = $('scTimerSubject');
        if (inp) { inp.value = ''; try { inp.focus(); } catch (e) {} }
        document.querySelectorAll('#scSubjectChips .sc-chip').forEach(function (x) { x.classList.remove('active'); });
    }

    function onTimerComplete() {
        if (!timerState.startedAt || timerState.mode === 'stopwatch') return;
        var subject = timerState.subject || 'Study';
        var elapsed = Math.max(1, timerState.totalSec);
        var endedAtMs = getEffectiveEndMs() || nowMs();
        timerState.running = false;
        timerState.endAt = null;
        timerState.remainSec = 0;
        try { focusMusic.pause(); focusMusic.currentTime = 0; } catch (e) {}

        completeOrSaveSession(subject, elapsed, endedAtMs, true);
        playAlarm();

        if (window.AndroidBridge && typeof window.AndroidBridge.stopBackgroundTimer === 'function') {
            window.AndroidBridge.stopBackgroundTimer();
        }
        if (window.AndroidBridge && typeof window.AndroidBridge.showTimerCompleteNotification === 'function' && isTimerNotifEnabled()) {
            window.AndroidBridge.showTimerCompleteNotification(subjText(subject), elapsed);
        }
        notifyFriendsTimerCompleted(subject, elapsed);

        timerState.startedAt = null;
        timerState.pausedAt = null;
        timerState.accumulatedPausedMs = 0;
        timerState.sessionId = null;
        timerState.remainSec = timerState.totalSec;
        timerState.notified = false;
        saveTimerState();
        renderTimerAll();
        showToast(t('timer.toastCompleted', { time: fmtDuration(elapsed) }), 'success');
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
        if (!timerState.running || !timerState.startedAt) return;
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

    document.addEventListener('visibilitychange', function () {
        if (!document.hidden && currentUser) {
            if (timerState.running && timerState.startedAt) {
                if (timerState.mode === 'countdown' && getLiveRemainSec() <= 0) {
                    onTimerComplete();
                    return;
                }
                renderTimerDisplay();
                updateSessionHeartbeat(true);
            }
            reconcileActiveSessionsOnStartup();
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
                    timerState.running = false;
                    timerState.endAt = null;
                    timerState.startedAt = null;
                    timerState.pausedAt = null;
                    timerState.accumulatedPausedMs = 0;
                    timerState.sessionId = null;
                    timerState.remainSec = timerState.totalSec;
                    timerState.notified = false;
                    saveTimerState();
                    if (el > 0 && (!sid || sid.indexOf('local_') === 0)) {
                        saveSession(subj, el, effEnd);
                    }
                } else {
                    var remSec = Math.ceil((effEnd - cur) / 1000);
                    timerState.remainSec = remSec;
                    timerState.endAt = Date.now() + remSec * 1000;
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
            var c = e.target.closest('.sc-chip');
            if (!c) return;
            if (timerState.startedAt) { showToast(t('timer.errNoChangeRunning'), 'error'); return; }
            Core.haptic('tap');
            var nextMode = c.getAttribute('data-mode') === 'stopwatch' ? 'stopwatch' : 'countdown';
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

    $('scSubjectChips').addEventListener('click', function (e) {
        var c = e.target.closest('.sc-chip');
        if (!c) return;
        if (timerState.startedAt) { showToast(t('timer.errNoChangeRunning'), 'error'); return; }
        document.querySelectorAll('#scSubjectChips .sc-chip').forEach(function (x) { x.classList.remove('active'); });
        c.classList.add('active');
        var sub = c.getAttribute('data-sub');
        $('scTimerSubject').value = sub;
        timerState.subject = sub;
        saveTimerState();
        renderTimerDisplay();
        renderSubjectTotalsPreview();
    });

    $('scTimerSubject').addEventListener('input', function () {
        if (timerState.startedAt) return;
        timerState.subject = $('scTimerSubject').value.trim();
        syncSubjectChips();
        saveTimerState();
        renderTimerDisplay();
        renderSubjectTotalsPreview();
    });

    $('scTimePresets').addEventListener('click', function (e) {
        var c = e.target.closest('.sc-chip');
        if (!c) return;
        if (timerState.startedAt) { showToast(t('timer.errNoChangeRunning'), 'error'); return; }
        var sec = parseInt(c.getAttribute('data-sec'), 10);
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

    ['scTimerH', 'scTimerM', 'scTimerS'].forEach(function (id) {
        $(id).addEventListener('input', function () {
            if (timerState.startedAt) return;
            markCustomPreset();
            syncTimerFromInputs();
            saveTimerState();
            renderTimerDisplay();
        });
    });

    $('scTimerStart').addEventListener('click', startTimer);
    $('scTimerPause').addEventListener('click', pauseTimer);
    $('scTimerResume').addEventListener('click', resumeTimer);
    $('scTimerReset').addEventListener('click', function () {
        var el = getElapsedSec();
        if (timerState.startedAt && el >= 1) {
            if (!confirm(t('timer.resetConfirm', { time: fmtDuration(el) }))) return;
        }
        resetTimer();
    });
    document.querySelectorAll('[data-add-sec]').forEach(function (b) {
        b.addEventListener('click', function () { addTimeToTimer(parseInt(b.getAttribute('data-add-sec'), 10)); });
    });
    $('scAddCustomBtn').addEventListener('click', function () {
        var v = prompt(t('timer.addCustomPrompt'), '15');
        if (v === null) return;
        var m = parseInt(v, 10);
        if (!m || m < 1 || m > 600) { showToast(t('timer.addCustomRange'), 'error'); return; }
        addTimeToTimer(m * 60);
    });
    $('scTimerSaveFinish').addEventListener('click', saveAndFinishStudy);
    $('scTimerSaveChange').addEventListener('click', saveAndChangeSubject);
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
            var online = Core.isOnline(p);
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
                if ($('scPageChat')) {
                    showPage('chat');
                    if (window.HamjaChat && typeof window.HamjaChat.openChat === 'function') {
                        window.HamjaChat.openChat(uid);
                    }
                    return;
                }
                window.location.href = 'chat.html?chat=' + encodeURIComponent(uid);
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

    // Weekly / Monthly Leaderboard (chunked by 10 UIDs to satisfy security rules)
    function loadLeaderboard(range) {
        lastLbRange = range === 'month' ? 'month' : 'week';
        var el = $('scLeaderboardList');
        el.innerHTML = '<div class="sc-skeleton" style="height:60px;margin-bottom:8px;"></div><div class="sc-skeleton" style="height:60px;"></div>';
        var now = new Date();
        var cutoff = lastLbRange === 'month'
            ? new Date(now.getFullYear(), now.getMonth(), 1).getTime()
            : (function () { var ws = new Date(now); ws.setDate(now.getDate() - now.getDay()); ws.setHours(0, 0, 0, 0); return ws.getTime(); })();

        var chunks = chunkArray(uniqueFriendAndMeUids(), 10);
        Promise.all(chunks.map(function (chunk) {
            return db.collection('studySessions')
                .where('uid', 'in', chunk)
                .where('completedAt', '>=', cutoff)
                .limit(300)
                .get();
        })).then(function (snaps) {
            var totals = {};
            snaps.forEach(function (snap) {
                snap.forEach(function (d) {
                    var v = d.data() || {};
                    if (v.status === 'stopped') return;
                    totals[v.uid] = (totals[v.uid] || 0) + (v.durationSec || 0);
                });
            });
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
                arr.sort(function (a, b) { return b.total - a.total; });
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
        }).catch(function () {
            el.innerHTML = '<div class="sc-empty"><i class="fas fa-triangle-exclamation"></i><p>' + escapeHtml(t('leaderboard.loadFailed')) + '</p></div>';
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
        $('scProfileStreak').textContent = digits(userProfile.streak || 0);
        $('scProfileTotal').textContent = fmtDuration(userProfile.totalStudySeconds || 0);
        $('scEditName').value = nm;
        $('scEditBio').value = userProfile.bio || '';
        $('scEditStatus').value = st;
        syncLangButtons(I18n.getPref());
        syncFeedPrivacySwitch();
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

    if ($('scPrivacyBtn')) $('scPrivacyBtn').addEventListener('click', function () { openModal('scPrivacyModal'); });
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

    $('scUserChip').addEventListener('click', function () { showPage('profile'); });

    renderTrackList();
    updatePlayerUI();
    restoreTimerState();
    renderSubjectTotals();
    renderSubjectTotalsPreview();

    function handleNotifHashNav() {
        var h = (location.hash || '').replace('#', '').trim();
        if (!h) return;
        if (h === 'chat') { window.location.href = 'chat.html'; return; }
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
    var liveLastSig = '';
    var liveLastPushAt = 0;

    function liveFmtClock(sec) {
        sec = Math.max(0, Math.floor(sec || 0));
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
        if (!started) { doc.delete().catch(function () {}); return; }
        var el = getElapsedSec();
        doc.set({
            uid: currentUser.uid,
            sessionId: timerState.sessionId || '',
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
            updatedAt: curNow
        }, { merge: true }).catch(function () {});
    }
    function applyLiveChunkSnap(chunk, snap) {
        var chunkSet = {};
        chunk.forEach(function (u) { chunkSet[u] = true; });
        Object.keys(liveFriendStatus).forEach(function (u) {
            if (chunkSet[u]) delete liveFriendStatus[u];
        });
        snap.forEach(function (d) {
            var v = d.data() || {};
            v.uid = v.uid || d.id;
            liveFriendStatus[v.uid] = v;
        });
        renderLiveStatus();
    }
    function refreshLiveStatusOnce() {
        if (!currentUser) return Promise.resolve();
        var chunks = chunkArray(uniqueFriendAndMeUids(), 10);
        return Promise.all(chunks.map(function (chunk) {
            return db.collection(LIVE_COLLECTION).where('uid', 'in', chunk).get().then(function (snap) {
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
        renderLiveStatus();
    }
    function isLiveEntryActive(v, curNow) {
        if (!v || !v.startedAt) return false;
        var mode = v.mode === 'stopwatch' ? 'stopwatch' : 'countdown';
        var accPause = Number(v.accumulatedPausedMs) || 0;
        var isPaused = v.status === 'paused' || !!v.pausedAt;
        if (mode === 'countdown') {
            var planned = Number(v.plannedDurationSec) || 0;
            if (planned > 0 && !isPaused) {
                var effEnd = Number(v.startedAt) + planned * 1000 + accPause;
                if (curNow >= effEnd) return false;
            }
            if (isPaused && v.updatedAt && (curNow - v.updatedAt) > 12 * 3600 * 1000) return false;
            return true;
        }
        // Stopwatch: hide after 2 minutes without foreground heartbeat unless paused
        var lastHb = Number(v.lastHeartbeat || v.updatedAt || v.startedAt);
        if (!isPaused && (curNow - lastHb) > STOPWATCH_STALE_MS) return false;
        if (isPaused && (curNow - lastHb) > 12 * 3600 * 1000) return false;
        return true;
    }
    function liveElapsedSec(v) {
        if (!v) return 0;
        var curNow = nowMs();
        if (v.startedAt) {
            var accPause = Number(v.accumulatedPausedMs) || 0;
            var ref = (v.status === 'paused' || v.pausedAt) ? (Number(v.pausedAt || v.updatedAt) || curNow) : curNow;
            var el = Math.max(0, Math.floor((ref - Number(v.startedAt) - accPause) / 1000));
            if (v.mode !== 'stopwatch' && v.plannedDurationSec > 0) {
                return Math.min(Number(v.plannedDurationSec), el);
            }
            return el;
        }
        var base = v.elapsedSec || 0;
        return v.status === 'paused' ? base : base + Math.max(0, (curNow - (v.updatedAt || 0)) / 1000);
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
            rows.push({ uid: uid, v: v, me: isMe });
        });
        rows.sort(function (a, b) { return a.me !== b.me ? (a.me ? -1 : 1) : liveElapsedSec(b.v) - liveElapsedSec(a.v); });
        if (cnt) cnt.textContent = rows.length ? t('dash.liveCountActive', { n: digits(rows.length) }) : t('dash.liveCountNone');
        if (!rows.length) {
            el.innerHTML = '<div class="sc-empty" style="padding:22px 12px;"><i class="fas fa-book-open-reader"></i><p>' + escapeHtml(t('dash.liveEmpty')).replace(/\n/g, '<br>') + '</p></div>';
            return;
        }
        el.innerHTML = '';
        rows.forEach(function (r) {
            var v = r.v;
            var paused = v.status === 'paused';
            var row = document.createElement('div');
            row.className = 'sc-live-row' + (r.me ? ' me' : '') + (paused ? ' paused' : '');
            var subj = subjText(v.subject || 'Study');
            var subLine = paused ? t('dash.livePaused', { subject: subj }) : t('dash.liveStudying', { subject: subj });
            row.innerHTML = '<span class="sc-live-dot' + (paused ? ' paused' : '') + '"></span>' +
                '<div class="sc-live-info"><div class="sc-live-name"><span>' + escapeHtml(v.name || t('app.friendFallback')) + '</span>' + (r.me ? '<span class="sc-dlb-you-tag">' + escapeHtml(t('app.youTag')) + '</span>' : '') + '</div>' +
                '<div class="sc-live-sub">' + escapeHtml(subLine) + '</div></div>' +
                '<div class="sc-live-time" data-uid="' + escapeHtml(r.uid) + '">' + escapeHtml(liveFmtClock(liveElapsedSec(v))) + '</div>';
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
        if (!currentUser) return;
        var sig = liveSig();
        if (sig !== liveLastSig) {
            liveLastSig = sig;
            pushLiveStatus();
        } else if (timerState.startedAt && timerState.running && !document.hidden && (Date.now() - liveLastPushAt) >= LIVE_HEARTBEAT_MS) {
            pushLiveStatus();
        }
    }, 2000);

    setInterval(function () {
        if (document.hidden) return;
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
        if (Notif && Notif.updateNotifStatusBanner) Notif.updateNotifStatusBanner();
        if (currentUser && Notif && Notif.syncPrefsToCloud) Notif.syncPrefsToCloud(currentUser.uid);
    };
})();
