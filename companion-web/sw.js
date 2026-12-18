// Serves this build's files from the cache it installed with. A new build is used only
// after it has been fetched in full; the files list and their hashes are in build.json.
const BUILD = '__BUILD__';
const FILES = __FILES__; // { name: sha256 } for every file this build serves
// Installs only if every file fetched matches its hash; otherwise the old build stays in use.
self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const got = await Promise.all(Object.entries(FILES).map(async ([name, want]) => {
      const r = await fetch(name, { cache: 'no-store', redirect: 'error' });
      if (r.status !== 200) throw new Error(name + ' ' + r.status);   // no redirects, ranges or partial answers
      const bytes = await r.clone().arrayBuffer();
      const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
      if (hex !== want) throw new Error(name + ' does not match this build');
      return [name, r];
    }));
    const c = await caches.open('qproof-' + BUILD);
    for (const [name, r] of got) await c.put(name, r);
  })());
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => /^qproof-[0-9a-f]{16}$/.test(k) && k !== 'qproof-' + BUILD).map(k => caches.delete(k)))));
});
// Answers this build's files only from its own checked cache, and never from the host: any page opened in
// scope is the cached index.html, any other path of this build is the cached file, and a file missing from the
// cache is an error, not a fresh download. Only build.json and hosts.json (data the page compares, not code)
// come from the host.
const LIVE = new Set(['build.json', 'hosts.json']);
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin || e.request.method !== 'GET') return;
  const scope = new URL(self.registration.scope);
  if (!u.pathname.startsWith(scope.pathname)) return;
  const name = u.pathname.slice(scope.pathname.length);
  if (LIVE.has(name)) return;
  const file = e.request.mode === 'navigate' ? 'index.html' : name;
  if (!(file in FILES)) { e.respondWith(Response.error()); return; }
  e.respondWith(caches.open('qproof-' + BUILD).then(c => c.match(file, { ignoreSearch: true, ignoreVary: true })).then(r => r || Response.error()));
});
