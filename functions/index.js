const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { onRequest } = require("firebase-functions/v2/https");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");
const { getAuth } = require("firebase-admin/auth");

initializeApp();
const db = getFirestore();
const messaging = getMessaging();
const auth = getAuth();

const INVALID_TOKEN_CODES = new Set([
    "messaging/registration-token-not-registered",
    "messaging/invalid-registration-token",
    "messaging/invalid-argument"
]);

function normalizeLang(lang) {
    return lang === "en" ? "en" : "bn";
}

function toMillis(val) {
    if (val === null || val === undefined) return 0;
    if (typeof val === "number") {
        if (!Number.isFinite(val) || val <= 0) return 0;
        return val < 1000000000000 ? Math.round(val * 1000) : Math.round(val);
    }
    if (typeof val === "object") {
        if (typeof val.toMillis === "function") {
            try { return Math.round(val.toMillis()); } catch (_) { return 0; }
        }
        if (val instanceof Date) return Math.round(val.getTime());
        const sec = typeof val.seconds === "number" ? val.seconds : (typeof val._seconds === "number" ? val._seconds : null);
        if (sec !== null) {
            const nano = Number(val.nanoseconds || val._nanoseconds || 0) || 0;
            return Math.round(sec * 1000 + nano / 1000000);
        }
    }
    if (typeof val === "string" && /^\d+$/.test(val.trim())) {
        return toMillis(Number(val.trim()));
    }
    return 0;
}

function parseHhMm(str, fallback) {
    try {
        const [h, m] = String(str || "").split(":").map((n) => parseInt(n, 10));
        if (!Number.isFinite(h) || !Number.isFinite(m)) return fallback;
        return Math.max(0, Math.min(23, h)) * 60 + Math.max(0, Math.min(59, m));
    } catch (_) {
        return fallback;
    }
}

function isInDnd(prefs) {
    if (!prefs || !prefs.dndEnabled) return false;
    const startMin = parseHhMm(prefs.dndStart || "23:00", 23 * 60);
    const endMin = parseHhMm(prefs.dndEnd || "06:00", 6 * 60);
    // UTC+6 Dhaka time
    const dhakaDate = new Date(Date.now() + 6 * 3600 * 1000);
    const nowMin = dhakaDate.getUTCHours() * 60 + dhakaDate.getUTCMinutes();
    if (startMin <= endMin) {
        return nowMin >= startMin && nowMin < endMin;
    }
    return nowMin >= startMin || nowMin < endMin;
}

function toBnDigits(str) {
    const map = { 0: "০", 1: "১", 2: "২", 3: "৩", 4: "৪", 5: "৫", 6: "৬", 7: "৭", 8: "৮", 9: "৯" };
    return String(str).replace(/[0-9]/g, (d) => map[d] || d);
}

function formatDuration(sec, lang) {
    const total = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    if (lang === "en") {
        if (h > 0 && m > 0) return `${h}h ${m}m`;
        if (h > 0) return `${h}h`;
        if (m > 0) return `${m}m`;
        return `${total}s`;
    }
    if (h > 0 && m > 0) return `${toBnDigits(h)} ঘণ্টা ${toBnDigits(m)} মিনিট`;
    if (h > 0) return `${toBnDigits(h)} ঘণ্টা`;
    if (m > 0) return `${toBnDigits(m)} মিনিট`;
    return `${toBnDigits(total)} সেকেন্ড`;
}

async function getUserTokens(uid, userData) {
    const tokenSet = new Set();
    if (Array.isArray(userData.fcmTokens)) {
        for (const t of userData.fcmTokens) {
            if (typeof t === "string" && t.trim()) tokenSet.add(t.trim());
        }
    }
    try {
        const subSnap = await db.collection("users").doc(uid).collection("fcmTokens").get();
        subSnap.forEach((doc) => {
            const data = doc.data();
            if (data && data.token && typeof data.token === "string") {
                tokenSet.add(data.token.trim());
            }
        });
    } catch (_) {}
    return Array.from(tokenSet);
}

