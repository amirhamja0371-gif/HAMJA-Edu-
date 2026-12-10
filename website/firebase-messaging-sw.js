/**
 * Hamja Edu — Firebase Cloud Messaging Service Worker for Web Push
 * 
 * Handles real-time Web Push notifications even when the browser tab/PWA
 * is completely closed, minimized, or in the background.
 */

/* global importScripts, firebase, clients */

importScripts('https://www.gstatic.com/firebasejs/8.10.1/firebase-app.js');
importScripts('https://www.gstatic.com/firebasejs/8.10.1/firebase-messaging.js');

var firebaseConfig = {
    apiKey: "AIzaSyDOB-P5X884YsPBRUw4lwiE-Lce_8RNp_w",
    authDomain: "guidebookbd.firebaseapp.com",
    projectId: "guidebookbd",
    storageBucket: "guidebookbd.appspot.com",
    messagingSenderId: "219371774452",
    appId: "1:219371774452:web:1ce0bc2501e5fccc0b99a1"
};

if (!firebase.apps || !firebase.apps.length) {
    firebase.initializeApp(firebaseConfig);
}

var messaging = null;
try {
    messaging = firebase.messaging();
} catch (e) {
    console.warn('[FCM-SW] Firebase messaging init failed in SW:', e);
}

function resolveNotificationDetails(payload) {
    payload = payload || {};
    var notif = payload.notification || {};
    var data = payload.data || {};
    var type = data.type || notif.tag || '';

    // Title resolution
    var title = notif.title || data.title || '';
    if (!title) {
        if (type === 'chat_message') {
            title = data.senderName || 'নতুন মেসেজ';
        } else if (type === 'friend_request') {
            title = 'নতুন ফ্রেন্ড রিকোয়েস্ট 🤝';
        } else if (type === 'friend_accept') {
            title = 'ফ্রেন্ড রিকোয়েস্ট গৃহীত ✅';
        } else if (type === 'friend_timer_started') {
            title = (data.fromName || 'বন্ধু') + ' পড়তে বসেছে 📚';
        } else if (type === 'friend_timer_complete') {
            title = 'বন্ধুর পড়া সম্পন্ন 🎉';
        } else if (type === 'timer_complete') {
            title = 'স্টাডি সেশন সম্পন্ন! 🎉';
        } else if (type === 'incoming_call') {
            title = (data.callerName || 'বন্ধু') + ' কল করছেন 📞';
        } else if (type === 'feed_reaction') {
            title = 'স্টাডি ফিড রিঅ্যাকশন 👏';
        } else if (type === 'feed_nudge') {
            title = 'পড়ার আহ্বান! 📖';
        } else {
            title = 'Hamja Edu';
        }
    }

    // Body resolution
    var body = notif.body || data.body || data.text || data.messagePreview || '';
    if (!body) {
        if (type === 'chat_message') {
            body = data.msgType === 'image' ? '📷 ছবি পাঠিয়েছেন'
                 : data.msgType === 'audio' ? '🎤 ভয়েস মেসেজ পাঠিয়েছেন'
                 : 'নতুন মেসেজ এসেছে';
        } else if (type === 'incoming_call') {
            body = 'অডিও কল আসছে...';
        } else if (type === 'friend_timer_started') {
            body = (data.subject || 'পড়া') + ' শুরু হয়েছে, তুমিও বসো!';
        } else if (type === 'friend_timer_complete') {
            body = (data.subject || 'স্টাডি') + ' সেশন সফলভাবে শেষ হয়েছে!';
        } else {
            body = 'অ্যাপ খুলে বিস্তারিত দেখুন।';
        }
    }

    // Icon & Badge resolution
    var icon = notif.icon || data.icon || './img/icon-192.png';
    var badge = notif.badge || data.badge || './img/icon-192.png';

    // Tag resolution for auto-collapse / anti-duplicate stacking
    var tag = notif.tag || data.tag || '';
    if (!tag) {
        if (type === 'chat_message' && data.chatId) {
            tag = 'chat_' + data.chatId;
        } else if (type === 'incoming_call') {
            tag = 'call_' + (data.callId || 'active');
        } else if (type === 'friend_timer_started' || type === 'friend_timer_complete') {
            tag = 'friend_timer_' + (data.fromUid || 'activity');
        } else if (type) {
            tag = 'hamja_' + type;
        } else {
            tag = 'hamja_edu_general';
        }
    }

    // Target navigation link
    var targetUrl = (payload.fcmOptions && payload.fcmOptions.link) ||
                    data.url ||
                    data.link ||
                    '';
    if (!targetUrl) {
        if (type === 'chat_message' || data.openTarget === 'chat') {
            targetUrl = data.chatId ? ('./chat.html?chatId=' + encodeURIComponent(data.chatId)) : './chat.html';
        } else if (type === 'incoming_call' || data.openTarget === 'call') {
            targetUrl = './chat.html';
        } else if (data.openTarget === 'feed') {
            targetUrl = './study-timer.html#feed';
        } else if (data.openTarget === 'friends') {
            targetUrl = './study-timer.html#friends';
        } else if (data.openTarget === 'requests') {
            targetUrl = './study-timer.html#requests';
        } else {
            targetUrl = './study-timer.html';
        }
    }

    var isCall = type === 'incoming_call';
    var isTimer = type === 'timer_complete';

    var actions = [];
    if (type === 'chat_message') {
        actions.push({ action: 'open_chat', title: 'মেসেজ দেখুন' });
    } else if (isTimer) {
        actions.push({ action: 'open_timer', title: 'টাইমার দেখুন' });
    }

    var options = {
        body: body,
        icon: icon,
        badge: badge,
        image: notif.image || data.image || undefined,
        tag: tag,
        renotify: true,
        vibrate: isCall ? [300, 150, 300, 150, 300] : [200, 100, 200],
        requireInteraction: isCall || isTimer,
        actions: actions,
        data: Object.assign({}, data, {
            url: targetUrl,
            receivedAt: Date.now(),
            type: type
        })
    };

    return { title: title, options: options, targetUrl: targetUrl };
}

