/* SafeHer Telegram Webhook (Vercel serverless function, CommonJS, Node 24+).
   Handles:
     1) Incoming Telegram updates (verified via X-Telegram-Bot-Api-Secret-Token):
        /start <code>  -> links contact in private Vercel Blob + replies immediately with welcome & actions
        /start         -> welcomes user + Open SafeHer button + helplines + guide
        /status        -> shows whether this chat is connected to SafeHer
        /helplines     -> India emergency helpline numbers
        /app           -> launches SafeHer web app
        /help          -> guide to commands & alerts
        /unlink        -> confirm & disconnect alerts on this chat
        callback_query -> ack (Acknowledge SOS), helplines, howto, unlink_confirm, unlink_cancel
     2) Authenticated one-time setup (POST with X-SafeHer-Setup matching TELEGRAM_WEBHOOK_SECRET):
        registers webhook URL, bot commands, descriptions, and persistent "Open SafeHer" menu button. */
'use strict';

const crypto = require('crypto');
const { put: blobPut, get: blobGet, del: blobDel } = require('@vercel/blob');
let metric = null;
try { ({ metric } = require('@vercel/functions')); } catch (e) { metric = null; }

const APP_URL = 'https://safeher-safe.vercel.app/';
const WEBHOOK_URL = 'https://safeher-safe.vercel.app/api/telegram-webhook';
const TOKEN_RE = /^\d{3,}:[A-Za-z0-9_-]{20,}$/;
const CODE_RE = /^[A-Za-z0-9_-]{8,64}$/;

const COMMANDS = [
  { command: 'start', description: 'Connect to SafeHer & get started' },
  { command: 'status', description: 'Check your SafeHer connection status' },
  { command: 'helplines', description: 'India emergency helpline numbers' },
  { command: 'app', description: 'Open the SafeHer Safety App' },
  { command: 'help', description: 'How SafeHer alerts & commands work' },
  { command: 'unlink', description: 'Disconnect this chat from SafeHer' }
];

const HELPLINES_TEXT = [
  '\uD83D\uDCDE Emergency Helplines (India)',
  '',
  '\u2022 112 \u2014 National Emergency (Police / Fire / Ambulance)',
  '\u2022 181 \u2014 Women Helpline (24\u00D77)',
  '\u2022 1091 \u2014 Women Police Helpline',
  '\u2022 1098 \u2014 Childline',
  '\u2022 1930 \u2014 Cyber Crime Helpline',
  '\u2022 7827170170 \u2014 NCW 24\u00D77 Helpline',
  '',
  'If someone sends you an SOS and you cannot reach them, call 112 immediately and share their live location.'
].join('\n');

const HOWTO_TEXT = [
  '\uD83D\uDD17 How to Connect SafeHer to Telegram',
  '',
  '1. Open SafeHer: ' + APP_URL,
  '2. Go to Contacts \u2192 tap "Add Telegram" next to a trusted contact (or open Share Location \u2192 "Link on Telegram").',
  '3. Send that personal invite link to your family member or friend and ask them to tap START.',
  '',
  'Once they tap START, SafeHer links them automatically in seconds \u2014 no API keys or setup required.'
].join('\n');

const HELP_TEXT = [
  '\uD83D\uDEE1\uFE0F SafeHer Alert Bot \u2014 Commands',
  '',
  '/start \u2014 Connect as a trusted contact & welcome guide',
  '/status \u2014 Check whether this chat is linked to SafeHer',
  '/helplines \u2014 Quick list of emergency helpline numbers',
  '/app \u2014 Open the SafeHer web app',
  '/unlink \u2014 Disconnect alerts on this chat',
  '/help \u2014 Show this help message',
  '',
  'When an SOS is triggered in SafeHer, linked contacts receive an instant alert message, a live moving GPS pin, and a quick Acknowledge button.'
].join('\n');

function recordMetric(name, value, attrs) {
  try { if (typeof metric === 'function') metric(name, value, attrs); } catch (e) {}
}

