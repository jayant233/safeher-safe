#!/usr/bin/env python3
"""SafeHer visual QA. Renders each screen dark|light side by side into ONE png and prints a few facts.
Usage: python3 docs/ui_check.py --sos   (emergency smoke test: tap SOS from Home and from another tab, countdown must appear fast, cancel must work; sends nothing)
       python3 docs/ui_check.py home contacts "#sos-countdown" settings onboarding [--w 390] [--h 844] [--out /tmp/ui_check.png]
Screens: home|contacts|tools|safety|translator | #overlay-id (un-hides it, never starts a real SOS) | settings | onboarding
Needs Playwright+Chromium+PIL (preinstalled in the Claude sandbox). Google Fonts are blocked here, so judge layout, not typefaces."""
import sys, os, json, threading, http.server, socketserver, functools, io
from playwright.sync_api import sync_playwright
from PIL import Image

args = sys.argv[1:]
def opt(n, d):
    if n in args:
        i = args.index(n); v = args[i + 1]; del args[i:i + 2]; return v
    return d
W = int(opt('--w', '390')); H = int(opt('--h', '844')); OUT = opt('--out', '/tmp/ui_check.png')
SOS = '--sos' in args
if SOS: args.remove('--sos')
screens = args or ['home']
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')

class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = socketserver.TCPServer(('127.0.0.1', 0), functools.partial(Q, directory=ROOT)); port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()

CONTACTS = [{"id": "c1", "name": "Priya Sharma", "phone": "9876543210", "isPrimary": True},
            {"id": "c2", "name": "Amit Verma", "phone": "9123456780", "isPrimary": False}]

CHECK = """() => {
  const out = {}; const vw = innerWidth;
  out.hscroll = document.documentElement.scrollWidth > vw + 1;
  out.wide = [...document.querySelectorAll('body *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > vw + 1 || r.left < -1) && getComputedStyle(e).position !== 'fixed' && !e.closest('.hidden,[hidden]'); }).slice(0, 3).map(e => e.tagName.toLowerCase() + '.' + (e.className + '').split(' ')[0]);
  out.infinite = document.getAnimations().filter(a => a.playState === 'running' && a.effect && a.effect.getComputedTiming().iterations === Infinity).length;
  out.small = [...document.querySelectorAll('button,a,[role=button],input,select,summary')].filter(e => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width && cs.visibility !== 'hidden' && (r.height < 48 || r.width < 48) && !e.closest('.hidden,[hidden]') && e.type !== 'hidden' && e.type !== 'checkbox'; }).slice(0, 4).map(e => e.tagName.toLowerCase() + '.' + (e.className + '').split(' ')[0] + ' ' + Math.round(e.getBoundingClientRect().width) + 'x' + Math.round(e.getBoundingClientRect().height) + (e.getBoundingClientRect().height < 44 || e.getBoundingClientRect().width < 44 ? '!' : ''));
  const lum = c => { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }; return .2126 * f(c[0]) + .7152 * f(c[1]) + .0722 * f(c[2]); };
  const rgb = s => { const m = s.match(/[\\d.]+/g); return m ? m.map(Number) : [0, 0, 0, 0]; };
  const bgOf = e => { for (; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.backgroundImage !== 'none') return null; const c = rgb(cs.backgroundColor); if (c[3] === undefined || c[3] >= .95) return c; } return [0, 0, 0]; };
  const bad = [];
  for (const e of document.querySelectorAll('body *')) {
    if (![...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
    const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
    if (!r.width || cs.visibility === 'hidden' || +cs.opacity === 0 || e.closest('.hidden,[hidden]')) continue;
    const bg = bgOf(e); if (!bg) continue; const fg = rgb(cs.color); if (fg[3] !== undefined && fg[3] < .95) continue;
    const a = lum(fg) + .05, b = lum(bg) + .05, cr = Math.max(a, b) / Math.min(a, b);
    const big = parseFloat(cs.fontSize) >= 24 || (parseFloat(cs.fontSize) >= 18.6 && +cs.fontWeight >= 700);
    if (cr < (big ? 3 : 4.5)) bad.push(e.tagName.toLowerCase() + '.' + (e.className + '').split(' ')[0] + ' ' + cr.toFixed(1));
  }
  out.contrast = bad.slice(0, 4); return out;
}"""

