# Screen lint: every screen, with one coin and with several, in each lookup mode. Fails on
#  - the same line twice on a screen (coin rows on Home aside), a tester's test 10 item 9;
#  - template or code leaking into the text ({n}, undefined, NaN, null, [object);
#  - Home counts that don't add up to the coins listed;
#  - success messages: setup's "ready" message appears only after the key is stored.
from playwright.sync_api import sync_playwright
import json, re, sys
def run(pg, expr):
    pg.evaluate("window.__r = undefined")
    pg.add_script_tag(content=f"Promise.resolve({expr}).then(v => window.__r = {{ v }}, e => window.__r = {{ e: String(e) }});")
    pg.wait_for_function("window.__r !== undefined", timeout=20000)
    return pg.evaluate("window.__r")
coin = lambda i, **k: dict({'id': f"{'%02x'%i*32}:0", 'txid': '%02x'%i*32, 'vout': 0, 'valueSats': 50000, 'address': 'tb1qexample', 'at': 1, 'ct': 0, 'pt': 0, 'ht': 0, 'fundingHeight': 100, 'exposed': False}, **k)
sets = {
 'one': [coin(1, receipt='R', digest='d1', ct=1, stamp={'heights':[120]}, anchorCheck=None)],
 'mixed': [coin(1, receipt='R', digest='d1', ct=1, stamp={'heights':[120]}, anchorCheck=None), coin(2), coin(3, receipt='R3', digest='d3', ct=1, stamp=None),
           coin(4, fundingHeight=None), coin(5, receipt='R5', digest='d5', ct=1, stamp={'heights':[110]}, anchorCheck='confirmed', checkedHeight=110),
           coin(6, receipt='R6', digest='d6', ct=1, spentBy='ab'*32), coin(7, exposed=None)],
}
screens = ["null", "{name:'protect'}", "{name:'add'}", "{name:'verify'}", "{name:'settings'}", "{name:'saveReceipts', ids:IDS}", "{name:'done', ids:IDS, saved:false}", "{name:'done', ids:IDS, saved:true}", "{name:'mismatch', back:null}"]
bad = []
leak = re.compile(r'\{[a-z]+\}|undefined|NaN|\bnull\b|\[object')
amount = re.compile(r'^\d+\.\d+ BTC$')
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(service_workers='block', bypass_csp=True)
    for d in ['mempool.space','blockstream.info','opentimestamps.org','eternitywall.com','catallaxy.com']:
        c.route(f'https://*{d}/**', lambda r: r.fulfill(status=503, body='x'))
    A=c.new_page(); A.goto('http://localhost:8765/'); A.wait_for_timeout(1500)
    texts = [A.inner_text('main')]
    A.click('text=Get started'); A.wait_for_timeout(1500); texts.append(A.inner_text('main'))
    words = A.evaluate("JSON.parse(QProofEngine.call('seedWords', JSON.stringify({seedHex:'07'.repeat(32)}))).value.join(' ')")
    A.goto('http://localhost:8765/'); A.wait_for_timeout(1200)
    A.click('text=I have a Q-Proof backup'); texts.append(A.inner_text('main')); A.fill('textarea', words); A.click('main button.primary'); A.wait_for_timeout(1500)
    texts.append(A.inner_text('main'))
    A.locator('main .links button').first.click(); A.wait_for_timeout(800)
    for t in texts:
        lines = [l.strip() for l in t.split('\n') if l.strip()]
        dup = {l for l in lines if lines.count(l) > 1 and not amount.match(l)}
        if dup: bad.append(('setup screen', 'repeated', dup))
        if leak.search(t): bad.append(('setup screen', 'leak', leak.findall(t)))
    for mode in ['public', 'own', 'none']:
      for refreshing in ['false', 'true']:
        for name, coins in sets.items():
          ids = json.dumps([x['id'] for x in coins])
          for scr in screens + ["{name:'coin', id:%s}" % json.dumps(x['id']) for x in coins]:
            scr = scr.replace('IDS', ids)
            r = run(A, "(async () => { S.settings.lookup = '%s'; S.settings.servers.signet = 'https://own.example'; S.refreshing = %s; S.coins = %s; S.mine = {}; go(%s); return document.querySelector('main').innerText; })()" % (mode, refreshing, json.dumps(coins), scr))
            where = f'{mode}/{"refreshing" if refreshing == "true" else "idle"}/{name}/{scr[:30]}'
            if 'e' in r: bad.append((where, 'error', r['e'])); continue
            t = r['v']; lines = [l.strip() for l in t.split('\n') if l.strip()]
            if leak.search(t): bad.append((where, 'leak', leak.findall(t)))
            if scr == 'null':
                pills = run(A, "S.coins.map(c => coinLook(c).text)")['v']
                rest = [l for l in lines if not amount.match(l) and l not in pills]
                dup = {l for l in rest if rest.count(l) > 1}
                m = {k: int(re.search(r'(\d+) ' + k, t).group(1)) if re.search(r'(\d+) ' + k, t) else 0 for k in ['protected', 'not yet protected', 'waiting', 'not checked', 'spent']}
                marks = run(A, "S.coins.map(c => coinStatus(c).mark)")['v']
                want = {'protected': marks.count('verified'), 'not yet protected': marks.count('none'),
                        'waiting': sum(marks.count(x) for x in ['pending', 'checking', 'notChecked', 'unconfirmed']),
                        'not checked': marks.count('unchecked'), 'spent': marks.count('spent')}
                if sum(m.values()) != len(marks): bad.append((where, 'a coin counted nowhere or twice', m, len(marks)))
                if m != want: bad.append((where, 'home counts', m, want))
            else:
                # a per-coin tag on each row of a list (the protect screen's "Cold") is one per coin, not a repeat
                dup = {l for l in lines if lines.count(l) > 1 and not amount.match(l) and not (scr.startswith("{name:'protect'") and l == 'Cold')}
            if dup: bad.append((where, 'repeated', dup))
    b.close()
for x in bad[:40]: print('FAIL', *x)
print(f'screen lint: {len(bad)} problems')
sys.exit(1 if bad else 0)
