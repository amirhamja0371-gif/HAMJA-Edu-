(function (global) {
    'use strict';

    var Core = global.HamjaCore || {};
    var $ = Core.$ || function (id) { return document.getElementById(id); };
    var scStore = Core.scStore || {
        get: function (k, d) { try { return localStorage.getItem(k) || d; } catch (e) { return d; } },
        set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
    };

    var PREVIEW_ACCENTS = [
        { id: 'aurora', grad: 'linear-gradient(135deg, #8B5CF6, #EC4899)', bn: 'অরোরা', en: 'Aurora' },
        { id: 'rose', grad: 'linear-gradient(135deg, #F43F5E, #BE123C)', bn: 'রোজ', en: 'Rose' },
        { id: 'teal', grad: 'linear-gradient(135deg, #14B8A6, #0F766E)', bn: 'টিল', en: 'Teal' }
    ];

    var currentPageContext = 'home';
    var cachedStatus = null;
    var sheetState = { open: false, itemKey: 'premium_themes', pendingAccent: null };

    function getBridge() {
        try {
            return (global.Android && typeof global.Android === 'object') ? global.Android : null;
        } catch (e) {
            return null;
        }
    }

    function isBn() {
        try {
            if (global.HamjaI18n && typeof global.HamjaI18n.getLang === 'function') {
                return global.HamjaI18n.getLang() !== 'en';
            }
            return (document.documentElement.lang || 'bn') !== 'en';
        } catch (e) {
            return true;
        }
    }

    function tr(key, fallback) {
        try {
            if (typeof global.t === 'function') {
                var val = global.t(key);
                if (val && val !== key) return val;
            }
        } catch (e) {}
        return fallback;
    }

    function localizeDigits(n) {
        var str = String(n);
        if (!isBn()) return str;
        var map = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
        return str.replace(/\d/g, function (d) { return map[Number(d)] || d; });
    }

    function isTimerOrCallBlocked() {
        try {
            if (typeof global.HamjaIsTimerRunning === 'function' && global.HamjaIsTimerRunning()) {
                return true;
            }
            if (global.HamjaCall && typeof global.HamjaCall.isActive === 'function' && global.HamjaCall.isActive()) {
                return true;
            }
            if (currentPageContext === 'focus' || currentPageContext === 'timer' || currentPageContext === 'call' || currentPageContext === 'chat') {
                return true;
            }
        } catch (e) {}
        return false;
    }

    function defaultStatus() {
        return {
            rewardedReady: false,
            networkConnected: true,
            blockedByScreen: false,
            dailyTotalCount: 0,
            dailyTotalLimit: 8,
            canWatchMoreToday: true,
            items: {
                premium_themes: { unlocked: false, progress: 0, target: 1, remainingMinutes: 0, canWatch: true },
                profile_frame: { unlocked: false, progress: 0, target: 3, remainingHours: 0, canWatch: true },
                supporter_badge: {
                    name: isBn() ? 'সাপোর্টার ব্যাজ' : 'Supporter Badge',
                    unlocked: false,
                    permanent: true,
                    progress: 0,
                    target: 10,
                    dailyCount: 0,
                    dailyLimit: 5,
                    dailyLimitReached: false,
                    canWatch: true
                }
            }
        };
    }

    function fetchStatus(forceFresh) {
        if (!forceFresh && cachedStatus) return cachedStatus;
        var def = defaultStatus();
        try {
            var br = getBridge();
            if (br && typeof br.unlockStatusJson === 'function') {
                var raw = br.unlockStatusJson();
                if (raw && raw !== '{}') {
                    var parsed = JSON.parse(raw);
                    if (parsed && parsed.items) {
                        cachedStatus = parsed;
                        return cachedStatus;
                    }
                }
            }
        } catch (e) {}
        cachedStatus = def;
        return cachedStatus;
    }

    function notifyContext(screen) {
        try {
            if (screen && screen !== 'call') {
                currentPageContext = String(screen);
            }
            var br = getBridge();
            if (br && typeof br.setAdContext === 'function') {
                br.setAdContext(String(screen || 'other'));
            }
        } catch (e) {}
    }

    function restorePageContext() {
        notifyContext(currentPageContext || 'home');
    }

    function notifySessionCompleted(durationSec) {
        try {
            var br = getBridge();
            var sec = parseInt(durationSec, 10);
            if (!isNaN(sec) && sec >= 0 && br && typeof br.notifySessionCompletedWithDuration === 'function') {
                br.notifySessionCompletedWithDuration(sec);
            } else if (br && typeof br.notifySessionCompleted === 'function') {
                br.notifySessionCompleted();
            }
        } catch (e) {}
    }

    function openPrivacySettings() {
        try {
            var br = getBridge();
            if (br && typeof br.isPrivacyOptionsRequired === 'function' && br.isPrivacyOptionsRequired()) {
                if (typeof br.showPrivacyOptionsForm === 'function') {
                    br.showPrivacyOptionsForm();
                    return;
                }
            }
            if (typeof global.openModal === 'function') {
                global.openModal('scPrivacyModal');
            } else {
                var modal = $('scPrivacyModal');
                var bg = $('scModalBg');
                if (bg) bg.classList.add('show');
                if (modal) modal.classList.add('show');
            }
            if (Core && typeof Core.showToast === 'function') {
                var bn = isBn();
                Core.showToast(
                    tr(
                        'ads.privacyNotRequiredToast',
                        bn
                            ? 'আপনার অঞ্চলে আলাদা বিজ্ঞাপন-সম্মতি ফর্মের প্রয়োজন নেই — নিচে গোপনীয়তা নীতি দেখুন।'
                            : 'Separate ad consent form is not required in your region — see Privacy Policy below.'
                    ),
                    ''
                );
            }
        } catch (e) {}
    }

    function isRewardActive() {
        try {
            var st = fetchStatus(true);
            return !!(st && st.items && st.items.premium_themes && st.items.premium_themes.unlocked);
        } catch (e) {
            return false;
        }
    }

    function isAccentAllowed(accentId) {
        var isPrem = PREVIEW_ACCENTS.some(function (p) { return p.id === accentId; });
        if (!isPrem) return true;
        return isRewardActive();
    }

    function remainingMinutes() {
        try {
            var st = fetchStatus(false);
            return (st && st.items && st.items.premium_themes && st.items.premium_themes.remainingMinutes) || 0;
        } catch (e) {
            return 0;
        }
    }

    function formatRemaining(mins) {
        var bn = isBn();
        var m = Math.max(1, parseInt(mins, 10) || 0);
        var hrs = Math.floor(m / 60);
        var remM = m % 60;
        if (bn) {
            return hrs > 0
                ? (localizeDigits(hrs) + ' ঘণ্টা ' + (remM > 0 ? localizeDigits(remM) + ' মি.' : '')).trim() + ' বাকি'
                : localizeDigits(remM) + ' মিনিট বাকি';
        }
        return hrs > 0
            ? (hrs + 'h ' + (remM > 0 ? remM + 'm' : '')).trim() + ' left'
            : remM + 'm left';
    }

    function formatRemainingHours(hours) {
        var bn = isBn();
        var h = Math.max(1, parseInt(hours, 10) || 0);
        var days = Math.floor(h / 24);
        var remH = h % 24;
        if (bn) {
            return days > 0
                ? (localizeDigits(days) + ' দিন ' + (remH > 0 ? localizeDigits(remH) + ' ঘ.' : '')).trim() + ' বাকি'
                : localizeDigits(remH) + ' ঘণ্টা বাকি';
        }
        return days > 0
            ? (days + 'd ' + (remH > 0 ? remH + 'h' : '')).trim() + ' left'
            : remH + 'h left';
    }

    function applyPreviewAccent(accentId) {
        try {
            if (!isAccentAllowed(accentId)) {
                openConfirm('premium_themes', accentId);
                return;
            }
            if (Core && typeof Core.applyAppearance === 'function') {
                Core.applyAppearance(null, accentId);
                document.querySelectorAll('#scAccentRow .sc-accent-dot').forEach(function (dot) {
                    dot.classList.toggle('active', dot.getAttribute('data-accent') === accentId);
                });
            }
            renderAll();
            if (Core && typeof Core.showToast === 'function') {
                var bn = isBn();
                Core.showToast(bn ? '🎨 প্রিমিয়াম থিম প্রয়োগ হয়েছে!' : '🎨 Premium theme applied!', 'success');
            }
        } catch (e) {}
    }

    function syncCosmeticsOnDom(status) {
        try {
            var st = status || fetchStatus(false);
            var themesUnlocked = !!(st.items && st.items.premium_themes && st.items.premium_themes.unlocked);
            var frameUnlocked = !!(st.items && st.items.profile_frame && st.items.profile_frame.unlocked);
            var badgeObj = (st.items && st.items.supporter_badge) || {};
            var badgeUnlocked = !!badgeObj.unlocked;

            // 1) Revert expired premium accent back to free default ('blue')
            var cur = scStore.get('hamja_edu_accent', 'blue');
            var isPremCur = PREVIEW_ACCENTS.some(function (p) { return p.id === cur; });
            if (getBridge() && isPremCur && !themesUnlocked) {
                if (Core && typeof Core.applyAppearance === 'function') {
                    Core.applyAppearance(null, 'blue');
                }
            }

            // 2) Update #scAccentRow dots lock visual & active highlight
            var activeAccent = scStore.get('hamja_edu_accent', 'blue');
            document.querySelectorAll('#scAccentRow .sc-accent-dot').forEach(function (dot) {
                var acc = dot.getAttribute('data-accent');
                var isPrem = dot.hasAttribute('data-premium-accent');
                if (isPrem) {
                    dot.classList.toggle('locked', !themesUnlocked);
                    dot.setAttribute(
                        'aria-label',
                        themesUnlocked
                            ? acc
                            : tr('ads.ariaLockedTheme', isBn() ? 'প্রিমিয়াম থিম (বিজ্ঞাপন দেখে আনলক করুন)' : 'Premium theme (watch ad to unlock)')
                    );
                }
                dot.classList.toggle('active', acc === activeAccent);
            });

            // 3) Apply / remove local Golden Profile Frame on user's own avatars
            ['scProfileAvatar', 'scUserAvatar'].forEach(function (id) {
                var av = $(id);
                if (av) av.classList.toggle('sc-avatar-golden-frame', frameUnlocked);
            });

            // 4) Show / hide local Supporter Badge pill on user's own Profile Hero
            var badgeEl = $('scProfileSupporterBadge');
            if (badgeEl) {
                badgeEl.style.display = badgeUnlocked ? 'inline-flex' : 'none';
                var span = badgeEl.querySelector('span');
                if (span) {
                    span.textContent = badgeObj.name || tr('ads.badgeName', isBn() ? 'সাপোর্টার ব্যাজ' : 'Supporter Badge');
                }
            }
        } catch (e) {}
    }

    function openConfirm(itemKey, pendingAccent) {
        try {
            var st = fetchStatus(true);
            var bn = isBn();
            var sheet = $('scUnlockSheet');
            var bg = $('scUnlockBackdrop');
            if (!sheet || !bg) return;

            sheetState.open = true;
            sheetState.itemKey = itemKey || 'premium_themes';
            sheetState.pendingAccent = pendingAccent || null;

            var previewEl = $('scUnlockSheetPreview');
            var titleEl = $('scUnlockSheetTitle');
            var descEl = $('scUnlockSheetDesc');
            var metaEl = $('scUnlockSheetMeta');
            var hintEl = $('scUnlockSheetHint');
            var btn = $('scUnlockConfirmBtn');
            var btnLbl = $('scUnlockConfirmLabel');

            var items = st.items || {};
            var blockedNow = isTimerOrCallBlocked() || !!st.blockedByScreen;
            var adReady = !!st.rewardedReady && !!st.networkConnected;
            var totalCapHit = !st.canWatchMoreToday;

            var canProceed = true;
            var hintMsg = tr('ads.confirmSubtitle', bn ? 'পুরো বিজ্ঞাপন দেখলে পুরস্কার সাথে সাথে যোগ হবে।' : 'Watch the full ad to earn the reward immediately.');

            if (sheetState.itemKey === 'profile_frame') {
                var f = items.profile_frame || { progress: 0, target: 3, unlocked: false };
                if (previewEl) {
                    previewEl.innerHTML =
                        '<div class="sc-avatar sc-avatar-golden-frame" style="width:58px;height:58px;font-size:1.3rem;">★</div>';
                }
                if (titleEl) titleEl.textContent = tr('ads.frameTitle', bn ? 'গোল্ডেন প্রোফাইল ফ্রেম' : 'Golden Profile Frame');
                if (descEl) descEl.textContent = tr('ads.frameDesc', '');
                if (metaEl) {
                    metaEl.innerHTML =
                        '<span class="sc-reward-pill">' + Core.escapeHtml(localizeDigits(f.progress || 0) + '/' + localizeDigits(f.target || 3)) + '</span>' +
                        '<span class="sc-unlock-badge-pill locked">' + Core.escapeHtml(tr('ads.frameNeedAds', '')) + '</span>';
                }
                if (f.unlocked) canProceed = false;
            } else if (sheetState.itemKey === 'supporter_badge') {
                var b = items.supporter_badge || { progress: 0, target: 10, dailyCount: 0, dailyLimit: 5, unlocked: false };
                var badgeName = b.name || tr('ads.badgeName', bn ? 'সাপোর্টার ব্যাজ' : 'Supporter Badge');
                if (previewEl) {
                    previewEl.innerHTML =
                        '<div class="sc-supporter-pill" style="padding:8px 16px;font-size:.9rem;"><i class="fas fa-award"></i> <span>' + Core.escapeHtml(badgeName) + '</span></div>';
                }
                if (titleEl) titleEl.textContent = badgeName;
                if (descEl) descEl.textContent = tr('ads.badgeDesc', '');
                var dailyTxt = tr('ads.badgeDailyInfo', bn ? 'আজকের ব্যাজ বিজ্ঞাপন: {c}/{l}' : 'Today\'s badge ads: {c}/{l}')
                    .replace('{c}', localizeDigits(b.dailyCount || 0))
                    .replace('{l}', localizeDigits(b.dailyLimit || 5));
                if (metaEl) {
                    metaEl.innerHTML =
                        '<span class="sc-reward-pill">' + Core.escapeHtml(localizeDigits(b.progress || 0) + '/' + localizeDigits(b.target || 10)) + '</span>' +
                        '<span class="sc-unlock-badge-pill locked">' + Core.escapeHtml(dailyTxt) + '</span>';
                }
                if (b.unlocked) {
                    canProceed = false;
                } else if (b.dailyLimitReached) {
                    canProceed = false;
                    hintMsg = tr('ads.badgeDailyReached', bn ? 'আজকের ৫টি ব্যাজ বিজ্ঞাপন শেষ — কাল আবার দেখা যাবে' : 'Today\'s 5 badge ads reached');
                }
            } else {
                var tObj = items.premium_themes || { unlocked: false, remainingMinutes: 0 };
                if (previewEl) {
                    previewEl.innerHTML = PREVIEW_ACCENTS.map(function (a) {
                        var ring = (pendingAccent === a.id) ? 'outline:2.5px solid var(--text);outline-offset:2px;' : '';
                        return '<span class="sc-unlock-preview-dot" style="background:' + a.grad + ';' + ring + '" title="' + Core.escapeHtml(bn ? a.bn : a.en) + '"></span>';
                    }).join('');
                }
                if (titleEl) titleEl.textContent = tr('ads.themesTitle', bn ? 'প্রিমিয়াম কালার থিম' : 'Premium Color Themes');
                if (descEl) descEl.textContent = tr('ads.themesDesc', '');
                if (metaEl) {
                    metaEl.innerHTML =
                        '<span class="sc-reward-pill">' +
                        Core.escapeHtml(tObj.unlocked ? formatRemaining(tObj.remainingMinutes) : tr('ads.themesNeedAds', '1 ad = 24h')) +
                        '</span>';
                }
            }

            if (blockedNow) {
                canProceed = false;
                hintMsg = tr('ads.blockedTimerCallHint', bn ? 'টাইমার, কল বা চ্যাট চলাকালীন বিজ্ঞাপন দেখা বন্ধ থাকে।' : 'Ads are paused during timer, call, or chat.');
            } else if (totalCapHit) {
                canProceed = false;
                hintMsg = tr('ads.dailyLimitHint', bn ? 'আজকের সর্বোচ্চ রিওয়ার্ড বিজ্ঞাপন দেখা হয়ে গেছে।' : 'Daily rewarded ad limit reached.');
            } else if (!adReady && canProceed) {
                canProceed = false;
                hintMsg = tr('ads.adUnavailableHint', bn ? 'বিজ্ঞাপন এখন প্রস্তুত নয়, কিছুক্ষণ পর চেষ্টা করুন।' : 'Ad not ready yet, please try again shortly.');
            }

            if (hintEl) hintEl.textContent = hintMsg;
            if (btn) {
                btn.disabled = !canProceed;
                btn.setAttribute('aria-label', tr('ads.ariaWatchAd', bn ? 'বিজ্ঞাপন দেখে আনলক করুন' : 'Watch ad to unlock'));
            }
            if (btnLbl) {
                btnLbl.textContent = (!adReady && !blockedNow && !totalCapHit)
                    ? tr('ads.adLoadingBtn', bn ? 'বিজ্ঞাপন লোড হচ্ছে…' : 'Ad loading…')
                    : tr('ads.watchUnlockBtn', bn ? 'বিজ্ঞাপন দেখে আনলক করুন' : 'Watch Ad to Unlock');
            }
            var cancelBtn = $('scUnlockCancelBtn');
            if (cancelBtn) {
                cancelBtn.textContent = tr('ads.noThanksBtn', bn ? 'না, ধন্যবাদ' : 'No, Thanks');
                cancelBtn.setAttribute('aria-label', tr('ads.ariaNoThanks', bn ? 'না, ধন্যবাদ, বন্ধ করুন' : 'No thanks, close'));
            }

            bg.classList.add('show');
            sheet.classList.add('show');
        } catch (e) {}
    }

    function closeConfirm() {
        try {
            sheetState.open = false;
            var sheet = $('scUnlockSheet');
            var bg = $('scUnlockBackdrop');
            if (sheet) sheet.classList.remove('show');
            if (bg) bg.classList.remove('show');
        } catch (e) {}
    }

    function triggerNativeUnlock(itemKey) {
        try {
            if (isTimerOrCallBlocked()) {
                if (Core && typeof Core.showToast === 'function') {
                    Core.showToast(tr('ads.blockedTimerCallHint', ''), '');
                }
                return;
            }
            var br = getBridge();
            if (br && typeof br.requestUnlock === 'function') {
                br.requestUnlock(itemKey);
            } else if (br && typeof br.requestRewarded === 'function') {
                br.requestRewarded();
            }
        } catch (e) {}
    }

    function buildUnlockCenterHtml(st) {
        var bn = isBn();
        var items = st.items || {};
        var tObj = items.premium_themes || { unlocked: false, remainingMinutes: 0 };
        var fObj = items.profile_frame || { unlocked: false, progress: 0, target: 3, remainingHours: 0 };
        var bObj = items.supporter_badge || { name: tr('ads.badgeName', 'Supporter Badge'), unlocked: false, progress: 0, target: 10, dailyCount: 0, dailyLimit: 5, dailyLimitReached: false };

        var adReady = !!st.rewardedReady && !!st.networkConnected;
        var blockedNow = isTimerOrCallBlocked() || !!st.blockedByScreen;
        var totalCapHit = !st.canWatchMoreToday;
        var curAccent = scStore.get('hamja_edu_accent', 'blue');

        function watchDisabledReason(itemObj) {
            if (blockedNow || totalCapHit || !adReady) return true;
            if (itemObj && itemObj.dailyLimitReached) return true;
            return false;
        }

        // Theme swatches when unlocked
        var themeSwatchesHtml = '';
        if (tObj.unlocked) {
            themeSwatchesHtml = '<div class="sc-reward-swatches" style="margin-top:8px;">';
            PREVIEW_ACCENTS.forEach(function (a) {
                var act = curAccent === a.id ? ' active' : '';
                themeSwatchesHtml +=
                    '<button type="button" class="sc-reward-swatch' + act + '" data-reward-accent="' + a.id + '" aria-label="' + Core.escapeHtml(bn ? a.bn : a.en) + '">' +
                        '<span class="sc-reward-dot" style="background:' + a.grad + ';"></span>' +
                        '<span>' + Core.escapeHtml(bn ? a.bn : a.en) + '</span>' +
                    '</button>';
            });
            themeSwatchesHtml += '</div>';
        }

        var framePct = Math.round(((fObj.progress || 0) / Math.max(1, fObj.target || 3)) * 100);
        var badgePct = Math.round(((bObj.progress || 0) / Math.max(1, bObj.target || 10)) * 100);
        var badgeName = bObj.name || tr('ads.badgeName', bn ? 'সাপোর্টার ব্যাজ' : 'Supporter Badge');
        var badgeDailyText = tr('ads.badgeDailyInfo', bn ? 'আজকের ব্যাজ বিজ্ঞাপন: {c}/{l}' : 'Today\'s badge ads: {c}/{l}')
            .replace('{c}', localizeDigits(bObj.dailyCount || 0))
            .replace('{l}', localizeDigits(bObj.dailyLimit || 5));

        var themeBtnDis = watchDisabledReason(null);
        var frameBtnDis = watchDisabledReason(null) || !!fObj.unlocked;
        var badgeBtnDis = watchDisabledReason(bObj) || !!bObj.unlocked;

        return (
            '<div class="sc-settings-group-title">' + Core.escapeHtml(tr('ads.unlockCenterGroup', bn ? 'প্রিমিয়াম আনলক' : 'Premium Unlocks')) + '</div>' +
            '<div class="sc-card sc-unlock-center-card" id="scUnlockCenterCard">' +
                '<div class="sc-unlock-center-head">' +
                    '<div>' +
                        '<h3 class="sc-card-title" style="margin-bottom:2px;"><i class="fas fa-crown" style="color:#F59E0B;"></i> <span>' + Core.escapeHtml(tr('ads.unlockCenterTitle', bn ? 'আনলক সেন্টার' : 'Unlock Center')) + '</span></h3>' +
                        '<p class="sc-unlock-center-sub">' + Core.escapeHtml(tr('ads.unlockCenterSub', '')) + '</p>' +
                    '</div>' +
                    '<span class="sc-free-chip">' + Core.escapeHtml(tr('ads.freePill', bn ? 'ফ্রি' : 'Free')) + ' ✓</span>' +
                '</div>' +

                '<div class="sc-unlock-list">' +
                    // Free Baseline Card
                    '<div class="sc-unlock-item is-unlocked" style="padding:10px 13px;">' +
                        '<div class="sc-unlock-item-top" style="align-items:center;">' +
                            '<div class="sc-unlock-preview-box" style="width:36px;height:36px;background:rgba(34,197,94,.14);color:#16A34A;"><i class="fas fa-check"></i></div>' +
                            '<div class="sc-unlock-item-info">' +
                                '<div class="sc-unlock-item-title">' + Core.escapeHtml(tr('ads.basicFreeTitle', '')) + ' <span class="sc-free-chip">' + Core.escapeHtml(tr('ads.freePill', bn ? 'ফ্রি' : 'Free')) + '</span></div>' +
                                '<div class="sc-unlock-item-desc">' + Core.escapeHtml(tr('ads.basicFreeSub', '')) + '</div>' +
                            '</div>' +
                        '</div>' +
                    '</div>' +

                    // 1) Premium Themes (1 ad = 24h)
                    '<div class="sc-unlock-item' + (tObj.unlocked ? ' is-unlocked' : '') + '" data-unlock-card="premium_themes">' +
                        '<div class="sc-unlock-item-top">' +
                            '<div class="sc-unlock-preview-box"><i class="fas fa-palette"></i></div>' +
                            '<div class="sc-unlock-item-info">' +
                                '<div class="sc-unlock-item-title">' +
                                    '<span>' + Core.escapeHtml(tr('ads.themesTitle', '')) + '</span>' +
                                    (tObj.unlocked
                                        ? '<span class="sc-unlock-badge-pill active">' + Core.escapeHtml(formatRemaining(tObj.remainingMinutes)) + '</span>'
                                        : '<span class="sc-unlock-badge-pill locked">🔒 ' + Core.escapeHtml(tr('ads.lockedLabel', bn ? 'লক করা' : 'Locked')) + '</span>') +
                                '</div>' +
                                '<div class="sc-unlock-item-desc">' + Core.escapeHtml(tr('ads.themesDesc', '')) + '</div>' +
                                themeSwatchesHtml +
                            '</div>' +
                        '</div>' +
                        '<div class="sc-unlock-item-foot">' +
                            '<span class="sc-unlock-req-note">' + Core.escapeHtml(tr('ads.themesNeedAds', '')) + '</span>' +
                            '<button type="button" class="sc-btn sm sc-unlock-watch-btn" data-open-unlock="premium_themes"' + (themeBtnDis ? ' disabled' : '') + ' aria-label="' + Core.escapeHtml(tr('ads.ariaWatchAd', '')) + '">' +
                                '<i class="fas fa-circle-play"></i> <span>' + Core.escapeHtml(!adReady ? tr('ads.adLoadingBtn', 'Loading…') : (tObj.unlocked ? tr('ads.rewardExtendBtn', '') : tr('ads.rewardUnlockBtn', ''))) + '</span>' +
                            '</button>' +
                        '</div>' +
                    '</div>' +

                    // 2) Profile Frame (3 ads = 7d)
                    '<div class="sc-unlock-item' + (fObj.unlocked ? ' is-unlocked' : '') + '" data-unlock-card="profile_frame">' +
                        '<div class="sc-unlock-item-top">' +
                            '<div class="sc-unlock-preview-box frame-prev"><i class="fas fa-circle-user"></i></div>' +
                            '<div class="sc-unlock-item-info">' +
                                '<div class="sc-unlock-item-title">' +
                                    '<span>' + Core.escapeHtml(tr('ads.frameTitle', '')) + '</span>' +
                                    (fObj.unlocked
                                        ? '<span class="sc-unlock-badge-pill active">' + Core.escapeHtml(formatRemainingHours(fObj.remainingHours)) + '</span>'
                                        : '<span class="sc-unlock-badge-pill locked">🔒 ' + Core.escapeHtml(tr('ads.lockedLabel', bn ? 'লক করা' : 'Locked')) + '</span>') +
                                '</div>' +
                                '<div class="sc-unlock-item-desc">' + Core.escapeHtml(tr('ads.frameDesc', '')) + '</div>' +
                            '</div>' +
                        '</div>' +
                        '<div class="sc-unlock-progress-wrap">' +
                            '<div class="sc-unlock-progress-meta">' +
                                '<span>' + Core.escapeHtml(tr('ads.frameNeedAds', '')) + '</span>' +
                                '<span>' + Core.escapeHtml(localizeDigits(fObj.progress || 0) + '/' + localizeDigits(fObj.target || 3)) + '</span>' +
                            '</div>' +
                            '<div class="sc-unlock-progress-track"><div class="sc-unlock-progress-fill gold" style="width:' + framePct + '%;"></div></div>' +
                        '</div>' +
                        (!fObj.unlocked
                            ? '<div class="sc-unlock-item-foot">' +
                                  '<span class="sc-unlock-req-note">' + Core.escapeHtml(!adReady ? tr('ads.adUnavailableHint', '') : '') + '</span>' +
                                  '<button type="button" class="sc-btn sm sc-unlock-watch-btn" data-open-unlock="profile_frame"' + (frameBtnDis ? ' disabled' : '') + ' aria-label="' + Core.escapeHtml(tr('ads.ariaWatchAd', '')) + '">' +
                                      '<i class="fas fa-circle-play"></i> <span>' + Core.escapeHtml(!adReady ? tr('ads.adLoadingBtn', 'Loading…') : tr('ads.rewardUnlockBtn', '')) + '</span>' +
                                  '</button>' +
                              '</div>'
                            : '') +
                    '</div>' +

                    // 3) Supporter Badge (10 ads = Permanent, max 5/day prod)
                    '<div class="sc-unlock-item' + (bObj.unlocked ? ' is-unlocked' : '') + '" data-unlock-card="supporter_badge">' +
                        '<div class="sc-unlock-item-top">' +
                            '<div class="sc-unlock-preview-box badge-prev"><i class="fas fa-award"></i></div>' +
                            '<div class="sc-unlock-item-info">' +
                                '<div class="sc-unlock-item-title">' +
                                    '<span>' + Core.escapeHtml(badgeName) + '</span>' +
                                    (bObj.unlocked
                                        ? '<span class="sc-unlock-badge-pill active">✓ ' + Core.escapeHtml(tr('ads.unlockedLabel', bn ? 'আনলক করা' : 'Unlocked')) + '</span>'
                                        : '<span class="sc-unlock-badge-pill locked">🔒 ' + Core.escapeHtml(tr('ads.lockedLabel', bn ? 'লক করা' : 'Locked')) + '</span>') +
                                '</div>' +
                                '<div class="sc-unlock-item-desc">' + Core.escapeHtml(tr('ads.badgeDesc', '')) + '</div>' +
                            '</div>' +
                        '</div>' +
                        '<div class="sc-unlock-progress-wrap">' +
                            '<div class="sc-unlock-progress-meta">' +
                                '<span>' + Core.escapeHtml(bObj.dailyLimitReached && !bObj.unlocked ? tr('ads.badgeDailyReached', '') : badgeDailyText) + '</span>' +
                                '<span>' + Core.escapeHtml(localizeDigits(bObj.progress || 0) + '/' + localizeDigits(bObj.target || 10)) + '</span>' +
                            '</div>' +
                            '<div class="sc-unlock-progress-track"><div class="sc-unlock-progress-fill gold" style="width:' + badgePct + '%;"></div></div>' +
                        '</div>' +
                        (!bObj.unlocked
                            ? '<div class="sc-unlock-item-foot">' +
                                  '<span class="sc-unlock-req-note">' + Core.escapeHtml(tr('ads.badgeNeedAds', '')) + '</span>' +
                                  '<button type="button" class="sc-btn sm sc-unlock-watch-btn" data-open-unlock="supporter_badge"' + (badgeBtnDis ? ' disabled' : '') + ' aria-label="' + Core.escapeHtml(tr('ads.ariaWatchAd', '')) + '">' +
                                      '<i class="fas fa-circle-play"></i> <span>' + Core.escapeHtml(!adReady ? tr('ads.adLoadingBtn', 'Loading…') : tr('ads.rewardUnlockBtn', '')) + '</span>' +
                                  '</button>' +
                              '</div>'
                            : '') +
                    '</div>' +
                '</div>' +
            '</div>'
        );
    }

    function buildLegacyCardHtml(compact, st) {
        var bn = isBn();
        var tObj = (st && st.items && st.items.premium_themes) || { unlocked: false, remainingMinutes: 0 };
        var unlocked = !!tObj.unlocked;
        var remMins = unlocked ? (tObj.remainingMinutes || 0) : 0;
        var currentAccent = scStore.get('hamja_edu_accent', 'blue');
        var adReady = !!(st && st.rewardedReady && st.networkConnected);

        var title = tr(
            'ads.rewardTitle',
            bn ? 'বিজ্ঞাপন দেখে ২৪ ঘণ্টার থিম প্রিভিউ আনলক করুন' : 'Watch ad to unlock 24h theme preview'
        );
        var sub = unlocked
            ? tr('ads.rewardUnlockedSub', bn ? '২৪ ঘণ্টার বিশেষ থিম প্রিভিউ চালু আছে' : '24-hour exclusive theme preview is active')
            : tr('ads.rewardSub', bn ? 'ছোট একটি বিজ্ঞাপন দেখলেই ৩টি এক্সক্লুসিভ কালার থিম ২৪ ঘণ্টার জন্য খুলবে।' : 'Watch one short ad to try 3 exclusive color themes for 24 hours.');
        var btnLabel = !adReady
            ? tr('ads.adLoadingBtn', bn ? 'বিজ্ঞাপন লোড হচ্ছে…' : 'Ad loading…')
            : (unlocked
                ? tr('ads.rewardExtendBtn', bn ? 'আরও ২৪ ঘণ্টা বাড়ান' : 'Extend 24h')
                : tr('ads.rewardUnlockBtn', bn ? 'বিজ্ঞাপন দেখুন' : 'Watch Ad'));

        var swatchesHtml = '';
        if (unlocked) {
            swatchesHtml = '<div class="sc-reward-swatches">';
            PREVIEW_ACCENTS.forEach(function (a) {
                var activeClass = currentAccent === a.id ? ' active' : '';
                var lbl = bn ? a.bn : a.en;
                swatchesHtml +=
                    '<button type="button" class="sc-reward-swatch' + activeClass + '" data-reward-accent="' + a.id + '">' +
                        '<span class="sc-reward-dot" style="background:' + a.grad + ';"></span>' +
                        '<span>' + lbl + '</span>' +
                    '</button>';
            });
            swatchesHtml += '</div>';
        }

        return (
            '<div class="sc-reward-card' + (compact ? ' compact' : '') + '">' +
                '<div class="sc-reward-top">' +
                    '<div class="sc-reward-ico"><i class="fas fa-wand-magic-sparkles"></i></div>' +
                    '<div class="sc-reward-copy">' +
                        '<div class="sc-reward-title">' + Core.escapeHtml(title) + '</div>' +
                        '<div class="sc-reward-sub">' + Core.escapeHtml(sub) + '</div>' +
                    '</div>' +
                    (unlocked
                        ? '<span class="sc-reward-pill">' + Core.escapeHtml(formatRemaining(remMins)) + '</span>'
                        : '') +
                '</div>' +
                swatchesHtml +
                '<div class="sc-reward-actions" style="gap:8px;flex-wrap:wrap;">' +
                    (!compact
                        ? '<button type="button" class="sc-btn ghost sm sc-reward-btn" data-jump-unlock-center="1" aria-label="' + Core.escapeHtml(tr('ads.ariaOpenCenter', '')) + '">' +
                              '<i class="fas fa-crown"></i> <span>' + Core.escapeHtml(tr('ads.unlockCenterTitle', bn ? 'আনলক সেন্টার' : 'Unlock Center')) + '</span>' +
                          '</button>'
                        : '') +
                    '<button type="button" class="sc-btn sm sc-reward-btn sc-unlock-watch-btn" data-open-unlock="premium_themes"' + (!adReady ? ' disabled' : '') + ' aria-label="' + Core.escapeHtml(tr('ads.ariaWatchAd', '')) + '">' +
                        '<i class="fas fa-circle-play"></i> <span>' + Core.escapeHtml(btnLabel) + '</span>' +
                    '</button>' +
                '</div>' +
            '</div>'
        );
    }

    function bindInteractiveEvents(container) {
        if (!container) return;
        container.querySelectorAll('[data-open-unlock]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                if (Core && typeof Core.haptic === 'function') Core.haptic('tap');
                var key = btn.getAttribute('data-open-unlock') || 'premium_themes';
                openConfirm(key, null);
            });
        });
        container.querySelectorAll('[data-reward-accent]').forEach(function (sw) {
            sw.addEventListener('click', function () {
                var acc = sw.getAttribute('data-reward-accent');
                if (acc) applyPreviewAccent(acc);
            });
        });
        var jumpBtn = container.querySelector('[data-jump-unlock-center]');
        if (jumpBtn) {
            jumpBtn.addEventListener('click', function () {
                if (Core && typeof Core.haptic === 'function') Core.haptic('tap');
                var profileNav = document.querySelector('.sc-bnav-btn[data-page="profile"], .sc-nav-item[data-page="profile"]');
                if (profileNav) profileNav.click();
                setTimeout(function () {
                    var host = $('scUnlockCenterHost');
                    if (host && host.scrollIntoView) host.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }, 140);
            });
        }
    }

    function renderAll() {
        try {
            var st = fetchStatus(true);
            syncCosmeticsOnDom(st);

            var centerHost = $('scUnlockCenterHost');
            if (centerHost) {
                if (!getBridge()) {
                    centerHost.innerHTML = '';
                } else {
                    centerHost.innerHTML = buildUnlockCenterHtml(st);
                    bindInteractiveEvents(centerHost);
                }
            }

            var adPrivBtn = $('scAdPrivacyBtn');
            if (adPrivBtn) {
                adPrivBtn.style.display = getBridge() ? '' : 'none';
            }

            ['scRewardCardStats', 'scRewardCardSummary'].forEach(function (slotId) {
                var el = $(slotId);
                if (!el) return;
                if (!getBridge()) {
                    el.innerHTML = '';
                    return;
                }
                el.innerHTML = buildLegacyCardHtml(slotId === 'scRewardCardSummary', st);
                bindInteractiveEvents(el);
            });
        } catch (e) {}
    }

    function bindSheetListenersOnce() {
        var bg = $('scUnlockBackdrop');
        var cancel = $('scUnlockCancelBtn');
        var confirm = $('scUnlockConfirmBtn');
        if (bg && !bg.dataset.bound) {
            bg.dataset.bound = '1';
            bg.addEventListener('click', closeConfirm);
        }
        if (cancel && !cancel.dataset.bound) {
            cancel.dataset.bound = '1';
            cancel.addEventListener('click', function () {
                if (Core && typeof Core.haptic === 'function') Core.haptic('tap');
                closeConfirm();
            });
        }
        if (confirm && !confirm.dataset.bound) {
            confirm.dataset.bound = '1';
            confirm.addEventListener('click', function () {
                if (Core && typeof Core.haptic === 'function') Core.haptic('tap');
                var chosenKey = sheetState.itemKey || 'premium_themes';
                closeConfirm();
                triggerNativeUnlock(chosenKey);
            });
        }
    }

    global.onNativeUnlockResult = function (itemKey, justUnlocked, statusJson) {
        try {
            if (statusJson && statusJson !== '{}') {
                cachedStatus = JSON.parse(statusJson);
            } else {
                cachedStatus = null;
            }
            var st = fetchStatus(!cachedStatus);
            renderAll();

            var bn = isBn();
            if (justUnlocked) {
                if (itemKey === 'premium_themes') {
                    var targetAccent = sheetState.pendingAccent;
                    sheetState.pendingAccent = null;
                    if (targetAccent && PREVIEW_ACCENTS.some(function (a) { return a.id === targetAccent; })) {
                        applyPreviewAccent(targetAccent);
                    } else if (Core && typeof Core.showToast === 'function') {
                        Core.showToast(tr('ads.unlockedToast', bn ? '🎉 আনলক হয়েছে!' : '🎉 Unlocked!'), 'success');
                    }
                } else if (itemKey === 'profile_frame') {
                    var av = $('scProfileAvatar');
                    if (av) {
                        av.classList.remove('sc-celebrate-pop');
                        void av.offsetWidth;
                        av.classList.add('sc-celebrate-pop');
                    }
                    if (Core && typeof Core.showToast === 'function') {
                        Core.showToast(tr('ads.frameAppliedToast', bn ? '✨ গোল্ডেন প্রোফাইল ফ্রেম আনলক হয়েছে!' : '✨ Golden Profile Frame unlocked!'), 'success');
                    }
                } else if (itemKey === 'supporter_badge') {
                    var badgeEl = $('scProfileSupporterBadge');
                    if (badgeEl) {
                        badgeEl.classList.remove('sc-celebrate-pop');
                        void badgeEl.offsetWidth;
                        badgeEl.classList.add('sc-celebrate-pop');
                    }
                    if (Core && typeof Core.showToast === 'function') {
                        Core.showToast(tr('ads.badgeUnlockedToast', bn ? '🏅 অভিনন্দন! সাপোর্টার ব্যাজ আনলক হয়েছে!' : '🏅 Congrats! Supporter Badge unlocked!'), 'success');
                    }
                }
            } else {
                var item = st.items && st.items[itemKey];
                if (item && item.target > 1 && Core && typeof Core.showToast === 'function') {
                    var msg = tr('ads.progressToast', bn ? 'অগ্রগতি: {p}/{t}' : 'Progress: {p}/{t}')
                        .replace('{p}', localizeDigits(item.progress || 0))
                        .replace('{t}', localizeDigits(item.target));
                    Core.showToast(msg, 'success');
                }
            }
        } catch (e) {}
    };

    global.onNativeAdReadyState = function (ready) {
        try {
            if (!cachedStatus) cachedStatus = defaultStatus();
            cachedStatus.rewardedReady = !!ready;
            renderAll();
            if (sheetState.open) {
                openConfirm(sheetState.itemKey, sheetState.pendingAccent);
            }
        } catch (e) {}
    };

    global.onNativeRewardEarned = function () {
        renderAll();
    };

    global.onNativeAdStatusMessage = function (message, isError) {
        try {
            if (message && Core && typeof Core.showToast === 'function') {
                Core.showToast(String(message), isError ? 'error' : '');
            }
        } catch (e) {}
    };

    global.HamjaAds = {
        notifyContext: notifyContext,
        restorePageContext: restorePageContext,
        notifySessionCompleted: notifySessionCompleted,
        openPrivacySettings: openPrivacySettings,
        isAccentAllowed: isAccentAllowed,
        openConfirm: openConfirm,
        closeConfirm: closeConfirm,
        sync: renderAll
    };

    function init() {
        bindSheetListenersOnce();
        renderAll();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})(window);
