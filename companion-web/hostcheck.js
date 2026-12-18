// Asks two other listed hosts which build they serve and shows the result. This catches
// a host that has drifted from the others; a deliberately bad host is caught by the
// outside checker (checker/check-hosts.mjs), since bad code could skip this check.
(async () => {
  const el = document.getElementById('build');
  try {
    const me = await (await fetch('build.json', { cache: 'no-store' })).json();
    const hosts = (await (await fetch('hosts.json', { cache: 'no-store' })).json()).hosts
      .filter(h => new URL(h).origin !== location.origin);
    el.textContent = 'Build ' + me.fingerprint.slice(0, 16);
    for (let i = hosts.length - 1; i > 0; i--) { const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1); [hosts[i], hosts[j]] = [hosts[j], hosts[i]]; }
    const pick = hosts.slice(0, 2);
    if (!pick.length) return;
    const theirs = await Promise.all(pick.map(h => fetch(h.replace(/\/$/, '') + '/build.json', { cache: 'no-store' })
      .then(r => r.json()).then(j => j.fingerprint).catch(() => null)));
    const agree = theirs.filter(f => f === me.fingerprint).length;
    const differ = theirs.filter(f => f && f !== me.fingerprint).length;
    if (differ) { el.textContent += ' · another host serves a different build. Stop and check the host list on GitHub.'; el.className = 'warn'; }
    else if (!agree) { el.textContent += ' · no other host could be reached to compare'; el.className = 'warn'; }
    else el.textContent += ` · matches ${agree} other host${agree === 1 ? '' : 's'}`;
  } catch { el.textContent = 'Build check unavailable'; }
})();