async function sendToUserTokens(uid, buildPayloadFn) {
    if (!uid) return;
    const userRef = db.collection("users").doc(uid);
    const snap = await userRef.get();
    if (!snap.exists) return;

    const userData = snap.data() || {};
    const tokens = await getUserTokens(uid, userData);
    if (!tokens.length) return;

    const lang = normalizeLang(userData.resolvedLanguage || userData.language);
    const dataPayload = buildPayloadFn(lang, userData);
    if (!dataPayload) return;
    dataPayload.recipientLang = lang;

    const safeData = Object.fromEntries(
        Object.entries(dataPayload).map(([k, v]) => [k, String(v == null ? "" : v).slice(0, 1000)])
    );

    const type = safeData.type || "";
    const isCall = type === "incoming_call" || type === "call_cancel";
    const title = safeData.title || (isCall ? (safeData.callerName || "Call") : "Hamja Edu");
    const body = safeData.body || safeData.messagePreview || safeData.text || "";
    const icon = safeData.icon || "/img/icon-192.png";
    const badge = safeData.badge || "/img/icon-192.png";
    const tag = safeData.tag || (safeData.chatId ? `chat_${safeData.chatId}` : (type ? `hamja_${type}` : "hamja_general"));

    let targetUrl = safeData.url || "";
    if (!targetUrl) {
        if (safeData.openTarget === "chat" || safeData.chatId) {
            targetUrl = safeData.chatId ? `./chat.html?chatId=${encodeURIComponent(safeData.chatId)}` : "./chat.html";
        } else if (safeData.openTarget === "feed") {
            targetUrl = "./study-timer.html#feed";
        } else {
            targetUrl = "./study-timer.html";
        }
    }
    safeData.url = targetUrl;

    const message = {
        tokens,
        data: safeData,
        android: {
            priority: "high",
            ttl: isCall ? 40 * 1000 : 86400 * 1000
        },
        webpush: {
            headers: {
                Urgency: "high"
            },
            notification: {
                title,
                body,
                icon,
                badge,
                tag,
                renotify: true,
                requireInteraction: isCall || type === "timer_complete"
            },
            fcmOptions: {
                link: targetUrl
            }
        }
    };

    if (!isCall && title && body) {
        message.notification = { title, body };
    }

    const res = await messaging.sendEachForMulticast(message);
    const invalidTokens = [];
    res.responses.forEach((resp, idx) => {
        if (!resp.success && resp.error && INVALID_TOKEN_CODES.has(resp.error.code)) {
            invalidTokens.push(tokens[idx]);
        }
    });

    if (invalidTokens.length) {
        await userRef.update({
            fcmTokens: FieldValue.arrayRemove(...invalidTokens)
        }).catch(() => {});

        for (const badToken of invalidTokens) {
            const tokenDocId = "token_" + String(badToken).replace(/[^a-zA-Z0-9_-]/g, "_").slice(-40);
            await userRef.collection("fcmTokens").doc(tokenDocId).delete().catch(() => {});
        }
    }
}

// 1. Instant Chat Message Push Notification
exports.onNewChatMessage = onDocumentCreated(
    {
        document: "chatMeta/{chatId}/messages/{msgId}",
        region: "asia-south1"
    },
    async (event) => {
        const msg = event.data && event.data.data();
        if (!msg || !msg.to || !msg.from || msg.to === msg.from || msg.deleted) return;

        const chatId = event.params.chatId;
        const metaSnap = await db.collection("chatMeta").doc(chatId).get();
        const meta = metaSnap.exists ? (metaSnap.data() || {}) : {};

        if (Array.isArray(meta.muted) && meta.muted.includes(msg.to)) return;
        if (Array.isArray(meta.blockedBy) && meta.blockedBy.length > 0) return;

        const senderSnap = await db.collection("users").doc(msg.from).get();
        const sender = senderSnap.exists ? (senderSnap.data() || {}) : {};
        const senderName = sender.name || sender.username || "Friend";
        const rawPhoto = sender.photoUrl || sender.photoURL || sender.photoData || "";
        const senderPhotoUrl = (typeof rawPhoto === "string" && rawPhoto.startsWith("https://") && rawPhoto.length <= 1000)
            ? rawPhoto : "";

        const replyTo = msg.replyTo && typeof msg.replyTo === "object" ? msg.replyTo : null;
        const isReply = !!(replyTo && (replyTo.messageId || replyTo.id || replyTo.textPreview || replyTo.text));
        const replyToUid = (replyTo && replyTo.from) || "";
        const msgTs = toMillis(msg.ts) || Date.now();
        const msgType = String(msg.type || "text");

        await sendToUserTokens(msg.to, (lang, userData) => {
            const prefs = userData && userData.notifPrefs;
            if (isInDnd(prefs) || (prefs && prefs.chat === false)) return null;

            let textPreview = String(msg.text || msg.caption || "").trim();
            if (!textPreview) {
                if (msgType === "image") textPreview = lang === "en" ? "📷 Sent a photo" : "📷 ছবি পাঠিয়েছে";
                else if (msgType === "audio" || msgType === "voice") textPreview = lang === "en" ? "🎤 Sent a voice message" : "🎤 ভয়েস মেসেজ পাঠিয়েছে";
                else textPreview = lang === "en" ? "Sent a message" : "নতুন মেসেজ পাঠিয়েছেন";
            }
            if (textPreview.length > 180) textPreview = textPreview.slice(0, 177) + "…";
            return {
                type: "chat_message",
                channelId: "chat_messages",
                chatId,
                msgId: event.params.msgId,
                fromUid: msg.from,
                senderUid: msg.from,
                senderName,
                senderPhoto: senderPhotoUrl,
                msgType,
                messageType: msgType,
                text: textPreview,
                messagePreview: textPreview,
                title: senderName,
                body: textPreview,
                ts: msgTs,
                isReply: isReply ? "true" : "false",
                replyToUid,
                openTarget: "chat",
                tag: `chat_${chatId}`
            };
        });
    }
);

