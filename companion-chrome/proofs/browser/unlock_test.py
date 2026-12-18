# a tester's test 14: a window that was just unlocked must run its check pass by itself (no Refresh tap needed).
from playwright.sync_api import sync_playwright
import sys
def run(pg, expr):
    pg.evaluate("window.__r = undefined")
    pg.add_script_tag(content=f"Promise.resolve({expr}).then(v => window.__r = {{ v }}, e => window.__r = {{ e: String(e) }});")
    pg.wait_for_function("window.__r !== undefined", timeout=20000)
    return pg.evaluate("window.__r")
bad = []
with sync_playwright() as p:
    b = p.chromium.launch(); c = b.new_context(service_workers='block', bypass_csp=True)
    asked = []
    def chain(r):
        asked.append(r.request.url); r.fulfill(status=503, body='x')
    c.route('https://*mempool.space/**', chain)
    for d in ['blockstream.info', 'opentimestamps.org', 'eternitywall.com', 'catallaxy.com']:
        c.route(f'https://*{d}/**', lambda r: r.fulfill(status=503, body='x'))
    A = c.new_page(); A.goto('http://localhost:8765/'); A.wait_for_timeout(1500)
    words = A.evaluate("JSON.parse(QProofEngine.call('seedWords', JSON.stringify({seedHex:'07'.repeat(32)}))).value.join(' ')")
    A.click('text=I have a Q-Proof backup'); A.fill('textarea', words); A.click('main button.primary'); A.wait_for_timeout(1500)
    A.locator('main .links button').first.click(); A.wait_for_timeout(800)
    # A changes a setting, so the second window's first read of the settings starts a new session
    A.click('#gear'); A.locator('main input.mono').nth(1).fill('900000'); A.click('main button.primary'); A.wait_for_timeout(1000)
    B = c.new_page(); B.goto('http://localhost:8765/'); B.wait_for_timeout(1500)
    n0 = len(asked)
    if B.locator('textarea').count(): B.fill('textarea', words); B.click('main button.primary')
    B.wait_for_timeout(4000)
    r = run(B, "({ passes: S.refreshPass || 0, done: !!S.refreshedOnce, running: S.refreshing })")['v']
    print('after unlock:', r, '| chain requests from B:', len(asked) - n0)
    if not r['done'] and not r['running']: bad.append('no check pass ran after unlock')
    if len(asked) - n0 == 0: bad.append('the chain was not asked after unlock')
    # each pass reads the settings again; reading settings that haven't changed must not start a new session
    e0 = run(B, "S.epoch")['v']
    run(B, "(async () => { await refresh(); await refresh(); })()"); B.wait_for_timeout(1500)
    e1 = run(B, "S.epoch")['v']
    print('session before and after two more passes:', e0, e1)
    if e1 != e0: bad.append('reading unchanged settings started a new session (checks thrown away each pass)')
    b.close()
for x in bad: print('FAIL', x)
print(f'unlock: {len(bad)} problems'); sys.exit(1 if bad else 0)
