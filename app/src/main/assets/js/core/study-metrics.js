(function (global) {
    'use strict';

    var DHAKA_OFFSET_MS = 6 * 3600 * 1000;
    var STALE_HEARTBEAT_MS = 120000;

    function pad2(n) {
        return String(n < 10 ? '0' + n : n);
    }

    function toMillis(val) {
        if (global.HamjaCore && typeof global.HamjaCore.getMessageTime === 'function') {
            return global.HamjaCore.getMessageTime(val);
        }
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
            return 0;
        }
        if (typeof val === 'string') {
            var trimmed = val.trim();
            if (!trimmed) return 0;
            if (/^\d+(\.\d+)?$/.test(trimmed)) return toMillis(Number(trimmed));
            var parsed = Date.parse(trimmed);
            return (isFinite(parsed) && parsed > 0) ? Math.round(parsed) : 0;
        }
        return 0;
    }

    function dhakaParts(inputMs) {
        var ms = toMillis(inputMs);
        if (!ms) ms = Date.now();
        var d = new Date(ms + DHAKA_OFFSET_MS);
        var y = d.getUTCFullYear();
        var m = d.getUTCMonth() + 1;
        var day = d.getUTCDate();
        var wd = d.getUTCDay();
        return {
            year: y,
            month: m,
            day: day,
            weekday: wd,
            dateKey: y + '-' + pad2(m) + '-' + pad2(day)
        };
    }

    function dhakaDateKey(input) {
        if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input)) return input;
        if (global.HamjaI18n && typeof global.HamjaI18n.dhakaDateKey === 'function') {
            return global.HamjaI18n.dhakaDateKey(input);
        }
        return dhakaParts(input).dateKey;
    }

    function dhakaDayRangeMs(input) {
        if (global.HamjaI18n && typeof global.HamjaI18n.dhakaDayRangeMs === 'function') {
            return global.HamjaI18n.dhakaDayRangeMs(input);
        }
        var dk = dhakaDateKey(input);
        var p = dk.split('-');
        var startMs = Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])) - DHAKA_OFFSET_MS;
        return { dateKey: dk, startMs: startMs, endMs: startMs + 86400000 - 1 };
    }

    function dhakaYesterdayKey(input) {
        if (global.HamjaI18n && typeof global.HamjaI18n.dhakaYesterdayKey === 'function') {
            return global.HamjaI18n.dhakaYesterdayKey(input);
        }
        var r = dhakaDayRangeMs(input);
        return dhakaDateKey(r.startMs - 12 * 3600 * 1000);
    }

    function dhakaWeekStartMs(input) {
        if (global.HamjaI18n && typeof global.HamjaI18n.dhakaWeekStartMs === 'function') {
            return global.HamjaI18n.dhakaWeekStartMs(input);
        }
        var ms = toMillis(input) || Date.now();
        var p = dhakaParts(ms);
        var r = dhakaDayRangeMs(p.dateKey);
        var daysSinceSat = (p.weekday + 1) % 7;
        return r.startMs - daysSinceSat * 86400000;
    }

    function dhakaMonthStartMs(input) {
        if (global.HamjaI18n && typeof global.HamjaI18n.dhakaMonthStartMs === 'function') {
            return global.HamjaI18n.dhakaMonthStartMs(input);
        }
        var ms = toMillis(input) || Date.now();
        var p = dhakaParts(ms);
        return Date.UTC(p.year, p.month - 1, 1) - DHAKA_OFFSET_MS;
    }

    function sanitizeSubjectKey(raw) {
        var s = String(raw || 'Study').trim();
        if (!s) s = 'Study';
        return s.replace(/[.\/~*\[\]]+/g, '_').slice(0, 60);
    }

    function isExcludedCompletedDoc(v) {
        if (!v || typeof v !== 'object') return true;
        if (v.duplicate === true) return true;
        if (v.status === 'running' || v.status === 'stopped' || v.status === 'cancelled') return true;
        var dur = Number(v.durationSec);
        if (!isFinite(dur) || dur < 1) return true;
        return false;
    }

    function normalizeDocRecord(raw) {
        if (!raw) return null;
        var id = raw.id || '';
        var v = (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) ? raw.data : raw;
        if (isExcludedCompletedDoc(v)) return null;
        var dur = Math.floor(Number(v.durationSec) || 0);
        if (dur < 1) return null;
        var subj = String(v.subject || 'Study').trim() || 'Study';
        var startedAt = toMillis(v.startedAt || v.startedAtServer);
        var completedAt = toMillis(v.completedAt || v.endedAt || v.startedAt);
        var clientKey = String(v.clientSessionKey || v.sessionId || id || '').trim();
        return {
            id: id || clientKey,
            uid: String(v.uid || ''),
            subject: subj,
            subjNorm: subj.toLowerCase(),
            durationSec: dur,
            plannedDurationSec: Math.max(0, Math.floor(Number(v.plannedDurationSec) || dur)),
            startedAt: startedAt,
            completedAt: completedAt,
            mode: v.mode === 'stopwatch' ? 'stopwatch' : 'countdown',
            finalized: v.finalized === true,
            clientSessionKey: clientKey,
            feedCredited: v.feedCredited === true,
            showInFeed: v.showInFeed !== false
        };
    }

    function deduplicateCompletedSessions(rawItems, filterUid) {
        var normalized = [];
        var seenDocIds = {};
        var markedDuplicates = [];

        (rawItems || []).forEach(function (raw) {
            if (!raw) return;
            var id = raw.id || '';
            var v = (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) ? raw.data : raw;
            if (filterUid && v.uid && v.uid !== filterUid) return;
            if (id && seenDocIds[id]) return;
            if (id) seenDocIds[id] = true;
            if (v.duplicate === true) {
                if (id) markedDuplicates.push({ id: id, alreadyMarked: true, durationSec: Math.floor(Number(v.durationSec) || 0) });
                return;
            }
            var item = normalizeDocRecord(raw);
            if (!item) return;
            if (filterUid && !item.uid) item.uid = filterUid;
            normalized.push(item);
        });

        // Deterministic canonical preference: finalized first, has startedAt, earlier completion, lex smaller id
        normalized.sort(function (a, b) {
            if (a.completedAt !== b.completedAt) return a.completedAt - b.completedAt;
            if (a.startedAt !== b.startedAt) return a.startedAt - b.startedAt;
            return String(a.id).localeCompare(String(b.id));
        });

        function prefersCandidate(candidate, existing) {
            if (candidate.finalized !== existing.finalized) return candidate.finalized;
            if ((candidate.startedAt > 0) !== (existing.startedAt > 0)) return candidate.startedAt > 0;
            if (candidate.feedCredited !== existing.feedCredited) return candidate.feedCredited;
            return false;
        }

        var kept = [];
        var duplicates = [];

        normalized.forEach(function (item) {
            var matchIdx = -1;
            for (var i = 0; i < kept.length; i++) {
                var k = kept[i];
                if (k.uid && item.uid && k.uid !== item.uid) continue;

                // Match 1: identical sessionId / clientSessionKey
                if (k.clientSessionKey && item.clientSessionKey && k.clientSessionKey === item.clientSessionKey) {
                    matchIdx = i;
                    break;
                }

                // Match 2: same subject + same durationSec + same start or end timestamp within 2s
                if (k.durationSec === item.durationSec && k.subjNorm === item.subjNorm) {
                    var sameStart = (k.startedAt > 0 && item.startedAt > 0 && Math.abs(k.startedAt - item.startedAt) <= 2000);
                    var sameEnd = (k.completedAt > 0 && item.completedAt > 0 && Math.abs(k.completedAt - item.completedAt) <= 2000);
                    if (sameStart || (sameEnd && (k.startedAt <= 0 || item.startedAt <= 0 || Math.abs(k.startedAt - item.startedAt) <= 2000))) {
                        matchIdx = i;
                        break;
                    }
                }
            }

            if (matchIdx === -1) {
                kept.push(item);
            } else {
                var cur = kept[matchIdx];
                if (prefersCandidate(item, cur)) {
                    duplicates.push(cur);
                    kept[matchIdx] = item;
                } else {
                    duplicates.push(item);
                }
            }
        });

        return {
            kept: kept,
            duplicates: duplicates,
            alreadyMarkedDuplicates: markedDuplicates
        };
    }

    function computeStreakFromDates(dateSet, refTodayKey) {
        if (!dateSet || typeof dateSet !== 'object') return 0;
        var tk = refTodayKey || dhakaDateKey(Date.now());
        var yk = dhakaYesterdayKey(tk);
        var anchor = dateSet[tk] ? tk : (dateSet[yk] ? yk : '');
        if (!anchor) return 0;
        var streak = 0;
        var cur = anchor;
        while (cur && dateSet[cur]) {
            streak++;
            cur = dhakaYesterdayKey(cur);
            if (streak > 3650) break;
        }
        return streak;
    }

    function computeUserStudySummary(rawItems, uid, refNowMs) {
        var nowMs = toMillis(refNowMs) || Date.now();
        var tk = dhakaDateKey(nowMs);
        var weekMs = dhakaWeekStartMs(nowMs);
        var monthMs = dhakaMonthStartMs(nowMs);

        var dedup = deduplicateCompletedSessions(rawItems, uid);
        var keptNewest = dedup.kept.slice().sort(function (a, b) {
            if (b.completedAt !== a.completedAt) return b.completedAt - a.completedAt;
            if (b.startedAt !== a.startedAt) return b.startedAt - a.startedAt;
            return String(b.id).localeCompare(String(a.id));
        });

        var totalSec = 0;
        var weekSec = 0;
        var monthSec = 0;
        var subjectTotals = {};
        var byDate = {};
        var dateSet = {};
        var latestDk = '';
        var completedKeys = {};

        keptNewest.forEach(function (s) {
            if (s.id) completedKeys[s.id] = true;
            if (s.clientSessionKey) completedKeys[s.clientSessionKey] = true;
            var effTs = s.completedAt || s.startedAt || nowMs;
            var dk = dhakaDateKey(effTs);
            dateSet[dk] = true;
            if (!latestDk || dk > latestDk) latestDk = dk;

            totalSec += s.durationSec;
            if (effTs >= weekMs) weekSec += s.durationSec;
            if (effTs >= monthMs) monthSec += s.durationSec;
            subjectTotals[s.subject] = (subjectTotals[s.subject] || 0) + s.durationSec;

            if (!byDate[dk]) {
                byDate[dk] = {
                    dateKey: dk,
                    totalSec: 0,
                    sessionsCount: 0,
                    rawSubjects: {},
                    subjects: {},
                    lastSubject: s.subject,
                    updatedAt: effTs,
                    creditedSessionIds: []
                };
            }
            var b = byDate[dk];
            b.totalSec += s.durationSec;
            b.sessionsCount += 1;
            b.rawSubjects[s.subject] = (b.rawSubjects[s.subject] || 0) + s.durationSec;
            var cs = sanitizeSubjectKey(s.subject);
            b.subjects[cs] = (b.subjects[cs] || 0) + s.durationSec;
            if (effTs >= b.updatedAt) {
                b.updatedAt = effTs;
                b.lastSubject = s.subject;
            }
            var cid = s.clientSessionKey || s.id;
            if (cid && b.creditedSessionIds.indexOf(cid) === -1) {
                b.creditedSessionIds.push(cid);
            }
        });

        var topSubject = null;
        var topMax = 0;
        Object.keys(subjectTotals).forEach(function (k) {
            if (subjectTotals[k] > topMax) {
                topMax = subjectTotals[k];
                topSubject = k;
            }
        });

        var todayBucket = byDate[tk] || {
            dateKey: tk,
            totalSec: 0,
            sessionsCount: 0,
            rawSubjects: {},
            subjects: {},
            lastSubject: '',
            updatedAt: 0,
            creditedSessionIds: []
        };

        return {
            todayKey: tk,
            keptSessions: keptNewest,
            duplicateSessions: dedup.duplicates,
            alreadyMarkedDuplicates: dedup.alreadyMarkedDuplicates,
            totalSec: totalSec,
            totalSessionsCount: keptNewest.length,
            todaySec: todayBucket.totalSec,
            todaySessionsCount: todayBucket.sessionsCount,
            todaySubjects: todayBucket.rawSubjects,
            todayFeedSubjects: todayBucket.subjects,
            weekSec: weekSec,
            monthSec: monthSec,
            subjectTotals: subjectTotals,
            topSubject: topSubject,
            byDate: byDate,
            dateSet: dateSet,
            latestDateKey: latestDk,
            streak: computeStreakFromDates(dateSet, tk),
            completedKeys: completedKeys
        };
    }

    function computeLeaderboardTotals(completedDocs, runningDocs, cutoffMs, curNowMs, dateKeyLimit) {
        var nowMs = toMillis(curNowMs) || Date.now();
        var dedup = deduplicateCompletedSessions(completedDocs, '');
        var totals = {};
        var creditedByUid = {};

        function credit(uid, subj, dur, sid) {
            if (!uid || !dur || dur < 1) return;
            if (!totals[uid]) totals[uid] = { total: 0, subjects: {} };
            totals[uid].total += dur;
            var s = String(subj || 'Study').trim() || 'Study';
            totals[uid].subjects[s] = (totals[uid].subjects[s] || 0) + dur;
            if (sid) {
                if (!creditedByUid[uid]) creditedByUid[uid] = {};
                creditedByUid[uid][sid] = true;
            }
        }

        dedup.kept.forEach(function (item) {
            if (item.completedAt < cutoffMs) return;
            if (dateKeyLimit && dhakaDateKey(item.completedAt) !== dateKeyLimit) return;
            credit(item.uid, item.subject, item.durationSec, item.clientSessionKey || item.id);
        });

        var activeRunningByUid = {};
        (runningDocs || []).forEach(function (raw) {
            if (!raw) return;
            var id = raw.id || '';
            var v = (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) ? raw.data : raw;
            if (v.duplicate === true || v.finalized === true || v.status !== 'running' || !v.uid) return;
            var sid = String(v.clientSessionKey || v.sessionId || id || '').trim();
            if (creditedByUid[v.uid] && ((id && creditedByUid[v.uid][id]) || (sid && creditedByUid[v.uid][sid]))) {
                return;
            }
            var sAt = toMillis(v.startedAt || v.startedAtServer);
            if (!sAt) return;
            var accPause = Number(v.accumulatedPausedMs) || 0;
            var pausedAt = toMillis(v.pausedAt);
            var lastHb = toMillis(v.lastHeartbeat || v.updatedAt) || sAt;
            var mode = v.mode === 'stopwatch' ? 'stopwatch' : 'countdown';

            // Keep only latest running doc per uid unless an unfinalized countdown already ended today
            if (mode === 'countdown') {
                var planned = Math.max(1, Number(v.plannedDurationSec) || 0);
                var effEnd = sAt + planned * 1000 + accPause;
                if (!pausedAt && nowMs >= effEnd && effEnd >= cutoffMs) {
                    if (!dateKeyLimit || dhakaDateKey(effEnd) === dateKeyLimit) {
                        credit(v.uid, v.subject, planned, sid || id);
                    }
                    return;
                }
                if (!pausedAt && (nowMs - lastHb) > STALE_HEARTBEAT_MS) return;
            } else {
                if (!pausedAt && (nowMs - lastHb) > STALE_HEARTBEAT_MS) return;
            }

            if (!activeRunningByUid[v.uid] || sAt > activeRunningByUid[v.uid].sAt) {
                activeRunningByUid[v.uid] = { id: id, v: v, sAt: sAt, pausedAt: pausedAt, lastHb: lastHb, accPause: accPause, mode: mode, sid: sid };
            }
        });

        Object.keys(activeRunningByUid).forEach(function (uid) {
            var r = activeRunningByUid[uid];
            var v = r.v;
            if (r.mode === 'stopwatch') {
                var ref = r.pausedAt ? r.pausedAt : Math.min(nowMs, r.lastHb + STALE_HEARTBEAT_MS);
                if (ref < cutoffMs) return;
                if (dateKeyLimit && dhakaDateKey(ref) !== dateKeyLimit) return;
                var swDur = Math.max(0, Math.floor((ref - r.sAt - r.accPause) / 1000));
                credit(uid, v.subject, swDur, r.sid || r.id);
            } else {
                var planned = Math.max(1, Number(v.plannedDurationSec) || 0);
                var cRef = r.pausedAt ? r.pausedAt : nowMs;
                if (cRef < cutoffMs) return;
                if (dateKeyLimit && dhakaDateKey(cRef) !== dateKeyLimit) return;
                var cDur = Math.min(planned, Math.max(0, Math.floor((cRef - r.sAt - r.accPause) / 1000)));
                credit(uid, v.subject, cDur, r.sid || r.id);
            }
        });

        return totals;
    }

    function detectStuckRunningDocs(rawDocs, activeSessionId, curNowMs, staleMs) {
        var nowMs = toMillis(curNowMs) || Date.now();
        var maxStale = Number(staleMs) > 0 ? Number(staleMs) : STALE_HEARTBEAT_MS;
        var staleDocs = [];
        (rawDocs || []).forEach(function (raw) {
            if (!raw) return;
            var id = raw.id || '';
            var v = (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) ? raw.data : raw;
            if (v.duplicate === true || v.finalized === true || v.status !== 'running') return;
            if (activeSessionId && id === activeSessionId) return;
            var sAt = toMillis(v.startedAt || v.startedAtServer);
            var pausedAt = toMillis(v.pausedAt);
            var lastHb = toMillis(v.lastHeartbeat || v.updatedAt) || sAt;
            var mode = v.mode === 'stopwatch' ? 'stopwatch' : 'countdown';
            if (!sAt) {
                staleDocs.push({ id: id, reason: 'missing_startedAt', data: v });
                return;
            }
            if (mode === 'countdown') {
                var planned = Math.max(1, Number(v.plannedDurationSec) || 0);
                var accPause = Number(v.accumulatedPausedMs) || 0;
                var effEnd = sAt + planned * 1000 + accPause;
                if (!pausedAt && (nowMs >= effEnd || (nowMs - lastHb) > maxStale)) {
                    staleDocs.push({ id: id, reason: nowMs >= effEnd ? 'expired_countdown' : 'stale_heartbeat', data: v });
                } else if (pausedAt && (nowMs - pausedAt) > 12 * 3600 * 1000) {
                    staleDocs.push({ id: id, reason: 'stale_paused', data: v });
                }
            } else {
                if (!pausedAt && (nowMs - lastHb) > maxStale) {
                    staleDocs.push({ id: id, reason: 'stale_stopwatch', data: v });
                } else if (pausedAt && (nowMs - pausedAt) > 12 * 3600 * 1000) {
                    staleDocs.push({ id: id, reason: 'stale_paused', data: v });
                }
            }
        });
        return staleDocs;
    }

    var api = {
        toMillis: toMillis,
        dhakaParts: dhakaParts,
        dhakaDateKey: dhakaDateKey,
        dhakaDayRangeMs: dhakaDayRangeMs,
        dhakaYesterdayKey: dhakaYesterdayKey,
        dhakaWeekStartMs: dhakaWeekStartMs,
        dhakaMonthStartMs: dhakaMonthStartMs,
        sanitizeSubjectKey: sanitizeSubjectKey,
        isExcludedCompletedDoc: isExcludedCompletedDoc,
        deduplicateCompletedSessions: deduplicateCompletedSessions,
        computeStreakFromDates: computeStreakFromDates,
        computeUserStudySummary: computeUserStudySummary,
        computeLeaderboardTotals: computeLeaderboardTotals,
        detectStuckRunningDocs: detectStuckRunningDocs
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    if (global) {
        global.HamjaMetrics = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