// 2. Friend Study Activity Notification
exports.onFriendTimerEvent = onDocumentCreated(
    {
        document: "friendTimerEvents/{eventId}",
        region: "asia-south1"
    },
    async (event) => {
        const ev = event.data && event.data.data();
        if (!ev || !Array.isArray(ev.friendUids) || !ev.friendUids.length) return;

        const isComplete = ev.type === "completion";
        const type = isComplete ? "friend_timer_complete" : "friend_timer_started";
        const studentName = ev.fromName || "Friend";
        const subject = ev.subject || "Study";
        const durationSec = Number(ev.durationSec || 0);

        await Promise.all(
            ev.friendUids
                .filter((uid) => uid && uid !== ev.fromUid)
                .map((uid) =>
                    sendToUserTokens(uid, (lang, userData) => {
                        const prefs = userData && userData.notifPrefs;
                        if (isInDnd(prefs) || (prefs && prefs.friend === false)) return null;
                        const durationFormatted = formatDuration(durationSec, lang);
                        const title = isComplete
                            ? (lang === "en" ? "Friend Study Completed 🎉" : "বন্ধুর পড়া সম্পন্ন 🎉")
                            : (lang === "en" ? `${studentName} started studying 📚` : `${studentName} পড়তে বসেছে, তুমিও বসো! 📚`);
                        const body = isComplete
                            ? (lang === "en" ? `${studentName} completed a ${durationFormatted} session on ${subject} 🎉` : `${studentName} ${subject}-এর ${durationFormatted}-এর স্টাডি সেশন শেষ করেছে 🎉`)
                            : (lang === "en" ? `${subject} — ${durationFormatted} session` : `${subject} — ${durationFormatted}-এর সেশন চলছে`);

                        return {
                            type,
                            channelId: isComplete ? "timer_complete" : "study_activity",
                            eventId: event.params.eventId,
                            fromUid: ev.fromUid || "",
                            fromName: studentName,
                            subject,
                            durationSec,
                            duration: durationFormatted,
                            title,
                            body,
                            openTarget: "feed",
                            tag: `friend_timer_${ev.fromUid || "activity"}`
                        };
                    })
                )
        );
    }
);

// 3. Study Feed Reaction Push Notification
exports.onFeedReactionCreated = onDocumentCreated(
    {
        document: "studyFeed/{dateKey}/entries/{entryUid}/reactions/{reactorUid}",
        region: "asia-south1"
    },
    async (event) => {
        const r = event.data && event.data.data();
        const entryUid = event.params.entryUid;
        const reactorUid = event.params.reactorUid;
        if (!r || !entryUid || entryUid === reactorUid) return;

        const reactorName = r.fromName || "Friend";
        const emojiMap = { clap: "👏", fire: "🔥", muscle: "💪" };
        const emoji = r.emoji || emojiMap[r.type] || "👏";

        await sendToUserTokens(entryUid, (lang) => ({
            type: "feed_reaction",
            channelId: "feed_updates",
            fromUid: reactorUid,
            fromName: reactorName,
            reaction: emoji,
            dateKey: event.params.dateKey,
            title: lang === "en"
                ? `${emoji} ${reactorName} reacted to your study card!`
                : `${emoji} ${reactorName} তোমার স্টাডি কার্ডে রিঅ্যাকশন দিয়েছে!`,
            body: lang === "en"
                ? "Tap to open Today's Study Feed and keep the momentum going."
                : "আজকের Study Feed দেখতে ট্যাপ করো।",
            openTarget: "feed",
            tag: `feed_reaction_${entryUid}`
        }));
    }
);

