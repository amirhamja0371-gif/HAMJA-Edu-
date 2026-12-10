(function (global) {
    'use strict';

    var Core = global.HamjaCore;
    var I18n = global.HamjaI18n;
    var t = global.t;
    var API = global.HamjaTimerAPI;
    if (!Core || !I18n || !API) return;

    var $ = Core.$;
    var scStore = Core.scStore;
    var escapeHtml = Core.escapeHtml;
    var showToast = Core.showToast;

    var CUSTOM_SUBJ_KEY = 'sc_custom_subjects_v1';
    var SUBJ_COLORS_KEY = 'sc_subject_colors_v1';
    var HIDDEN_SUBJ_KEY = 'sc_hidden_subjects_v1';
    var KEEP_AWAKE_KEY = 'sc_timer_keep_awake_v1';
    var AMBIENT_PREF_KEY = 'sc_timer_ambient_v1';

    var BUILTIN_SUBJECTS = [
        { key: 'Mathematics', color: '#93C5FD' },
        { key: 'Physics', color: '#C4B5FD' },
        { key: 'Chemistry', color: '#FDBA74' },
        { key: 'Biology', color: '#86EFAC' },
        { key: 'English', color: '#FDE047' },
        { key: 'বাংলা', color: '#F9A8D4' },
        { key: 'ICT', color: '#A5F3FC' },
        { key: 'Others', color: '#DDD6FE' }
    ];

    var PASTEL_SWATCHES = [
        '#93C5FD', '#C4B5FD', '#FDBA74', '#86EFAC', '#FDE047',
        '#F9A8D4', '#A5F3FC', '#FCA5A5', '#DDD6FE', '#99F6E4'
    ];

    var focusOpen = false;
    var membersExpanded = false;
    var currentFocusSubject = '';
    var editingSubjectOldName = '';
    var selectedSwatchColor = PASTEL_SWATCHES[0];
    var fontLoaded = false;
    var wakeLockSentinel = null;
    var keepScreenAwake = scStore.get(KEEP_AWAKE_KEY, '0') === '1';
    var celebrateTimer = null;

    function digits(v) { return I18n.toDigits(v); }
    function subjText(raw) { return I18n.subjectLabel(raw); }

    // ---------------- Lazy Font (Caveat for EN only, display=swap) ----------------
    function loadCaveatFontOnce() {
        if (fontLoaded) return;
        if (API.isBasicMode && API.isBasicMode()) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        fontLoaded = true;
        try {
            var link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = 'https://fonts.googleapis.com/css2?family=Caveat:wght@600;700&display=swap';
            document.head.appendChild(link);
        } catch (e) {}
    }

    // ---------------- Subject Catalog & Deterministic Pastel Colors ----------------
    function getStoredCustomSubjects() {
        var prof = API.getUserProfile ? API.getUserProfile() : null;
        if (prof && Array.isArray(prof.customSubjects)) {
            return prof.customSubjects.filter(Boolean);
        }
        var local = scStore.getJSON(CUSTOM_SUBJ_KEY, []);
        return Array.isArray(local) ? local.filter(Boolean) : [];
    }

    function getStoredColorMap() {
        var prof = API.getUserProfile ? API.getUserProfile() : null;
        var map = Object.assign({}, scStore.getJSON(SUBJ_COLORS_KEY, {}) || {});
        if (prof && prof.subjectColors && typeof prof.subjectColors === 'object') {
            Object.assign(map, prof.subjectColors);
        }
        return map;
    }

    function getHiddenSubjects() {
        var prof = API.getUserProfile ? API.getUserProfile() : null;
        if (prof && Array.isArray(prof.hiddenSubjects)) {
            return prof.hiddenSubjects.filter(Boolean);
        }
        var local = scStore.getJSON(HIDDEN_SUBJ_KEY, []);
        return Array.isArray(local) ? local.filter(Boolean) : [];
    }

    function deterministicPastel(name) {
        var s = String(name || 'Study').trim().toLowerCase();
        var hash = 0;
        for (var i = 0; i < s.length; i++) {
            hash = ((hash << 5) - hash) + s.charCodeAt(i);
            hash |= 0;
        }
        return PASTEL_SWATCHES[Math.abs(hash) % PASTEL_SWATCHES.length];
    }

    function getSubjectColor(name) {
        var clean = String(name || '').trim();
        var overrides = getStoredColorMap();
        if (overrides[clean]) return overrides[clean];
        for (var i = 0; i < BUILTIN_SUBJECTS.length; i++) {
            if (BUILTIN_SUBJECTS[i].key.toLowerCase() === clean.toLowerCase()) {
                return BUILTIN_SUBJECTS[i].color;
            }
        }
        return deterministicPastel(clean);
    }

    function getSubjectList() {
        var hidden = getHiddenSubjects();
        var custom = getStoredCustomSubjects();
        var list = [];
        var seen = {};

        BUILTIN_SUBJECTS.forEach(function (b) {
            if (hidden.indexOf(b.key) !== -1) return;
            seen[b.key.toLowerCase()] = true;
            list.push({ name: b.key, color: getSubjectColor(b.key), builtin: true });
        });

        custom.forEach(function (item) {
            var nm = typeof item === 'string' ? item : (item && item.name);
            var clr = typeof item === 'object' && item && item.color ? item.color : '';
            nm = String(nm || '').trim();
            if (!nm || seen[nm.toLowerCase()]) return;
            seen[nm.toLowerCase()] = true;
            list.push({ name: nm, color: clr || getSubjectColor(nm), builtin: false });
        });

        return list;
    }

    function persistSubjectPrefs(customArr, colorMap, hiddenArr) {
        scStore.setJSON(CUSTOM_SUBJ_KEY, customArr);
        scStore.setJSON(SUBJ_COLORS_KEY, colorMap);
        scStore.setJSON(HIDDEN_SUBJ_KEY, hiddenArr);
        if (API.saveCustomSubjects) {
            API.saveCustomSubjects(customArr, colorMap, hiddenArr);
        }
    }

    // ---------------- WakeLock (Keep Screen Awake while Focusing) ----------------
    function syncWakeLock() {
        var st = API.getState();
        var shouldLock = !!(keepScreenAwake && st && st.startedAt && st.running && !document.hidden);
        if (shouldLock) {
            if (!wakeLockSentinel && typeof navigator !== 'undefined' && navigator.wakeLock && navigator.wakeLock.request) {
                navigator.wakeLock.request('screen').then(function (s) {
                    wakeLockSentinel = s;
                    s.addEventListener('release', function () { wakeLockSentinel = null; });
                }).catch(function () {});
            }
        } else if (wakeLockSentinel) {
            try { wakeLockSentinel.release(); } catch (e) {}
            wakeLockSentinel = null;
        }
    }

    // ---------------- Bottom Sheets Management ----------------
    var activeSheetId = null;
    function openSheet(id) {
        closeAllSheets(true);
        var bg = $('scTmSheetBg');
        var el = $(id);
        if (bg) bg.classList.add('open');
        if (el) {
            el.classList.add('open');
            el.setAttribute('aria-hidden', 'false');
        }
        activeSheetId = id;
    }

    function closeAllSheets(keepBg) {
        document.querySelectorAll('.sc-tm-sheet.open').forEach(function (s) {
            s.classList.remove('open');
            s.setAttribute('aria-hidden', 'true');
        });
        if (!keepBg && $('scTmSheetBg')) {
            $('scTmSheetBg').classList.remove('open');
        }
        activeSheetId = null;
    }

    if ($('scTmSheetBg')) {
        $('scTmSheetBg').addEventListener('click', function () { closeAllSheets(false); });
    }
    document.querySelectorAll('[data-tm-close]').forEach(function (btn) {
        btn.addEventListener('click', function () { closeAllSheets(false); });
    });

    // ---------------- Web Audio API Procedural Ambient Sound Engine ----------------
    var AmbientEngine = (function () {
        var saved = scStore.getJSON(AMBIENT_PREF_KEY, { mode: 'off', vol: 0.45 }) || {};
        var mode = saved.mode || 'off';
        var vol = typeof saved.vol === 'number' ? saved.vol : 0.45;
        var ctx = null;
        var masterGain = null;
        var activeNodes = [];

        function stopNodes() {
            activeNodes.forEach(function (n) {
                try { if (n.stop) n.stop(); } catch (e) {}
                try { if (n.disconnect) n.disconnect(); } catch (e) {}
            });
            activeNodes = [];
            if (ctx && ctx.state === 'running') {
                ctx.suspend().catch(function () {});
            }
        }

        function ensureCtx() {
            var AC = global.AudioContext || global.webkitAudioContext;
            if (!AC) return null;
            if (!ctx) {
                ctx = new AC();
                masterGain = ctx.createGain();
                masterGain.gain.value = vol;
                masterGain.connect(ctx.destination);
            }
            if (ctx.state === 'suspended') {
                ctx.resume().catch(function () {});
            }
            return ctx;
        }

        function createNoiseBuffer(c, kind) {
            var len = c.sampleRate * 3;
            var buf = c.createBuffer(1, len, c.sampleRate);
            var out = buf.getChannelData(0);
            var last = 0;
            for (var i = 0; i < len; i++) {
                var w = Math.random() * 2 - 1;
                if (kind === 'brown') {
                    last = (last + (0.025 * w)) / 1.025;
                    out[i] = Math.max(-1, Math.min(1, last * 3.4));
                } else {
                    out[i] = w * 0.45;
                }
            }
            return buf;
        }

        function startMode(nextMode) {
            stopNodes();
            mode = nextMode || 'off';
            scStore.setJSON(AMBIENT_PREF_KEY, { mode: mode, vol: vol });
            updateAmbientUI();
            if (mode === 'off') return;

            var c = ensureCtx();
            if (!c) {
                showToast('Web Audio not supported on this device', 'error');
                return;
            }
            masterGain.gain.setTargetAtTime(vol, c.currentTime, 0.05);

            var src = c.createBufferSource();
            src.buffer = createNoiseBuffer(c, (mode === 'brown' || mode === 'wind') ? 'brown' : 'white');
            src.loop = true;

            if (mode === 'white') {
                var lpW = c.createBiquadFilter();
                lpW.type = 'lowpass';
                lpW.frequency.value = 3800;
                src.connect(lpW);
                lpW.connect(masterGain);
                activeNodes.push(src, lpW);
            } else if (mode === 'brown') {
                var lpB = c.createBiquadFilter();
                lpB.type = 'lowpass';
                lpB.frequency.value = 520;
                src.connect(lpB);
                lpB.connect(masterGain);
                activeNodes.push(src, lpB);
            } else if (mode === 'rain') {
                var bpR = c.createBiquadFilter();
                bpR.type = 'bandpass';
                bpR.frequency.value = 1350;
                bpR.Q.value = 0.7;
                var lfoR = c.createOscillator();
                var lfoRGain = c.createGain();
                lfoR.frequency.value = 0.25;
                lfoRGain.gain.value = 260;
                lfoR.connect(lfoRGain);
                lfoRGain.connect(bpR.frequency);
                lfoR.start();
                src.connect(bpR);
                bpR.connect(masterGain);
                activeNodes.push(src, bpR, lfoR, lfoRGain);
            } else if (mode === 'wind') {
                var bpW = c.createBiquadFilter();
                bpW.type = 'bandpass';
                bpW.frequency.value = 420;
                bpW.Q.value = 1.6;
                var lfoW = c.createOscillator();
                var lfoWGain = c.createGain();
                lfoW.frequency.value = 0.14;
                lfoWGain.gain.value = 240;
                lfoW.connect(lfoWGain);
                lfoWGain.connect(bpW.frequency);
                lfoW.start();
                src.connect(bpW);
                bpW.connect(masterGain);
                activeNodes.push(src, bpW, lfoW, lfoWGain);
            }
            src.start();
        }

        function setVol(v) {
            vol = Math.max(0, Math.min(1, Number(v) || 0));
            scStore.setJSON(AMBIENT_PREF_KEY, { mode: mode, vol: vol });
            if (ctx && masterGain) {
                masterGain.gain.setTargetAtTime(vol, ctx.currentTime, 0.04);
            }
        }

        function playSoftBell() {
            var c = ensureCtx();
            if (!c) return;
            try {
                var osc = c.createOscillator();
                var g = c.createGain();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(587.33, c.currentTime);
                osc.frequency.exponentialRampToValueAtTime(880, c.currentTime + 0.18);
                g.gain.setValueAtTime(0.001, c.currentTime);
                g.gain.exponentialRampToValueAtTime(0.18, c.currentTime + 0.04);
                g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.85);
                osc.connect(g);
                g.connect(c.destination);
                osc.start();
                osc.stop(c.currentTime + 0.9);
            } catch (e) {}
        }

        return {
            setMode: startMode,
            getMode: function () { return mode; },
            setVol: setVol,
            getVol: function () { return vol; },
            playSoftBell: playSoftBell
        };
    })();

    function updateAmbientUI() {
        var m = AmbientEngine.getMode();
        var btn = $('scTmAmbientBtn');
        if (btn) btn.classList.toggle('active', m !== 'off');
        document.querySelectorAll('#scTmAmbientGrid .sc-tm-amb-tile').forEach(function (tile) {
            tile.classList.toggle('active', tile.getAttribute('data-amb') === m);
        });
        if ($('scTmAmbVol')) $('scTmAmbVol').value = String(AmbientEngine.getVol());
        var fmBtn = $('scTmAmbMusicToggle');
        if (fmBtn && API.isSoundOn) {
            var on = API.isSoundOn();
            fmBtn.classList.toggle('active', on);
            var lbl = fmBtn.querySelector('span');
            if (lbl) lbl.textContent = on ? t('timer.musicOn') : t('timer.musicOff');
        }
    }

    // ---------------- Isolated 5-Minute Coffee Break (Never touches study time/Feed/streak) ----------------
    var breakState = { totalSec: 300, remainSec: 300, running: false, endAt: 0 };
    var breakTimerInt = null;

    function renderBreakUI() {
        if ($('scTmBreakTime')) $('scTmBreakTime').textContent = I18n.fmtTime(breakState.remainSec);
        if ($('scTmBreakStartBtn')) {
            $('scTmBreakStartBtn').textContent = breakState.running
                ? t('timer.breakPause')
                : (breakState.remainSec < breakState.totalSec ? t('timer.breakResume') : t('timer.breakStart'));
        }
    }

    function stopBreakInterval() {
        if (breakTimerInt) {
            clearInterval(breakTimerInt);
            breakTimerInt = null;
        }
    }

    function tickBreak() {
        if (!breakState.running) return;
        var rem = Math.max(0, Math.ceil((breakState.endAt - Date.now()) / 1000));
        breakState.remainSec = rem;
        renderBreakUI();
        if (rem <= 0) {
            breakState.running = false;
            breakState.remainSec = breakState.totalSec;
            stopBreakInterval();
            renderBreakUI();
            AmbientEngine.playSoftBell();
            Core.haptic('success');
            showToast(t('timer.breakDoneToast'), 'success');
        }
    }

    // ---------------- Interactive 60fps SVG Clock Dial ----------------
    var DIAL_CX = 150;
    var DIAL_CY = 150;
    var DIAL_R = 114;
    var dialRefs = {
        svg: null,
        pie: null,
        arc: null,
        knob: null,
        swHand: null,
        timeEl: null,
        subEl: null,
        numEls: []
    };
    var dialBuilt = false;
    var isDraggingDial = false;
    var dragLastStepMin = -1;
    var dragRafId = 0;
    var pendingDragEvent = null;

    function polarPoint(degClockwiseFromTop, radius) {
        var rad = (degClockwiseFromTop - 90) * Math.PI / 180;
        return {
            x: DIAL_CX + radius * Math.cos(rad),
            y: DIAL_CY + radius * Math.sin(rad)
        };
    }

    function buildPiePath(deg) {
        if (deg <= 0.1) return '';
        if (deg >= 359.9) {
            return 'M ' + DIAL_CX + ' ' + (DIAL_CY - DIAL_R) +
                ' A ' + DIAL_R + ' ' + DIAL_R + ' 0 1 1 ' + (DIAL_CX - 0.01) + ' ' + (DIAL_CY - DIAL_R) +
                ' L ' + DIAL_CX + ' ' + DIAL_CY + ' Z';
        }
        var p = polarPoint(deg, DIAL_R);
        var large = deg > 180 ? 1 : 0;
        return 'M ' + DIAL_CX + ' ' + DIAL_CY +
            ' L ' + DIAL_CX + ' ' + (DIAL_CY - DIAL_R) +
            ' A ' + DIAL_R + ' ' + DIAL_R + ' 0 ' + large + ' 1 ' + p.x.toFixed(2) + ' ' + p.y.toFixed(2) +
            ' Z';
    }

    function buildArcPath(deg) {
        if (deg <= 0.1) return '';
        if (deg >= 359.9) {
            return 'M ' + DIAL_CX + ' ' + (DIAL_CY - DIAL_R) +
                ' A ' + DIAL_R + ' ' + DIAL_R + ' 0 1 1 ' + (DIAL_CX - 0.01) + ' ' + (DIAL_CY - DIAL_R);
        }
        var p = polarPoint(deg, DIAL_R);
        var large = deg > 180 ? 1 : 0;
        return 'M ' + DIAL_CX + ' ' + (DIAL_CY - DIAL_R) +
            ' A ' + DIAL_R + ' ' + DIAL_R + ' 0 ' + large + ' 1 ' + p.x.toFixed(2) + ' ' + p.y.toFixed(2);
    }

    function formatDialIdleText(totalSec) {
        totalSec = Math.max(60, Math.round(totalSec || 0));
        var h = Math.floor(totalSec / 3600);
        var m = Math.floor((totalSec % 3600) / 60);
        var s = totalSec % 60;
        if (s > 0 && h === 0 && m === 0) return I18n.fmtTime(totalSec);
        if (totalSec > 3600) {
            if (I18n.isBn()) {
                return digits(h) + ' ' + t('timer.dialUnitHr') + (m > 0 ? ' ' + digits(m) + ' ' + t('timer.dialUnitMin') : '');
            }
            return h + 'h' + (m > 0 ? ' ' + m + 'min' : '');
        }
        var mins = Math.round(totalSec / 60);
        if (I18n.isBn()) return digits(mins) + ' ' + t('timer.dialUnitMin');
        return mins + 'min';
    }

    function updateDialVisuals(minutesAngle, isStopwatch, activeRunning, mainText, subText, showKnob) {
        if (!dialBuilt) return;
        var clampedMin = Math.max(0, Math.min(60, minutesAngle));
        var deg = (clampedMin / 60) * 360;
        if (dialRefs.pie) dialRefs.pie.setAttribute('d', buildPiePath(deg));
        if (dialRefs.arc) dialRefs.arc.setAttribute('d', buildArcPath(deg));

        if (dialRefs.knob) {
            dialRefs.knob.style.display = showKnob ? '' : 'none';
            if (showKnob) {
                var kp = polarPoint(deg, DIAL_R);
                dialRefs.knob.setAttribute('transform', 'translate(' + kp.x.toFixed(2) + ',' + kp.y.toFixed(2) + ')');
            }
        }
        if (dialRefs.swHand) {
            if (isStopwatch) {
                var hp = polarPoint(deg, DIAL_R - 14);
                dialRefs.swHand.style.display = '';
                dialRefs.swHand.setAttribute('x2', hp.x.toFixed(2));
                dialRefs.swHand.setAttribute('y2', hp.y.toFixed(2));
            } else {
                dialRefs.swHand.style.display = 'none';
            }
        }
        if (dialRefs.timeEl) dialRefs.timeEl.textContent = mainText;
        if (dialRefs.subEl) dialRefs.subEl.textContent = subText;
        if (dialRefs.svg) {
            dialRefs.svg.setAttribute('aria-valuenow', String(Math.round(clampedMin)));
        }
    }

    function buildDialSvg() {
        var svg = $('scTmDialSvg');
        if (!svg || dialBuilt) return;
        dialBuilt = true;
        var ns = 'http://www.w3.org/2000/svg';

        var face = document.createElementNS(ns, 'circle');
        face.setAttribute('class', 'sc-tm-dial-face');
        face.setAttribute('cx', DIAL_CX);
        face.setAttribute('cy', DIAL_CY);
        face.setAttribute('r', '132');
        svg.appendChild(face);

        var track = document.createElementNS(ns, 'circle');
        track.setAttribute('class', 'sc-tm-dial-ring-track');
        track.setAttribute('cx', DIAL_CX);
        track.setAttribute('cy', DIAL_CY);
        track.setAttribute('r', String(DIAL_R));
        svg.appendChild(track);

        var pie = document.createElementNS(ns, 'path');
        pie.setAttribute('class', 'sc-tm-dial-pie');
        svg.appendChild(pie);

        var arc = document.createElementNS(ns, 'path');
        arc.setAttribute('class', 'sc-tm-dial-arc');
        svg.appendChild(arc);

        // 60 ticks
        var ticksG = document.createElementNS(ns, 'g');
        for (var i = 0; i < 60; i++) {
            var isMaj = (i % 5 === 0);
            var p1 = polarPoint(i * 6, isMaj ? 116 : 120);
            var p2 = polarPoint(i * 6, 126);
            var ln = document.createElementNS(ns, 'line');
            ln.setAttribute('class', 'sc-tm-tick' + (isMaj ? ' major' : ''));
            ln.setAttribute('x1', p1.x.toFixed(2));
            ln.setAttribute('y1', p1.y.toFixed(2));
            ln.setAttribute('x2', p2.x.toFixed(2));
            ln.setAttribute('y2', p2.y.toFixed(2));
            ticksG.appendChild(ln);
        }
        svg.appendChild(ticksG);

        // Numerals 0, 10, 20, 30, 40, 50
        dialRefs.numEls = [];
        [0, 10, 20, 30, 40, 50].forEach(function (val) {
            var np = polarPoint(val * 6, 98);
            var tx = document.createElementNS(ns, 'text');
            tx.setAttribute('class', 'sc-tm-dial-num sc-tm-hand');
            tx.setAttribute('x', np.x.toFixed(2));
            tx.setAttribute('y', np.y.toFixed(2));
            tx.setAttribute('data-val', String(val));
            tx.textContent = digits(val);
            svg.appendChild(tx);
            dialRefs.numEls.push(tx);
        });

        // Stopwatch sweeping hand
        var hand = document.createElementNS(ns, 'line');
        hand.setAttribute('class', 'sc-tm-sw-hand');
        hand.setAttribute('x1', DIAL_CX);
        hand.setAttribute('y1', DIAL_CY);
        hand.setAttribute('x2', DIAL_CX);
        hand.setAttribute('y2', DIAL_CY - (DIAL_R - 14));
        svg.appendChild(hand);

        // Draggable Knob group
        var knobG = document.createElementNS(ns, 'g');
        knobG.setAttribute('class', 'sc-tm-knob-group');
        var halo = document.createElementNS(ns, 'circle');
        halo.setAttribute('class', 'sc-tm-knob-halo');
        halo.setAttribute('cx', '0');
        halo.setAttribute('cy', '0');
        halo.setAttribute('r', '22');
        var core = document.createElementNS(ns, 'circle');
        core.setAttribute('class', 'sc-tm-knob-core');
        core.setAttribute('cx', '0');
        core.setAttribute('cy', '0');
        core.setAttribute('r', '12.5');
        knobG.appendChild(halo);
        knobG.appendChild(core);
        svg.appendChild(knobG);

        dialRefs.svg = svg;
        dialRefs.pie = pie;
        dialRefs.arc = arc;
        dialRefs.knob = knobG;
        dialRefs.swHand = hand;
        dialRefs.timeEl = $('scTmDialTime');
        dialRefs.subEl = $('scTmDialSub');

        bindDialInteractions(svg);
    }

    function refreshDialNumerals() {
        dialRefs.numEls.forEach(function (tx) {
            tx.textContent = digits(tx.getAttribute('data-val'));
        });
    }

    function applyDialStepMinutes(stepMin, commit) {
        var st = API.getState();
        if (!st || st.startedAt || st.mode === 'stopwatch') return;
        var hours = Math.floor((st.totalSec || 0) / 3600);
        // Preserve hours when >=1h; if hours===0, keep between 5 and 60 min
        if (hours === 0 && stepMin === 0) stepMin = 60;
        if (hours >= 12) {
            hours = 12;
            stepMin = 0;
        }
        var totalSec = Math.min(12 * 3600, Math.max(60, hours * 3600 + stepMin * 60));
        if (commit) {
            API.setDurationSec(totalSec);
            syncPresetChips(totalSec);
        } else {
            var angleMin = totalSec >= 3600 ? ((totalSec % 3600) === 0 ? 60 : (totalSec % 3600) / 60) : stepMin;
            updateDialVisuals(angleMin, false, false, formatDialIdleText(totalSec), t('timer.statusReady'), true);
        }
    }

    function pointerEventToStepMin(ev) {
        var rect = dialRefs.svg.getBoundingClientRect();
        var cx = rect.left + rect.width / 2;
        var cy = rect.top + rect.height / 2;
        var dx = ev.clientX - cx;
        var dy = ev.clientY - cy;
        var deg = (Math.atan2(dy, dx) * 180 / Math.PI + 450) % 360;
        var rawMin = (deg / 360) * 60;
        var step = Math.round(rawMin / 5) * 5;
        if (step >= 60) step = 60;
        var st = API.getState();
        var hours = Math.floor((st.totalSec || 0) / 3600);
        if (hours === 0 && step === 0) step = 60;
        if (hours > 0 && step === 60) step = 55;
        return step;
    }

    function processPendingDialDrag() {
        dragRafId = 0;
        if (!isDraggingDial || !pendingDragEvent) return;
        var stepMin = pointerEventToStepMin(pendingDragEvent);
        if (stepMin !== dragLastStepMin) {
            dragLastStepMin = stepMin;
            Core.haptic('tap');
            applyDialStepMinutes(stepMin, false);
        }
    }

    function bindDialInteractions(svg) {
        svg.addEventListener('pointerdown', function (ev) {
            var st = API.getState();
            if (!st || st.startedAt || st.mode === 'stopwatch') return;
            isDraggingDial = true;
            dragLastStepMin = -1;
            if (dialRefs.knob) dialRefs.knob.classList.add('dragging');
            try { svg.setPointerCapture(ev.pointerId); } catch (e) {}
            pendingDragEvent = ev;
            processPendingDialDrag();
        });

        svg.addEventListener('pointermove', function (ev) {
            if (!isDraggingDial) return;
            pendingDragEvent = ev;
            if (!dragRafId) {
                dragRafId = requestAnimationFrame(processPendingDialDrag);
            }
        });

        function endDrag(ev) {
            if (!isDraggingDial) return;
            isDraggingDial = false;
            if (dragRafId) {
                cancelAnimationFrame(dragRafId);
                dragRafId = 0;
            }
            if (dialRefs.knob) dialRefs.knob.classList.remove('dragging');
            try { svg.releasePointerCapture(ev.pointerId); } catch (e) {}
            var finalMin = dragLastStepMin >= 0 ? dragLastStepMin : pointerEventToStepMin(ev);
            applyDialStepMinutes(finalMin, true);
            pendingDragEvent = null;
        }
        svg.addEventListener('pointerup', endDrag);
        svg.addEventListener('pointercancel', endDrag);

        svg.addEventListener('keydown', function (ev) {
            var st = API.getState();
            if (!st || st.startedAt || st.mode === 'stopwatch') return;
            var delta = 0;
            if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') delta = 5;
            else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') delta = -5;
            else return;
            ev.preventDefault();
            var nextSec = Math.max(300, Math.min(12 * 3600, (Math.round((st.totalSec || 1500) / 300) * 300) + delta * 60));
            Core.haptic('tap');
            API.setDurationSec(nextSec);
            syncPresetChips(nextSec);
        });
    }

    function syncPresetChips(totalSec) {
        document.querySelectorAll('#scTmPresetsRow [data-tm-preset]').forEach(function (b) {
            b.classList.toggle('active', Number(b.getAttribute('data-tm-preset')) === totalSec);
        });
    }

    // ---------------- Render Home & Focus Views ----------------
    function renderHome() {
        var st = API.getState();
        var list = getSubjectList();
        var totals = API.getSubjectTotals ? API.getSubjectTotals() : {};
        var listEl = $('scTmSubjectList');
        var emptyEl = $('scTmEmptyState');

        var banner = $('scTmActiveBanner');
        if (banner) {
            if (st && st.startedAt) {
                banner.classList.add('visible');
                if ($('scTmBannerPulse')) $('scTmBannerPulse').classList.toggle('paused', !st.running);
                if ($('scTmBannerSubj')) $('scTmBannerSubj').textContent = subjText(st.subject || 'Study');
                if ($('scTmBannerTime')) $('scTmBannerTime').textContent = I18n.fmtTime(API.getDisplaySec());
            } else {
                banner.classList.remove('visible');
            }
        }

        if (!listEl) return;
        listEl.innerHTML = '';

        if (!list.length) {
            if (emptyEl) emptyEl.classList.add('visible');
            return;
        }
        if (emptyEl) emptyEl.classList.remove('visible');

        list.forEach(function (item) {
            var isRun = !!(st && st.startedAt && st.subject === item.name);
            var savedSec = totals[item.name] || 0;
            var meta = isRun
                ? (st.running ? t('timer.statusRunning') : t('timer.statusPaused')) + ' • ' + I18n.fmtTime(API.getDisplaySec())
                : (savedSec > 0 ? I18n.fmtDuration(savedSec) : t('timer.statusReady'));

            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'sc-tm-subject-card' + (isRun ? ' is-running' : '');
            btn.setAttribute('data-subj', item.name);
            btn.innerHTML =
                '<div class="sc-tm-subj-tab" style="background:' + escapeHtml(item.color) + ';"><span></span><span></span><span></span></div>' +
                '<div class="sc-tm-subj-body">' +
                    '<div class="sc-tm-subj-info">' +
                        '<div class="sc-tm-subj-name">' + escapeHtml(subjText(item.name)) + '</div>' +
                        '<div class="sc-tm-subj-meta">' + escapeHtml(meta) + '</div>' +
                    '</div>' +
                    '<div class="sc-tm-subj-arrow" aria-hidden="true">' +
                        '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>' +
                    '</div>' +
                '</div>';
            btn.addEventListener('click', function () {
                Core.haptic('tap');
                openFocusForSubject(item.name);
            });
            listEl.appendChild(btn);
        });
    }

    function openFocusForSubject(subjName) {
        var st = API.getState();
        if (st && st.startedAt && st.subject && st.subject !== subjName) {
            showToast(t('timer.errAlreadyRunning'), 'error');
            subjName = st.subject;
        } else if (!st || !st.startedAt) {
            API.setSubject(subjName);
        }
        currentFocusSubject = subjName;
        focusOpen = true;
        var el = $('scTmFocus');
        if (el) {
            el.classList.add('open');
            el.setAttribute('aria-hidden', 'false');
        }
        buildDialSvg();
        syncFocusAll();
    }

    function closeFocusView() {
        focusOpen = false;
        var el = $('scTmFocus');
        if (el) {
            el.classList.remove('open');
            el.setAttribute('aria-hidden', 'true');
        }
        renderHome();
    }

    function syncDialFromState() {
        if (!focusOpen || isDraggingDial) return;
        var st = API.getState();
        if (!st) return;
        var isSw = st.mode === 'stopwatch';
        var started = !!st.startedAt;
        var running = !!st.running;

        if (isSw) {
            var el = API.getDisplaySec();
            var swMin = started ? ((el % 60) + (el % 60 === 0 && el > 0 ? 60 : 0)) : 0;
            var sub = running ? t('timer.stopwatchStatus') : (started ? t('timer.stopwatchPaused') : t('timer.modeStopwatch'));
            updateDialVisuals(swMin, true, running, I18n.fmtTime(el), sub, false);
            return;
        }

        if (started) {
            var rem = API.getDisplaySec();
            var total = Math.max(1, st.totalSec || 1);
            var minAngle;
            if (total <= 3600) {
                minAngle = (rem / 3600) * 60;
            } else {
                minAngle = (rem / total) * 60;
            }
            var runSub = running ? t('timer.statusRunning') : t('timer.statusPaused');
            updateDialVisuals(minAngle, false, running, I18n.fmtTime(rem), runSub, false);
        } else {
            var tot = Math.max(60, st.totalSec || 1500);
            var remMins = Math.floor((tot % 3600) / 60);
            var idleAngle = (tot >= 3600 && remMins === 0) ? 60 : (tot <= 3600 ? tot / 60 : remMins);
            updateDialVisuals(idleAngle, false, false, formatDialIdleText(tot), t('timer.statusReady'), true);
        }
    }

    function syncFocusAll() {
        var st = API.getState();
        if (!st) return;
        var subj = st.subject || currentFocusSubject || 'Mathematics';
        currentFocusSubject = subj;
        var started = !!st.startedAt;
        var running = !!st.running;
        var isSw = st.mode === 'stopwatch';

        if ($('scTmFocusSubjName')) $('scTmFocusSubjName').textContent = subjText(subj);
        if ($('scTmFocusSubjDot')) $('scTmFocusSubjDot').style.background = getSubjectColor(subj);

        // Mode segmented pill
        var seg = $('scTmModeSeg');
        if (seg) {
            seg.setAttribute('data-mode', isSw ? 'stopwatch' : 'countdown');
            seg.classList.toggle('locked', started);
            seg.querySelectorAll('.sc-tm-seg-btn').forEach(function (b) {
                var act = b.getAttribute('data-mode') === (isSw ? 'stopwatch' : 'countdown');
                b.classList.toggle('active', act);
                b.setAttribute('aria-selected', act ? 'true' : 'false');
            });
        }

        // Hour/presets vs running add-time chips
        if ($('scTmPresetsRow')) $('scTmPresetsRow').style.display = (!isSw && !started) ? 'flex' : 'none';
        if ($('scTmRunningAddRow')) $('scTmRunningAddRow').style.display = (!isSw && started) ? 'flex' : 'none';
        if (!isSw && !started) syncPresetChips(st.totalSec);

        // Center readout tap hint
        if ($('scTmDialReadoutBtn')) {
            $('scTmDialReadoutBtn').disabled = (started || isSw);
        }

        // Start / Pause / Resume icon & Done button
        var mainBtn = $('scTmMainBtn');
        var mainLbl = $('scTmMainLabel');
        if (mainBtn) {
            mainBtn.classList.toggle('running', running);
            mainBtn.innerHTML = running
                ? '<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1.5"/><rect x="14" y="4" width="4" height="16" rx="1.5"/></svg>'
                : '<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>';
            mainBtn.setAttribute('aria-label', running ? t('timer.pauseLabel') : (started ? t('timer.resumeLabel') : t('timer.startLabel')));
        }
        if (mainLbl) {
            mainLbl.textContent = running ? t('timer.pauseLabel') : (started ? t('timer.resumeLabel') : t('timer.startLabel'));
        }

        var doneBtn = $('scTmDoneBtn');
        if (doneBtn) {
            var canDone = started && API.getElapsedSec() >= 1;
            doneBtn.disabled = !started;
            doneBtn.classList.toggle('done-ready', canDone);
        }

        if ($('scTmMenuSaveChange')) {
            $('scTmMenuSaveChange').style.display = started ? 'flex' : 'none';
        }

        updateAmbientUI();
        syncDialFromState();
        syncWakeLock();
    }

    // ---------------- Live Members Studying Drawer ----------------
    function renderMembersDrawer(rows) {
        rows = Array.isArray(rows) ? rows : (API.getLiveRows ? API.getLiveRows() : []);
        ['Home', 'Focus'].forEach(function (suffix) {
            var box = $('scTmMembersBox' + suffix);
            var dot = $('scTmMembersDot' + suffix);
            var badge = $('scTmMembersBadge' + suffix);
            var listEl = $('scTmMembersList' + suffix);
            if (!box || !listEl) return;

            if (dot) dot.classList.toggle('empty', rows.length === 0);
            if (badge) badge.textContent = digits(rows.length);

            if (!rows.length) {
                listEl.innerHTML = '<div style="text-align:center;padding:12px;font-size:.8rem;color:var(--muted);">' +
                    escapeHtml(t('timer.membersEmpty')) + '</div>';
                return;
            }
            listEl.innerHTML = '';
            rows.forEach(function (r) {
                var v = r.v || {};
                var nm = v.name || t('app.friendFallback');
                var photo = '';
                var profs = API.getFriendProfiles ? API.getFriendProfiles() : {};
                if (r.me && API.getUserProfile && API.getUserProfile()) {
                    photo = API.getUserProfile().photoData || '';
                } else if (profs && profs[r.uid]) {
                    photo = profs[r.uid].photoData || '';
                }
                var subj = subjText(v.subject || 'Study');
                var paused = v.status === 'paused';
                var clockStr = API.formatLiveClock ? API.formatLiveClock(r.v) : '00:00:00';
                var row = document.createElement('div');
                row.className = 'sc-tm-member-row';
                row.innerHTML =
                    '<div class="sc-tm-member-av">' + Core.avatarInnerHtml(nm, photo) + '</div>' +
                    '<div class="sc-tm-member-info">' +
                        '<div class="sc-tm-member-name">' + escapeHtml(nm) + (r.me ? ' (' + escapeHtml(t('app.youTag')) + ')' : '') + '</div>' +
                        '<div class="sc-tm-member-sub">' + escapeHtml(subj) + (paused ? ' • ' + escapeHtml(t('timer.statusPaused')) : '') + '</div>' +
                    '</div>' +
                    '<div class="sc-tm-member-clock" data-live-uid="' + escapeHtml(r.uid) + '">' + escapeHtml(clockStr) + '</div>';
                listEl.appendChild(row);
            });
        });
    }

    function updateMembersClocksFast() {
        var rows = API.getLiveRows ? API.getLiveRows() : [];
        if (!rows.length || !membersExpanded) return;
        var map = {};
        rows.forEach(function (r) { map[r.uid] = r.v; });
        document.querySelectorAll('[data-live-uid]').forEach(function (node) {
            var uid = node.getAttribute('data-live-uid');
            if (map[uid] && API.formatLiveClock) {
                node.textContent = API.formatLiveClock(map[uid]);
            }
        });
    }

    // ---------------- Session Celebration Overlay (2.6s) ----------------
    function showCelebrateOverlay(subject, elapsedSec) {
        var ov = $('scTmCelebrate');
        if (!ov) return;
        if (celebrateTimer) { clearTimeout(celebrateTimer); celebrateTimer = null; }
        if ($('scTmCelSubj')) $('scTmCelSubj').textContent = subjText(subject);
        if ($('scTmCelTime')) $('scTmCelTime').textContent = I18n.fmtTime(elapsedSec);
        ov.classList.add('open');
        ov.setAttribute('aria-hidden', 'false');
        Core.haptic('success');

        var hide = function () {
            if (celebrateTimer) { clearTimeout(celebrateTimer); celebrateTimer = null; }
            ov.classList.remove('open');
            ov.setAttribute('aria-hidden', 'true');
            closeFocusView();
        };
        ov.onclick = hide;
        celebrateTimer = setTimeout(hide, 2600);
    }

    // ---------------- Subject Add / Edit Sheet ----------------
    function renderColorSwatches() {
        var wrap = $('scTmColorSwatches');
        if (!wrap) return;
        wrap.innerHTML = '';
        PASTEL_SWATCHES.forEach(function (hex) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'sc-tm-color-swatch' + (hex.toLowerCase() === selectedSwatchColor.toLowerCase() ? ' active' : '');
            b.style.background = hex;
            b.setAttribute('aria-label', hex);
            b.addEventListener('click', function () {
                Core.haptic('tap');
                selectedSwatchColor = hex;
                renderColorSwatches();
            });
            wrap.appendChild(b);
        });
    }

    function openSubjectEditor(editName) {
        editingSubjectOldName = editName || '';
        var inp = $('scTmSubjNameInput');
        if ($('scTmSubjSheetTitle')) {
            $('scTmSubjSheetTitle').textContent = editingSubjectOldName ? t('timer.editSubjectTitle') : t('timer.addSubjectTitle');
        }
        if ($('scTmSubjSaveBtn')) {
            $('scTmSubjSaveBtn').textContent = editingSubjectOldName ? t('timer.subjectSaveBtn') : t('timer.subjectAddBtn');
        }
        if (inp) inp.value = editingSubjectOldName;
        selectedSwatchColor = editingSubjectOldName ? getSubjectColor(editingSubjectOldName) : PASTEL_SWATCHES[0];
        renderColorSwatches();
        openSheet('scTmSubjectSheet');
        setTimeout(function () { try { if (inp) inp.focus(); } catch (e) {} }, 180);
    }

    function saveSubjectFromSheet() {
        var inp = $('scTmSubjNameInput');
        var raw = (inp && inp.value ? inp.value : '').trim();
        if (!raw) { showToast(t('timer.subjectErrEmpty'), 'error'); return; }

        var custom = getStoredCustomSubjects().slice();
        var colors = Object.assign({}, getStoredColorMap());
        var hidden = getHiddenSubjects().slice();

        if (editingSubjectOldName) {
            var oldName = editingSubjectOldName;
            var isBuiltin = BUILTIN_SUBJECTS.some(function (b) { return b.key === oldName; });
            if (isBuiltin) {
                if (raw !== oldName) {
                    if (hidden.indexOf(oldName) === -1) hidden.push(oldName);
                    custom.push({ name: raw, color: selectedSwatchColor });
                } else {
                    colors[oldName] = selectedSwatchColor;
                }
            } else {
                var idx = custom.findIndex(function (c) { return (typeof c === 'string' ? c : c.name) === oldName; });
                if (idx !== -1) custom[idx] = { name: raw, color: selectedSwatchColor };
                else custom.push({ name: raw, color: selectedSwatchColor });
                delete colors[oldName];
            }
            colors[raw] = selectedSwatchColor;
            persistSubjectPrefs(custom, colors, hidden);
            if (currentFocusSubject === oldName && (!API.getState().startedAt)) {
                currentFocusSubject = raw;
                API.setSubject(raw);
            }
        } else {
            var exists = getSubjectList().some(function (s) { return s.name.toLowerCase() === raw.toLowerCase(); });
            if (exists) { showToast(t('timer.subjectErrDup'), 'error'); return; }
            var hi = hidden.indexOf(raw);
            if (hi !== -1) hidden.splice(hi, 1);
            var isB = BUILTIN_SUBJECTS.some(function (b) { return b.key.toLowerCase() === raw.toLowerCase(); });
            if (!isB) {
                custom.push({ name: raw, color: selectedSwatchColor });
            }
            colors[raw] = selectedSwatchColor;
            persistSubjectPrefs(custom, colors, hidden);
        }

        closeAllSheets(false);
        renderHome();
        if (focusOpen) syncFocusAll();
        showToast(t('timer.subjectSavedToast'), 'success');
    }

    function removeSubjectByName(name) {
        if (!name) return;
        if (!confirm(t('timer.subjectDeleteConfirm', { subject: subjText(name) }))) return;
        var custom = getStoredCustomSubjects().slice();
        var colors = Object.assign({}, getStoredColorMap());
        var hidden = getHiddenSubjects().slice();
        var isBuiltin = BUILTIN_SUBJECTS.some(function (b) { return b.key === name; });
        if (isBuiltin) {
            if (hidden.indexOf(name) === -1) hidden.push(name);
        } else {
            custom = custom.filter(function (c) { return (typeof c === 'string' ? c : c.name) !== name; });
        }
        delete colors[name];
        persistSubjectPrefs(custom, colors, hidden);
        closeAllSheets(false);
        closeFocusView();
        renderHome();
        showToast(t('timer.subjectDeletedToast'));
    }

    // ---------------- Bind UI Listeners ----------------
    function bindListeners() {
        if ($('scTmHowToBtn')) {
            $('scTmHowToBtn').addEventListener('click', function () {
                Core.haptic('tap');
                openSheet('scTmHowToSheet');
            });
        }

        if ($('scTmSettingsBtn')) {
            $('scTmSettingsBtn').addEventListener('click', function () {
                Core.haptic('tap');
                var np = API.getNotifPrefs ? API.getNotifPrefs() : {};
                if ($('scTmSetTimerNotif')) $('scTmSetTimerNotif').checked = np.timer !== false;
                if ($('scTmSetSound')) $('scTmSetSound').checked = np.sound !== false;
                if ($('scTmSetVibrate')) $('scTmSetVibrate').checked = np.vibrate !== false;
                if ($('scTmSetFocusMusic')) $('scTmSetFocusMusic').checked = API.isSoundOn ? API.isSoundOn() : false;
                var wakeRow = $('scTmWakeLockRow');
                if (wakeRow) {
                    var supported = typeof navigator !== 'undefined' && !!navigator.wakeLock;
                    wakeRow.style.display = supported ? 'flex' : 'none';
                }
                if ($('scTmSetKeepAwake')) $('scTmSetKeepAwake').checked = keepScreenAwake;
                openSheet('scTmSettingsSheet');
            });
        }

        [
            ['scTmSetTimerNotif', 'timer'],
            ['scTmSetSound', 'sound'],
            ['scTmSetVibrate', 'vibrate']
        ].forEach(function (pair) {
            var el = $(pair[0]);
            if (!el) return;
            el.addEventListener('change', function () {
                Core.haptic('tap');
                var patch = {};
                patch[pair[1]] = !!el.checked;
                if (API.saveNotifPrefs) API.saveNotifPrefs(patch);
            });
        });

        if ($('scTmSetFocusMusic')) {
            $('scTmSetFocusMusic').addEventListener('change', function () {
                Core.haptic('tap');
                if (API.setSoundOn) API.setSoundOn(!!this.checked);
                updateAmbientUI();
            });
        }

        if ($('scTmSetKeepAwake')) {
            $('scTmSetKeepAwake').addEventListener('change', function () {
                Core.haptic('tap');
                keepScreenAwake = !!this.checked;
                scStore.set(KEEP_AWAKE_KEY, keepScreenAwake ? '1' : '0');
                syncWakeLock();
            });
        }

        if ($('scTmAddBtn')) $('scTmAddBtn').addEventListener('click', function () { Core.haptic('tap'); openSubjectEditor(''); });
        if ($('scTmEmptyAddBtn')) $('scTmEmptyAddBtn').addEventListener('click', function () { Core.haptic('tap'); openSubjectEditor(''); });
        if ($('scTmSubjSaveBtn')) $('scTmSubjSaveBtn').addEventListener('click', saveSubjectFromSheet);

        if ($('scTmHistoryBtn')) {
            $('scTmHistoryBtn').addEventListener('click', function () {
                Core.haptic('tap');
                if (API.openHistory) API.openHistory();
            });
        }

        // Coffee Break (5m isolated local timer)
        if ($('scTmBreakBtn')) {
            $('scTmBreakBtn').addEventListener('click', function () {
                Core.haptic('tap');
                var st = API.getState();
                if (st && st.startedAt && st.running) {
                    showToast(t('timer.breakBusyToast'), 'error');
                    return;
                }
                renderBreakUI();
                openSheet('scTmBreakSheet');
            });
        }
        if ($('scTmBreakStartBtn')) {
            $('scTmBreakStartBtn').addEventListener('click', function () {
                Core.haptic('tap');
                if (breakState.running) {
                    breakState.running = false;
                    stopBreakInterval();
                } else {
                    if (breakState.remainSec < 1) breakState.remainSec = breakState.totalSec;
                    breakState.endAt = Date.now() + breakState.remainSec * 1000;
                    breakState.running = true;
                    stopBreakInterval();
                    breakTimerInt = setInterval(tickBreak, 250);
                }
                renderBreakUI();
            });
        }
        if ($('scTmBreakResetBtn')) {
            $('scTmBreakResetBtn').addEventListener('click', function () {
                Core.haptic('tap');
                breakState.running = false;
                breakState.remainSec = breakState.totalSec;
                stopBreakInterval();
                renderBreakUI();
            });
        }

        if ($('scTmActiveBanner')) {
            $('scTmActiveBanner').addEventListener('click', function () {
                Core.haptic('tap');
                var st = API.getState();
                openFocusForSubject((st && st.subject) || 'Study');
            });
        }

        // Members collapsible bars (both Home & Focus synced)
        ['Home', 'Focus'].forEach(function (suffix) {
            var toggle = $('scTmMembersToggle' + suffix);
            if (!toggle) return;
            toggle.addEventListener('click', function () {
                Core.haptic('tap');
                membersExpanded = !membersExpanded;
                document.querySelectorAll('.sc-tm-members-box').forEach(function (b) {
                    b.classList.toggle('open', membersExpanded);
                });
                if (membersExpanded && API.refreshLive) {
                    API.refreshLive();
                }
            });
        });

        // Fullscreen Focus header buttons
        if ($('scTmCloseBtn')) {
            $('scTmCloseBtn').addEventListener('click', function () {
                Core.haptic('tap');
                handleCloseIntent();
            });
        }

        if ($('scTmShareBtn')) {
            $('scTmShareBtn').addEventListener('click', function () {
                Core.haptic('tap');
                if (API.shareCard) API.shareCard();
            });
        }

        if ($('scTmSubjMenuBtn')) {
            $('scTmSubjMenuBtn').addEventListener('click', function () {
                Core.haptic('tap');
                openSheet('scTmSubjMenuSheet');
            });
        }

        if ($('scTmMenuEdit')) {
            $('scTmMenuEdit').addEventListener('click', function () {
                openSubjectEditor(currentFocusSubject);
            });
        }
        if ($('scTmMenuSaveChange')) {
            $('scTmMenuSaveChange').addEventListener('click', function () {
                closeAllSheets(false);
                if (API.saveChange) API.saveChange();
                closeFocusView();
            });
        }
        if ($('scTmMenuDelete')) {
            $('scTmMenuDelete').addEventListener('click', function () {
                removeSubjectByName(currentFocusSubject);
            });
        }

        // Close-confirm actions
        if ($('scTmCloseSaveFinish')) {
            $('scTmCloseSaveFinish').addEventListener('click', function () {
                closeAllSheets(false);
                var st = API.getState();
                var subj = (st && st.subject) || currentFocusSubject || 'Study';
                var el = API.getElapsedSec();
                if (API.saveFinish) API.saveFinish();
                if (el >= 1) showCelebrateOverlay(subj, el);
                else closeFocusView();
            });
        }
        if ($('scTmCloseMinimize')) {
            $('scTmCloseMinimize').addEventListener('click', function () {
                closeAllSheets(false);
                closeFocusView();
            });
        }
        if ($('scTmCloseDiscard')) {
            $('scTmCloseDiscard').addEventListener('click', function () {
                closeAllSheets(false);
                if (API.reset) API.reset();
                closeFocusView();
            });
        }

        // Hours +/- & Presets
        if ($('scTmMinus1h')) {
            $('scTmMinus1h').addEventListener('click', function () {
                var st = API.getState();
                if (!st || st.startedAt || st.mode === 'stopwatch') return;
                Core.haptic('tap');
                var next = Math.max(300, (st.totalSec || 1500) - 3600);
                API.setDurationSec(next);
                syncPresetChips(next);
            });
        }
        if ($('scTmPlus1h')) {
            $('scTmPlus1h').addEventListener('click', function () {
                var st = API.getState();
                if (!st || st.startedAt || st.mode === 'stopwatch') return;
                Core.haptic('tap');
                var next = Math.min(12 * 3600, (st.totalSec || 1500) + 3600);
                API.setDurationSec(next);
                syncPresetChips(next);
            });
        }
        document.querySelectorAll('#scTmPresetsRow [data-tm-preset]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var st = API.getState();
                if (!st || st.startedAt || st.mode === 'stopwatch') return;
                Core.haptic('tap');
                var sec = Number(btn.getAttribute('data-tm-preset')) || 1500;
                API.setDurationSec(sec);
                syncPresetChips(sec);
            });
        });
        document.querySelectorAll('#scTmRunningAddRow [data-tm-add]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                Core.haptic('tap');
                var sec = Number(btn.getAttribute('data-tm-add')) || 0;
                if (sec === 0) {
                    var v = prompt(t('timer.addCustomPrompt'), '15');
                    if (v === null) return;
                    var m = parseInt(v, 10);
                    if (!m || m < 1 || m > 600) { showToast(t('timer.addCustomRange'), 'error'); return; }
                    sec = m * 60;
                }
                if (API.addTime) API.addTime(sec);
            });
        });

        // Tap center time -> Custom H:M:S Sheet
        if ($('scTmDialReadoutBtn')) {
            $('scTmDialReadoutBtn').addEventListener('click', function () {
                var st = API.getState();
                if (!st || st.startedAt || st.mode === 'stopwatch') return;
                Core.haptic('tap');
                var tot = Math.max(0, st.totalSec || 0);
                if ($('scTmCustomH')) $('scTmCustomH').value = String(Math.floor(tot / 3600));
                if ($('scTmCustomM')) $('scTmCustomM').value = String(Math.floor((tot % 3600) / 60));
                if ($('scTmCustomS')) $('scTmCustomS').value = String(tot % 60);
                openSheet('scTmCustomTimeSheet');
            });
        }
        if ($('scTmCustomApplyBtn')) {
            $('scTmCustomApplyBtn').addEventListener('click', function () {
                var h = Math.min(12, Math.max(0, parseInt($('scTmCustomH').value, 10) || 0));
                var m = Math.min(59, Math.max(0, parseInt($('scTmCustomM').value, 10) || 0));
                var s = Math.min(59, Math.max(0, parseInt($('scTmCustomS').value, 10) || 0));
                var total = Math.min(12 * 3600, h * 3600 + m * 60 + s);
                if (total < 1) { showToast(t('timer.errMinTime'), 'error'); return; }
                Core.haptic('tap');
                API.setDurationSec(total);
                syncPresetChips(total);
                closeAllSheets(false);
            });
        }

        // Mode Segmented Control (Timer | Stopwatch)
        if ($('scTmModeSeg')) {
            $('scTmModeSeg').addEventListener('click', function (ev) {
                var btn = ev.target.closest('.sc-tm-seg-btn');
                if (!btn) return;
                var st = API.getState();
                if (st && st.startedAt) { showToast(t('timer.errNoChangeRunning'), 'error'); return; }
                Core.haptic('tap');
                var nextMode = btn.getAttribute('data-mode') === 'stopwatch' ? 'stopwatch' : 'countdown';
                if (API.setMode) API.setMode(nextMode);
            });
        }

        // 3 Main Action Buttons (Ambient, Start/Pause, Done)
        if ($('scTmAmbientBtn')) {
            $('scTmAmbientBtn').addEventListener('click', function () {
                Core.haptic('tap');
                updateAmbientUI();
                openSheet('scTmAmbientSheet');
            });
        }
        if ($('scTmMainBtn')) {
            $('scTmMainBtn').addEventListener('click', function () {
                var st = API.getState();
                if (!st || !st.startedAt) {
                    if (API.start) API.start();
                } else if (st.running) {
                    if (API.pause) API.pause();
                } else {
                    if (API.resume) API.resume();
                }
            });
        }
        if ($('scTmDoneBtn')) {
            $('scTmDoneBtn').addEventListener('click', function () {
                Core.haptic('tap');
                var st = API.getState();
                if (!st || !st.startedAt) return;
                var el = API.getElapsedSec();
                if (el < 1) {
                    if (API.reset) API.reset();
                    return;
                }
                var subj = st.subject || currentFocusSubject || 'Study';
                if (API.saveFinish) API.saveFinish();
                showCelebrateOverlay(subj, el);
            });
        }

        // Ambient Sound Sheet Listeners
        document.querySelectorAll('#scTmAmbientGrid .sc-tm-amb-tile').forEach(function (tile) {
            tile.addEventListener('click', function () {
                Core.haptic('tap');
                AmbientEngine.setMode(tile.getAttribute('data-amb'));
            });
        });
        if ($('scTmAmbVol')) {
            $('scTmAmbVol').addEventListener('input', function () {
                AmbientEngine.setVol(this.value);
            });
        }
        if ($('scTmAmbMusicToggle')) {
            $('scTmAmbMusicToggle').addEventListener('click', function () {
                Core.haptic('tap');
                var curOn = API.isSoundOn ? API.isSoundOn() : false;
                if (API.setSoundOn) API.setSoundOn(!curOn);
                updateAmbientUI();
            });
        }
        if ($('scTmAmbOpenMusicBtn')) {
            $('scTmAmbOpenMusicBtn').addEventListener('click', function () {
                Core.haptic('tap');
                closeAllSheets(false);
                closeFocusView();
                if (API.openMusic) API.openMusic();
            });
        }
    }

    function handleCloseIntent() {
        var st = API.getState();
        if (st && st.startedAt) {
            var el = API.getElapsedSec();
            if ($('scTmCloseConfirmSub')) {
                $('scTmCloseConfirmSub').textContent = t('timer.closeConfirmSub', { time: I18n.fmtDurationFull(el) });
            }
            if ($('scTmCloseSaveFinish')) {
                $('scTmCloseSaveFinish').style.display = el >= 1 ? '' : 'none';
            }
            openSheet('scTmCloseConfirmSheet');
            return;
        }
        closeFocusView();
    }

    // Track document hidden state on body so CSS wave animation pauses when backgrounded
    document.addEventListener('visibilitychange', function () {
        if (document.body) document.body.classList.toggle('sc-tab-hidden', !!document.hidden);
        syncWakeLock();
    });

    // Public Bridge for study-timer.js
    global.HamjaTimerUI = {
        onTabShown: function () {
            loadCaveatFontOnce();
            renderHome();
            renderMembersDrawer();
            var st = API.getState();
            if (st && st.startedAt && !focusOpen) {
                openFocusForSubject(st.subject || 'Study');
            } else if (focusOpen) {
                syncFocusAll();
            }
        },
        syncAll: function () {
            renderHome();
            if (focusOpen) syncFocusAll();
        },
        syncDisplay: function () {
            syncDialFromState();
            var st = API.getState();
            if ($('scTmBannerTime') && st && st.startedAt) {
                $('scTmBannerTime').textContent = I18n.fmtTime(API.getDisplaySec());
            }
        },
        onSessionComplete: function (subject, elapsedSec) {
            AmbientEngine.setMode('off');
            syncWakeLock();
            showCelebrateOverlay(subject, elapsedSec);
        },
        onLiveUpdated: function (rows) {
            renderMembersDrawer(rows);
        },
        onLiveTick: function () {
            updateMembersClocksFast();
        },
        onLangChanged: function () {
            I18n.applyDOM();
            refreshDialNumerals();
            renderHome();
            renderMembersDrawer();
            if (focusOpen) syncFocusAll();
            renderBreakUI();
        },
        handleBack: function () {
            if (activeSheetId) {
                closeAllSheets(false);
                return true;
            }
            if (focusOpen) {
                handleCloseIntent();
                return true;
            }
            return false;
        }
    };

    bindListeners();
    I18n.applyDOM();
    renderHome();
    renderMembersDrawer();
    var initSt = API.getState();
    if (initSt && initSt.startedAt) {
        loadCaveatFontOnce();
    }
})(window);
