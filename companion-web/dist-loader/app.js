'use strict';
/*
 * Q-Proof for Chrome. The page calls qproof-engine.js, the same engine the iPhone and Android apps run; nothing of
 * Q-Proof is reimplemented here. This file does what the phone apps do around the engine: randomness, the network
 * (an Esplora server and the public OpenTimestamps calendars), and storage.
 *
 * The key is kept only in the 24 key words. It is rebuilt from them each time the tab opens and held in this page's
 * memory until the tab closes or stays hidden for 10 minutes. The browser stores only public things (the key's public
 * code, block headers) and the coin list, sealed under a key made from the key words, so it opens only after
 * the words are entered.
 */

// ------------------------------------------------------------------ engine

const Engine = {
  next: 0,
  call(name, args = {}) {
    const r = JSON.parse(QProofEngine.call(name, JSON.stringify(args)));
    if (!r.ok) throw new Error(r.error);
    return r.value;
  },
  async callAsync(name, args = {}) {
    const id = 'c' + (++this.next);
    QProofEngine.callAsync(id, name, JSON.stringify(args));
    for (let i = 0; i < 600000; i++) {
      const out = QProofEngine.takeResult(id);
      if (out !== null) { const r = JSON.parse(out); if (!r.ok) throw new Error(r.error); return r.value; }
      await (i % 200 === 199 ? new Promise(res => setTimeout(res, 0)) : null);
    }
    throw new Error(t('err.engineSlow'));
  },
};

const randomHex = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');
const hexBytes = h => Uint8Array.from(h.match(/../g) || [], x => parseInt(x, 16));
const bytesHex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const issuedNow = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const sats = n => Number(n).toLocaleString() + ' sats';
const middle = (s, k = 10) => (s && s.length > 2 * k + 3 ? s.slice(0, k) + '…' + s.slice(-k) : s || '');
const b64len = s => { try { return atob(s).length; } catch { return Infinity; } };

// ------------------------------------------------------------------ networks and storage

const NETWORKS = {
  signet: { title: 'Signet', server: 'https://mempool.space/signet/api', prefixes: ['tb1q', 'm', 'n', '2'], label: 'm, n, 2 or tb1q', test: true },
  testnet4: { title: 'Testnet4', server: 'https://mempool.space/testnet4/api', prefixes: ['tb1q', 'm', 'n', '2'], label: 'm, n, 2 or tb1q', test: true },
  mainnet: { title: 'Main network', server: 'https://mempool.space/api', prefixes: ['bc1q', '1', '3'], label: '1, 3 or bc1q', test: false },
};
const BLOCKSTREAM = 'https://blockstream.info/api';

const store = {
  async get(k, d = null) { const o = await chrome.storage.local.get(k); return o[k] === undefined ? d : o[k]; },
  async set(k, v) { await chrome.storage.local.set({ [k]: v }); },
  async remove(k) { await chrome.storage.local.remove(k); },
};

const S = {
  // lookup: how coins are found: 'none' (paste a raw transaction, nothing is asked), 'own' (only your own server),
  // 'public' (any public server, which then sees the addresses and transactions looked up)
  settings: { network: 'signet', servers: {}, qday: null, identity: null, lookup: 'public', saved: {}, lastTip: {} },
  seedHex: null, coinsKey: null, coins: [], removed: {}, coinsUnreadable: false,
  mine: {},   // coin id -> digest this window signed and saved, so the last screens can tell if another window's replaced it
  epoch: 0,  // bumped by lock, unlock and network change; async work started in an older epoch applies nothing
  tab: 'coins', tip: null, refreshing: false, busy: false,
};
const net = () => NETWORKS[S.settings.network];
const serverFor = n => (S.settings.servers[n] || '').trim() || NETWORKS[n].server;

/**
 * Settings are one record shared by every window. A window writes only what it changed since it last read or wrote
 * the record; everything else is kept as another window left it. The network and identity stay this window's own,
 * and the list of receipts known to be in a saved file only ever grows.
 */
let settingsBase = null;
const sameJSON = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
function settingsRead(v) { settingsBase = JSON.parse(JSON.stringify(v)); }
/**
 * The settings a save writes: this window's changes (since it last read the settings) over what is stored now.
 * A setting this window didn't change keeps the stored value, so one window's save never undoes another's;
 * servers and last-checked blocks merge per network; the saved-receipts record only grows. Network and key stay
 * this window's. Proved in proofs/AppRules.lean, Part E; proofs/settings_test.mjs checks this code against it.
 */
function mergeSettingsRecord(disk, mine, base) {
  const next = { ...mine };
  for (const k of Object.keys(disk)) {
    if (k === 'network' || k === 'identity' || k === 'saved' || k === 'servers' || k === 'lastTip') continue;
    if (sameJSON(next[k], base[k])) next[k] = disk[k];   // unchanged here: keep the other window's
  }
  for (const k of ['servers', 'lastTip']) {
    const m = { ...(disk[k] && typeof disk[k] === 'object' ? disk[k] : {}) };
    for (const [n, v] of Object.entries(next[k] || {})) if (!sameJSON(v, (base[k] || {})[n])) m[n] = v;
    next[k] = m;
  }
  const saved = { ...(disk.saved && typeof disk.saved === 'object' ? disk.saved : {}) };
  for (const [n, ds] of Object.entries(next.saved || {})) saved[n] = [...new Set([...(Array.isArray(saved[n]) ? saved[n] : []), ...ds])];
  next.saved = saved;
  return next;
}
async function saveSettings() {
  const write = async () => {
    let disk = null;
    try { disk = await store.get('settings'); } catch { }
    if (S.settings.identity && settingsBase?.identity && !disk?.identity) { lock(); throw new Error(t('err.cancelled')); }   // left elsewhere
    // another key was set up here after this window last read: this window's settings belong to the old one
    if (disk?.identity?.public_key && S.settings.identity?.public_key && disk.identity.public_key !== S.settings.identity.public_key) { lock(); throw new Error(t('err.cancelled')); }
    const mine = JSON.parse(JSON.stringify(S.settings));   // what this save writes from
    const next = disk && typeof disk === 'object' && settingsBase && sameJSON(disk.identity?.public_key, S.settings.identity?.public_key)
      ? mergeSettingsRecord(disk, mine, settingsBase) : { ...mine };
    await store.set('settings', next);
    // take what other windows wrote, but keep any change made here while this save was under way (its own save follows)
    const after = { ...S.settings };
    for (const k of Object.keys(next)) if (sameJSON(after[k], mine[k])) after[k] = next[k];
    S.settings = after;
    settingsRead(next);
    coinsChannel?.postMessage('settings');
  };
  if (!navigator.locks?.request) throw new Error(t('err.noLocks'));
  await navigator.locks.request('qproof-settings', write);
}

/** The coins key: SHA-256 of a label and the 32-byte seed. Without the words the coin list can't be opened. */
async function coinsKeyFrom(seedHex) {
  const label = new TextEncoder().encode('qproof-chrome-coins-v1');
  const seed = hexBytes(seedHex);
  const both = new Uint8Array(label.length + seed.length); both.set(label); both.set(seed, label.length);
  return bytesHex(await crypto.subtle.digest('SHA-256', both));
}

/** Opens the sealed list for a network. Returns { coins, removed } or throws 'unreadable'. Old files hold a bare array. */
const LIST_FORMAT = 'qproof-coin-list-v2';
function openList(keyHex, network, sealed) {
  if (!sealed) return { coins: [], removed: {} };
  const o = JSON.parse(Engine.call('coinsOpen', { keyHex, network, sealed }));
  if (Array.isArray(o)) return { coins: o, removed: {} };                    // v1: a bare array
  if (o.format !== LIST_FORMAT || !Array.isArray(o.coins)) throw new Error('unreadable');  // newer or damaged: never guess
  return { coins: o.coins, removed: o.removed || {} };
}

/** A check is believed only in the session that made it: on opening, a stored "confirmed" counts as not yet
 *  checked, so the screen says "checking" until this session has checked the timestamp against the chain as
 *  it is now (a reorganized block, or a server that has changed its answer, shows up at that check). */
const asOpened = coins => coins.map(c => (c.anchorCheck === 'confirmed' ? { ...c, anchorCheck: 'unchecked' } : c));
/** The same rule for lists read while the app is open: a "confirmed" taken in from storage (written by another
 *  window, or by this one before a lock, network or server change) counts only if this session made that check
 *  on this very commitment and timestamp proof. With no checks made, seen() is asOpened(). */
const checkKey = c => `${c.id}|${c.digest}|${c.stamp?.proof || ''}`;
const sessionChecks = new Map();   // checkKey -> epoch in which this window saw it confirmed
const seen = coins => coins.map(c => (c.anchorCheck === 'confirmed' && sessionChecks.get(checkKey(c)) !== S.epoch ? { ...c, anchorCheck: 'unchecked' } : c));

