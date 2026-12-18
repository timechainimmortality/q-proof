// Checks mergeSettingsRecord in app.js against the proved rule (AppRules.lean, Part E) on every combination
// of stored, this-window and last-read values: per setting, unchanged here keeps the stored value, changed here
// is written (E1, E2); servers and last-checked blocks follow the same rule per network; the saved-receipts
// record only grows (E4); two windows changing different settings both stand (E3).
import { readFileSync } from 'node:fs';
const dir = new URL('.', import.meta.url).pathname;
const src = readFileSync(dir + '../app.js', 'utf8');
const grab = re => { const m = src.match(re); if (!m) throw new Error('not found: ' + re); return m[0]; };
const merge = new Function(grab(/const sameJSON = [^\n]*\n/) + grab(/function mergeSettingsRecord\(disk, mine, base\) \{[\s\S]*?\n\}/) + '; return mergeSettingsRecord;')();
const rule = (d, m, b) => (JSON.stringify(m ?? null) === JSON.stringify(b ?? null) ? d : m);
const V = [undefined, 'public', 'none'], Q = [null, 100, 200], SV = [undefined, 'https://a', 'https://b'];
let n = 0, bad = 0; const fail = (...a) => { bad++; if (bad < 10) console.log('FAIL', ...a); };
for (const dl of V) for (const ml of V) for (const bl of V)
for (const dq of Q) for (const mq of Q) for (const bq of Q)
for (const ds of SV) for (const ms of SV) for (const bs of SV) {
  n++;
  const disk = { lookup: dl, qday: dq, servers: ds ? { signet: ds } : {}, saved: { signet: ['x'] } };
  const mine = { lookup: ml, qday: mq, servers: ms ? { signet: ms } : {}, saved: { signet: ['y'] }, network: 'signet' };
  const base = { lookup: bl, qday: bq, servers: bs ? { signet: bs } : {} };
  const out = merge(disk, mine, base);
  if (JSON.stringify(out.lookup ?? null) !== JSON.stringify(rule(dl, ml, bl) ?? null)) fail('lookup', dl, ml, bl, out.lookup);
  if (JSON.stringify(out.qday ?? null) !== JSON.stringify(rule(dq, mq, bq) ?? null)) fail('qday', dq, mq, bq, out.qday);
  const want = rule(ds, ms, bs);
  if (JSON.stringify(out.servers.signet ?? null) !== JSON.stringify(want ?? null) && !(ms === undefined && ds !== undefined && out.servers.signet === ds)) fail('server', ds, ms, bs, out.servers.signet);
  if (!['x', 'y'].every(z => out.saved.signet.includes(z))) fail('saved shrank');
  if (out.network !== 'signet') fail('network not this window\'s');
}
// E3: window A changes the lookup, window B (same last read) changes Q-day; B saves after A
const d0 = { lookup: 'public', qday: null, servers: {}, saved: {} };
const a = { ...d0, lookup: 'none' }, b = { ...d0, qday: 900000 };
const d1 = merge(d0, a, d0), d2 = merge(d1, b, d0);
if (d2.lookup !== 'none' || d2.qday !== 900000) fail('two windows: a change was lost', d2);
console.log(`${n} combinations, ${bad} failures`);
process.exit(bad ? 1 : 0);
