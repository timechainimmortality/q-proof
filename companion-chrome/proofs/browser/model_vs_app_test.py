# Model against the real app: random sessions in two real windows, checked after every step against the rules the
# TLA+ model AppSettings states (proofs/AppSettings.tla) and the screen rules (screens_test.py).
#   NoLostChange        what is stored is, for every setting, the value of the latest save that changed it
#   TypingKept          text typed in a box and not yet saved stays on screen through anything else that happens
#   CurrentShowsStored  a Settings screen with nothing typed, once other windows' notices have arrived, shows what is stored
#   Screens             no line twice, no template text, Home counts add up, no script errors
# The model's actions are the person's: open Settings, go Home, type in a box, Save, choose a lookup, Refresh, wait.
# Usage: python3 model_vs_app_test.py [seeds] [steps]   (default 3 seeds x 40 steps; serves on localhost:8765)
from playwright.sync_api import sync_playwright
import json, random, re, sys

SEEDS = int(sys.argv[1]) if len(sys.argv) > 1 else 3
STEPS = int(sys.argv[2]) if len(sys.argv) > 2 else 40
import os
URL = os.environ.get('QPROOF_URL', 'http://localhost:8765/')

def run(pg, expr):
    pg.evaluate("window.__r = undefined")
    pg.add_script_tag(content=f"Promise.resolve({expr}).then(v => window.__r = {{ v }}, e => window.__r = {{ e: String(e) }});")
    pg.wait_for_function("window.__r !== undefined", timeout=20000)
    return pg.evaluate("window.__r")

leak = re.compile(r'\{[a-z]+\}|undefined|NaN|\bnull\b|\[object')
amount = re.compile(r'^\d+\.\d+ BTC$')
failures = []

def check_screen(pg, who, step):
    r = run(pg, """(async () => {
      const t = document.querySelector('main').innerText;
      const onHome = !screen && !!S.seedHex;
      const pills = onHome ? S.coins.map(c => coinLook(c).text) : [];
      const marks = S.coins.map(c => coinStatus(c).mark);
      return { t, onHome, pills, marks };
    })()""")['v']
    lines = [l.strip() for l in r['t'].split('\n') if l.strip()]
    rest = [l for l in lines if not amount.match(l) and l not in r['pills']]
    dup = {l for l in rest if rest.count(l) > 1}
    if dup: failures.append((step, who, 'line twice', dup))
    if leak.search(r['t']): failures.append((step, who, 'template text', leak.findall(r['t'])))
    if r['onHome']:
        counted = sum(int(m.group(1)) for m in re.finditer(r'(\d+) (?:protected|not yet protected|waiting|not checked|spent)', r['t']))
        if counted != len(r['marks']): failures.append((step, who, 'Home counts', counted, len(r['marks'])))

