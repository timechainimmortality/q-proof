// Q-Proof web app: stands in for the two browser-extension APIs the shared app uses.
// Storage is IndexedDB in this site's own origin. Reaching other servers is fixed by the
// page's Content-Security-Policy, so a request for another server is refused.
// Script errors while the page loads are kept, so a start failure can say what actually went wrong.
globalThis.__qproofLoadErrors = [];
addEventListener('error', e => { if (__qproofLoadErrors.length < 5) __qproofLoadErrors.push(`${(e.filename || '').split('/').pop()}:${e.lineno || 0} ${e.message}`); });
(() => {
  const DB = 'qproof', ST = 'kv';
  const open = () => new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(ST);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const tx = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction(ST, mode); const s = t.objectStore(ST); const out = fn(s);
      t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
      t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  };
  const local = {
    async get(k) { const v = await tx('readonly', s => s.get(k)); return v === undefined ? {} : { [k]: v }; },
    async set(o) { await tx('readwrite', s => { for (const [k, v] of Object.entries(o)) s.put(v, k); }); },
    async remove(k) { await tx('readwrite', s => s.delete(k)); },
    async clear() { await tx('readwrite', s => s.clear()); },
  };
  globalThis.chrome = { storage: { local }, permissions: { request: async () => false } };
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
})();