if (messaging) {
    messaging.onBackgroundMessage(function (payload) {
        try {
            var details = resolveNotificationDetails(payload);
            return self.registration.showNotification(details.title, details.options);
        } catch (err) {
            console.error('[FCM-SW] Error in onBackgroundMessage:', err);
        }
    });
}

// Fallback listener for raw Web Push events
self.addEventListener('push', function (event) {
    try {
        if (!event.data) return;
        var rawJson = null;
        try {
            rawJson = event.data.json();
        } catch (e) {
            // Raw text payload
            var rawText = event.data.text() || 'Hamja Edu Notification';
            event.waitUntil(
                self.registration.showNotification('Hamja Edu', {
                    body: rawText,
                    icon: './img/icon-192.png',
                    badge: './img/icon-192.png',
                    tag: 'hamja_raw_push',
                    renotify: true,
                    data: { url: './study-timer.html' }
                })
            );
            return;
        }

        // Check if FCM already handled this payload (some browsers trigger both)
        if (rawJson && (rawJson.notification || rawJson.data)) {
            var details = resolveNotificationDetails(rawJson);
            event.waitUntil(
                self.registration.showNotification(details.title, details.options)
            );
        }
    } catch (err) {
        console.error('[FCM-SW] Push event error:', err);
    }
});

// Notification click handler: focus open tab or open target URL
self.addEventListener('notificationclick', function (event) {
    event.notification.close();

    var notifData = event.notification.data || {};
    var targetUrl = notifData.url || './study-timer.html';

    event.waitUntil(
        clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (windowClients) {
            // Find if an app window is already open
            for (var i = 0; i < windowClients.length; i++) {
                var client = windowClients[i];
                var clientUrl = client.url || '';
                // If it's our app
                if (clientUrl.indexOf('chat.html') !== -1 || clientUrl.indexOf('study-timer.html') !== -1 || clientUrl.indexOf('index.html') !== -1) {
                    if ('focus' in client) {
                        client.focus();
                        // Inform foreground client of push navigation
                        try {
                            client.postMessage({
                                type: 'HAMJA_PUSH_NAVIGATE',
                                data: notifData
                            });
                        } catch (e) {}
                        return;
                    }
                }
            }
            // If no window is currently open, open a new window
            if (clients.openWindow) {
                return clients.openWindow(targetUrl);
            }
        })
    );
});

self.addEventListener('notificationclose', function (event) {
    // Optional telemetry or cleanup
});