// 4. General / Challenge / Streak / Feed Nudge Notification Push
exports.onUserNotificationCreated = onDocumentCreated(
    {
        document: "notifications/{notifId}",
        region: "asia-south1"
    },
    async (event) => {
        const n = event.data && event.data.data();
        if (!n || !n.to) return;
        if (n.type === "self_session_complete" || n.type === "feed_reaction" || n.title === "Study Session Completed") return;

        await sendToUserTokens(n.to, (lang) => {
            let title = n.title || "Hamja Edu";
            let body = n.body || "";

            if (n.type === "feed_nudge") {
                const fromName = n.fromName || "Friend";
                title = lang === "en"
                    ? `📚 ${fromName} invited you to study!`
                    : `📚 ${fromName} তোমাকে পড়তে ডাকছে!`;
                body = lang === "en"
                    ? `${fromName} says: "Come study with me now!"`
                    : `${fromName} বলছে: "তুমিও এখন পড়তে বসো!"`;
            } else if (n.type === "friend_request") {
                const fromName = n.fromName || "Someone";
                title = lang === "en" ? "New Friend Request 🤝" : "নতুন ফ্রেন্ড রিকোয়েস্ট 🤝";
                body = lang === "en"
                    ? `${fromName} sent you a friend request.`
                    : `${fromName} আপনাকে বন্ধু হওয়ার রিকোয়েস্ট পাঠিয়েছে।`;
            } else if (n.type === "friend_accept") {
                const fromName = n.fromName || "Someone";
                title = lang === "en" ? "Friend Request Accepted ✅" : "ফ্রেন্ড রিকোয়েস্ট গৃহীত হয়েছে ✅";
                body = lang === "en"
                    ? `${fromName} accepted your friend request.`
                    : `${fromName} আপনার ফ্রেন্ড রিকোয়েস্ট গ্রহণ করেছে।`;
            }

            return {
                type: n.type || "general",
                channelId: n.type === "feed_nudge" ? "feed_updates" : "general",
                title,
                body,
                openTarget: n.target || "dashboard"
            };
        });
    }
);

// 5. Unified HTTP Endpoint for /api/send-push (Single, Multi, and Broadcast)
exports.sendPush = onRequest({ cors: true, region: "asia-south1" }, async (req, res) => {
    if (req.method !== "POST") {
        return res.status(405).json({ error: "Method Not Allowed" });
    }

    try {
        const authHeader = req.headers.authorization || "";
        if (!authHeader.startsWith("Bearer ")) {
            return res.status(401).json({ error: "Missing or invalid Authorization header" });
        }
        const idToken = authHeader.split("Bearer ")[1].trim();
        const decoded = await auth.verifyIdToken(idToken);
        const callerUid = decoded.uid;

        const body = req.body || {};
        const type = body.type || "general";
        const title = body.title || "Hamja Edu";
        const text = body.body || body.text || "";

        let targetUids = [];
        if (body.to === "all" || body.broadcast === true || type === "broadcast") {
            const usersSnap = await db.collection("users").limit(100).get();
            usersSnap.forEach((doc) => targetUids.push(doc.id));
        } else if (Array.isArray(body.uids)) {
            targetUids = body.uids;
        } else if (body.toUid) {
            targetUids = [body.toUid];
        } else {
            targetUids = [callerUid];
        }

        await Promise.all(
            targetUids.map((uid) =>
                sendToUserTokens(uid, (lang) => ({
                    type,
                    title,
                    body: text,
                    openTarget: body.openTarget || "dashboard"
                }))
            )
        );

        return res.json({ ok: true, count: targetUids.length });
    } catch (err) {
        console.error("sendPush error:", err);
        return res.status(500).json({ error: err.message || "Internal error" });
    }
});
