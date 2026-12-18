#!/bin/sh
# Builds the GitHub Pages loader (dist-loader/) for the web app in ../dist. Run ../build.sh first.
# dist-loader/ holds the loader page, loader.js, icons and the manifest, plus a full copy of the app files,
# so GitHub Pages is itself the last-resort mirror. Mirrors serve ../dist as it is, with CORS allowed.
set -eu
cd "$(dirname "$0")"
rm -rf ../dist-loader && mkdir -p ../dist-loader/icons
python3 - <<'PY'
import hashlib, json, re
d = '../dist/'
order = ['app.css', 'web-shim.js', 'strings.js', 'ses-compat.js', 'qproof-engine.js', 'app.js', 'ui.js']
files = [[n, hashlib.sha256(open(d + n, 'rb').read()).hexdigest()] for n in order]
release = json.load(open(d + 'build.json'))['fingerprint']
mirrors = [m.rstrip('/') + '/' for m in json.load(open('mirrors.json'))['mirrors']]
for m in mirrors: assert re.match(r'^https://[a-z0-9.-]+(:\d+)?/([A-Za-z0-9._~-]+/)*$', m), m
js = open('loader.js').read().replace('__RELEASE__', release).replace('__FILES__', json.dumps(files)).replace('__MIRRORS__', json.dumps(mirrors))
open('../dist-loader/loader.js', 'w').write(js)
origins = ' '.join(sorted({re.match(r'^(https://[^/]+)', m).group(1) for m in mirrors}))
src = open(d + 'index.html').read()
csp = re.search(r'content="(default-src[^"]*)"', src).group(1)
csp2 = csp.replace("script-src 'self'", ("script-src 'self' " + origins).strip()).replace("style-src 'self'", ("style-src 'self' " + origins).strip())
if origins: csp2 = csp2.replace("connect-src 'self'", "connect-src 'self' " + origins)
src = src.replace(csp, csp2)
# the app's own scripts come through the loader; nothing else from the old page runs
src = re.sub(r'\s*<script src="[^"]+"></script>', '', src)
src = src.replace('<link rel="stylesheet" href="app.css">', '')
# The loader runs inline, allowed by its hash alone. With 'strict-dynamic', the scripts the loader starts (each checked
# against its release hash) may run, and nothing else may: a script a host adds to the page (a preview toolbar, an
# analytics tag, an injected ad) is blocked, even from the same site. loader.js stays beside it for reading.
import base64
h = base64.b64encode(hashlib.sha256(js.encode()).digest()).decode()
src = src.replace(csp2, csp2.replace(("script-src 'self' " + origins).strip(), "script-src 'sha256-" + h + "' 'strict-dynamic'") + "; worker-src 'self'")
assert "'strict-dynamic'" in src
src = src.replace('</body>', '  <script>' + js + '</script>\n</body>')
open('../dist-loader/index.html', 'w').write(src)
print('release', release)
print('loader.js', hashlib.sha256(js.encode()).hexdigest())
print('index.html', hashlib.sha256(src.encode()).hexdigest())
PY
cp ../dist/manifest.webmanifest ../dist-loader/ && cp ../dist/icons/* ../dist-loader/icons/
for f in app.css web-shim.js strings.js ses-compat.js qproof-engine.js app.js ui.js build.json; do cp ../dist/$f ../dist-loader/; done
