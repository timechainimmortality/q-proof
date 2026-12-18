#!/bin/sh
# Builds the Q-Proof web app into dist/ from the extension's app and engine.
# Reproducible: the same source gives byte-identical files and the same fingerprint.
set -eu
cd "$(dirname "$0")"
SRC=../companion-chrome
rm -rf dist && mkdir -p dist/icons
cp "$SRC/app.css" "$SRC/qproof-engine.js" "$SRC/strings.js" "$SRC/ses-compat.js" "$SRC/ui.js" dist/
cp "$SRC"/icons/*.png dist/icons/
cp web-shim.js hostcheck.js hosts.json dist/
# the shared app, with its two extension-only phrases adapted
cp "$SRC/app.js" dist/app.js
python3 - <<'PY'
import re, json
src = open('../companion-chrome/app.html').read()
hosts = json.load(open('hosts.json'))['hosts']
csp = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
       "connect-src 'self' https://mempool.space https://blockstream.info "
       "https://a.pool.opentimestamps.org https://b.pool.opentimestamps.org https://a.pool.eternitywall.com "
       "https://ots.btc.catallaxy.com https://alice.btc.calendar.opentimestamps.org https://bob.btc.calendar.opentimestamps.org "
       "https://finney.calendar.eternitywall.com https://btc.calendar.catallaxy.com " + " ".join(hosts) +
       "; object-src 'none'; base-uri 'none'; form-action 'none'")
head = ('<meta http-equiv="Content-Security-Policy" content="%s">\n'
        '  <link rel="manifest" href="manifest.webmanifest">\n'
        '  <meta name="apple-mobile-web-app-capable" content="yes">\n'
        '  <meta name="apple-mobile-web-app-title" content="Q-Proof">\n'
        '  <link rel="apple-touch-icon" href="icons/icon128.png">\n  ') % csp
def must(a, b):
    global src
    assert src.count(a) == 1, 'app.html changed: ' + a
    src = src.replace(a, b)
must('<link rel="icon"', head + '<link rel="icon"')
must('<script src="strings.js"></script>', '<script src="web-shim.js"></script>\n  <script src="strings.js"></script>')
must('</footer>', '</footer>\n  <div id="build"></div>\n  <script src="hostcheck.js"></script>\n  <script src="register.js"></script>')
open('dist/index.html', 'w').write(src)
open('dist/register.js', 'w').write("if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});\n")
open('dist/manifest.webmanifest', 'w').write(json.dumps({
  "name": "Q-Proof", "short_name": "Q-Proof", "start_url": "./", "scope": "./", "display": "standalone",
  "background_color": "#070908", "theme_color": "#070908",
  "icons": [{"src": "icons/icon128.png", "sizes": "128x128", "type": "image/png"}]}, indent=1) + "\n")
PY
# the status line's style is in app.css (kept above Safari's bottom bar, readable on the dark background)
# files and fingerprint
python3 - <<'PY'
import hashlib, json, os
files = sorted(f for f in [os.path.relpath(os.path.join(d, n), 'dist') for d, _, ns in os.walk('dist') for n in ns] if f not in ('build.json', 'sw.js'))
sw_files = files  # the start page is served from index.html
h = lambda p: hashlib.sha256(open('dist/' + p, 'rb').read()).hexdigest()
pre = {f: h(f) for f in files}
sw = open('sw.js').read().replace('__FILES__', json.dumps(pre, sort_keys=True))
fp = hashlib.sha256(''.join(f + ' ' + pre[f] + '\n' for f in files).encode()).hexdigest()
open('dist/sw.js', 'w').write(sw.replace('__BUILD__', hashlib.sha256((fp + open('sw.js').read()).encode()).hexdigest()[:16]))  # a new worker gets a new cache
allf = dict(pre, **{'sw.js': h('sw.js')})
# the release fingerprint covers every served file, the service worker included
fp = hashlib.sha256(''.join(f + ' ' + allf[f] + '\n' for f in sorted(allf)).encode()).hexdigest()
json.dump({"fingerprint": fp, "files": allf}, open('dist/build.json', 'w'), indent=1, sort_keys=True)
print(fp)
PY