/** Reads one network's list with the current key, without publishing it. */
async function readList(network) {
  const keyHex = S.coinsKey;
  const sealed = await store.get('coins-' + network);
  try { return { ...openList(keyHex, network, sealed), unreadable: false, keyHex }; }
  catch { return { coins: [], removed: {}, unreadable: true, keyHex }; }
}

/** Switches network as one step: the new list is read first, then key, network and list are published together.
 *  A lock or unlock while reading cancels the switch. */
async function switchNetwork(network) {
  const epoch = S.epoch;
  const l = await readList(network);
  if (S.epoch !== epoch || l.keyHex !== S.coinsKey) throw new Error(t('err.cancelled'));
  observe(l);   // this window's clock moves past the times in the list it now shows
  S.epoch++;
  Object.assign(S, { settings: { ...S.settings, network }, tip: null, coins: seen(l.coins), removed: l.removed, coinsUnreadable: l.unreadable });
}

/**
 * Each coin record has three parts, each with the time it last changed, so that two windows changing
 * different parts of the same coin never undo each other (models2/AppTabs.tla):
 *   commitment  receipt, digest                          (ct: signing)
 *   proof       stamp, anchorCheck, checkedHeight, reason (pt: timestamping and checking; belongs to one digest)
 *   chain       fundingHeight, spentBy                    (ht: what the chain server last said)
 */
const PARTS = {
  ct: ['receipt', 'digest'],
  pt: ['stamp', 'anchorCheck', 'checkedHeight', 'reason'],
  ht: ['fundingHeight', 'spentBy'],
};
// Change times: milliseconds times 1024 plus a number drawn by this window, so two windows never produce the
// same time, and every time seen in a stored list moves this window's clock past it (a Lamport clock), so a
// window whose clock runs slow still dates its own later changes after everything it has seen.
const WINDOW_NO = (crypto.getRandomValues(new Uint16Array(1))[0] % 1024);
let lastTime = 0;
const now = () => { const ms = Math.max(Date.now(), Math.floor(lastTime / 1024) + 1); return (lastTime = ms * 1024 + WINDOW_NO); };
const observe = l => {
  for (const c of l.coins) lastTime = Math.max(lastTime, c.ct || 0, c.pt || 0, c.ht || 0, c.at || 0);
  for (const r of Object.values(l.removed)) lastTime = Math.max(lastTime, tomb(r).t);
};

/** Changes one part of the coins matching `match`; `f` returns the new values for that part's fields. */
function upd(match, part, f) {
  S.coins = S.coins.map(c => {
    if (!match(c)) return c;
    const n = f(c);
    if (n === c || PARTS[part].every(k => n[k] === c[k])) return c;
    const out = { ...n, [part]: now() };
    if (part === 'ct' && n.digest !== c.digest) { for (const k of PARTS.pt) out[k] = null; out.pt = out.ct; }
    return out;
  });
}

// equal times (two windows in the same millisecond with the same window number) are settled by content, so either
// order of merging gives the same result
const partKey = (r, part) => JSON.stringify(PARTS[part] ? PARTS[part].map(k => r[k] ?? null) : r);
const pick = (x, y, part) => {
  const a = x[part] || 0, b = y[part] || 0;
  if (a !== b) return a > b ? x : y;
  return partKey(x, part) >= partKey(y, part) ? x : y;
};
const lastChange = c => Math.max(c.ct || 0, c.pt || 0, c.ht || 0, c.at || 0);

/** Merges two copies of one coin part by part. A proof is kept only with the commitment it belongs to. */
function mergeCoin(x, y) {
  const c = pick(x, y, 'ct');
  const out = { ...pick(x, y, 'at'), ...Object.fromEntries(PARTS.ct.map(k => [k, c[k]])), ct: c.ct || 0 };
  const proofs = [x, y].filter(r => r.digest === c.digest);
  const p = proofs.length === 2 ? pick(proofs[0], proofs[1], 'pt') : proofs[0];
  for (const k of PARTS.pt) out[k] = p ? p[k] : null;
  out.pt = p ? p.pt || 0 : c.ct || 0;
  const h = pick(x, y, 'ht');
  for (const k of PARTS.ht) out[k] = h[k];
  out.ht = h.ht || 0;
  return out;
}

/** A removal records when it happened and which commitment (by its change time) the remover saw. Old lists
 *  hold a bare time. */
const tomb = r => (typeof r === 'number' ? { t: r, ct: r } : { t: r?.t || 0, ct: r?.ct || 0 });
/** A copy is removed if it was added before the removal and its commitment is no newer than the one removed.
 *  So a coin signed in another window after it was removed here survives, a later explicit add survives,
 *  and a stale funding or proof update from an older window cannot bring a removed coin back. */
const removedCopy = (c, r) => !!r && (c.at || 0) <= tomb(r).t && (c.ct || 0) <= tomb(r).ct;

/** Merges two lists coin by coin; removed copies are dropped before merging, so a re-added coin takes nothing
 *  from the copy that was removed. */
function mergeLists(a, b) {
  const removed = { ...a.removed };
  for (const [id, r] of Object.entries(b.removed)) if (!removed[id] || tomb(r).t > tomb(removed[id]).t) removed[id] = r;
  const byId = new Map(), order = new Map();
  for (const c of [...a.coins, ...b.coins]) {
    if (!order.has(c.id)) order.set(c.id, order.size);
    if (removedCopy(c, removed[c.id])) continue;
    byId.set(c.id, mergeCoin(byId.get(c.id) || c, c));   // every record normalized, so merging is idempotent
  }
  const coins = [...byId.values()].sort((x, y) => order.get(x.id) - order.get(y.id));
  return { coins, removed };
}

/**
 * Invariants, checked on every save, unlock and lock (proved in proofs/AppRules.lean):
 *  B3  the seed is held only while the coins key is held (fully open or fully locked);
 *  B1  when locked, no coins are in memory;
 *  A1  a coin shows "verified" only if unspent, with a receipt whose timestamp check came back confirmed;
 *  A2  a coin with no receipt never shows pending, checking or verified;
 *      every receipt and every timestamp belongs to a commitment fingerprint (digest).
 * A broken invariant stops the action before anything is written.
 */
function checkInvariants(coins = S.coins) {
  const fail = what => { console.error('Q-Proof invariant broken:', what); throw new Error(t('err.invariant')); };
  if (S.seedHex && !S.coinsKey) fail('seed without coins key');
  if (!S.seedHex && coins.length) fail('coins in memory while locked');
  for (const c of coins) {
    const m = coinStatus(c).mark;
    if (m === 'verified' && !(c.receipt && !c.spentBy && c.anchorCheck === 'confirmed')) fail('verified without a confirmed check: ' + c.id);
    if (!c.receipt && ['pending', 'checking', 'notChecked', 'unchecked', 'verified'].includes(m)) fail('protected mark without a receipt: ' + c.id);
    if ((c.receipt || c.stamp) && !c.digest) fail('receipt or timestamp without a fingerprint: ' + c.id);
  }
}

/**
 * Saves the coin list without losing another window's changes (models2/AppTabs.tla): under one lock shared by
 * every window of this app, read what is stored, merge it with memory record by record, write the merge, and
 * take the merge into memory. A save started before a lock or network change writes nothing.
 */
async function saveCoins() {
  if (S.coinsUnreadable) throw new Error(t('err.unreadable'));
  checkInvariants();
  const epoch = S.epoch, network = S.settings.network, keyHex = S.coinsKey;
  if (!keyHex) throw new Error(t('err.cancelled'));
  return withListLock(async () => {
    if (S.epoch !== epoch) throw new Error(t('err.cancelled'));
    // "Leave" in another window cleared everything: this window locks rather than write its list back
    const disk = await store.get('settings');
    if (!disk?.identity || disk.identity.public_key !== S.settings.identity?.public_key) { lock(); throw new Error(t('err.cancelled')); }
    const onDisk = openList(keyHex, network, await store.get('coins-' + network));
    observe(onDisk);
    const merged = mergeLists({ coins: S.coins, removed: S.removed }, onDisk);
    checkInvariants(seen(merged.coins));
    const sealed = Engine.call('coinsSeal', { keyHex, network, text: JSON.stringify({ format: LIST_FORMAT, ...merged }), randomHex: randomHex(44) });
    if (S.epoch !== epoch) throw new Error(t('err.cancelled'));
    await store.set('coins-' + network, sealed);   // written: from here the save stands, whatever happens next
    coinsChannel?.postMessage(network);
    if (S.epoch === epoch) {
      // memory may have changed while the write was under way (a signature, a removal): merge it with what
      // was written instead of replacing it, so nothing done meanwhile is lost
      const now2 = mergeLists({ coins: S.coins, removed: S.removed }, merged);
      S.coins = seen(now2.coins); S.removed = now2.removed;
    }
    return merged;
  });
}

