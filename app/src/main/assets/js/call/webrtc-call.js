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
    var DATA_WARN_KEY = 'sc_vcall_data_note_seen_v1';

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

    function getFilters() {
        return global.HamjaVideoFilters || null;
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
            lastError: '',
            usingRelay: false,
            videoBitrateKbps: 0
        };
    }

    var state = {
        phase: 'idle', // idle | outgoing | incoming | connecting | connected | reconnecting | ending
        callType: 'audio', // audio | video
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

        // Video & Filter state
        facingMode: 'user',
        cameraOff: false,
        cameraPausedBg: false,
        cameraAutoPausedNet: false,
        peerCameraOff: false,
        peerCameraPaused: false,
        incomingPreviewOn: false,
        swappedViews: false,
        pipCorner: 'br', // tl | tr | bl | br
        controlsHidden: false,
        controlsAutoHideTimer: null,
        inNativePip: false,
        filterSheetOpen: false,
        filterCategory: 'beauty', // none | beauty | color | vintage | bw | background | adjust
        videoQualityMode: 'auto', // auto | low
        isRelayActive: false,
        badVideoTicks: 0,
        goodVideoTicks: 0,
        lastVideoBitrateKbps: 0,

        // Renegotiation (Perfect Negotiation) & Upgrade state
        renegSeq: 0,
        lastAppliedRenegOfferSeq: 0,
        lastAppliedRenegAnswerSeq: 0,
        makingOffer: false,
        ignoreOffer: false,
        upgradePromptOpen: false,
        lastUpgradeAt: 0,

        // Quick In-Call Chat state
        inCallChatOpen: false,
        inCallChatUnsub: null,
        inCallChatMsgs: [],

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

    function isVideoCall() {
        return state.callType === 'video';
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
    // DOM Injection (Mini-Banner + Fullscreen Overlay + Video Stage + Filter Drawer)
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
                            '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"/></svg>' +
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

                // Video Stage (active when callType === 'video')
                '<div class="sc-vcall-stage" id="scVcallStage">' +
                    '<div class="sc-vcall-main-layer" id="scVcallMainLayer">' +
                        '<video class="sc-vcall-video" id="scCallRemoteVideo" autoplay playsinline muted></video>' +
                        '<div class="sc-vcall-remote-off" id="scVcallRemoteOff">' +
                            '<div class="sc-vcall-remote-avatar" id="scVcallRemoteAvatar">?</div>' +
                            '<div class="sc-vcall-remote-off-lbl" id="scVcallRemoteOffLbl"></div>' +
                        '</div>' +
                    '</div>' +
                    '<div class="sc-vcall-pip-box corner-br" id="scVcallPipBox" role="button" tabindex="0" aria-label="Swap video view">' +
                        '<video class="sc-vcall-video mirror" id="scCallLocalVideo" autoplay playsinline muted></video>' +
                        '<div class="sc-vcall-pip-off" id="scVcallPipOff">' +
                            '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 16v1a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2m5.66 0H14a2 2 0 0 1 2 2v3.34l1 1L23 7v10"/><line x1="1" y1="1" x2="23" y2="23"/></svg>' +
                        '</div>' +
                        '<span class="sc-vcall-pip-badge" id="scVcallPipBadge" style="display:none;"></span>' +
                    '</div>' +
                    '<div class="sc-vcall-net-pill" id="scVcallNetPill"></div>' +
                '</div>' +

                '<div class="sc-call-topbar" id="scCallTopbar">' +
                    '<button type="button" class="sc-call-min-btn" id="scCallMinBtn" aria-label="Minimize">' +
                        '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>' +
                    '</button>' +
                    '<div class="sc-call-top-meta">' +
                        '<div class="sc-call-top-title" id="scCallTopTitle"></div>' +
                        '<div class="sc-call-top-enc">' +
                            '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>' +
                            '<span id="scCallTopEncText"></span>' +
                            '<span class="sc-call-top-vtimer" id="scCallTopVideoTimer" style="display:none;"></span>' +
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

                '<div class="sc-call-center" id="scCallCenter">' +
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

                // Bottom Live Filter Drawer (Docked gracefully inside Video Call Overlay)
                '<div class="sc-vcall-filter-drawer" id="scVcallFilterDrawer" aria-hidden="true">' +
                    '<div class="sc-vcall-fd-head">' +
                        '<div class="sc-vcall-fd-cats" id="scVcallFilterCats"></div>' +
                        '<button type="button" class="sc-vcall-fd-close" id="scVcallFilterCloseBtn" aria-label="Close filters">✕</button>' +
                    '</div>' +
                    '<div class="sc-vcall-fd-strip" id="scVcallFilterStrip"></div>' +
                    '<div class="sc-vcall-fd-sliders" id="scVcallFilterSliders"></div>' +
                '</div>' +

                // Lightweight In-Call Chat Drawer
                '<div class="sc-vcall-chat-drawer" id="scVcallChatDrawer" aria-hidden="true">' +
                    '<div class="sc-vcall-chat-head">' +
                        '<span id="scVcallChatTitle"></span>' +
                        '<button type="button" class="sc-vcall-fd-close" id="scVcallChatCloseBtn" aria-label="Close chat">✕</button>' +
                    '</div>' +
                    '<div class="sc-vcall-chat-list" id="scVcallChatList"></div>' +
                    '<form class="sc-vcall-chat-form" id="scVcallChatForm">' +
                        '<input type="text" class="sc-vcall-chat-input" id="scVcallChatInput" autocomplete="off">' +
                        '<button type="submit" class="sc-vcall-chat-send" id="scVcallChatSend" aria-label="Send">➤</button>' +
                    '</form>' +
                '</div>' +

                '<div class="sc-call-controls" id="scCallControls">' +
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

                    // Audio Call Action Row (preserved cleanly + Video Switch button)
                    '<div class="sc-call-btn-row" id="scCallActiveBtns">' +
                        '<div class="sc-call-btn-wrap">' +
                            '<button type="button" class="sc-call-circle-btn" id="scCallMuteBtn" aria-label="Mute">' +
                                '<span id="scCallMicOnIco"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="11" rx="3"/><path d="M5 10v1a7 7 0 0 0 14 0v-1"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="8" y1="22" x2="16" y2="22"/></svg></span>' +
                                '<span id="scCallMicOffIco" style="display:none;"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="1" y1="1" x2="23" y2="23"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V5a3 3 0 0 0-5.94-.6"/><path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg></span>' +
                            '</button>' +
                            '<span class="sc-call-btn-label" id="scCallMuteLabel"></span>' +
                        '</div>' +

                        '<div class="sc-call-btn-wrap" id="scCallUpgradeVideoWrap" style="display:none;">' +
                            '<button type="button" class="sc-call-circle-btn" id="scCallUpgradeVideoBtn" aria-label="Turn on video">' +
                                '<svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>' +
                            '</button>' +
                            '<span class="sc-call-btn-label" id="scCallUpgradeVideoLabel"></span>' +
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

                    // Video Call Floating Dock
                    '<div class="sc-vcall-dock" id="scVcallDock" style="display:none;">' +
                        '<button type="button" class="sc-vcall-dock-btn" id="scVcallMuteBtn" aria-label="Mute">' +
                            '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="11" rx="3"/><path d="M5 10v1a7 7 0 0 0 14 0v-1"/><line x1="12" y1="18" x2="12" y2="22"/></svg>' +
                        '</button>' +
                        '<button type="button" class="sc-vcall-dock-btn" id="scVcallCamBtn" aria-label="Camera">' +
                            '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>' +
                        '</button>' +
                        '<button type="button" class="sc-vcall-dock-btn" id="scVcallFlipBtn" aria-label="Flip camera">' +
                            '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>' +
                        '</button>' +
                        '<button type="button" class="sc-vcall-dock-btn filter-glow" id="scVcallFilterBtn" aria-label="Video filters">' +
                            '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z"/></svg>' +
                            '<span class="sc-vcall-filter-dot" id="scVcallFilterDot"></span>' +
                        '</button>' +
                        '<button type="button" class="sc-vcall-dock-btn" id="scVcallMoreBtn" aria-label="More options">' +
                            '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>' +
                        '</button>' +
                        '<button type="button" class="sc-vcall-dock-end" id="scVcallEndBtn" aria-label="End call">' +
                            '<svg width="23" height="23" viewBox="0 0 24 24" fill="currentColor" style="transform: rotate(135deg);"><path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.01-.24c1.12.37 2.33.57 3.58.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.61 21 3 13.39 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.46.57 3.58a1 1 0 0 1-.25 1.01l-2.2 2.2z"/></svg>' +
                        '</button>' +
                    '</div>' +

                    // Incoming Buttons (Audio + Video Answer options)
                    '<div class="sc-call-incoming-wrap" id="scCallIncomingBtns" style="display:none;">' +
                        '<div class="sc-call-incoming-vtools" id="scVcallIncomingPreviewBar" style="display:none;">' +
                            '<button type="button" class="sc-vcall-chip-btn" id="scVcallIncomingPreviewToggle"></button>' +
                            '<button type="button" class="sc-vcall-chip-btn accept-audio" id="scVcallAcceptAudioBtn"></button>' +
                        '</div>' +
                        '<div class="sc-call-btn-row" style="gap:30px;align-items:center;">' +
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
                    '</div>' +
                '</div>';
            document.body.appendChild(overlay);
        }

        // 2b. Bottom Sheet (Audio output / Quick reply / More options)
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

        // 3. Confirmation / Consent / Mobile Data / Upgrade Modal
        var confirmBg = document.getElementById('scCallConfirmBg');
        if (!confirmBg) {
            confirmBg = document.createElement('div');
            confirmBg.id = 'scCallConfirmBg';
            confirmBg.className = 'sc-call-confirm-bg';
            confirmBg.innerHTML =
                '<div class="sc-call-confirm-card">' +
                    '<div class="sc-call-confirm-title" id="scCallConfirmTitle" style="display:none;"></div>' +
                    '<div class="sc-call-confirm-msg" id="scCallConfirmMsg"></div>' +
                    '<label class="sc-call-confirm-chk" id="scCallConfirmChkWrap" style="display:none;">' +
                        '<input type="checkbox" id="scCallConfirmChk">' +
                        '<span id="scCallConfirmChkLbl"></span>' +
                    '</label>' +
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
            topbar: document.getElementById('scCallTopbar'),
            minBtn: document.getElementById('scCallMinBtn'),
            topTitle: document.getElementById('scCallTopTitle'),
            topEncText: document.getElementById('scCallTopEncText'),
            topVideoTimer: document.getElementById('scCallTopVideoTimer'),
            qualityMeter: document.getElementById('scCallQualityMeter'),
            weakBanner: document.getElementById('scCallWeakBanner'),
            weakText: document.getElementById('scCallWeakText'),
            debugPanel: document.getElementById('scCallDebugPanel'),
            center: document.getElementById('scCallCenter'),
            avatar: document.getElementById('scCallAvatar'),
            peerName: document.getElementById('scCallPeerName'),
            status: document.getElementById('scCallStatus'),
            timer: document.getElementById('scCallTimer'),
            connectedFlash: document.getElementById('scCallConnectedFlash'),
            selfMutedBadge: document.getElementById('scCallSelfMutedBadge'),
            peerMutedBadge: document.getElementById('scCallPeerMutedBadge'),
            summaryCard: document.getElementById('scCallSummaryCard'),
            controls: document.getElementById('scCallControls'),
            auxRow: document.getElementById('scCallAuxRow'),
            volSlider: document.getElementById('scCallVolSlider'),
            volVal: document.getElementById('scCallVolVal'),
            noiseBtn: document.getElementById('scCallNoiseBtn'),
            noiseText: document.getElementById('scCallNoiseText'),
            activeBtns: document.getElementById('scCallActiveBtns'),
            upgradeVideoWrap: document.getElementById('scCallUpgradeVideoWrap'),
            upgradeVideoBtn: document.getElementById('scCallUpgradeVideoBtn'),
            upgradeVideoLabel: document.getElementById('scCallUpgradeVideoLabel'),
            incomingBtns: document.getElementById('scCallIncomingBtns'),
            incomingMsgBtn: document.getElementById('scCallIncomingMsgBtn'),
            incomingMsgLabel: document.getElementById('scCallIncomingMsgLabel'),
            incomingPreviewBar: document.getElementById('scVcallIncomingPreviewBar'),
            incomingPreviewToggle: document.getElementById('scVcallIncomingPreviewToggle'),
            acceptAudioBtn: document.getElementById('scVcallAcceptAudioBtn'),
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

            // Video DOM refs
            vStage: document.getElementById('scVcallStage'),
            vMainLayer: document.getElementById('scVcallMainLayer'),
            remoteVideo: document.getElementById('scCallRemoteVideo'),
            remoteOff: document.getElementById('scVcallRemoteOff'),
            remoteAvatar: document.getElementById('scVcallRemoteAvatar'),
            remoteOffLbl: document.getElementById('scVcallRemoteOffLbl'),
            vPipBox: document.getElementById('scVcallPipBox'),
            localVideo: document.getElementById('scCallLocalVideo'),
            vPipOff: document.getElementById('scVcallPipOff'),
            vPipBadge: document.getElementById('scVcallPipBadge'),
            vNetPill: document.getElementById('scVcallNetPill'),

            vDock: document.getElementById('scVcallDock'),
            vMuteBtn: document.getElementById('scVcallMuteBtn'),
            vCamBtn: document.getElementById('scVcallCamBtn'),
            vFlipBtn: document.getElementById('scVcallFlipBtn'),
            vFilterBtn: document.getElementById('scVcallFilterBtn'),
            vFilterDot: document.getElementById('scVcallFilterDot'),
            vMoreBtn: document.getElementById('scVcallMoreBtn'),
            vEndBtn: document.getElementById('scVcallEndBtn'),

            filterDrawer: document.getElementById('scVcallFilterDrawer'),
            filterCats: document.getElementById('scVcallFilterCats'),
            filterStrip: document.getElementById('scVcallFilterStrip'),
            filterSliders: document.getElementById('scVcallFilterSliders'),
            filterCloseBtn: document.getElementById('scVcallFilterCloseBtn'),

            chatDrawer: document.getElementById('scVcallChatDrawer'),
            chatTitle: document.getElementById('scVcallChatTitle'),
            chatCloseBtn: document.getElementById('scVcallChatCloseBtn'),
            chatList: document.getElementById('scVcallChatList'),
            chatForm: document.getElementById('scVcallChatForm'),
            chatInput: document.getElementById('scVcallChatInput'),

            sheetBg: sheetBg,
            sheetTitle: document.getElementById('scCallSheetTitle'),
            sheetList: document.getElementById('scCallSheetList'),
            confirmBg: confirmBg,
            confirmTitle: document.getElementById('scCallConfirmTitle'),
            confirmMsg: document.getElementById('scCallConfirmMsg'),
            confirmChkWrap: document.getElementById('scCallConfirmChkWrap'),
            confirmChk: document.getElementById('scCallConfirmChk'),
            confirmChkLbl: document.getElementById('scCallConfirmChkLbl'),
            confirmStay: document.getElementById('scCallConfirmStay'),
            confirmLeave: document.getElementById('scCallConfirmLeave'),
            remoteAudio: audioEl
        };

        wireUiEvents();
        wirePipDragAndSwap();
        detectSpeakerCapability();
        domReady = true;
        refreshLabels();
        return true;
    }

    var confirmHandler = null;
    function showModalDialog(opts) {
        if (!ensureDom()) return;
        confirmHandler = opts || null;
        if (els.confirmTitle) {
            if (opts.title) {
                els.confirmTitle.textContent = opts.title;
                els.confirmTitle.style.display = 'block';
            } else {
                els.confirmTitle.style.display = 'none';
            }
        }
        els.confirmMsg.textContent = opts.msg || '';
        if (opts.checkboxText) {
            els.confirmChkWrap.style.display = 'flex';
            els.confirmChk.checked = false;
            els.confirmChkLbl.textContent = opts.checkboxText;
        } else {
            els.confirmChkWrap.style.display = 'none';
        }
        els.confirmStay.textContent = opts.cancelText || tr('app.cancel');
        els.confirmLeave.textContent = opts.okText || tr('app.confirm');
        els.confirmLeave.className = opts.primaryBlue ? 'sc-call-confirm-leave primary-blue' : 'sc-call-confirm-leave';
        els.confirmBg.classList.add('show');
    }

    function hideModalDialog() {
        confirmHandler = null;
        pendingNavHref = null;
        if (els.confirmBg) els.confirmBg.classList.remove('show');
    }

    function wireUiEvents() {
        els.minBtn.addEventListener('click', function () {
            Core.haptic('tap');
            if (isVideoCall() && state.phase === 'connected') {
                var native = getAndroid();
                if (native && typeof native.enterPictureInPicture === 'function') {
                    try {
                        if (native.enterPictureInPicture()) return;
                    } catch (e) {}
                }
            }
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
            acceptIncomingCall(isVideoCall() ? 'video' : 'audio');
        });
        if (els.acceptAudioBtn) {
            els.acceptAudioBtn.addEventListener('click', function () {
                Core.haptic('tap');
                acceptIncomingCall('audio');
            });
        }
        if (els.incomingPreviewToggle) {
            els.incomingPreviewToggle.addEventListener('click', function () {
                Core.haptic('tap');
                toggleIncomingCameraPreview();
            });
        }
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
        if (els.upgradeVideoBtn) {
            els.upgradeVideoBtn.addEventListener('click', function () {
                Core.haptic('tap');
                requestUpgradeToVideo();
            });
        }

        // Video dock controls
        if (els.vMuteBtn) els.vMuteBtn.addEventListener('click', function () { Core.haptic('tap'); toggleMute(); resetControlsAutoHide(); });
        if (els.vCamBtn) els.vCamBtn.addEventListener('click', function () { Core.haptic('tap'); toggleCameraOff(); resetControlsAutoHide(); });
        if (els.vFlipBtn) els.vFlipBtn.addEventListener('click', function () { Core.haptic('tap'); flipCamera(); resetControlsAutoHide(); });
        if (els.vFilterBtn) els.vFilterBtn.addEventListener('click', function () { Core.haptic('tap'); toggleFilterDrawer(); });
        if (els.vMoreBtn) els.vMoreBtn.addEventListener('click', function () { Core.haptic('tap'); openVideoMoreSheet(); });
        if (els.vEndBtn) els.vEndBtn.addEventListener('click', function () { Core.haptic('medium'); endCall('user'); });

        if (els.filterCloseBtn) els.filterCloseBtn.addEventListener('click', function () { Core.haptic('tap'); closeFilterDrawer(); });
        if (els.chatCloseBtn) els.chatCloseBtn.addEventListener('click', function () { Core.haptic('tap'); closeInCallChat(); });
        if (els.chatForm) {
            els.chatForm.addEventListener('submit', function (e) {
                e.preventDefault();
                sendInCallChatMessage();
            });
        }

        // Tap main video stage to show/hide floating controls
        if (els.vMainLayer) {
            els.vMainLayer.addEventListener('click', function () {
                if (!isVideoCall() || state.phase !== 'connected' || state.filterSheetOpen || state.inCallChatOpen) return;
                state.controlsHidden = !state.controlsHidden;
                renderUi();
                if (!state.controlsHidden) resetControlsAutoHide();
            });
        }

        els.sheetBg.addEventListener('click', function (e) {
            if (e.target === els.sheetBg) closeCallSheet();
        });
        els.confirmStay.addEventListener('click', function () {
            var fn = confirmHandler && confirmHandler.onCancel;
            hideModalDialog();
            if (typeof fn === 'function') fn();
        });
        els.confirmLeave.addEventListener('click', function () {
            var checked = !!(els.confirmChk && els.confirmChk.checked);
            var fn = confirmHandler && confirmHandler.onConfirm;
            var href = pendingNavHref;
            hideModalDialog();
            if (typeof fn === 'function') {
                fn(checked);
            } else {
                endCall('navigation');
                if (href) setTimeout(function () { global.location.href = href; }, 160);
            }
        });

        // Guard cross-page links (chat.html <-> study-timer.html) during an active call
        document.addEventListener('click', function (e) {
            if (!isActivePhase()) return;
            var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
            if (!a) return;
            var href = a.getAttribute('href') || '';
            if (!href || href.charAt(0) === '#') return;
            if (href.indexOf('study-timer.html') === -1 && href.indexOf('chat.html') === -1) return;
            e.preventDefault();
            pendingNavHref = href;
            showModalDialog({
                msg: isVideoCall() ? tr('call.leaveConfirmVideo') : tr('call.leaveConfirm'),
                cancelText: tr('app.cancel'),
                okText: tr('call.end')
            });
        }, true);
    }

    function wirePipDragAndSwap() {
        var box = els.vPipBox;
        if (!box) return;
        var dragging = false, moved = false;
        var startX = 0, startY = 0, origLeft = 0, origTop = 0;

        box.addEventListener('pointerdown', function (e) {
            if (!isVideoCall()) return;
            dragging = true;
            moved = false;
            startX = e.clientX;
            startY = e.clientY;
            var rect = box.getBoundingClientRect();
            origLeft = rect.left;
            origTop = rect.top;
            box.style.transition = 'none';
            try { box.setPointerCapture(e.pointerId); } catch (err) {}
        });

        box.addEventListener('pointermove', function (e) {
            if (!dragging) return;
            var dx = e.clientX - startX;
            var dy = e.clientY - startY;
            if (Math.abs(dx) > 6 || Math.abs(dy) > 6) moved = true;
            if (!moved) return;
            box.style.right = 'auto';
            box.style.bottom = 'auto';
            box.style.left = Math.max(10, Math.min(window.innerWidth - box.offsetWidth - 10, origLeft + dx)) + 'px';
            box.style.top = Math.max(54, Math.min(window.innerHeight - box.offsetHeight - 100, origTop + dy)) + 'px';
        });

        function finishDrag(e) {
            if (!dragging) return;
            dragging = false;
            try { box.releasePointerCapture(e.pointerId); } catch (err) {}
            box.style.transition = '';
            if (!moved) {
                Core.haptic('tap');
                state.swappedViews = !state.swappedViews;
                bindVideoElements();
                return;
            }
            var rect = box.getBoundingClientRect();
            var cx = rect.left + rect.width / 2;
            var cy = rect.top + rect.height / 2;
            var horiz = cx < window.innerWidth / 2 ? 'l' : 'r';
            var vert = cy < window.innerHeight / 2 ? 't' : 'b';
            state.pipCorner = vert + horiz;
            box.style.left = '';
            box.style.top = '';
            box.style.right = '';
            box.style.bottom = '';
            box.className = 'sc-vcall-pip-box corner-' + state.pipCorner;
        }

        box.addEventListener('pointerup', finishDrag);
        box.addEventListener('pointercancel', finishDrag);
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
    // UI State Rendering & Video Controls
    // =========================================================================
    function getOutputLabel(activeType) {
        if (activeType === 'bluetooth') return tr('call.bluetooth');
        if (activeType === 'wired') return tr('call.wiredHeadset');
        if (activeType === 'speaker') return tr('call.speaker');
        return tr('call.earpiece');
    }

    function refreshLabels() {
        if (!domReady) return;
        els.topTitle.textContent = isVideoCall() ? tr('call.videoCallTitle') : tr('call.title');
        els.topEncText.textContent = tr('call.encrypted');
        els.minBtn.setAttribute('aria-label', tr('call.minimize'));
        els.minBtn.title = tr('call.minimize');
        els.declineLabel.textContent = tr('call.decline');
        els.acceptLabel.textContent = isVideoCall() ? tr('call.answerVideo') : tr('call.accept');
        if (els.acceptAudioBtn) els.acceptAudioBtn.textContent = tr('call.answerAudio');
        if (els.incomingPreviewToggle) {
            els.incomingPreviewToggle.textContent = state.incomingPreviewOn ? tr('call.hidePreview') : tr('call.showPreview');
        }
        els.incomingMsgLabel.textContent = tr('call.messageBtn');
        els.muteLabel.textContent = state.muted ? tr('call.unmute') : tr('call.mute');
        els.endLabel.textContent = (state.phase === 'outgoing') ? tr('call.cancel') : tr('call.end');
        els.noiseText.textContent = tr('call.noiseReduction');
        els.selfMutedBadge.textContent = tr('call.selfMutedBadge');
        els.connectedFlash.textContent = tr('call.connectedFlash');
        if (els.upgradeVideoLabel) els.upgradeVideoLabel.textContent = tr('call.startVideo');
        if (els.chatTitle) els.chatTitle.textContent = tr('call.inCallChat');
        if (els.chatInput) els.chatInput.placeholder = tr('chat.placeholder');
        els.speakerLabel.textContent = getAndroid()
            ? getOutputLabel((state.audioDevices && state.audioDevices.active) || (state.speakerOn ? 'speaker' : 'earpiece'))
            : (state.speakerOn ? tr('call.earpiece') : tr('call.speaker'));
        if (state.filterSheetOpen) renderFilterDrawer();
        renderUi();
    }

    function resetControlsAutoHide() {
        if (state.controlsAutoHideTimer) { clearTimeout(state.controlsAutoHideTimer); state.controlsAutoHideTimer = null; }
        if (state.controlsHidden) {
            state.controlsHidden = false;
            renderUi();
        }
        if (isVideoCall() && state.phase === 'connected' && !state.filterSheetOpen && !state.inCallChatOpen) {
            state.controlsAutoHideTimer = setTimeout(function () {
                if (isVideoCall() && state.phase === 'connected' && !state.filterSheetOpen && !state.inCallChatOpen && !state.inNativePip) {
                    state.controlsHidden = true;
                    renderUi();
                }
            }, 4200);
        }
    }

    function bindVideoElements() {
        if (!domReady || !els.remoteVideo || !els.localVideo) return;
        var vf = getFilters();
        var activeLocalVideoTrack = (vf && vf.getActiveVideoTrack()) || (state.localStream && state.localStream.getVideoTracks()[0]) || null;
        var localMedia = activeLocalVideoTrack ? new MediaStream([activeLocalVideoTrack]) : null;
        var remoteTracks = state.remoteStream ? state.remoteStream.getVideoTracks() : [];
        var remoteMedia = (remoteTracks && remoteTracks.length) ? new MediaStream([remoteTracks[0]]) : null;

        var showLocalInMain = isVideoCall() && (
            state.phase === 'outgoing' ||
            (state.phase === 'incoming' && state.incomingPreviewOn) ||
            (state.swappedViews && (state.phase === 'connected' || state.phase === 'connecting' || state.phase === 'reconnecting'))
        );

        var mainStream = showLocalInMain ? localMedia : remoteMedia;
        var pipStream = showLocalInMain ? remoteMedia : localMedia;

        if (els.remoteVideo.srcObject !== mainStream) {
            els.remoteVideo.srcObject = mainStream || null;
            if (mainStream) els.remoteVideo.play().catch(function () {});
        }
        if (els.localVideo.srcObject !== pipStream) {
            els.localVideo.srcObject = pipStream || null;
            if (pipStream) els.localVideo.play().catch(function () {});
        }

        // Front-camera mirror applies strictly to self view, never remote
        var mainIsSelf = showLocalInMain && state.facingMode === 'user';
        var pipIsSelf = !showLocalInMain && state.facingMode === 'user';
        els.remoteVideo.classList.toggle('mirror', !!mainIsSelf);
        els.localVideo.classList.toggle('mirror', !!pipIsSelf);
    }

    function renderUi() {
        if (!ensureDom()) return;

        var open = state.phase !== 'idle';
        var isVid = isVideoCall();
        var showOverlay = open && !state.minimized;
        var showMini = open && state.minimized;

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

        els.banner.classList.toggle('show', showMini);
        els.banner.classList.toggle('reconnecting', state.phase === 'reconnecting');

        try {
            if (open) {
                if (window.Android && typeof window.Android.setAdContext === 'function') {
                    window.Android.setAdContext('call');
                }
            } else if (els.overlay.dataset.adWasOpen === '1') {
                if (window.HamjaAds && typeof window.HamjaAds.restorePageContext === 'function') {
                    window.HamjaAds.restorePageContext();
                } else if (window.Android && typeof window.Android.setAdContext === 'function') {
                    window.Android.setAdContext('home');
                }
            }
            els.overlay.dataset.adWasOpen = open ? '1' : '0';
        } catch (e) {}

        var isRinging = state.phase === 'outgoing' || state.phase === 'incoming' || state.phase === 'connecting';
        els.overlay.classList.toggle('is-ringing', isRinging);
        els.overlay.classList.toggle('is-connected', state.phase === 'connected');
        els.overlay.classList.toggle('is-video', isVid);
        els.overlay.classList.toggle('in-pip', isVid && !!state.inNativePip);
        els.overlay.classList.toggle('controls-hidden', isVid && state.phase === 'connected' && !!state.controlsHidden && !state.filterSheetOpen && !state.inCallChatOpen);

        var pName = state.peerName || tr('app.friendFallback');
        els.topTitle.textContent = isVid ? pName : tr('call.title');
        els.peerName.textContent = pName;
        Core.setAvatarEl(els.avatar, pName, state.peerPhoto || '');
        if (els.remoteAvatar) Core.setAvatarEl(els.remoteAvatar, pName, state.peerPhoto || '');
        if (state.peerPhoto) {
            els.bgPhoto.style.backgroundImage = 'url("' + state.peerPhoto.replace(/"/g, '\\"') + '")';
            els.bgPhoto.classList.add('has-img');
        } else {
            els.bgPhoto.style.backgroundImage = '';
            els.bgPhoto.classList.remove('has-img');
        }

        var isIn = state.phase === 'incoming';
        var isEnding = state.phase === 'ending';
        els.incomingBtns.style.display = isIn ? 'flex' : 'none';
        if (els.incomingPreviewBar) {
            els.incomingPreviewBar.style.display = (isIn && isVid) ? 'flex' : 'none';
        }
        els.acceptLabel.textContent = isVid ? tr('call.answerVideo') : tr('call.accept');
        if (els.acceptAudioBtn) els.acceptAudioBtn.textContent = tr('call.answerAudio');
        if (els.incomingPreviewToggle) {
            els.incomingPreviewToggle.textContent = state.incomingPreviewOn ? tr('call.hidePreview') : tr('call.showPreview');
        }

        els.activeBtns.style.display = (!isIn && !isEnding && !isVid) ? 'flex' : 'none';
        if (els.vDock) els.vDock.style.display = (!isIn && !isEnding && isVid) ? 'flex' : 'none';
        if (els.upgradeVideoWrap) {
            els.upgradeVideoWrap.style.display = (!isVid && state.phase === 'connected') ? 'flex' : 'none';
        }
        els.auxRow.style.display = (!isIn && !isEnding && !isVid && (state.phase === 'connected' || state.phase === 'reconnecting')) ? 'flex' : 'none';

        // Audio Call buttons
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

        // Video dock button active states
        if (els.vMuteBtn) els.vMuteBtn.classList.toggle('active-off', !!state.muted);
        if (els.vCamBtn) els.vCamBtn.classList.toggle('active-off', !!state.cameraOff || !!state.cameraPausedBg || !!state.cameraAutoPausedNet);
        if (els.vFilterDot) {
            var vf = getFilters();
            var hasF = !!(vf && vf.getState().hasActiveEffect);
            els.vFilterDot.classList.toggle('show', hasF);
        }

        // Video stage visibility & camera-off states
        if (els.vStage) {
            var showStage = isVid && !isEnding && (!isIn || state.incomingPreviewOn);
            els.vStage.classList.toggle('show', showStage);
            if (showStage) {
                bindVideoElements();
                var hasRemoteVideo = !!(state.remoteStream && state.remoteStream.getVideoTracks().length > 0 && state.phase === 'connected');
                var mainOff = false;
                var mainOffText = '';
                if (state.phase === 'outgoing' || (isIn && state.incomingPreviewOn)) {
                    mainOff = state.cameraOff;
                    mainOffText = state.cameraOff ? tr('call.cameraOff') : '';
                } else if (state.phase === 'reconnecting') {
                    mainOff = true;
                    mainOffText = tr('call.reconnecting');
                } else if (!state.swappedViews) {
                    mainOff = state.peerCameraOff || state.peerCameraPaused || (!hasRemoteVideo && state.phase === 'connected');
                    mainOffText = state.peerCameraPaused
                        ? tr('call.peerCameraPaused', { name: pName })
                        : ((state.peerCameraOff || state.phase === 'connected') ? tr('call.peerCameraOff', { name: pName }) : tr('call.connecting'));
                } else {
                    mainOff = state.cameraOff || state.cameraPausedBg || state.cameraAutoPausedNet;
                    mainOffText = tr('call.cameraOff');
                }

                if (els.remoteOff) {
                    els.remoteOff.classList.toggle('show', !!mainOff);
                    if (els.remoteOffLbl) els.remoteOffLbl.textContent = mainOffText;
                }

                var showPip = (state.phase === 'connected' || state.phase === 'connecting' || state.phase === 'reconnecting');
                if (els.vPipBox) {
                    els.vPipBox.style.display = showPip ? 'block' : 'none';
                    var pipOff = state.swappedViews ? (state.peerCameraOff || !hasRemoteVideo) : (state.cameraOff || state.cameraPausedBg || state.cameraAutoPausedNet);
                    if (els.vPipOff) els.vPipOff.classList.toggle('show', !!pipOff);
                }

                if (els.vNetPill) {
                    var pillTxt = '';
                    if (state.cameraAutoPausedNet) pillTxt = tr('call.videoPausedWeakNet');
                    else if (state.cameraPausedBg) pillTxt = tr('call.cameraPausedBg');
                    els.vNetPill.textContent = pillTxt;
                    els.vNetPill.classList.toggle('show', !!pillTxt);
                }
            }
        }

        // Volume & Noise Reduction state
        els.volSlider.value = String(state.callVolume);
        els.volVal.textContent = String(state.callVolume) + '%';
        els.noiseBtn.classList.toggle('active', !!state.noiseSuppression);

        // Status text & timer
        els.status.className = 'sc-call-status';
        if (state.phase === 'outgoing') {
            els.status.textContent = state.peerRinging ? tr('call.ringing') : tr('call.calling');
        } else if (state.phase === 'incoming') {
            els.status.textContent = isVid ? tr('call.incomingVideo') : tr('call.incoming');
        } else if (state.phase === 'connecting') {
            els.status.textContent = tr('call.connecting');
        } else if (state.phase === 'reconnecting') {
            els.status.textContent = tr('call.reconnecting');
            els.status.classList.add('reconnecting');
        } else if (state.phase === 'connected') {
            els.status.textContent = isVid ? tr('call.videoCallTitle') : tr('call.title');
        }

        var showTimer = (state.phase === 'connected' || state.phase === 'reconnecting') && state.connectedAt > 0;
        els.timer.classList.toggle('show', showTimer && !isVid);
        if (els.topVideoTimer) {
            els.topVideoTimer.style.display = (showTimer && isVid) ? 'inline' : 'none';
            if (showTimer && isVid) els.topVideoTimer.textContent = ' • ' + fmtTimer(state.durationSec);
        }
        if (showTimer) els.timer.textContent = fmtTimer(state.durationSec);

        // Hide audio center card during connected video call
        if (els.center) {
            els.center.style.display = (isVid && !isEnding && (state.phase === 'connected' || (state.phase === 'incoming' && state.incomingPreviewOn) || state.phase === 'outgoing'))
                ? (state.phase === 'outgoing' ? 'flex' : 'none')
                : 'flex';
            els.center.classList.toggle('compact-outgoing-video', isVid && state.phase === 'outgoing');
        }

        els.connectedFlash.classList.toggle('show', !!state.showConnectedFlash && !isVid);
        els.selfMutedBadge.classList.toggle('show', !!state.muted && !isIn && !isEnding);
        els.peerMutedBadge.textContent = tr('call.peerMuted', { name: pName });
        els.peerMutedBadge.classList.toggle('show', !!state.peerMuted && state.phase === 'connected');

        els.summaryCard.classList.toggle('show', isEnding && !!state.endedSummaryText);
        if (isEnding && state.endedSummaryText) {
            els.summaryCard.textContent = state.endedSummaryText;
        }

        var showWeak = state.phase === 'connected' && state.quality === 'poor';
        els.weakBanner.classList.toggle('show', showWeak);
        if (showWeak) {
            els.weakText.textContent = tr('call.weakBanner') + (state.weakReason ? (' (' + state.weakReason + ')') : '');
        }

        els.qualityMeter.className = 'sc-call-quality ' + (state.quality || 'good');
        els.qualityMeter.style.opacity = (state.phase === 'connected' || state.phase === 'reconnecting') ? '1' : '0.45';
        els.qualityMeter.title = state.quality === 'poor'
            ? tr('call.qualityPoor')
            : (state.quality === 'fair' ? tr('call.qualityFair') : tr('call.qualityGood'));

        if (showMini) {
            var timeStr = fmtTimer(state.durationSec);
            if (state.phase === 'reconnecting') {
                els.miniText.textContent = tr('call.bannerReconnecting', { name: pName });
            } else if (state.phase === 'incoming') {
                els.miniText.textContent = tr('call.bannerIncoming', { name: pName });
            } else if (state.phase === 'outgoing' || state.phase === 'connecting') {
                els.miniText.textContent = tr('call.bannerRinging', { name: pName });
            } else {
                els.miniText.textContent = isVid
                    ? tr('call.bannerRunningVideo', { name: pName, time: timeStr })
                    : tr('call.bannerRunning', { name: pName, time: timeStr });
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
                '<span>WebRTC ' + (isVideoCall() ? 'Video' : 'Audio') + '</span>' +
                '<span class="sc-call-debug-pill">' + escapeHtml(String(d.iceSource || '-').toUpperCase()) + (d.usingRelay ? ' • RELAY' : '') + '</span>' +
            '</div>' +
            '<div class="sc-call-debug-row"><b>Phase:</b> ' + escapeHtml(state.phase) + ' | <b>Policy:</b> ' + escapeHtml(d.icePolicy || 'all') + ' | <b>VBitrate:</b> ' + (d.videoBitrateKbps || 0) + 'kbps</div>' +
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
        closeFilterDrawer();
        closeInCallChat();
        renderUi();
        els.status.textContent = text;
        els.status.className = 'sc-call-status' + (isError ? ' error' : '');
        els.timer.classList.remove('show');
        els.incomingBtns.style.display = 'none';
        els.activeBtns.style.display = 'none';
        if (els.vDock) els.vDock.style.display = 'none';
        els.auxRow.style.display = 'none';
    }

    function minimize() {
        if (!isActivePhase()) return;
        closeCallSheet();
        closeFilterDrawer();
        closeInCallChat();
        state.minimized = true;
        renderUi();
    }

    function expand() {
        if (!isActivePhase()) return;
        state.minimized = false;
        renderUi();
        if (isVideoCall()) resetControlsAutoHide();
    }

    // =========================================================================
    // Live Filter Bottom Drawer UI
    // =========================================================================
    function toggleFilterDrawer() {
        if (state.filterSheetOpen) closeFilterDrawer();
        else openFilterDrawer();
    }

    function openFilterDrawer() {
        if (!ensureDom() || !getFilters()) return;
        closeInCallChat();
        closeCallSheet();
        state.filterSheetOpen = true;
        state.controlsHidden = false;
        if (state.controlsAutoHideTimer) { clearTimeout(state.controlsAutoHideTimer); state.controlsAutoHideTimer = null; }
        els.filterDrawer.classList.add('open');
        els.filterDrawer.setAttribute('aria-hidden', 'false');
        renderFilterDrawer();
        renderUi();
    }

    function closeFilterDrawer() {
        state.filterSheetOpen = false;
        var vf = getFilters();
        if (vf) vf.stopThumbPreviews();
        if (els.filterDrawer) {
            els.filterDrawer.classList.remove('open');
            els.filterDrawer.setAttribute('aria-hidden', 'true');
        }
        if (isVideoCall()) resetControlsAutoHide();
    }

    function renderFilterDrawer() {
        var vf = getFilters();
        if (!vf || !els.filterDrawer) return;
        var st = vf.getState();
        var langBn = (!I18n || typeof I18n.getLang !== 'function' || I18n.getLang() !== 'en');

        var cats = [
            { id: 'favs', label: tr('callFilters.catFavs') },
            { id: 'beauty', label: tr('callFilters.catBeauty') },
            { id: 'color', label: tr('callFilters.catColor') },
            { id: 'vintage', label: tr('callFilters.catVintage') },
            { id: 'bw', label: tr('callFilters.catBw') },
            { id: 'background', label: tr('callFilters.catBg') },
            { id: 'adjust', label: tr('callFilters.catAdjust') }
        ];
        if (!st.canBackground) {
            // Still show Background tab with informative notice if tapped, or mark limited badge
        }

        els.filterCats.innerHTML = '';
        cats.forEach(function (c) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'sc-vcall-cat-pill' + (state.filterCategory === c.id ? ' active' : '');
            b.textContent = c.label;
            b.addEventListener('click', function () {
                Core.haptic('tap');
                state.filterCategory = c.id;
                renderFilterDrawer();
            });
            els.filterCats.appendChild(b);
        });

        els.filterStrip.innerHTML = '';
        els.filterSliders.innerHTML = '';
        vf.stopThumbPreviews();

        if (state.filterCategory === 'adjust') {
            els.filterStrip.style.display = 'none';
            var sliders = [
                { key: 'brightness', label: tr('callFilters.brightness') },
                { key: 'contrast', label: tr('callFilters.contrast') },
                { key: 'warmth', label: tr('callFilters.warmth') },
                { key: 'saturation', label: tr('callFilters.saturation') }
            ];
            sliders.forEach(function (sl) {
                var row = document.createElement('div');
                row.className = 'sc-vcall-adj-row';
                row.innerHTML =
                    '<span class="sc-vcall-adj-lbl">' + escapeHtml(sl.label) + '</span>' +
                    '<input type="range" class="sc-vcall-adj-range" min="-50" max="50" value="' + (st.adj[sl.key] || 0) + '">' +
                    '<span class="sc-vcall-adj-val">' + (st.adj[sl.key] || 0) + '</span>';
                var inp = row.querySelector('input');
                var valEl = row.querySelector('.sc-vcall-adj-val');
                inp.addEventListener('input', function () {
                    var v = parseInt(inp.value, 10) || 0;
                    valEl.textContent = String(v);
                    vf.setAdjustment(sl.key, v);
                    renderUi();
                });
                els.filterSliders.appendChild(row);
            });
            var footRow = document.createElement('div');
            footRow.className = 'sc-vcall-adj-foot';
            footRow.innerHTML =
                '<label class="sc-vcall-auto-chk"><input type="checkbox" ' + (st.autoApply ? 'checked' : '') + '><span>' + escapeHtml(tr('callFilters.autoApply')) + '</span></label>' +
                '<button type="button" class="sc-vcall-reset-btn">' + escapeHtml(tr('callFilters.reset')) + '</button>';
            footRow.querySelector('input').addEventListener('change', function (e) {
                vf.setAutoApply(e.target.checked);
            });
            footRow.querySelector('.sc-vcall-reset-btn').addEventListener('click', function () {
                Core.haptic('tap');
                vf.resetAll();
                renderFilterDrawer();
                renderUi();
            });
            els.filterSliders.appendChild(footRow);
            return;
        }

        els.filterStrip.style.display = 'flex';
        var list = [vf.FILTER_MAP.none];
        vf.FILTERS.forEach(function (f) {
            if (f.id === 'none') return;
            if (state.filterCategory === 'favs') {
                if (st.favorites.indexOf(f.id) !== -1) list.push(f);
            } else if (f.cat === state.filterCategory) {
                list.push(f);
            }
        });

        var thumbTargets = {};
        if (state.filterCategory === 'favs' && list.length === 1) {
            var hint = document.createElement('div');
            hint.className = 'sc-vcall-empty-favs';
            hint.textContent = tr('callFilters.noFavs');
            els.filterStrip.appendChild(hint);
        }

        if (state.filterCategory === 'background' && !st.canBackground) {
            var bgNotice = document.createElement('div');
            bgNotice.className = 'sc-vcall-bg-notice';
            bgNotice.textContent = tr('callFilters.bgLimited');
            els.filterSliders.appendChild(bgNotice);
        }

        list.forEach(function (f) {
            var item = document.createElement('div');
            item.className = 'sc-vcall-fitem' + (st.filterId === f.id ? ' active' : '');
            var c = document.createElement('canvas');
            c.width = 64;
            c.height = 64;
            c.className = 'sc-vcall-fthumb';
            thumbTargets[f.id] = c;

            var lbl = document.createElement('div');
            lbl.className = 'sc-vcall-flbl';
            lbl.textContent = langBn ? f.bn : f.en;

            item.appendChild(c);
            if (f.id !== 'none') {
                var favBtn = document.createElement('button');
                favBtn.type = 'button';
                var isFav = st.favorites.indexOf(f.id) !== -1;
                favBtn.className = 'sc-vcall-ffav' + (isFav ? ' saved' : '');
                favBtn.setAttribute('aria-label', 'Favorite');
                favBtn.textContent = isFav ? '★' : '☆';
                favBtn.addEventListener('click', function (ev) {
                    ev.stopPropagation();
                    Core.haptic('tap');
                    vf.toggleFavorite(f.id);
                    renderFilterDrawer();
                });
                item.appendChild(favBtn);
            }
            item.appendChild(lbl);

            item.addEventListener('click', function () {
                Core.haptic('tap');
                var applied = vf.setFilter(f.id);
                if (applied) {
                    renderFilterDrawer();
                    renderUi();
                }
            });
            els.filterStrip.appendChild(item);
        });

        vf.startThumbPreviews(thumbTargets);

        if (st.filterId !== 'none' && vf.FILTER_MAP[st.filterId] && vf.FILTER_MAP[st.filterId].cat !== 'background') {
            var intRow = document.createElement('div');
            intRow.className = 'sc-vcall-adj-row';
            intRow.innerHTML =
                '<span class="sc-vcall-adj-lbl">' + escapeHtml(tr('callFilters.intensity')) + '</span>' +
                '<input type="range" class="sc-vcall-adj-range" min="0" max="100" value="' + st.intensity + '">' +
                '<span class="sc-vcall-adj-val">' + st.intensity + '%</span>';
            var iInp = intRow.querySelector('input');
            var iVal = intRow.querySelector('.sc-vcall-adj-val');
            iInp.addEventListener('input', function () {
                var v = parseInt(iInp.value, 10) || 0;
                iVal.textContent = v + '%';
                vf.setIntensity(v);
            });
            els.filterSliders.appendChild(intRow);
        }
    }

    // =========================================================================
    // In-Call Quick Chat Drawer (Zero Navigation Required)
    // =========================================================================
    function openInCallChat() {
        if (!ensureDom() || !currentUid || !state.peerUid) return;
        closeFilterDrawer();
        closeCallSheet();
        state.inCallChatOpen = true;
        els.chatTitle.textContent = tr('call.inCallChat') + ' • ' + (state.peerName || '');
        els.chatDrawer.classList.add('open');
        els.chatDrawer.setAttribute('aria-hidden', 'false');

        if (!state.inCallChatUnsub) {
            var cid = chatIdFor(currentUid, state.peerUid);
            state.inCallChatUnsub = db.collection('chatMeta').doc(cid).collection('messages')
                .orderBy('ts', 'desc')
                .limit(20)
                .onSnapshot(function (snap) {
                    var arr = [];
                    snap.forEach(function (d) {
                        var m = d.data() || {};
                        if (!m.deleted) arr.push(m);
                    });
                    arr.reverse();
                    state.inCallChatMsgs = arr;
                    renderInCallChat();
                }, function () {});
        } else {
            renderInCallChat();
        }
    }

    function closeInCallChat() {
        state.inCallChatOpen = false;
        if (els.chatDrawer) {
            els.chatDrawer.classList.remove('open');
            els.chatDrawer.setAttribute('aria-hidden', 'true');
        }
        if (isVideoCall()) resetControlsAutoHide();
    }

    function detachInCallChat() {
        closeInCallChat();
        if (state.inCallChatUnsub) {
            state.inCallChatUnsub();
            state.inCallChatUnsub = null;
        }
        state.inCallChatMsgs = [];
    }

    function renderInCallChat() {
        if (!els.chatList) return;
        els.chatList.innerHTML = '';
        state.inCallChatMsgs.forEach(function (m) {
            var row = document.createElement('div');
            var me = m.from === currentUid;
            row.className = 'sc-vcall-chat-msg' + (me ? ' me' : '');
            var txt = m.text || (m.type === 'image' ? '📷 Photo' : (m.type === 'audio' ? '🎤 Voice' : (m.type === 'call' ? '📞 Call' : '...')));
            row.textContent = txt;
            els.chatList.appendChild(row);
        });
        els.chatList.scrollTop = els.chatList.scrollHeight;
    }

    function sendInCallChatMessage() {
        if (!currentUid || !state.peerUid || !els.chatInput) return;
        var text = String(els.chatInput.value || '').trim();
        if (!text) return;
        els.chatInput.value = '';
        var cid = chatIdFor(currentUid, state.peerUid);
        var parts = currentUid < state.peerUid ? [currentUid, state.peerUid] : [state.peerUid, currentUid];
        var batch = db.batch();
        var msgRef = db.collection('chatMeta').doc(cid).collection('messages').doc();
        var metaRef = db.collection('chatMeta').doc(cid);
        batch.set(msgRef, {
            from: currentUid,
            to: state.peerUid,
            text: text,
            ts: FV.serverTimestamp()
        });
        var metaData = {
            participants: parts,
            lastMessage: text.length > 60 ? text.slice(0, 57) + '…' : text,
            lastTs: FV.serverTimestamp(),
            lastFrom: currentUid,
            unread: FV.arrayUnion(state.peerUid)
        };
        metaData['unreadCount.' + state.peerUid] = FV.increment(1);
        batch.set(metaRef, metaData, { merge: true });
        batch.commit().catch(function () {});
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
    // Speaking Halo Visualizer + Adaptive Bitrate Stats Monitor + WakeLock
    // =========================================================================
    function startSpeakingAnalyser(remoteStream) {
        stopSpeakingAnalyser();
        if (isVideoCall()) return;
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
                if (state.phase !== 'connected' || isVideoCall()) return;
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

    function applyAdaptiveVideoBitrate(quality, isRelay) {
        if (!state.pc || !isVideoCall()) return;
        try {
            var senders = state.pc.getSenders ? state.pc.getSenders() : [];
            var vSender = null;
            for (var i = 0; i < senders.length; i++) {
                if (senders[i].track && senders[i].track.kind === 'video') {
                    vSender = senders[i];
                    break;
                }
            }
            if (!vSender || typeof vSender.getParameters !== 'function' || typeof vSender.setParameters !== 'function') return;

            var params = vSender.getParameters();
            if (!params || !params.encodings || !params.encodings.length) {
                params = { encodings: [{}] };
            }
            var maxBps = 950000;
            var maxFps = 30;
            var scaleDown = 1.0;

            if (state.videoQualityMode === 'low') {
                maxBps = 250000;
                maxFps = 18;
                scaleDown = 1.6;
            } else if (isRelay || state.relaySwitched) {
                maxBps = quality === 'poor' ? 260000 : 440000;
                maxFps = 24;
                scaleDown = quality === 'poor' ? 1.5 : 1.25;
            } else if (quality === 'poor') {
                maxBps = 320000;
                maxFps = 18;
                scaleDown = 1.6;
            } else if (quality === 'fair') {
                maxBps = 620000;
                maxFps = 24;
                scaleDown = 1.2;
            } else {
                maxBps = 1150000;
                maxFps = 30;
                scaleDown = 1.0;
            }

            params.encodings[0].maxBitrate = maxBps;
            params.encodings[0].maxFramerate = maxFps;
            params.encodings[0].scaleResolutionDownBy = scaleDown;
            vSender.setParameters(params).catch(function () {});
            if (state.diag) state.diag.videoBitrateKbps = Math.round(maxBps / 1000);
        } catch (e) {}
    }

    function startStatsMonitor() {
        if (state.statsInterval) clearInterval(state.statsInterval);
        state.statsInterval = setInterval(function () {
            if (!state.pc || state.phase !== 'connected') return;
            state.pc.getStats(null).then(function (stats) {
                var rttMs = 0;
                var lossPct = 0;
                var jitterMs = 0;
                var isRelay = false;
                var pairLocalId = '';
                var pairRemoteId = '';

                stats.forEach(function (rep) {
                    if (rep.type === 'candidate-pair' && rep.state === 'succeeded' && (rep.nominated || !pairLocalId)) {
                        if (typeof rep.currentRoundTripTime === 'number') {
                            rttMs = Math.round(rep.currentRoundTripTime * 1000);
                        }
                        pairLocalId = rep.localCandidateId || '';
                        pairRemoteId = rep.remoteCandidateId || '';
                    }
                    if (rep.type === 'inbound-rtp' && rep.kind === 'audio' && rep.packetsReceived > 10) {
                        var total = rep.packetsReceived + (rep.packetsLost || 0);
                        if (total > 0) lossPct = ((rep.packetsLost || 0) / total) * 100;
                        if (typeof rep.jitter === 'number') {
                            jitterMs = Math.round(rep.jitter * 1000);
                        }
                    }
                });

                if (pairLocalId && stats.get(pairLocalId) && stats.get(pairLocalId).candidateType === 'relay') isRelay = true;
                if (pairRemoteId && stats.get(pairRemoteId) && stats.get(pairRemoteId).candidateType === 'relay') isRelay = true;

                state.isRelayActive = isRelay;
                if (state.diag) state.diag.usingRelay = isRelay;

                var q = 'good';
                var reason = '';
                if (rttMs > 380 || lossPct > 5 || jitterMs > 45) {
                    q = 'poor';
                    reason = rttMs > 380 ? (rttMs + 'ms') : (lossPct > 5 ? (lossPct.toFixed(0) + '% loss') : (jitterMs + 'ms jitter'));
                } else if (rttMs > 180 || lossPct > 1.8 || jitterMs > 25) {
                    q = 'fair';
                }

                // Extreme packet loss auto-pause / restore for video calls
                if (isVideoCall()) {
                    if (lossPct > 14 || rttMs > 900) {
                        state.badVideoTicks++;
                        state.goodVideoTicks = 0;
                        if (state.badVideoTicks >= 3 && !state.cameraAutoPausedNet && !state.cameraOff && !state.cameraPausedBg) {
                            state.cameraAutoPausedNet = true;
                            applyEffectiveCameraState();
                        }
                    } else if (lossPct < 5 && rttMs < 400) {
                        state.goodVideoTicks++;
                        state.badVideoTicks = 0;
                        if (state.cameraAutoPausedNet && state.goodVideoTicks >= 2) {
                            state.cameraAutoPausedNet = false;
                            applyEffectiveCameraState();
                        }
                    }
                    applyAdaptiveVideoBitrate(q, isRelay);
                }

                if (q !== state.quality || reason !== state.weakReason) {
                    state.quality = q;
                    state.weakReason = reason;
                    renderUi();
                } else if (state.diag && state.diag.open) {
                    renderDebugPanel();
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

    // =========================================================================
    // Media Acquisition (Audio + Video + Fallback) & Filter Pipeline Binding
    // =========================================================================
    function buildAudioConstraints() {
        return {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1
        };
    }

    function buildVideoConstraints(facing) {
        return {
            facingMode: facing || state.facingMode || 'user',
            width: { ideal: 640, max: 1280 },
            height: { ideal: 480, max: 720 },
            frameRate: { ideal: 24, max: 30 }
        };
    }

    function requestMicStream(withVideo, facing) {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            return Promise.reject({ name: 'NotSupportedError' });
        }
        return navigator.mediaDevices.getUserMedia({
            audio: buildAudioConstraints(),
            video: withVideo ? buildVideoConstraints(facing) : false
        });
    }

    function replaceOutgoingVideoTrack(newTrack) {
        if (!state.pc || !newTrack) return;
        try {
            var senders = state.pc.getSenders ? state.pc.getSenders() : [];
            var replaced = false;
            for (var i = 0; i < senders.length; i++) {
                if (senders[i].track && senders[i].track.kind === 'video') {
                    senders[i].replaceTrack(newTrack).catch(function () {});
                    replaced = true;
                    break;
                }
            }
            if (!replaced && isVideoCall()) {
                state.pc.addTrack(newTrack, state.localStream || new MediaStream([newTrack]));
            }
        } catch (e) {}
        bindVideoElements();
    }

    function attachFiltersToStream(stream) {
        var vf = getFilters();
        if (!vf || !stream || !stream.getVideoTracks().length) return;
        vf.attachStream(
            stream,
            state.facingMode,
            function (nextTrack) {
                replaceOutgoingVideoTrack(nextTrack);
                applyEffectiveCameraState();
            },
            function (noticeKey) {
                if (noticeKey === 'bgLimited' || noticeKey === 'bgSlowFallback') {
                    Core.showToast(tr('callFilters.bgLimited'), 'info');
                }
                renderUi();
            }
        );
    }

    function applyEffectiveCameraState() {
        var off = !!state.cameraOff || !!state.cameraPausedBg || !!state.cameraAutoPausedNet;
        var vf = getFilters();
        if (state.localStream) {
            state.localStream.getVideoTracks().forEach(function (t) {
                t.enabled = !off;
            });
        }
        if (vf) {
            if (off) vf.pause();
            else vf.resume();
            var actT = vf.getActiveVideoTrack();
            if (actT) actT.enabled = !off;
        }
        if (state.callId && currentUid && isVideoCall()) {
            var patch = {};
            patch['cameraOff.' + currentUid] = state.cameraOff ? 'off' : ((state.cameraPausedBg || state.cameraAutoPausedNet) ? 'paused' : 'on');
            db.collection('calls').doc(state.callId).update(patch).catch(function () {});
        }
        renderUi();
    }

    function toggleCameraOff() {
        if (!isActivePhase() || !isVideoCall()) return;
        state.cameraOff = !state.cameraOff;
        state.cameraPausedBg = false;
        applyEffectiveCameraState();
    }

    function flipCamera() {
        if (!isActivePhase() || !isVideoCall() || !state.localStream) return;
        var nextFacing = state.facingMode === 'user' ? 'environment' : 'user';
        navigator.mediaDevices.getUserMedia({
            audio: false,
            video: buildVideoConstraints(nextFacing)
        }).then(function (newCamStream) {
            var newTrack = newCamStream.getVideoTracks()[0];
            if (!newTrack) {
                stopStream(newCamStream);
                return;
            }
            var oldTracks = state.localStream.getVideoTracks();
            oldTracks.forEach(function (ot) {
                try { state.localStream.removeTrack(ot); } catch (e) {}
                try { ot.stop(); } catch (e) {}
            });
            state.localStream.addTrack(newTrack);
            state.facingMode = nextFacing;
            newTrack.enabled = !(state.cameraOff || state.cameraPausedBg || state.cameraAutoPausedNet);
            attachFiltersToStream(state.localStream);
            var vf = getFilters();
            var sendTrack = (vf && vf.getActiveVideoTrack()) || newTrack;
            replaceOutgoingVideoTrack(sendTrack);
            bindVideoElements();
        }).catch(function () {
            Core.showToast(tr('call.flipCameraErr'), 'error');
        });
    }

    function toggleIncomingCameraPreview() {
        if (state.phase !== 'incoming' || !isVideoCall()) return;
        state.incomingPreviewOn = !state.incomingPreviewOn;
        if (state.incomingPreviewOn) {
            if (!state.localStream) {
                requestMicStream(true, state.facingMode).then(function (stream) {
                    if (state.phase !== 'incoming') {
                        stopStream(stream);
                        return;
                    }
                    state.localStream = stream;
                    attachFiltersToStream(stream);
                    renderUi();
                }).catch(function () {
                    state.incomingPreviewOn = false;
                    Core.showToast(tr('call.cameraDeniedShort'), 'error');
                    renderUi();
                });
            } else {
                renderUi();
            }
        } else {
            renderUi();
        }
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
            var stream = state.remoteStream || (e.streams && e.streams[0]) || new MediaStream();
            if (e.track && stream.getTracks().indexOf(e.track) === -1) {
                stream.addTrack(e.track);
            }
            state.remoteStream = stream;

            if (els.remoteAudio) {
                var aTracks = stream.getAudioTracks();
                if (aTracks.length) {
                    var audioOnly = new MediaStream(aTracks);
                    els.remoteAudio.srcObject = audioOnly;
                    els.remoteAudio.play().catch(function () {});
                }
            }
            if (e.track && e.track.kind === 'video') {
                bindVideoElements();
                renderUi();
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
            if (isVideoCall()) resetControlsAutoHide();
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

    function addLocalTracksToPc(pc, localStream) {
        if (!pc || !localStream) return;
        localStream.getAudioTracks().forEach(function (t) { pc.addTrack(t, localStream); });
        if (isVideoCall()) {
            var vf = getFilters();
            var vt = (vf && vf.getActiveVideoTrack()) || localStream.getVideoTracks()[0];
            if (vt) pc.addTrack(vt, localStream);
        }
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
        addLocalTracksToPc(pc, state.localStream);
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
            pc.createOffer({ iceRestart: true, offerToReceiveAudio: true, offerToReceiveVideo: isVideoCall() }).then(function (offer) {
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

    // =========================================================================
    // Audio -> Video Mid-Call Upgrade & Perfect Negotiation
    // =========================================================================
    function requestUpgradeToVideo() {
        if (!isActivePhase() || state.phase !== 'connected' || isVideoCall() || !state.callId) return;
        db.collection('calls').doc(state.callId).update({
            upgradeRequest: {
                from: currentUid,
                at: Date.now(),
                state: 'pending'
            }
        }).then(function () {
            Core.showToast(tr('call.upgradeRequested'), 'info');
        }).catch(function () {});
    }

    function handleIncomingUpgradeRequest(req) {
        if (!req || req.from === currentUid || req.state !== 'pending') return;
        if (!req.at || req.at <= state.lastUpgradeAt || state.upgradePromptOpen) return;
        state.lastUpgradeAt = req.at;
        state.upgradePromptOpen = true;
        var pName = state.peerName || tr('app.friendFallback');
        showModalDialog({
            title: tr('call.videoCallTitle'),
            msg: tr('call.upgradeAsk', { name: pName }),
            cancelText: tr('call.decline'),
            okText: tr('call.upgradeAccept'),
            primaryBlue: true,
            onCancel: function () {
                state.upgradePromptOpen = false;
                if (state.callId) {
                    db.collection('calls').doc(state.callId).update({
                        'upgradeRequest.state': 'declined'
                    }).catch(function () {});
                }
            },
            onConfirm: function () {
                state.upgradePromptOpen = false;
                performAudioToVideoUpgrade(false);
            }
        });
    }

    function performAudioToVideoUpgrade(isRequester) {
        var callId = state.callId;
        if (!callId || !state.pc || !isActivePhase()) return;
        navigator.mediaDevices.getUserMedia({
            audio: false,
            video: buildVideoConstraints(state.facingMode)
        }).then(function (camStream) {
            if (state.callId !== callId || !state.pc) {
                stopStream(camStream);
                return;
            }
            var rawTrack = camStream.getVideoTracks()[0];
            if (!rawTrack) return;
            state.callType = 'video';
            state.cameraOff = false;
            if (!state.localStream) state.localStream = new MediaStream();
            state.localStream.addTrack(rawTrack);
            attachFiltersToStream(state.localStream);
            var vf = getFilters();
            var sendTrack = (vf && vf.getActiveVideoTrack()) || rawTrack;
            state.pc.addTrack(sendTrack, state.localStream);

            activateNativeCallSession();
            renderUi();

            if (!isRequester) {
                return db.collection('calls').doc(callId).update({
                    type: 'video',
                    'upgradeRequest.state': 'accepted'
                }).then(function () {
                    return sendRenegotiationOffer(callId);
                });
            } else {
                return sendRenegotiationOffer(callId);
            }
        }).catch(function () {
            Core.showToast(tr('call.cameraDeniedShort'), 'error');
            if (!isRequester && state.callId) {
                db.collection('calls').doc(state.callId).update({
                    'upgradeRequest.state': 'declined'
                }).catch(function () {});
            }
        });
    }

    function sendRenegotiationOffer(callId) {
        if (!state.pc || state.callId !== callId || state.makingOffer) return Promise.resolve();
        state.makingOffer = true;
        state.renegSeq = (state.renegSeq || 0) + 1;
        var seq = state.renegSeq;
        return state.pc.createOffer().then(function (offer) {
            return state.pc.setLocalDescription(offer).then(function () { return offer; });
        }).then(function (offer) {
            if (state.callId !== callId) return;
            return db.collection('calls').doc(callId).update({
                renegOffer: { type: offer.type, sdp: offer.sdp, from: currentUid, seq: seq }
            });
        }).catch(function () {}).finally(function () {
            state.makingOffer = false;
        });
    }

    function handleRenegotiationSignaling(callId, data) {
        if (!state.pc || state.callId !== callId || !isActivePhase()) return;
        var polite = (state.role === 'callee');

        if (data.renegOffer && data.renegOffer.from && data.renegOffer.from !== currentUid && (data.renegOffer.seq || 0) > state.lastAppliedRenegOfferSeq) {
            state.lastAppliedRenegOfferSeq = data.renegOffer.seq || 0;
            var offerCollision = state.makingOffer || state.pc.signalingState !== 'stable';
            state.ignoreOffer = !polite && offerCollision;
            if (state.ignoreOffer) return;

            var prep = Promise.resolve();
            if (offerCollision) {
                prep = Promise.all([
                    state.pc.setLocalDescription({ type: 'rollback' }),
                    state.pc.setRemoteDescription(new RTCSessionDescription({ type: data.renegOffer.type, sdp: data.renegOffer.sdp }))
                ]);
            } else {
                prep = state.pc.setRemoteDescription(new RTCSessionDescription({ type: data.renegOffer.type, sdp: data.renegOffer.sdp }));
            }
            prep.then(function () {
                flushPendingCandidates();
                return state.pc.createAnswer();
            }).then(function (answer) {
                return state.pc.setLocalDescription(answer).then(function () { return answer; });
            }).then(function (answer) {
                if (state.callId !== callId) return;
                return db.collection('calls').doc(callId).update({
                    renegAnswer: { type: answer.type, sdp: answer.sdp, from: currentUid, seq: data.renegOffer.seq || 1 }
                });
            }).catch(function () {});
        }

        if (data.renegAnswer && data.renegAnswer.from && data.renegAnswer.from !== currentUid && (data.renegAnswer.seq || 0) > state.lastAppliedRenegAnswerSeq) {
            state.lastAppliedRenegAnswerSeq = data.renegAnswer.seq || 0;
            state.pc.setRemoteDescription(new RTCSessionDescription({ type: data.renegAnswer.type, sdp: data.renegAnswer.sdp })).then(function () {
                flushPendingCandidates();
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
    // Outgoing Call (Audio or Video Caller)
    // =========================================================================
    function isCellularConnection() {
        try {
            var c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
            if (!c) return false;
            if (c.type) return c.type === 'cellular';
            return !!(c.effectiveType && (c.effectiveType === '2g' || c.effectiveType === '3g' || c.effectiveType === '4g'));
        } catch (e) {
            return false;
        }
    }

    function checkMobileDataWarning(callType, proceedFn) {
        if (callType !== 'video') {
            proceedFn();
            return;
        }
        try {
            if (localStorage.getItem(DATA_WARN_KEY) === '1' || !isCellularConnection()) {
                proceedFn();
                return;
            }
        } catch (e) {
            proceedFn();
            return;
        }
        showModalDialog({
            title: tr('call.mobileDataNoteTitle'),
            msg: tr('call.mobileDataNoteBody'),
            checkboxText: tr('call.dontShowAgain'),
            cancelText: tr('app.cancel'),
            okText: tr('call.continueVideo'),
            primaryBlue: true,
            onConfirm: function (dontShow) {
                if (dontShow) {
                    try { localStorage.setItem(DATA_WARN_KEY, '1'); } catch (e) {}
                }
                proceedFn();
            }
        });
    }

    function startCall(peerUid, peerProfile, opts) {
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

        var wantType = (opts && opts.type === 'video') || opts === 'video' ? 'video' : 'audio';

        var cid = chatIdFor(currentUid, peerUid);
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

            checkMobileDataWarning(wantType, function () {
                beginOutgoingSession(peerUid, peerProfile, wantType);
            });
        });
    }

    function startVideoCall(peerUid, peerProfile) {
        startCall(peerUid, peerProfile, { type: 'video' });
    }

    function beginOutgoingSession(peerUid, peerProfile, callType) {
        var fp = peerProfile || UserCache.peek(peerUid) || {};
        var callRef = db.collection('calls').doc();
        var callId = callRef.id;
        var resolvedType = callType === 'video' ? 'video' : 'audio';

        resetCallRuntime();
        state.phase = 'outgoing';
        state.callType = resolvedType;
        state.callId = callId;
        state.role = 'caller';
        state.peerUid = peerUid;
        state.peerName = fp.name || fp.username || tr('app.friendFallback');
        state.peerPhoto = fp.photoData || '';
        state.peerRinging = false;
        state.minimized = false;
        if (resolvedType === 'video') {
            state.speakerOn = true;
            state.audioDevices.active = 'speaker';
        }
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

        function launchWithMedia(withVideo) {
            state.callType = withVideo ? 'video' : 'audio';
            return Promise.all([requestMicStream(withVideo, state.facingMode), getIceServers()]).then(function (res) {
                if (state.callId !== callId || !isActivePhase()) {
                    stopStream(res[0]);
                    return;
                }
                var localStream = res[0];
                var iceServers = res[1];
                state.localStream = localStream;
                if (withVideo) {
                    attachFiltersToStream(localStream);
                    activateNativeCallSession();
                    renderUi();
                }

                var pc = createPeerConnection(iceServers, callId, 'caller');
                state.pc = pc;
                addLocalTracksToPc(pc, localStream);

                return pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: withVideo }).then(function (offer) {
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
                        type: withVideo ? 'video' : 'audio',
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
                                callType: withVideo ? 'video' : 'audio',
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
            });
        }

        launchWithMedia(resolvedType === 'video').catch(function (err) {
            if (resolvedType === 'video') {
                // Offer clean fallback to audio-only when camera denied/missing
                showModalDialog({
                    title: tr('call.cameraDeniedTitle'),
                    msg: tr('call.cameraDeniedMsg'),
                    cancelText: tr('app.cancel'),
                    okText: tr('call.continueAudioOnly'),
                    primaryBlue: true,
                    onCancel: function () {
                        forceCloseCleanup();
                    },
                    onConfirm: function () {
                        launchWithMedia(false).catch(function (err2) {
                            Core.showToast(resolveMediaErrorMsg(err2), 'error');
                            forceCloseCleanup();
                        });
                    }
                });
                return;
            }
            Core.showToast(resolveMediaErrorMsg(err), 'error');
            forceCloseCleanup();
        });
    }

    function resolveMediaErrorMsg(err) {
        if (err && (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError')) {
            return tr('call.noMicErr');
        }
        if (err && err.name === 'NotSupportedError') {
            return tr('call.rtcUnsupportedErr');
        }
        return tr('call.micDeniedErr');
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
        state.callType = data.type === 'video' ? 'video' : 'audio';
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

        state.noAnswerTimer = setTimeout(function () {
            if (state.callId === callId && state.phase === 'incoming') {
                endCallWithStatus('missed', 'missed', tr('call.missed'), false);
            }
        }, UNANSWERED_TIMEOUT_MS + 6000);
    }

    function acceptIncomingCall(answerMode) {
        var callId = state.callId;
        if (!callId || state.phase !== 'incoming') return;
        stopTones();
        if (state.noAnswerTimer) { clearTimeout(state.noAnswerTimer); state.noAnswerTimer = null; }

        var answerWithVideo = isVideoCall() && answerMode !== 'audio';
        if (!answerWithVideo && isVideoCall()) {
            // Callee chose "Answer Audio" on an incoming video call
            state.callType = 'audio';
            state.cameraOff = true;
            if (state.localStream) {
                stopStream(state.localStream);
                state.localStream = null;
            }
        }

        state.phase = 'connecting';
        activateNativeCallSession();
        renderUi();
        startConnectingWatchdog(callId);

        var mediaPromise = (answerWithVideo && state.localStream && state.localStream.getVideoTracks().length)
            ? Promise.resolve(state.localStream)
            : requestMicStream(answerWithVideo, state.facingMode);

        Promise.all([mediaPromise, getIceServers()]).then(function (res) {
            if (state.callId !== callId || !isActivePhase()) {
                if (res[0] !== state.localStream) stopStream(res[0]);
                return;
            }
            var localStream = res[0];
            var iceServers = res[1];
            state.localStream = localStream;
            if (answerWithVideo) attachFiltersToStream(localStream);

            var pc = createPeerConnection(iceServers, callId, 'callee');
            state.pc = pc;
            addLocalTracksToPc(pc, localStream);

            var offerObj = state.offerData;
            if (!offerObj || !offerObj.sdp) {
                return db.collection('calls').doc(callId).get().then(function (snap) {
                    var d = snap.data() || {};
                    return finishCalleeAnswer(callId, pc, d.offer, answerWithVideo);
                });
            }
            return finishCalleeAnswer(callId, pc, offerObj, answerWithVideo);
        }).catch(function (err) {
            if (answerWithVideo) {
                // Retry audio-only if camera failed on accept
                state.callType = 'audio';
                requestMicStream(false).then(function (aStream) {
                    if (state.callId !== callId || !isActivePhase()) {
                        stopStream(aStream);
                        return;
                    }
                    state.localStream = aStream;
                    return getIceServers().then(function (iceServers) {
                        var pc = createPeerConnection(iceServers, callId, 'callee');
                        state.pc = pc;
                        addLocalTracksToPc(pc, aStream);
                        return finishCalleeAnswer(callId, pc, state.offerData, false);
                    });
                }).catch(function (err2) {
                    Core.showToast(resolveMediaErrorMsg(err2), 'error');
                    declineIncomingCall();
                });
                return;
            }
            Core.showToast(resolveMediaErrorMsg(err), 'error');
            declineIncomingCall();
        });
    }

    function finishCalleeAnswer(callId, pc, offerObj, answerWithVideo) {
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
            var updateObj = {
                status: 'connected',
                answer: { type: answer.type, sdp: answer.sdp },
                connectedAt: Date.now()
            };
            if (!answerWithVideo && state.callType === 'audio') {
                updateObj['cameraOff.' + currentUid] = 'off';
            }
            return db.collection('calls').doc(callId).update(updateObj);
        });
    }

    function declineIncomingCall() {
        var callId = state.callId;
        if (!callId) return;
        endCallWithStatus('declined', 'declined', tr('call.declined'), false);
    }

    // =========================================================================
    // Firestore Call Doc Listener (Answer, Renegotiation, Camera Sync, Upgrade)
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

            // Remote mute sync
            var nextPeerMuted = !!(data.muted && state.peerUid && data.muted[state.peerUid]);
            if (nextPeerMuted !== state.peerMuted) {
                state.peerMuted = nextPeerMuted;
                renderUi();
            }

            // Remote camera off / paused sync
            var peerCamVal = (data.cameraOff && state.peerUid) ? data.cameraOff[state.peerUid] : null;
            var nextPeerCamOff = (peerCamVal === 'off' || peerCamVal === true);
            var nextPeerCamPaused = (peerCamVal === 'paused');
            if (nextPeerCamOff !== state.peerCameraOff || nextPeerCamPaused !== state.peerCameraPaused) {
                state.peerCameraOff = nextPeerCamOff;
                state.peerCameraPaused = nextPeerCamPaused;
                renderUi();
            }

            // Mid-call Audio -> Video upgrade signaling
            if (data.upgradeRequest) {
                if (data.upgradeRequest.from !== currentUid && data.upgradeRequest.state === 'pending' && state.phase === 'connected') {
                    handleIncomingUpgradeRequest(data.upgradeRequest);
                } else if (data.upgradeRequest.from === currentUid && data.upgradeRequest.state === 'accepted' && !isVideoCall() && data.upgradeRequest.at > state.lastUpgradeAt) {
                    state.lastUpgradeAt = data.upgradeRequest.at;
                    performAudioToVideoUpgrade(true);
                } else if (data.upgradeRequest.from === currentUid && data.upgradeRequest.state === 'declined' && data.upgradeRequest.at > state.lastUpgradeAt) {
                    state.lastUpgradeAt = data.upgradeRequest.at;
                    Core.showToast(tr('call.upgradeDeclined'), 'info');
                }
            }
            if (data.type === 'video' && !isVideoCall() && state.phase === 'connected' && data.renegOffer) {
                state.callType = 'video';
                activateNativeCallSession();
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

            // Mid-call Perfect Negotiation handler
            if (data.renegOffer || data.renegAnswer) {
                handleRenegotiationSignaling(callId, data);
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
        endCallWithStatus('ended', reason || 'hangup', tr('call.ended'), false);
    }

    function endCallWithStatus(targetStatus, endReason, label, isError) {
        if (!state.callId || state.phase === 'ending' || state.phase === 'idle') return;
        var callId = state.callId;
        var role = state.role;
        var peerUid = state.peerUid;
        var callType = state.callType || 'audio';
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
            callType: callType,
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
        var callType = (docData && docData.type === 'video') || state.callType === 'video' ? 'video' : 'audio';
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
            callType: callType,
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

        var isVid = info.callType === 'video';
        var cid = chatIdFor(info.callerId, info.calleeId);
        var msgId = 'call_' + info.callId;
        var msgRef = db.collection('chatMeta').doc(cid).collection('messages').doc(msgId);
        var metaRef = db.collection('chatMeta').doc(cid);

        var writeFn = function () {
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
                    callType: isVid ? 'video' : 'audio',
                    callId: info.callId,
                    callStatus: info.callStatus || 'ended',
                    durationSec: Number(info.durationSec || 0),
                    ts: FV.serverTimestamp()
                }).then(function () {
                    var lastPreview = (info.callStatus === 'missed')
                        ? (isVid ? '📹 মিসড ভিডিও কল' : '📞 মিসড কল')
                        : (isVid ? '📹 ভিডিও কল' : '📞 অডিও কল');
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
            setTimeout(writeFn, 1800);
        }
    }

    // =========================================================================
    // Media Controls & Native Integration
    // =========================================================================
    function activateNativeCallSession() {
        var native = getAndroid();
        if (!native) return;
        try {
            var isVid = isVideoCall();
            if (typeof native.setCallMode === 'function') native.setCallMode(isVid ? 'video' : 'audio');
            if (typeof native.setCallAudioMode === 'function') native.setCallAudioMode(true);
            if (typeof native.startCallService === 'function') {
                // Support both 2-arg (withVideo) and 1-arg signature
                try {
                    native.startCallService(state.peerName || '', isVid);
                } catch (e) {
                    native.startCallService(state.peerName || '');
                }
            }
            if (isVid && typeof native.setAudioDevice === 'function') {
                // In video calls default to speaker unless Bluetooth or wired headset is connected
                var devsJson = typeof native.getAudioDevices === 'function' ? native.getAudioDevices() : '{}';
                var parsed = JSON.parse(devsJson || '{}');
                var act = parsed.active || 'earpiece';
                if (act === 'earpiece' && Array.isArray(parsed.devices) && parsed.devices.indexOf('speaker') !== -1) {
                    native.setAudioDevice('speaker');
                }
            }
            if (typeof native.getAudioDevices === 'function') {
                var parsed2 = JSON.parse(native.getAudioDevices() || '{}');
                if (parsed2 && Array.isArray(parsed2.devices)) {
                    state.audioDevices = parsed2;
                    state.speakerOn = parsed2.active === 'speaker';
                }
            }
            if (typeof native.getCallVolume === 'function') {
                var vol = Number(native.getCallVolume());
                if (!isNaN(vol)) state.callVolume = Math.max(0, Math.min(100, Math.round(vol)));
            }
            if (!isVid && typeof native.startProximity === 'function' && ((state.audioDevices && state.audioDevices.active) || 'earpiece') === 'earpiece') {
                native.startProximity();
            } else if (isVid && typeof native.stopProximity === 'function') {
                native.stopProximity();
            }
            if (typeof native.onCallSplashDone === 'function') native.onCallSplashDone();
        } catch (e) {}
    }

    function deactivateNativeCallSession() {
        var native = getAndroid();
        if (!native) return;
        try {
            if (typeof native.setCallMode === 'function') native.setCallMode('idle');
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

    function openVideoMoreSheet() {
        if (!ensureDom()) return;
        state.sheetMode = 'more';
        els.sheetTitle.textContent = tr('call.more');
        els.sheetList.innerHTML = '';

        function addMoreItem(label, rightText, onTap, isActive) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'sc-call-out-option' + (isActive ? ' active' : '');
            btn.innerHTML = '<span class="sc-call-out-left">' + escapeHtml(label) + '</span><span>' + escapeHtml(rightText || '') + '</span>';
            btn.addEventListener('click', function () {
                Core.haptic('tap');
                closeCallSheet();
                onTap();
            });
            els.sheetList.appendChild(btn);
        }

        var native = getAndroid();
        if (native && typeof native.enterPictureInPicture === 'function') {
            addMoreItem(tr('call.pipMode'), '↗', function () {
                try { native.enterPictureInPicture(); } catch (e) {}
            });
        }
        addMoreItem(tr('call.inCallChat'), '💬', function () {
            openInCallChat();
        });
        addMoreItem(tr('call.audioOutput'), getOutputLabel((state.audioDevices && state.audioDevices.active) || 'speaker'), function () {
            openAudioOutputSheet();
        });
        addMoreItem(tr('call.noiseReduction'), state.noiseSuppression ? 'ON' : 'OFF', function () {
            toggleNoiseSuppression();
        }, !!state.noiseSuppression);
        addMoreItem(
            tr('call.videoQuality'),
            state.videoQualityMode === 'low' ? tr('call.qualityLow') : tr('call.qualityAuto'),
            function () {
                state.videoQualityMode = state.videoQualityMode === 'low' ? 'auto' : 'low';
                applyAdaptiveVideoBitrate(state.quality, state.isRelayActive);
                Core.showToast(state.videoQualityMode === 'low' ? tr('call.qualityLow') : tr('call.qualityAuto'), 'info');
            },
            state.videoQualityMode === 'low'
        );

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
                if (!isVideoCall() && type === 'earpiece' && typeof native.startProximity === 'function') {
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
        detachInCallChat();
        clearConnectingTimers();
        clearReconnectTimers();
        if (state.controlsAutoHideTimer) { clearTimeout(state.controlsAutoHideTimer); state.controlsAutoHideTimer = null; }
        if (state.connectedFlashTimer) { clearTimeout(state.connectedFlashTimer); state.connectedFlashTimer = null; }
        if (state.noAnswerTimer) { clearTimeout(state.noAnswerTimer); state.noAnswerTimer = null; }
        if (state.durationInterval) { clearInterval(state.durationInterval); state.durationInterval = null; }
        if (state.statsInterval) { clearInterval(state.statsInterval); state.statsInterval = null; }
        if (state.callUnsub) { state.callUnsub(); state.callUnsub = null; }
        if (state.candUnsub) { state.candUnsub(); state.candUnsub = null; }

        var vf = getFilters();
        if (vf) vf.dispose();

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
        if (els.remoteVideo) {
            try { els.remoteVideo.srcObject = null; } catch (e) {}
        }
        if (els.localVideo) {
            try { els.localVideo.srcObject = null; } catch (e) {}
        }
        if (state.audioCtx) {
            try {
                if (state.audioCtx.state !== 'closed' && typeof state.audioCtx.close === 'function') {
                    state.audioCtx.close().catch(function () {});
                }
            } catch (e) {}
            state.audioCtx = null;
        }
        state.remoteStream = null;
    }

    function resetCallRuntime() {
        if (state.closeTimer) { clearTimeout(state.closeTimer); state.closeTimer = null; }
        stopMediaAndPeer();
        state.phase = 'idle';
        state.callType = 'audio';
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
        state.facingMode = 'user';
        state.cameraOff = false;
        state.cameraPausedBg = false;
        state.cameraAutoPausedNet = false;
        state.peerCameraOff = false;
        state.peerCameraPaused = false;
        state.incomingPreviewOn = false;
        state.swappedViews = false;
        state.controlsHidden = false;
        state.inNativePip = false;
        state.filterSheetOpen = false;
        state.videoQualityMode = 'auto';
        state.isRelayActive = false;
        state.badVideoTicks = 0;
        state.goodVideoTicks = 0;
        state.renegSeq = 0;
        state.lastAppliedRenegOfferSeq = 0;
        state.lastAppliedRenegAnswerSeq = 0;
        state.makingOffer = false;
        state.ignoreOffer = false;
        state.upgradePromptOpen = false;
        state.lastUpgradeAt = 0;
        state.pendingCandidates = [];
        state.seenCandidateIds = {};
        state.diag = createEmptyDiag();
    }

    function forceCloseCleanup() {
        resetCallRuntime();
        closeCallSheet();
        hideModalDialog();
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

    function handleCallDeepLink(callId, action, quickReply, callerUid, callerName, callMode) {
        if (!currentUid) return;
        var key = String(callId || '') + '|' + String(action || '') + '|' + String(quickReply || '') + '|' + String(callerUid || '') + '|' + String(callMode || '');
        if (!key.replace(/\|/g, '') || processedDeepLinks[key]) {
            notifySplashDone();
            return;
        }
        processedDeepLinks[key] = true;

        if (action === 'callback' && callerUid) {
            notifySplashDone();
            startCall(callerUid, callerName ? { name: callerName } : null, { type: callMode === 'video' ? 'video' : 'audio' });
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

        if (isActivePhase() && state.callId === callId) {
            if (action === 'accept' && state.phase === 'incoming') {
                acceptIncomingCall(callMode === 'audio' ? 'audio' : 'video');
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
                    acceptIncomingCall(callMode === 'audio' ? 'audio' : 'video');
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
            var callMode = params.get('mode') || '';
            if (cid || (action === 'callback' && callerUid)) {
                try {
                    if (global.history && typeof global.history.replaceState === 'function') {
                        var cleanUrl = global.location.pathname + (global.location.hash || '');
                        global.history.replaceState(null, '', cleanUrl);
                    }
                } catch (err) {}
                handleCallDeepLink(cid || '', action || 'accept', quickReply, callerUid, callerName, callMode);
            }
        } catch (e) {}
    }

    // =========================================================================
    // Native Android Audio / Volume / Hangup / PiP / Camera Callbacks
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

    global.onNativePipModeChanged = function (isInPip) {
        state.inNativePip = !!isInPip;
        if (state.inNativePip) {
            state.minimized = false;
            closeCallSheet();
            closeFilterDrawer();
            closeInCallChat();
            if (state.cameraPausedBg) {
                state.cameraPausedBg = false;
                applyEffectiveCameraState();
            }
        }
        renderUi();
    };

    global.onNativeAppBackgroundVideo = function (paused) {
        if (!isActivePhase() || !isVideoCall()) return;
        if (paused && !state.inNativePip) {
            if (!state.cameraOff) {
                state.cameraPausedBg = true;
                applyEffectiveCameraState();
            }
        } else if (!paused) {
            if (state.cameraPausedBg) {
                state.cameraPausedBg = false;
                applyEffectiveCameraState();
            }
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
        if (document.hidden) {
            if (isActivePhase() && isVideoCall() && !state.inNativePip && !state.cameraOff) {
                state.cameraPausedBg = true;
                applyEffectiveCameraState();
            }
        } else {
            if (isActivePhase() && state.phase === 'connected' && !state.wakeLock) {
                acquireWakeLock();
            }
            if (isActivePhase() && isVideoCall() && state.cameraPausedBg) {
                state.cameraPausedBg = false;
                applyEffectiveCameraState();
            }
        }
    });

    global.addEventListener('pagehide', function () {
        if (isActivePhase()) {
            endCall('pagehide');
        }
    });

    function installHooks() {
        ensureDom();
        var prevBack = global.handleAndroidBack;
        if (typeof prevBack === 'function' && !prevBack._hamjaCallWrapped) {
            var wrappedBack = function () {
                if (state.inCallChatOpen) {
                    closeInCallChat();
                    return true;
                }
                if (state.filterSheetOpen) {
                    closeFilterDrawer();
                    return true;
                }
                if (els.sheetBg && els.sheetBg.classList.contains('show')) {
                    closeCallSheet();
                    return true;
                }
                if (els.confirmBg && els.confirmBg.classList.contains('show')) {
                    hideModalDialog();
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
        startVideoCall: startVideoCall,
        endCall: endCall,
        minimize: minimize,
        expand: expand,
        isActive: isActivePhase,
        isVideoActive: function () { return isActivePhase() && isVideoCall(); },
        handlePushSignal: handlePushSignal,
        handleDeepLink: handleCallDeepLink,
        onLanguageChanged: refreshLabels
    };
})(window);
