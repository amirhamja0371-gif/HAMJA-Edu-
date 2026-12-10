(function (global) {
    'use strict';

    var Core = global.HamjaCore;
    var I18n = global.HamjaI18n;
    var t = global.t;
    var db = Core.db;
    var FV = Core.FV;
    var $ = Core.$;
    var escapeHtml = Core.escapeHtml;
    var UserCache = Core.UserCache;
    var showToast = Core.showToast;

    var ctx = {
        getUser: function () { return null; },
        getProfile: function () { return null; },
        getFriends: function () { return []; },
        getFriendProfiles: function () { return {}; }
    };

    var activeSubTab = 'feed';
    var currentDateKey = I18n.dhakaDateKey();
    var feedUnsub = null;
    var activeSessionUnsubs = [];
    var reactionUnsubs = {};
    var entries = [];
    var activeRunningSessions = {};
    var reactionsByEntry = {};
    var nudgeCooldown = {};
    var listenersBound = false;
    var liveTickTimer = null;

    var STOPWATCH_STALE_MS = 120000;

    function nowServerMs() {
        return Core.serverNowMs ? Core.serverNowMs() : Date.now();
    }

    function isBasicMode() {
        return !!(global.HamjaDataPolicy && global.HamjaDataPolicy.isBasic());
    }

    function sanitizeSubjectKey(raw) {
        var s = String(raw || 'Study').trim();
        if (!s) s = 'Study';
        return s.replace(/[.\/~*\[\]]+/g, '_').slice(0, 60);
    }

    function detachListeners() {
        if (feedUnsub) {
            try { feedUnsub(); } catch (e) {}
            feedUnsub = null;
        }
        activeSessionUnsubs.forEach(function (unsub) {
            try { unsub(); } catch (e) {}
        });
        activeSessionUnsubs = [];
        activeRunningSessions = {};
        if (liveTickTimer) {
            clearInterval(liveTickTimer);
            liveTickTimer = null;
        }
        Object.keys(reactionUnsubs).forEach(function (uid) {
            try { reactionUnsubs[uid](); } catch (e) {}
        });
        reactionUnsubs = {};
    }

    function computeSessionDisplayInfo(sess, nowMs) {
        if (!sess || !sess.startedAt || sess.status === 'stopped') return null;
        var mode = sess.mode === 'stopwatch' ? 'stopwatch' : 'countdown';
        var accPause = Number(sess.accumulatedPausedMs) || 0;
        var pausedAt = Number(sess.pausedAt) || 0;
        var startedAt = Number(sess.startedAt) || 0;
        if (!startedAt) return null;

        if (mode === 'countdown') {
            var plannedSec = Math.max(1, Number(sess.plannedDurationSec) || Number(sess.durationSec) || 0);
            var effectiveEnd = startedAt + plannedSec * 1000 + accPause;
            if (sess.status === 'completed' || (!pausedAt && nowMs >= effectiveEnd)) {
                return {
                    elapsedSec: plannedSec,
                    isLive: false,
                    effectiveUpdatedAt: Math.min(nowMs, effectiveEnd),
                    dateKey: I18n.dhakaDateKey(effectiveEnd)
                };
            }
            var refNow = pausedAt ? pausedAt : nowMs;
            var elapsedMs = Math.max(0, refNow - startedAt - accPause);
            return {
                elapsedSec: Math.min(plannedSec, Math.floor(elapsedMs / 1000)),
                isLive: !pausedAt,
                effectiveUpdatedAt: nowMs,
                dateKey: I18n.dhakaDateKey(startedAt)
            };
        }

        // Stopwatch mode: respect 2-minute force-close heartbeat timeout
        var lastHb = Number(sess.lastHeartbeat) || startedAt;
        if (sess.status === 'completed' && sess.durationSec) {
            var endTs = Number(sess.endedAt || sess.completedAt || lastHb);
            return {
                elapsedSec: Math.max(0, Math.floor(sess.durationSec)),
                isLive: false,
                effectiveUpdatedAt: endTs,
                dateKey: I18n.dhakaDateKey(endTs)
            };
        }
        if (pausedAt) {
            var pElapsed = Math.max(0, Math.floor((pausedAt - startedAt - accPause) / 1000));
            return {
                elapsedSec: pElapsed,
                isLive: false,
                effectiveUpdatedAt: pausedAt,
                dateKey: I18n.dhakaDateKey(pausedAt)
            };
        }
        if ((nowMs - lastHb) > STOPWATCH_STALE_MS) {
            var staleElapsed = Math.max(0, Math.floor((lastHb - startedAt - accPause) / 1000));
            return {
                elapsedSec: staleElapsed,
                isLive: false,
                effectiveUpdatedAt: lastHb,
                dateKey: I18n.dhakaDateKey(lastHb)
            };
        }
        var liveElapsed = Math.max(0, Math.floor((nowMs - startedAt - accPause) / 1000));
        return {
            elapsedSec: liveElapsed,
            isLive: true,
            effectiveUpdatedAt: nowMs,
            dateKey: I18n.dhakaDateKey(nowMs)
        };
    }

    function getMergedEntries() {
        var byUid = {};
        entries.forEach(function (e) {
            var copy = Object.assign({}, e);
            copy.subjects = Object.assign({}, e.subjects || {});
            byUid[e.uid] = copy;
        });

        var todayDk = I18n.dhakaDateKey(nowServerMs());
        if (currentDateKey !== todayDk) {
            return Object.keys(byUid).map(function (u) { return byUid[u]; });
        }

        var nowMs = nowServerMs();
        var friendMap = ctx.getFriendProfiles() || {};
        var myUid = ctx.getUser() ? ctx.getUser().uid : '';
        var myProf = ctx.getProfile() || {};

        Object.keys(activeRunningSessions).forEach(function (sid) {
            var sess = activeRunningSessions[sid];
            if (!sess || !sess.uid || sess.feedCredited === true) return;
            var prof = sess.uid === myUid ? myProf : (friendMap[sess.uid] || UserCache.peek(sess.uid) || {});
            if (sess.showInFeed === false || (prof && prof.showInFeed === false)) return;

            var info = computeSessionDisplayInfo(sess, nowMs);
            if (!info || info.elapsedSec < 1 || info.dateKey !== todayDk) return;

            var cleanSubj = sanitizeSubjectKey(sess.subject || 'Study');
            if (!byUid[sess.uid]) {
                byUid[sess.uid] = {
                    uid: sess.uid,
                    name: sess.userName || prof.name || 'Student',
                    photoData: prof.photoData || '',
                    streak: prof.streak || 0,
                    totalSec: 0,
                    sessionsCount: 0,
                    lastSubject: sess.subject || 'Study',
                    subjects: {},
                    showInFeed: true,
                    updatedAt: info.effectiveUpdatedAt,
                    _hasLive: info.isLive
                };
            }
            var target = byUid[sess.uid];
            target.totalSec = (Number(target.totalSec) || 0) + info.elapsedSec;
            target.sessionsCount = (Number(target.sessionsCount) || 0) + 1;
            target.subjects[cleanSubj] = (Number(target.subjects[cleanSubj]) || 0) + info.elapsedSec;
            target.lastSubject = sess.subject || target.lastSubject;
            target.updatedAt = Math.max(Number(target.updatedAt) || 0, info.effectiveUpdatedAt);
            if (info.isLive) target._hasLive = true;
        });

        return Object.keys(byUid).map(function (u) { return byUid[u]; }).filter(function (e) {
            return (e.totalSec || 0) > 0;
        });
    }

    function recordSessionToFeed(uid, profile, subject, durationSec, streak) {
        if (!uid || !durationSec || durationSec < 1) return Promise.resolve();
        if (profile && profile.showInFeed === false) return Promise.resolve();

        var dk = I18n.dhakaDateKey();
        var cleanSubj = sanitizeSubjectKey(subject);
        var subjectsPatch = {};
        subjectsPatch[cleanSubj] = FV.increment(durationSec);

        var payload = {
            uid: uid,
            name: (profile && profile.name) || 'Student',
            photoData: (profile && profile.photoData) || '',
            streak: typeof streak === 'number' ? streak : ((profile && profile.streak) || 0),
            totalSec: FV.increment(durationSec),
            sessionsCount: FV.increment(1),
            lastSubject: String(subject || 'Study').trim() || 'Study',
            subjects: subjectsPatch,
            showInFeed: true,
            updatedAt: Date.now()
        };

        return db.collection('studyFeed').doc(dk).collection('entries').doc(uid)
            .set(payload, { merge: true })
            .catch(function () {});
    }

    function applyReactionSnap(entryUid, snap) {
        var counts = { '👏': 0, '🔥': 0, '💪': 0 };
        var myReaction = '';
        var me = ctx.getUser();
        snap.forEach(function (doc) {
            var v = doc.data() || {};
            var em = v.emoji;
            if (em && Object.prototype.hasOwnProperty.call(counts, em)) {
                counts[em]++;
                if (me && doc.id === me.uid) myReaction = em;
            }
        });
        reactionsByEntry[entryUid] = { counts: counts, mine: myReaction };
        updateEntryReactionDom(entryUid);
    }

    function syncReactionListeners(visibleEntries) {
        var nextUids = {};
        visibleEntries.forEach(function (e) { nextUids[e.uid] = true; });

        Object.keys(reactionUnsubs).forEach(function (uid) {
            if (isBasicMode() || !nextUids[uid]) {
                try { reactionUnsubs[uid](); } catch (err) {}
                delete reactionUnsubs[uid];
                if (!nextUids[uid]) delete reactionsByEntry[uid];
            }
        });

        if (isBasicMode()) {
            visibleEntries.slice(0, 15).forEach(function (e) {
                db.collection('studyFeed').doc(currentDateKey)
                    .collection('entries').doc(e.uid).collection('reactions')
                    .get().then(function (snap) {
                        applyReactionSnap(e.uid, snap);
                    }).catch(function () {});
            });
            return;
        }

        visibleEntries.forEach(function (e) {
            if (reactionUnsubs[e.uid]) return;
            reactionUnsubs[e.uid] = db.collection('studyFeed').doc(currentDateKey)
                .collection('entries').doc(e.uid).collection('reactions')
                .onSnapshot(function (snap) {
                    applyReactionSnap(e.uid, snap);
                }, function () {});
        });
    }

    function updateEntryReactionDom(entryUid) {
        var card = document.querySelector('.sc-feed-card[data-feed-uid="' + entryUid + '"]');
        if (!card) return;
        var state = reactionsByEntry[entryUid] || { counts: { '👏': 0, '🔥': 0, '💪': 0 }, mine: '' };
        card.querySelectorAll('.sc-react-btn').forEach(function (btn) {
            var em = btn.getAttribute('data-emoji');
            var count = (state.counts && state.counts[em]) || 0;
            var active = state.mine === em;
            btn.classList.toggle('active', active);
            var cntEl = btn.querySelector('.sc-react-cnt');
            if (cntEl) cntEl.textContent = count > 0 ? I18n.toDigits(count) : '';
        });
    }

    function toggleReaction(entry, emoji) {
        var me = ctx.getUser();
        if (!me || !entry || !entry.uid) return;
        Core.haptic('tap');

        var ref = db.collection('studyFeed').doc(currentDateKey)
            .collection('entries').doc(entry.uid)
            .collection('reactions').doc(me.uid);

        var cur = reactionsByEntry[entry.uid] || { mine: '' };
        if (cur.mine === emoji) {
            ref.delete().then(function () {
                if (isBasicMode()) {
                    var c = reactionsByEntry[entry.uid] && reactionsByEntry[entry.uid].counts;
                    if (c && c[emoji] > 0) c[emoji]--;
                    if (reactionsByEntry[entry.uid]) reactionsByEntry[entry.uid].mine = '';
                    updateEntryReactionDom(entry.uid);
                }
            }).catch(function () {});
            return;
        }

        var profile = ctx.getProfile() || {};
        var myName = profile.name || (me.email || '').split('@')[0] || t('app.studentFallback');
        var isNewReaction = !cur.mine;

        ref.set({
            uid: me.uid,
            emoji: emoji,
            fromName: myName,
            updatedAt: Date.now()
        }).then(function () {
            if (isBasicMode()) {
                if (!reactionsByEntry[entry.uid]) {
                    reactionsByEntry[entry.uid] = { counts: { '👏': 0, '🔥': 0, '💪': 0 }, mine: '' };
                }
                var stR = reactionsByEntry[entry.uid];
                if (stR.mine && stR.counts[stR.mine] > 0) stR.counts[stR.mine]--;
                stR.mine = emoji;
                stR.counts[emoji] = (stR.counts[emoji] || 0) + 1;
                updateEntryReactionDom(entry.uid);
            }
            if (isNewReaction && entry.uid !== me.uid) {
                db.collection('notifications').add({
                    to: entry.uid,
                    type: 'feed_reaction',
                    emoji: emoji,
                    fromUid: me.uid,
                    fromName: myName,
                    title: t('feed.reactNotifTitle', { emoji: emoji, name: myName }),
                    body: t('feed.reactNotifBody', { emoji: emoji }),
                    ts: Date.now(),
                    read: false
                }).catch(function () {});
                if (global.HamjaNotif && typeof global.HamjaNotif.dispatchPush === 'function') {
                    global.HamjaNotif.dispatchPush('feed_reaction', {
                        toUid: entry.uid,
                        emoji: emoji,
                        fromName: myName
                    });
                }
            }
        }).catch(function () {});
    }

    function sendNudge(entry) {
        var me = ctx.getUser();
        if (!me || !entry || !entry.uid || entry.uid === me.uid) return;
        var now = Date.now();
        if (nudgeCooldown[entry.uid] && (now - nudgeCooldown[entry.uid]) < 60000) {
            showToast(t('feed.nudgedToast', { name: entry.displayName || t('app.friendFallback') }));
            return;
        }
        nudgeCooldown[entry.uid] = now;
        Core.haptic('tap');

        var profile = ctx.getProfile() || {};
        var myName = profile.name || (me.email || '').split('@')[0] || t('app.studentFallback');
        var subjText = I18n.subjectLabel(entry.lastSubject || 'Study');

        db.collection('notifications').add({
            to: entry.uid,
            type: 'feed_nudge',
            fromUid: me.uid,
            fromName: myName,
            subject: entry.lastSubject || 'Study',
            title: t('feed.nudgeNotifTitle', { name: myName }),
            body: t('feed.nudgeNotifBody', { subject: subjText }),
            ts: now,
            read: false
        }).then(function () {
            showToast(t('feed.nudgedToast', { name: entry.displayName || t('app.friendFallback') }), 'success');
            if (global.HamjaNotif && typeof global.HamjaNotif.dispatchPush === 'function') {
                global.HamjaNotif.dispatchPush('feed_nudge', {
                    toUid: entry.uid,
                    fromName: myName,
                    subject: entry.lastSubject || 'Study'
                });
            }
        }).catch(function () {});
    }

    function updateDateControls() {
        var today = I18n.dhakaDateKey();
        var y = I18n.dhakaDateKey(Date.now() - 86400000);
        if ($('scFeedDateToday')) $('scFeedDateToday').classList.toggle('active', currentDateKey === today);
        if ($('scFeedDateYesterday')) $('scFeedDateYesterday').classList.toggle('active', currentDateKey === y);
        if ($('scFeedDatePicker')) {
            $('scFeedDatePicker').max = today;
            $('scFeedDatePicker').value = currentDateKey;
        }
        if ($('scFeedDateTitle')) {
            $('scFeedDateTitle').textContent = I18n.formatDateKeyTitle(currentDateKey);
        }
        var profile = ctx.getProfile() || {};
        if ($('scFeedHiddenNotice')) {
            $('scFeedHiddenNotice').style.display = profile.showInFeed === false ? 'flex' : 'none';
        }
        if ($('scFeedBasicHint')) {
            $('scFeedBasicHint').style.display = isBasicMode() ? 'flex' : 'none';
        }
    }

    function renderFeedAndRank() {
        var feedListEl = $('scFeedList');
        var rankListEl = $('scFeedRankList');
        if (!feedListEl || !rankListEl) return;

        updateDateControls();

        var me = ctx.getUser();
        var myUid = me ? me.uid : '';
        var friendMap = ctx.getFriendProfiles() || {};
        var myProfile = ctx.getProfile() || {};
        var mergedEntries = getMergedEntries();

        var enriched = mergedEntries.map(function (raw) {
            var isMe = raw.uid === myUid;
            var prof = isMe ? myProfile : (friendMap[raw.uid] || UserCache.peek(raw.uid) || {});
            var displayName = (prof && prof.name) || raw.name || (isMe ? t('app.you') : t('app.friendFallback'));
            var photoData = (prof && prof.photoData) || raw.photoData || '';
            var online = !isMe && Core.isOnline(prof);
            var subjects = raw.subjects && typeof raw.subjects === 'object' ? raw.subjects : {};
            var subjArr = Object.keys(subjects).map(function (k) {
                return { key: k, label: I18n.subjectLabel(k), sec: Number(subjects[k]) || 0 };
            }).filter(function (x) { return x.sec > 0; });
            subjArr.sort(function (a, b) { return b.sec - a.sec; });

            return Object.assign({}, raw, {
                isMe: isMe,
                displayName: displayName,
                photoData: photoData,
                online: online,
                subjArr: subjArr
            });
        });

        // Feed tab sorted by latest updatedAt; Rank tab sorted by totalSec descending
        var feedSorted = enriched.slice().sort(function (a, b) {
            return (b.updatedAt || 0) - (a.updatedAt || 0);
        });
        var rankSorted = enriched.slice().sort(function (a, b) {
            return (b.totalSec || 0) - (a.totalSec || 0);
        });

        if (!feedSorted.length) {
            var emptyHtml = '<div class="sc-empty" style="padding:36px 16px;">' +
                '<i class="fas fa-book-open-reader"></i>' +
                '<p style="font-weight:700;color:var(--text);margin-bottom:4px;">' + escapeHtml(t('feed.emptyTitle')) + '</p>' +
                '<p>' + escapeHtml(t('feed.emptySub')) + '</p></div>';
            feedListEl.innerHTML = emptyHtml;
            rankListEl.innerHTML = emptyHtml;
            return;
        }

        // Render Feed cards
        feedListEl.innerHTML = '';
        feedSorted.forEach(function (entry) {
            var card = document.createElement('article');
            card.className = 'sc-feed-card' + (entry.isMe ? ' me' : '');
            card.setAttribute('data-feed-uid', entry.uid);

            var topSubjMax = entry.subjArr.length ? entry.subjArr[0].sec : Math.max(1, entry.totalSec || 1);
            var subjHtml = entry.subjArr.slice(0, 5).map(function (s) {
                var pct = Math.max(6, Math.min(100, Math.round((s.sec / topSubjMax) * 100)));
                return '<div class="sc-feed-subj-row">' +
                    '<div class="sc-feed-subj-meta"><span>' + escapeHtml(s.label) + '</span><strong>' + escapeHtml(I18n.fmtDuration(s.sec)) + '</strong></div>' +
                    '<div class="sc-feed-subj-bar"><i style="width:' + pct + '%;"></i></div>' +
                    '</div>';
            }).join('');

            var rState = reactionsByEntry[entry.uid] || { counts: { '👏': 0, '🔥': 0, '💪': 0 }, mine: '' };
            var reactBtnsHtml = ['👏', '🔥', '💪'].map(function (em) {
                var cnt = (rState.counts && rState.counts[em]) || 0;
                var isAct = rState.mine === em;
                return '<button type="button" class="sc-react-btn' + (isAct ? ' active' : '') + '" data-emoji="' + em + '">' +
                    '<span>' + em + '</span>' +
                    '<span class="sc-react-cnt">' + (cnt > 0 ? escapeHtml(I18n.toDigits(cnt)) : '') + '</span>' +
                    '</button>';
            }).join('');

            var actionRight = entry.isMe
                ? '<button type="button" class="sc-share-card-btn" data-feed-share="1"><i class="fas fa-share-nodes"></i> ' + escapeHtml(t('feed.shareBtn')) + '</button>'
                : '<button type="button" class="sc-nudge-btn" data-feed-nudge="1"><i class="fas fa-hand-sparkles"></i> ' + escapeHtml(t('feed.nudgeBtn')) + '</button>';

            card.innerHTML =
                '<div class="sc-feed-card-head">' +
                    '<div class="sc-item-avatar' + (entry.online ? ' online' : '') + '">' + Core.avatarInnerHtml(entry.displayName, entry.photoData) + '</div>' +
                    '<div class="sc-feed-user-meta">' +
                        '<div class="sc-feed-user-name">' + escapeHtml(entry.displayName) +
                            (entry.isMe ? '<span class="sc-dlb-you-tag">' + escapeHtml(t('app.youTag')) + '</span>' : '') +
                        '</div>' +
                        '<div class="sc-feed-user-time">' +
                            escapeHtml(I18n.timeAgo(entry.updatedAt || Date.now())) + ' • ' +
                            escapeHtml(t('feed.sessionsCount', { n: I18n.toDigits(entry.sessionsCount || 1) })) +
                        '</div>' +
                    '</div>' +
                    '<div class="sc-feed-badges">' +
                        '<span class="sc-feed-streak">' + escapeHtml(t('feed.streakBadge', { n: I18n.toDigits(entry.streak || 0) })) + '</span>' +
                    '</div>' +
                '</div>' +
                '<div class="sc-feed-total-pill">' +
                    '<i class="fas fa-clock"></i> ' + escapeHtml(t('feed.totalToday', { time: I18n.fmtDurationFull(entry.totalSec || 0) })) +
                '</div>' +
                (subjHtml ? ('<div class="sc-feed-subjects">' + subjHtml + '</div>') : '') +
                '<div class="sc-feed-actions">' +
                    '<div class="sc-feed-reacts">' + reactBtnsHtml + '</div>' +
                    actionRight +
                '</div>';

            card.querySelectorAll('.sc-react-btn').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    toggleReaction(entry, btn.getAttribute('data-emoji'));
                });
            });
            var nudgeBtn = card.querySelector('[data-feed-nudge]');
            if (nudgeBtn) nudgeBtn.addEventListener('click', function () { sendNudge(entry); });
            var shareBtn = card.querySelector('[data-feed-share]');
            if (shareBtn) shareBtn.addEventListener('click', function () { shareMyCard(entry); });

            feedListEl.appendChild(card);
        });

        // Render Today's Rank tab
        var maxSec = rankSorted.reduce(function (m, r) { return Math.max(m, r.totalSec || 0); }, 1);
        rankListEl.innerHTML = '';
        rankSorted.forEach(function (r, idx) {
            var rank = idx + 1;
            var isTop = rank <= 3;
            var pct = Math.max(4, Math.round(((r.totalSec || 0) / maxSec) * 100));
            var badge = isTop
                ? '<div class="sc-dlb-medal">' + (rank === 1 ? '🥇' : rank === 2 ? '🥈' : '🥉') + '</div>'
                : '<div class="sc-dlb-rank">' + escapeHtml(I18n.toDigits(rank)) + '</div>';
            var subjSummary = r.subjArr.slice(0, 3).map(function (s) {
                return s.label + ' ' + I18n.fmtDuration(s.sec);
            }).join(' • ');

            var row = document.createElement('div');
            row.className = 'sc-dlb-row' + (isTop ? (' rank-' + rank) : '') + (r.isMe ? ' me' : '');
            row.innerHTML = badge +
                '<div class="sc-dlb-info">' +
                    '<div class="sc-dlb-name">' + escapeHtml(r.displayName) +
                        (r.isMe ? '<span class="sc-dlb-you-tag">' + escapeHtml(t('app.youTag')) + '</span>' : '') +
                    '</div>' +
                    '<div class="sc-dlb-subjects">' + escapeHtml(subjSummary || t('dash.lbNoStudy')) + '</div>' +
                    '<div class="sc-dlb-bar"><i style="width:' + pct + '%;"></i></div>' +
                '</div>' +
                '<div class="sc-dlb-total">' + escapeHtml(I18n.fmtDuration(r.totalSec || 0)) + '</div>';
            rankListEl.appendChild(row);
        });
    }

    function subscribeActiveSessionsForToday(me, friends) {
        activeSessionUnsubs.forEach(function (u) { try { u(); } catch (e) {} });
        activeSessionUnsubs = [];
        activeRunningSessions = {};
        if (isBasicMode()) return;
        if (currentDateKey !== I18n.dhakaDateKey(nowServerMs()) || !me) return;

        var uids = [me.uid].concat(Array.isArray(friends) ? friends : []);
        var uniqueUids = [];
        uids.forEach(function (u) { if (u && uniqueUids.indexOf(u) === -1) uniqueUids.push(u); });

        for (var i = 0; i < uniqueUids.length; i += 10) {
            (function (chunk) {
                var unsub = db.collection('studySessions')
                    .where('uid', 'in', chunk)
                    .where('status', '==', 'running')
                    .limit(20)
                    .onSnapshot(function (snap) {
                        var chunkSet = {};
                        chunk.forEach(function (u) { chunkSet[u] = true; });
                        Object.keys(activeRunningSessions).forEach(function (sid) {
                            if (activeRunningSessions[sid] && chunkSet[activeRunningSessions[sid].uid]) {
                                delete activeRunningSessions[sid];
                            }
                        });
                        snap.forEach(function (doc) {
                            var v = doc.data() || {};
                            activeRunningSessions[doc.id] = Object.assign({ id: doc.id }, v);
                        });
                        syncReactionListeners(getMergedEntries());
                        renderFeedAndRank();
                    }, function () {});
                activeSessionUnsubs.push(unsub);
            })(uniqueUids.slice(i, i + 10));
        }

        liveTickTimer = setInterval(function () {
            if (document.hidden || isBasicMode()) return;
            var page = $('scPageFeed');
            if (!page || !page.classList.contains('active')) return;
            if (Object.keys(activeRunningSessions).length > 0) {
                renderFeedAndRank();
            }
        }, 2000);
    }

    function applyFeedEntriesSnap(me, cacheKey, snap) {
        var friends = ctx.getFriends() || [];
        var allowed = {};
        allowed[me.uid] = true;
        friends.forEach(function (f) { allowed[f] = true; });

        var list = [];
        var missingUids = [];
        snap.forEach(function (doc) {
            var v = doc.data() || {};
            var uid = v.uid || doc.id;
            if (!allowed[uid]) return;
            if (v.showInFeed === false) return;
            if ((v.totalSec || 0) <= 0) return;
            v.uid = uid;
            list.push(v);
            if (uid !== me.uid && !UserCache.peek(uid)) missingUids.push(uid);
        });

        entries = list;
        if (Core.scStore && Core.scStore.setJSON) {
            Core.scStore.setJSON(cacheKey, list);
        }
        syncReactionListeners(getMergedEntries());
        renderFeedAndRank();

        if (missingUids.length) {
            UserCache.getMany(missingUids).then(function () {
                renderFeedAndRank();
            }).catch(function () {});
        }
    }

    function subscribeToDate(dateKey) {
        var me = ctx.getUser();
        if (!me) return;
        currentDateKey = dateKey || I18n.dhakaDateKey();
        detachListeners();
        entries = [];

        var cacheKey = 'sc_feed_cache_' + me.uid + '_' + currentDateKey;
        var cachedList = (Core.scStore && Core.scStore.getJSON) ? Core.scStore.getJSON(cacheKey, null) : null;
        var feedListEl = $('scFeedList');
        if (Array.isArray(cachedList) && cachedList.length) {
            entries = cachedList;
            renderFeedAndRank();
        } else if (feedListEl) {
            feedListEl.innerHTML = '<div class="sc-skeleton" style="height:140px;margin-bottom:12px;"></div>' +
                '<div class="sc-skeleton" style="height:140px;"></div>';
        }
        updateDateControls();

        var limitN = isBasicMode() ? 30 : 60;
        var feedQuery = db.collection('studyFeed').doc(currentDateKey).collection('entries').limit(limitN);

        if (isBasicMode()) {
            feedQuery.get().then(function (snap) {
                applyFeedEntriesSnap(me, cacheKey, snap);
            }).catch(function () {
                if (!entries.length) entries = [];
                renderFeedAndRank();
            });
            return;
        }

        feedUnsub = feedQuery.onSnapshot(function (snap) {
            applyFeedEntriesSnap(me, cacheKey, snap);
        }, function () {
            if (!entries.length) entries = [];
            renderFeedAndRank();
        });

        subscribeActiveSessionsForToday(me, ctx.getFriends() || []);
    }

    function setSubTab(tab) {
        activeSubTab = (tab === 'rank') ? 'rank' : 'feed';
        if ($('scFeedTabFeed')) $('scFeedTabFeed').classList.toggle('active', activeSubTab === 'feed');
        if ($('scFeedTabRank')) $('scFeedTabRank').classList.toggle('active', activeSubTab === 'rank');
        if ($('scFeedList')) $('scFeedList').style.display = activeSubTab === 'feed' ? '' : 'none';
        if ($('scFeedRankList')) $('scFeedRankList').style.display = activeSubTab === 'rank' ? '' : 'none';
    }

    function roundRect(c, x, y, w, h, r) {
        c.beginPath();
        c.moveTo(x + r, y);
        c.arcTo(x + w, y, x + w, y + h, r);
        c.arcTo(x + w, y + h, x, y + h, r);
        c.arcTo(x, y + h, x, y, r);
        c.arcTo(x, y, x + w, y, r);
        c.closePath();
    }

    function buildStudyCardDataUrl(entry) {
        var me = ctx.getUser();
        var profile = ctx.getProfile() || {};
        var name = (entry && entry.displayName) || profile.name || (me && (me.email || '').split('@')[0]) || t('app.studentFallback');
        var totalSec = (entry && entry.totalSec) || 0;
        var streak = (entry && typeof entry.streak === 'number') ? entry.streak : (profile.streak || 0);
        var subjArr = (entry && entry.subjArr) || [];

        var canvas = document.createElement('canvas');
        canvas.width = 1080;
        canvas.height = 1350;
        var c = canvas.getContext('2d');

        // Background Gradient
        var grad = c.createLinearGradient(0, 0, 1080, 1350);
        grad.addColorStop(0, '#1E88E5');
        grad.addColorStop(0.55, '#1565C0');
        grad.addColorStop(1, '#0D47A1');
        c.fillStyle = grad;
        c.fillRect(0, 0, 1080, 1350);

        // Decorative Glowing Circles
        c.fillStyle = 'rgba(255,255,255,0.08)';
        c.beginPath(); c.arc(920, 180, 230, 0, Math.PI * 2); c.fill();
        c.beginPath(); c.arc(140, 1180, 260, 0, Math.PI * 2); c.fill();

        // Top Brand Pill
        c.fillStyle = 'rgba(255,255,255,0.16)';
        roundRect(c, 80, 76, 440, 62, 31);
        c.fill();
        c.fillStyle = '#FFFFFF';
        c.font = 'bold 28px "Hind Siliguri", "Inter", sans-serif';
        c.fillText(t('feed.cardBrand'), 112, 117);

        // Date Pill
        var dateTitle = I18n.formatDateKeyTitle(currentDateKey);
        c.font = 'bold 28px "Hind Siliguri", "Inter", sans-serif';
        c.textAlign = 'right';
        c.fillStyle = 'rgba(255,255,255,0.9)';
        c.fillText(dateTitle, 1000, 117);
        c.textAlign = 'left';

        // Main Elevated Card
        c.fillStyle = '#FFFFFF';
        roundRect(c, 72, 190, 936, 1020, 44);
        c.fill();

        // Avatar Circle
        var ax = 190, ay = 305, ar = 66;
        var avGrad = c.createLinearGradient(ax - ar, ay - ar, ax + ar, ay + ar);
        avGrad.addColorStop(0, '#FF9800');
        avGrad.addColorStop(1, '#F57C00');
        c.fillStyle = avGrad;
        c.beginPath(); c.arc(ax, ay, ar, 0, Math.PI * 2); c.fill();
        c.fillStyle = '#FFFFFF';
        c.font = 'bold 48px "Inter", sans-serif';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillText((name[0] || 'H').toUpperCase(), ax, ay);
        c.textAlign = 'left';
        c.textBaseline = 'alphabetic';

        // Name & Headline
        c.fillStyle = '#64748B';
        c.font = 'bold 28px "Hind Siliguri", "Inter", sans-serif';
        c.fillText(t('feed.cardHeadline'), 284, 286);
        c.fillStyle = '#0F172A';
        c.font = 'bold 44px "Hind Siliguri", "Inter", sans-serif';
        c.fillText(name.slice(0, 22), 284, 342);

        // Stat Boxes
        c.fillStyle = '#EFF6FF';
        roundRect(c, 120, 420, 405, 190, 28);
        c.fill();
        c.fillStyle = '#1E88E5';
        c.font = 'bold 26px "Hind Siliguri", "Inter", sans-serif';
        c.fillText(t('feed.cardTotal'), 154, 474);
        c.fillStyle = '#0D47A1';
        c.font = 'bold 52px "Hind Siliguri", "Inter", sans-serif';
        c.fillText(I18n.fmtDurationFull(totalSec), 154, 554);

        c.fillStyle = '#FFF7ED';
        roundRect(c, 555, 420, 405, 190, 28);
        c.fill();
        c.fillStyle = '#EA580C';
        c.font = 'bold 26px "Hind Siliguri", "Inter", sans-serif';
        c.fillText(t('feed.cardStreak'), 589, 474);
        c.fillStyle = '#9A3412';
        c.font = 'bold 52px "Hind Siliguri", "Inter", sans-serif';
        c.fillText('🔥 ' + I18n.toDigits(streak) + ' ' + t('dash.daysUnit'), 589, 554);

        // Subjects Header
        c.fillStyle = '#0F172A';
        c.font = 'bold 32px "Hind Siliguri", "Inter", sans-serif';
        c.fillText(t('feed.cardSubjects'), 120, 686);

        var topMax = subjArr.length ? subjArr[0].sec : 1;
        var y = 735;
        var colors = ['#1E88E5', '#22C55E', '#F97316', '#8B5CF6', '#EC4899'];
        if (!subjArr.length) {
            c.fillStyle = '#94A3B8';
            c.font = '600 28px "Hind Siliguri", "Inter", sans-serif';
            c.fillText(t('dash.lbNoStudy'), 120, y + 30);
        } else {
            subjArr.slice(0, 5).forEach(function (s, i) {
                c.fillStyle = '#1E293B';
                c.font = 'bold 28px "Hind Siliguri", "Inter", sans-serif';
                c.fillText(s.label, 120, y);

                c.textAlign = 'right';
                c.fillStyle = '#16A34A';
                c.fillText(I18n.fmtDuration(s.sec), 960, y);
                c.textAlign = 'left';

                c.fillStyle = '#E2E8F0';
                roundRect(c, 120, y + 16, 840, 18, 9);
                c.fill();

                var barW = Math.max(36, Math.round((s.sec / topMax) * 840));
                c.fillStyle = colors[i % colors.length];
                roundRect(c, 120, y + 16, barW, 18, 9);
                c.fill();

                y += 88;
            });
        }

        // Bottom Motto inside card
        c.fillStyle = '#64748B';
        c.font = '600 26px "Hind Siliguri", "Inter", sans-serif';
        c.textAlign = 'center';
        c.fillText(t('feed.cardFooter'), 540, 1168);

        // Footer watermark
        c.fillStyle = 'rgba(255,255,255,0.88)';
        c.font = 'bold 28px "Hind Siliguri", "Inter", sans-serif';
        c.fillText('Hamja Edu — Study Timer & Circle', 540, 1285);
        c.textAlign = 'left';

        return canvas.toDataURL('image/png');
    }

    function shareMyCard(explicitEntry) {
        Core.haptic('tap');
        var me = ctx.getUser();
        if (!me) return;
        var myEntry = explicitEntry || entries.find(function (e) { return e.uid === me.uid; });
        var dataUrl = buildStudyCardDataUrl(myEntry);
        var timeStr = I18n.fmtDurationFull((myEntry && myEntry.totalSec) || 0);
        var shareText = t('feed.shareText', { time: timeStr });

        if (global.AndroidBridge && typeof global.AndroidBridge.shareFeedCardImage === 'function') {
            global.AndroidBridge.shareFeedCardImage(dataUrl, shareText);
            return;
        }
        try {
            var a = document.createElement('a');
            a.href = dataUrl;
            a.download = 'hamja-edu-study-card-' + currentDateKey + '.png';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            showToast(t('feed.shareBtn'), 'success');
        } catch (e) {}
    }

    function bindUiEvents() {
        if (listenersBound) return;
        listenersBound = true;

        if ($('scFeedTabFeed')) $('scFeedTabFeed').addEventListener('click', function () { Core.haptic('tap'); setSubTab('feed'); });
        if ($('scFeedTabRank')) $('scFeedTabRank').addEventListener('click', function () { Core.haptic('tap'); setSubTab('rank'); });

        if ($('scFeedDateToday')) {
            $('scFeedDateToday').addEventListener('click', function () {
                Core.haptic('tap');
                subscribeToDate(I18n.dhakaDateKey());
            });
        }
        if ($('scFeedDateYesterday')) {
            $('scFeedDateYesterday').addEventListener('click', function () {
                Core.haptic('tap');
                subscribeToDate(I18n.dhakaDateKey(Date.now() - 86400000));
            });
        }
        if ($('scFeedDatePicker')) {
            $('scFeedDatePicker').addEventListener('change', function () {
                if (this.value) subscribeToDate(this.value);
            });
        }
        if ($('scFeedRefreshBtn')) {
            $('scFeedRefreshBtn').addEventListener('click', function () {
                Core.haptic('tap');
                refresh();
            });
        }
        if ($('scFeedShareBtn')) {
            $('scFeedShareBtn').addEventListener('click', function () { shareMyCard(); });
        }

        // Pull-to-refresh on Feed area
        var pullArea = $('scFeedPullArea');
        var pullInd = $('scFeedPullIndicator');
        if (pullArea && pullInd) {
            var startY = 0, pulling = false, armed = false;
            pullArea.addEventListener('touchstart', function (e) {
                if (e.touches.length !== 1 || window.scrollY > 8) return;
                startY = e.touches[0].clientY;
                pulling = true;
                armed = false;
            }, { passive: true });
            pullArea.addEventListener('touchmove', function (e) {
                if (!pulling || !e.touches[0]) return;
                var dy = e.touches[0].clientY - startY;
                if (dy > 24 && window.scrollY <= 8) {
                    var clamped = Math.min(64, Math.round(dy * 0.45));
                    pullInd.style.height = clamped + 'px';
                    pullInd.style.opacity = String(Math.min(1, clamped / 48));
                    armed = clamped >= 48;
                }
            }, { passive: true });
            pullArea.addEventListener('touchend', function () {
                if (!pulling) return;
                pulling = false;
                if (armed) {
                    refresh();
                }
                pullInd.style.height = '';
                pullInd.style.opacity = '';
                armed = false;
            }, { passive: true });
        }
    }

    function refresh() {
        var btn = $('scFeedRefreshBtn');
        if (btn) btn.classList.add('spinning');
        subscribeToDate(currentDateKey);
        setTimeout(function () { if (btn) btn.classList.remove('spinning'); }, 750);
    }

    function init(options) {
        ctx = Object.assign(ctx, options || {});
        bindUiEvents();
        setSubTab(activeSubTab);
        currentDateKey = I18n.dhakaDateKey();
        if (ctx.getUser()) {
            subscribeToDate(currentDateKey);
        }
    }

    if (global.HamjaDataPolicy && typeof global.HamjaDataPolicy.onChange === 'function') {
        global.HamjaDataPolicy.onChange(function () {
            if (ctx.getUser()) {
                subscribeToDate(currentDateKey);
            } else {
                updateDateControls();
            }
        });
    }

    function onLangChanged() {
        if (ctx.getUser()) {
            renderFeedAndRank();
        } else {
            updateDateControls();
        }
    }

    global.HamjaFeed = {
        init: init,
        loadDate: subscribeToDate,
        refresh: refresh,
        recordSessionToFeed: recordSessionToFeed,
        setSubTab: setSubTab,
        shareMyCard: shareMyCard,
        onLangChanged: onLangChanged,
        reset: detachListeners
    };
})(window);