/** One writer at a time across windows and tabs (Web Locks: Chrome, Android's WebView, and Safari 15.4 and
 *  later). Without it Q-Proof refuses to save rather than risk two windows overwriting each other. */
async function withListLock(f) {
  if (!globalThis.navigator?.locks?.request) throw new Error(t('err.noLocks'));
  return navigator.locks.request('qproof-coin-list', f);
}

/** Takes in changes saved by another window, without writing. */
async function pullCoins() {
  if (!S.coinsKey || S.coinsUnreadable) return;
  const epoch = S.epoch, network = S.settings.network;
  let onDisk;
  try { onDisk = openList(S.coinsKey, network, await store.get('coins-' + network)); } catch { return; }
  if (S.epoch !== epoch || network !== S.settings.network) return;
  observe(onDisk);
  const merged = mergeLists({ coins: S.coins, removed: S.removed }, onDisk);
  try { checkInvariants(seen(merged.coins)); } catch { return; }   // a list that breaks a rule is not shown
  S.coins = seen(merged.coins); S.removed = merged.removed;
  softRender();
}
/** Redraws unless the person is typing in a box (a pasted signature or typed words would be lost). */
/**
 * Redraws, unless the person has changed a box on screen and not yet acted on it: a box counts as changed only when
 * its text differs from what it was drawn with, so a box that merely shows a saved value is redrawn with the new one.
 */
function softRender() {
  const doc = globalThis.document;
  if (doc && [...doc.querySelectorAll('main textarea, main input:not([type=radio]):not([type=checkbox]):not([type=file])')]
    .some(e => e.value !== e.defaultValue)) return;
  render();
}
const coinsChannel = globalThis.BroadcastChannel ? new BroadcastChannel('qproof-coins') : null;
// another window left (erased Q-Proof): lock here too, so this window cannot write the old list back
if (coinsChannel) coinsChannel.onmessage = e => (e.data === 'leave' ? lock() : e.data === 'settings' ? pullSettings() : e.data === S.settings.network && pullCoins());
/** Another window saved settings: take its lookup choice, servers and Q-day at once. A change to any of them starts
 *  a new session here, so nothing still running goes on under the old choice. */
async function pullSettings() {
  let disk = null;
  try { disk = await store.get('settings'); } catch { return; }
  if (!disk || typeof disk !== 'object') return;
  if (S.settings.identity && !disk.identity) { lock(); return; }
  const keys = ['lookup', 'servers', 'qday', 'saved', 'lastTip'];
  // compared as the app reads them (a setting never saved means its default), so a fresh window whose stored record
  // lacks a setting doesn't count that as a change and start a new session each time it looks
  const as = { lookup: v => v || 'public', servers: v => (v && typeof v === 'object' ? v : {}), qday: v => v ?? null };
  const changed = ['lookup', 'servers', 'qday'].some(k => !sameJSON(as[k](disk[k]), as[k](S.settings[k])));
  S.settings = { ...S.settings, ...Object.fromEntries(keys.filter(k => k in disk).map(k => [k, disk[k]])) };
  settingsRead({ ...settingsBase, ...Object.fromEntries(keys.filter(k => k in disk).map(k => [k, disk[k]])) });
  if (changed) { S.epoch++; S.coins = seen(S.coins); }
  if (typeof render === 'function' && S.seedHex) softRender();
}
if (globalThis.chrome?.storage?.onChanged) chrome.storage.onChanged.addListener(ch => { if (Object.keys(ch).some(k => k.startsWith('coins-'))) pullCoins(); });

/** Removes a coin; the removal is kept so another window's older copy cannot bring it back. */
async function removeCoin(id) {
  const c = S.coins.find(x => x.id === id);
  if (!c || c.receipt) return;   // a signed coin is never removed from here
  S.removed = { ...S.removed, [id]: { t: now(), ct: c.ct || 0 } };
  S.coins = S.coins.filter(x => x.id !== id);
  await saveCoins();
}

/**
 * What the screens may say about a coin: mark is one of none, unconfirmed, pending, checking, notChecked,
 * unchecked, verified, spent. Every coin status on every screen comes from here, and each mark claims only what
 * is true (proved in proofs/AppRules.lean, Part D):
 *   checking    a check is running now (a refresh pass, with coin lookups on) on a timestamped receipt;
 *   notChecked  timestamped, lookups on, but no check is running (e.g. the chain couldn't be reached);
 *   unchecked   timestamped, and coin lookups are off, so it can't be checked;
 *   unconfirmed only when lookups are on (with them off, nothing says whether the funding confirmed).
 * ctx is what this window is doing: the lookup choice, and whether a refresh pass is running.
 */
function coinStatus(c, ctx = { lookup: S.settings.lookup || 'public', refreshing: !!S.refreshing }) {
  const anchoredAt = c.stamp?.heights?.length ? Math.min(...c.stamp.heights) : null;
  const h = c.checkedHeight ?? anchoredAt;
  if (c.spentBy) return { mark: 'spent', height: h };
  // with "don't look up" nothing says whether the funding is confirmed, so the coin can be protected as it is
  if (!c.receipt) return { mark: c.fundingHeight == null && ctx.lookup !== 'none' ? 'unconfirmed' : 'none' };
  if (c.anchorCheck === 'confirmed' && h != null) return { mark: 'verified', height: h };
  // with lookups off the check against the chain can't run, so say so instead of "checking"
  if (anchoredAt != null) return { mark: ctx.lookup === 'none' ? 'unchecked' : ctx.refreshing ? 'checking' : 'notChecked', height: anchoredAt };
  return { mark: 'pending' };
}

// ------------------------------------------------------------------ chain (Esplora)

const MAX_SERVER_REPLY = 9 << 20;   // a raw transaction can approach 4 MB, 8 MB as hex
async function readCapped(res, max) {
  const len = parseInt(res.headers.get('content-length') || '0', 10);
  if (len > max) throw new Error(t('err.tooBig'));
  if (!res.body?.getReader) { const tx = await res.text(); if (tx.length > max) throw new Error(t('err.tooBig')); return tx; }
  const reader = res.body.getReader(), parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) { try { reader.cancel(); } catch { } throw new Error(t('err.tooBig')); }
    parts.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return new TextDecoder().decode(all);
}

class Chain {
  constructor(base, network, epoch = S.epoch, mode = S.settings.lookup || 'public') {
    this.base = base.replace(/\/+$/, ''); this.network = network;
    this.epoch = epoch; this.mode = mode;   // a request is made only under these; requests a chain makes keep them
  }

  async get(path) {
    if (S.epoch !== this.epoch || (S.settings.lookup || 'public') !== this.mode || !allowedServer(this.base, this.network)) throw new Error(t('err.cancelled'));
    let res;
    // no redirects: a server can't send a request (with its addresses and transactions) on to another server
    try { res = await fetch(this.base + '/' + path, { cache: 'no-store', redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(15000) }); }
    catch { throw new Error(t('err.noServer')); }
    if (res.status === 404 || res.status === 400) throw new Error(t('err.unknownTx'));
    if (res.status !== 200) throw new Error(t('err.serverStatus', { status: res.status }));
    return (await readCapped(res, MAX_SERVER_REPLY)).trim();
  }
  async json(path) { return JSON.parse(await this.get(path)); }
  txHex(txid) { return this.get(`tx/${txid}/hex`); }
  async tipHeight() { const s = await this.get('blocks/tip/height'); if (!/^\d{1,8}$/.test(s)) throw new Error(t('err.badReply')); return parseInt(s, 10); }
  async status(txid) {
    const o = await this.json(`tx/${txid}/status`);
    if (typeof o?.confirmed !== 'boolean') throw new Error(t('err.badReply'));
    if (o.confirmed && !(Number.isInteger(o.block_height) && o.block_height >= 0)) throw new Error(t('err.badReply'));
    return { confirmed: o.confirmed, height: o.confirmed ? o.block_height : null };
  }
  async outspend(txid, vout) { const o = await this.json(`tx/${txid}/outspend/${vout}`); return { spent: typeof o.spent === 'boolean' ? o.spent : null, txid: o.txid ?? null }; }
  async utxos(address) { return (await this.json(`address/${address}/utxo`)).map(u => ({ txid: u.txid, vout: u.vout, confirmed: !!u.status?.confirmed, height: u.status?.block_height ?? null })); }
  /** true if any transaction spends from the address; null when the history is too long to read here. */
  async addressExposed(address) {
    const spends = txs => txs.some(t => (t.vin || []).some(i => i.prevout?.scriptpubkey_address === address));
    let txs = await this.json(`address/${address}/txs`);
    if (!Array.isArray(txs)) return null;
    if (spends(txs)) return true;
    let chainTxs = txs.filter(t => t.status?.confirmed);
    for (let page = 0; page < 20; page++) {
      if (chainTxs.length < 25) return false;   // Esplora pages hold 25 confirmed transactions
      const last = chainTxs[chainTxs.length - 1].txid;
      if (!/^[0-9a-f]{64}$/.test(last || '')) return null;
      chainTxs = await this.json(`address/${address}/txs/chain/${last}`);
      if (!Array.isArray(chainTxs)) return null;
      if (spends(chainTxs)) return true;
    }
    return null;
  }
  async merkleRoot(height) {
    const hash = await this.get(`block-height/${height}`);
    const header = await this.get(`block/${hash}/header`);
    if (header.length !== 160) throw new Error(t('err.badHeader'));
    return header.substring(72, 136);
  }

