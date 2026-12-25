/* SafeHer Telegram proxy (Vercel serverless function, CommonJS, Node 24+).
   Env vars (Vercel > Project > Settings > Environment Variables):
     TELEGRAM_BOT_TOKEN       token from @BotFather. Lives ONLY here, never in client code or git.
     BLOB_READ_WRITE_TOKEN    private Vercel Blob store for webhook-backed invite linking.
   POST + JSON: { "action": "info" | "link-status" | "claim-pin" | "send" | "live-start" | "live-update" | "live-stop", ... }
   Replies are { ok: true, ... } or { ok: false, error: "<code>" }. Message text and the token are never logged.
   GET /api/telegram is a health check: { ok, configured, botUsername, webhookActive, mode, hint }. */
'use strict';

const { get: blobGet, put: blobPut, del: blobDel } = require('@vercel/blob');
let metric = null;
try { ({ metric } = require('@vercel/functions')); } catch (e) { metric = null; }

const APP_URL = 'https://safeher-safe.vercel.app/';
const ALLOWED_HOSTS = ['safeher-safe.vercel.app', 'safeher-safety-app.vercel.app'];
const HOST_RE = /^safeher-(?:safe|safety-app|safety)-[a-z0-9-]+-bjayant231-9410s-projects\.vercel\.app$/;
const TOKEN_RE = /^\d{3,}:[A-Za-z0-9_-]{20,}$/;
const MAPS_RE = /https:\/\/www\.google\.com\/maps\S+/;
const EMERGENCY_RE = /EMERGENCY!/i;
const PIN_TTL_MS = 15 * 60 * 1000;
let me = null; /* module-scope cache of getMe: { token, username } */
const ACTIONS = ['info', 'link-status', 'claim-pin', 'send', 'live-start', 'live-update', 'live-stop'];
const CONFIRM_TEXT = '\u2705 You\u2019re now a SafeHer trusted contact. If the person who invited you ever sends an SOS, you will hear about it here.';

function recordMetric(name, value, attrs) {
  try { if (typeof metric === 'function') metric(name, value, attrs); } catch (e) {}
}

function runtimeHosts() {
  const out = [];
  ['VERCEL_URL', 'VERCEL_BRANCH_URL', 'VERCEL_PROJECT_PRODUCTION_URL'].forEach(k => {
    const v = String(process.env[k] || '').trim().replace(/^https?:\/\//i, '').split('/')[0].toLowerCase();
    if (v) out.push(v);
  });
  return out;
}

function originOk(origin) {
  try {
    const u = new URL(origin);
    const host = u.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1') return u.protocol === 'http:' || u.protocol === 'https:';
    return u.protocol === 'https:' && (ALLOWED_HOSTS.indexOf(host) !== -1 || runtimeHosts().indexOf(host) !== -1 || HOST_RE.test(host));
  } catch (e) { return false; }
}

function requestOrigin(req) {
  if (req.headers.origin) return req.headers.origin;
  if (req.headers.referer) {
    try { return new URL(req.headers.referer).origin; } catch (e) { return ''; }
  }
  return '';
}
const isChatId = v => (typeof v === 'number' && Number.isSafeInteger(v)) || (typeof v === 'string' && /^-?\d{1,15}$/.test(v));
const inRange = (v, a, b) => typeof v === 'number' && isFinite(v) && v >= a && v <= b;
const isMsgId = v => Number.isSafeInteger(v) && v > 0;
const hasBlob = () => !!(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);

async function callTelegram(token, method, params) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params || {}), signal: ctl.signal
    });
    const j = await r.json().catch(() => null);
    if (j && j.ok) return j.result;
    const e = new Error('telegram'); e.status = r.status; e.desc = String((j && j.description) || '').split(token).join('***').slice(0, 200); throw e;
  } finally { clearTimeout(timer); }
}

