// The Q-Proof loader. GitHub Pages serves this page and this file; the app itself can come from any mirror.
// Before anything runs, every app file is fetched from one mirror and checked against the SHA-256 fingerprints
// written below, which are the release's own (the same ones in its timestamped release note). Only when every
// file matches are they started, and then with the browser's own integrity check (SRI) on each, so a mirror that
// serves something else on the second request is stopped by the browser itself. A mirror that doesn't match is
// skipped, and the next one is tried; this site's own copy is the last resort. A mirror can't change the code,
// only fail to serve it.
(async () => {
  'use strict';
  const RELEASE = '__RELEASE__';
  const FILES = __FILES__;   // [name, sha256 hex] in the order they start
  const MIRRORS = __MIRRORS__;   // independent mirrors, tried in random order; this site last
  const REPO = 'https://github.com/timechainimmortality/q-proof';
  const status = document.getElementById('build');
  const say = (text, warn) => { if (status) { status.textContent = text; status.className = warn ? 'warn' : ''; } };

  const hex = buf => Array.from(new Uint8Array(buf), x => x.toString(16).padStart(2, '0')).join('');
  const b64 = h => btoa(String.fromCharCode(...h.match(/../g).map(x => parseInt(x, 16))));
  const pick = n => { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; };
  const order = MIRRORS.slice();
  for (let i = order.length - 1; i > 0; i--) { const j = pick(i + 1); [order[i], order[j]] = [order[j], order[i]]; }
  order.push('./');

  const mismatches = [];
  async function checkMirror(base) {
    for (const [name, want] of FILES) {
      const res = await fetch(base + name, { mode: 'cors', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
      if (!res.ok) throw new Error(name + ': ' + res.status);
      const got = hex(await crypto.subtle.digest('SHA-256', await res.arrayBuffer()));
      if (got !== want) { mismatches.push({ mirror: base, file: name, expected: want, got }); throw new Error(name + ' differs'); }
    }
  }
  // one file at a time: a file that fails the browser's integrity check stops everything after it
  async function start(base) {
    for (const [name, want] of FILES) {
      await new Promise((resolve, reject) => {
        const el = name.endsWith('.css')
          ? Object.assign(document.createElement('link'), { rel: 'stylesheet', href: base + name })
          : Object.assign(document.createElement('script'), { src: base + name, async: false });
        el.integrity = 'sha256-' + b64(want); el.crossOrigin = 'anonymous'; el.referrerPolicy = 'no-referrer';
        el.onload = resolve;
        el.onerror = () => reject(new Error(name + ' failed its integrity check'));
        (name.endsWith('.css') ? document.head : document.body).appendChild(el);
      });
    }
  }

  for (const base of order) {
    try {
      say('Checking the app files from ' + (base === './' ? 'this site' : new URL(base).host) + '…');
      await checkMirror(base);
      await start(base);
      say('Release ' + RELEASE.slice(0, 12) + '… · every file checked · from ' + (base === './' ? location.host : new URL(base).host));
      return;
    } catch (e) {
      if (document.querySelector('script[src^="' + base + '"]')) {   // something already started: stop here
        say('A file changed while starting. Q-Proof stopped. Reload to try again.', true);
        return;
      }
    }
  }
  say('No copy of Q-Proof matching this release could be loaded.', true);
  if (mismatches.length) {
    const body = 'A mirror served files that differ from release ' + RELEASE + ':\n\n```\n' + JSON.stringify(mismatches, null, 1) + '\n```\n';
    const a = Object.assign(document.createElement('a'), {
      href: REPO + '/issues/new?title=' + encodeURIComponent('Mirror mismatch') + '&body=' + encodeURIComponent(body),
      textContent: 'Report the mismatch on GitHub', target: '_blank', rel: 'noopener noreferrer',
    });
    status.append(document.createElement('br'), a);
  }
})();