  /** Headers first..last from Esplora's block JSON, ten per request, made into hex by the engine. */
  async fetchHeaders(first, last) {
    const out = [];
    let next = first;
    while (next <= last) {
      const top = Math.min(next + 9, last);
      const blocks = (await this.json(`blocks/${top}`)).filter(b => b.height >= next && b.height <= top).sort((a, b) => a.height - b.height);
      if (!blocks.length || blocks[0].height !== next) throw new Error(t('err.skipped'));
      out.push(...Engine.call('headersFromBlocks', { blocks }));
      next += blocks.length;
    }
    return out;
  }

  /** The held headers up to a point this server still agrees with, then its own; and its tip, when complete. */
  async offer(held, base) {
    const serverTip = await this.tipHeight();
    if (serverTip <= base || serverTip - base > 400000) return { offered: [], tip: null };
    for (const back of [144, 2016, Infinity]) {
      const keep = back === Infinity ? 0 : Math.max(0, held.length - back);
      const target = Math.min(serverTip, base + held.length + 5000);
      const offered = held.slice(0, keep).concat(await this.fetchHeaders(base + keep + 1, target));
      let valid = true;
      try { Engine.call('validateHeaders', { headers: offered }); } catch { valid = false; }
      if (!valid) continue;
      if (offered.length <= keep || base + offered.length !== serverTip) return { offered, tip: null };
      let mine = null, theirs = null;
      try { mine = Engine.call('hashAt', { headers: offered, height: serverTip }).hash; } catch { }
      try { theirs = await this.get(`block-height/${serverTip}`); } catch { }
      return { offered, tip: mine && mine === theirs ? { height: serverTip, hash: theirs } : null };
    }
    return { offered: [], tip: null };
  }

  /**
   * Main network: headers above the engine's pinned checkpoint, kept in the browser (they are public). The chosen
   * server and two public ones are asked; the engine keeps the chain with the most proof of work, and the result is
   * used only if at least two servers verified the same tip on it. As in the phone apps.
   */
  async mainnetHeaders() {
    const key = this.epoch + '|' + (S.refreshPass || 0) + '|' + mainnetServers().join(',');   // agreed afresh each pass
    if (Chain.pass?.key === key) return Chain.pass.p;
    const p = this.syncHeaders().catch(async e => { await new Promise(r => setTimeout(r, 15000)); return this.syncHeaders(); });
    Chain.pass = { key, p };
    try { return await p; } catch (e) { if (Chain.pass?.p === p) Chain.pass = null; throw e; }
  }

  async syncHeaders() {
    const base = Engine.call('mainnetCheckpoint').height;
    const key = 'mainnet-headers-v1-' + base;
    let held = ((await store.get(key)) || '').split(',').filter(Boolean);
    try { Engine.call('validateHeaders', { headers: held }); } catch { held = []; }
    const own = mainnetServers().length === 1;
    const tips = [];
    for (const server of mainnetServers()) {
      let r = { offered: [], tip: null };
      try { r = await new Chain(server, 'mainnet', this.epoch, this.mode).offer(held, base); } catch { }
      if (!r.offered.length) continue;
      if (r.tip) tips.push(r.tip);
      held = Engine.call('selectHeaders', { held, offered: r.offered }).headers;
    }
    const head = base + held.length;
    const onChain = tips.map(t => {
      let mine = null;
      try { mine = Engine.call('hashAt', { headers: held, height: t.height }).hash; } catch { }
      return { ...t, ok: mine !== null && mine === t.hash };
    });
    const agree = onChain.length > 0 && onChain.every(t => t.ok);
    const atHead = onChain.filter(t => t.ok && t.height === head).length;
    if (!agree || atHead < (own ? 1 : 2)) {
      // headers that link up with valid proof of work are kept as progress, so a long catch-up moves on next time;
      // nothing is concluded from them until servers agree on the tip
      try { Engine.call('validateHeaders', { headers: held }); await store.set(key, held.join(',')); } catch { }
      throw new Error(t('err.disagree'));
    }
    await store.set(key, held.join(','));
    return held;
  }

  /** Main network, blocks before the checkpoint: each height's run of headers up to the next pinned block. */
  async historyRuns(heights) {
    const runs = [];
    const servers = mainnetServers();
    for (const height of [...heights].sort((a, b) => a - b)) {
      let range = null;
      try { range = Engine.call('historyRange', { height }).range; } catch { }
      if (!range || range.count <= 0) continue;
      const { start, count } = range, end = start + count;
      if (runs.some(r => r.start <= start && r.start + r.headers.length >= end)) continue;
      const key = 'mainnet-history-v1-' + (end - 1);
      const kept = await store.get(key);
      if (kept && kept.start <= start && kept.start + kept.headers.length === end && await linked(kept.headers)) { runs.push(kept); continue; }
      for (let i = 0; i < servers.length; i++) {
        let headers = null;
        try { headers = await new Chain(servers[i], 'mainnet', this.epoch, this.mode).fetchHeaders(start, end - 1); } catch { }
        if (!headers || headers.length !== count || !(await linked(headers))) continue;
        runs.push({ start, headers });
        let theirs = null;
        if (servers.length > 1) try { theirs = await new Chain(servers[(i + 1) % servers.length], 'mainnet', this.epoch, this.mode).get(`block-height/${end - 1}`); } catch { }
        if (theirs && theirs === await blockHash(headers[headers.length - 1])) await store.set(key, { start, headers });
        break;
      }
    }
    return runs.length ? runs : null;
  }

  /** Everything a check needs, fetched up front: transactions with Merkle branches, and the block roots. */
  async chainData(txids, heights, knownHex = {}) {
    const tip = await this.tipHeight();
    const wanted = new Set(this.network === 'mainnet' ? heights.filter(h => h <= tip) : []);
    const txs = {};
    for (const txid of new Set(txids)) {
      const hex = knownHex[txid] || await this.txHex(txid);
      let inclusion;
      if ((await this.status(txid)).confirmed) {
        const p = await this.json(`tx/${txid}/merkle-proof`);
        inclusion = { height: p.block_height, pos: p.pos, branch: p.merkle };
        wanted.add(inclusion.height);
      }
      txs[txid] = inclusion ? { hex, inclusion } : { hex };
    }
    const roots = {};
    for (const h of wanted) roots[String(h)] = await this.merkleRoot(h);
    const data = { network: this.network, tip, roots, txs, qday: S.settings.qday ?? null };
    const anchorServer = mainnetServers()[0];
    if (this.network !== 'mainnet' && heights.length && anchorServer) {
      // test networks: the stamp is anchored in main-network blocks (one server; the checks are for testing)
      const main = new Chain(anchorServer, 'mainnet', this.epoch, this.mode);
      const mainTip = await main.tipHeight();
      const aroots = {};
      for (const h of new Set(heights)) if (h <= mainTip) aroots[String(h)] = await main.merkleRoot(h);
      data.anchor = { tip: mainTip, roots: aroots };
    }
    if (this.network === 'mainnet') {
      data.headers = await this.mainnetHeaders();
      const hist = await this.historyRuns(new Set(Object.values(txs).flatMap(t => (t.inclusion ? [t.inclusion.height] : []))));
      if (hist) data.history = hist;
    }
    return data;
  }
}
Chain.pass = null;

async function sha256d(bytes) { return new Uint8Array(await crypto.subtle.digest('SHA-256', await crypto.subtle.digest('SHA-256', bytes))); }
async function blockHash(hex) { const h = hexBytes(hex); return h.length === 80 ? bytesHex((await sha256d(h)).reverse()) : null; }
async function linked(headers) {
  let prev = null;
  for (const hx of headers) {
    const h = hexBytes(hx);
    if (h.length !== 80) return false;
    if (prev && bytesHex(h.slice(4, 36)) !== bytesHex(prev)) return false;
    prev = await sha256d(h);
  }
  return true;
}
/**
 * Which servers may be asked, by the lookup choice: 'public' asks the chosen server and two public ones; 'own' asks
 * only the servers you entered; 'none' asks no block server at all (timestamp calendars see only a hash).
 */
