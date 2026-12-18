// mergeLists from app.js: two windows' copies merge part by part without losing either window's changes.
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const grab = re => { const m = src.match(re); if (!m) throw new Error('missing ' + re); return m[0]; };
const code = [grab(/const PARTS = \{[\s\S]*?\n\};/), grab(/const partKey = [^\n]+/), grab(/const pick = [\s\S]*?\n\};/), grab(/const lastChange = [^\n]+/), grab(/const tomb = [^\n]+/), grab(/const removedCopy = [^\n]+/),
  grab(/function mergeCoin\(x, y\) \{[\s\S]*?\n\}/), grab(/function mergeLists\(a, b\) \{[\s\S]*?\n\}/)].join('\n');
const { mergeLists } = new Function(code + '; return { mergeLists };')();
let fails = 0;
const tieCase = () => {
  // two windows wrote the same coin at the same time with different content: both merge orders agree
  const P = L({ id: 't', at: 3, receipt: 'Ra', digest: 'da', ct: 9, pt: 9, ht: 9, fundingHeight: 5 });
  const Q = L({ id: 't', at: 3, receipt: 'Rb', digest: 'db', ct: 9, pt: 9, ht: 9, fundingHeight: 6 });
  return [JSON.stringify(mergeLists(P, Q)), JSON.stringify(mergeLists(Q, P))];
}; const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } };
const L = (...coins) => ({ coins, removed: {} });
const get = (l, id) => l.coins.find(c => c.id === id);
// window A signs x at time 5; window B, holding the old copy, records funding for x at time 6 and adds y
const A = L({ id: 'x', at: 1, receipt: 'R2', digest: 'd2', ct: 5, stamp: null, anchorCheck: null, pt: 5, fundingHeight: null, ht: 0 });
const B = L({ id: 'y', at: 7 }, { id: 'x', at: 1, receipt: 'R1', digest: 'd1', ct: 2, stamp: { proof: 'p1' }, anchorCheck: 'confirmed', pt: 3, fundingHeight: 100, ht: 6 });
for (const [m, name] of [[mergeLists(A, B), 'A,B'], [mergeLists(B, A), 'B,A']]) {
  const x = get(m, 'x');
  ok(x.digest === 'd2' && x.receipt === 'R2', name + ': newer signature kept');
  ok(x.stamp === null && x.anchorCheck === null, name + ': old proof not carried over to the new commitment');
  ok(x.fundingHeight === 100, name + ': funding learned by the other window kept');
  ok(!!get(m, 'y'), name + ': coin added in B kept');
}
// same commitment in both: the newer proof wins
const P = L({ id: 'x', receipt: 'R', digest: 'd', ct: 1, stamp: { proof: 'p', heights: [5] }, anchorCheck: 'confirmed', pt: 9 });
const Q = L({ id: 'x', receipt: 'R', digest: 'd', ct: 1, stamp: { proof: 'p' }, anchorCheck: null, pt: 4 });
ok(get(mergeLists(Q, P), 'x').anchorCheck === 'confirmed', 'newer proof wins');
// removal beats copies changed before it, not after
ok(!get(mergeLists({ coins: [], removed: { x: 10 } }, L({ id: 'x', at: 3, ct: 8 })), 'x'), 'removal beats older copy');
ok(!!get(mergeLists({ coins: [], removed: { x: 10 } }, L({ id: 'x', at: 12 })), 'x'), 'coin added again after removal survives');
// a stale funding update from an older window cannot bring a removed coin back
ok(!get(mergeLists({ coins: [], removed: { x: { t: 20, ct: 0 } } }, L({ id: 'x', at: 3, ht: 21, fundingHeight: 5 })), 'x'), 'stale funding update does not resurrect');
// a coin signed in another window after it was removed here survives, with its signature
const sg = get(mergeLists({ coins: [], removed: { x: { t: 21, ct: 0 } } }, L({ id: 'x', at: 3, receipt: 'R', digest: 'd', ct: 20 })), 'x');
ok(sg && sg.receipt === 'R', 'signature made elsewhere survives a removal of the unsigned copy');
// an explicit re-add takes nothing from the removed copy
const re = get(mergeLists({ coins: [{ id: 'x', at: 30 }], removed: { x: { t: 20, ct: 0 } } }, L({ id: 'x', at: 3, ht: 10, fundingHeight: 7 })), 'x');
ok(re && re.fundingHeight === undefined, 're-added coin takes nothing from the removed copy');
// idempotent
const canon = o => JSON.stringify(o, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(x => [x, v[x]])) : v));
const m = mergeLists(A, B); ok(canon(mergeLists(m, m)) === canon(m), 'idempotent');
ok(canon(mergeLists(A, B).coins.find(c=>c.id==='x')) === canon(mergeLists(B, A).coins.find(c=>c.id==='x')), 'order does not matter');
{ const [p, q] = tieCase(); ok(p === q, 'equal times: both merge orders agree'); }
console.log(fails ? `${fails} failures` : 'merge tests pass'); process.exit(fails ? 1 : 0);
