/**
 * Hamja Edu – Study Timer & Circle
 * Cloudflare Worker for FCM HTTP v1 Push Notifications & Auto-Completion Cron
 * 
 * 100% Free Stack:
 * - Cloudflare Workers Free Tier (100,000 req/day + 1-min cron)
 * - FCM HTTP v1 (Free, directly to Google's FCM servers)
 * - Zero secrets in APK/Web client; Service Account stored only in Worker Secret.
 * 
 * Endpoints:
 * - POST /notify: Client push dispatch (authenticated with Firebase ID Token)
 * - POST /api/send-push: Unified API endpoint for single, multi, and broadcast push
 * - POST /ice-servers: Metered TURN credential dispenser for WebRTC calls
 * - GET  /health: Health check
 * - Cron: 1-minute scheduled triggers for countdown auto-completion & reminders
 */

function getCorsHeaders(request) {
  const origin = request && request.headers ? request.headers.get('Origin') : '';
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

// In-memory caches across warm invocations
let cachedJwks = null;
let cachedJwksExpiry = 0;
let cachedAccessToken = null;
let cachedTokenExpiry = 0;

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: getCorsHeaders(request) });
    }

    const url = new URL(request.url);

    if (url.pathname === '/' || url.pathname === '/health') {
      return jsonResponse({
        status: 'ok',
        service: 'hamja-edu-push',
        timestamp: Date.now(),
        fcm: 'http-v1',
        cron: 'active'
      }, 200, request);
    }

    // Push notification endpoints: POST /notify and POST /api/send-push
    if ((url.pathname === '/notify' || url.pathname === '/api/send-push') && request.method === 'POST') {
      try {
        const authHeader = request.headers.get('Authorization') || '';
        if (!authHeader.startsWith('Bearer ')) {
          return jsonResponse({ error: 'Missing or invalid Authorization header' }, 401, request);
        }
        const idToken = authHeader.substring(7).trim();
        const projectId = env.FIREBASE_PROJECT_ID || 'guidebookbd';

        const decoded = await verifyFirebaseIdToken(idToken, projectId);
        if (!decoded || !decoded.sub) {
          return jsonResponse({ error: 'Unauthorized: Invalid Firebase ID Token' }, 401, request);
        }

        const callerUid = decoded.sub;
        const body = await request.json().catch(() => ({}));
        const result = await handleNotifyRequest(callerUid, body, env);
        return jsonResponse(result, 200, request);
      } catch (err) {
        console.error('Notify error:', err);
        return jsonResponse({ error: err.message || 'Internal error' }, 500, request);
      }
    }

    if (url.pathname === '/ice-servers' && request.method === 'POST') {
      try {
        const authHeader = request.headers.get('Authorization') || '';
        if (!authHeader.startsWith('Bearer ')) {
          return jsonResponse({ ok: false, error: 'Missing or invalid Authorization header' }, 401, request);
        }
        const idToken = authHeader.substring(7).trim();
        const projectId = env.FIREBASE_PROJECT_ID || 'guidebookbd';

        const decoded = await verifyFirebaseIdToken(idToken, projectId);
        if (!decoded || !decoded.sub) {
          return jsonResponse({ ok: false, error: 'Unauthorized: Invalid Firebase ID Token' }, 401, request);
        }

        const turnUser = typeof env.METERED_TURN_USERNAME === 'string' ? env.METERED_TURN_USERNAME.trim() : '';
        const turnPass = typeof env.METERED_TURN_PASSWORD === 'string' ? env.METERED_TURN_PASSWORD.trim() : '';

        if (!turnUser || !turnPass) {
          console.error('Metered TURN secrets missing:', {
            hasUser: Boolean(turnUser),
            hasPass: Boolean(turnPass),
          });
          return jsonResponse({
            ok: false,
            hasTurn: false,
            error: 'TURN credentials not configured in Worker secrets',
          }, 500, request);
        }

        const iceServers = [
          { urls: 'stun:stun.relay.metered.ca:80' },
          { urls: 'stun:stun.l.google.com:19302' },
          {
            urls: 'turn:global.relay.metered.ca:80',
            username: turnUser,
            credential: turnPass,
          },
          {
            urls: 'turn:global.relay.metered.ca:80?transport=tcp',
            username: turnUser,
            credential: turnPass,
          },
          {
            urls: 'turn:global.relay.metered.ca:443',
            username: turnUser,
            credential: turnPass,
          },
          {
            urls: 'turns:global.relay.metered.ca:443?transport=tcp',
            username: turnUser,
            credential: turnPass,
          },
        ];

        return jsonResponse({
          ok: true,
          hasTurn: true,
          provider: 'metered',
          iceServers,
        }, 200, request);
      } catch (err) {
        console.error('ICE servers error:', err);
        return jsonResponse({ ok: false, error: err.message || 'Internal error' }, 500, request);
      }
    }

    return jsonResponse({ error: 'Not Found' }, 404, request);
  },

  async scheduled(event, env, ctx) {
    try {
      console.log('Running Hamja Edu Study Timer Cron...');
      await handleScheduledTimerCheck(env);
      await handleScheduledReminders(env);
    } catch (err) {
      console.error('Scheduled cron error:', err);
    }
  }
};

function jsonResponse(data, status = 200, request = null) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...getCorsHeaders(request), 'Content-Type': 'application/json' },
  });
}

// ============================================================================
// Google OAuth2 & FCM HTTP v1 Implementation (RS256 WebCrypto)
// ============================================================================

function parseServiceAccount(env) {
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON secret is not configured in Cloudflare Worker.');
  }
  try {
    return typeof env.FIREBASE_SERVICE_ACCOUNT_JSON === 'object'
      ? env.FIREBASE_SERVICE_ACCOUNT_JSON
      : JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
  } catch (e) {
    throw new Error('Failed to parse FIREBASE_SERVICE_ACCOUNT_JSON: ' + e.message);
  }
}