function mapError(e) {
  if (e && (e.status === 401 || e.status === 404)) return 'bad-token';
  if (e && e.status === 409) return 'conflict';
  if (e && e.status === 403) return 'blocked';
  if (e && e.status === 400 && /chat not found/i.test(e.desc)) return 'chat-not-found';
  if (e && e.status === 400 && /message (?:can't be edited|to edit not found|is not modified)/i.test(e.desc)) return 'live-expired';
  if (e && e.status === 429) return 'rate-limited';
  if (e && e.status) return 'telegram-error';
  return 'upstream';
}

function cleanToken(v) { return String(v || '').trim().replace(/^["']+|["']+$/g, ''); }

async function botUsername(tg, token, fresh) {
  if (!fresh && me && me.token === token) return me.username;
  const r = await tg('getMe');
  if (!r || typeof r.username !== 'string') throw new Error('getMe');
  me = { token, username: r.username };
  return r.username;
}

async function readBlobJson(pathname) {
  try {
    const res = await blobGet(pathname, { access: 'private', useCache: false });
    if (!res || res.statusCode !== 200 || !res.stream) return null;
    return JSON.parse(await new Response(res.stream).text());
  } catch (e) {
    const msg = String((e && e.message) || '');
    if (/not found|404|BlobNotFound/i.test(msg) || (e && e.status === 404)) return null;
    console.error('telegram blob read:', msg.slice(0, 120));
    return null;
  }
}

async function readLinkFromBlob(code) {
  const data = await readBlobJson('links/' + code + '.json');
  if (data && isChatId(data.chatId)) {
    return { chatId: Number(data.chatId), name: String(data.name || '').slice(0, 40) };
  }
  return null;
}

/* Fallback polling only when no Blob store is attached (e.g., local non-webhook test). */
async function latestUpdates(tg) {
  const p = { offset: -100, limit: 100, timeout: 0, allowed_updates: ['message'] };
  return tg('getUpdates', p);
}

function buildMessageMarkup(text) {
  const s = String(text || '');
  const m = s.match(MAPS_RE);
  if (m) {
    return {
      inline_keyboard: [
        [{ text: '\uD83D\uDCCD Open in Google Maps', url: m[0] }],
        [{ text: '\u2705 I saw this \u2014 Acknowledge', callback_data: 'ack' }],
        [{ text: '\uD83D\uDEE1\uFE0F Open SafeHer', url: APP_URL }, { text: '\uD83D\uDCDE Helplines', callback_data: 'helplines' }]
      ]
    };
  }
  if (EMERGENCY_RE.test(s)) {
    return {
      inline_keyboard: [
        [{ text: '\u2705 I saw this \u2014 Acknowledge', callback_data: 'ack' }],
        [{ text: '\uD83D\uDEE1\uFE0F Open SafeHer', url: APP_URL }, { text: '\uD83D\uDCDE Helplines', callback_data: 'helplines' }]
      ]
    };
  }
  return {
    inline_keyboard: [
      [{ text: '\uD83D\uDEE1\uFE0F Open SafeHer', url: APP_URL }, { text: '\uD83D\uDCDE Helplines', callback_data: 'helplines' }]
    ]
  };
}

async function health(res, out) {
  const token = cleanToken(process.env.TELEGRAM_BOT_TOKEN);
  const r = (ok, configured, botUsernameV, webhookActive, hint) => out(200, {
    ok, configured, botUsername: botUsernameV, webhookActive, mode: webhookActive ? 'webhook' : 'polling', hint
  });
  if (!token) return r(false, false, null, null, 'Add TELEGRAM_BOT_TOKEN in Vercel (Settings, Environment Variables) on this project, then redeploy.');
  if (!TOKEN_RE.test(token)) return r(false, true, null, null, 'TELEGRAM_BOT_TOKEN does not look like a BotFather token: copy it again from @BotFather, update it in Vercel, then redeploy.');
  const tg = (m, p) => callTelegram(token, m, p);
  try {
    const [user, wh] = await Promise.all([botUsername(tg, token, true), tg('getWebhookInfo').catch(() => null)]);
    const hook = !!(wh && wh.url);
    return r(true, true, user, wh ? hook : null, hook
      ? 'Ready: @' + user + ' webhook active \u2014 commands and instant linking are ready.'
      : 'Ready: open SafeHer and run the Telegram step.');
  } catch (e) {
    console.error('telegram health:', e && e.status ? 'status ' + e.status + ' ' + (e.desc || '') : 'network');
    return mapError(e) === 'bad-token'
      ? r(false, true, null, null, 'Telegram rejected the token: copy it again from @BotFather, update TELEGRAM_BOT_TOKEN in Vercel, then redeploy.')
      : r(false, true, null, null, 'This server could not reach Telegram just now; open this page again in a minute.');
  }
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const out = (code, obj) => { res.statusCode = code; res.end(JSON.stringify(obj)); };
  const bad = (error, code) => out(code || 400, { ok: false, error });

  if (req.method === 'GET') return health(res, out);
  if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return bad('method', 405); }
  const origin = requestOrigin(req);
  if (!origin || !originOk(origin)) return bad('origin', 403);
  if (!/^application\/json/i.test(String(req.headers['content-type'] || ''))) return bad('content-type', 415);

  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return bad('body');
  if (ACTIONS.indexOf(b.action) === -1) return bad('action');

  const token = cleanToken(process.env.TELEGRAM_BOT_TOKEN);
  if (!token) return bad('not-configured', 503);
  if (!TOKEN_RE.test(token)) return bad('bad-token', 502);
  const tg = (m, p) => callTelegram(token, m, p);
  const startedAt = Date.now();

  try {
    switch (b.action) {
      case 'info': {
        const username = await botUsername(tg, token);
        recordMetric('safeher.telegram.action', 1, { action: 'info', outcome: 'ok' });
        return out(200, { ok: true, username });
      }

      case 'link-status': {
        if (typeof b.code !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(b.code)) return bad('code');
        if (hasBlob()) {
          const found = await readLinkFromBlob(b.code);
          recordMetric('safeher.telegram.action', 1, { action: 'link-status', outcome: found ? 'linked' : 'waiting' });
          return found ? out(200, { ok: true, linked: true, chatId: found.chatId, name: found.name }) : out(200, { ok: true, linked: false });
        }
        const updates = await latestUpdates(tg);
        const want = '/start ' + b.code;
        for (let i = updates.length - 1; i >= 0; i--) {
          const m = updates[i] && updates[i].message;
          if (m && m.chat && m.chat.type === 'private' && typeof m.text === 'string' && m.text.trim() === want && isChatId(m.chat.id)) {
            const name = String(m.chat.first_name || (m.from && m.from.first_name) || '').slice(0, 40);
            try { await tg('sendMessage', { chat_id: m.chat.id, text: CONFIRM_TEXT }); } catch (e) {}
            recordMetric('safeher.telegram.action', 1, { action: 'link-status', outcome: 'linked' });
            return out(200, { ok: true, linked: true, chatId: m.chat.id, name });
          }
        }
        recordMetric('safeher.telegram.action', 1, { action: 'link-status', outcome: 'waiting' });
        return out(200, { ok: true, linked: false });
      }

      case 'claim-pin': {
        const pin = String(b.pin || '').replace(/\D/g, '');
        if (!/^\d{6}$/.test(pin)) return bad('pin');
        if (!hasBlob()) return bad('not-configured', 503);
        const data = await readBlobJson('pins/' + pin + '.json');
        if (!data || !isChatId(data.chatId) || (Date.now() - Number(data.createdAt || 0) > PIN_TTL_MS)) {
          recordMetric('safeher.telegram.action', 1, { action: 'claim-pin', outcome: 'invalid' });
          return out(200, { ok: true, linked: false });
        }
        const chatId = Number(data.chatId);
        const name = String(data.name || '').slice(0, 40);
        const now = new Date().toISOString();
        try { await blobDel('pins/' + pin + '.json'); } catch (e) {}
        try {
          await blobPut('chats/' + chatId + '.json', JSON.stringify({
            chatId, name, username: String(data.username || ''), linked: true, linkedAt: now
          }), { access: 'private', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json' });
        } catch (e) {}
        try {
          await tg('sendMessage', {
            chat_id: chatId,
            text: CONFIRM_TEXT,
            reply_markup: { inline_keyboard: [[{ text: '\uD83D\uDEE1\uFE0F Open SafeHer', url: APP_URL }, { text: '\uD83D\uDCDE Helplines', callback_data: 'helplines' }]] }
          });
        } catch (e) {}
        recordMetric('safeher.telegram.action', 1, { action: 'claim-pin', outcome: 'linked' });
        return out(200, { ok: true, linked: true, chatId, name });
      }

      case 'send': {
        if (!isChatId(b.chatId)) return bad('chatId');
        if (typeof b.text !== 'string' || !b.text.length || b.text.length > 4096) return bad('text');
        const r = await tg('sendMessage', {
          chat_id: Number(b.chatId),
          text: b.text,
          disable_web_page_preview: false,
          reply_markup: buildMessageMarkup(b.text)
        });
        recordMetric('safeher.telegram.action', 1, { action: 'send', outcome: 'ok' });
        recordMetric('safeher.telegram.latency_ms', Date.now() - startedAt, { action: 'send' });
        return out(200, { ok: true, messageId: r.message_id });
      }

      case 'live-start': {
        if (!isChatId(b.chatId) || !inRange(b.lat, -90, 90) || !inRange(b.lng, -180, 180)) return bad('params');
        let period = b.livePeriod === undefined ? 3600 : b.livePeriod;
        if (!Number.isSafeInteger(period) || period < 60 || period > 86400) return bad('livePeriod');
        const mapsUrl = 'https://www.google.com/maps?q=' + b.lat.toFixed(6) + ',' + b.lng.toFixed(6);
        const p = {
          chat_id: Number(b.chatId),
          latitude: b.lat,
          longitude: b.lng,
          live_period: period,
          reply_markup: { inline_keyboard: [[{ text: '\uD83D\uDCCD Open in Google Maps', url: mapsUrl }]] }
        };
        if (inRange(b.accuracy, 0, 1500)) p.horizontal_accuracy = b.accuracy;
        const r = await tg('sendLocation', p);
        recordMetric('safeher.telegram.action', 1, { action: 'live-start', outcome: 'ok' });
        recordMetric('safeher.telegram.latency_ms', Date.now() - startedAt, { action: 'live-start' });
        return out(200, { ok: true, messageId: r.message_id });
      }

      case 'live-update': {
        if (!isChatId(b.chatId) || !isMsgId(b.messageId) || !inRange(b.lat, -90, 90) || !inRange(b.lng, -180, 180)) return bad('params');
        const mapsUrl = 'https://www.google.com/maps?q=' + b.lat.toFixed(6) + ',' + b.lng.toFixed(6);
        const p = {
          chat_id: Number(b.chatId),
          message_id: b.messageId,
          latitude: b.lat,
          longitude: b.lng,
          reply_markup: { inline_keyboard: [[{ text: '\uD83D\uDCCD Open in Google Maps', url: mapsUrl }]] }
        };
        if (inRange(b.accuracy, 0, 1500)) p.horizontal_accuracy = b.accuracy;
        try {
          await tg('editMessageLiveLocation', p);
          recordMetric('safeher.telegram.action', 1, { action: 'live-update', outcome: 'ok' });
          recordMetric('safeher.telegram.latency_ms', Date.now() - startedAt, { action: 'live-update' });
          return out(200, { ok: true });
        } catch (e) {
          /* Stationary users frequently report identical lat/lng/accuracy; Telegram returns 400 "message is not modified". Treat as success so tracking is never torn down. */
          if (e && e.status === 400 && /message is not modified/i.test(e.desc)) {
            recordMetric('safeher.telegram.action', 1, { action: 'live-update', outcome: 'unchanged' });
            return out(200, { ok: true, unchanged: true });
          }
          throw e;
        }
      }

      case 'live-stop': {
        if (!isChatId(b.chatId) || !isMsgId(b.messageId)) return bad('params');
        try {
          await tg('stopMessageLiveLocation', { chat_id: Number(b.chatId), message_id: b.messageId });
        } catch (e) {
          if (e && e.status === 400 && /message (?:is not modified|can't be edited|to edit not found)/i.test(e.desc)) {
            recordMetric('safeher.telegram.action', 1, { action: 'live-stop', outcome: 'already_stopped' });
            return out(200, { ok: true, alreadyStopped: true });
          }
          throw e;
        }
        recordMetric('safeher.telegram.action', 1, { action: 'live-stop', outcome: 'ok' });
        return out(200, { ok: true });
      }
    }
  } catch (e) {
    console.error('telegram proxy:', b.action, e && e.status ? 'status ' + e.status + (e.desc ? ' ' + e.desc : '') : 'network');
    const code = mapError(e);
    recordMetric('safeher.telegram.action', 1, { action: b.action, outcome: code });
    return bad(code, code === 'blocked' || code === 'chat-not-found' ? 422 : code === 'conflict' ? 409 : 502);
  }
  return bad('action');
};
