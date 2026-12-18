# a tester's test 14: with Settings open in two windows, A saves a Q-Day, then B saves a different setting.
# B must keep A's Q-Day. Also the other order, and B typing in a box while A saves.
from playwright.sync_api import sync_playwright
import json, sys
def run(pg, expr):
    pg.evaluate("window.__r = undefined")
    pg.add_script_tag(content=f"Promise.resolve({expr}).then(v => window.__r = {{ v }}, e => window.__r = {{ e: String(e) }});")
    pg.wait_for_function("window.__r !== undefined", timeout=20000)
    return pg.evaluate("window.__r")
bad = []
with sync_playwright() as p:
    b = p.chromium.launch(); c = b.new_context(service_workers='block', bypass_csp=True)
    for d in ['mempool.space','blockstream.info','opentimestamps.org','eternitywall.com','catallaxy.com']:
        c.route(f'https://*{d}/**', lambda r: r.fulfill(status=503, body='x'))
    A = c.new_page(); A.goto('http://localhost:8765/'); A.wait_for_timeout(1500)
    words = A.evaluate("JSON.parse(QProofEngine.call('seedWords', JSON.stringify({seedHex:'07'.repeat(32)}))).value.join(' ')")
    A.click('text=I have a Q-Proof backup'); A.fill('textarea', words); A.click('main button.primary'); A.wait_for_timeout(1500)
    A.locator('main .links button').first.click(); A.wait_for_timeout(800)
    B = c.new_page(); B.goto('http://localhost:8765/'); B.wait_for_timeout(1500)
    if B.locator('textarea').count(): B.fill('textarea', words); B.click('main button.primary'); B.wait_for_timeout(1500)
    stored = lambda: run(A, "(async () => { const d = await storedSettings(); return { qday: d.qday ?? null, lookup: d.lookup || 'public', server: (d.servers || {}).signet || '' }; })()")['v']
    # both windows open Settings first
    A.click('#gear'); B.click('#gear'); A.wait_for_timeout(400); B.wait_for_timeout(400)
    # the extension asks the browser before using a typed server; here the browser says yes
    run(B, "(() => { chrome.permissions.request = async () => true; })()")
    # B starts typing a server, A saves a Q-Day meanwhile, then B saves
    sb = B.locator('main input.mono').nth(0); sb.fill('https://b.example')
    qa = A.locator('main input.mono').nth(1); qa.fill('900000'); A.click('main button.primary'); A.wait_for_timeout(1500)
    B.click('text=Coin lookups off'); B.wait_for_timeout(1500); B.click('main button.primary'); B.wait_for_timeout(1500)
    print('B says:', B.inner_text('.msg') if B.locator('.msg').count() else '-'); s = stored(); print('A saved Q-Day, then B saved a server:', s)
    if s['qday'] != 900000: bad.append('B wiped A\'s Q-Day')
    if s['lookup'] != 'none': bad.append('B\'s lookup choice not saved')
    if s['server'] != 'https://b.example': bad.append('B\'s typed server not saved')
    # B's Settings now shows A's Q-Day (redrawn, nothing typed there)
    if B.locator('main input.mono').nth(1).input_value() != '900000': bad.append('B does not show A\'s Q-Day after saving')
    # the other way round: B changes the Q-Day, A (screen still open, untouched) changes the lookup choice
    qb = B.locator('main input.mono').nth(1); qb.fill('910000'); B.click('main button.primary'); B.wait_for_timeout(1200)
    A.click('text=Public servers'); A.wait_for_timeout(1500)
    s = stored(); print('B saved Q-Day, then A changed lookups:', s)
    if s['qday'] != 910000: bad.append('A\'s lookup choice wiped B\'s Q-Day')
    if s['lookup'] != 'public': bad.append('A\'s lookup choice not saved')
    # typing kept: A types a Q-Day without saving while B saves a server
    qa = A.locator('main input.mono').nth(1); qa.fill('920000')
    B.click('text=Coin lookups off'); B.wait_for_timeout(1500)
    if A.locator('main input.mono').nth(1).input_value() != '920000': bad.append('A\'s unsaved typing was wiped')
    A.click('main button.primary'); A.wait_for_timeout(1500)
    print('A says:', A.inner_text('.msg') if A.locator('.msg').count() else '-', '| A box:', A.locator('main input.mono').nth(1).input_value()); s = stored(); print('A then saved its typed Q-Day:', s)
    if s['qday'] != 920000 or s['lookup'] != 'none': bad.append('A\'s save lost B\'s lookup choice or its own Q-Day')
    b.close()
for x in bad: print('FAIL', x)
print(f'settings across windows: {len(bad)} problems'); sys.exit(1 if bad else 0)
