/* SafeHer Fast2SMS proxy (Vercel serverless function, CommonJS, Node 24+).
   Replaces fragile third-party public CORS proxies so emergency SMS goes directly from
   SafeHer's own server to Fast2SMS over HTTPS POST (never exposing API keys in URL query strings).
   API keys and message contents are NEVER logged.
   GET /api/sms -> { ok: true, service: 'safeher-sms' }
   POST /api/sms + JSON: { apiKey, numbers: string[] | string, message: string } */
'use strict';

let metric = null;
try { ({ metric } = require('@vercel/functions')); } catch (e) { metric = null; }

const ALLOWED_HOSTS = ['safeher-safe.vercel.app', 'safeher-safety-app.vercel.app'];
const HOST_RE = /^safeher-(?:safe|safety-app|safety)-[a-z0-9-]+-bjayant231-9410s-projects\.vercel\.app$/;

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

function normalizeNumbers(input) {
  const raw = Array.isArray(input) ? input : String(input || '').split(',');
  const seen = new Set();
  const list = [];
  for (const item of raw) {
    const digits = String(item || '').replace(/\D/g, '').slice(-10);
    if (digits.length === 10 && !seen.has(digits)) {
      seen.add(digits);
      list.push(digits);
      if (list.length >= 25) break;
    }
  }
  return list;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const out = (code, obj) => { res.statusCode = code; res.end(JSON.stringify(obj)); };
  const bad = (error, message, code) => out(code || 400, { ok: false, error, message: message || error });

  if (req.method === 'GET') return out(200, { ok: true, service: 'safeher-sms' });
  if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return bad('method', 'Method not allowed.', 405); }

  const origin = requestOrigin(req);
  if (!origin || !originOk(origin)) return bad('origin', 'Origin not allowed.', 403);
  if (!/^application\/json/i.test(String(req.headers['content-type'] || ''))) return bad('content-type', 'JSON required.', 415);

  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return bad('body', 'Invalid request body.');

  const apiKey = String(b.apiKey || '').trim();
  if (apiKey.length < 10 || apiKey.length > 256 || /^•+$/.test(apiKey)) {
    return bad('bad-key', 'Invalid Fast2SMS API key.');
  }

  const numbers = normalizeNumbers(b.numbers);
  if (!numbers.length) return bad('numbers', 'No valid 10-digit phone numbers.');

  const message = String(b.message || '').trim();
  if (!message || message.length > 1000) return bad('message', 'Message is required (max 1000 chars).');

  const startedAt = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10000);

  try {
    const r = await fetch('https://www.fast2sms.com/dev/bulkV2', {
      method: 'POST',
      headers: {
        authorization: apiKey,
        'content-type': 'application/json',
        'cache-control': 'no-cache'
      },
      body: JSON.stringify({
        route: 'q',
        message,
        language: 'english',
        flash: 0,
        numbers: numbers.join(',')
      }),
      signal: ctl.signal
    });
    const data = await r.json().catch(() => null);
    const latency = Date.now() - startedAt;

    if (data && data.return === true) {
      recordMetric('safeher.sms.send', 1, { outcome: 'ok' });
      recordMetric('safeher.sms.latency_ms', latency, { outcome: 'ok' });
      return out(200, { ok: true, count: numbers.length, requestId: data.request_id || null });
    }

    const rawReason = Array.isArray(data && data.message)
      ? data.message.join(', ')
      : String((data && data.message) || ('HTTP ' + r.status));
    const lower = rawReason.toLowerCase();

    let code = 'sms-error';
    let friendly = rawReason.slice(0, 180);
    if (lower.includes('complete one transaction') || lower.includes('wallet') || lower.includes('balance')) {
      code = 'wallet-recharge';
      friendly = 'Recharge your Fast2SMS wallet with \u20B9100+ before API SMS works.';
    } else if (lower.includes('authorization') || r.status === 401 || r.status === 403) {
      code = 'bad-key';
      friendly = 'Fast2SMS API key rejected. Copy it again from fast2sms.com \u2192 Dev API.';
    } else if (lower.includes('number')) {
      code = 'invalid-number';
      friendly = 'One or more phone numbers were rejected by Fast2SMS.';
    } else if (r.status === 429) {
      code = 'rate-limited';
      friendly = 'Fast2SMS rate limit reached. Try again in a moment.';
    }

    recordMetric('safeher.sms.send', 1, { outcome: code });
    recordMetric('safeher.sms.latency_ms', latency, { outcome: code });
    return bad(code, friendly, r.status === 429 ? 429 : 502);
  } catch (e) {
    const isTimeout = !!(e && e.name === 'AbortError');
    const code = isTimeout ? 'timeout' : 'upstream';
    recordMetric('safeher.sms.send', 1, { outcome: code });
    recordMetric('safeher.sms.latency_ms', Date.now() - startedAt, { outcome: code });
    return bad(code, isTimeout ? 'SMS service timed out. Try again.' : 'Could not reach Fast2SMS right now.', 502);
  } finally {
    clearTimeout(timer);
  }
};