for seed in range(SEEDS):
    rnd = random.Random(seed)
    with sync_playwright() as p:
        b = p.chromium.launch(); c = b.new_context(service_workers='block', bypass_csp=True)
        for d in ['mempool.space', 'blockstream.info', 'opentimestamps.org', 'eternitywall.com', 'catallaxy.com', 'example']:
            c.route(f'https://*{d}/**', lambda r: r.fulfill(status=503, body='x'))
        W = {}
        errors = []
        A = c.new_page(); A.on('pageerror', lambda e: errors.append(str(e))); A.goto(URL); A.wait_for_timeout(1500)
        words = A.evaluate("JSON.parse(QProofEngine.call('seedWords', JSON.stringify({seedHex:'07'.repeat(32)}))).value.join(' ')")
        A.click('text=I have a Q-Proof backup'); A.fill('textarea', words); A.click('main button.primary'); A.wait_for_timeout(1500)
        A.locator('main .links button').first.click(); A.wait_for_timeout(800)
        B = c.new_page(); B.on('pageerror', lambda e: errors.append(str(e))); B.goto(URL); B.wait_for_timeout(1500)
        if B.locator('textarea').count(): B.fill('textarea', words); B.click('main button.primary'); B.wait_for_timeout(1500)
        W = {'A': A, 'B': B}
        for pg in W.values(): run(pg, "(() => { chrome.permissions.request = async () => true; })()")   # as the extension, with the browser saying yes
        stored = lambda: run(A, "(async () => { const d = await storedSettings() || {}; return { qday: d.qday ?? null, lookup: d.lookup || 'public', server: (d.servers || {})[S.settings.network] || '' }; })()")['v']
        expect = stored()                     # the model's stored settings
        typed = {'A': {}, 'B': {}}            # the model's unsaved typing, per window
        on = {'A': 'home', 'B': 'home'}
        box = {'server': 0, 'qday': 1}
        for step in range(STEPS):
            who = rnd.choice('AB'); pg = W[who]
            acts = ['settings', 'refresh', 'wait'] if on[who] == 'home' else ['home', 'type', 'type', 'save', 'save', 'lookup', 'wait']
            act = rnd.choice(acts)
            note = f'seed {seed} step {step} {who} {act}'
            if act == 'settings':
                pg.click('#gear'); on[who] = 'settings'; typed[who] = {}
            elif act == 'home':
                run(pg, "(() => go(null))()"); on[who] = 'home'; typed[who] = {}
            elif act == 'type':
                k = rnd.choice(['qday', 'server'])
                v = str(rnd.choice([900000, 910000, 920000, 930000])) if k == 'qday' else rnd.choice(['https://a.example', 'https://b.example'])
                pg.locator('main input.mono').nth(box[k]).fill(v); typed[who][k] = v; note += f' {k}={v}'
            elif act == 'save':
                pg.click('main button.primary'); pg.wait_for_timeout(700)
                msg = pg.inner_text('.msg') if pg.locator('.msg').count() else ''
                if msg.startswith('Saved'):
                    for k, v in typed[who].items(): expect[k] = int(v) if k == 'qday' else v
                    typed[who] = {}
                else: note += f' (said: {msg})'
            elif act == 'lookup':
                mode = rnd.choice(['Coin lookups off', 'Public servers'])
                pg.click(f'text={mode}'); pg.wait_for_timeout(700)
                msg = pg.inner_text('.msg') if pg.locator('.msg').count() else ''
                if msg.startswith('Saved'): expect['lookup'] = 'none' if mode.startswith('Coin') else 'public'
                note += f' {mode}'
            elif act == 'refresh':
                run(pg, "(() => { refresh(); })()")
            pg.wait_for_timeout(rnd.choice([0, 150, 400]))
            for x in W.values(): x.wait_for_timeout(300)
            # NoLostChange
            s = stored()
            if s != expect: failures.append((note, 'NoLostChange', 'stored', s, 'model', expect)); expect = s
            for w2, p2 in W.items():
                if on[w2] != 'settings': continue
                # TypingKept
                for k, v in typed[w2].items():
                    got = p2.locator('main input.mono').nth(box[k]).input_value()
                    if got != v: failures.append((note, w2, 'TypingKept', k, 'typed', v, 'shows', got)); typed[w2].pop(k, None) if False else None
                # CurrentShowsStored (nothing typed, notices given time to arrive)
                if not typed[w2]:
                    p2.wait_for_timeout(500)
                    shown = {'qday': p2.locator('main input.mono').nth(1).input_value(), 'server': p2.locator('main input.mono').nth(0).input_value()}
                    want = {'qday': '' if s['qday'] is None else str(s['qday']), 'server': s['server']}
                    if shown != want: failures.append((note, w2, 'CurrentShowsStored', 'shows', shown, 'stored', want))
            for w2, p2 in W.items(): check_screen(p2, w2, note)
        for e in errors: failures.append((f'seed {seed}', 'script error', e))
        b.close()

seen = set()
for f in failures:
    key = (f[1], f[2]) if len(f) > 2 else f
    if key in seen: continue
    seen.add(key); print('FAIL', *f)
print(f'model vs app: {SEEDS} sessions x {STEPS} steps, {len(failures)} rule breaks ({len(seen)} distinct)')
sys.exit(1 if failures else 0)
