// Runs coinStatus from app.js on every case the Lean model enumerates and checks the JavaScript gives the
// same mark as the proved Lean definitions:
//   lean_cases.csv   Part A `status` (default lookup choice; the three timestamped marks count as "checking")
//   shown_cases.csv  Part D `shown`: every case, for every lookup choice, with and without a refresh running
import { readFileSync } from 'node:fs';
const dir = new URL('.', import.meta.url).pathname;
const src = readFileSync(dir + '../app.js', 'utf8');
const m = src.match(/function coinStatus\(c, ctx[\s\S]*?\n\}/);
if (!m) throw new Error('coinStatus not found in app.js');
const S = { settings: { lookup: 'public' }, refreshing: false };
const coinStatus = new Function('S', m[0] + '; return coinStatus;')(S);
const coin = ([s, r, f, k, a, ch]) => ({
  spentBy: s === 'true' ? 'tx' : undefined,
  receipt: r === 'true' ? {} : undefined,
  fundingHeight: f === 'true' ? 100 : null,
  anchorCheck: k === 'none' ? null : k,
  stamp: a === 'null' ? null : { heights: [Number(a)] },
  checkedHeight: ch === 'null' ? null : Number(ch),
});
const asPartA = mark => (mark === 'notChecked' || mark === 'unchecked' ? 'checking' : mark);
let bad = 0, n = 0;
for (const row of readFileSync(dir + 'lean_cases.csv', 'utf8').trim().split('\n')) {
  const f = row.split(','); n++;
  for (const refreshing of [false, true]) {
    const got = asPartA(coinStatus(coin(f), { lookup: 'public', refreshing }).mark);
    if (got !== f[6]) { bad++; console.log('MISMATCH A', row, refreshing, 'js:', got); }
  }
}
for (const row of readFileSync(dir + 'shown_cases.csv', 'utf8').trim().split('\n')) {
  const f = row.split(','); n++;
  const got = coinStatus(coin(f), { lookup: f[6], refreshing: f[7] === 'true' }).mark;
  if (got !== f[8]) { bad++; console.log('MISMATCH D', row, 'js:', got); }
}
// the default context is read from this window's state
S.settings.lookup = 'none';
if (coinStatus(coin(['false', 'true', 'true', 'none', '5', 'null'])).mark !== 'unchecked') { bad++; console.log('default ctx not read'); }
console.log(`${n} cases, ${bad} mismatches`);
process.exit(bad ? 1 : 0);
