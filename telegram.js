/* SafeHer Telegram client helper -> window.SafeHerTG. Loads after script.js, before ui.js. Classic script, no dependencies.
   Two ways in: a bot token pasted in the app (localStorage safeher_tg_token) = this page calls api.telegram.org itself; no token = our own POST endpoint api/telegram (token in Vercel env vars).
   The token is sent ONLY to api.telegram.org (see Direct mode below), never to a third-party proxy, a log or an error.
   Offline, a local static server or file:// gives a rejected promise with a code; callers show a clear message and carry on.
   Storage: safeher_telegram = [{ chatId, name, contactId|null }] (one record per linked contact; a link is appended or updated by contactId);
   safeher_tg_pending = [{ code, contactId|null, name, createdAt }] (one invite per contactId, each waiting for that contact to tap Start;
   watch() keeps checking all of them in ONE loop, also after a reload, for up to 23 h each; the old single-object format is read and upgraded;
   window event safeher:tg-expired {contactIds} fires once per invite that ran out its 23 h). */
(function () {
  'use strict';
  const KEY = 'safeher_telegram', URL_API = 'api/telegram';
  const fail = (code, extra) => Object.assign(new Error(code), { code }, extra || {});

  /* Direct mode: a BotFather token saved with setToken() (localStorage safeher_tg_token) makes api() talk to Telegram from this page, with the same requests, replies, texts and
     error codes as api/telegram. The token is used in ONE place, the URL https://api.telegram.org/bot<token>/<method>: never a third-party / CORS proxy, never a log, event, toast or
     error (every failure leaves as fail(code), a bare code; Telegram's own error text is token-blanked and stays inside this block). */
  const TKEY = 'safeher_tg_token', TOKEN_RE = /^\d{3,}:[A-Za-z0-9_-]{20,}$/, TG = 'https://api.telegram.org/bot';
  const CONFIRM_TEXT = '\u2705 You\u2019re now a SafeHer trusted contact. If the person who invited you ever sends an SOS, you will hear about it here.';
  const cleanToken = v => String(v || '').trim().replace(/^["']+|["']+$/g, '').trim();
  function readToken() { try { const t = cleanToken(localStorage.getItem(TKEY)); return TOKEN_RE.test(t) ? t : ''; } catch (e) { return ''; } }
  const isChatId = v => (typeof v === 'number' && Number.isSafeInteger(v)) || (typeof v === 'string' && /^-?\d{1,15}$/.test(v));
  const inRange = (v, a, b) => typeof v === 'number' && isFinite(v) && v >= a && v <= b, isMsgId = v => Number.isSafeInteger(v) && v > 0;
  function tgErr(e, late) {   /* whatever was thrown inside tgRun -> the Error the callers get */
    const s = e && e.status;
    if (late || (e && e.name === 'AbortError')) return fail('timeout');
    if (e && typeof e.code === 'string') return e;   /* our own: code | chatId | text | params | livePeriod | action */
    if (s === 401 || s === 404) return fail('bad-token');   /* 404 = malformed token */
    if (s === 409) return fail('conflict');
    if (s === 403) return fail('blocked');
    if (s === 400 && /chat not found/i.test(e.desc)) return fail('chat-not-found');
    if (s === 400 && /message (?:can't be edited|to edit not found|is not modified)/i.test(e.desc)) return fail('live-expired');
    if (s === 429) return fail('rate-limited');
    return s ? fail('telegram-error') : fail('unreachable', { direct: true });   /* no HTTP status = fetch threw (network, DNS, CORS) */
  }
  /* work(tg) talks to Telegram under ONE 10 s deadline for the whole action. tg(method, params) -> Promise<result>; an HTTP failure reaches work as { status, desc }. */
  function tgRun(tok, work) {
    if (navigator.onLine === false) return Promise.reject(fail('offline'));
    const ctl = typeof AbortController === 'function' ? new AbortController() : null; let late = false;
    const to = setTimeout(() => { late = true; if (ctl) ctl.abort(); }, 10000);
    const tg = (method, params) => fetch(TG + tok + '/' + method, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params || {}), signal: ctl ? ctl.signal : undefined })
      .then(r => r.json().catch(() => null).then(j => {
        if (j && j.ok) return j.result;
        throw { status: r.status, desc: String((j && j.description) || '').split(tok).join('***').slice(0, 200) };
      }));
    return Promise.resolve().then(() => work(tg)).then(v => { clearTimeout(to); return v; }, e => { clearTimeout(to); throw tgErr(e, late); });
  }
  /* The 6 actions of api/telegram: same inputs, same replies. */
  function direct(tok, action, d) {
    d = d || {};
    return tgRun(tok, tg => {
      const acc = p => { if (inRange(d.accuracy, 0, 1500)) p.horizontal_accuracy = d.accuracy; return p; };
      switch (action) {
        case 'info': return tg('getMe').then(r => { if (!r || typeof r.username !== 'string') throw fail('telegram-error'); return { ok: true, username: r.username }; });
        case 'link-status': {
          if (typeof d.code !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(d.code)) throw fail('code');
          const p = { offset: -100, limit: 100, timeout: 0, allowed_updates: ['message'] }, want = '/start ' + d.code;
          return tg('getUpdates', p).catch(e => {   /* a webhook blocks getUpdates (409): remove it once and retry once; any other 409 = another program polls this bot */
            if (e && e.status === 409 && /webhook/i.test(e.desc)) return tg('deleteWebhook', {}).then(() => tg('getUpdates', p));
            throw e;
          }).then(ups => {
            for (let i = ups.length - 1; i >= 0; i--) {
              const m = ups[i] && ups[i].message;
              if (m && m.chat && m.chat.type === 'private' && typeof m.text === 'string' && m.text.trim() === want && isChatId(m.chat.id)) {
                const name = String(m.chat.first_name || (m.from && m.from.first_name) || '').slice(0, 40);
                return tg('sendMessage', { chat_id: m.chat.id, text: CONFIRM_TEXT }).catch(() => null).then(() => ({ ok: true, linked: true, chatId: m.chat.id, name }));   /* confirmation is best effort */
              }
            }
            return { ok: true, linked: false };
          });
        }
        case 'claim-pin':
          throw fail('direct-pin-unsupported');
        case 'send':
          if (!isChatId(d.chatId)) throw fail('chatId');
          if (typeof d.text !== 'string' || !d.text.length || d.text.length > 4096) throw fail('text');
          return tg('sendMessage', { chat_id: Number(d.chatId), text: d.text }).then(r => ({ ok: true, messageId: r.message_id }));
        case 'live-start': {
          if (!isChatId(d.chatId) || !inRange(d.lat, -90, 90) || !inRange(d.lng, -180, 180)) throw fail('params');
          const period = d.livePeriod === undefined ? 3600 : d.livePeriod;
          if (!Number.isSafeInteger(period) || period < 60 || period > 86400) throw fail('livePeriod');
          return tg('sendLocation', acc({ chat_id: Number(d.chatId), latitude: d.lat, longitude: d.lng, live_period: period })).then(r => ({ ok: true, messageId: r.message_id }));
        }
        case 'live-update':
          if (!isChatId(d.chatId) || !isMsgId(d.messageId) || !inRange(d.lat, -90, 90) || !inRange(d.lng, -180, 180)) throw fail('params');
          return tg('editMessageLiveLocation', acc({ chat_id: Number(d.chatId), message_id: d.messageId, latitude: d.lat, longitude: d.lng }))
            .then(() => ({ ok: true }), e => {
              if (e && e.status === 400 && /message is not modified/i.test(e.desc)) return { ok: true, unchanged: true };
              throw e;
            });
        case 'live-stop':
          if (!isChatId(d.chatId) || !isMsgId(d.messageId)) throw fail('params');
          return tg('stopMessageLiveLocation', { chat_id: Number(d.chatId), message_id: d.messageId })
            .then(() => ({ ok: true }), e => {
              if (e && e.status === 400 && /message (?:is not modified|can't be edited|to edit not found)/i.test(e.desc)) return { ok: true, alreadyStopped: true };
              throw e;
            });
      }
      throw fail('action');
    });
  }

  /* viaProxy: one POST to the Vercel function (no token saved). Resolves the parsed { ok: true, ... }; rejects Error with .code:
     offline | unreachable | timeout | not-configured | origin | bad-token | conflict | blocked | chat-not-found | rate-limited | telegram-error | upstream | ...
     unreachable with .noApi = true means there is no function here (file:// or a plain static / local server). */
  function viaProxy(action, data) {
    return new Promise((resolve, reject) => {
      if (!/^https?:$/.test(location.protocol)) return reject(fail('unreachable', { noApi: true }));
      if (navigator.onLine === false) return reject(fail('offline'));
      const ctl = typeof AbortController === 'function' ? new AbortController() : null, to = setTimeout(() => ctl && ctl.abort(), 10000);
      fetch(URL_API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ action }, data || {})), signal: ctl ? ctl.signal : undefined })
        .then(r => r.json().catch(() => null).then(j => ({ j, status: r.status })))
        .then(x => { const j = x.j; clearTimeout(to); if (j && j.ok) resolve(j); else reject(j && j.error ? fail(String(j.error)) : fail('unreachable', { noApi: [404, 405, 501].indexOf(x.status) !== -1 })); })
        .catch(e => { clearTimeout(to); reject(fail(e && e.name === 'AbortError' ? 'timeout' : 'unreachable')); });
    });
  }

  /* api(action, data) -> Promise<{ ok: true, ... }>; rejects Error with .code (the list above, plus code | chatId | text | params | livePeriod | action for bad input).
     Token saved = direct mode (unreachable then has .direct = true: this browser could not reach Telegram itself; on http(s) it is retried ONCE through the function, and if the
     function has no real answer either, the direct failure is what comes back). No token = the function, exactly as before. */
  const NO_ANSWER = ['unreachable', 'timeout', 'not-configured', 'origin', 'bad-token', 'upstream'];   /* the function is absent, unset or failing: that says nothing about this bot */
  function api(action, data) {
    const tok = readToken();
    if (!tok) return viaProxy(action, data);
    return direct(tok, action, data).catch(e => {
      if (e.code !== 'unreachable' || !/^https?:$/.test(location.protocol)) throw e;
      return viaProxy(action, data).catch(x => { throw NO_ANSWER.indexOf(x.code) !== -1 ? e : x; });
    });
  }

  /* Token. setToken(tok): trims it, strips quotes, checks the format, asks Telegram getMe with it and saves it ONLY if that works; resolves { username }; rejects with
     bad-token | offline | unreachable | timeout | telegram-error | storage. clearToken() forgets it (back to the function). hasToken() = is one saved. */
  function setToken(tok) {
    const t = cleanToken(tok);
    if (!TOKEN_RE.test(t)) return Promise.reject(fail('bad-token'));
    return tgRun(t, tg => tg('getMe')).then(r => {
      if (!r || typeof r.username !== 'string') throw fail('telegram-error');
      try { localStorage.setItem(TKEY, t); } catch (e) {}
      if (readToken() !== t) throw fail('storage');   /* blocked or full: it was NOT saved, so do not say it was */
      infoCache = null; tokGen++;
      return { username: r.username };
    });
  }
  function clearToken() { try { localStorage.removeItem(TKEY); } catch (e) {} infoCache = null; tokGen++; }
  const hasToken = () => !!readToken();

  /* diagnose() -> Promise<{ mode: 'direct' | 'proxy' | 'none', bot: username | null, webhook: true | false | null, error: code | null }>; never rejects.
     direct = a token is saved (getMe + getWebhookInfo from here); proxy = no token and the Vercel function is set up (its GET health check);
     none = no token and no usable function (error: not-configured | unreachable | offline). webhook null = not known. */
  function diagnose() {
    const out = (mode, bot, webhook, error) => ({ mode, bot: bot || null, webhook: typeof webhook === 'boolean' ? webhook : null, error: error || null }), tok = readToken();
    if (tok) return tgRun(tok, tg => Promise.all([tg('getMe'), tg('getWebhookInfo').catch(() => null)])).then(
      a => a[0] && typeof a[0].username === 'string' ? out('direct', a[0].username, a[1] ? !!a[1].url : null, null) : out('direct', null, null, 'telegram-error'),
      e => out('direct', null, null, e.code));
    if (navigator.onLine === false) return Promise.resolve(out('none', null, null, 'offline'));
    if (!/^https?:$/.test(location.protocol)) return Promise.resolve(out('none', null, null, 'unreachable'));
    const ctl = typeof AbortController === 'function' ? new AbortController() : null, to = setTimeout(() => ctl && ctl.abort(), 10000);
    return fetch(URL_API, { cache: 'no-store', signal: ctl ? ctl.signal : undefined }).then(r => r.json().catch(() => null)).then(h => {   /* GET = the function's health check */
      clearTimeout(to);
      if (!h || typeof h.configured !== 'boolean') return out('none', null, null, 'unreachable');   /* no function here */
      if (!h.configured) return out('none', null, null, 'not-configured');
      return h.ok ? out('proxy', h.botUsername, h.webhookActive, null) : out('proxy', null, null, /token/i.test(String(h.hint)) ? 'bad-token' : 'upstream');
    }, () => { clearTimeout(to); return out('none', null, null, 'unreachable'); });
  }

  /* Recipients. rawRecipients() = one record per linked contact (two contacts may share one chat); getRecipients() = what SOS sends to,
     one entry per chat (same shape and order as before). */
  function rawRecipients() {
    try {
      const a = JSON.parse(localStorage.getItem(KEY) || '[]');
      return (Array.isArray(a) ? a : []).filter(r => r && /^-?\d{1,15}$/.test(String(r.chatId)))
        .map(r => ({ chatId: Number(r.chatId), name: String(r.name || ''), contactId: r.contactId == null ? null : r.contactId }));
    } catch (e) { return []; }
  }
  function getRecipients() { const seen = {}; return rawRecipients().filter(r => !seen[r.chatId] && (seen[r.chatId] = 1)); }
  function setRecipients(list) { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch (e) {} return getRecipients(); }
  const sameId = (a, b) => (a == null && b == null) || (a != null && b != null && String(a) === String(b));
  const linkFor = id => rawRecipients().find(r => sameId(r.contactId, id)) || null;   /* this contact's link, or null */
  function upsertRecipient(rec) {   /* append, or update the record with the same contactId; never touches the others */
    const list = rawRecipients();
    let i = list.findIndex(r => sameId(r.contactId, rec.contactId));
    if (i < 0 && rec.contactId != null) i = list.findIndex(r => r.contactId == null && r.chatId === rec.chatId);   /* adopt an old unattached link to the same chat */
    if (i < 0) list.push(rec); else list[i] = rec;
    return setRecipients(list);
  }

  /* Link flow */
  let infoCache = null, tokGen = 0;   /* tokGen counts token changes: a reply that belongs to the old token never fills the cache */
  const info = () => { if (infoCache) return Promise.resolve(infoCache); const g = tokGen; return api('info').then(j => { const r = { username: j.username }; if (g === tokGen) infoCache = r; return r; }); };
  function newCode() {
    const abc = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789', n = 20, b = new Uint8Array(n);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(b); else for (let i = 0; i < n; i++) b[i] = Math.floor(Math.random() * 256);
    let s = 'sh'; for (let i = 0; i < n; i++) s += abc[b[i] % abc.length]; return s;
  }
  const linkUrl = (username, code) => 'https://t.me/' + username + '?start=' + code;
  const checkLink = code => api('link-status', { code }).then(j => j.linked ? { linked: true, chatId: j.chatId, name: String(j.name || '') } : { linked: false });

  /* Poll every ~3 s for up to ~3 min. h = { onLinked(r), onFail(err), onTimeout() }. Returns { stop(), check() }. */
  function poll(code, h, o) {
    o = Object.assign({ every: 3000, max: 180000, fails: 3 }, o);
    let stopped = false, timer = null, busy = false, bad = 0, t0 = Date.now();
    const stop = () => { stopped = true; clearTimeout(timer); };
    const later = () => { if (stopped) return; if (Date.now() - t0 >= o.max) { stop(); h.onTimeout(); } else timer = setTimeout(tick, o.every); };
    function tick() {
      if (stopped || busy) return; busy = true;
      checkLink(code).then(r => { busy = false; if (stopped) return; bad = 0; if (r.linked) { stop(); h.onLinked(r); } else later(); },
        e => { busy = false; if (stopped) return; bad++; if (bad >= o.fails || e.code === 'not-configured' || e.code === 'offline') { stop(); h.onFail(e); } else later(); });
    }
    tick();
    return { stop, check() { if (stopped) { stopped = false; bad = 0; t0 = Date.now(); } clearTimeout(timer); tick(); } };
  }

  /* Pending invites: one per contactId (null = no saved contact), kept in localStorage so a link survives leaving the step, a reload or
     closing the app. Each is good for 23 h. */
  const PKEY = 'safeher_tg_pending', MAX_AGE = 23 * 3600 * 1000;   /* Telegram keeps unread updates 24 h */
  function writePending(list) { try { if (list.length) localStorage.setItem(PKEY, JSON.stringify(list)); else localStorage.removeItem(PKEY); } catch (e) {} }
  const told = {};   /* codes whose expiry was already announced (a failed write must never make the event repeat) */
  function readPending() {   /* every valid, fresh invite; expired or damaged ones are dropped (and the old single-object format upgraded) */
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(PKEY) || 'null'); } catch (e) {}
    const arr = Array.isArray(raw) ? raw : raw ? [raw] : [], now = Date.now(), seen = {};
    const good = p => p && typeof p.code === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(p.code) && typeof p.createdAt === 'number';
    const gone = arr.filter(p => good(p) && now - p.createdAt >= MAX_AGE && !told[p.code]);
    if (gone.length) {   /* safeher:tg-expired {contactIds}: the page redraws its cards (in a microtask, so a render that called us is not re-entered) */
      gone.forEach(p => { told[p.code] = 1; });
      Promise.resolve().then(() => emit('safeher:tg-expired', { contactIds: gone.map(p => p.contactId == null ? null : p.contactId) }));
    }
    const ok = arr.filter(p => good(p) && now - p.createdAt < MAX_AGE)
      .map(p => ({ code: p.code, contactId: p.contactId == null ? null : p.contactId, name: String(p.name || ''), createdAt: p.createdAt }))
      .filter(p => { const k = p.contactId === null ? 'n' : 'c' + p.contactId; return !seen[k] && (seen[k] = 1); });
    if (raw !== null && (!Array.isArray(raw) || ok.length !== arr.length)) writePending(ok);
    return ok;
  }
  /* getPending(contactId) = that contact's invite or null (null = the no-contact slot); getPending() = the newest one or null. */
  function getPending(contactId) { const a = readPending(); return contactId === undefined ? a[a.length - 1] || null : a.find(p => sameId(p.contactId, contactId)) || null; }
  const urls = (user, code) => ({ webUrl: linkUrl(user, code), appUrl: 'tg://resolve?domain=' + user + '&start=' + code });
  /* Creates (or, with keep:true, reuses a still-fresh invite for the same contact) and returns Promise<{ webUrl, appUrl }>. Other contacts' invites are untouched. */
  function startLink(o) {
    o = o || {};
    const cid = o.contactId == null ? null : o.contactId;
    return info().then(i => {
      const all = readPending(), old = all.find(p => sameId(p.contactId, cid));
      if (o.keep && old) return urls(i.username, old.code);
      const code = newCode();
      writePending(all.filter(p => !sameId(p.contactId, cid)).concat({ code, contactId: cid, name: String(o.name || ''), createdAt: Date.now() }));
      return urls(i.username, code);
    });
  }
  /* cancel(contactId) drops that contact's invite; cancel() drops all and stops the loop. */
  function cancel(contactId) { if (contactId === undefined) { clearTimeout(wt); wt = null; writePending([]); } else writePending(readPending().filter(p => !sameId(p.contactId, contactId))); }
  /* Contact deleted: detach() removes its link and invite and returns a snapshot; restore(snap) puts them back (Undo). */
  function detach(contactId) {
    const recs = rawRecipients(), pend = readPending();
    const snap = { rec: recs.filter(r => sameId(r.contactId, contactId)), pend: pend.filter(p => sameId(p.contactId, contactId)) };
    if (snap.rec.length) setRecipients(recs.filter(r => !sameId(r.contactId, contactId)));
    if (snap.pend.length) writePending(pend.filter(p => !sameId(p.contactId, contactId)));
    return snap;
  }
  function restore(snap) {
    if (!snap) return;
    (snap.rec || []).forEach(upsertRecipient);
    if (snap.pend && snap.pend.length) { writePending(readPending().filter(p => !snap.pend.some(q => sameId(q.contactId, p.contactId))).concat(snap.pend)); watch(); }
  }

  /* Background watch: ONE loop checks every pending invite, one request at a time; every 3 s while the setup Telegram step is on screen (fast), else every ~15 s; only while the
     page is visible; slows to 30 s after 3 failures in a row and 2 min after 6; ends when linked, cancelled or expired. Events (window):
     safeher:tg-linked {chatId, name, contactId}; safeher:tg-status {state: 'waiting' | 'error', code, noApi}. */
  let wt = null, inflight = null, fastOn = false, bad = 0;
  const emit = (n, d) => { try { window.dispatchEvent(new CustomEvent(n, { detail: d })); } catch (e) {} };
  function schedule(ms) {
    clearTimeout(wt); wt = null;
    if (document.hidden || !readPending().length) return;
    wt = setTimeout(() => { wt = null; check().then(() => schedule(delay())); }, ms);
  }
  const delay = () => Math.max(fastOn ? 3000 : 15000, bad >= 6 ? 120000 : bad >= 3 ? 30000 : 0);
  function check() {
    if (inflight) return inflight;
    const list = readPending(); if (!list.length) return Promise.resolve({ linked: false, pending: false });
    const out = { linked: false, pending: true }; let err = null;
    inflight = list.reduce((chain, p) => chain.then(() => err ? null : checkLink(p.code).then(r => {   /* stop at the first failure; the next round retries */
      const cur = readPending().find(q => q.code === p.code);
      if (!cur || !r.linked) return;   /* replaced, cancelled or contact deleted while the request was out, or still waiting */
      const name = r.name || cur.name || 'Trusted contact';
      upsertRecipient({ chatId: r.chatId, name, contactId: cur.contactId });
      writePending(readPending().filter(q => q.code !== p.code));
      out.linked = true;
      emit('safeher:tg-linked', { chatId: r.chatId, name, contactId: cur.contactId });
    }, e => { err = e; })), Promise.resolve()).then(() => {
      inflight = null; out.pending = readPending().length > 0;
      if (err) { bad++; out.error = err.code; emit('safeher:tg-status', { state: 'error', code: err.code, noApi: !!err.noApi }); }
      else { bad = 0; if (out.pending) emit('safeher:tg-status', { state: 'waiting' }); }
      return out;
    });
    return inflight;
  }
  const watch = () => schedule(0);                                    /* checks at once, then keeps going */
  function setFast(on) { fastOn = !!on; if (on) { bad = 0; schedule(0); } }
  document.addEventListener('visibilitychange', () => { if (document.hidden) { clearTimeout(wt); wt = null; } else { bad = 0; watch(); } });
  window.addEventListener('online', () => { bad = 0; watch(); });
  if (document.readyState === 'complete') watch(); else window.addEventListener('load', watch);

  /* Send one text to every saved recipient (one per chat), or only to the chats in `only` (a retry). Never rejects:
     { total, sent, failed, error, results: [{ chatId, ok, error? }] } (error = last failure code when nothing was sent). */
  function send(text, only) {
    let list = getRecipients(), last = null;
    if (Array.isArray(only)) list = list.filter(r => only.indexOf(r.chatId) !== -1);
    if (!list.length) return Promise.resolve({ total: 0, sent: 0, failed: 0, error: null, results: [] });
    return Promise.all(list.map(r => api('send', { chatId: r.chatId, text }).then(() => ({ chatId: r.chatId, ok: true }), e => { last = e.code; return { chatId: r.chatId, ok: false, error: e.code }; })))
      .then(res => { const sent = res.filter(x => x.ok).length; return { total: list.length, sent, failed: list.length - sent, error: sent ? null : last, results: res }; });
  }

  /* Claim a 6-digit code generated by @safeheralert_bot (/start or /connect) and save the link immediately. */
  function claimPin(pin, contactId, fallbackName) {
    const clean = String(pin || '').replace(/\D/g, '');
    if (!/^\d{6}$/.test(clean)) return Promise.reject(fail('pin'));
    const cid = contactId == null ? null : contactId;
    return api('claim-pin', { pin: clean }).then(j => {
      if (!j.linked) return { linked: false };
      const name = String(j.name || fallbackName || 'Trusted contact');
      upsertRecipient({ chatId: j.chatId, name, contactId: cid });
      cancel(cid);
      emit('safeher:tg-linked', { chatId: j.chatId, name, contactId: cid });
      return { linked: true, chatId: j.chatId, name };
    });
  }

  window.SafeHerTG = { api, info, newCode, linkUrl, checkLink, claimPin, poll, send, getRecipients, setRecipients, linkFor, startLink, getPending, getAllPending: readPending, cancel, detach, restore, watch, setFast, check, setToken, clearToken, hasToken, diagnose };
})();