const ownServer = n => (S.settings.servers[n] || '').trim();
function mainnetServers() {
  const mode = S.settings.lookup || 'public';
  if (mode === 'none') return [];
  if (mode === 'own') return ownServer('mainnet') ? [ownServer('mainnet')] : [];
  return [...new Set([serverFor('mainnet'), NETWORKS.mainnet.server, BLOCKSTREAM])];
}
/** Whether a request may go to this server now, under the current lookup choice: checked as each request is sent. */
function allowedServer(base, network) {
  const mode = S.settings.lookup || 'public';
  const b = String(base).replace(/\/+$/, '');
  if (mode === 'none') return false;
  if (mode === 'own') return b === ownServer(network).replace(/\/+$/, '');
  return network === 'mainnet' ? mainnetServers().map(x => x.replace(/\/+$/, '')).includes(b) : b === serverFor(network).replace(/\/+$/, '');
}
function chain() {
  const mode = S.settings.lookup || 'public';
  if (mode === 'none') throw new Error(t('err.lookupNone'));
  if (mode === 'own' && !ownServer(S.settings.network)) throw new Error(t('err.lookupOwn'));
  return new Chain(serverFor(S.settings.network), S.settings.network);
}

// ------------------------------------------------------------------ timestamps (OpenTimestamps calendars)

const CALENDARS = ['https://a.pool.opentimestamps.org', 'https://b.pool.opentimestamps.org', 'https://a.pool.eternitywall.com', 'https://ots.btc.catallaxy.com'];
const UPGRADE_CALENDARS = CALENDARS.concat(['https://alice.btc.calendar.opentimestamps.org', 'https://bob.btc.calendar.opentimestamps.org', 'https://finney.calendar.eternitywall.com', 'https://btc.calendar.catallaxy.com']);
const MAX_REPLY = 65536, MAX_PROOF = 65536, MAX_UPGRADES = 8;

async function otsHttp(url, body) {
  try {
    const res = await fetch(url, {
      method: body ? 'POST' : 'GET', body: body || undefined, redirect: 'error', cache: 'no-store',
      headers: { Accept: 'application/vnd.opentimestamps.v1' }, signal: AbortSignal.timeout(30000),
    });
    if (res.status !== 200 || !res.body) return null;
    const reader = res.body.getReader(), parts = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_REPLY) { reader.cancel(); return null; }   // stop reading at the cap
      parts.push(value);
    }
    const buf = new Uint8Array(size);
    let at = 0;
    for (const p of parts) { buf.set(p, at); at += p.length; }
    return bytesHex(buf);
  } catch { return null; }
}

async function stampStart(digest) {
  const nonceHex = randomHex(16);
  const submit = hexBytes(Engine.call('otsBegin', { digestHex: digest, nonceHex }).submitHex);
  const replies = (await Promise.all(CALENDARS.map(c => otsHttp(c + '/digest', submit)))).filter(Boolean).sort((a, b) => a.length - b.length);
  let proof = null;
  for (const replyHex of replies) {
    try { const p = Engine.call('otsAddReply', { proof, digestHex: digest, nonceHex, replyHex }); if (b64len(p) <= MAX_PROOF) proof = p; } catch { }
  }
  if (!proof) throw new Error(t('err.noCalendar'));
  return { nonceHex, proof, calendarsAnswered: replies.length, heights: [] };
}

