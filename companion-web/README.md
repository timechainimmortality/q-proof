# Q-Proof web app

The browser extension's app, packaged as a web app that iPhone users add to their Home Screen (Share, Add to Home Screen). It uses the same engine and screens as the extension. No App Store is involved.

## How it differs from the extension
- **Storage:** the site's own IndexedDB. Safari keeps it for Home Screen apps; in an ordinary Safari tab it may be cleared after weeks without use.
- **Servers:** fixed by the page's Content-Security-Policy to the public chain servers and timestamp calendars listed in `build.sh`. Another chain server needs the extension or a phone app.
- **Words:** typed each time and never saved, as in the extension. The web app keeps no Q-Proof keys (cold only).

## The loader and mirrors
The web app opens from a small loader on GitHub Pages that checks every file against the release's fingerprints before anything runs; the [mirror guide](MIRRORS.md) explains how, and how to run a mirror.

## Hosts that check each other
A host can also serve `dist/` directly, without the loader. `hosts.json` lists such hosts; a host is added by pull request.

- **In the app:** each page load asks two other listed hosts for their `build.json` and shows whether the fingerprints match. This catches a host that has drifted. A host serving bad code could skip it, so it is not the real check.
- **Outside check:** `checker/check-hosts.mjs` fetches every file from every host like an ordinary visitor and compares each SHA-256 with a reproducible build of the tagged source. Run it hourly from several places (for example a scheduled GitHub Action per host operator, over different networks). A mismatch prints `ALERT` and exits 2.

What this does and does not do (see the model `HostCheck.tla`): a web app's browser fetches new code itself, so a bad host's build can run once before anyone notices; the checks find it, as long as they look like ordinary visitors. Prevention needs the extension or an installed app, which can refuse an update. That is why the web app is cold only.

## Build
```
./build.sh          # prints the build fingerprint; run twice to see it repeat
```
Requires the extension's built engine (`../companion-chrome/qproof-engine.js`).
