// Serves this build's files from the cache it installed with. A new build is used only
// after it has been fetched in full; the files list and their hashes are in build.json.
const BUILD = '5cbc840378ad3020';
const FILES = {"app.css": "40637b74fdac003751f8fd29e4675267c5fd1d4b5c1dca695e6ea13157e2eb67", "app.js": "2faf6491a9ad51c29eba0660159d1d0f8e81c74ba6d442a0adcd9d7f64da325b", "hostcheck.js": "f486db60db2e0d439554da984e87b910d3cd1975a9b8528f6d224cbcf04d55b9", "hosts.json": "f0b787842b74e9146efaf99cc06688e76fe161e3aeeaa1b1f6884fb98d826b3e", "icons/icon128.png": "c4793788bc17dbfe2ca66b92a2d0859d396e8b77ba42f0d0f7b8e7c6ac8f4965", "icons/icon16.png": "0870ac1df632e416b7920b203b2c4b22d77651bd659e80e3541ac9b7d9e817ae", "icons/icon32.png": "1e2a56180a79f0f96019ea046a7613bfc0fde3094e983dc3ec1861295f5a735e", "icons/icon48.png": "c0cb78afb942e585c3b2e88cfcfa0c739a73562e2245dba1857aa8ccb7c2243e", "index.html": "85c354e0948a00d36fa4707efaa0215b8840dc9083d0fa741a76a9281d12239d", "manifest.webmanifest": "9e3a6b942f3b3db5aeb4912e47cd6cfdbc1e2d33ad6cc825df5537c156facb54", "qproof-engine.js": "40c77f8703e1a1742d9eb91d36f67020d2b8d56810a2d84c01ff8a4242468437", "register.js": "818b90f53727ab82c22fa648c55010a38b200765303ea888ce0e2731e381a921", "ses-compat.js": "d7ba6b56788d422a296380b745ad74edcb418bfb19a9cbfb8819c04e83a2a14a", "strings.js": "f4502c0c5924d9ea74454b6ce5b3d567f04b28283b90c24c84c75b8b8cba1c0f", "ui.js": "acdadd3fef7a536faf4538c3c929abd09be9bbd1be46d3d8fdae34659eb3d98c", "web-shim.js": "2a418f5826546b567e968e6b6646dfbfb06825a7a274de8f907e950a1ba88c2a"}; // { name: sha256 } for every file this build serves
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
