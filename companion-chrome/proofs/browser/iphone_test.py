# iPhone layout checks in an iPhone-sized, touch Chromium (WebKit isn't available here; a real iPhone still
# has the last word): text boxes at 16px or more (no zoom on tap), nothing wider than the screen, the status
# line in view without scrolling, buttons big enough to tap.
from playwright.sync_api import sync_playwright
import json, sys
def run(pg, expr):
    pg.evaluate("window.__r = undefined")
    pg.add_script_tag(content=f"Promise.resolve({expr}).then(v => window.__r = {{ v }}, e => window.__r = {{ e: String(e) }});")
    pg.wait_for_function("window.__r !== undefined", timeout=20000)
    return pg.evaluate("window.__r")
CHECK = """(() => {
  const out = [];
  for (const e of document.querySelectorAll('input:not([type=radio]):not([type=checkbox]):not([type=file]), textarea, select'))
    if (parseFloat(getComputedStyle(e).fontSize) < 16) out.push('box under 16px: ' + (e.placeholder || e.tagName));
  if (document.documentElement.scrollWidth > innerWidth + 1) out.push('page wider than the screen: ' + document.documentElement.scrollWidth);
  for (const e of document.querySelectorAll('main *')) { const r = e.getBoundingClientRect(); if (r.width && r.right > innerWidth + 1) { out.push('sticks out: ' + (e.innerText || e.tagName).slice(0, 40)); break; } }
  const b = document.getElementById('build'); if (b) { const r = b.getBoundingClientRect(); if (r.bottom > innerHeight + 1 || r.top < 0) out.push('status line out of view: ' + Math.round(r.top) + '..' + Math.round(r.bottom) + ' of ' + innerHeight); }
  for (const e of document.querySelectorAll('main button:not([disabled])')) { const r = e.getBoundingClientRect(); if (r.width && (r.height < 28 || r.width < 28)) out.push('small button: ' + (e.innerText || e.getAttribute('aria-label') || '').slice(0, 30) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height)); }
  return out;
})()"""
coin = lambda i, **k: dict({'id': f"{'%02x'%i*32}:0", 'txid': '%02x'%i*32, 'vout': 0, 'valueSats': 123456789, 'address': 'tb1q' + 'x'*38, 'at': 1, 'ct': 0, 'pt': 0, 'ht': 0, 'fundingHeight': 100, 'exposed': False}, **k)
coins = [coin(i, receipt='R', digest='d%d' % i, ct=1, stamp={'heights': [120]}) if i % 2 else coin(i) for i in range(1, 13)]
bad = []
with sync_playwright() as p:
    dev = dict(p.devices['iPhone 13']); dev.pop('default_browser_type', None)
    b = p.chromium.launch(); c = b.new_context(**dev, service_workers='block', bypass_csp=True)
    for d in ['mempool.space','blockstream.info','opentimestamps.org','eternitywall.com','catallaxy.com']:
        c.route(f'https://*{d}/**', lambda r: r.fulfill(status=503, body='x'))
    A = c.new_page(); A.goto(sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8765/'); A.wait_for_timeout(1500)
    for x in run(A, CHECK)['v']: bad.append(('welcome', x))
    words = A.evaluate("JSON.parse(QProofEngine.call('seedWords', JSON.stringify({seedHex:'07'.repeat(32)}))).value.join(' ')")
    A.tap('text=I have a Q-Proof backup'); A.wait_for_timeout(300)
    for x in run(A, CHECK)['v']: bad.append(('restore', x))
    A.fill('textarea', words); A.tap('main button.primary'); A.wait_for_timeout(1500)
    A.locator('main .links button').first.tap(); A.wait_for_timeout(800)
    ids = json.dumps([x['id'] for x in coins])
    for scr in ["null", "{name:'add'}", "{name:'verify'}", "{name:'settings'}", "{name:'protect'}", "{name:'coin', id:%s}" % json.dumps(coins[0]['id']), "{name:'saveReceipts', ids:%s}" % ids, "{name:'done', ids:%s, saved:true}" % ids]:
        run(A, "(async () => { S.coins = %s; go(%s); window.scrollTo(0, 0); })()" % (json.dumps(coins), scr)); A.wait_for_timeout(200)
        for x in run(A, CHECK)['v']: bad.append((scr[:30], x))
    b.close()
for x in bad: print('FAIL', *x)
print(f'iPhone layout: {len(bad)} problems')
sys.exit(1 if bad else 0)
