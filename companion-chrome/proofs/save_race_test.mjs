// Runs the real app.js with a fake store, engine and Web Locks, and replays the schedules the qproof_388_ext
// reviewers found: a signature made while a save is being written, a lock while a signing save waits, and
// a stale remove or refresh from an older window. Every "saved" must leave the signature on disk.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const src = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };

function world() {
  const disk = {}; let hold = null, holdR = null;
  const local = {
    async get(k) { if (holdR) await holdR.p; return { [k]: disk[k] }; },
    async set(o) { if (hold) await hold.p; Object.assign(disk, o); },
    async remove(k) { delete disk[k]; },
  };
  let q = Promise.resolve();
  const locks = { request: (_n, f) => { const r = q.then(() => f()); q = r.catch(() => {}); return r; } };
  const engine = {
    call(name, json) {
      const a = JSON.parse(json);
      if (name === 'coinsSeal') return JSON.stringify({ ok: true, value: 'S:' + a.text });
      if (name === 'coinsOpen') return JSON.stringify({ ok: true, value: a.sealed.slice(2) });
      if (name === 'wordsToSeed') return JSON.stringify({ ok: true, value: 'ab'.repeat(32) });
      if (name === 'identity') return JSON.stringify({ ok: true, value: { public_key: 'P', key_id: 'K' } });
      if (name === 'finish') return JSON.stringify({ ok: true, value: { receipt: { sig: a.signature }, digest: 'd-' + a.signature } });
      throw new Error('engine ' + name);
    },
  };
  const ctx = { chrome: { storage: { local } }, navigator: { locks }, QProofEngine: engine, crypto: globalThis.crypto,
    console, setTimeout, clearTimeout, AbortSignal, TextEncoder, URL, atob, btoa,
    t: k => k, render() {}, flash() {}, screen: null };
  vm.createContext(ctx);
  vm.runInContext(src + '\n;globalThis.__ = { S, saveCoins, finishCoin, removeCoin, upd, lock, unlock, store };', ctx);
  const app = ctx.__;
  // stamping is not part of this test
  vm.runInContext('stamp = async () => {};', ctx);
  return { app, disk, holdReads() { let r; holdR = { p: new Promise(x => (r = x)) }; return () => { holdR = null; r(); }; }, holdWrites() { let r; hold = { p: new Promise(x => (r = x)) }; return () => { const h = hold; hold = null; r(); }; } };
}
const onDisk = (w, id) => JSON.parse(w.disk['coins-signet'].slice(2)).coins.find(c => c.id === id);
const open = (w, coins) => {
  w.disk.settings = { identity: { public_key: 'P' } }; w.app.S.settings.identity = { public_key: 'P' };   // this person's settings on disk
  return Object.assign(w.app.S, { seedHex: 'aa', coinsKey: 'kk', coins, removed: {}, coinsUnreadable: false });
};

// 1. a background save is writing when the person signs
{
  const w = world(); open(w, [{ id: 'x', at: 1, txid: 't', vout: 0 }]);
  await w.app.saveCoins();
  const release = w.holdWrites();
  const bg = w.app.saveCoins();                       // refresh's save, held at the write
  await new Promise(r => setTimeout(r, 0));
  const sign = w.app.finishCoin({ id: 'x' }, {}, 'SIG');
  await new Promise(r => setTimeout(r, 0));
  release();
  await bg; let err = null; try { await sign; } catch (e) { err = e; }
  ok(!err && onDisk(w, 'x')?.receipt?.sig === 'SIG', 'signature made during a background write is on disk when "saved" is shown');
  ok(w.app.S.coins.find(c => c.id === 'x')?.receipt?.sig === 'SIG', 'and still in memory');
}
// 2. the app locks while the signing save waits for the list lock
{
  const w = world(); open(w, [{ id: 'x', at: 1 }]);
  await w.app.saveCoins();
  const release = w.holdWrites();
  const bg = w.app.saveCoins();
  await new Promise(r => setTimeout(r, 0));
  const sign = w.app.finishCoin({ id: 'x' }, {}, 'SIG');
  await new Promise(r => setTimeout(r, 0));
  w.app.lock();
  release(); await bg.catch(() => {});
  let err = null; try { await sign; } catch (e) { err = e; }
  ok(err && /cancelled|notSaved/.test(err.message), 'a signing save cancelled by a lock reports failure, never "saved"');
}
// 3. an older window removes the coin after another window signed it
{
  const w = world(); open(w, [{ id: 'x', at: 1 }]);
  await w.app.saveCoins();
  // window B (simulated on disk) signs x later
  const d = JSON.parse(w.disk['coins-signet'].slice(2));
  d.coins[0] = { ...d.coins[0], receipt: { sig: 'B' }, digest: 'dB', ct: 9e18 };
  w.disk['coins-signet'] = 'S:' + JSON.stringify(d);
  await w.app.removeCoin('x');                         // this window still shows it unsigned
  ok(onDisk(w, 'x')?.receipt?.sig === 'B', "a stale remove does not erase another window's signature");
}
// 4. an older window's funding update does not bring a removed coin back
{
  const w = world(); open(w, [{ id: 'x', at: 1 }]);
  await w.app.saveCoins();
  await w.app.removeCoin('x');
  const stale = { id: 'x', at: 1, fundingHeight: 5, ht: 9e18 };
  open(w, [stale]); w.app.S.removed = {};
  await w.app.saveCoins();
  ok(!onDisk(w, 'x'), 'a stale funding update does not resurrect a removed coin');
}
// 5. a lock while an unlock is under way leaves the app locked
{
  const w = world();
  w.app.S.settings.identity = { public_key: 'P' };
  const release = w.holdReads();
  const u = w.app.unlock('words');
  await new Promise(r => setTimeout(r, 0));
  w.app.lock();
  release();
  let err = null; try { await u; } catch (e) { err = e; }
  ok(err && !w.app.S.seedHex && !w.app.S.coinsKey, 'an unlock overtaken by a lock publishes nothing');
}
// 6. "Leave" in another window: a save that was waiting for the lock does not write the list back
{
  const w = world(); open(w, [{ id: 'y', at: 1, txid: 'u', vout: 0 }]);
  delete w.disk.settings; delete w.disk['coins-signet'];   // the other window cleared everything
  let err = null; try { await w.app.saveCoins(); } catch (e) { err = e; }
  ok(err && !w.disk['coins-signet'] && !w.app.S.seedHex, 'a save after Leave elsewhere writes nothing and locks');
}
console.log(fails ? fails + ' failure(s)' : 'save race tests pass'); process.exit(fails ? 1 : 0);
