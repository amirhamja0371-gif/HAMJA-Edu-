(function (global) {
    'use strict';

    var Core = global.HamjaCore;
    if (!Core || !Core.auth || !Core.db) return;

    var auth = Core.auth;
    var db = Core.db;
    var FV = Core.FV;
    var I18n = global.I18n;
    var Notif = global.HamjaNotif;
    var UserCache = Core.UserCache;
    var escapeHtml = Core.escapeHtml;

    function tr(key, params) {
        return typeof global.t === 'function' ? global.t(key, params) : key;
    }

    var METERED_TURN_USERNAME = '99afe7b125e1529e2bad08a0';
    var METERED_TURN_CREDENTIAL = '74DkpeOoJRnCFQkn';
    var USE_TEMP_LOCAL_TURN = true; // Credentials kept in one place above; set false only if moving back to Worker /ice-servers

    function buildMeteredTurnServers(username, credential) {
        return [
            { urls: 'stun:stun.relay.metered.ca:80' },
            { urls: 'stun:stun.l.google.com:19302' },
            {
                urls: 'turn:standard.relay.metered.ca:80',
                username: username,
                credential: credential
            },
            {
                urls: 'turn:standard.relay.metered.ca:80?transport=tcp',
                username: username,
                credential: credential
            },
            {
                urls: 'turn:standard.relay.metered.ca:443',
                username: username,
                credential: credential
            },
            {
                urls: 'turns:standard.relay.metered.ca:443?transport=tcp',
                username: username,
                credential: credential
            }
        ];
    }

    var FALLBACK_STUN = buildMeteredTurnServers(METERED_TURN_USERNAME, METERED_TURN_CREDENTIAL);

    var DEFAULT_PC_WAIT_MS = 8000;
    var CONNECTING_ICE_RESTART_MS = 8000;
    var CONNECTING_RELAY_SWITCH_MS = 13000;
    var CONNECTING_HARD_FAIL_MS = 20000;
    var UNANSWERED_TIMEOUT_MS = 30000;
    var DISCONNECTED_GRACE_MS = 2200;
    var RECONNECT_FAIL_MS = 20000;
    var STALE_RINGING_MAX_AGE_MS = 120000;

    var currentUid = null;
    var myProfile = null;
    var incomingUnsub = null;
    var cleanupDone = false;

    var domReady = false;
    var els = {};
    var speakerOutputSupported = false;
    var pendingNavHref = null;
    var processedDeepLinks = {};
    var debugTapCount = 0;
    var debugTapTimer = null;

    function getAndroid() {
        return global.Android || global.AndroidBridge || null;
    }

    function createEmptyDiag() {
        return {
            open: !!(state && state.diag && state.diag.open),
            iceSource: '-',
            serverCount: 0,
            hasTurn: false,
            workerStatus: '-',
            icePolicy: 'all',
            iceGatheringState: '-',
            iceConnectionState: '-',
            connectionState: '-',
            candCounts: { host: 0, srflx: 0, prflx: 0, relay: 0 },
            remoteCandCounts: { host: 0, srflx: 0, prflx: 0, relay: 0 },
            escalations: [],
            lastError: ''
        };
    }

    var state = {
        phase: 'idle', // idle | outgoing | incoming | connecting | connected | reconnecting | ending
        callId: null,
        role: null, // caller | callee
        peerUid: null,
        peerName: '',
        peerPhoto: '',
        minimized: false,
        muted: false,
        peerMuted: false,
        speakerOn: false,
        noiseSuppression: true,
        callVolume: 80,
        audioDevices: { active: 'earpiece', devices: ['earpiece', 'speaker'], bluetoothName: '', wiredName: '' },
        sheetMode: '',
        connectedAt: 0,
        durationSec: 0,
        quality: 'good',
        weakReason: '',
        showConnectedFlash: false,
        endedSummaryText: '',
        offerData: null,
        activeIceServers: null,
        iceRestartSeq: 0,
        lastOfferSeq: 0,
        lastRelaySeq: 0,
        lastAppliedAnswerSdp: '',
        lastRenegotiateReqAt: 0,
        iceRestartTried: false,
        relaySwitched: false,
        historyLogged: false,
        pc: null,
        localStream: null,
        remoteStream: null,
        pendingCandidates: [],
        seenCandidateIds: {},
        callUnsub: null,
        candUnsub: null,
        noAnswerTimer: null,
        connectingIceRestartTimer: null,
        connectingRelayTimer: null,
        connectingHardFailTimer: null,
        disconnectGraceTimer: null,
        reconnectFailTimer: null,
        connectedFlashTimer: null,
        durationInterval: null,
        statsInterval: null,
        closeTimer: null,
        toneTimer: null,
        vibeTimer: null,
        audioCtx: null,
        analyserCtx: null,
        remoteAnalyser: null,
        localAnalyser: null,
        speakRaf: 0,
        wakeLock: null,
        diag: null
    };
    state.diag = createEmptyDiag();

    function isActivePhase() {
        return state.phase !== 'idle' && state.phase !== 'ending';
    }

    function chatIdFor(a, b) {
        return a < b ? (a + '_' + b) : (b + '_' + a);
    }

    function fmtTimer(sec) {
        if (I18n && typeof I18n.fmtTime === 'function') {
            return I18n.fmtTime(sec);
        }
        sec = Math.max(0, Math.floor(sec || 0));
        var m = Math.floor(sec / 60);
        var s = sec % 60;
        return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
    }

    // =========================================================================
    // DOM Injection (Mini-Banner + Fullscreen Overlay + Leave-Confirm Dialog)
    // =========================================================================
    function ensureDom() {
        if (domReady) return true;
        if (!document.body) return false;

        // 1. Slim green minimized banner as first child of <body>
        var banner = document.getElementById('scCallMiniBanner');
        if (!banner) {
            banner = document.createElement('div');
            banner.id = 'scCallMiniBanner';
            banner.className = 'sc-call-mini-banner';
            banner.setAttribute('role', 'button');
            banner.setAttribute('tabindex', '0');
            banner.innerHTML =
                '<div class="sc-call-mini-inner">' +
                    '<div class="sc-call-mini-left">' +
                        '<span class="sc-call-mini-dot" aria-hidden="true"></span>' +
                        '<span class="sc-call-mini-text" id="scCallMiniText"></span>' +
                    '</div>' +
                    '<div class="sc-call-mini-actions">' +
                        '<button type="button" class="sc-call-mini-expand" id="scCallMiniExpandBtn" aria-label="Expand call">' +
                            '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>' +
                        '</button>' +
                        '<button type="button" class="sc-call-mini-end" id="scCallMiniEndBtn" aria-label="End call">' +
                            '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"/><line x1="23" y1="1" x2="1" y2="23" style="display:none;"/></svg>' +
                        '</button>' +
                    '</div>' +
                '</div>';
            document.body.insertBefore(banner, document.body.firstChild);
        }

        // 2. Fullscreen overlay
        var overlay = document.getElementById('scCallOverlay');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'scCallOverlay';
            overlay.className = 'sc-call-overlay';
            overlay.setAttribute('role', 'dialog');
            overlay.setAttribute('aria-modal', 'true');
            overlay.setAttribute('aria-hidden', 'true');
            overlay.innerHTML =
                '<div class="sc-call-bg-photo" id="scCallBgPhoto" aria-hidden="true"></div>' +
                '<div class="sc-call-bg-vignette" aria-hidden="true"></div>' +

                '<div class="sc-call-topbar">' +
                    '<button type="button" class="sc-call-min-btn" id="scCallMinBtn" aria-label="Minimize">' +
                        '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>' +
                    '</button>' +
                    '<div class="sc-call-top-meta">' +
                        '<div class="sc-call-top-title" id="scCallTopTitle"></div>' +
                        '<div class="sc-call-top-enc">' +
                            '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>' +
                            '<span id="scCallTopEncText"></span>' +
                        '</div>' +
                    '</div>' +
                    '<div class="sc-call-quality good" id="scCallQualityMeter" aria-label="Network quality">' +
                        '<span class="sc-call-qbar b1"></span>' +
                        '<span class="sc-call-qbar b2"></span>' +
                        '<span class="sc-call-qbar b3"></span>' +
                    '</div>' +
                '</div>' +

                '<div class="sc-call-weak-banner" id="scCallWeakBanner" role="status">' +
                    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>' +
                    '<span id="scCallWeakText"></span>' +
                '</div>' +

                '<div class="sc-call-debug-panel" id="scCallDebugPanel" aria-live="polite"></div>' +

                '<div class="sc-call-center">' +
                    '<div class="sc-call-avatar-stage">' +
                        '<span class="sc-call-pulse-ring r1" aria-hidden="true"></span>' +
                        '<span class="sc-call-pulse-ring r2" aria-hidden="true"></span>' +
                        '<span class="sc-call-pulse-ring r3" aria-hidden="true"></span>' +
                        '<span class="sc-call-speak-halo" aria-hidden="true"></span>' +
                        '<div class="sc-call-avatar" id="scCallAvatar">?</div>' +
                    '</div>' +
                    '<div class="sc-call-wave-bars" id="scCallWaveBars" aria-hidden="true">' +
                        '<span class="sc-call-wave-bar b1"></span>' +
                        '<span class="sc-call-wave-bar b2"></span>' +
                        '<span class="sc-call-wave-bar b3"></span>' +
                        '<span class="sc-call-wave-bar b4"></span>' +
                        '<span class="sc-call-wave-bar b5"></span>' +
                    '</div>' +
                    '<div class="sc-call-peer-name" id="scCallPeerName"></div>' +
                    '<div class="sc-call-status" id="scCallStatus"></div>' +
                    '<div class="sc-call-timer" id="scCallTimer">00:00</div>' +
                    '<div class="sc-call-badges">' +
                        '<span class="sc-call-pill-badge connected-flash" id="scCallConnectedFlash"></span>' +
                        '<span class="sc-call-pill-badge" id="scCallSelfMutedBadge"></span>' +
                        '<span class="sc-call-pill-badge peer-muted" id="scCallPeerMutedBadge"></span>' +
                    '</div>' +
                    '<div class="sc-call-summary-card" id="scCallSummaryCard"></div>' +
                '</div>' +

                '<div class="sc-call-controls">' +
                    '<div class="sc-call-aux-row" id="scCallAuxRow">' +
                        '<div class="sc-call-vol-wrap">' +
                            '<span class="sc-call-vol-ico" aria-hidden="true"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg></span>' +
                            '<input type="range" class="sc-call-vol-slider" id="scCallVolSlider" min="0" max="100" value="80" aria-label="Call volume">' +
                            '<span class="sc-call-vol-val" id="scCallVolVal">80%</span>' +
                        '</div>' +
                        '<button type="button" class="sc-call-ns-btn active" id="scCallNoiseBtn" aria-label="Noise reduction">' +
                            '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/></svg>' +
                            '<span id="scCallNoiseText"></span>' +
                        '</button>' +
                    '</div>' +

                    '<div class="sc-call-btn-row" id="scCallActiveBtns">' +
                        '<div class="sc-call-btn-wrap">' +
                            '<button type="button" class="sc-call-circle-btn" id="scCallMuteBtn" aria-label="Mute">' +
                                '<span id="scCallMicOnIco"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="11" rx="3"/><path d="M5 10v1a7 7 0 0 0 14 0v-1"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="8" y1="22" x2="16" y2="22"/></svg></span>' +
                                '<span id="scCallMicOffIco" style="display:none;"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="1" y1="1" x2="23" y2="23"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V5a3 3 0 0 0-5.94-.6"/><path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg></span>' +
                            '</button>' +
                            '<span class="sc-call-btn-label" id="scCallMuteLabel"></span>' +
                        '</div>' +

                        '<div class="sc-call-btn-wrap">' +
                            '<button type="button" class="sc-call-circle-btn lg end" id="scCallEndBtn" aria-label="End call">' +
                                '<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="transform: rotate(135deg);"><path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.01-.24c1.12.37 2.33.57 3.58.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.61 21 3 13.39 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.46.57 3.58a1 1 0 0 1-.25 1.01l-2.2 2.2z"/></svg>' +
                            '</button>' +
                            '<span class="sc-call-btn-label" id="scCallEndLabel"></span>' +
                        '</div>' +

                        '<div class="sc-call-btn-wrap" id="scCallSpeakerBtnWrap" style="display:none;">' +
                            '<button type="button" class="sc-call-circle-btn" id="scCallSpeakerBtn" aria-label="Audio output">' +
                                '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>' +
                            '</button>' +
                            '<span class="sc-call-btn-label" id="scCallSpeakerLabel"></span>' +
                        '</div>' +
                    '</div>' +

                    '<div class="sc-call-btn-row" id="scCallIncomingBtns" style="display:none;gap:30px;align-items:center;">' +
                        '<div class="sc-call-btn-wrap">' +
                            '<button type="button" class="sc-call-circle-btn lg end" id="scCallDeclineBtn" aria-label="Decline call">' +
                                '<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="transform: rotate(135deg);"><path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.01-.24c1.12.37 2.33.57 3.58.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.61 21 3 13.39 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.46.57 3.58a1 1 0 0 1-.25 1.01l-2.2 2.2z"/></svg>' +
                            '</button>' +
                            '<span class="sc-call-btn-label" id="scCallDeclineLabel"></span>' +
                        '</div>' +

                        '<div class="sc-call-btn-wrap">' +
                            '<button type="button" class="sc-call-circle-btn md-pill" id="scCallIncomingMsgBtn" aria-label="Decline with message">' +
                                '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>' +
                            '</button>' +
                            '<span class="sc-call-btn-label" id="scCallIncomingMsgLabel"></span>' +
                        '</div>' +

                        '<div class="sc-call-btn-wrap">' +
                            '<button type="button" class="sc-call-circle-btn lg accept" id="scCallAcceptBtn" aria-label="Accept call">' +
                                '<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.01-.24c1.12.37 2.33.57 3.58.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.61 21 3 13.39 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.46.57 3.58a1 1 0 0 1-.25 1.01l-2.2 2.2z"/></svg>' +
                            '</button>' +
                            '<span class="sc-call-btn-label" id="scCallAcceptLabel"></span>' +
                        '</div>' +
                    '</div>' +
                '</div>';
            document.body.appendChild(overlay);
        }

        // 2b. Audio Output / Quick Reply Bottom Sheet
        var sheetBg = document.getElementById('scCallSheetBg');
        if (!sheetBg) {
            sheetBg = document.createElement('div');
            sheetBg.id = 'scCallSheetBg';
            sheetBg.className = 'sc-call-sheet-bg';
            sheetBg.innerHTML =
                '<div class="sc-call-sheet" role="dialog" aria-modal="true">' +
                    '<div class="sc-call-sheet-handle"></div>' +
                    '<div class="sc-call-sheet-title" id="scCallSheetTitle"></div>' +
                    '<div class="sc-call-sheet-list" id="scCallSheetList"></div>' +
                '</div>';
            document.body.appendChild(sheetBg);
        }

        // 3. Leave-page confirmation modal
        var confirmBg = document.getElementById('scCallConfirmBg');
        if (!confirmBg) {
            confirmBg = document.createElement('div');
            confirmBg.id = 'scCallConfirmBg';
            confirmBg.className = 'sc-call-confirm-bg';
            confirmBg.innerHTML =
                '<div class="sc-call-confirm-card">' +
                    '<div class="sc-call-confirm-msg" id="scCallConfirmMsg"></div>' +
                    '<div class="sc-call-confirm-actions">' +
                        '<button type="button" class="sc-call-confirm-stay" id="scCallConfirmStay"></button>' +
                        '<button type="button" class="sc-call-confirm-leave" id="scCallConfirmLeave"></button>' +
                    '</div>' +
                '</div>';
            document.body.appendChild(confirmBg);
        }

        // 4. Hidden remote audio element
        var audioEl = document.getElementById('scCallRemoteAudio');
        if (!audioEl) {
            audioEl = document.createElement('audio');
            audioEl.id = 'scCallRemoteAudio';
            audioEl.autoplay = true;
            audioEl.setAttribute('playsinline', '');
            audioEl.style.display = 'none';
            document.body.appendChild(audioEl);
        }

        els = {
            banner: banner,
            miniText: document.getElementById('scCallMiniText'),
            miniExpand: document.getElementById('scCallMiniExpandBtn'),
            miniEnd: document.getElementById('scCallMiniEndBtn'),
            overlay: overlay,
            bgPhoto: document.getElementById('scCallBgPhoto'),
            minBtn: document.getElementById('scCallMinBtn'),
            topTitle: document.getElementById('scCallTopTitle'),
            topEncText: document.getElementById('scCallTopEncText'),
            qualityMeter: document.getElementById('scCallQualityMeter'),
            weakBanner: document.getElementById('scCallWeakBanner'),
            weakText: document.getElementById('scCallWeakText'),
            debugPanel: document.getElementById('scCallDebugPanel'),
            avatar: document.getElementById('scCallAvatar'),
            peerName: document.getElementById('scCallPeerName'),
            status: document.getElementById('scCallStatus'),
            timer: document.getElementById('scCallTimer'),
            connectedFlash: document.getElementById('scCallConnectedFlash'),
            selfMutedBadge: document.getElementById('scCallSelfMutedBadge'),
            peerMutedBadge: document.getElementById('scCallPeerMutedBadge'),
            summaryCard: document.getElementById('scCallSummaryCard'),
            auxRow: document.getElementById('scCallAuxRow'),
            volSlider: document.getElementById('scCallVolSlider'),
            volVal: document.getElementById('scCallVolVal'),
            noiseBtn: document.getElementById('scCallNoiseBtn'),
            noiseText: document.getElementById('scCallNoiseText'),
            activeBtns: document.getElementById('scCallActiveBtns'),
            incomingBtns: document.getElementById('scCallIncomingBtns'),
            incomingMsgBtn: document.getElementById('scCallIncomingMsgBtn'),
            incomingMsgLabel: document.getElementById('scCallIncomingMsgLabel'),
            muteBtn: document.getElementById('scCallMuteBtn'),
            micOnIco: document.getElementById('scCallMicOnIco'),
            micOffIco: document.getElementById('scCallMicOffIco'),
            muteLabel: document.getElementById('scCallMuteLabel'),
            endBtn: document.getElementById('scCallEndBtn'),
            endLabel: document.getElementById('scCallEndLabel'),
            speakerWrap: document.getElementById('scCallSpeakerBtnWrap'),
            speakerBtn: document.getElementById('scCallSpeakerBtn'),
            speakerLabel: document.getElementById('scCallSpeakerLabel'),
            declineBtn: document.getElementById('scCallDeclineBtn'),
            declineLabel: document.getElementById('scCallDeclineLabel'),
            acceptBtn: document.getElementById('scCallAcceptBtn'),
            acceptLabel: document.getElementById('scCallAcceptLabel'),
            sheetBg: sheetBg,
            sheetTitle: document.getElementById('scCallSheetTitle'),
            sheetList: document.getElementById('scCallSheetList'),
            confirmBg: confirmBg,
            confirmMsg: document.getElementById('scCallConfirmMsg'),
            confirmStay: document.getElementById('scCallConfirmStay'),
            confirmLeave: document.getElementById('scCallConfirmLeave'),
            remoteAudio: audioEl
        };

        wireUiEvents();
        detectSpeakerCapability();
        domReady = true;
        refreshLabels();
        return true;
    }

    function wireUiEvents() {
        els.minBtn.addEventListener('click', function () {
            Core.haptic('tap');
            minimize();
        });
        if (els.topTitle) {
            els.topTitle.addEventListener('click', function () {
                debugTapCount++;
                if (debugTapTimer) clearTimeout(debugTapTimer);
                debugTapTimer = setTimeout(function () { debugTapCount = 0; }, 2200);
                if (debugTapCount >= 5) {
                    debugTapCount = 0;
                    if (!state.diag) state.diag = createEmptyDiag();
                    state.diag.open = !state.diag.open;
                    Core.haptic('tap');
                    renderDebugPanel();
                }
            });
        }
        els.banner.addEventListener('click', function (e) {
            if (e.target && e.target.closest && e.target.closest('#scCallMiniEndBtn')) return;
            Core.haptic('tap');
            expand();
        });
        els.miniEnd.addEventListener('click', function (e) {
            e.stopPropagation();
            Core.haptic('medium');
            endCall('user');
        });
        els.muteBtn.addEventListener('click', function () {
            Core.haptic('tap');
            toggleMute();
        });
        els.endBtn.addEventListener('click', function () {
            Core.haptic('medium');
            endCall('user');
        });
        els.declineBtn.addEventListener('click', function () {
            Core.haptic('medium');
            declineIncomingCall();
        });
        els.acceptBtn.addEventListener('click', function () {
            Core.haptic('success');
            acceptIncomingCall();
        });
        els.incomingMsgBtn.addEventListener('click', function () {
            Core.haptic('tap');
            openQuickReplySheet();
        });
        els.speakerBtn.addEventListener('click', function () {
            Core.haptic('tap');
            onSpeakerOrOutputTap();
        });
        els.noiseBtn.addEventListener('click', function () {
            Core.haptic('tap');
            toggleNoiseSuppression();
        });
        els.volSlider.addEventListener('input', function () {
            var val = parseInt(els.volSlider.value, 10);
            if (isNaN(val)) return;
            applyCallVolume(val, true);
        });
        els.sheetBg.addEventListener('click', function (e) {
            if (e.target === els.sheetBg) closeCallSheet();
        });
        els.confirmStay.addEventListener('click', function () {
            pendingNavHref = null;
            els.confirmBg.classList.remove('show');
        });
        els.confirmLeave.addEventListener('click', function () {
            var href = pendingNavHref;
            pendingNavHref = null;
            els.confirmBg.classList.remove('show');
            endCall('navigation');
            if (href) {
                setTimeout(function () { global.location.href = href; }, 160);
            }
        });

        // Guard cross-page links (chat.html <-> study-timer.html) during an active call
        document.addEventListener('click', function (e) {
            if (!isActivePhase()) return;
            var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
            if (!a) return;
            var href = a.getAttribute('href') || '';
            if (!href || href.charAt(0) === '#') return;
            if (href.indexOf('study-timer.html') === -1 && href.indexOf('chat.html') === -1 && href.indexOf('index.html') === -1) return;
            e.preventDefault();
            pendingNavHref = href;
            els.confirmMsg.textContent = tr('call.leaveConfirm');
            els.confirmStay.textContent = tr('app.cancel');
            els.confirmLeave.textContent = tr('call.end');
            els.confirmBg.classList.add('show');
        }, true);
    }

    function detectSpeakerCapability() {
        var native = getAndroid();
        if (native && typeof native.getAudioDevices === 'function') {
            try {
                var parsed = JSON.parse(native.getAudioDevices() || '{}');
                if (parsed && Array.isArray(parsed.devices)) {
                    state.audioDevices = parsed;
                    state.speakerOn = parsed.active === 'speaker';
                }
            } catch (e) {}
            speakerOutputSupported = true;
            if (els.speakerWrap) els.speakerWrap.style.display = '';
            return;
        }
        var au = els.remoteAudio;
        if (!au || typeof au.setSinkId !== 'function' || !navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
            speakerOutputSupported = false;
            if (els.speakerWrap) els.speakerWrap.style.display = 'none';
            return;
        }
        navigator.mediaDevices.enumerateDevices().then(function (devs) {
            var outs = (devs || []).filter(function (d) { return d.kind === 'audiooutput'; });
            speakerOutputSupported = outs.length > 1;
            if (els.speakerWrap) {
                els.speakerWrap.style.display = speakerOutputSupported ? '' : 'none';
            }
        }).catch(function () {
            speakerOutputSupported = false;
            if (els.speakerWrap) els.speakerWrap.style.display = 'none';
        });
    }

    // =========================================================================
    // UI State Rendering
    // =========================================================================
    function getOutputLabel(activeType) {
        if (activeType === 'bluetooth') return tr('call.bluetooth');
        if (activeType === 'wired') return tr('call.wiredHeadset');
        if (activeType === 'speaker') return tr('call.speaker');
        return tr('call.earpiece');
    }

    function refreshLabels() {
        if (!domReady) return;
        els.topTitle.textContent = tr('call.title');
        els.topEncText.textContent = tr('call.encrypted');
        els.minBtn.setAttribute('aria-label', tr('call.minimize'));
        els.minBtn.title = tr('call.minimize');
        els.declineLabel.textContent = tr('call.decline');
        els.acceptLabel.textContent = tr('call.accept');
        els.incomingMsgLabel.textContent = tr('call.messageBtn');
        els.muteLabel.textContent = state.muted ? tr('call.unmute') : tr('call.mute');
        els.endLabel.textContent = (state.phase === 'outgoing') ? tr('call.cancel') : tr('call.end');
        els.noiseText.textContent = tr('call.noiseReduction');
        els.selfMutedBadge.textContent = tr('call.selfMutedBadge');
        els.connectedFlash.textContent = tr('call.connectedFlash');
        els.speakerLabel.textContent = getAndroid()
            ? getOutputLabel((state.audioDevices && state.audioDevices.active) || (state.speakerOn ? 'speaker' : 'earpiece'))
            : (state.speakerOn ? tr('call.earpiece') : tr('call.speaker'));
        renderUi();
    }

    function renderUi() {
        if (!ensureDom()) return;

        var open = state.phase !== 'idle';
        var showOverlay = open && !state.minimized;
        var showMini = open && state.minimized;

        // Overlay open/visible transition
        if (showOverlay) {
            if (!els.overlay.classList.contains('open')) {
                els.overlay.classList.add('open');
                els.overlay.setAttribute('aria-hidden', 'false');
                requestAnimationFrame(function () {
                    els.overlay.classList.add('visible');
                });
            } else {
                els.overlay.classList.add('visible');
            }
        } else {
            els.overlay.classList.remove('visible');
            els.overlay.setAttribute('aria-hidden', 'true');
            setTimeout(function () {
                if (!els.overlay.classList.contains('visible')) {
                    els.overlay.classList.remove('open');
                }
            }, 260);
        }

        // Mini banner
        els.banner.classList.toggle('show', showMini);
        els.banner.classList.toggle('reconnecting', state.phase === 'reconnecting');

        // Ringing / connected visual states
        var isRinging = state.phase === 'outgoing' || state.phase === 'incoming' || state.phase === 'connecting';
        els.overlay.classList.toggle('is-ringing', isRinging);
        els.overlay.classList.toggle('is-connected', state.phase === 'connected');

        // Peer identity
        var pName = state.peerName || tr('app.friendFallback');
        els.peerName.textContent = pName;
        Core.setAvatarEl(els.avatar, pName, state.peerPhoto || '');
        if (state.peerPhoto) {
            els.bgPhoto.style.backgroundImage = 'url("' + state.peerPhoto.replace(/"/g, '\\"') + '")';
            els.bgPhoto.classList.add('has-img');
        } else {
            els.bgPhoto.style.backgroundImage = '';
            els.bgPhoto.classList.remove('has-img');
        }

        // Incoming vs Active action buttons
        var isIn = state.phase === 'incoming';
        var isEnding = state.phase === 'ending';
        els.incomingBtns.style.display = isIn ? 'flex' : 'none';
        els.activeBtns.style.display = (isIn || isEnding) ? 'none' : 'flex';
        els.auxRow.style.display = (!isIn && !isEnding && (state.phase === 'connected' || state.phase === 'reconnecting')) ? 'flex' : 'none';

        // Mute & Audio Output visual states
        els.muteBtn.classList.toggle('active', state.muted);
        els.micOnIco.style.display = state.muted ? 'none' : 'flex';
        els.micOffIco.style.display = state.muted ? 'flex' : 'none';
        els.muteLabel.textContent = state.muted ? tr('call.unmute') : tr('call.mute');

        var activeOut = (state.audioDevices && state.audioDevices.active) || (state.speakerOn ? 'speaker' : 'earpiece');
        els.speakerBtn.classList.toggle('active', activeOut !== 'earpiece');
        els.speakerLabel.textContent = getAndroid()
            ? getOutputLabel(activeOut)
            : (state.speakerOn ? tr('call.earpiece') : tr('call.speaker'));
        els.endLabel.textContent = (state.phase === 'outgoing') ? tr('call.cancel') : tr('call.end');

        // Volume & Noise Reduction state
        els.volSlider.value = String(state.callVolume);
        els.volVal.textContent = String(state.callVolume) + '%';
        els.noiseBtn.classList.toggle('active', !!state.noiseSuppression);

        // Status text & timer
        els.status.className = 'sc-call-status';
        if (state.phase === 'outgoing') {
            els.status.textContent = state.peerRinging ? tr('call.ringing') : tr('call.calling');
        } else if (state.phase === 'incoming') {
            els.status.textContent = tr('call.incoming');
        } else if (state.phase === 'connecting') {
            els.status.textContent = tr('call.connecting');
        } else if (state.phase === 'reconnecting') {
            els.status.textContent = tr('call.reconnecting');
            els.status.classList.add('reconnecting');
        } else if (state.phase === 'connected') {
            els.status.textContent = tr('call.title');
        }

        var showTimer = (state.phase === 'connected' || state.phase === 'reconnecting') && state.connectedAt > 0;
        els.timer.classList.toggle('show', showTimer);
        if (showTimer) {
            els.timer.textContent = fmtTimer(state.durationSec);
        }

        // Status badges (Connected flash, Self muted, Peer muted)
        els.connectedFlash.classList.toggle('show', !!state.showConnectedFlash);
        els.selfMutedBadge.classList.toggle('show', !!state.muted && !isIn && !isEnding);
        els.peerMutedBadge.textContent = tr('call.peerMuted', { name: pName });
        els.peerMutedBadge.classList.toggle('show', !!state.peerMuted && state.phase === 'connected');

        // Summary card on ending
        els.summaryCard.classList.toggle('show', isEnding && !!state.endedSummaryText);
        if (isEnding && state.endedSummaryText) {
            els.summaryCard.textContent = state.endedSummaryText;
        }

        // Weak network top banner
        var showWeak = state.phase === 'connected' && state.quality === 'poor';
        els.weakBanner.classList.toggle('show', showWeak);
        if (showWeak) {
            els.weakText.textContent = tr('call.weakBanner') + (state.weakReason ? (' (' + state.weakReason + ')') : '');
        }

        // Quality meter
        els.qualityMeter.className = 'sc-call-quality ' + (state.quality || 'good');
        els.qualityMeter.style.opacity = (state.phase === 'connected' || state.phase === 'reconnecting') ? '1' : '0.45';
        els.qualityMeter.title = state.quality === 'poor'
            ? tr('call.qualityPoor')
            : (state.quality === 'fair' ? tr('call.qualityFair') : tr('call.qualityGood'));

        // Mini banner text
        if (showMini) {
            var timeStr = fmtTimer(state.durationSec);
            if (state.phase === 'reconnecting') {
                els.miniText.textContent = tr('call.bannerReconnecting', { name: pName });
            } else if (state.phase === 'incoming') {
                els.miniText.textContent = tr('call.bannerIncoming', { name: pName });
            } else if (state.phase === 'outgoing' || state.phase === 'connecting') {
                els.miniText.textContent = tr('call.bannerRinging', { name: pName });
            } else {
                els.miniText.textContent = tr('call.bannerRunning', { name: pName, time: timeStr });
            }
        }

        renderDebugPanel();
    }

    function renderDebugPanel() {
        if (!els.debugPanel) return;
        var d = state.diag || createEmptyDiag();
        if (!d.open || state.phase === 'idle') {
            els.debugPanel.classList.remove('show');
            return;
        }
        els.debugPanel.classList.add('show');
        var lc = d.candCounts || {};
        var rc = d.remoteCandCounts || {};
        var escText = (d.escalations && d.escalations.length) ? d.escalations.join(' -> ') : '-';
        els.debugPanel.innerHTML =
            '<div class="sc-call-debug-head">' +
                '<span>WebRTC Diagnostics</span>' +
                '<span class="sc-call-debug-pill">' + escapeHtml(String(d.iceSource || '-').toUpperCase()) + '</span>' +
            '</div>' +
            '<div class="sc-call-debug-row"><b>Phase:</b> ' + escapeHtml(state.phase) + ' | <b>Policy:</b> ' + escapeHtml(d.icePolicy || 'all') + '</div>' +
            '<div class="sc-call-debug-row"><b>Servers:</b> ' + escapeHtml(String(d.serverCount || 0)) + ' | <b>TURN:</b> ' + (d.hasTurn ? 'Yes' : 'No') + ' | <b>Worker:</b> ' + escapeHtml(String(d.workerStatus || '-')) + '</div>' +
            '<div class="sc-call-debug-row"><b>Gather:</b> ' + escapeHtml(d.iceGatheringState || '-') + ' | <b>ICE:</b> ' + escapeHtml(d.iceConnectionState || '-') + ' | <b>Conn:</b> ' + escapeHtml(d.connectionState || '-') + '</div>' +
            '<div class="sc-call-debug-row"><b>Local:</b> host:' + (lc.host || 0) + ' srflx:' + (lc.srflx || 0) + ' relay:' + (lc.relay || 0) + '</div>' +
            '<div class="sc-call-debug-row"><b>Remote:</b> host:' + (rc.host || 0) + ' srflx:' + (rc.srflx || 0) + ' relay:' + (rc.relay || 0) + '</div>' +
            '<div class="sc-call-debug-row"><b>Escalation:</b> ' + escapeHtml(escText) + '</div>' +
            (d.lastError ? ('<div class="sc-call-debug-err"><b>Err:</b> ' + escapeHtml(d.lastError) + '</div>') : '');
    }

    function showTerminalBanner(text, isError) {
        if (!ensureDom()) return;
        state.minimized = false;
        state.phase = 'ending';
        state.endedSummaryText = state.durationSec > 0
            ? tr('call.callEndedSummary', { time: fmtTimer(state.durationSec) })
            : (text || tr('call.ended'));
        closeCallSheet();
        renderUi();
        els.status.textContent = text;
        els.status.className = 'sc-call-status' + (isError ? ' error' : '');
        els.timer.classList.remove('show');
        els.incomingBtns.style.display = 'none';
        els.activeBtns.style.display = 'none';
        els.auxRow.style.display = 'none';
    }

    function minimize() {
        if (!isActivePhase()) return;
        closeCallSheet();
        state.minimized = true;
        renderUi();
    }

    function expand() {
        if (!isActivePhase()) return;
        state.minimized = false;
        renderUi();
    }

    // =========================================================================
    // Synthesized Ringtone / Ringback / Connect / End Tones (Zero External Assets)
    // =========================================================================
    function getAudioCtx() {
        var Ctx = global.AudioContext || global.webkitAudioContext;
        if (!Ctx) return null;
        if (!state.audioCtx || state.audioCtx.state === 'closed') {
            try { state.audioCtx = new Ctx(); } catch (e) { return null; }
        }
        if (state.audioCtx.state === 'suspended') {
            state.audioCtx.resume().catch(function () {});
        }
        return state.audioCtx;
    }

    function playToneBurst(freqs, durSec, gainVal) {
        var ctx = getAudioCtx();
        if (!ctx) return;
        try {
            var now = ctx.currentTime;
            var g = ctx.createGain();
            g.gain.setValueAtTime(0.0001, now);
            g.gain.exponentialRampToValueAtTime(gainVal || 0.08, now + 0.03);
            g.gain.exponentialRampToValueAtTime(0.0001, now + durSec);
            g.connect(ctx.destination);

            freqs.forEach(function (f) {
                var osc = ctx.createOscillator();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(f, now);
                osc.connect(g);
                osc.start(now);
                osc.stop(now + durSec + 0.02);
            });
        } catch (e) {}
    }

    function stopTones() {
        if (state.toneTimer) { clearInterval(state.toneTimer); state.toneTimer = null; }
        if (state.vibeTimer) { clearInterval(state.vibeTimer); state.vibeTimer = null; }
        try { if (navigator.vibrate) navigator.vibrate(0); } catch (e) {}
    }

    function startIncomingRingtone() {
        stopTones();
        var prefs = (Notif && Notif.getPrefs) ? Notif.getPrefs() : {};
        if (prefs.dndEnabled) return;

        var ringPulse = function () {
            if (state.phase !== 'incoming') return;
            if (prefs.sound !== false) {
                playToneBurst([523.25, 659.25], 0.35, 0.1);
                setTimeout(function () {
                    if (state.phase === 'incoming') playToneBurst([659.25, 783.99], 0.45, 0.11);
                }, 380);
            }
            if (prefs.vibrate !== false && navigator.vibrate) {
                try { navigator.vibrate([320, 180, 320]); } catch (e) {}
            }
        };
        ringPulse();
        state.toneTimer = setInterval(ringPulse, 2400);
    }

    function startOutgoingRingback() {
        stopTones();
        var pulse = function () {
            if (state.phase !== 'outgoing') return;
            playToneBurst([440, 480], 0.85, 0.045);
        };
        pulse();
        state.toneTimer = setInterval(pulse, 3000);
    }

    function playConnectChime() {
        playToneBurst([587.33], 0.14, 0.06);
        setTimeout(function () { playToneBurst([880], 0.2, 0.065); }, 90);
    }

    function playEndTone() {
        playToneBurst([440], 0.12, 0.06);
        setTimeout(function () { playToneBurst([330], 0.2, 0.06); }, 110);
    }

    // =========================================================================
    // Speaking Halo Visualizer + Call Stats Monitor + WakeLock
    // =========================================================================
    function startSpeakingAnalyser(remoteStream) {
        stopSpeakingAnalyser();
        var Ctx = global.AudioContext || global.webkitAudioContext;
        if (!Ctx) return;
        try {
            var ctx = new Ctx();
            state.analyserCtx = ctx;
            if (remoteStream && remoteStream.getAudioTracks().length) {
                var rSrc = ctx.createMediaStreamSource(remoteStream);
                var rAn = ctx.createAnalyser();
                rAn.fftSize = 64;
                rSrc.connect(rAn);
                state.remoteAnalyser = rAn;
            }
            if (state.localStream && state.localStream.getAudioTracks().length) {
                var lSrc = ctx.createMediaStreamSource(state.localStream);
                var lAn = ctx.createAnalyser();
                lAn.fftSize = 64;
                lSrc.connect(lAn);
                state.localAnalyser = lAn;
            }

            var bufR = new Uint8Array(32);
            var bufL = new Uint8Array(32);
            var smoothLevel = 0;

            var tick = function () {
                if (state.phase !== 'connected') return;
                var peak = 0;
                var b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0;
                if (state.remoteAnalyser) {
                    state.remoteAnalyser.getByteFrequencyData(bufR);
                    var sumR = 0;
                    for (var i = 0; i < bufR.length; i++) sumR += bufR[i];
                    peak = Math.max(peak, sumR / (bufR.length * 160));
                    b1 = Math.min(1, bufR[1] / 180);
                    b2 = Math.min(1, bufR[3] / 180);
                    b3 = Math.min(1, bufR[5] / 180);
                    b4 = Math.min(1, bufR[7] / 180);
                    b5 = Math.min(1, bufR[9] / 180);
                }
                if (state.localAnalyser && !state.muted) {
                    state.localAnalyser.getByteFrequencyData(bufL);
                    var sumL = 0;
                    for (var j = 0; j < bufL.length; j++) sumL += bufL[j];
                    peak = Math.max(peak, sumL / (bufL.length * 160));
                    b1 = Math.max(b1, Math.min(1, bufL[1] / 190));
                    b2 = Math.max(b2, Math.min(1, bufL[3] / 190));
                    b3 = Math.max(b3, Math.min(1, bufL[5] / 190));
                    b4 = Math.max(b4, Math.min(1, bufL[7] / 190));
                    b5 = Math.max(b5, Math.min(1, bufL[9] / 190));
                }
                peak = Math.min(1, Math.max(0, peak));
                smoothLevel = smoothLevel * 0.72 + peak * 0.28;
                if (els.overlay) {
                    els.overlay.style.setProperty('--call-speak-level', smoothLevel.toFixed(3));
                    els.overlay.style.setProperty('--wv1', b1.toFixed(2));
                    els.overlay.style.setProperty('--wv2', b2.toFixed(2));
                    els.overlay.style.setProperty('--wv3', b3.toFixed(2));
                    els.overlay.style.setProperty('--wv4', b4.toFixed(2));
                    els.overlay.style.setProperty('--wv5', b5.toFixed(2));
                }
                state.speakRaf = requestAnimationFrame(tick);
            };
            state.speakRaf = requestAnimationFrame(tick);
        } catch (e) {}
    }

    function stopSpeakingAnalyser() {
        if (state.speakRaf) {
            cancelAnimationFrame(state.speakRaf);
            state.speakRaf = 0;
        }
        state.remoteAnalyser = null;
        state.localAnalyser = null;
        if (state.analyserCtx) {
            try { state.analyserCtx.close(); } catch (e) {}
            state.analyserCtx = null;
        }
        if (els.overlay) {
            els.overlay.style.setProperty('--call-speak-level', '0');
            for (var k = 1; k <= 5; k++) els.overlay.style.setProperty('--wv' + k, '0');
        }
    }

    function startStatsMonitor() {
        if (state.statsInterval) clearInterval(state.statsInterval);
        state.statsInterval = setInterval(function () {
            if (!state.pc || state.phase !== 'connected') return;
            state.pc.getStats(null).then(function (stats) {
                var rttMs = 0;
                var lossPct = 0;
                var jitterMs = 0;
                stats.forEach(function (rep) {
                    if (rep.type === 'candidate-pair' && rep.state === 'succeeded' && typeof rep.currentRoundTripTime === 'number') {
                        rttMs = Math.round(rep.currentRoundTripTime * 1000);
                    }
                    if (rep.type === 'inbound-rtp' && rep.kind === 'audio' && rep.packetsReceived > 10) {
                        var total = rep.packetsReceived + (rep.packetsLost || 0);
                        if (total > 0) lossPct = ((rep.packetsLost || 0) / total) * 100;
                        if (typeof rep.jitter === 'number') {
                            jitterMs = Math.round(rep.jitter * 1000);
                        }
                    }
                });
                var q = 'good';
                var reason = '';
                if (rttMs > 380 || lossPct > 5 || jitterMs > 45) {
                    q = 'poor';
                    reason = rttMs > 380 ? (rttMs + 'ms') : (lossPct > 5 ? (lossPct.toFixed(0) + '% loss') : (jitterMs + 'ms jitter'));
                } else if (rttMs > 180 || lossPct > 1.8 || jitterMs > 25) {
                    q = 'fair';
                }
                if (q !== state.quality || reason !== state.weakReason) {
                    state.quality = q;
                    state.weakReason = reason;
                    renderUi();
                }
            }).catch(function () {});
        }, 2000);
    }

    function acquireWakeLock() {
        if (!navigator.wakeLock || typeof navigator.wakeLock.request !== 'function') return;
        navigator.wakeLock.request('screen').then(function (wl) {
            state.wakeLock = wl;
            wl.addEventListener('release', function () {
                if (state.wakeLock === wl) state.wakeLock = null;
            });
        }).catch(function () {});
    }

    function releaseWakeLock() {
        if (state.wakeLock) {
            try { state.wakeLock.release(); } catch (e) {}
            state.wakeLock = null;
        }
    }

    // =========================================================================
    // ICE Servers Fetch (Temp Local Test -> Cloudflare Worker TURN -> STUN Fallback)
    // =========================================================================
    function isBasicMode() {
        return !!(global.HamjaDataPolicy && global.HamjaDataPolicy.isBasic());
    }

    function diagLog(tag, detail) {
        if (typeof console !== 'undefined' && console.info) {
            console.info('[HamjaRTC] ' + tag, detail || '');
        }
        renderDebugPanel();
    }

    function recordEscalation(label, errMsg) {
        if (!state.diag) state.diag = createEmptyDiag();
        if (label) {
            state.diag.escalations.push(label);
            if (state.diag.escalations.length > 6) state.diag.escalations.shift();
        }
        if (errMsg) state.diag.lastError = String(errMsg).slice(0, 140);
        diagLog(label || 'error', errMsg || '');
    }

    function hasValidTempTurn() {
        if (USE_TEMP_LOCAL_TURN !== true) return false;
        var u = typeof METERED_TURN_USERNAME === 'string' ? METERED_TURN_USERNAME.trim() : '';
        var p = typeof METERED_TURN_CREDENTIAL === 'string' ? METERED_TURN_CREDENTIAL.trim() : '';
        if (!u || !p) return false;
        if (u === 'PASTE_USERNAME_HERE' || p === 'PASTE_CREDENTIAL_HERE') return false;
        return true;
    }

    function serversHaveTurn(list) {
        if (!Array.isArray(list)) return false;
        for (var i = 0; i < list.length; i++) {
            var u = list[i] && list[i].urls;
            var s = Array.isArray(u) ? u.join(',') : String(u || '');
            if (s.indexOf('turn:') !== -1 || s.indexOf('turns:') !== -1) return true;
        }
        return false;
    }

    function postWorkerIceRequest(iceUrl, idToken) {
        var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        var tid = controller ? setTimeout(function () { try { controller.abort(); } catch (e) {} }, DEFAULT_PC_WAIT_MS) : null;
        return fetch(iceUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + idToken
            },
            body: '{}',
            signal: controller ? controller.signal : undefined
        }).then(function (res) {
            if (tid) clearTimeout(tid);
            return res;
        }).catch(function (err) {
            if (tid) clearTimeout(tid);
            throw err;
        });
    }

    function setIceDiag(source, servers, workerStatus, errMsg) {
        if (!state.diag) state.diag = createEmptyDiag();
        var list = (Array.isArray(servers) && servers.length) ? servers : FALLBACK_STUN;
        state.diag.iceSource = source;
        state.diag.serverCount = list.length;
        state.diag.hasTurn = serversHaveTurn(list);
        state.diag.workerStatus = workerStatus;
        if (errMsg) state.diag.lastError = String(errMsg).slice(0, 140);
        state.activeIceServers = list;
        diagLog('iceServers', {
            source: source,
            count: list.length,
            hasTurn: state.diag.hasTurn,
            workerStatus: workerStatus
        });
        return list;
    }

    function getIceServers() {
        if (hasValidTempTurn()) {
            var tempServers = buildMeteredTurnServers(METERED_TURN_USERNAME.trim(), METERED_TURN_CREDENTIAL.trim());
            return Promise.resolve(setIceDiag('metered', tempServers, 'direct'));
        }
        if (!Core.isWorkerConfigured || !Core.isWorkerConfigured()) {
            return Promise.resolve(setIceDiag('fallback', FALLBACK_STUN, 'unconfigured', 'Worker URL not configured'));
        }
        if (!auth.currentUser) {
            return Promise.resolve(setIceDiag('fallback', FALLBACK_STUN, 'no-auth', 'Not signed in'));
        }
        var iceUrl = Core.getWorkerUrl() + '/ice-servers';
        if (global.HamjaDataPolicy && !global.HamjaDataPolicy.canRequest(iceUrl, 'call_turn')) {
            return Promise.resolve(setIceDiag('fallback', FALLBACK_STUN, 'basic-mode', 'TURN skipped in Basic Mode'));
        }

        return auth.currentUser.getIdToken().then(function (idToken) {
            return postWorkerIceRequest(iceUrl, idToken).then(function (res) {
                if (res.status === 401 && auth.currentUser) {
                    return auth.currentUser.getIdToken(true).then(function (freshToken) {
                        return postWorkerIceRequest(iceUrl, freshToken).then(function (retryRes) {
                            return { res: retryRes, retried401: true };
                        });
                    });
                }
                return { res: res, retried401: false };
            });
        }).then(function (wrap) {
            var res = wrap.res;
            var statusLbl = (wrap.retried401 ? '401->' : '') + res.status;
            if (!res.ok) {
                return res.text().catch(function () { return ''; }).then(function (bodyText) {
                    return setIceDiag('fallback', FALLBACK_STUN, statusLbl, 'Worker HTTP ' + res.status + (bodyText ? (': ' + bodyText.slice(0, 80)) : ''));
                });
            }
            return res.json().then(function (data) {
                if (data && Array.isArray(data.iceServers) && data.iceServers.length) {
                    return setIceDiag('worker', data.iceServers, statusLbl);
                }
                return setIceDiag('fallback', FALLBACK_STUN, statusLbl, 'Worker returned empty iceServers');
            });
        }).catch(function (err) {
            var reason = (err && err.name === 'AbortError') ? 'timeout' : ((err && err.message) || 'fetch error');
            return setIceDiag('fallback', FALLBACK_STUN, reason === 'timeout' ? 'timeout' : 'network-err', 'Worker ICE failed: ' + reason);
        });
    }

    function requestMicStream() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            return Promise.reject({ name: 'NotSupportedError' });
        }
        return navigator.mediaDevices.getUserMedia({
            audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
                channelCount: 1
            },
            video: false
        });
    }

    function extractCandidateType(candStr) {
        if (!candStr || typeof candStr !== 'string') return '';
        var m = /\btyp\s+(host|srflx|prflx|relay)\b/i.exec(candStr);
        return m ? m[1].toLowerCase() : '';
    }

    // =========================================================================
    // RTCPeerConnection Lifecycle, Escalation & ICE Restart Recovery
    // =========================================================================
    function createPeerConnection(iceServers, callId, myRole, icePolicy) {
        var resolvedServers = (iceServers && iceServers.length) ? iceServers : FALLBACK_STUN;
        var policy = icePolicy === 'relay' ? 'relay' : 'all';
        var pcConfig = {
            iceServers: resolvedServers,
            iceCandidatePoolSize: 2
        };
        if (policy === 'relay') {
            pcConfig.iceTransportPolicy = 'relay';
        }
        var pc = new RTCPeerConnection(pcConfig);

        if (!state.diag) state.diag = createEmptyDiag();
        state.diag.icePolicy = policy;
        state.diag.iceGatheringState = pc.iceGatheringState || 'new';
        state.diag.iceConnectionState = pc.iceConnectionState || 'new';
        state.diag.connectionState = pc.connectionState || 'new';

        var myCandSubcol = myRole === 'caller' ? 'callerCandidates' : 'calleeCandidates';

        pc.onicecandidate = function (e) {
            if (!e.candidate || !state.callId || state.callId !== callId) return;
            var cType = extractCandidateType(e.candidate.candidate || '');
            if (typeof console !== 'undefined' && console.log) {
                console.log('[HamjaCall][ICE]', myRole || 'peer', 'typ ' + (cType || 'unknown'), e.candidate.candidate || '');
            }
            if (cType && state.diag && state.diag.candCounts) {
                state.diag.candCounts[cType] = (state.diag.candCounts[cType] || 0) + 1;
                renderDebugPanel();
            }
            var candJson = typeof e.candidate.toJSON === 'function'
                ? e.candidate.toJSON()
                : {
                    candidate: e.candidate.candidate,
                    sdpMid: e.candidate.sdpMid,
                    sdpMLineIndex: e.candidate.sdpMLineIndex
                };
            db.collection('calls').doc(callId).collection(myCandSubcol).add({
                candidate: candJson.candidate || '',
                sdpMid: candJson.sdpMid != null ? candJson.sdpMid : null,
                sdpMLineIndex: candJson.sdpMLineIndex != null ? candJson.sdpMLineIndex : null,
                createdAt: Date.now()
            }).catch(function () {});
        };

        pc.onicegatheringstatechange = function () {
            if (state.pc !== pc || state.callId !== callId) return;
            if (state.diag) state.diag.iceGatheringState = pc.iceGatheringState || '-';
            diagLog('iceGatheringState', pc.iceGatheringState);
        };

        pc.ontrack = function (e) {
            var stream = (e.streams && e.streams[0]) || null;
            if (!stream && e.track) {
                stream = new MediaStream([e.track]);
            }
            if (!stream) return;
            state.remoteStream = stream;
            if (els.remoteAudio) {
                els.remoteAudio.srcObject = stream;
                els.remoteAudio.play().catch(function () {});
            }
            detectSpeakerCapability();
            if (state.phase === 'connected') {
                startSpeakingAnalyser(stream);
            }
        };

        function handleConnectedReached() {
            clearConnectingTimers();
            clearReconnectTimers();
            var firstConnect = !state.connectedAt;
            if (firstConnect) {
                state.connectedAt = Date.now();
                playConnectChime();
                try { if (navigator.vibrate) navigator.vibrate(28); } catch (e) {}
                state.showConnectedFlash = true;
                if (state.connectedFlashTimer) clearTimeout(state.connectedFlashTimer);
                state.connectedFlashTimer = setTimeout(function () {
                    state.showConnectedFlash = false;
                    renderUi();
                }, 2400);
                acquireWakeLock();
                activateNativeCallSession();
            }
            state.phase = 'connected';
            stopTones();
            startDurationTimer();
            startStatsMonitor();
            if (state.remoteStream) startSpeakingAnalyser(state.remoteStream);
            renderUi();
        }

        function handleIceOrConnFailure(sourceState) {
            if (state.pc !== pc || state.callId !== callId || !isActivePhase()) return;
            if (state.phase === 'connecting') {
                if (!state.iceRestartTried) {
                    state.iceRestartTried = true;
                    recordEscalation('fail->iceRestart', sourceState);
                    triggerIceRestart(callId);
                } else if (!state.relaySwitched && state.diag && state.diag.hasTurn) {
                    recordEscalation('fail->relay', sourceState);
                    switchToRelayOnlyPeerConnection(callId);
                } else {
                    recordEscalation('fail-no-relay', sourceState);
                }
            } else if (state.phase === 'connected' || state.phase === 'reconnecting') {
                enterReconnectingState(callId);
            }
        }

        pc.oniceconnectionstatechange = function () {
            if (state.pc !== pc || state.callId !== callId || !isActivePhase()) return;
            var iceSt = pc.iceConnectionState;
            if (state.diag) state.diag.iceConnectionState = iceSt;
            diagLog('iceConnectionState', iceSt);

            if (iceSt === 'connected' || iceSt === 'completed') {
                handleConnectedReached();
            } else if (iceSt === 'disconnected') {
                if (state.phase === 'connected' && !state.disconnectGraceTimer) {
                    state.disconnectGraceTimer = setTimeout(function () {
                        state.disconnectGraceTimer = null;
                        if (state.pc && (state.pc.iceConnectionState === 'disconnected' || state.pc.iceConnectionState === 'failed')) {
                            enterReconnectingState(callId);
                        }
                    }, DISCONNECTED_GRACE_MS);
                }
            } else if (iceSt === 'failed') {
                if (!pc._restartIceTried && typeof pc.restartIce === 'function') {
                    pc._restartIceTried = true;
                    try { pc.restartIce(); } catch (e) {}
                }
                handleIceOrConnFailure('iceConnectionState=failed');
            }
        };

        pc.onconnectionstatechange = function () {
            if (state.pc !== pc || state.callId !== callId || !isActivePhase()) return;
            var connSt = pc.connectionState;
            if (state.diag) state.diag.connectionState = connSt;
            diagLog('connectionState', connSt);
            if (connSt === 'connected') {
                handleConnectedReached();
            } else if (connSt === 'failed') {
                handleIceOrConnFailure('connectionState=failed');
            }
        };

        return pc;
    }

    function clearConnectingTimers() {
        if (state.connectingIceRestartTimer) { clearTimeout(state.connectingIceRestartTimer); state.connectingIceRestartTimer = null; }
        if (state.connectingRelayTimer) { clearTimeout(state.connectingRelayTimer); state.connectingRelayTimer = null; }
        if (state.connectingHardFailTimer) { clearTimeout(state.connectingHardFailTimer); state.connectingHardFailTimer = null; }
    }

    function clearReconnectTimers() {
        if (state.disconnectGraceTimer) { clearTimeout(state.disconnectGraceTimer); state.disconnectGraceTimer = null; }
        if (state.reconnectFailTimer) { clearTimeout(state.reconnectFailTimer); state.reconnectFailTimer = null; }
    }

    function startConnectingWatchdog(callId) {
        clearConnectingTimers();
        state.connectingIceRestartTimer = setTimeout(function () {
            if (state.callId !== callId || state.connectedAt || state.phase !== 'connecting') return;
            if (!state.iceRestartTried) {
                state.iceRestartTried = true;
                recordEscalation('8s:iceRestart');
                triggerIceRestart(callId);
            }
        }, CONNECTING_ICE_RESTART_MS);

        state.connectingRelayTimer = setTimeout(function () {
            if (state.callId !== callId || state.connectedAt || state.phase !== 'connecting') return;
            if (!state.relaySwitched && state.diag && state.diag.hasTurn) {
                recordEscalation('13s:relay');
                switchToRelayOnlyPeerConnection(callId);
            }
        }, CONNECTING_RELAY_SWITCH_MS);

        state.connectingHardFailTimer = setTimeout(function () {
            if (state.callId !== callId || state.connectedAt) return;
            if (state.phase === 'connecting' || state.phase === 'reconnecting') {
                recordEscalation('20s:timeout', 'Initial connect timed out');
                endCallWithStatus('ended', 'network', tr('call.connFailedErr'), true);
            }
        }, CONNECTING_HARD_FAIL_MS);
    }

    function rebuildPeerConnectionWithRelay(callId) {
        if (!state.localStream || state.callId !== callId || !isActivePhase()) return null;
        if (state.pc) {
            try {
                state.pc.onicecandidate = null;
                state.pc.ontrack = null;
                state.pc.oniceconnectionstatechange = null;
                state.pc.onconnectionstatechange = null;
                state.pc.onicegatheringstatechange = null;
                state.pc.close();
            } catch (e) {}
            state.pc = null;
        }
        state.relaySwitched = true;
        state.pendingCandidates = [];
        var pc = createPeerConnection(state.activeIceServers || FALLBACK_STUN, callId, state.role, 'relay');
        state.pc = pc;
        state.localStream.getTracks().forEach(function (t) { pc.addTrack(t, state.localStream); });
        return pc;
    }

    function switchToRelayOnlyPeerConnection(callId) {
        if (!isActivePhase() || state.callId !== callId || state.relaySwitched) return;
        var pc = rebuildPeerConnectionWithRelay(callId);
        if (!pc) return;
        if (state.role === 'caller') {
            state.iceRestartSeq = (state.iceRestartSeq || 0) + 1;
            var nextSeq = state.iceRestartSeq;
            state.lastRelaySeq = nextSeq;
            pc.createOffer({ iceRestart: true, offerToReceiveAudio: true }).then(function (offer) {
                return pc.setLocalDescription(offer).then(function () { return offer; });
            }).then(function (offer) {
                if (state.callId !== callId || !isActivePhase()) return;
                return db.collection('calls').doc(callId).update({
                    offer: { type: offer.type, sdp: offer.sdp },
                    iceRestartSeq: nextSeq,
                    relayForcedSeq: nextSeq
                });
            }).catch(function (err) {
                recordEscalation('relayOfferErr', err && err.message);
            });
        } else {
            db.collection('calls').doc(callId).update({
                renegotiateRequestedAt: Date.now(),
                relayRequested: true
            }).catch(function () {});
        }
    }

    function enterReconnectingState(callId) {
        if (!isActivePhase() || state.callId !== callId) return;
        if (state.phase !== 'reconnecting') {
            state.phase = 'reconnecting';
            renderUi();
        }
        if (!state.reconnectFailTimer) {
            state.reconnectFailTimer = setTimeout(function () {
                if (state.callId === callId && state.phase === 'reconnecting') {
                    endCallWithStatus('ended', 'network', tr('call.connFailedErr'), true);
                }
            }, RECONNECT_FAIL_MS);
        }
        triggerIceRestart(callId);
    }

    function triggerIceRestart(callId) {
        if (!state.pc || state.callId !== callId || !isActivePhase()) return;
        if (state.role === 'caller') {
            state.iceRestartSeq = (state.iceRestartSeq || 0) + 1;
            var nextSeq = state.iceRestartSeq;
            state.pc.createOffer({ iceRestart: true }).then(function (offer) {
                return state.pc.setLocalDescription(offer).then(function () { return offer; });
            }).then(function (offer) {
                if (state.callId !== callId || !isActivePhase()) return;
                return db.collection('calls').doc(callId).update({
                    offer: { type: offer.type, sdp: offer.sdp },
                    iceRestartSeq: nextSeq
                });
            }).catch(function (err) {
                recordEscalation('iceRestartErr', err && err.message);
            });
        } else {
            db.collection('calls').doc(callId).update({
                renegotiateRequestedAt: Date.now()
            }).catch(function () {});
        }
    }

    function flushPendingCandidates() {
        if (!state.pc || !state.pc.remoteDescription) return;
        var list = state.pendingCandidates.splice(0, state.pendingCandidates.length);
        list.forEach(function (c) {
            try {
                state.pc.addIceCandidate(new RTCIceCandidate(c)).catch(function () {});
            } catch (e) {}
        });
    }

    function subscribeRemoteCandidates(callId, subcol) {
        if (state.candUnsub) { state.candUnsub(); state.candUnsub = null; }
        state.candUnsub = db.collection('calls').doc(callId).collection(subcol)
            .onSnapshot(function (snap) {
                snap.docChanges().forEach(function (chg) {
                    if (chg.type !== 'added') return;
                    var cid = chg.doc.id;
                    if (state.seenCandidateIds[cid]) return;
                    state.seenCandidateIds[cid] = true;
                    var d = chg.doc.data();
                    if (!d || !d.candidate) return;
                    var rType = extractCandidateType(d.candidate);
                    if (rType && state.diag && state.diag.remoteCandCounts) {
                        state.diag.remoteCandCounts[rType] = (state.diag.remoteCandCounts[rType] || 0) + 1;
                        renderDebugPanel();
                    }
                    var candObj = {
                        candidate: d.candidate,
                        sdpMid: d.sdpMid,
                        sdpMLineIndex: d.sdpMLineIndex
                    };
                    if (state.pc && state.pc.remoteDescription) {
                        try {
                            state.pc.addIceCandidate(new RTCIceCandidate(candObj)).catch(function () {});
                        } catch (e) {}
                    } else {
                        state.pendingCandidates.push(candObj);
                    }
                });
            }, function () {});
    }

    function startDurationTimer() {
        if (state.durationInterval) return;
        state.durationInterval = setInterval(function () {
            if (!state.connectedAt) return;
            var sec = Math.max(0, Math.floor((Date.now() - state.connectedAt) / 1000));
            if (sec !== state.durationSec) {
                state.durationSec = sec;
                renderUi();
            }
        }, 500);
    }

    // =========================================================================
    // Outgoing Call (Caller)
    // =========================================================================
    function startCall(peerUid, peerProfile) {
        if (!ensureDom()) return;
        if (!currentUid || !peerUid || peerUid === currentUid) return;
        if (isBasicMode()) {
            Core.showToast(tr('call.basicDisabled'), 'error');
            return;
        }

        if (!global.RTCPeerConnection || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            Core.showToast(tr('call.rtcUnsupportedErr'), 'error');
            return;
        }
        if (navigator.onLine === false) {
            Core.showToast(tr('call.offlineErr'), 'error');
            return;
        }
        if (isActivePhase()) {
            Core.showToast(tr('call.alreadyActiveErr'), 'error');
            expand();
            return;
        }

        var cid = chatIdFor(currentUid, peerUid);
        // Check chat block state + friendship before ringing
        Promise.all([
            db.collection('chatMeta').doc(cid).get().catch(function () { return null; }),
            db.collection('friendships').where('users', 'array-contains', currentUid).get().catch(function () { return null; })
        ]).then(function (results) {
            var metaSnap = results[0];
            var friendSnap = results[1];
            var meta = metaSnap && metaSnap.exists ? (metaSnap.data() || {}) : {};
            if (Array.isArray(meta.blockedBy) && meta.blockedBy.length > 0) {
                Core.showToast(tr('call.blockedErr'), 'error');
                return;
            }
            var isFriend = false;
            if (friendSnap) {
                friendSnap.forEach(function (d) {
                    var u = (d.data() || {}).users || [];
                    if (u.indexOf(peerUid) !== -1) isFriend = true;
                });
            }
            if (!isFriend) {
                Core.showToast(tr('call.friendOnlyErr'), 'error');
                return;
            }

            beginOutgoingSession(peerUid, peerProfile);
        });
    }

    function beginOutgoingSession(peerUid, peerProfile) {
        var fp = peerProfile || UserCache.peek(peerUid) || {};
        var callRef = db.collection('calls').doc();
        var callId = callRef.id;

        resetCallRuntime();
        state.phase = 'outgoing';
        state.callId = callId;
        state.role = 'caller';
        state.peerUid = peerUid;
        state.peerName = fp.name || fp.username || tr('app.friendFallback');
        state.peerPhoto = fp.photoData || '';
        state.peerRinging = false;
        state.minimized = false;
        renderUi();

        if (!fp.name || !fp.photoData) {
            UserCache.get(peerUid).then(function (fetched) {
                if (fetched && state.callId === callId) {
                    state.peerName = fetched.name || fetched.username || state.peerName;
                    state.peerPhoto = fetched.photoData || state.peerPhoto;
                    renderUi();
                }
            });
        }

        Promise.all([requestMicStream(), getIceServers()]).then(function (res) {
            if (state.callId !== callId || !isActivePhase()) {
                stopStream(res[0]);
                return;
            }
            var localStream = res[0];
            var iceServers = res[1];
            state.localStream = localStream;

            var pc = createPeerConnection(iceServers, callId, 'caller');
            state.pc = pc;
            localStream.getTracks().forEach(function (t) { pc.addTrack(t, localStream); });

            return pc.createOffer({ offerToReceiveAudio: true }).then(function (offer) {
                return pc.setLocalDescription(offer).then(function () { return offer; });
            }).then(function (offer) {
                if (state.callId !== callId || !isActivePhase()) return;

                var myName = (myProfile && myProfile.name) || (auth.currentUser && auth.currentUser.displayName) || tr('app.studentFallback');
                var rawPhoto = (myProfile && myProfile.photoData) || '';
                var docPhoto = (rawPhoto && rawPhoto.length <= 25000) ? rawPhoto : '';
                var pushPhoto = (rawPhoto && rawPhoto.length <= 1500) ? rawPhoto : '';

                var callPayload = {
                    callerId: currentUid,
                    calleeId: peerUid,
                    callerName: myName,
                    callerPhoto: docPhoto,
                    calleeName: state.peerName,
                    status: 'ringing',
                    offer: { type: offer.type, sdp: offer.sdp },
                    answer: null,
                    iceRestartSeq: 0,
                    renegotiateRequestedAt: 0,
                    createdAt: Date.now(),
                    connectedAt: null,
                    endedAt: null,
                    endedBy: null,
                    endReason: null,
                    expireAt: new Date(Date.now() + 7 * 86400000)
                };

                return callRef.set(callPayload).then(function () {
                    if (state.callId !== callId || !isActivePhase()) return;
                    state.peerRinging = true;
                    renderUi();
                    startOutgoingRingback();
                    subscribeCallDoc(callId);
                    subscribeRemoteCandidates(callId, 'calleeCandidates');

                    if (Notif && typeof Notif.dispatchPush === 'function') {
                        Notif.dispatchPush('incoming_call', {
                            toUid: peerUid,
                            callId: callId,
                            callerName: myName,
                            callerPhoto: pushPhoto
                        });
                    }

                    state.noAnswerTimer = setTimeout(function () {
                        if (state.callId === callId && state.phase === 'outgoing') {
                            endCallWithStatus('missed', 'missed', tr('call.missed'), false);
                        }
                    }, UNANSWERED_TIMEOUT_MS);
                });
            });
        }).catch(function (err) {
            var msg = tr('call.micDeniedErr');
            if (err && (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError')) {
                msg = tr('call.noMicErr');
            } else if (err && err.name === 'NotSupportedError') {
                msg = tr('call.rtcUnsupportedErr');
            }
            Core.showToast(msg, 'error');
            forceCloseCleanup();
        });
    }

    // =========================================================================
    // Incoming Call (Callee)
    // =========================================================================
    function openIncomingCall(callId, data) {
        if (!ensureDom() || !currentUid) return;
        if (state.callId === callId && isActivePhase()) return;
        if (isActivePhase()) return;

        resetCallRuntime();
        state.phase = 'incoming';
        state.callId = callId;
        state.role = 'callee';
        state.peerUid = data.callerId;
        state.peerName = data.callerName || tr('app.friendFallback');
        state.peerPhoto = data.callerPhoto || '';
        state.offerData = data.offer || null;
        state.lastOfferSeq = data.iceRestartSeq || 0;
        state.minimized = false;

        renderUi();
        startIncomingRingtone();
        subscribeCallDoc(callId);

        UserCache.get(data.callerId).then(function (fetched) {
            if (fetched && state.callId === callId) {
                state.peerName = fetched.name || fetched.username || state.peerName;
                state.peerPhoto = fetched.photoData || state.peerPhoto;
                renderUi();
            }
        });

        // Callee-side failsafe if caller dropped off before cancelling
        state.noAnswerTimer = setTimeout(function () {
            if (state.callId === callId && state.phase === 'incoming') {
                endCallWithStatus('missed', 'missed', tr('call.missed'), false);
            }
        }, UNANSWERED_TIMEOUT_MS + 6000);
    }

    function acceptIncomingCall() {
        var callId = state.callId;
        if (!callId || state.phase !== 'incoming') return;
        stopTones();
        if (state.noAnswerTimer) { clearTimeout(state.noAnswerTimer); state.noAnswerTimer = null; }

        state.phase = 'connecting';
        activateNativeCallSession();
        renderUi();
        startConnectingWatchdog(callId);

        Promise.all([requestMicStream(), getIceServers()]).then(function (res) {
            if (state.callId !== callId || !isActivePhase()) {
                stopStream(res[0]);
                return;
            }
            var localStream = res[0];
            var iceServers = res[1];
            state.localStream = localStream;

            var pc = createPeerConnection(iceServers, callId, 'callee');
            state.pc = pc;
            localStream.getTracks().forEach(function (t) { pc.addTrack(t, localStream); });

            var offerObj = state.offerData;
            if (!offerObj || !offerObj.sdp) {
                return db.collection('calls').doc(callId).get().then(function (snap) {
                    var d = snap.data() || {};
                    return finishCalleeAnswer(callId, pc, d.offer);
                });
            }
            return finishCalleeAnswer(callId, pc, offerObj);
        }).catch(function (err) {
            var msg = tr('call.micDeniedErr');
            if (err && (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError')) {
                msg = tr('call.noMicErr');
            }
            Core.showToast(msg, 'error');
            declineIncomingCall();
        });
    }

    function finishCalleeAnswer(callId, pc, offerObj) {
        if (!offerObj || !offerObj.sdp || state.callId !== callId) {
            throw new Error('Missing offer');
        }
        return pc.setRemoteDescription(new RTCSessionDescription(offerObj)).then(function () {
            flushPendingCandidates();
            return pc.createAnswer();
        }).then(function (answer) {
            return pc.setLocalDescription(answer).then(function () { return answer; });
        }).then(function (answer) {
            if (state.callId !== callId || !isActivePhase()) return;
            subscribeRemoteCandidates(callId, 'callerCandidates');
            return db.collection('calls').doc(callId).update({
                status: 'connected',
                answer: { type: answer.type, sdp: answer.sdp },
                connectedAt: Date.now()
            });
        });
    }

    function declineIncomingCall() {
        var callId = state.callId;
        if (!callId) return;
        endCallWithStatus('declined', 'declined', tr('call.declined'), false);
    }

    // =========================================================================
    // Firestore Call Doc Listener (Answer, Renegotiation, Remote Hangup)
    // =========================================================================
    function subscribeCallDoc(callId) {
        if (state.callUnsub) { state.callUnsub(); state.callUnsub = null; }
        state.callUnsub = db.collection('calls').doc(callId).onSnapshot(function (snap) {
            if (!snap.exists) {
                if (state.callId === callId && isActivePhase()) {
                    handleRemoteTerminal('ended', tr('call.ended'), false);
                }
                return;
            }
            var data = snap.data() || {};
            if (state.callId !== callId) return;

            if (data.offer) state.offerData = data.offer;

            // Remote mute status sync
            var nextPeerMuted = !!(data.muted && state.peerUid && data.muted[state.peerUid]);
            if (nextPeerMuted !== state.peerMuted) {
                state.peerMuted = nextPeerMuted;
                renderUi();
            }

            // Terminal status transitioned by remote peer
            if (data.status === 'ended' || data.status === 'declined' || data.status === 'missed' || data.status === 'busy') {
                if (state.phase === 'ending' || state.phase === 'idle') return;
                var label = tr('call.ended');
                var isErr = false;
                if (data.status === 'declined') { label = tr('call.declined'); isErr = true; }
                else if (data.status === 'missed') { label = tr('call.missed'); isErr = true; }
                else if (data.status === 'busy') { label = tr('call.busy'); isErr = true; }
                handleRemoteTerminal(data.status, label, isErr, data);
                return;
            }

            // Caller receives answer (initial or ICE restart)
            if (state.role === 'caller' && data.answer && data.answer.sdp && state.pc) {
                if (data.answer.sdp !== state.lastAppliedAnswerSdp) {
                    state.lastAppliedAnswerSdp = data.answer.sdp;
                    if (state.noAnswerTimer) { clearTimeout(state.noAnswerTimer); state.noAnswerTimer = null; }
                    stopTones();
                    if (state.phase === 'outgoing') {
                        state.phase = 'connecting';
                        activateNativeCallSession();
                        renderUi();
                        startConnectingWatchdog(callId);
                    }
                    state.pc.setRemoteDescription(new RTCSessionDescription(data.answer)).then(function () {
                        flushPendingCandidates();
                    }).catch(function () {});
                }
            }

            // Caller handles callee renegotiation / relay request
            if (state.role === 'caller' && data.renegotiateRequestedAt && data.renegotiateRequestedAt > state.lastRenegotiateReqAt) {
                state.lastRenegotiateReqAt = data.renegotiateRequestedAt;
                if (data.relayRequested && !state.relaySwitched && state.diag && state.diag.hasTurn) {
                    recordEscalation('peerReq:relay');
                    switchToRelayOnlyPeerConnection(callId);
                } else if (state.phase === 'connecting' || state.phase === 'connected' || state.phase === 'reconnecting') {
                    triggerIceRestart(callId);
                }
            }

            // Callee handles caller's ICE restart / relay-forced offer
            if (state.role === 'callee' && data.offer && data.offer.sdp && (data.iceRestartSeq || 0) > state.lastOfferSeq && state.pc && state.phase !== 'incoming') {
                state.lastOfferSeq = data.iceRestartSeq || 0;
                if ((data.relayForcedSeq || 0) > state.lastRelaySeq) {
                    state.lastRelaySeq = data.relayForcedSeq || 0;
                    if (!state.relaySwitched && state.diag && state.diag.hasTurn) {
                        recordEscalation('callerForced:relay');
                        rebuildPeerConnectionWithRelay(callId);
                    }
                }
                if (!state.pc) return;
                state.pc.setRemoteDescription(new RTCSessionDescription(data.offer)).then(function () {
                    flushPendingCandidates();
                    return state.pc.createAnswer();
                }).then(function (answer) {
                    return state.pc.setLocalDescription(answer).then(function () { return answer; });
                }).then(function (answer) {
                    if (state.callId !== callId || !isActivePhase()) return;
                    return db.collection('calls').doc(callId).update({
                        answer: { type: answer.type, sdp: answer.sdp }
                    });
                }).catch(function (err) {
                    recordEscalation('calleeAnswerErr', err && err.message);
                });
            }
        }, function () {});
    }

    // =========================================================================
    // Hangup, Remote Terminal Handling & Chat Call History Logging
    // =========================================================================
    function endCall(reason) {
        if (!isActivePhase()) return;
        if (state.phase === 'incoming') {
            declineIncomingCall();
            return;
        }
        var targetStatus = 'ended';
        var label = tr('call.ended');
        endCallWithStatus(targetStatus, reason || 'hangup', label, false);
    }

    function endCallWithStatus(targetStatus, endReason, label, isError) {
        if (!state.callId || state.phase === 'ending' || state.phase === 'idle') return;
        var callId = state.callId;
        var role = state.role;
        var peerUid = state.peerUid;
        var wasConnected = !!state.connectedAt;
        var durSec = state.connectedAt ? Math.max(0, Math.round((Date.now() - state.connectedAt) / 1000)) : 0;
        state.durationSec = durSec;

        stopTones();
        playEndTone();
        showTerminalBanner(label || tr('call.ended'), !!isError);

        var callerId = role === 'caller' ? currentUid : peerUid;
        var calleeId = role === 'caller' ? peerUid : currentUid;

        db.collection('calls').doc(callId).update({
            status: targetStatus,
            endedAt: Date.now(),
            endedBy: currentUid,
            endReason: endReason || targetStatus
        }).catch(function () {});

        // Send call_cancel push if caller cancels/misses before callee answered
        if (role === 'caller' && !wasConnected && peerUid && Notif && typeof Notif.dispatchPush === 'function') {
            Notif.dispatchPush('call_cancel', {
                toUid: peerUid,
                callId: callId,
                reason: endReason || targetStatus
            });
        }

        logCallHistoryToChat({
            callId: callId,
            callerId: callerId,
            calleeId: calleeId,
            callStatus: targetStatus,
            durationSec: durSec,
            isCaller: role === 'caller'
        });

        scheduleCloseAfterTerminal();
    }

    function handleRemoteTerminal(remoteStatus, label, isError, docData) {
        if (state.phase === 'ending' || state.phase === 'idle') return;
        var callId = state.callId;
        var role = state.role;
        var peerUid = state.peerUid;
        var durSec = state.connectedAt
            ? Math.max(0, Math.round((Date.now() - state.connectedAt) / 1000))
            : ((docData && docData.connectedAt && docData.endedAt)
                ? Math.max(0, Math.round((docData.endedAt - docData.connectedAt) / 1000))
                : 0);
        state.durationSec = durSec;

        stopTones();
        playEndTone();
        showTerminalBanner(label, isError);

        var callerId = role === 'caller' ? currentUid : peerUid;
        var calleeId = role === 'caller' ? peerUid : currentUid;

        logCallHistoryToChat({
            callId: callId,
            callerId: callerId,
            calleeId: calleeId,
            callStatus: remoteStatus,
            durationSec: durSec,
            isCaller: role === 'caller'
        });

        scheduleCloseAfterTerminal();
    }

    function scheduleCloseAfterTerminal() {
        stopMediaAndPeer();
        if (state.closeTimer) clearTimeout(state.closeTimer);
        state.closeTimer = setTimeout(function () {
            forceCloseCleanup();
        }, 2000);
    }

    function logCallHistoryToChat(info) {
        if (state.historyLogged || !currentUid || !info || !info.callId || !info.callerId || !info.calleeId) return;
        state.historyLogged = true;

        var cid = chatIdFor(info.callerId, info.calleeId);
        var msgId = 'call_' + info.callId;
        var msgRef = db.collection('chatMeta').doc(cid).collection('messages').doc(msgId);
        var metaRef = db.collection('chatMeta').doc(cid);

        var writeFn = function () {
            var now = Date.now();
            // Ensure chatMeta exists with both participants BEFORE creating message (satisfies Firestore rules)
            metaRef.get().then(function (metaSnap) {
                var ensureMetaPromise;
                if (!metaSnap.exists) {
                    var pArr = info.callerId < info.calleeId ? [info.callerId, info.calleeId] : [info.calleeId, info.callerId];
                    ensureMetaPromise = metaRef.set({ participants: pArr }, { merge: true });
                } else {
                    ensureMetaPromise = Promise.resolve();
                }
                return ensureMetaPromise;
            }).then(function () {
                return msgRef.get();
            }).then(function (existingMsg) {
                if (existingMsg.exists) return;

                return msgRef.set({
                    from: currentUid,
                    callerId: info.callerId,
                    calleeId: info.calleeId,
                    type: 'call',
                    callId: info.callId,
                    callStatus: info.callStatus || 'ended',
                    durationSec: Number(info.durationSec || 0),
                    ts: FV.serverTimestamp()
                }).then(function () {
                    var lastPreview = (info.callStatus === 'missed')
                        ? '📞 মিসড কল'
                        : '📞 অডিও কল';
                    var metaUpdate = {
                        lastMessage: lastPreview,
                        lastFrom: info.callerId,
                        lastTs: FV.serverTimestamp()
                    };
                    if (info.callStatus === 'missed' && info.calleeId !== currentUid) {
                        metaUpdate.unread = FV.arrayUnion(info.calleeId);
                        metaUpdate['unreadCount.' + info.calleeId] = FV.increment(1);
                    }
                    return metaRef.set(metaUpdate, { merge: true });
                });
            }).catch(function () {});
        };

        if (info.isCaller) {
            writeFn();
        } else {
            // Callee waits briefly so caller logs first; writes fallback if caller dropped offline
            setTimeout(writeFn, 1800);
        }
    }

    // =========================================================================
    // Media Controls (Mute, Audio Routing Sheet, Volume, Noise Suppression)
    // =========================================================================
    function activateNativeCallSession() {
        var native = getAndroid();
        if (!native) return;
        try {
            if (typeof native.setCallAudioMode === 'function') native.setCallAudioMode(true);
            if (typeof native.startCallService === 'function') native.startCallService(state.peerName || '');
            if (typeof native.getAudioDevices === 'function') {
                var parsed = JSON.parse(native.getAudioDevices() || '{}');
                if (parsed && Array.isArray(parsed.devices)) {
                    state.audioDevices = parsed;
                    state.speakerOn = parsed.active === 'speaker';
                }
            }
            if (typeof native.getCallVolume === 'function') {
                var vol = Number(native.getCallVolume());
                if (!isNaN(vol)) state.callVolume = Math.max(0, Math.min(100, Math.round(vol)));
            }
            if (typeof native.startProximity === 'function' && ((state.audioDevices && state.audioDevices.active) || 'earpiece') === 'earpiece') {
                native.startProximity();
            }
            if (typeof native.onCallSplashDone === 'function') native.onCallSplashDone();
        } catch (e) {}
    }

    function deactivateNativeCallSession() {
        var native = getAndroid();
        if (!native) return;
        try {
            if (typeof native.stopProximity === 'function') native.stopProximity();
            if (typeof native.stopCallService === 'function') native.stopCallService();
            if (typeof native.setCallAudioMode === 'function') native.setCallAudioMode(false);
            if (typeof native.onCallSplashDone === 'function') native.onCallSplashDone();
        } catch (e) {}
    }

    function toggleMute() {
        if (!isActivePhase()) return;
        state.muted = !state.muted;
        if (state.localStream) {
            state.localStream.getAudioTracks().forEach(function (t) {
                t.enabled = !state.muted;
            });
        }
        if (state.callId && currentUid) {
            var mutePatch = {};
            mutePatch['muted.' + currentUid] = !!state.muted;
            db.collection('calls').doc(state.callId).update(mutePatch).catch(function () {});
        }
        renderUi();
    }

    function toggleNoiseSuppression() {
        if (!isActivePhase() || !state.localStream) return;
        var next = !state.noiseSuppression;
        var tracks = state.localStream.getAudioTracks();
        if (!tracks || !tracks.length) return;
        var p = tracks[0].applyConstraints ? tracks[0].applyConstraints({
            noiseSuppression: next,
            echoCancellation: true,
            autoGainControl: true
        }) : Promise.resolve();
        Promise.resolve(p).then(function () {
            state.noiseSuppression = next;
            Core.showToast(next ? tr('call.noiseOn') : tr('call.noiseOff'), 'success');
            renderUi();
        }).catch(function () {
            state.noiseSuppression = next;
            renderUi();
        });
    }

    function applyCallVolume(percent, pushToNative) {
        var clamped = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
        state.callVolume = clamped;
        if (els.remoteAudio) {
            try { els.remoteAudio.volume = Math.max(0.05, clamped / 100); } catch (e) {}
        }
        if (pushToNative) {
            var native = getAndroid();
            if (native && typeof native.setCallVolume === 'function') {
                try { native.setCallVolume(clamped); } catch (e) {}
            }
        }
        if (domReady && els.volSlider && els.volVal) {
            els.volSlider.value = String(clamped);
            els.volVal.textContent = clamped + '%';
        }
    }

    function onSpeakerOrOutputTap() {
        var native = getAndroid();
        if (native && typeof native.setAudioDevice === 'function') {
            openAudioOutputSheet();
            return;
        }
        toggleSpeaker();
    }

    function openAudioOutputSheet() {
        if (!ensureDom()) return;
        var native = getAndroid();
        if (native && typeof native.getAudioDevices === 'function') {
            try {
                var parsed = JSON.parse(native.getAudioDevices() || '{}');
                if (parsed && Array.isArray(parsed.devices)) {
                    state.audioDevices = parsed;
                }
            } catch (e) {}
        }
        var devs = (state.audioDevices && state.audioDevices.devices) || ['earpiece', 'speaker'];
        var active = (state.audioDevices && state.audioDevices.active) || 'earpiece';

        state.sheetMode = 'audio';
        els.sheetTitle.textContent = tr('call.audioOutput');
        els.sheetList.innerHTML = '';

        devs.forEach(function (type) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'sc-call-out-option' + (type === active ? ' active' : '');
            var label = getOutputLabel(type);
            if (type === 'bluetooth' && state.audioDevices.bluetoothName) {
                label += ' (' + state.audioDevices.bluetoothName + ')';
            } else if (type === 'wired' && state.audioDevices.wiredName) {
                label += ' (' + state.audioDevices.wiredName + ')';
            }
            btn.innerHTML =
                '<span class="sc-call-out-left">' + escapeHtml(label) + '</span>' +
                (type === active ? '<span>✓</span>' : '');
            btn.addEventListener('click', function () {
                Core.haptic('tap');
                selectAudioDevice(type);
                closeCallSheet();
            });
            els.sheetList.appendChild(btn);
        });
        els.sheetBg.classList.add('show');
    }

    function selectAudioDevice(type) {
        var native = getAndroid();
        if (native && typeof native.setAudioDevice === 'function') {
            try {
                native.setAudioDevice(type);
                if (!state.audioDevices) state.audioDevices = { devices: ['earpiece', 'speaker'] };
                state.audioDevices.active = type;
                state.speakerOn = type === 'speaker';
                if (type === 'earpiece' && typeof native.startProximity === 'function') {
                    native.startProximity();
                } else if (typeof native.stopProximity === 'function') {
                    native.stopProximity();
                }
            } catch (e) {}
        }
        renderUi();
    }

    function openQuickReplySheet() {
        if (!ensureDom() || state.phase !== 'incoming') return;
        state.sheetMode = 'quickReply';
        els.sheetTitle.textContent = tr('call.messageBtn');
        els.sheetList.innerHTML = '';
        ['callback', 'studying', 'busy'].forEach(function (key) {
            var txt = tr('call.quickReplies.' + key);
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'sc-call-out-option';
            btn.innerHTML = '<span class="sc-call-out-left">' + escapeHtml(txt) + '</span><span>↗</span>';
            btn.addEventListener('click', function () {
                Core.haptic('medium');
                closeCallSheet();
                var peer = state.peerUid;
                var cid = state.callId;
                declineIncomingCall();
                if (peer) sendQuickReplyChatMessage(peer, cid, key);
            });
            els.sheetList.appendChild(btn);
        });
        els.sheetBg.classList.add('show');
    }

    function closeCallSheet() {
        state.sheetMode = '';
        if (els.sheetBg) els.sheetBg.classList.remove('show');
    }

    function toggleSpeaker() {
        if (!speakerOutputSupported || !els.remoteAudio || typeof els.remoteAudio.setSinkId !== 'function') return;
        navigator.mediaDevices.enumerateDevices().then(function (devs) {
            var outs = (devs || []).filter(function (d) { return d.kind === 'audiooutput'; });
            if (outs.length < 2) return;
            var wantSpeaker = !state.speakerOn;
            var target = outs.find(function (d) {
                var lbl = String(d.label || '').toLowerCase();
                return wantSpeaker ? (lbl.indexOf('speaker') !== -1) : (lbl.indexOf('earpiece') !== -1 || lbl.indexOf('default') !== -1);
            }) || outs[wantSpeaker ? (outs.length - 1) : 0];
            return els.remoteAudio.setSinkId(target.deviceId).then(function () {
                state.speakerOn = wantSpeaker;
                renderUi();
            });
        }).catch(function () {});
    }

    // =========================================================================
    // Cleanup & Reset
    // =========================================================================
    function stopStream(stream) {
        if (!stream) return;
        try {
            stream.getTracks().forEach(function (t) { t.stop(); });
        } catch (e) {}
    }

    function stopMediaAndPeer() {
        stopTones();
        stopSpeakingAnalyser();
        releaseWakeLock();
        deactivateNativeCallSession();
        clearConnectingTimers();
        clearReconnectTimers();
        if (state.connectedFlashTimer) { clearTimeout(state.connectedFlashTimer); state.connectedFlashTimer = null; }
        if (state.noAnswerTimer) { clearTimeout(state.noAnswerTimer); state.noAnswerTimer = null; }
        if (state.durationInterval) { clearInterval(state.durationInterval); state.durationInterval = null; }
        if (state.statsInterval) { clearInterval(state.statsInterval); state.statsInterval = null; }
        if (state.callUnsub) { state.callUnsub(); state.callUnsub = null; }
        if (state.candUnsub) { state.candUnsub(); state.candUnsub = null; }

        if (state.pc) {
            try {
                state.pc.onicecandidate = null;
                state.pc.ontrack = null;
                state.pc.oniceconnectionstatechange = null;
                state.pc.onconnectionstatechange = null;
                state.pc.onicegatheringstatechange = null;
                state.pc.close();
            } catch (e) {}
            state.pc = null;
        }
        if (state.localStream) {
            stopStream(state.localStream);
            state.localStream = null;
        }
        if (els.remoteAudio) {
            try { els.remoteAudio.srcObject = null; } catch (e) {}
        }
        state.remoteStream = null;
    }

    function resetCallRuntime() {
        if (state.closeTimer) { clearTimeout(state.closeTimer); state.closeTimer = null; }
        stopMediaAndPeer();
        state.phase = 'idle';
        state.callId = null;
        state.role = null;
        state.peerUid = null;
        state.peerName = '';
        state.peerPhoto = '';
        state.peerRinging = false;
        state.minimized = false;
        state.muted = false;
        state.peerMuted = false;
        state.speakerOn = false;
        state.noiseSuppression = true;
        state.showConnectedFlash = false;
        state.endedSummaryText = '';
        state.weakReason = '';
        state.connectedAt = 0;
        state.durationSec = 0;
        state.quality = 'good';
        state.offerData = null;
        state.activeIceServers = null;
        state.iceRestartSeq = 0;
        state.lastOfferSeq = 0;
        state.lastRelaySeq = 0;
        state.lastAppliedAnswerSdp = '';
        state.lastRenegotiateReqAt = 0;
        state.iceRestartTried = false;
        state.relaySwitched = false;
        state.historyLogged = false;
        state.pendingCandidates = [];
        state.seenCandidateIds = {};
        state.diag = createEmptyDiag();
    }

    function forceCloseCleanup() {
        resetCallRuntime();
        closeCallSheet();
        if (els.confirmBg) els.confirmBg.classList.remove('show');
        renderUi();
    }

    // =========================================================================
    // 24h Old Call Doc + Subcollection Cleanup
    // =========================================================================
    function cleanupOldCalls(uid) {
        if (!uid || cleanupDone) return;
        cleanupDone = true;
        var cutoff = Date.now() - 86400000;
        var terminal = ['ended', 'declined', 'missed', 'busy'];

        Promise.all([
            db.collection('calls').where('callerId', '==', uid).limit(12).get().catch(function () { return null; }),
            db.collection('calls').where('calleeId', '==', uid).limit(12).get().catch(function () { return null; })
        ]).then(function (snaps) {
            var seen = {};
            snaps.forEach(function (snap) {
                if (!snap) return;
                snap.forEach(function (doc) {
                    if (seen[doc.id]) return;
                    seen[doc.id] = true;
                    var d = doc.data() || {};
                    if (terminal.indexOf(d.status) === -1) return;
                    var stamp = d.endedAt || d.createdAt || 0;
                    if (!stamp || stamp > cutoff) return;

                    deleteSubcollection(doc.ref, 'callerCandidates').then(function () {
                        return deleteSubcollection(doc.ref, 'calleeCandidates');
                    }).then(function () {
                        return doc.ref.delete();
                    }).catch(function () {});
                });
            });
        });
    }

    function deleteSubcollection(parentRef, subName) {
        return parentRef.collection(subName).limit(20).get().then(function (snap) {
            if (!snap || snap.empty) return;
            var batch = db.batch();
            snap.forEach(function (d) { batch.delete(d.ref); });
            return batch.commit();
        }).catch(function () {});
    }

    // =========================================================================
    // Incoming Firestore Listener, Push Signal & Deep Link (?callId=)
    // =========================================================================
    function startIncomingListener(uid) {
        stopIncomingListener();
        if (!uid || isBasicMode()) return;
        incomingUnsub = db.collection('calls')
            .where('calleeId', '==', uid)
            .where('status', '==', 'ringing')
            .onSnapshot(function (snap) {
                if (isBasicMode()) return;
                snap.docChanges().forEach(function (chg) {
                    if (chg.type !== 'added' && chg.type !== 'modified') return;
                    var docId = chg.doc.id;
                    var data = chg.doc.data() || {};
                    var age = Date.now() - (data.createdAt || 0);
                    if (data.createdAt && age > STALE_RINGING_MAX_AGE_MS) return;

                    if (isActivePhase() && state.callId !== docId) {
                        chg.doc.ref.update({
                            status: 'busy',
                            endedAt: Date.now(),
                            endedBy: uid,
                            endReason: 'busy'
                        }).catch(function () {});
                        return;
                    }
                    if (!isActivePhase()) {
                        openIncomingCall(docId, data);
                    }
                });
            }, function () {});
    }

    function stopIncomingListener() {
        if (incomingUnsub) {
            incomingUnsub();
            incomingUnsub = null;
        }
    }

    function sendQuickReplyChatMessage(toUid, callId, quickReplyKey) {
        if (!currentUid || !toUid) return Promise.resolve();
        var text = tr('call.quickReplies.' + quickReplyKey);
        if (!text || text.indexOf('call.quickReplies.') === 0) {
            text = tr('call.quickReplies.busy');
        }
        var cid = chatIdFor(currentUid, toUid);
        var msgRef = db.collection('chatMeta').doc(cid).collection('messages').doc();
        var metaRef = db.collection('chatMeta').doc(cid);
        var preview = text.length > 60 ? text.slice(0, 57) + '…' : text;
        var parts = currentUid < toUid ? [currentUid, toUid] : [toUid, currentUid];

        var batch = db.batch();
        batch.set(msgRef, {
            from: currentUid,
            to: toUid,
            text: text,
            ts: FV.serverTimestamp()
        });
        var metaData = {
            participants: parts,
            lastMessage: preview,
            lastTs: FV.serverTimestamp(),
            lastFrom: currentUid,
            unread: FV.arrayUnion(toUid)
        };
        metaData['unreadCount.' + toUid] = FV.increment(1);
        batch.set(metaRef, metaData, { merge: true });

        return batch.commit().then(function () {
            if (Notif && typeof Notif.dispatchPush === 'function') {
                var senderName = (myProfile && myProfile.name) || (auth.currentUser && auth.currentUser.displayName) || tr('app.friendFallback');
                return Notif.dispatchPush('chat_message', {
                    toUid: toUid,
                    chatId: cid,
                    msgType: 'text',
                    text: text,
                    senderName: senderName,
                    ts: Date.now()
                });
            }
        }).catch(function () {});
    }

    function notifySplashDone() {
        var native = getAndroid();
        if (native && typeof native.onCallSplashDone === 'function') {
            try { native.onCallSplashDone(); } catch (e) {}
        }
    }

    function notifyBgDeclineDone() {
        var native = getAndroid();
        if (native && typeof native.onBackgroundDeclineDone === 'function') {
            try { native.onBackgroundDeclineDone(); } catch (e) {}
        }
    }

    function handleCallDeepLink(callId, action, quickReply, callerUid, callerName) {
        if (!currentUid) return;
        var key = String(callId || '') + '|' + String(action || '') + '|' + String(quickReply || '') + '|' + String(callerUid || '');
        if (!key.replace(/\|/g, '') || processedDeepLinks[key]) {
            notifySplashDone();
            return;
        }
        processedDeepLinks[key] = true;

        if (action === 'callback' && callerUid) {
            notifySplashDone();
            startCall(callerUid, callerName ? { name: callerName } : null);
            return;
        }

        if (!callId) {
            notifySplashDone();
            notifyBgDeclineDone();
            return;
        }

        if (action === 'decline') {
            db.collection('calls').doc(callId).get().then(function (snap) {
                if (!snap.exists) {
                    notifyBgDeclineDone();
                    return;
                }
                var d = snap.data() || {};
                var peer = d.callerId === currentUid ? d.calleeId : d.callerId;
                var pList = [];
                if (d.status === 'ringing') {
                    pList.push(db.collection('calls').doc(callId).update({
                        status: 'declined',
                        endedAt: Date.now(),
                        endedBy: currentUid,
                        endReason: 'declined'
                    }).catch(function () {}));
                }
                if (quickReply && peer) {
                    pList.push(sendQuickReplyChatMessage(peer, callId, quickReply));
                }
                return Promise.all(pList).then(function () {
                    notifyBgDeclineDone();
                });
            }).catch(function () {
                notifyBgDeclineDone();
            });
            return;
        }

        // Default or action === 'accept'
        if (isActivePhase() && state.callId === callId) {
            if (action === 'accept' && state.phase === 'incoming') {
                acceptIncomingCall();
            }
            expand();
            notifySplashDone();
            return;
        }

        db.collection('calls').doc(callId).get().then(function (snap) {
            if (!snap.exists || isBasicMode()) {
                Core.showToast(tr('call.callEndedOrMissing'), 'error');
                notifySplashDone();
                return;
            }
            var d = snap.data() || {};
            if (d.status === 'ringing' && d.calleeId === currentUid) {
                openIncomingCall(snap.id, d);
                if (action === 'accept') {
                    acceptIncomingCall();
                } else {
                    notifySplashDone();
                }
            } else {
                Core.showToast(tr('call.callEndedOrMissing'), 'error');
                notifySplashDone();
            }
        }).catch(function () {
            notifySplashDone();
        });
    }

    function handlePushSignal(payload) {
        if (!payload || !payload.callId || !currentUid) return;
        if (isBasicMode()) return;

        if (payload.type === 'call_cancel') {
            if (isActivePhase() && state.callId === payload.callId) {
                handleRemoteTerminal('missed', tr('call.missed'), false);
            }
            return;
        }

        if (isActivePhase() && state.callId !== payload.callId) {
            db.collection('calls').doc(payload.callId).update({
                status: 'busy',
                endedAt: Date.now(),
                endedBy: currentUid,
                endReason: 'busy'
            }).catch(function () {});
            return;
        }
        if (isActivePhase()) return;
        db.collection('calls').doc(payload.callId).get().then(function (snap) {
            if (!snap.exists || isBasicMode()) return;
            var d = snap.data() || {};
            if (d.status === 'ringing' && d.calleeId === currentUid) {
                openIncomingCall(snap.id, d);
            }
        }).catch(function () {});
    }

    function checkUrlCallParam() {
        try {
            if (isBasicMode()) {
                notifySplashDone();
                return;
            }
            var params = new URLSearchParams(global.location.search);
            var cid = params.get('callId');
            var action = params.get('action') || '';
            var quickReply = params.get('quickReply') || '';
            var callerUid = params.get('callerUid') || '';
            var callerName = params.get('callerName') || '';
            if (cid || (action === 'callback' && callerUid)) {
                try {
                    if (global.history && typeof global.history.replaceState === 'function') {
                        var cleanUrl = global.location.pathname + (global.location.hash || '');
                        global.history.replaceState(null, '', cleanUrl);
                    }
                } catch (err) {}
                handleCallDeepLink(cid || '', action || 'accept', quickReply, callerUid, callerName);
            }
        } catch (e) {}
    }

    // =========================================================================
    // Native Android Audio / Volume / Hangup Callbacks
    // =========================================================================
    global.onNativeAudioDeviceChange = function (jsonStr) {
        try {
            var parsed = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : (jsonStr || {});
            if (parsed && Array.isArray(parsed.devices)) {
                state.audioDevices = parsed;
                state.speakerOn = parsed.active === 'speaker';
                renderUi();
                if (state.sheetMode === 'audio') openAudioOutputSheet();
            }
        } catch (e) {}
    };

    global.onNativeVolumeChange = function (percent) {
        applyCallVolume(percent, false);
    };

    global.onNativeHangupCall = function () {
        if (isActivePhase()) {
            endCall('notification');
        }
    };

    global.handleCallDeepLink = handleCallDeepLink;

    // =========================================================================
    // Auth, Network, Visibility & Back-Button Hook Wiring
    // =========================================================================
    auth.onAuthStateChanged(function (u) {
        if (!u) {
            currentUid = null;
            myProfile = null;
            cleanupDone = false;
            stopIncomingListener();
            forceCloseCleanup();
            return;
        }
        currentUid = u.uid;
        db.collection('users').doc(u.uid).get().then(function (snap) {
            if (snap.exists) myProfile = snap.data() || {};
        }).catch(function () {});

        startIncomingListener(u.uid);
        checkUrlCallParam();
        setTimeout(function () { cleanupOldCalls(u.uid); }, 4500);
    });

    if (global.HamjaDataPolicy && typeof global.HamjaDataPolicy.onChange === 'function') {
        global.HamjaDataPolicy.onChange(function (mode) {
            if (mode === 'basic') {
                stopIncomingListener();
                if (isActivePhase()) {
                    endCallWithStatus('ended', 'data_saver', tr('call.basicDisabled'), false);
                }
            } else if (currentUid) {
                startIncomingListener(currentUid);
            }
        });
    }

    global.addEventListener('offline', function () {
        if (isActivePhase() && state.phase === 'connected') {
            state.phase = 'reconnecting';
            renderUi();
            if (!state.reconnectFailTimer) {
                state.reconnectFailTimer = setTimeout(function () {
                    if (isActivePhase() && state.phase === 'reconnecting') {
                        endCallWithStatus('ended', 'network', tr('call.connFailedErr'), true);
                    }
                }, RECONNECT_FAIL_MS);
            }
        }
    });

    global.addEventListener('online', function () {
        if (isActivePhase() && state.phase === 'reconnecting' && state.callId) {
            triggerIceRestart(state.callId);
        }
    });

    document.addEventListener('visibilitychange', function () {
        if (!document.hidden && isActivePhase() && state.phase === 'connected' && !state.wakeLock) {
            acquireWakeLock();
        }
    });

    global.addEventListener('pagehide', function () {
        if (isActivePhase()) {
            endCall('pagehide');
        }
    });

    function installHooks() {
        ensureDom();
        // Wrap handleAndroidBack so Android back minimizes active fullscreen call overlay cleanly
        var prevBack = global.handleAndroidBack;
        if (typeof prevBack === 'function' && !prevBack._hamjaCallWrapped) {
            var wrappedBack = function () {
                if (els.sheetBg && els.sheetBg.classList.contains('show')) {
                    closeCallSheet();
                    return true;
                }
                if (els.confirmBg && els.confirmBg.classList.contains('show')) {
                    pendingNavHref = null;
                    els.confirmBg.classList.remove('show');
                    return true;
                }
                if (isActivePhase() && !state.minimized) {
                    minimize();
                    return true;
                }
                return prevBack();
            };
            wrappedBack._hamjaCallWrapped = true;
            global.handleAndroidBack = wrappedBack;
        }

        // Wrap onLanguageChanged so live BN <-> EN switch refreshes call UI immediately
        var prevLang = global.onLanguageChanged;
        if (typeof prevLang === 'function' && !prevLang._hamjaCallWrapped) {
            var wrappedLang = function (lang, pref) {
                prevLang(lang, pref);
                refreshLabels();
            };
            wrappedLang._hamjaCallWrapped = true;
            global.onLanguageChanged = wrappedLang;
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () {
            setTimeout(installHooks, 0);
        });
    } else {
        setTimeout(installHooks, 0);
    }

    global.HamjaCall = {
        startCall: startCall,
        endCall: endCall,
        minimize: minimize,
        expand: expand,
        isActive: isActivePhase,
        handlePushSignal: handlePushSignal,
        handleDeepLink: handleCallDeepLink,
        onLanguageChanged: refreshLabels
    };
})(window);
