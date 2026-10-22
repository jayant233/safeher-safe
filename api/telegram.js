/* SafeHer Telegram proxy (Vercel serverless function, CommonJS, no dependencies, Node 18+ global fetch).
   Env var (Vercel > Project > Settings > Environment Variables, set on BOTH projects, then redeploy):
     TELEGRAM_BOT_TOKEN     token from @BotFather. Lives ONLY here, never in client code or git. This is the only setting;
                            the bot's username comes from Telegram getMe (TELEGRAM_BOT_USERNAME is ignored).
   POST + JSON: { "action": "info" | "link-status" | "send" | "live-start" | "live-update" | "live-stop", ... }
   Replies are { ok: true, ... } or { ok: false, error: "<code>" }. Message text and the token are never logged.
   Error codes: method, origin, content-type, body, action, not-configured, bad-token (Telegram 401/404), conflict (409 that
   outlives deleteWebhook: another program polls this bot), blocked, chat-not-found, rate-limited, telegram-error, upstream, plus
   code / chatId / text / params / livePeriod for bad input.
   GET /api/telegram is a health check: { ok, configured, botUsername, webhookActive, hint }. No secrets, no Origin needed.
   link-status reads the latest 100 updates (getUpdates offset -100), so new /start messages are never hidden by old ones. */
'use strict';

const ALLOWED_HOSTS = ['safeher-five.vercel.app', 'safeher-2602.vercel.app'];
const HOST_RE = /^safeher[a-z0-9-]*\.vercel\.app$/;   /* preview and project hosts of this app */
const TOKEN_RE = /^\d{3,}:[A-Za-z0-9_-]{20,}$/;
let me = null;                                          /* module-scope cache of getMe: { token, username } */
const ACTIONS = ['info', 'link-status', 'send', 'live-start', 'live-update', 'live-stop'];
const CONFIRM_TEXT = '\u2705 You\u2019re now a SafeHer trusted contact. If the person who invited you ever sends an SOS, you will hear about it here.';

function originOk(origin) {
  try {
    const u = new URL(origin);
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return u.protocol === 'http:' || u.protocol === 'https:';
    return u.protocol === 'https:' && (ALLOWED_HOSTS.indexOf(u.hostname) !== -1 || HOST_RE.test(u.hostname));
  } catch (e) { return false; }
}
const isChatId = v => (typeof v === 'number' && Number.isSafeInteger(v)) || (typeof v === 'string' && /^-?\d{1,15}$/.test(v));
const inRange = (v, a, b) => typeof v === 'number' && isFinite(v) && v >= a && v <= b;
const isMsgId = v => Number.isSafeInteger(v) && v > 0;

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
  if (e && (e.status === 401 || e.status === 404)) return 'bad-token';   /* 404 Not Found = malformed token */
  if (e && e.status === 409) return 'conflict';
  if (e && e.status === 403) return 'blocked';
  if (e && e.status === 400 && /chat not found/i.test(e.desc)) return 'chat-not-found';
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

/* Latest 100 updates (repeatable). A webhook blocks getUpdates (409): remove it once and retry once; a 409 that stays means
   another program polls this bot. */
async function latestUpdates(tg) {
  const p = { offset: -100, limit: 100, timeout: 0, allowed_updates: ['message'] };
  try { return await tg('getUpdates', p); }
  catch (e) {
    if (e && e.status === 409 && /webhook/i.test(e.desc)) { await tg('deleteWebhook', {}); return tg('getUpdates', p); }
    throw e;
  }
}