function clean(v) { return String(v || '').trim().replace(/^["']+|["']+$/g, ''); }

function safeEq(a, b) {
  const sa = String(a || ''), sb = String(b || '');
  if (!sa || !sb || sa.length !== sb.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(sa, 'utf8'), Buffer.from(sb, 'utf8')); } catch (e) { return false; }
}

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

async function putJson(pathname, obj) {
  await blobPut(pathname, JSON.stringify(obj), {
    access: 'private',
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: 'application/json'
  });
}

async function getJson(pathname) {
  try {
    const res = await blobGet(pathname, { access: 'private', useCache: false });
    if (!res || res.statusCode !== 200 || !res.stream) return null;
    return JSON.parse(await new Response(res.stream).text());
  } catch (e) {
    const msg = String((e && e.message) || '');
    if (/not found|404|BlobNotFound/i.test(msg) || (e && e.status === 404)) return null;
    console.error('webhook blob read:', msg.slice(0, 120));
    return null;
  }
}

async function delPath(pathname) {
  try { await blobDel(pathname); } catch (e) {}
}

function mainButtons() {
  return {
    inline_keyboard: [
      [{ text: '\uD83D\uDEE1\uFE0F Open SafeHer App', web_app: { url: APP_URL } }],
      [{ text: '\uD83D\uDCDE Emergency Helplines', callback_data: 'helplines' }, { text: '\u2753 How to Connect', callback_data: 'howto' }]
    ]
  };
}

async function runSetup(token, secret) {
  const tg = (m, p) => callTelegram(token, m, p);
  const me = await tg('getMe');
  await tg('setWebhook', {
    url: WEBHOOK_URL,
    secret_token: secret,
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: false
  });
  await tg('setMyCommands', { commands: COMMANDS });
  await tg('setMyShortDescription', {
    short_description: "Instant SOS alerts & live location sharing for SafeHer Women's Safety App."
  });
  await tg('setMyDescription', {
    description: 'SafeHer Alert connects trusted family & friends to SafeHer (' + APP_URL + '). When an SOS is triggered, you receive instant emergency alerts, live moving GPS location, and quick action buttons right here in Telegram.'
  });
  await tg('setChatMenuButton', {
    menu_button: { type: 'web_app', text: 'Open SafeHer', web_app: { url: APP_URL } }
  });
  return { ok: true, botUsername: me.username, webhookUrl: WEBHOOK_URL, commands: COMMANDS.length, menuButton: true };
}

async function handleMessage(tg, m) {
  if (!m || !m.chat || m.chat.type !== 'private') return 'ignored';
  const chatId = Number(m.chat.id);
  const firstName = String(m.chat.first_name || (m.from && m.from.first_name) || 'Friend').slice(0, 40);
  const username = String(m.chat.username || (m.from && m.from.username) || '').slice(0, 40);
  const rawText = typeof m.text === 'string' ? m.text.trim() : '';
  if (!rawText) return 'ignored';

  const parts = rawText.split(/\s+/);
  const cmd = parts[0].toLowerCase().replace(/@[a-z0-9_]+$/i, '');
  const arg = parts[1] || '';

  if (cmd === '/start' && arg && CODE_RE.test(arg)) {
    const now = new Date().toISOString();
    const record = { chatId, name: firstName, username, linkedAt: now };
    await Promise.all([
      putJson('links/' + arg + '.json', record),
      putJson('chats/' + chatId + '.json', Object.assign({ linked: true, lastCode: arg }, record))
    ]);
    await tg('sendMessage', {
      chat_id: chatId,
      text: [
        '\u2705 Connected, ' + firstName + '!',
        '',
        'You are now a SafeHer trusted contact. Whenever an SOS alert or live location is shared with you, it will appear right here with a live map and quick actions.',
        '',
        'Tip: Keep notifications enabled for this chat so you never miss an alert. Use /help anytime to see available commands.'
      ].join('\n'),
      reply_markup: mainButtons()
    });
    return 'start_link';
  }

  if (cmd === '/start') {
    await tg('sendMessage', {
      chat_id: chatId,
      text: [
        '\uD83D\uDEE1\uFE0F Welcome to SafeHer Alert, ' + firstName + '!',
        '',
        'SafeHer sends instant SOS alerts and live moving GPS locations directly to trusted contacts on Telegram \u2014 no API keys or setup needed.',
        '',
        '\u2022 Invited by someone? Ask them for their SafeHer invite link and tap it to connect automatically.',
        '\u2022 Using SafeHer yourself? Tap "Open SafeHer App" below and link your trusted contacts in Contacts or Share Location.'
      ].join('\n'),
      reply_markup: mainButtons()
    });
    return 'start_plain';
  }

  if (cmd === '/status') {
    const info = await getJson('chats/' + chatId + '.json');
    if (info && info.linked) {
      const when = info.linkedAt ? new Date(info.linkedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : 'recently';
      await tg('sendMessage', {
        chat_id: chatId,
        text: '\uD83D\uDFE2 Connected to SafeHer\n\nThis chat is linked as a trusted contact (connected ' + when + ') and ready to receive SOS alerts & live location.',
        reply_markup: {
          inline_keyboard: [
            [{ text: '\uD83D\uDEE1\uFE0F Open SafeHer App', web_app: { url: APP_URL } }],
            [{ text: '\uD83D\uDD0C Unlink this chat', callback_data: 'unlink_ask' }]
          ]
        }
      });
    } else {
      await tg('sendMessage', {
        chat_id: chatId,
        text: '\u26AA Not linked yet\n\nTo connect, open a SafeHer invite link sent by someone you trust, or open SafeHer below to link your own phone.',
        reply_markup: mainButtons()
      });
    }
    return 'status';
  }

  if (cmd === '/helplines') {
    await tg('sendMessage', { chat_id: chatId, text: HELPLINES_TEXT, reply_markup: { inline_keyboard: [[{ text: '\uD83D\uDEE1\uFE0F Open SafeHer App', web_app: { url: APP_URL } }]] } });
    return 'helplines';
  }

  if (cmd === '/app') {
    await tg('sendMessage', {
      chat_id: chatId,
      text: '\uD83D\uDEE1\uFE0F Launch SafeHer\n\nOpen inside Telegram or in your mobile browser (recommended for phone calls, camera, and GPS permissions):',
      reply_markup: {
        inline_keyboard: [
          [{ text: '\uD83D\uDEE1\uFE0F Open in Telegram', web_app: { url: APP_URL } }],
          [{ text: '\uD83C\uDF10 Open in Browser', url: APP_URL }]
        ]
      }
    });
    return 'app';
  }

  if (cmd === '/help') {
    await tg('sendMessage', { chat_id: chatId, text: HELP_TEXT, reply_markup: mainButtons() });
    return 'help';
  }

  if (cmd === '/unlink') {
    await tg('sendMessage', {
      chat_id: chatId,
      text: 'Do you want to mark this chat as unlinked from SafeHer? You can reconnect anytime using a new invite link.',
      reply_markup: {
        inline_keyboard: [[
          { text: 'Yes, unlink', callback_data: 'unlink_confirm' },
          { text: 'Cancel', callback_data: 'unlink_cancel' }
        ]]
      }
    });
    return 'unlink';
  }

  await tg('sendMessage', {
    chat_id: chatId,
    text: 'I received your message! Use /help to see commands, /helplines for emergency numbers, or open SafeHer below.',
    reply_markup: mainButtons()
  });
  return 'text_fallback';
}

async function handleCallback(tg, cq) {
  const id = cq.id;
  const data = String(cq.data || '');
  const chatId = cq.message && cq.message.chat && Number(cq.message.chat.id);
  const msgId = cq.message && cq.message.message_id;
  const who = String((cq.from && cq.from.first_name) || 'Contact').slice(0, 32);

  if (data === 'acked') {
    await tg('answerCallbackQuery', { callback_query_id: id, text: 'Already acknowledged.' });
    return 'cb_acked';
  }

  if (data === 'ack') {
    await tg('answerCallbackQuery', { callback_query_id: id, text: 'Marked as acknowledged!' });
    if (chatId && msgId) {
      const timeStr = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
      const oldRows = (cq.message.reply_markup && Array.isArray(cq.message.reply_markup.inline_keyboard)) ? cq.message.reply_markup.inline_keyboard : [];
      const newRows = oldRows.map(row => row.map(btn => btn.callback_data === 'ack'
        ? { text: '\u2705 Acknowledged by ' + who + ' (' + timeStr + ')', callback_data: 'acked' }
        : btn));
      try { await tg('editMessageReplyMarkup', { chat_id: chatId, message_id: msgId, reply_markup: { inline_keyboard: newRows } }); } catch (e) {}
      await tg('sendMessage', {
        chat_id: chatId,
        text: '\u2705 Alert marked as seen by ' + who + ' (' + timeStr + ' IST). Please call them right away \u2014 if unreachable, dial 112.'
      });
    }
    return 'cb_ack';
  }

  if (data === 'helplines') {
    await tg('answerCallbackQuery', { callback_query_id: id });
    if (chatId) await tg('sendMessage', { chat_id: chatId, text: HELPLINES_TEXT });
    return 'cb_helplines';
  }

  if (data === 'howto') {
    await tg('answerCallbackQuery', { callback_query_id: id });
    if (chatId) await tg('sendMessage', { chat_id: chatId, text: HOWTO_TEXT, reply_markup: { inline_keyboard: [[{ text: '\uD83D\uDEE1\uFE0F Open SafeHer App', web_app: { url: APP_URL } }]] } });
    return 'cb_howto';
  }

  if (data === 'unlink_ask') {
    await tg('answerCallbackQuery', { callback_query_id: id });
    if (chatId) {
      await tg('sendMessage', {
        chat_id: chatId,
        text: 'Confirm unlinking this chat from SafeHer status?',
        reply_markup: { inline_keyboard: [[{ text: 'Yes, unlink', callback_data: 'unlink_confirm' }, { text: 'Cancel', callback_data: 'unlink_cancel' }]] }
      });
    }
    return 'cb_unlink_ask';
  }

  if (data === 'unlink_confirm') {
    await tg('answerCallbackQuery', { callback_query_id: id, text: 'Unlinked.' });
    if (chatId) {
      await delPath('chats/' + chatId + '.json');
      await tg('sendMessage', { chat_id: chatId, text: '\uD83D\uDD15 This chat has been unlinked. To also stop future alerts from a device, ask the SafeHer user to remove this contact or block this bot. You can reconnect anytime with a new invite link.' });
    }
    return 'cb_unlink_confirm';
  }

  if (data === 'unlink_cancel') {
    await tg('answerCallbackQuery', { callback_query_id: id, text: 'Cancelled.' });
    if (chatId) await tg('sendMessage', { chat_id: chatId, text: '\u2705 Your SafeHer connection stays active.' });
    return 'cb_unlink_cancel';
  }

  await tg('answerCallbackQuery', { callback_query_id: id });
  return 'cb_other';
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const out = (code, obj) => { res.statusCode = code; res.end(JSON.stringify(obj)); };

  if (req.method === 'GET') return out(200, { ok: true, service: 'safeher-telegram-webhook' });
  if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return out(405, { ok: false, error: 'method' }); }

  const token = clean(process.env.TELEGRAM_BOT_TOKEN);
  const secret = clean(process.env.TELEGRAM_WEBHOOK_SECRET);
  if (!token || !TOKEN_RE.test(token)) return out(503, { ok: false, error: 'not-configured' });
  if (!secret) return out(503, { ok: false, error: 'secret-not-configured' });

  /* One-time authenticated setup call */
  const setupHdr = req.headers['x-safeher-setup'];
  if (setupHdr && safeEq(setupHdr, secret)) {
    try {
      const info = await runSetup(token, secret);
      recordMetric('safeher.telegram.webhook', 1, { kind: 'setup', outcome: 'ok' });
      return out(200, info);
    } catch (e) {
      console.error('telegram setup:', e && e.status ? 'status ' + e.status + ' ' + (e.desc || '') : 'error');
      recordMetric('safeher.telegram.webhook', 1, { kind: 'setup', outcome: 'error' });
      return out(502, { ok: false, error: 'setup-failed' });
    }
  }

  /* Telegram webhook update validation */
  const tgSecret = req.headers['x-telegram-bot-api-secret-token'];
  if (!safeEq(tgSecret, secret)) return out(403, { ok: false, error: 'forbidden' });

  let update = req.body;
  if (typeof update === 'string') { try { update = JSON.parse(update); } catch (e) { update = null; } }
  if (!update || typeof update !== 'object') return out(200, { ok: true });

  const tg = (m, p) => callTelegram(token, m, p);
  let kind = 'other';
  try {
    if (update.message) kind = await handleMessage(tg, update.message);
    else if (update.callback_query) kind = await handleCallback(tg, update.callback_query);
    recordMetric('safeher.telegram.webhook', 1, { kind, outcome: 'ok' });
  } catch (e) {
    console.error('telegram webhook:', kind, e && e.status ? 'status ' + e.status + ' ' + (e.desc || '') : String((e && e.message) || 'error').slice(0, 120));
    recordMetric('safeher.telegram.webhook', 1, { kind, outcome: 'error' });
  }
  return out(200, { ok: true });
};
