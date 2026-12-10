/**
 * Hamja Edu — Service Worker for PWA Offline Support & Fast Loading
 */

// Import FCM service worker for Web Push notifications
try {
  importScripts('./firebase-messaging-sw.js');
} catch (e) {
  console.warn('[SW] Could not import firebase-messaging-sw.js:', e);
}

const CACHE_NAME = 'hamja-edu-pwa-v3';

const STATIC_ASSETS = [
  './',
  './index.html',
  './study-timer.html',
  './chat.html',
  './manifest.json',
  './firebase-messaging-sw.js',
  './css/tokens.css',
  './css/study-timer.css',
  './css/chat.css',
  './css/call.css',
  './img/hamja_edu_logo.jpg',
  './img/icon-192.png',
  './img/icon-512.png',
  './js/i18n/bn.js',
  './js/i18n/en.js',
  './js/i18n/i18n.js',
  './js/core/firebase-init.js',
  './js/core/data-policy.js',
  './js/auth/auth-ui.js',
  './js/notifications/notif-bridge.js',
  './js/call/video-filters.js',
  './js/call/webrtc-call.js',
  './js/feed/study-feed.js',
  './js/study-timer.js',
  './js/chat/emoji-anim.js',
  './js/chat.js',
  'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css',
  'https://www.gstatic.com/firebasejs/8.10.1/firebase-app.js',
  'https://www.gstatic.com/firebasejs/8.10.1/firebase-auth.js',
  'https://www.gstatic.com/firebasejs/8.10.1/firebase-firestore.js',
  'https://www.gstatic.com/firebasejs/8.10.1/firebase-messaging.js'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS).catch((err) => {
        console.warn('Some assets could not be pre-cached during install:', err);
      });
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // Skip Firestore/Auth/Worker API calls from service worker cache
  if (
    url.hostname.includes('firestore.googleapis.com') ||
    url.hostname.includes('identitytoolkit.googleapis.com') ||
    url.hostname.includes('workers.dev') ||
    req.method !== 'GET'
  ) {
    return;
  }

  // Network-first for HTML pages so updates are received immediately; fallback to cache
  if (req.mode === 'navigate' || req.headers.get('accept')?.includes('text/html')) {
    event.respondWith(
      fetch(req)
        .then((response) => {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
          return response;
        })
        .catch(() => {
          return caches.match(req).then((cached) => {
            return cached || caches.match('./index.html');
          });
        })
    );
    return;
  }

  // Stale-while-revalidate for static assets (CSS, JS, images, fonts)
  event.respondWith(
    caches.match(req).then((cachedResponse) => {
      const fetchPromise = fetch(req)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const clone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
          }
          return networkResponse;
        })
        .catch(() => cachedResponse);

      return cachedResponse || fetchPromise;
    })
  );
});