async function getGoogleAccessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedAccessToken && cachedTokenExpiry > now + 60) {
    return cachedAccessToken;
  }

  const sa = parseServiceAccount(env);
  const privateKeyPem = sa.private_key;
  const clientEmail = sa.client_email;

  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = {
    iss: clientEmail,
    scope: 'https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    exp: now + 3600,
    iat: now,
  };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const dataToSign = new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`);

  const binaryDer = pemToDer(privateKeyPem);
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    binaryDer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', cryptoKey, dataToSign);
  const jwtAssertion = `${encodedHeader}.${encodedPayload}.${base64UrlEncode(signature)}`;

  const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwtAssertion,
    }),
  });

  if (!tokenResp.ok) {
    const errText = await tokenResp.text();
    throw new Error(`OAuth2 token error (${tokenResp.status}): ${errText}`);
  }

  const tokenData = await tokenResp.json();
  cachedAccessToken = tokenData.access_token;
  cachedTokenExpiry = now + (tokenData.expires_in || 3600);
  return cachedAccessToken;
}

/**
 * Sends FCM HTTP v1 Push Notification with full support for:
 * - notification block: { title, body }
 * - data block: all custom key-values (stringified)
 * - webpush block: { headers: { Urgency: "high" }, fcm_options: { link }, notification: { icon, badge, tag, renotify } }
 * - android block: { priority: "high", ttl }
 */
async function sendFcmMessage(env, token, dataPayload, notifOverride = null) {
  const sa = parseServiceAccount(env);
  const projectId = sa.project_id || env.FIREBASE_PROJECT_ID || 'guidebookbd';
  const accessToken = await getGoogleAccessToken(env);

  const stringData = {};
  for (const [k, v] of Object.entries(dataPayload || {})) {
    if (v !== undefined && v !== null) {
      stringData[k] = typeof v === 'object' ? JSON.stringify(v) : String(v);
    }
  }

  const type = stringData.type || '';
  const isCall = type === 'incoming_call' || type === 'call_cancel';

  const title = notifOverride?.title || stringData.title || (isCall ? (stringData.callerName || 'Call') : 'Hamja Edu');
  const body = notifOverride?.body || stringData.body || stringData.messagePreview || stringData.text || '';
  const icon = notifOverride?.icon || stringData.icon || './img/icon-192.png';
  const badge = notifOverride?.badge || stringData.badge || './img/icon-192.png';

  // Tag for grouping and anti-duplicate auto-collapse
  const tag = notifOverride?.tag || stringData.tag || (stringData.chatId ? `chat_${stringData.chatId}` : (type ? `hamja_${type}` : 'hamja_general'));

  // Target URL for click action
  let targetUrl = notifOverride?.link || stringData.url || stringData.link || '';
  if (!targetUrl) {
    if (stringData.openTarget === 'chat' || stringData.chatId) {
      targetUrl = stringData.chatId ? `./chat.html?chatId=${encodeURIComponent(stringData.chatId)}` : './chat.html';
    } else if (stringData.openTarget === 'feed') {
      targetUrl = './study-timer.html#feed';
    } else if (stringData.openTarget === 'friends') {
      targetUrl = './study-timer.html#friends';
    } else if (stringData.openTarget === 'requests') {
      targetUrl = './study-timer.html#requests';
    } else {
      targetUrl = './study-timer.html';
    }
  }

  // Ensure targetUrl is present in data for service workers and native app
  stringData.url = targetUrl;
  stringData.title = title;
  stringData.body = body;

  const fcmMessage = {
    message: {
      token,
      data: stringData,
      android: {
        priority: 'high',
        ...(isCall ? { ttl: '40s' } : { ttl: '86400s' }),
      },
      webpush: {
        headers: {
          Urgency: 'high',
        },
        notification: {
          title,
          body,
          icon,
          badge,
          tag,
          renotify: true,
          requireInteraction: isCall || type === 'timer_complete',
        },
        fcm_options: {
          link: targetUrl,
        },
      },
    },
  };

  // For non-call messages, include standard top-level notification block
  if (!isCall && title && body) {
    fcmMessage.message.notification = {
      title,
      body,
    };
  }

  const url = `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${accessToken}`,
    },
    body: JSON.stringify(fcmMessage),
  });

  if (resp.ok) {
    return { ok: true };
  }

  const errJson = await resp.json().catch(() => ({}));
  const status = errJson.error?.status || '';
  const errCode = errJson.error?.details?.[0]?.errorCode || '';
  const isInvalidToken =
    resp.status === 404 ||
    resp.status === 400 ||
    status === 'UNREGISTERED' ||
    status === 'INVALID_ARGUMENT' ||
    errCode === 'UNREGISTERED';

  return { ok: false, isInvalidToken, error: errJson };
}

// ============================================================================
// Firebase ID Token Verification (RS256 WebCrypto against Google JWKS)
// ============================================================================

async function fetchGoogleJwks() {
  const now = Date.now();
  if (cachedJwks && cachedJwksExpiry > now) {
    return cachedJwks;
  }
  const url = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
  const resp = await fetch(url);
  if (!resp.ok) throw new Error('Failed to fetch Google JWKS');

  const cacheControl = resp.headers.get('cache-control') || '';
  const match = cacheControl.match(/max-age=(\d+)/);
  const maxAgeSec = match ? parseInt(match[1], 10) : 3600;

  const data = await resp.json();
  cachedJwks = data.keys || [];
  cachedJwksExpiry = now + maxAgeSec * 1000;
  return cachedJwks;
}

async function verifyFirebaseIdToken(token, expectedProjectId) {
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const header = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[0])));
  const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[1])));

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.exp && payload.exp < nowSec) return null;
  if (payload.aud !== expectedProjectId) return null;
  if (payload.iss !== `https://securetoken.google.com/${expectedProjectId}`) return null;
  if (!payload.sub) return null;

  const jwks = await fetchGoogleJwks();
  const jwk = jwks.find((k) => k.kid === header.kid);
  if (!jwk) return null;

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const signedContent = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const signature = base64UrlDecode(parts[2]);

  const isValid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey, signature, signedContent);
  return isValid ? payload : null;
}

// ============================================================================
// Firestore REST API Helpers
// ============================================================================

function getFirestoreBase(env) {
  const sa = parseServiceAccount(env);
  const projectId = sa.project_id || env.FIREBASE_PROJECT_ID || 'guidebookbd';
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
}

async function firestoreGetDoc(env, path) {
  const base = getFirestoreBase(env);
  const token = await getGoogleAccessToken(env);
  const resp = await fetch(`${base}/${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (resp.status === 404) return null;
  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`Firestore get error ${path}: ${err}`);
  }
  const raw = await resp.json();
  return { id: path.split('/').pop(), data: parseFirestoreDoc(raw), updateTime: raw.updateTime };
}

async function firestorePatchDoc(env, path, fields, updateMaskKeys = null) {
  const base = getFirestoreBase(env);
  const token = await getGoogleAccessToken(env);
  const maskQuery = updateMaskKeys
    ? '?' + updateMaskKeys.map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&')
    : '';
  const resp = await fetch(`${base}/${path}${maskQuery}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields: encodeFirestoreFields(fields) }),
  });
  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`Firestore patch error ${path}: ${err}`);
  }
  return resp.json();
}