async function health(res, out) {
  const token = cleanToken(process.env.TELEGRAM_BOT_TOKEN);
  const r = (ok, configured, botUsernameV, webhookActive, hint) => out(200, { ok, configured, botUsername: botUsernameV, webhookActive, hint });
  if (!token) return r(false, false, null, null, 'Add TELEGRAM_BOT_TOKEN in Vercel (Settings, Environment Variables) on this project, then redeploy.');
  if (!TOKEN_RE.test(token)) return r(false, true, null, null, 'TELEGRAM_BOT_TOKEN does not look like a BotFather token: copy it again from @BotFather, update it in Vercel, then redeploy.');
  const tg = (m, p) => callTelegram(token, m, p);
  try {
    const [user, wh] = await Promise.all([botUsername(tg, token, true), tg('getWebhookInfo').catch(() => null)]);
    const hook = !!(wh && wh.url);
    return r(true, true, user, wh ? hook : null, hook
      ? 'Ready, but a webhook is set on this bot; SafeHer removes it automatically on the first link check.'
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
  if (!req.headers.origin || !originOk(req.headers.origin)) return bad('origin', 403);
  if (!/^application\/json/i.test(String(req.headers['content-type'] || ''))) return bad('content-type', 415);

  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return bad('body');
  if (ACTIONS.indexOf(b.action) === -1) return bad('action');

  const token = cleanToken(process.env.TELEGRAM_BOT_TOKEN);
  if (!token) return bad('not-configured', 503);
  if (!TOKEN_RE.test(token)) return bad('bad-token', 502);
  const tg = (m, p) => callTelegram(token, m, p);

  try {
    switch (b.action) {
      case 'info':
        return out(200, { ok: true, username: await botUsername(tg, token) });

      case 'link-status': {
        if (typeof b.code !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(b.code)) return bad('code');
        const updates = await latestUpdates(tg);
        const want = '/start ' + b.code;
        for (let i = updates.length - 1; i >= 0; i--) {
          const m = updates[i] && updates[i].message;
          if (m && m.chat && m.chat.type === 'private' && typeof m.text === 'string' && m.text.trim() === want && isChatId(m.chat.id)) {
            const name = String(m.chat.first_name || (m.from && m.from.first_name) || '').slice(0, 40);
            try { await tg('sendMessage', { chat_id: m.chat.id, text: CONFIRM_TEXT }); } catch (e) { /* confirmation is best effort */ }
            return out(200, { ok: true, linked: true, chatId: m.chat.id, name });
          }
        }
        return out(200, { ok: true, linked: false });
      }

      case 'send': {
        if (!isChatId(b.chatId)) return bad('chatId');
        if (typeof b.text !== 'string' || !b.text.length || b.text.length > 4096) return bad('text');
        const r = await tg('sendMessage', { chat_id: Number(b.chatId), text: b.text });
        return out(200, { ok: true, messageId: r.message_id });
      }

      case 'live-start': {
        if (!isChatId(b.chatId) || !inRange(b.lat, -90, 90) || !inRange(b.lng, -180, 180)) return bad('params');
        let period = b.livePeriod === undefined ? 3600 : b.livePeriod;
        if (!Number.isSafeInteger(period) || period < 60 || period > 86400) return bad('livePeriod');
        const p = { chat_id: Number(b.chatId), latitude: b.lat, longitude: b.lng, live_period: period };
        if (inRange(b.accuracy, 0, 1500)) p.horizontal_accuracy = b.accuracy;
        const r = await tg('sendLocation', p);
        return out(200, { ok: true, messageId: r.message_id });
      }

      case 'live-update': {
        if (!isChatId(b.chatId) || !isMsgId(b.messageId) || !inRange(b.lat, -90, 90) || !inRange(b.lng, -180, 180)) return bad('params');
        const p = { chat_id: Number(b.chatId), message_id: b.messageId, latitude: b.lat, longitude: b.lng };
        if (inRange(b.accuracy, 0, 1500)) p.horizontal_accuracy = b.accuracy;
        await tg('editMessageLiveLocation', p);
        return out(200, { ok: true });
      }

      case 'live-stop': {
        if (!isChatId(b.chatId) || !isMsgId(b.messageId)) return bad('params');
        await tg('stopMessageLiveLocation', { chat_id: Number(b.chatId), message_id: b.messageId });
        return out(200, { ok: true });
      }
    }
  } catch (e) {
    console.error('telegram proxy:', b.action, e && e.status ? 'status ' + e.status + (e.desc ? ' ' + e.desc : '') : 'network');   /* never the token or message text */
    const code = mapError(e);
    return bad(code, code === 'blocked' || code === 'chat-not-found' ? 422 : code === 'conflict' ? 409 : 502);
  }
  return bad('action');
};
