# A host that adds its own script to the page (Netlify's preview toolbar, a tester's test 14): the hosted copy must
# start normally and the added script must not run, even though it comes from the same site.
from playwright.sync_api import sync_playwright
import sys
bad = []
with sync_playwright() as p:
    b = p.chromium.launch(); c = b.new_context(service_workers='block')
    for d in ['mempool.space','blockstream.info','opentimestamps.org','eternitywall.com','catallaxy.com']:
        c.route(f'https://*{d}/**', lambda r: r.fulfill(status=503, body='x'))
    def page(r):
        resp = r.fetch(); html = resp.text()
        r.fulfill(response=resp, body=html.replace('</body>', '<script src="/.netlify/scripts/hud"></script><script>window.__inline = 1</script></body>'))
    c.route('http://127.0.0.1:8770/', page)
    c.route('http://127.0.0.1:8770/.netlify/scripts/hud', lambda r: r.fulfill(status=200, content_type='text/javascript', body='window.__evil = 1'))
    pg = c.new_page(); msgs = []
    pg.on('console', lambda m: msgs.append(m.text))
    pg.goto('http://127.0.0.1:8770/'); pg.wait_for_timeout(4000)
    r = pg.evaluate("({ evil: window.__evil || 0, inline: window.__inline || 0, app: !!document.querySelector('main').innerText.trim(), status: document.getElementById('build').innerText })")
    print(r)
    if r['evil'] or r['inline']: bad.append('a script the host added ran')
    if not r['app'] or 'checked' not in r['status']: bad.append('the app did not start')
    b.close()
for x in bad: print('FAIL', x)
print(f'host-added scripts: {len(bad)} problems'); sys.exit(1 if bad else 0)