SOSJS = '''async (from) => { const q = s => document.querySelector(s), vis = e => e && !e.closest('.hidden') && getComputedStyle(e).display !== 'none';
  if (from) switchTab(from); const pill = q('.sos-pill'); const t0 = performance.now();
  (from ? (pill || q('#sos-btn')) : q('#sos-btn')).click(); let ms = -1;
  for (let i = 0; i < 100; i++) { if (vis(q('#sos-countdown'))) { ms = Math.round(performance.now() - t0); break; } await new Promise(r => setTimeout(r, 10)); }
  const count = q('#sos-count') && q('#sos-count').textContent; q('#sos-cancel-btn').click(); await new Promise(r => setTimeout(r, 200));
  return {from: from || 'home', via: from && pill ? 'pill' : 'sos-btn', countdown_ms: ms, count, cancelled: !vis(q('#sos-countdown'))}; }'''
shots = []; report = []
with sync_playwright() as p:
    b = p.chromium.launch()
    if SOS:
        for frm in ('', 'contacts'):
            ctx = b.new_context(viewport={'width': W, 'height': H}); ctx.add_init_script('(s=>{try{for(const k in s)localStorage.setItem(k,s[k])}catch(e){}})(' + json.dumps({'safeher_onboarded': '1', 'safeher_contacts': json.dumps(CONTACTS)}) + ')')
            pg = ctx.new_page(); pg.route('**/*', lambda r: r.abort() if not r.request.url.startswith('http://127.0.0.1') else r.continue_())
            pg.goto(f'http://127.0.0.1:{port}/index.html', wait_until='domcontentloaded'); pg.wait_for_timeout(700)
            print('sos:', pg.evaluate(SOSJS, frm)); ctx.close()
        b.close(); srv.shutdown(); sys.exit(0)
    for scr in screens:
        row = []
        for theme in ('dark', 'light'):
            ctx = b.new_context(viewport={'width': W, 'height': H}, device_scale_factor=1, locale='en-IN')
            seed = {'safeher_theme': theme}
            if scr != 'onboarding': seed.update({'safeher_contacts': json.dumps(CONTACTS), 'safeher_onboarded': '1'})   # onboarding only appears on a fresh install (no contacts, not onboarded)
            ctx.add_init_script('(' + "s=>{try{for(const k in s)localStorage.setItem(k,s[k])}catch(e){}}" + ')(' + json.dumps(seed) + ')')
            pg = ctx.new_page(); errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)[:90]))
            pg.on('console', lambda m: errs.append(m.text[:90]) if m.type == 'error' and 'font' not in m.text.lower() and 'ERR_' not in m.text else None)
            pg.route('**/*', lambda r: r.abort() if 'fonts.g' in r.request.url or not r.request.url.startswith('http://127.0.0.1') else r.continue_())
            pg.goto(f'http://127.0.0.1:{port}/index.html', wait_until='domcontentloaded'); pg.wait_for_timeout(700)
            if scr in ('home', 'contacts', 'tools', 'safety', 'translator'): pg.evaluate(f"switchTab('{scr}')")
            elif scr.startswith('#'): pg.evaluate(f"document.querySelector('{scr}').classList.remove('hidden')")
            elif scr == 'settings': pg.evaluate("openSettings()")
            pg.wait_for_timeout(900)
            res = pg.evaluate(CHECK)
            report.append(f"{scr}/{theme}: hscroll={res['hscroll']} wide={res['wide']} infinite={res['infinite']} small={res['small']} contrast={res['contrast']} errors={errs[:2]}")
            row.append(Image.open(io.BytesIO(pg.screenshot())).convert('RGB')); ctx.close()
        shots.append(row)
    b.close()
srv.shutdown()
cols = [im for row in shots for im in row]
sheet = Image.new('RGB', (W * len(cols) + 8 * (len(cols) - 1), H), (60, 60, 70))
for i, im in enumerate(cols): sheet.paste(im, (i * (W + 8), 0))
if sheet.width > 1900: sheet = sheet.resize((1900, round(H * 1900 / sheet.width)))
sheet.save(OUT); print('\n'.join(report)); print('image:', OUT)