async function stampUpgrade(state) {
  let proof = state.proof;
  if (!proof) return state;
  let pending;
  try { pending = Engine.call('otsPending', { proof }); } catch { return state; }
  const seen = new Set();
  const asks = pending.filter(p => UPGRADE_CALENDARS.includes(p.uri.replace(/\/+$/, '')))
    .filter(p => { const k = p.uri.replace(/\/+$/, '') + '/' + p.msgHex; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort(() => Math.random() - 0.5).slice(0, MAX_UPGRADES);
  for (const p of asks) {
    const replyHex = await otsHttp(p.uri.replace(/\/+$/, '') + '/timestamp/' + p.msgHex);
    if (!replyHex) continue;
    try { const u = Engine.call('otsUpgrade', { proof, msgHex: p.msgHex, replyHex }); if (u.changed && b64len(u.proof) <= MAX_PROOF) proof = u.proof; } catch { }
  }
  let heights = state.heights;
  try { heights = Engine.call('otsHeights', { proof }); } catch { }
  return { ...state, proof, heights };
}

function anchored(c) {
  if (!c.receipt) return null;
  if (!c.stamp?.proof) return c.receipt;
  const h = c.stamp.heights?.length ? Math.min(...c.stamp.heights) : undefined;
  return Engine.call('attachAnchor', { receipt: c.receipt, proof: c.stamp.proof, ...(h ? { height: h } : {}) });
}
const othersFor = (txid, vout, except) => S.coins.filter(c => c.txid === txid && c.vout === vout && c.id !== except).map(anchored).filter(Boolean);

// ------------------------------------------------------------------ actions

async function unlock(words) {
  const epoch = S.epoch;   // a lock (or anything else that starts a new session) while unlocking cancels it
  const seedHex = Engine.call('wordsToSeed', { words });
  const id = Engine.call('identity', { seedHex });
  if (S.settings.identity && S.settings.identity.public_key !== id.public_key) {
    throw new Error(t('err.otherKey'));
  }
  // every step is done on local values; the session is published in one step only after all succeed,
  // so a failure anywhere leaves the app exactly as it was (AppRules.lean B2)
  const coinsKey = await coinsKeyFrom(seedHex);
  const network = S.settings.network;
  const sealed = await store.get('coins-' + network);
  let list, unreadable = false;
  try { list = openList(coinsKey, network, sealed); } catch { list = { coins: [], removed: {} }; unreadable = true; }
  if (S.epoch !== epoch || S.settings.network !== network) throw new Error(t('err.cancelled'));
  if (!S.settings.identity) {
    // two blank windows: the first key written wins, and the other window is told this is another key
    if (!navigator.locks?.request) throw new Error(t('err.noLocks'));
    const next = await navigator.locks.request('qproof-settings', async () => {
      const disk = await store.get('settings');
      if (disk?.identity && disk.identity.public_key !== id.public_key) throw new Error(t('err.otherKey'));
      const n = { ...S.settings, ...(disk && typeof disk === 'object' ? disk : {}), network: S.settings.network, identity: id };
      if (S.epoch !== epoch) throw new Error(t('err.cancelled'));
      await store.set('settings', n);   // memory changes only once this is written
      return n;
    });
    if (S.epoch !== epoch) throw new Error(t('err.cancelled'));
    S.settings = next;
    settingsRead(next);
  }
  observe(list);
  S.epoch++;
  Object.assign(S, { coinsKey, coins: asOpened(list.coins), removed: list.removed, coinsUnreadable: unreadable, seedHex });
  try { checkInvariants(); } catch (e) { lock(); throw e; }
}

function lock() { S.epoch++; sessionChecks.clear(); S.seedHex = null; S.coinsKey = null; S.coins = []; S.removed = {}; S.mine = {}; checkInvariants(); screen = null; render(); }

async function lookUp(raw) {
  let input = raw.trim();
  if (input.toLowerCase().startsWith('bitcoin:')) input = input.slice(8);
  input = input.split('?')[0];
  let only = null;
  const m = input.match(/^(.*):(\d+)$/);
  if (m) { input = m[1]; only = parseInt(m[2], 10); }
  const mode = S.settings.lookup || 'public';
  if (/^(01000000|02000000)[0-9a-fA-F]{100,}$/.test(input)) {
    // a raw transaction pasted by hand: nothing is asked of any server
    const hex = input.toLowerCase();
    const info = Engine.call('inspectTx', { txHex: hex, network: S.settings.network });
    return info.outputs.filter(o => o.value_sats > 0 && (only === null || o.vout === only))
      .map(out => ({ txid: info.txid, out, hex, height: null, already: S.coins.some(c => c.txid === info.txid && c.vout === out.vout) }));
  }
  const ch = chain();
  const found = [];
  const add = (txid, out, hex, height) => found.push({ txid, out, hex, height, already: S.coins.some(c => c.txid === txid && c.vout === out.vout) });
  if (/^[0-9a-fA-F]{64}$/.test(input)) {
    const txid = input.toLowerCase();
    const hex = await ch.txHex(txid);
    const info = Engine.call('inspectTx', { txHex: hex, network: S.settings.network });
    if (info.txid !== txid) throw new Error(t('err.otherTx'));
    const st = await ch.status(txid);
    for (const out of info.outputs) if (out.value_sats > 0 && (only === null || out.vout === only)) add(txid, out, hex, st.confirmed ? st.height : null);
    return found;
  }
  const lower = input.toLowerCase();
  const address = lower.startsWith('bc1') || lower.startsWith('tb1') ? lower : input;
  const n = net();
  if (!n.prefixes.some(p => address.startsWith(p))) {
    const isMain = ['bc1', '1', '3'].some(p => address.startsWith(p));
    const isTest = ['tb1', 'm', 'n', '2'].some(p => address.startsWith(p));
    if ((isMain && n.test) || (isTest && !n.test)) throw new Error(t('err.wrongNet', { kind: t(isTest ? 'err.kindTest' : 'err.kindMain'), net: n.title }));
    if (address.startsWith(n.test ? 'tb1p' : 'bc1p')) throw new Error(t('err.taproot', { prefixes: n.label }));
    throw new Error(t('err.pasteWhat', { prefixes: n.label }));
  }
  const unspent = await ch.utxos(address);
  const byTx = {};
  for (const u of unspent) (byTx[u.txid] = byTx[u.txid] || []).push(u);
  for (const [txid, outs] of Object.entries(byTx)) {
    const hex = await ch.txHex(txid);
    const info = Engine.call('inspectTx', { txHex: hex, network: S.settings.network });
    if (info.txid !== txid) throw new Error(t('err.otherTx'));
    const vouts = new Set(outs.map(o => o.vout));
    for (const out of info.outputs) if (vouts.has(out.vout) && out.address === address) add(txid, out, hex, outs[0].confirmed ? outs[0].height : null);
  }
  if (!found.length) throw new Error(t('err.noUnspent', { net: n.title }));
  return found;
}

const canCommit = out => ['p2wpkh', 'p2pkh', 'p2sh'].includes(out.kind);
const kindReason = k => t(k === 'p2tr' ? 'kind.taproot' : k === 'p2wsh' ? 'kind.script' : 'kind.other');

async function addCoin(c) {
  const epoch = S.epoch;
  let exposed = null;   // unknown until a server answers
  if ((S.settings.lookup || 'public') !== 'none') try { exposed = await chain().addressExposed(c.out.address); } catch { }
  if (S.epoch !== epoch || !S.seedHex) throw new Error(t('err.cancelled'));
  const coin = { id: `${c.txid}:${c.out.vout}`, txid: c.txid, vout: c.out.vout, address: c.out.address, valueSats: c.out.value_sats, txHex: c.hex, fundingHeight: c.height, exposed, at: now() };
  S.coins = [coin, ...S.coins.filter(x => x.id !== coin.id)];
  await saveCoins();
  return coin;
}

async function finishCoin(coin, prepared, signature) {
  const epoch = S.epoch;
  if (!S.seedHex) throw new Error(t('err.cancelled'));
  const done = Engine.call('finish', { prepared, signature: signature.trim(), seedHex: S.seedHex });
  upd(c => c.id === coin.id && !c.receipt, 'ct', c => ({ ...c, receipt: done.receipt, digest: done.digest }));
  const written = await saveCoins();
  // "saved" is said only if the list just written holds a signature for this coin (this one, or one made in
  // another window first, which binds the coin to the same shadow key)
  const kept = written.coins.find(c => c.id === coin.id);
  if (!kept?.receipt || !kept.digest) throw new Error(t('err.notSaved'));
  // another window protected this coin at the same moment and its receipt was kept: say so instead of "saved"
  if (kept.digest !== done.digest) throw new Error(t('err.signedElsewhere'));
  S.mine[coin.id] = done.digest;   // a later save from another window can still replace it; the last screens check
  // locked (or switched) while saving: the receipt is kept, but this screen goes no further
  if (S.epoch !== epoch || !S.seedHex) throw new Error(t('err.cancelled'));
  stamp(coin.id).catch(() => { });
}

async function stamp(id) {
  const digest = S.coins.find(c => c.id === id)?.digest;
  if (!digest) return;
  const epoch = S.epoch;
  const state = await stampStart(digest);
  if (S.epoch !== epoch) return;
  upd(c => c.id === id && c.digest === digest && !c.stamp, 'pt', c => ({ ...c, stamp: { ...state, startedAt: Date.now(), tries: 1 } }));
  await saveCoins();
  render();
}

/** Checks one timestamp proof of a coin's commitment against the chain. Returns the engine's view and the
 *  height of the anchor chain's tip used (always Bitcoin's main chain: agreed headers on mainnet, the main
 *  server's tip for test networks). Changes nothing. */
async function checkProof(coin, stampState) {
  const heights = stampState?.heights || [];
  if (!heights.length) return { outcome: 'noHeights' };
  const c = { ...coin, stamp: stampState };
  try {
    const data = await chain().chainData([coin.txid], heights, { [coin.txid]: coin.txHex });
    const view = await Engine.callAsync('checkReceipt', { receipt: anchored(c), txHex: coin.txHex, chain: data, known: othersFor(coin.txid, coin.vout, coin.id) });
    const anchorTip = S.settings.network === 'mainnet' ? (data.headers ? Engine.call('mainnetCheckpoint').height + data.headers.length : null) : data.anchor?.tip ?? null;
    if (!view.ok) return { outcome: 'rejected', view, anchorTip };
    return { outcome: view.anchor === 'confirmed' ? 'confirmed' : 'notConfirmed', view, anchorTip };
  } catch { return { outcome: 'error' }; }
}

/** Checks a coin's timestamp. The verdict, success or failure, applies only to the same commitment and
 *  timestamp proof that were checked, in the same session (AppCoin.tla CheckOK and CheckFail); a "confirmed"
 *  is also noted as made in this session, the only place it counts (seen()). */
async function checkCoin(coin) {
  const epoch = S.epoch;
  const same = c => c.id === coin.id && c.digest === coin.digest && c.stamp?.proof === coin.stamp?.proof;
  const withdraw = () => { if (S.epoch === epoch) upd(c => same(c) && c.anchorCheck === 'confirmed', 'pt', c => ({ ...c, anchorCheck: 'unchecked' })); };
  const r = await checkProof(coin, coin.stamp);
  if (S.epoch !== epoch) return { outcome: 'stale' };
  if (r.outcome === 'confirmed' || r.outcome === 'notConfirmed') {
    if (r.outcome === 'confirmed') sessionChecks.set(checkKey(coin), epoch); else sessionChecks.delete(checkKey(coin));
    upd(c => same(c) && JSON.stringify(c.receipt) === JSON.stringify(coin.receipt), 'pt',
      c => ({ ...c, anchorCheck: r.view.anchor, checkedHeight: r.view.anchor_height ?? null, reason: r.view.anchor_reason ?? null }));
  } else { sessionChecks.delete(checkKey(coin)); withdraw(); }
  return r;
}

/**
 * Stamping again. A timestamp is asked for again when the chain has not confirmed it: six blocks after the
 * block a calendar named (a reorganization, or a calendar that never committed it), or twelve hours after it
 * was sent if no calendar has named a block. Only an answer from the chain counts: a server error or an
 * invalid receipt never triggers it. Earlier proofs are kept, flat, and checked on every pass; if one of them
 * confirms (its block came back), it becomes the coin's proof again. At most three requests per commitment,
 * at least an hour apart, recorded before each request so a failed one still counts.
 */
const RESTAMP_BLOCKS = 6, RESTAMP_HOURS = 12, RESTAMP_MAX = 3, RESTAMP_GAP_MS = 3600e3, EARLIER_MAX = 3;
const flat = st => { const { earlier, ...rest } = st || {}; return rest; };
function needsNewStamp(c, r) {
  if (!c.stamp || c.anchorCheck === 'confirmed' || !r) return false;
  if ((c.stamp.tries || 1) >= RESTAMP_MAX) return false;
  if (c.stamp.retryAt && Date.now() < c.stamp.retryAt) return false;
  const heights = c.stamp.heights || [];
  if (heights.length) return r.outcome === 'notConfirmed' && r.anchorTip != null && r.anchorTip >= Math.min(...heights) + RESTAMP_BLOCKS;
  return r.outcome === 'noHeights' && c.stamp.startedAt != null && Date.now() - c.stamp.startedAt > RESTAMP_HOURS * 3600e3;
}

/**
 * Refresh pass. Funding and spent status are asked again on every pass, so a wrong answer from one server
 * (or a reorganized block) is replaced by the next answer rather than kept for good. Each write-back changes
 * only what this pass learned, and the pass stops if the session changed (lock, unlock, network) while it waited.
 */
async function refresh(again = 0) {
  if (S.refreshing === S.epoch || !S.seedHex || S.coinsUnreadable) return;
  const epoch = S.epoch;
  const live = () => S.epoch === epoch;
  S.refreshing = epoch; S.refreshPass = (S.refreshPass || 0) + 1; render();   // a pass belongs to one session; a new session can start its own
  await pullSettings();   // another window may have changed the lookup choice without a message reaching here
  // the settings just read started a new session (as on first opening a window): run the pass in that session at once,
  // rather than leave coins "not checked yet" until the next Refresh
  if (!live()) { if (S.refreshing === epoch) S.refreshing = false; return again < 2 ? refresh(again + 1) : undefined; }
  try {
    // with "don't look up", no block server is asked: timestamps are still requested and upgraded (calendars see a hash)
    const ch = (S.settings.lookup || 'public') === 'none' ? null : chain();
    let tip = null;
    if (ch) try { tip = await ch.tipHeight(); } catch { }
    if (!live()) return;
    S.tip = tip;

    for (const c0 of [...S.coins]) {
      if (!live()) return;
      let funding, spent;
      if (ch) try { const st = await ch.status(c0.txid); funding = st.confirmed ? st.height : null; } catch { }
      if (ch && c0.receipt) {
        try {
          const o = await ch.outspend(c0.txid, c0.vout);
          // "spent" without a well-formed spending txid is an unclear answer, kept as unknown (no change)
          spent = o.spent === false ? null : o.spent === true && /^[0-9a-f]{64}$/.test(o.txid || '') ? o.txid : undefined;
        } catch { }
      }
      if (!live()) return;
      upd(x => x.id === c0.id, 'ht', x => {
        const fh = funding === undefined ? x.fundingHeight : funding;
        const sb = spent === undefined ? x.spentBy : (spent || undefined);
        return fh === x.fundingHeight && sb === x.spentBy ? x : { ...x, fundingHeight: fh, spentBy: sb };
      });
      const c = S.coins.find(x => x.id === c0.id);
      if (!c) continue;
      if (c.receipt && !c.stamp) { try { await stamp(c.id); } catch { } if (!live()) return; }
      else if (c.stamp && !c.stamp.heights?.length) {
        const next = await stampUpgrade(c.stamp);
        if (!live()) return;
        upd(x => x.id === c.id && x.digest === c.digest && x.stamp?.proof === c.stamp.proof, 'pt', x => ({ ...x, stamp: { ...x.stamp, ...next, earlier: x.stamp.earlier } }));
      }
      // a timestamp from before start times were kept is dated from now, so it can still be asked for again
      upd(x => x.id === c.id && x.stamp && x.stamp.startedAt == null, 'pt', x => ({ ...x, stamp: { ...x.stamp, startedAt: Date.now() } }));
      const cur = S.coins.find(x => x.id === c.id);
      if (!cur?.receipt || !ch) { softRender(); continue; }
      const r = await checkCoin(cur);
      if (!live()) return;
      const after = S.coins.find(x => x.id === c.id);
      if (after && r.outcome !== 'confirmed' && after.stamp?.earlier?.length) {
        // an earlier proof whose block came back takes over again
        for (const e of after.stamp.earlier) {
          const up = e.heights?.length ? e : await stampUpgrade(e);
          if (!live()) return;
          const re = await checkProof(after, up);
          if (!live()) return;
          if (re.outcome !== 'confirmed') continue;
          const back = { ...after, stamp: up };
          sessionChecks.set(checkKey(back), epoch);
          upd(x => x.id === after.id && x.digest === after.digest && x.stamp?.proof === after.stamp.proof && x.anchorCheck !== 'confirmed', 'pt', x => ({
            ...x, anchorCheck: 'confirmed', checkedHeight: re.view.anchor_height ?? null, reason: null,
            stamp: { ...flat(up), tries: x.stamp.tries, earlier: [...x.stamp.earlier.filter(y => y.proof !== e.proof), flat(x.stamp)].slice(-EARLIER_MAX) },
          }));
          break;
        }
      }
      const now2 = S.coins.find(x => x.id === c.id);
      if (now2 && needsNewStamp(now2, r)) {
        // record the attempt first, so a request that fails still counts and is not repeated at once
        const guard = x => x.id === now2.id && x.digest === now2.digest && x.stamp?.proof === now2.stamp.proof && x.anchorCheck !== 'confirmed';
        upd(guard, 'pt', x => ({ ...x, stamp: { ...x.stamp, tries: (x.stamp.tries || 1) + 1, retryAt: Date.now() + RESTAMP_GAP_MS } }));
        try { await saveCoins(); } catch { return; }
        try {
          const state = await stampStart(now2.digest);
          if (!live()) return;
          upd(x => guard(x) && sessionChecks.get(checkKey(x)) !== epoch, 'pt', x => ({
            ...x, anchorCheck: null, checkedHeight: null, reason: null,
            stamp: { ...state, startedAt: Date.now(), tries: x.stamp.tries, retryAt: x.stamp.retryAt, earlier: [...(x.stamp.earlier || []), flat(x.stamp)].slice(-EARLIER_MAX) },
          }));
        } catch { }
      }
      softRender();
    }
    if (live() && S.seedHex) await saveCoins();
    // "last checked" means a pass that went all the way through with this block as the tip
    if (live() && tip != null) { S.settings.lastTip = { ...(S.settings.lastTip || {}), [S.settings.network]: tip }; saveSettings().catch(() => { }); }
  } catch (e) { if (live()) flash(e.message, 'err'); }
  finally { if (S.refreshing === epoch) S.refreshing = false; if (live()) { S.refreshedOnce = true; render(); } }
}

/** The receipts file: every coin record of this network, sealed under a key from the backup words (the wallet
 *  app's backup format), so the file is useless without the words and the words alone can't bring receipts back. */
function receiptsFile() {
  const signed = S.coins.filter(c => c.receipt);
  const text = Engine.call('backupSeal', {
    seedHex: S.seedHex, network: S.settings.network, createdAt: issuedNow(), nonceHex: randomHex(24),
    items: { 'qproof-coins': JSON.stringify(signed) },
  });
  if (text.length > MAX_RECEIPTS_FILE) throw new Error(t('err.tooBig'));   // never offer a file restore would refuse
  return { text, count: signed.length, digests: signed.map(c => c.digest), network: S.settings.network, key: S.settings.identity?.public_key, epoch: S.epoch };
}
/** Notes which receipts are in a saved file, so Home can remind the person while new ones aren't. */
/**
 * What may be said after an action, checked against what is actually stored, read back after the save.
 * A success message is shown only through confirmThen (ui.js), which shows it only if its claim here holds;
 * otherwise it says the save couldn't be confirmed (proofs/claims_test.mjs holds the screens to this).
 */
async function storedSettings() { try { const d = await store.get('settings'); return d && typeof d === 'object' ? d : null; } catch { return null; } }
async function storedCoins(network = S.settings.network) {
  try { return openList(S.coinsKey, network, await store.get('coins-' + network)).coins; } catch { return null; }
}
const CLAIMS = {
  // "Saved." after Settings: the stored lookup choice, Q-day and this network's server are the ones just saved
  'settings.saved': async ({ lookup, qday, server, network }) => {
    const d = await storedSettings();
    return !!d && (d.lookup || 'public') === lookup && (d.qday ?? null) === qday && ((d.servers || {})[network] || '') === server;
  },
  // "Saved. Q-Proof finds your coins this way from now on.": the stored choice is this one
  'lookup.applied': async ({ lookup }) => ((await storedSettings())?.lookup || 'public') === lookup,
  // "Receipts file saved": every receipt in the file is recorded as saved
  'receipts.saved': async ({ digests, network }) => {
    const s = new Set((await storedSettings())?.saved?.[network] || []);
    return Array.isArray(digests) && digests.every(x => s.has(x));
  },
  // "Coin added": the stored coin list holds it
  'add.added': async ({ id }) => !!(await storedCoins())?.some(c => c.id === id),
  // "Your Q-Proof backup is ready.": the stored key is this one
  'check.ready': async ({ key }) => !!key && (await storedSettings())?.identity?.public_key === key,
  // the counts after opening a receipts file add up to the records in it
  'receipts.imported3': async r => [r.added, r.present, r.rejected, r.total].every(Number.isInteger) && r.added + r.present + r.rejected === r.total,
};
CLAIMS['receipts.saved1'] = CLAIMS['receipts.savedN'] = CLAIMS['receipts.saved'];

async function markReceiptsSaved(digests, network = S.settings.network) {
  const net0 = network;
  const had = (S.settings.saved || {})[net0] || [];
  S.settings.saved = { ...(S.settings.saved || {}), [net0]: [...new Set([...had, ...digests])] };
  await saveSettings();
}
const unsavedReceipts = () => {
  const saved = new Set((S.settings.saved || {})[S.settings.network] || []);
  return S.coins.filter(c => c.receipt && !saved.has(c.digest)).length;
};
const MAX_RECEIPTS_FILE = 16 << 20;
/** stampDigest (core/src/hash.ts): a 64-byte fingerprint is stamped as SHA-256 of its bytes; a 32-byte one as itself. */
async function stampDigestOf(fp) {
  if (/^[0-9a-f]{64}$/.test(fp)) return fp;
  if (/^[0-9a-f]{128}$/.test(fp)) return bytesHex(new Uint8Array(await crypto.subtle.digest('SHA-256', hexBytes(fp))));
  throw new Error('bad fingerprint');
}
/**
 * One record from a receipts file, rebuilt from what checks out and nothing else: the receipt must be this person's
 * (their key, this network), its id, transaction and output must be the ones it names, its digest must be the receipt's,
 * and any timestamp must be for that digest. Merge times and earlier check results are not taken from the file.
 */
async function importedRecord(c, myKey) {
  if (!c || typeof c !== 'object' || !c.receipt || typeof c.receipt !== 'object') return null;
  const r = c.receipt, cl = r.claim;
  if (!cl || typeof cl !== 'object' || cl.network !== S.settings.network || cl.qproof_key !== myKey) return null;
  if (typeof cl.txid !== 'string' || !/^[0-9a-f]{64}$/.test(cl.txid) || !Number.isInteger(cl.vout) || cl.vout < 0) return null;
  const id = `${cl.txid}:${cl.vout}`;
  if (c.id !== id) return null;
  const receipt = { claim: cl, bitcoin_signature: r.bitcoin_signature, qproof_signature: r.qproof_signature };
  let digest;
  try { digest = await stampDigestOf(Engine.call('receiptDigest', { receipt })); } catch { return null; }
  if (c.digest !== digest) return null;
  if (typeof c.txHex !== 'string' || c.txHex.length > MAX_SERVER_REPLY || !/^[0-9a-fA-F]+$/.test(c.txHex)) return null;
  let info;
  try { info = Engine.call('inspectTx', { txHex: c.txHex, network: S.settings.network }); } catch { return null; }
  const out = info.txid === cl.txid ? info.outputs.find(o => o.vout === cl.vout) : null;
  if (!out || out.address !== cl.address || out.value_sats !== cl.value_sats) return null;
  // both signatures: the wallet's over the line, and the shadow key's over the claim
  let sig;
  try { sig = Engine.call('verifyReceipt', { receipt, txHex: c.txHex.toLowerCase(), network: S.settings.network }); } catch { return null; }
  if (!sig?.ok) return null;
  const rec = {
    id, txid: cl.txid, vout: cl.vout, address: cl.address, valueSats: cl.value_sats, txHex: c.txHex.toLowerCase(),
    fundingHeight: Number.isInteger(c.fundingHeight) ? c.fundingHeight : null, exposed: typeof c.exposed === 'boolean' ? c.exposed : null,
    // a coin the file says was spent stays shown as spent until a server says otherwise (never the reverse)
    ...(typeof c.spentBy === 'string' && /^[0-9a-f]{64}$/.test(c.spentBy) ? { spentBy: c.spentBy } : {}),
    receipt, digest, at: now(),
  };
  if (c.stamp?.proof) {
    if (typeof c.stamp.proof !== 'string' || b64len(c.stamp.proof) > MAX_PROOF) return null;
    try { Engine.call('attachAnchor', { receipt, proof: c.stamp.proof }); } catch { return null; }   // a timestamp for this receipt only
    let heights = [];
    try { heights = Engine.call('otsHeights', { proof: c.stamp.proof }); } catch { }
    rec.stamp = { proof: c.stamp.proof, heights, startedAt: Date.now() };
  }
  return rec;
}
/** Brings receipts back from a receipts file. Counts what was added, what was already here and what was left out. */
async function importReceipts(text) {
  if (typeof text !== 'string' || text.length > MAX_RECEIPTS_FILE) throw new Error(t('err.tooBig'));
  const epoch = S.epoch;
  let items;
  try { items = Engine.call('backupOpen', { text, seedHex: S.seedHex, network: S.settings.network }); }
  catch (e) {
    // the engine's messages speak of a "backup"; here it is the receipts file
    const m = String(e?.message || '');
    const other = /backup is for (\w+)/.exec(m);
    throw new Error(other ? t('err.receiptsNetwork', { network: other[1] })
      : /different Q-Proof key|wrong key/.test(m) ? t('err.receiptsOtherKey') : t('err.notReceipts'));
  }
  let list;
  try { list = JSON.parse(items['qproof-coins'] || '[]'); } catch { list = null; }
  if (!Array.isArray(list)) throw new Error(t('err.notReceipts'));
  const myKey = Engine.call('identity', { seedHex: S.seedHex }).public_key;
  let present = 0, rejected = 0;
  const fresh = new Map(), inFile = [], conflicted = new Set();
  for (const c of list) {
    if (S.epoch !== epoch || !S.seedHex) throw new Error(t('err.cancelled'));   // locked mid-import: stop
    const rec = await importedRecord(c, myKey);
    if (!rec) { rejected++; continue; }
    inFile.push(rec.digest);
    const have = S.coins.find(x => x.id === rec.id);
    if (conflicted.has(rec.id)) { rejected++; continue; }
    if (fresh.has(rec.id) && fresh.get(rec.id).digest !== rec.digest) {
      // two different receipts for one coin in the file: neither is taken, whatever their order
      fresh.delete(rec.id); conflicted.add(rec.id); rejected += 2; continue;
    }
    if (fresh.has(rec.id) || (have?.receipt && have.digest === rec.digest)) { present++; continue; }
    if (have?.receipt) { rejected++; continue; }   // another receipt for a coin that already has one: keep this device's
    // the oldest possible change times: the file fills in a coin nobody here has signed, and any signed copy, in this
    // window or another, wins the merge over it
    fresh.set(rec.id, { ...rec, ct: 1, pt: 1, ht: 1 });
  }
  if (S.epoch !== epoch || !S.seedHex) throw new Error(t('err.cancelled'));
  let added = 0;
  if (fresh.size) {
    const before = S.coins;
    S.coins = [...fresh.values(), ...S.coins.filter(c => !fresh.has(c.id))];
    try { await saveCoins(); } catch (e) { if (S.coins !== before && S.epoch === epoch) S.coins = before; throw e; }
    if (S.epoch !== epoch) throw new Error(t('err.cancelled'));
    // a coin another window signed meanwhile keeps that window's receipt: count it as already here
    for (const rec of fresh.values()) {
      const now3 = S.coins.find(c => c.id === rec.id);
      if (now3?.digest === rec.digest) added++; else if (now3?.receipt) present++; else rejected++;
    }
  }
  // only the receipts that are in this file are known to be in a saved file
  await markReceiptsSaved(inFile);
  return { added, present, rejected, total: list.length };
}

async function verify(text) {
  text = text.trim();
  if (text.startsWith('QP1/')) text = Engine.call('fromQrParts', { parts: text.split(/\s+/).filter(Boolean) });
  let obj;
  try { obj = JSON.parse(text); } catch { throw new Error(t('err.notProof')); }
  const n = S.settings.network;
  const same = name => { if (name !== n) throw new Error(t('err.proofNet', { name: NETWORKS[name]?.title || name, net: NETWORKS[n].title })); };
  if (obj?.claim?.txid) {
    same(obj.claim.network);
    const heights = Engine.call('anchorHeights', { receipts: [obj] });
    const data = await chain().chainData([obj.claim.txid], heights);
    const hex = data.txs[obj.claim.txid]?.hex;
    if (!hex) throw new Error(t('err.noCoinTx'));
    const view = await Engine.callAsync('checkReceipt', { receipt: obj, txHex: hex, chain: data, known: othersFor(obj.claim.txid, obj.claim.vout) });
    return { kind: 'receipt', claim: obj.claim, view };
  }
  const transfer = obj?.link?.transfer;
  if (!transfer) throw new Error(t('err.notProof'));
  same(transfer.network);
  const outputs = transfer.outputs || [];
  const mine = outputs.find(o => o.recipient_key_id && o.recipient_key_id === S.settings.identity?.key_id && S.coins.some(c => c.id === `${transfer.txid}:${o.vout}`));
  const target = mine || outputs.find(o => o.recipient_key_id) || outputs[0];
  if (!target) throw new Error(t('err.noOutputs'));
  const receipts = (obj.predecessors || []).map(p => p?.receipt).filter(Boolean);
  const data = await chain().chainData(Engine.call('bundleTxids', { bundle: obj }), Engine.call('anchorHeights', { receipts }));
  const args = { bundle: obj, vout: target.vout, chain: data };
  if (mine) Object.assign(args, { recipientKeyId: S.settings.identity.key_id, txid: transfer.txid, owned: [`${transfer.txid}:${target.vout}`] });
  const check = await Engine.callAsync('checkBundle', args);
  return { kind: 'custody', txid: transfer.txid, vout: target.vout, toMe: !!mine, check };
}