/**
 * Prunes invalid or unregistered FCM tokens from both:
 * 1. users/{uid}.fcmTokens array
 * 2. users/{uid}/fcmTokens/{tokenDocId} subcollection document
 */
async function firestoreRemoveFcmToken(env, uid, badToken) {
  if (!uid || !badToken) return;
  try {
    const base = getFirestoreBase(env);
    const token = await getGoogleAccessToken(env);
    const sa = parseServiceAccount(env);
    const projectId = sa.project_id || env.FIREBASE_PROJECT_ID || 'guidebookbd';
    const safeDocId = 'token_' + String(badToken).replace(/[^a-zA-Z0-9_-]/g, '_').slice(-40);

    const body = {
      writes: [
        {
          transform: {
            document: `projects/${projectId}/databases/(default)/documents/users/${uid}`,
            fieldTransforms: [
              {
                fieldPath: 'fcmTokens',
                removeAllFromArray: {
                  values: [{ stringValue: badToken }],
                },
              },
            ],
          },
        },
        {
          delete: `projects/${projectId}/databases/(default)/documents/users/${uid}/fcmTokens/${safeDocId}`,
        },
      ],
    };

    await fetch(`${base}:commit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    console.log(`[Worker] Pruned bad token for uid=${uid}`);
  } catch (e) {
    console.error('Failed to prune bad token:', e);
  }
}

/**
 * Retrieves all FCM tokens for a user from both:
 * - The `fcmTokens` array on the user document
 * - The `fcmTokens` subcollection (`users/{uid}/fcmTokens`)
 */
async function getUserTokens(env, uid, userData = null) {
  const tokenSet = new Set();

  if (Array.isArray(userData?.fcmTokens)) {
    for (const t of userData.fcmTokens) {
      if (typeof t === 'string' && t.trim()) tokenSet.add(t.trim());
    }
  }

  try {
    const base = getFirestoreBase(env);
    const accessToken = await getGoogleAccessToken(env);
    const resp = await fetch(`${base}/users/${uid}/fcmTokens`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (resp.ok) {
      const list = await resp.json();
      if (Array.isArray(list.documents)) {
        for (const doc of list.documents) {
          const parsed = parseFirestoreDoc(doc);
          if (parsed.token && typeof parsed.token === 'string') {
            tokenSet.add(parsed.token.trim());
          }
        }
      }
    }
  } catch (e) {
    // Subcollection query error is non-fatal; we still have array tokens
  }

  return Array.from(tokenSet);
}

async function firestoreRunQuery(env, structuredQuery) {
  const base = getFirestoreBase(env);
  const token = await getGoogleAccessToken(env);
  const resp = await fetch(`${base}:runQuery`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ structuredQuery }),
  });
  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`Firestore runQuery error: ${err}`);
  }
  const list = await resp.json();
  const results = [];
  for (const item of list) {
    if (item.document) {
      const docPath = item.document.name.replace(/projects\/[^/]+\/databases\/[^/]+\/documents\//, '');
      results.push({
        name: item.document.name,
        path: docPath,
        id: docPath.split('/').pop(),
        data: parseFirestoreDoc(item.document),
        updateTime: item.document.updateTime,
      });
    }
  }
  return results;
}

function parseFirestoreDoc(doc) {
  const fields = doc?.fields || {};
  const res = {};
  for (const [k, v] of Object.entries(fields)) {
    res[k] = decodeFirestoreValue(v);
  }
  return res;
}

function decodeFirestoreValue(v) {
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.integerValue !== undefined) return parseInt(v.integerValue, 10);
  if (v.doubleValue !== undefined) return parseFloat(v.doubleValue);
  if (v.booleanValue !== undefined) return v.booleanValue;
  if (v.timestampValue !== undefined) return v.timestampValue;
  if (v.nullValue !== undefined) return null;
  if (v.arrayValue !== undefined) {
    return (v.arrayValue.values || []).map(decodeFirestoreValue);
  }
  if (v.mapValue !== undefined) {
    const m = {};
    for (const [mk, mv] of Object.entries(v.mapValue.fields || {})) {
      m[mk] = decodeFirestoreValue(mv);
    }
    return m;
  }
  return null;
}

function encodeFirestoreFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    fields[k] = encodeFirestoreValue(v);
  }
  return fields;
}

function encodeFirestoreValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') {
    if (Number.isInteger(v)) return { integerValue: String(v) };
    return { doubleValue: v };
  }
  if (Array.isArray(v)) {
    return { arrayValue: { values: v.map(encodeFirestoreValue) } };
  }
  if (typeof v === 'object') {
    return { mapValue: { fields: encodeFirestoreFields(v) } };
  }
  return { stringValue: String(v) };
}

// ============================================================================
// Notification Dispatch Logic (POST /notify and POST /api/send-push)
// ============================================================================

async function handleNotifyRequest(callerUid, body, env) {
  const type = body.type || 'general';

  // Fetch caller's profile
  const callerDoc = await firestoreGetDoc(env, `users/${callerUid}`);
  const callerData = callerDoc?.data || {};
  const callerName = callerData.name || callerData.username || 'বন্ধু';

  let recipients = [];
  let payloadBuilder = null;

  // Handle explicit broadcast: { to: 'all' } or { broadcast: true }
  if (body.to === 'all' || body.broadcast === true || type === 'broadcast') {
    const query = {
      from: [{ collectionId: 'users' }],
      limit: 100,
    };
    const allUsers = await firestoreRunQuery(env, query);
    recipients = (allUsers || []).map((u) => ({ uid: u.id, data: u.data }));
    const bTitle = body.title || 'Hamja Edu ঘোষণা 📢';
    const bBody = body.body || body.message || 'নতুন ঘোষণা এসেছে';
    payloadBuilder = () => ({
      type: 'broadcast',
      title: bTitle,
      body: bBody,
      openTarget: body.openTarget || 'dashboard',
    });
  } else {
    switch (type) {
      case 'chat_message': {
        const toUid = body.toUid;
        if (!toUid || toUid === callerUid) return { skipped: true, reason: 'invalid_recipient' };
        const recipientDoc = await firestoreGetDoc(env, `users/${toUid}`);
        if (!recipientDoc) return { skipped: true, reason: 'recipient_not_found' };
        const rData = recipientDoc.data;

        // Check DND / Preferences
        if (isInDnd(rData?.notifPrefs)) return { skipped: true, reason: 'dnd' };
        if (rData?.notifPrefs?.chat === false) return { skipped: true, reason: 'pref_disabled' };

        const rLang = (rData?.resolvedLanguage === 'en' || (!rData?.resolvedLanguage && rData?.language === 'en')) ? 'en' : 'bn';
        const msgType = String(body.msgType || body.messageType || 'text');
        let msgPreview = String(body.messagePreview || body.text || '').trim();
        if (!msgPreview) {
          if (msgType === 'image') msgPreview = rLang === 'en' ? '📷 Photo' : '📷 ছবি';
          else if (msgType === 'audio' || msgType === 'voice') msgPreview = rLang === 'en' ? '🎤 Voice message' : '🎤 ভয়েস মেসেজ';
          else msgPreview = rLang === 'en' ? 'Sent a message' : 'নতুন মেসেজ পাঠিয়েছেন';
        }
        if (msgPreview.length > 180) msgPreview = msgPreview.slice(0, 177) + '…';

        const rawPhoto = callerData.photoUrl || callerData.photoURL || callerData.photoData || '';
        const safeSenderPhoto = (typeof rawPhoto === 'string' && rawPhoto.startsWith('https://') && rawPhoto.length <= 1000)
          ? rawPhoto
          : '';
        const resolvedChatId = String(body.chatId || '') || [callerUid, toUid].sort().join('_');

        recipients = [{ uid: toUid, data: rData }];
        payloadBuilder = () => ({
          type: 'chat_message',
          channelId: 'chat_messages',
          fromUid: callerUid,
          senderUid: callerUid,
          senderName: callerName,
          senderPhoto: safeSenderPhoto,
          chatId: resolvedChatId,
          msgId: String(body.msgId || ''),
          messagePreview: msgPreview,
          messageType: msgType,
          msgType: msgType,
          text: msgPreview,
          ts: String(body.ts || Date.now()),
          isReply: body.isReply ? 'true' : 'false',
          replyToUid: body.replyToUid || '',
          recipientLang: rLang,
          openTarget: 'chat',
          title: callerName,
          body: msgPreview,
          tag: `chat_${resolvedChatId}`,
        });
        break;
      }

      case 'message_reaction': {
        const toUid = body.toUid;
        if (!toUid || toUid === callerUid) return { skipped: true, reason: 'invalid_recipient' };
        const recipientDoc = await firestoreGetDoc(env, `users/${toUid}`);
        if (!recipientDoc) return { skipped: true, reason: 'recipient_not_found' };
        const rData = recipientDoc.data;

        if (isInDnd(rData?.notifPrefs)) return { skipped: true, reason: 'dnd' };
        if (rData?.notifPrefs?.chat === false) return { skipped: true, reason: 'pref_disabled' };

        const rLang = rData?.resolvedLanguage || 'bn';
        const reactionEmoji = body.reactionEmoji || '❤️';
        const title = callerName;
        const notifBody = rLang === 'en'
          ? `Reacted ${reactionEmoji} to your message`
          : `তোমার মেসেজে ${reactionEmoji} রিঅ্যাক্ট করেছেন`;
        const rawPhoto = callerData.photoUrl || callerData.photoData || '';
        const safeSenderPhoto = (typeof rawPhoto === 'string' && rawPhoto.startsWith('https://') && rawPhoto.length <= 1000)
          ? rawPhoto
          : '';

        recipients = [{ uid: toUid, data: rData }];
        payloadBuilder = () => ({
          type: 'message_reaction',
          fromUid: callerUid,
          senderUid: callerUid,
          senderName: callerName,
          senderPhoto: safeSenderPhoto,
          chatId: body.chatId || '',
          messageId: body.messageId || '',
          reaction: body.reaction || '',
          reactionEmoji: reactionEmoji,
          recipientLang: rLang,
          openTarget: 'chat',
          title: title,
          body: notifBody,
        });
        break;
      }

      case 'friend_request': {
        const toUid = body.toUid;
        if (!toUid || toUid === callerUid) return { skipped: true, reason: 'invalid_recipient' };
        const recipientDoc = await firestoreGetDoc(env, `users/${toUid}`);
        if (!recipientDoc) return { skipped: true, reason: 'recipient_not_found' };
        const rData = recipientDoc.data;

        if (isInDnd(rData?.notifPrefs)) return { skipped: true, reason: 'dnd' };
        if (rData?.notifPrefs?.friendRequest === false) return { skipped: true, reason: 'pref_disabled' };

        const rLang = rData?.resolvedLanguage || 'bn';
        const title = rLang === 'en' ? 'New Friend Request 🤝' : 'নতুন ফ্রেন্ড রিকোয়েস্ট 🤝';
        const notifBody = rLang === 'en'
          ? `${callerName} sent you a study friend request`
          : `${callerName} তোমাকে স্টাডি ফ্রেন্ড রিকোয়েস্ট পাঠিয়েছে`;

        recipients = [{ uid: toUid, data: rData }];
        payloadBuilder = () => ({
          type: 'friend_request',
          fromUid: callerUid,
          fromName: callerName,
          openTarget: 'requests',
          recipientLang: rLang,
          title,
          body: notifBody,
        });
        break;
      }

      case 'friend_accept': {
        const toUid = body.toUid;
        if (!toUid || toUid === callerUid) return { skipped: true, reason: 'invalid_recipient' };
        const recipientDoc = await firestoreGetDoc(env, `users/${toUid}`);
        if (!recipientDoc) return { skipped: true, reason: 'recipient_not_found' };
        const rData = recipientDoc.data;

        if (isInDnd(rData?.notifPrefs)) return { skipped: true, reason: 'dnd' };
        if (rData?.notifPrefs?.friendRequest === false) return { skipped: true, reason: 'pref_disabled' };

        const rLang = rData?.resolvedLanguage || 'bn';
        const title = rLang === 'en' ? 'Friend Request Accepted ✅' : 'ফ্রেন্ড রিকোয়েস্ট গৃহীত ✅';
        const notifBody = rLang === 'en'
          ? `${callerName} accepted your friend request`
          : `${callerName} তোমার ফ্রেন্ড রিকোয়েস্ট গ্রহণ করেছে`;

        recipients = [{ uid: toUid, data: rData }];
        payloadBuilder = () => ({
          type: 'friend_accept',
          fromUid: callerUid,
          fromName: callerName,
          openTarget: 'friends',
          recipientLang: rLang,
          title,
          body: notifBody,
        });
        break;
      }

      case 'friend_timer_started': {
        const friendUids = Array.isArray(body.friendUids) ? body.friendUids : [];
        if (friendUids.length === 0) return { skipped: true, reason: 'no_friends' };

        const targetFriends = [];
        for (const fUid of friendUids.slice(0, 30)) {
          if (fUid === callerUid) continue;
          const fDoc = await firestoreGetDoc(env, `users/${fUid}`);
          if (!fDoc) continue;
          const fData = fDoc.data;
          if (isInDnd(fData?.notifPrefs)) continue;
          if (fData?.notifPrefs?.friend === false) continue;
          targetFriends.push({ uid: fUid, data: fData });
        }

        recipients = targetFriends;
        payloadBuilder = (r) => {
          const rLang = r.data?.resolvedLanguage || 'bn';
          const subj = body.subject || (rLang === 'en' ? 'Study' : 'পড়া');
          const durSec = Number(body.durationSec) || 0;
          const formatted = formatDuration(durSec, rLang);
          const title = rLang === 'en'
            ? `${callerName} started studying, join in! 📚`
            : `${callerName} পড়তে বসেছে, তুমিও বসো! 📚`;
          const notifBody = rLang === 'en'
            ? `${subj} — ${formatted} focus session`
            : `${subj} — ${formatted}-এর সেশন চলছে`;

          return {
            type: 'friend_timer_started',
            eventId: body.eventId || `start_${callerUid}_${Date.now()}`,
            fromUid: callerUid,
            fromName: callerName,
            studentName: callerName,
            subject: subj,
            durationSec: String(durSec),
            duration: formatted,
            recipientLang: rLang,
            openTarget: 'feed',
            title,
            body: notifBody,
          };
        };
        break;
      }

      case 'friend_timer_complete': {
        const friendUids = Array.isArray(body.friendUids) ? body.friendUids : [];
        if (friendUids.length === 0) return { skipped: true, reason: 'no_friends' };

        const targetFriends = [];
        for (const fUid of friendUids.slice(0, 30)) {
          if (fUid === callerUid) continue;
          const fDoc = await firestoreGetDoc(env, `users/${fUid}`);
          if (!fDoc) continue;
          const fData = fDoc.data;
          if (isInDnd(fData?.notifPrefs)) continue;
          if (fData?.notifPrefs?.friend === false) continue;
          targetFriends.push({ uid: fUid, data: fData });
        }

        recipients = targetFriends;
        payloadBuilder = (r) => {
          const rLang = r.data?.resolvedLanguage || 'bn';
          const subj = body.subject || (rLang === 'en' ? 'Study' : 'পড়া');
          const durSec = Number(body.durationSec) || 0;
          const formatted = formatDuration(durSec, rLang);
          const title = rLang === 'en' ? 'Friend Study Completed 🎉' : 'বন্ধুর পড়া সম্পন্ন 🎉';
          const notifBody = rLang === 'en'
            ? `${callerName} completed a ${formatted} session on ${subj} 🎉`
            : `${callerName} ${subj}-এর ${formatted}-এর স্টাডি সেশন সফলভাবে শেষ করেছে 🎉`;

          return {
            type: 'friend_timer_complete',
            eventId: body.eventId || `comp_${callerUid}_${Date.now()}`,
            fromUid: callerUid,
            fromName: callerName,
            studentName: callerName,
            subject: subj,
            durationSec: String(durSec),
            duration: formatted,
            recipientLang: rLang,
            openTarget: 'feed',
            title,
            body: notifBody,
          };
        };
        break;
      }

      case 'feed_reaction':
      case 'feed_nudge': {
        const targetUid = body.targetUid;
        if (!targetUid || targetUid === callerUid) return { skipped: true, reason: 'invalid_target' };
        const targetDoc = await firestoreGetDoc(env, `users/${targetUid}`);
        if (!targetDoc) return { skipped: true, reason: 'target_not_found' };
        const tData = targetDoc.data;

        if (isInDnd(tData?.notifPrefs)) return { skipped: true, reason: 'dnd' };
        if (tData?.notifPrefs?.feed === false) return { skipped: true, reason: 'pref_disabled' };

        const rLang = tData?.resolvedLanguage || 'bn';
        const isNudge = type === 'feed_nudge';
        const title = isNudge
          ? (rLang === 'en' ? 'Study Invitation! 📖' : 'পড়ার আহ্বান! 📖')
          : (rLang === 'en' ? 'Study Feed Reaction 👏' : 'স্টাডি ফিড রিঅ্যাকশন 👏');
        const notifBody = isNudge
          ? (rLang === 'en' ? `${callerName} nudged you to start studying!` : `${callerName} তোমাকে পড়তে বসার উৎসাহ জানিয়েছে!`)
          : (rLang === 'en' ? `${callerName} reacted ${body.emoji || '👏'} to your study session` : `${callerName} তোমার স্টাডি ফিডে ${body.emoji || '👏'} রিঅ্যাকশন দিয়েছে`);

        recipients = [{ uid: targetUid, data: tData }];
        payloadBuilder = () => ({
          type,
          fromUid: callerUid,
          fromName: callerName,
          recipientLang: rLang,
          openTarget: 'feed',
          title,
          body: notifBody,
        });
        break;
      }

      case 'incoming_call': {
        const toUid = body.toUid;
        if (!toUid || toUid === callerUid) return { skipped: true, reason: 'invalid_recipient' };
        const recipientDoc = await firestoreGetDoc(env, `users/${toUid}`);
        if (!recipientDoc) return { skipped: true, reason: 'recipient_not_found' };
        const rData = recipientDoc.data;

        if (isInDnd(rData?.notifPrefs)) return { skipped: true, reason: 'dnd' };

        const rLang = rData?.resolvedLanguage || 'bn';
        const callId = String(body.callId || '');
        const callType = body.callType === 'video' ? 'video' : 'audio';
        const rawPhoto = callerData.photoUrl || callerData.photoData || '';
        const safePhoto = rawPhoto.length <= 2000 ? rawPhoto : '';
        const notifBody = rLang === 'en'
          ? (callType === 'video' ? `${callerName} is video calling you` : `${callerName} is calling you`)
          : (callType === 'video' ? `${callerName} আপনাকে ভিডিও কল করছে` : `${callerName} আপনাকে কল করছে`);

        recipients = [{ uid: toUid, data: rData }];
        payloadBuilder = () => ({
          type: 'incoming_call',
          callId,
          callType,
          callUid: callerUid,
          callerUid,
          callerId: callerUid,
          callerName,
          callerPhoto: safePhoto,
          openTarget: 'call',
          recipientLang: rLang,
          sentAt: String(Date.now()),
          title: callerName,
          body: notifBody,
        });
        break;
      }

      case 'call_cancel': {
        const toUid = body.toUid;
        const callId = String(body.callId || '');
        if (!toUid || !callId || toUid === callerUid) {
          return { skipped: true, reason: 'invalid_cancel_payload' };
        }
        const recipientDoc = await firestoreGetDoc(env, `users/${toUid}`);
        if (!recipientDoc) return { skipped: true, reason: 'recipient_not_found' };
        const rData = recipientDoc.data;
        const rLang = rData?.resolvedLanguage || 'bn';
        const rawPhoto = callerData.photoUrl || callerData.photoData || '';
        const safePhoto = rawPhoto.length <= 2000 ? rawPhoto : '';

        recipients = [{ uid: toUid, data: rData }];
        payloadBuilder = () => ({
          type: 'call_cancel',
          callId,
          callUid: callerUid,
          callerUid,
          callerId: callerUid,
          callerName,
          callerPhoto: safePhoto,
          reason: String(body.reason || 'cancelled'),
          recipientLang: rLang,
          sentAt: String(Date.now()),
        });
        break;
      }

      case 'test': {
        recipients = [{ uid: callerUid, data: callerData }];
        payloadBuilder = (r) => {
          const rLang = r.data?.resolvedLanguage || 'bn';
          return {
            type: 'test',
            title: rLang === 'en' ? '✅ Push Notification Working!' : '✅ পুশ নোটিফিকেশন সফল!',
            body: rLang === 'en' ? 'Hamja Edu push notifications are active.' : 'Hamja Edu পুশ নোটিফিকেশন সিস্টেম অ্যাপ বন্ধ থাকলেও সক্রিয়।',
            openTarget: 'dashboard',
            recipientLang: rLang,
          };
        };
        break;
      }

      default: {
        // Fallback for custom or direct push notifications
        const toUid = body.toUid || body.recipientUid;
        if (toUid) {
          const recipientDoc = await firestoreGetDoc(env, `users/${toUid}`);
          if (!recipientDoc) return { skipped: true, reason: 'recipient_not_found' };
          recipients = [{ uid: toUid, data: recipientDoc.data }];
        } else {
          recipients = [{ uid: callerUid, data: callerData }];
        }
        payloadBuilder = () => ({
          type: type || 'general',
          title: body.title || 'Hamja Edu',
          body: body.body || body.text || 'Notification',
          openTarget: body.openTarget || 'dashboard',
        });
        break;
      }
    }
  }

  let totalSent = 0;
  let totalTokens = 0;
  let totalFailed = 0;

  for (const r of recipients) {
    const tokens = await getUserTokens(env, r.uid, r.data);
    totalTokens += tokens.length;
    if (tokens.length === 0) {
      console.warn(`[Worker] No fcmTokens for uid=${r.uid} type=${type}`);
      continue;
    }
    const payload = payloadBuilder(r);
    for (const token of tokens) {
      const res = await sendFcmMessage(env, token, payload);
      if (res.ok) {
        totalSent++;
      } else {
        totalFailed++;
        console.warn(`[Worker] FCM send failed uid=${r.uid} type=${type}`, JSON.stringify(res.error || {}));
        if (res.isInvalidToken) {
          await firestoreRemoveFcmToken(env, r.uid, token);
        }
      }
    }
  }

  return { ok: true, sent: totalSent, tokenCount: totalTokens, failed: totalFailed };
}

// ============================================================================
// Cron Scheduled Execution (Countdowns & Daily Study Reminders)
// ============================================================================

async function handleScheduledTimerCheck(env) {
  const query = {
    from: [{ collectionId: 'studySessions' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          {
            fieldFilter: {
              field: { fieldPath: 'status' },
              op: 'EQUAL',
              value: { stringValue: 'running' },
            },
          },
          {
            fieldFilter: {
              field: { fieldPath: 'mode' },
              op: 'EQUAL',
              value: { stringValue: 'countdown' },
            },
          },
        ],
      },
    },
    limit: 50,
  };

  const sessions = await firestoreRunQuery(env, query);
  if (!sessions || sessions.length === 0) {
    return;
  }

  const now = Date.now();
  for (const sess of sessions) {
    const data = sess.data;
    if (data.finalized || data.status !== 'running') continue;
    if (data.pausedAt) continue; // Do not auto-complete if actively paused

    const startedAt = Number(data.startedAt) || 0;
    const plannedDur = Number(data.plannedDurationSec) || 0;
    const accumulatedPaused = Number(data.accumulatedPausedMs) || 0;
    if (startedAt <= 0 || plannedDur <= 0) continue;

    const effectiveEnd = startedAt + plannedDur * 1000 + accumulatedPaused;
    if (now >= effectiveEnd) {
      console.log(`Auto-completing expired countdown session ${sess.id} for user ${data.uid}`);
      await finalizeExpiredSession(env, sess, effectiveEnd);
    }
  }
}

async function handleScheduledReminders(env) {
  // Check daily study reminders at configured time (Dhaka time UTC+6)
  const dhakaDate = new Date(Date.now() + 6 * 3600 * 1000);
  const curHours = dhakaDate.getUTCHours();
  const curMinutes = dhakaDate.getUTCMinutes();
  const dhakaDateKey = dhakaDate.toISOString().split('T')[0];

  // At 20:00 (8 PM Dhaka time) send study reminder to users who haven't studied today
  if (curHours === 20 && curMinutes === 0) {
    console.log('Sending daily study reminders for date:', dhakaDateKey);
    try {
      const usersQuery = {
        from: [{ collectionId: 'users' }],
        limit: 100,
      };
      const users = await firestoreRunQuery(env, usersQuery);
      for (const u of (users || [])) {
        const uData = u.data;
        if (isInDnd(uData.notifPrefs)) continue;
        if (uData.notifPrefs?.reminder === false) continue;
        if (uData.lastStudyDate === dhakaDateKey) continue; // Already studied today

        const uTokens = await getUserTokens(env, u.id, uData);
        if (uTokens.length === 0) continue;

        const uLang = uData.resolvedLanguage || 'bn';
        const title = uLang === 'en' ? 'Study Reminder! ⏰' : 'পড়ার সময় হয়েছে! ⏰';
        const body = uLang === 'en'
          ? 'Start your study timer to reach your daily goal 📚'
          : 'আজকের স্টাডি গোল পূরণ করতে এখনই টাইমার চালু করুন 📚';

        const payload = {
          type: 'reminder',
          title,
          body,
          openTarget: 'timer',
          recipientLang: uLang,
        };

        for (const token of uTokens) {
          const res = await sendFcmMessage(env, token, payload);
          if (res.isInvalidToken) await firestoreRemoveFcmToken(env, u.id, token);
        }
      }
    } catch (err) {
      console.error('Error sending scheduled reminders:', err);
    }
  }

  // At 21:30 (9:30 PM Dhaka time) send streak preservation warning
  if (curHours === 21 && curMinutes === 30) {
    try {
      const usersQuery = {
        from: [{ collectionId: 'users' }],
        limit: 100,
      };
      const users = await firestoreRunQuery(env, usersQuery);
      for (const u of (users || [])) {
        const uData = u.data;
        const streak = Number(uData.currentStreak) || 0;
        if (streak <= 0) continue;
        if (isInDnd(uData.notifPrefs)) continue;
        if (uData.notifPrefs?.streak === false) continue;
        if (uData.lastStudyDate === dhakaDateKey) continue; // Already studied today

        const uTokens = await getUserTokens(env, u.id, uData);
        if (uTokens.length === 0) continue;

        const uLang = uData.resolvedLanguage || 'bn';
        const title = uLang === 'en' ? 'Streak Alert! 🔥' : 'স্ট্রিক সতর্কতা! 🔥';
        const body = uLang === 'en'
          ? `Study today to keep your ${streak}-day streak alive!`
          : `আজ অন্তত কিছুক্ষণ পড়ুন, আপনার ${streak} দিনের স্ট্রিক ধরে রাখতে!`;

        const payload = {
          type: 'streak',
          title,
          body,
          openTarget: 'timer',
          recipientLang: uLang,
        };

        for (const token of uTokens) {
          const res = await sendFcmMessage(env, token, payload);
          if (res.isInvalidToken) await firestoreRemoveFcmToken(env, u.id, token);
        }
      }
    } catch (err) {
      console.error('Error sending streak reminders:', err);
    }
  }
}

async function finalizeExpiredSession(env, sess, effectiveEnd) {
  const base = getFirestoreBase(env);
  const token = await getGoogleAccessToken(env);
  const sa = parseServiceAccount(env);
  const projectId = sa.project_id || env.FIREBASE_PROJECT_ID || 'guidebookbd';

  const uid = sess.data.uid;
  const subject = sess.data.subject || 'Study';
  const durationSec = Number(sess.data.plannedDurationSec) || 0;

  // Format Dhaka date key (UTC+6)
  const dhakaDate = new Date(effectiveEnd + 6 * 3600 * 1000).toISOString().split('T')[0];

  const sessionDocPath = `projects/${projectId}/databases/(default)/documents/studySessions/${sess.id}`;
  const userDocPath = `projects/${projectId}/databases/(default)/documents/users/${uid}`;
  const liveStatusDocPath = `projects/${projectId}/databases/(default)/documents/liveStudyStatus/${uid}`;

  // Fetch current user doc for streak & cumulative calculation
  const userDoc = await firestoreGetDoc(env, `users/${uid}`);
  const userData = userDoc?.data || {};

  const prevTotal = Number(userData.totalStudySeconds) || 0;
  const newTotal = prevTotal + durationSec;

  const lastDate = userData.lastStudyDate || '';
  let streak = Number(userData.currentStreak) || 0;
  if (!lastDate) {
    streak = 1;
  } else if (lastDate === dhakaDate) {
    // Already studied today
  } else {
    const prevDate = new Date(new Date(dhakaDate).getTime() - 86400000).toISOString().split('T')[0];
    streak = lastDate === prevDate ? streak + 1 : 1;
  }

  const commitBody = {
    writes: [
      {
        update: {
          name: sessionDocPath,
          fields: encodeFirestoreFields({
            status: 'completed',
            endedAt: effectiveEnd,
            finalized: true,
            feedCredited: true,
            completedAt: effectiveEnd,
            actualDurationSec: durationSec,
            updatedAt: effectiveEnd,
          }),
        },
        updateMask: {
          fieldPaths: ['status', 'endedAt', 'finalized', 'feedCredited', 'completedAt', 'actualDurationSec', 'updatedAt'],
        },
        currentDocument: {
          updateTime: sess.updateTime,
        },
      },
      {
        update: {
          name: userDocPath,
          fields: encodeFirestoreFields({
            totalStudySeconds: newTotal,
            currentStreak: streak,
            lastStudyDate: dhakaDate,
            lastActive: effectiveEnd,
          }),
        },
        updateMask: {
          fieldPaths: ['totalStudySeconds', 'currentStreak', 'lastStudyDate', 'lastActive'],
        },
      },
      {
        update: {
          name: liveStatusDocPath,
          fields: encodeFirestoreFields({
            isStudying: false,
            endedAt: effectiveEnd,
            lastHeartbeat: effectiveEnd,
          }),
        },
        updateMask: {
          fieldPaths: ['isStudying', 'endedAt', 'lastHeartbeat'],
        },
      },
    ],
  };

  const commitResp = await fetch(`${base}:commit`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(commitBody),
  });

  if (!commitResp.ok) {
    const err = await commitResp.text();
    console.warn(`Commit failed for session ${sess.id} (probably already finalized): ${err}`);
    return;
  }

  // Update daily study feed entry with subject duration
  try {
    const feedDoc = await firestoreGetDoc(env, `studyFeed/${dhakaDate}/entries/${uid}`);
    const existingEntry = feedDoc?.data || {};
    const existingSec = Number(existingEntry.totalSeconds) || 0;
    const existingBreakdown = existingEntry.subjectBreakdown || {};
    const currentSubjSec = Number(existingBreakdown[subject]) || 0;

    const updatedBreakdown = {
      ...existingBreakdown,
      [subject]: currentSubjSec + durationSec,
    };

    await firestorePatchDoc(env, `studyFeed/${dhakaDate}/entries/${uid}`, {
      uid,
      userName: userData.name || 'শিক্ষার্থী',
      userPhoto: userData.photoData || userData.photoUrl || '',
      dateKey: dhakaDate,
      totalSeconds: existingSec + durationSec,
      subjectBreakdown: updatedBreakdown,
      lastSubject: subject,
      lastUpdated: effectiveEnd,
    });
  } catch (fe) {
    console.warn('Feed update in cron failed:', fe);
  }

  // Send push notification to the user themselves
  const userTokens = await getUserTokens(env, uid, userData);
  const uLang = userData.resolvedLanguage || 'bn';
  const uFormatted = formatDuration(durationSec, uLang);

  if (!isInDnd(userData.notifPrefs) && userData.notifPrefs?.timer !== false) {
    const selfTitle = uLang === 'en' ? 'Session Complete! Great Work 🎉' : 'সেশন সম্পন্ন! দারুণ কাজ 🎉';
    const selfBody = uLang === 'en'
      ? `Your ${subject} study session is complete 🎉`
      : `আপনার ${subject} স্টাডি সেশন সফলভাবে সম্পন্ন হয়েছে 🎉`;

    const selfPayload = {
      type: 'timer_complete',
      subject,
      studentName: '',
      durationSec: String(durationSec),
      duration: uFormatted,
      recipientLang: uLang,
      openTarget: 'timer',
      title: selfTitle,
      body: selfBody,
    };

    for (const t of userTokens) {
      const res = await sendFcmMessage(env, t, selfPayload);
      if (res.isInvalidToken) await firestoreRemoveFcmToken(env, uid, t);
    }
  }

  // Notify friends that this user finished studying
  try {
    const friendshipsQuery = {
      from: [{ collectionId: 'friendships' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'users' },
          op: 'ARRAY_CONTAINS',
          value: { stringValue: uid },
        },
      },
      limit: 50,
    };
    const friendships = await firestoreRunQuery(env, friendshipsQuery);
    const friendUids = new Set();
    for (const f of (friendships || [])) {
      const users = Array.isArray(f.data.users) ? f.data.users : [];
      for (const u of users) {
        if (u !== uid) friendUids.add(u);
      }
    }

    for (const fUid of Array.from(friendUids).slice(0, 30)) {
      const fDoc = await firestoreGetDoc(env, `users/${fUid}`);
      if (!fDoc) continue;
      const fData = fDoc.data;
      if (isInDnd(fData.notifPrefs)) continue;
      if (fData.notifPrefs?.friend === false) continue;

      const fLang = fData.resolvedLanguage || 'bn';
      const fTitle = fLang === 'en' ? 'Friend Study Completed 🎉' : 'বন্ধুর পড়া সম্পন্ন 🎉';
      const fBody = fLang === 'en'
        ? `${userData.name || 'Friend'} completed a ${formatDuration(durationSec, fLang)} session on ${subject} 🎉`
        : `${userData.name || 'বন্ধু'} ${subject}-এর ${formatDuration(durationSec, fLang)}-এর স্টাডি সেশন সফলভাবে শেষ করেছে 🎉`;

      const friendPayload = {
        type: 'friend_timer_complete',
        eventId: `comp_${uid}_${effectiveEnd}`,
        fromUid: uid,
        fromName: userData.name || 'বন্ধু',
        studentName: userData.name || 'বন্ধু',
        subject,
        durationSec: String(durationSec),
        duration: formatDuration(durationSec, fLang),
        recipientLang: fLang,
        openTarget: 'feed',
        title: fTitle,
        body: fBody,
      };

      const fTokens = await getUserTokens(env, fUid, fData);
      for (const ft of fTokens) {
        const res = await sendFcmMessage(env, ft, friendPayload);
        if (res.isInvalidToken) await firestoreRemoveFcmToken(env, fUid, ft);
      }
    }
  } catch (err) {
    console.error('Error notifying friends in cron:', err);
  }
}

// ============================================================================
// Utilities
// ============================================================================

function isInDnd(prefs) {
  if (!prefs || !prefs.dndEnabled) return false;
  const start = prefs.dndStart || '23:00';
  const end = prefs.dndEnd || '06:00';
  const startMin = parseHhMm(start, 23 * 60);
  const endMin = parseHhMm(end, 6 * 60);

  // UTC+6 Dhaka time
  const dhakaDate = new Date(Date.now() + 6 * 3600 * 1000);
  const nowMin = dhakaDate.getUTCHours() * 60 + dhakaDate.getUTCMinutes();

  if (startMin <= endMin) {
    return nowMin >= startMin && nowMin < endMin;
  }
  return nowMin >= startMin || nowMin < endMin;
}

function parseHhMm(str, fallback) {
  try {
    const [h, m] = str.split(':').map((n) => parseInt(n, 10));
    return (h || 0) * 60 + (m || 0);
  } catch {
    return fallback;
  }
}

function formatDuration(sec, lang) {
  const total = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (lang === 'en') {
    if (h > 0 && m > 0) return `${h}h ${m}m`;
    if (h > 0) return `${h}h`;
    if (m > 0) return `${m}m`;
    return `${total}s`;
  }
  const bnDigits = { 0: '০', 1: '১', 2: '২', 3: '৩', 4: '৪', 5: '৫', 6: '৬', 7: '৭', 8: '৮', 9: '৯' };
  const toBn = (n) => String(n).replace(/[0-9]/g, (d) => bnDigits[d] || d);
  if (h > 0 && m > 0) return `${toBn(h)} ঘণ্টা ${toBn(m)} মিনিট`;
  if (h > 0) return `${toBn(h)} ঘণ্টা`;
  if (m > 0) return `${toBn(m)} মিনিট`;
  return `${toBn(total)} সেকেন্ড`;
}

function base64UrlEncode(data) {
  let str = '';
  if (typeof data === 'string') {
    str = btoa(unescape(encodeURIComponent(data)));
  } else {
    const bytes = new Uint8Array(data);
    for (let i = 0; i < bytes.byteLength; i++) {
      str += String.fromCharCode(bytes[i]);
    }
    str = btoa(str);
  }
  return str.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(str) {
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) base64 += '=';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function pemToDer(pem) {
  const b64 = pem
    .replace(/-----BEGIN [A-Z ]+-----/g, '')
    .replace(/-----END [A-Z ]+-----/g, '')
    .replace(/\s+/g, '');
  return base64UrlDecode(b64);
}
