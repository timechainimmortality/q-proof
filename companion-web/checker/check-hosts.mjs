// Outside check for the Q-Proof web app's hosts. Fetches every file of every listed
// host like an ordinary visitor and compares each file's SHA-256 with the reference
// build (dist/build.json from a reproducible build of the tagged source).
// Usage: node check-hosts.mjs <reference build.json> <hosts.json>
// Exit 0: all hosts match. Exit 2: a host differs or is unreachable (prints ALERT lines).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const [ref, list] = process.argv.slice(2).map(f => JSON.parse(readFileSync(f, 'utf8')));
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
let bad = 0;
if (!list.hosts?.length) { console.log('ALERT no hosts listed'); process.exit(2); }
if (!ref.files?.['index.html']) { console.log('ALERT reference has no index.html'); process.exit(2); }
for (const host of list.hosts) {
  const base = host.replace(/\/$/, '');
  // the start page a Home Screen launch opens must be the reference index.html
  const entries = [['', ref.files['index.html']], ...Object.entries(ref.files)];
  for (const [name, want] of entries) {
    try {
      // each fetch has a deadline and a size cap, so one host cannot stall or exhaust the check
      const r = await fetch(`${base}/${name}`, { headers: { 'user-agent': UA }, redirect: 'error', signal: AbortSignal.timeout(20000) });
      const hash = createHash('sha256'); let size = 0;
      for await (const chunk of r.body ?? []) { size += chunk.length; if (size > 20e6) throw new Error('larger than 20 MB'); hash.update(chunk); }
      const got = hash.digest('hex');
      if (!r.ok || got !== want) { console.log(`ALERT ${base}/${name}: ${r.status} ${got} (want ${want})`); bad++; }
    } catch (e) { console.log(`ALERT ${base}/${name}: ${e.message}`); bad++; }
  }
}
console.log(bad ? `${bad} problem(s)` : `All ${list.hosts.length} host(s) serve build ${ref.fingerprint}`);
process.exit(bad ? 2 : 0);
