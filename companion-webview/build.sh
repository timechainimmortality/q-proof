#!/bin/sh
# Builds the Q-Proof Android app from the web app build (../companion-web/dist).
# Reproducible: the same source and the same tool versions give a byte-identical unsigned APK;
# its SHA-256 is printed and written to out/unsigned.sha256. Signing adds only the signature block,
# so anyone can compare an installed or published APK's contents with this build.
# TEST=1 ./build.sh makes a test build that a tester can inspect with chrome://inspect (not for release).
# Tools (Ubuntu 24.04 packages): android-sdk-build-tools 29.0.3, android-sdk-platform-23, dalvik-exchange, apksigner, OpenJDK.
set -eu
cd "$(dirname "$0")"
SDK=/usr/lib/android-sdk
JAR=$SDK/platforms/android-23/android.jar
(cd ../companion-web && sh build.sh >/dev/null)
rm -rf out && mkdir -p out/res out/classes out/assets/web
cp -r ../companion-web/dist/. out/assets/web/
rm -f out/assets/web/sw.js out/assets/web/register.js   # the files ship in the APK; no service worker needed
# the page must not try to register the removed worker
sed -i 's#  <script src="register.js"></script>##' out/assets/web/index.html
aapt2 compile --dir res -o out/res.zip
aapt2 link -o out/base.apk -I "$JAR" --manifest AndroidManifest.xml out/res.zip --min-sdk-version 26 --target-sdk-version 34 --version-code 1 --version-name 0.1 ${TEST:+--debug-mode}
javac -source 8 -target 8 -bootclasspath "$JAR" -encoding UTF-8 -nowarn -d out/classes $(find src -name '*.java') 2>&1 | grep -E "error|^src" && exit 1 || true
dalvik-exchange --dex --min-sdk-version=26 --output=out/classes.dex out/classes
python3 - <<'PY'
import zipfile, os
ENTRIES = {}
with zipfile.ZipFile('out/base.apk') as z:
    for n in z.namelist(): ENTRIES[n] = z.read(n)
ENTRIES['classes.dex'] = open('out/classes.dex', 'rb').read()
for d, _, ns in os.walk('out/assets'):
    for n in ns:
        p = os.path.join(d, n); ENTRIES[os.path.relpath(p, 'out')] = open(p, 'rb').read()
STORED = ('resources.arsc', '.png')
with zipfile.ZipFile('out/unaligned.apk', 'w') as z:
    for name in sorted(ENTRIES):            # fixed order, fixed time, fixed permissions
        info = zipfile.ZipInfo(name, date_time=(1981, 1, 1, 0, 0, 0))
        info.external_attr = 0o644 << 16
        info.create_system = 0
        info.compress_type = zipfile.ZIP_STORED if name.endswith(STORED) else zipfile.ZIP_DEFLATED
        z.writestr(info, ENTRIES[name], compresslevel=9)
PY
zipalign -f -p 4 out/unaligned.apk out/qproof-unsigned.apk
sha256sum out/qproof-unsigned.apk | cut -d' ' -f1 | tee out/unsigned.sha256
