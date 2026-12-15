/**
 * End-to-end tests on the Q-Proof core's own fake chain (core/test/fixtures.ts): real receipts, real
 * shadow-key signatures, real OpenTimestamps proofs and Merkle branches. Only BTCPay and mail are stand-ins.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import * as bitcoin from 'bitcoinjs-lib';
import { custodyDigest, publicKeyOf, type Proof } from '../../core/src/index';
import { FakeChain, fund, makeReceipt, publishAndStamp, spend, seed, shadow, policy } from '../../core/test/fixtures';
import { checkGift, type CheckDeps } from '../src/check';
import { Store, type Gift } from '../src/store';
import { makeApp, bucketOf } from '../src/app';
import { loadConfig } from '../src/config';
import { oneLine } from '../src/mail';
import { parsePaymentId, webhookSignatureOk, type BtcpayLike } from '../src/btcpay';

const PAYEE = bitcoin.payments.p2wpkh({ pubkey: publicKeyOf(seed(100)) }).address!; // fixtures' spend() pays seed(100+k)
const DAVID_KEY = shadow(32).key_id;

/** A donor who committed a coin (receipt timestamped and buried), then gives part of it. */
async function donorGift(opts: { stamped?: boolean; mineAfter?: number } = {}) {
  const c = new FakeChain();
  const out = fund(c, 7, 50_000);
  c.mine(6);
  const receipt = opts.stamped === false ? makeReceipt(out, 31) : await publishAndStamp(c, makeReceipt(out, 31));
  if (opts.stamped === false) c.proofs.set('x', { type: 'B', receipt });
  const proofB: Proof = { type: 'B', receipt };
  const s = spend(c, [{ txid: out.txid, vout: 0, value: 50_000, qproof_sats: 50_000, proof: proofB }], [30_000, 19_000], 31, [DAVID_KEY, shadow(31).key_id]);
  if (opts.mineAfter !== 0) c.mine(opts.mineAfter ?? 6);
  const bundle = { link: s.link, predecessors: [proofB] };
  return { c, s, bundle };
}

const deps = (c: FakeChain, now = Date.now()): CheckDeps => ({ network: 'mainnet', source: () => c, policy: async () => policy(c.tip), giveUpAfterHours: 72, now: () => now });
const gift = (over: Partial<Gift>): Gift => ({ invoiceId: 'inv1', createdAt: new Date().toISOString(), email: null, note: null, payments: [], proof: null, proofAt: new Date().toISOString(), state: 'waiting', verdict: null, notified: false, checkedAt: null, ...over });

test('a gift with no proof is left alone', async () => {
  const { c } = await donorGift();
  assert.deepEqual(await checkGift(gift({ proof: null }), deps(c)), { state: 'none', verdict: null });
});

test('a committed coin given with its proof has standing', async () => {
  const { c, s, bundle } = await donorGift();
  const r = await checkGift(gift({ proof: JSON.stringify(bundle), payments: [{ txid: s.txid, vout: 0, value: '0.0003', destination: PAYEE }] }), deps(c));
  assert.equal(r.state, 'standing');
  assert.equal(r.verdict?.verdict, 'standing');
  assert.equal(r.verdict?.standing_sats, 30_000);
});

test('it waits for six confirmations, then has standing', async () => {
  const { c, s, bundle } = await donorGift({ mineAfter: 0 });
  const g = gift({ proof: JSON.stringify(bundle), payments: [{ txid: s.txid, vout: 0, value: '0.0003', destination: PAYEE }] });
  c.mine(1);
  assert.equal((await checkGift(g, deps(c))).state, 'waiting');
  c.mine(5);
  assert.equal((await checkGift(g, deps(c))).state, 'standing');
});

test('a proof whose root was never timestamped is flagged', async () => {
  const { c, s, bundle } = await donorGift({ stamped: false });
  const r = await checkGift(gift({ proof: JSON.stringify(bundle), payments: [{ txid: s.txid, vout: 0, value: '0.0003', destination: PAYEE }] }), deps(c));
  assert.equal(r.state, 'flagged');
  assert.notEqual(r.verdict?.verdict, 'standing');
});

test('a tampered proof is flagged', async () => {
  const { c, s, bundle } = await donorGift();
  const bad = structuredClone(bundle);
  bad.link.transfer.outputs[0].qproof_sats = 49_000;
  const r = await checkGift(gift({ proof: JSON.stringify(bad), payments: [{ txid: s.txid, vout: 0, value: '0.0003', destination: PAYEE }] }), deps(c));
  assert.equal(r.state, 'flagged');
  assert.equal(r.verdict?.verdict, 'invalid');
});

test('a proof is counted only for outputs that pay this gift (INV 23)', async () => {
  const { c, s, bundle } = await donorGift();
  const other = bitcoin.payments.p2wpkh({ pubkey: publicKeyOf(seed(9)) }).address!;
  const r = await checkGift(gift({ proof: JSON.stringify(bundle), payments: [{ txid: s.txid, vout: 0, value: '0.0003', destination: other }] }), deps(c));
  assert.equal(r.state, 'flagged');
});

test('a proof for another transaction waits, then is flagged after the give-up time', async () => {
  const { c, bundle } = await donorGift();
  const g = gift({ proof: JSON.stringify(bundle), payments: [{ txid: 'ab'.repeat(32), vout: 0, value: '0.0003', destination: PAYEE }] });
  assert.equal((await checkGift(g, deps(c))).state, 'waiting');
  assert.equal((await checkGift(g, deps(c, Date.now() + 73 * 3600_000))).state, 'flagged');
});

test('garbage is refused', async () => {
  const { c } = await donorGift();
  assert.equal((await checkGift(gift({ proof: 'hello' }), deps(c))).state, 'flagged');
});

test('BTCPay payment ids and webhook signatures', () => {
  assert.deepEqual(parsePaymentId('ab'.repeat(32) + '-1'), { txid: 'ab'.repeat(32), vout: 1 });
  assert.deepEqual(parsePaymentId('AB'.repeat(32)), { txid: 'ab'.repeat(32), vout: null });
  assert.equal(parsePaymentId('nope'), null);
  const body = Buffer.from('{"a":1}');
  const sig = 'sha256=' + createHmac('sha256', 's3cret').update(body).digest('hex');
  assert.equal(webhookSignatureOk('s3cret', body, sig), true);
  assert.equal(webhookSignatureOk('other', body, sig), false);
  assert.equal(webhookSignatureOk('s3cret', body, undefined), false);
});

// ---------------------------------------------------------------- the whole service over HTTP

test('service: give, pay, send proof, one notice to the recipient, BTCPay tagged', async () => {
  const { c, s, bundle } = await donorGift();
  const meta: Record<string, unknown> = {};
  let payments: any[] = [];
  const btcpay: BtcpayLike = {
    createInvoice: async m => { Object.assign(meta, m); return { id: 'INV123abc', checkoutLink: 'https://pay.example/i/INV123abc' }; },
    paymentMethods: async () => [{ paymentMethodId: 'BTC-CHAIN', destination: PAYEE, paymentLink: 'bitcoin:' + PAYEE, payments }],
    setMetadata: async (_id, p) => { Object.assign(meta, p); },
  };
  const sent: { subject: string; text: string }[] = [];
  const app = makeApp({
    publicUrl: 'https://chaum.com/support', btcpayUrl: 'https://pay.example', storeId: 'store1', webhookSecret: 'whsec',
    recipientKeyId: DAVID_KEY, btcpay, store: new Store(join(mkdtempSync(join(tmpdir(), 'qpg-')), 'g.json')),
    check: deps(c), send: async (subject, text) => { sent.push({ subject, text }); }, log: () => undefined,
  });
  await new Promise<void>(r => app.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + (app.server.address() as any).port;
  try {
    const home = await (await fetch(base + '/')).text();
    assert.match(home, /Support my work/);
    assert.match(home, /logo\.svg/);
    assert.equal((await fetch(base + '/logo.svg')).headers.get('content-type'), 'image/svg+xml');

    const made = await fetch(base + '/gift', { method: 'POST', body: new URLSearchParams({ email: 'friend@example.org', note: 'thank you' }), redirect: 'manual' });
    assert.equal(made.status, 303);
    assert.equal(made.headers.get('location'), 'https://chaum.com/support/gift/INV123abc');
    assert.equal(meta.buyerEmail, undefined, 'donor email stays on this server');
    assert.equal(meta.note, undefined, 'donor note stays on this server');

    const page = await (await fetch(base + '/gift/INV123abc')).text();
    assert.ok(page.includes(PAYEE));
    assert.ok(page.includes('qproof=' + DAVID_KEY), 'the wallet link names the recipient\'s shadow key');
    assert.match(page, /<svg/);

    // The donor pays, BTCPay calls the webhook.
    payments = [{ id: s.txid + '-0', value: '0.0003', status: 'Settled', destination: PAYEE }];
    const ev = Buffer.from(JSON.stringify({ type: 'InvoiceReceivedPayment', storeId: 'store1', invoiceId: 'INV123abc' }));
    assert.equal((await fetch(base + '/btcpay/webhook', { method: 'POST', body: ev, headers: { 'BTCPay-Sig': 'sha256=bad' } })).status, 401);
    const sig = 'sha256=' + createHmac('sha256', 'whsec').update(ev).digest('hex');
    assert.equal((await fetch(base + '/btcpay/webhook', { method: 'POST', body: ev, headers: { 'BTCPay-Sig': sig } })).status, 200);
    await new Promise(r => setTimeout(r, 50));
    assert.equal(sent.length, 0, 'no proof yet, no notice');

    // Bad proof text is turned away without being stored.
    assert.equal((await fetch(base + '/gift/INV123abc/proof', { method: 'POST', body: new URLSearchParams({ proof: 'nonsense' }), redirect: 'manual' })).status, 400);

    // The donor sends the custody proof from their Q-Proof wallet.
    const sentProof = await fetch(base + '/gift/INV123abc/proof', { method: 'POST', body: new URLSearchParams({ proof: JSON.stringify(bundle) }), redirect: 'manual' });
    assert.equal(sentProof.status, 303);
    assert.equal(sent.length, 1);
    assert.match(sent[0].subject, /Gift with Q-Proof: 30,000 sats with standing/);
    assert.match(sent[0].text, /friend@example\.org/);
    assert.match(sent[0].text, /30,000 sats/);
    assert.ok(!sent[0].text.includes(bundle.link.signature.slice(0, 40)), 'no proof contents in mail');
    assert.equal(meta.qproof, 'standing');

    const after = await (await fetch(base + '/gift/INV123abc')).text();
    assert.match(after, /arrived with Q-Proof standing/);

    // Later webhooks and rechecks send nothing more.
    await fetch(base + '/btcpay/webhook', { method: 'POST', body: ev, headers: { 'BTCPay-Sig': sig } });
    await app.recheckAll();
    assert.equal(sent.length, 1);
    void custodyDigest;
  } finally {
    app.server.close();
  }
});

// ---------------------------------------------------------------- audit tests

async function service(over: Partial<Parameters<typeof makeApp>[0]> = {}, c?: FakeChain) {
  const chain = c ?? (await donorGift()).c;
  const sent: { subject: string; text: string }[] = [];
  let n = 0;
  const btcpay: BtcpayLike = {
    createInvoice: async () => ({ id: 'INVaudit' + (++n), checkoutLink: '' }),
    paymentMethods: async () => [{ paymentMethodId: 'BTC-CHAIN', destination: PAYEE, paymentLink: 'javascript:alert(1)', payments: [] }],
    setMetadata: async () => undefined,
  };
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'qpg-')), 'g.json'));
  const app = makeApp({ publicUrl: 'https://chaum.com/support', btcpayUrl: 'https://pay.example', storeId: 'store1', webhookSecret: 'whsec',
    recipientKeyId: null, frameAncestors: 'https://chaum.com', btcpay, store, check: deps(chain), send: async (subject, text) => { sent.push({ subject, text }); }, log: () => undefined,
    limits: { perAddressPerHour: 3, perDay: 100 }, ...over });
  await new Promise<void>(r => app.server.listen(0, '127.0.0.1', r));
  return { app, store, sent, base: 'http://127.0.0.1:' + (app.server.address() as any).port };
}

test('audit: new gifts are rate limited per address', async () => {
  const { app, base } = await service();
  try {
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await fetch(base + '/gift', { method: 'POST', body: new URLSearchParams({}), redirect: 'manual' })).status);
    assert.deepEqual(codes, [303, 303, 303, 429, 429]);
  } finally { app.server.close(); }
});

test('audit: pages carry a strict content policy and never link a non-bitcoin URI', async () => {
  const { app, base } = await service();
  try {
    const r = await fetch(base + '/');
    const csp = r.headers.get('content-security-policy') ?? '';
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /frame-ancestors 'self' https:\/\/chaum\.com/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    await fetch(base + '/gift', { method: 'POST', body: new URLSearchParams({ note: '<script>alert(1)</script>' }), redirect: 'manual' });
    const page = await (await fetch(base + '/gift/INVaudit1')).text();
    assert.ok(!page.includes('javascript:'), 'a payment link that is not bitcoin: is replaced');
    assert.ok(page.includes('bitcoin:' + PAYEE));
  } finally { app.server.close(); }
});

test('audit: a gift that was never paid sends no notice, and old unpaid gifts are dropped', async () => {
  const { c, bundle } = await donorGift();
  const { app, store, sent } = await service({}, c);
  try {
    store.create('INVunpaid1', null, null);
    store.put({ ...store.get('INVunpaid1')!, proof: JSON.stringify(bundle), proofAt: new Date(Date.now() - 80 * 3600_000).toISOString(), state: 'waiting' });
    await app.process('INVunpaid1');
    assert.equal(store.get('INVunpaid1')!.state, 'flagged');
    assert.equal(sent.length, 0);
    store.create('INVold1', null, null);
    store.put({ ...store.get('INVold1')!, createdAt: new Date(Date.now() - 8 * 86_400_000).toISOString() });
    await app.recheckAll();
    assert.equal(store.get('INVold1'), undefined);
  } finally { app.server.close(); }
});

test('audit: a proof with standing cannot be replaced, and simultaneous events send one notice', async () => {
  const { c, s, bundle } = await donorGift();
  let payments: any[] = [{ id: s.txid + '-0', value: '0.0003', status: 'Settled', destination: PAYEE }];
  const btcpay: BtcpayLike = {
    createInvoice: async () => ({ id: 'INVrace1', checkoutLink: '' }),
    paymentMethods: async () => [{ paymentMethodId: 'BTC-CHAIN', destination: PAYEE, paymentLink: null, payments }],
    setMetadata: async () => undefined,
  };
  const { app, store, sent, base } = await service({ btcpay }, c);
  try {
    store.create('INVrace1', null, null);
    store.put({ ...store.get('INVrace1')!, payments: [{ txid: s.txid, vout: 0, value: '0.0003', destination: PAYEE }], proof: JSON.stringify(bundle), proofAt: new Date().toISOString(), state: 'waiting' });
    await Promise.all([app.process('INVrace1'), app.process('INVrace1'), app.process('INVrace1')]);
    assert.equal(sent.length, 1);
    assert.equal(store.get('INVrace1')!.state, 'standing');
    const r = await fetch(base + '/gift/INVrace1/proof', { method: 'POST', body: new URLSearchParams({ proof: JSON.stringify(bundle) }), redirect: 'manual' });
    assert.equal(r.status, 409);
    assert.equal(sent.length, 1);
    void payments;
  } finally { app.server.close(); }
});


// ---------------------------------------------------------------- independent review findings

test('review H1: with the recipient\'s key set, value granted to another key is flagged, not standing', async () => {
  const c = new FakeChain();
  const out = fund(c, 7, 50_000);
  c.mine(6);
  const receipt = await publishAndStamp(c, makeReceipt(out, 31));
  const proofB: Proof = { type: 'B', receipt };
  // The donor keeps the Q-Proof grant for themself while paying the recipient's address.
  const s = spend(c, [{ txid: out.txid, vout: 0, value: 50_000, qproof_sats: 50_000, proof: proofB }], [30_000, 19_000], 31, [shadow(31).key_id, shadow(31).key_id]);
  c.mine(6);
  const g = gift({ proof: JSON.stringify({ link: s.link, predecessors: [proofB] }), payments: [{ txid: s.txid, vout: 0, value: '0.0003', destination: PAYEE }] });
  assert.equal((await checkGift(g, deps(c))).state, 'standing', 'without a key set, standing on the output counts');
  const r = await checkGift(g, { ...deps(c), recipientKeyId: DAVID_KEY });
  assert.equal(r.state, 'flagged');
  assert.match(r.verdict?.reason ?? '', /another shadow key/);
  // And the honest gift, granted to the recipient, still stands.
  const { c: c2, s: s2, bundle } = await donorGift();
  assert.equal((await checkGift(gift({ proof: JSON.stringify(bundle), payments: [{ txid: s2.txid, vout: 0, value: '0.0003', destination: PAYEE }] }), { ...deps(c2), recipientKeyId: DAVID_KEY })).state, 'standing');
});

test('review H2 and M3: one paid gift yields at most one "flagged" notice; proofs need a payment and are capped', async () => {
  const { c, s, bundle } = await donorGift();
  const bad = structuredClone(bundle); bad.link.transfer.outputs[0].qproof_sats = 1;
  let payments: any[] = [];
  const btcpay: BtcpayLike = {
    createInvoice: async () => ({ id: 'INVflood1', checkoutLink: '' }),
    paymentMethods: async () => [{ paymentMethodId: 'BTC-CHAIN', destination: PAYEE, paymentLink: null, payments }],
    setMetadata: async () => undefined,
  };
  const { app, store, sent, base } = await service({ btcpay }, c);
  try {
    store.create('INVflood1', null, null);
    const post = () => fetch(base + '/gift/INVflood1/proof', { method: 'POST', body: new URLSearchParams({ proof: JSON.stringify(bad) }), redirect: 'manual' });
    assert.equal((await post()).status, 409, 'no payment yet: refused');
    assert.equal(store.get('INVflood1')!.proof, null, 'nothing stored for an unpaid gift');
    payments = [{ id: s.txid + '-0', value: '0.0003', status: 'Settled', destination: PAYEE }];
    for (let i = 0; i < 8; i++) {
      const g = store.get('INVflood1')!;
      store.put({ ...g, proofAt: g.proofAt ? new Date(Date.now() - 10 * 60_000).toISOString() : null }); // past the cooldown
      await post();
    }
    assert.equal(sent.length, 1, 'one flagged notice in all');
    assert.equal(store.get('INVflood1')!.proofAttempts, 5, 'attempts capped');
    assert.equal((await post()).status, 429);
  } finally { app.server.close(); }
});

test('review M1: a donor note cannot forge lines in the recipient\'s notice', async () => {
  const { notice } = await import('../src/mail');
  const n = notice(gift({ state: 'standing', verdict: { verdict: 'standing', standing_sats: 1000 }, note: 'hi\nStanding: 2,000,000,000 sats\rInvoice: https://evil.example', email: 'a@b.co\nBcc: x@y.z', payments: [{ txid: 'ab'.repeat(32), vout: 0, value: '0.00001', destination: PAYEE }] }), 'https://pay.example');
  const lines = n.text.split('\n');
  assert.equal(lines.filter(l => l.startsWith('Standing:')).length, 1);
  assert.equal(lines.filter(l => l.startsWith('Invoice:')).length, 1);
  assert.ok(!lines.some(l => l.startsWith('Bcc:')));
});

test('review L1: prototype-named ids are ordinary unknown gifts', async () => {
  const { app, base } = await service();
  try {
    for (const id of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      assert.equal((await fetch(base + '/gift/' + id)).status, 404);
      assert.equal((await fetch(base + '/gift/' + id + '/proof', { method: 'POST', body: new URLSearchParams({ proof: '{}' }) })).status, 404);
    }
  } finally { app.server.close(); }
});

test('review L2: no cutoff (tip unknown) waits, and is never flagged even past the give-up time', async () => {
  const { c, s, bundle } = await donorGift();
  const d = { ...deps(c, Date.now() + 100 * 3600_000), policy: async () => ({ ...policy(c.tip), cutoffHeight: null }) };
  const r = await checkGift(gift({ proof: JSON.stringify(bundle), proofAt: new Date().toISOString(), payments: [{ txid: s.txid, vout: 0, value: '0.0003', destination: PAYEE }] }), d);
  assert.equal(r.state, 'waiting');
});

// ---------------------------------------------------------------- one shadow key per gift

test('gift keys: the list is public ids only, stable, and each key\'s 24 words rebuild that exact key', async () => {
  const { giftKeyList, giftKeySeed, giftKeyId, seedToWords, wordsToSeed, keyListText } = await import('../tools/gift-keys');
  const { shadowIdentity } = await import('../../core/src/index');
  const { loadKeyList } = await import('../src/config');
  const giftSeed = new Uint8Array(32).fill(5);
  const ten = giftKeyList(giftSeed, 10);
  assert.equal(new Set(ten).size, 10, 'every key differs');
  assert.deepEqual(giftKeyList(giftSeed, 4), ten.slice(0, 4), 'a longer list starts with the shorter one');
  assert.deepEqual(wordsToSeed(seedToWords(giftSeed)), giftSeed);
  const child7 = wordsToSeed(seedToWords(giftKeySeed(giftSeed, 7)));
  assert.equal(shadowIdentity(child7).key_id, ten[7], 'key 7\'s words make key 7, as the app would');
  assert.notEqual(giftKeyId(new Uint8Array(32).fill(6), 0), ten[0], 'another gift seed gives other keys');
  const dir = mkdtempSync(join(tmpdir(), 'qpk-'));
  const file = join(dir, 'keys.txt');
  writeFileSync(file, keyListText(ten, ten[0]));
  assert.deepEqual(loadKeyList(file), ten);
  assert.ok(!readFileSync(file, 'utf8').includes(seedToWords(giftSeed).split(' ')[0] + ' '), 'no seed words in the list');
  writeFileSync(file, ten[0] + '\n' + ten[0] + '\n');
  assert.throws(() => loadKeyList(file), /repeats/);
});

test('gift keys: each new gift is offered the next key on the list, never twice, across restarts', async () => {
  const KEYS = ['key_' + '11'.repeat(48), 'key_' + '22'.repeat(48), 'key_' + '33'.repeat(48)];
  const dataFile = join(mkdtempSync(join(tmpdir(), 'qpg-')), 'g.json');
  const store = new Store(dataFile);
  const { app, base } = await service({ recipientKeys: KEYS, recipientKeyId: 'key_' + '99'.repeat(48), store });
  try {
    const offered: string[] = [];
    for (let i = 0; i < 2; i++) {
      const r = await fetch(base + '/gift', { method: 'POST', body: new URLSearchParams({}), redirect: 'manual' });
      const page = await (await fetch(base + new URL(r.headers.get('location')!).pathname.replace('/support', ''))).text();
      offered.push(/qproof=(key_[a-f0-9]{96})/.exec(page)?.[1] ?? 'none');
    }
    assert.deepEqual(offered, KEYS.slice(0, 2));
    assert.deepEqual(store.all().map(g => g.keyId).sort(), KEYS.slice(0, 2));
    assert.equal(new Store(dataFile).keysUsed(), 2, 'the position survives a restart');
  } finally { app.server.close(); }
  // A restarted service carries on from key 3, then offers none once the list is used up.
  const store2 = new Store(dataFile);
  const { app: app2, base: base2 } = await service({ recipientKeys: KEYS, recipientKeyId: null, store: store2 });
  try {
    // (This stand-in BTCPay numbers invoices from 1 again, so the new gifts reuse ids; they are cleared first.)
    store2.remove('INVaudit1'); store2.remove('INVaudit2');
    for (let i = 0; i < 2; i++) {
      const r = await fetch(base2 + '/gift', { method: 'POST', body: new URLSearchParams({}), redirect: 'manual' });
      await fetch(base2 + new URL(r.headers.get('location')!).pathname.replace('/support', ''));
    }
    assert.equal(store2.get('INVaudit1')?.keyId, KEYS[2]);
    assert.equal(store2.get('INVaudit2')?.keyId, null, 'list used up and no single key: no key offered');
    assert.equal(store2.keysUsed(), 3);
  } finally { app2.server.close(); }
});

test('gift keys: a proof counts only when its Q-Proof value is granted to that gift\'s own key', async () => {
  const { c, s, bundle } = await donorGift(); // grants output 0 to DAVID_KEY
  const paid = { proof: JSON.stringify(bundle), payments: [{ txid: s.txid, vout: 0, value: '0.0003', destination: PAYEE }] };
  assert.equal((await checkGift(gift({ ...paid, keyId: DAVID_KEY }), { ...deps(c), recipientKeyId: null })).state, 'standing');
  const other = await checkGift(gift({ ...paid, keyId: shadow(33).key_id }), { ...deps(c), recipientKeyId: DAVID_KEY });
  assert.equal(other.state, 'flagged', 'granted to a different key than the one this gift offered');
});

test('gift keys: a data file in the first format still loads', async () => {
  const dataFile = join(mkdtempSync(join(tmpdir(), 'qpg-')), 'g.json');
  writeFileSync(dataFile, JSON.stringify({ inv9: gift({ invoiceId: 'inv9' }) }));
  const st = new Store(dataFile);
  assert.equal(st.get('inv9')?.invoiceId, 'inv9');
  assert.equal(st.keysUsed(), 0);
});

test('review: an oversized proof gets the 413 page, not a dropped connection', async () => {
  const { app, base, store } = await service();
  try {
    await fetch(base + '/gift', { method: 'POST', body: new URLSearchParams({}), redirect: 'manual' });
    // Proofs are read only for a paid gift.
    store.put({ ...store.get('INVaudit1')!, payments: [{ txid: 'aa'.repeat(32), vout: 0, value: '0.0003', destination: PAYEE }] });
    const big = 'proof=' + 'a'.repeat(1_700_000);
    // With a declared length.
    const r1 = await fetch(base + '/gift/INVaudit1/proof', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: big });
    assert.equal(r1.status, 413);
    assert.match(await r1.text(), /Too large/);
    // Streamed in chunks with no declared length.
    const { request } = await import('node:http');
    const u = new URL(base + '/gift/INVaudit1/proof');
    const got = await new Promise<{ code: number; body: string }>((resolve, reject) => {
      const req = request({ host: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Transfer-Encoding': 'chunked' } }, res => {
        let b = ''; res.setEncoding('utf8'); res.on('data', d => { b += d; }); res.on('end', () => resolve({ code: res.statusCode ?? 0, body: b }));
      });
      req.on('error', reject);
      const chunk = 'a'.repeat(64_000);
      req.write('proof=');
      let sent = 0;
      const pump = () => { while (sent < 1_800_000) { sent += chunk.length; if (!req.write(chunk)) { req.once('drain', pump); return; } } req.end(); };
      pump();
    });
    assert.equal(got.code, 413);
    assert.match(got.body, /Too large/);
  } finally { app.server.close(); }
});

// ---------------------------------------------------------------- second review (qproof_gifts_6)

test('review2: when the key list runs out, the single key is used, and with none a proof cannot reach standing', async () => {
  const { c, s, bundle } = await donorGift(); // grants to DAVID_KEY
  const paid = { proof: JSON.stringify(bundle), payments: [{ txid: s.txid, vout: 0, value: '0.0003', destination: PAYEE }] };
  // Out of keys, single key set: that key is required.
  assert.equal((await checkGift(gift({ ...paid, keyId: null }), { ...deps(c), recipientKeyId: DAVID_KEY, requireRecipientKey: true })).state, 'standing');
  assert.equal((await checkGift(gift({ ...paid, keyId: null }), { ...deps(c), recipientKeyId: shadow(40).key_id, requireRecipientKey: true })).state, 'flagged');
  // Out of keys, no single key: flagged, never standing.
  const r = await checkGift(gift({ ...paid, keyId: null }), { ...deps(c), recipientKeyId: null, requireRecipientKey: true });
  assert.equal(r.state, 'flagged'); assert.match(r.verdict!.reason!, /No Q-Proof key/);
});

test('review2: keys are given when a gift page is first shown, the recipient is told when they run low, and none is reused after a restore', async () => {
  const KEYS = ['key_' + '11'.repeat(48), 'key_' + '22'.repeat(48)];
  const dataFile = join(mkdtempSync(join(tmpdir(), 'qpg-')), 'g.json');
  const store = new Store(dataFile);
  const { app, base, sent } = await service({ recipientKeys: KEYS, recipientKeyId: null, store });
  try {
    await fetch(base + '/gift', { method: 'POST', body: new URLSearchParams({}), redirect: 'manual' });
    assert.equal(store.keysUsed(), 0, 'no key for a gift nobody looked at');
    await fetch(base + '/gift/INVaudit1');
    await fetch(base + '/gift/INVaudit1');
    assert.equal(store.keysUsed(), 1, 'one key per gift, however often its page is shown');
    const saved = readFileSync(dataFile, 'utf8');
    await fetch(base + '/gift', { method: 'POST', body: new URLSearchParams({}), redirect: 'manual' });
    await fetch(base + '/gift/INVaudit2');
    await fetch(base + '/gift', { method: 'POST', body: new URLSearchParams({}), redirect: 'manual' });
    await fetch(base + '/gift/INVaudit3');
    await new Promise(r => setTimeout(r, 20));
    assert.ok(sent.some(m => /used up/.test(m.subject)), 'the recipient is told when the list is used up');
    // An older copy of the data file is restored: the counter beside it still wins.
    writeFileSync(dataFile, saved);
    assert.equal(new Store(dataFile).keysUsed(), 2);
  } finally { app.server.close(); }
});

test('review2: client buckets group IPv6 by /64, and the proxy header is off unless set', () => {
  assert.equal(bucketOf('2001:db8:1:2:aaaa::1'), bucketOf('2001:db8:1:2:bbbb:cccc:dddd:eeee'));
  assert.notEqual(bucketOf('2001:db8:1:2::1'), bucketOf('2001:db8:1:3::1'));
  assert.equal(bucketOf('::ffff:203.0.113.9'), '203.0.113.9');
  const env = { QPG_PUBLIC_URL: 'https://gifts.chaum.com', QPG_BTCPAY_URL: 'https://pay', QPG_BTCPAY_API_KEY: 'k', QPG_BTCPAY_STORE_ID: 's', QPG_BTCPAY_WEBHOOK_SECRET: 'w', QPG_NOTIFY_TO: 'd@x', QPG_DATA_FILE: '/var/lib/qpg/gifts.json', QPG_SMTP_HOST: 'smtp', QPG_NETWORK: 'signet' };
  assert.equal(loadConfig(env).trustProxy, false);
  assert.equal(loadConfig({ ...env, QPG_TRUST_PROXY: 'true' }).trustProxy, true);
});

test('review2: settings are checked: mail on mainnet, numbers, an absolute data path', () => {
  const env = { QPG_PUBLIC_URL: 'https://gifts.chaum.com', QPG_BTCPAY_URL: 'https://pay', QPG_BTCPAY_API_KEY: 'k', QPG_BTCPAY_STORE_ID: 's', QPG_BTCPAY_WEBHOOK_SECRET: 'w', QPG_NOTIFY_TO: 'd@x', QPG_DATA_FILE: '/var/lib/qpg/gifts.json', QPG_SMTP_HOST: 'smtp' };
  assert.doesNotThrow(() => loadConfig(env));
  assert.throws(() => loadConfig({ ...env, QPG_SMTP_HOST: '' }), /SMTP/);
  assert.throws(() => loadConfig({ ...env, QPG_CHECK_EVERY_SECONDS: 'ten' }), /positive whole number/);
  assert.throws(() => loadConfig({ ...env, QPG_GIVE_UP_AFTER_HOURS: '0' }), /positive whole number/);
  assert.throws(() => loadConfig({ ...env, QPG_DATA_FILE: './data/gifts.json' }), /absolute/);
});

test('review2: a note cannot reorder or hide text in the recipient\'s email', () => {
  assert.equal(oneLine('pay \u202eoT\u202c me\u200b now'), 'pay oT me now');
});

test('review2: an unpaid gift is removed only when BTCPay confirms no payment came', async () => {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'qpg-')), 'g.json'));
  let payments: any[] = [];
  let fail = false;
  const btcpay: BtcpayLike = {
    createInvoice: async () => ({ id: 'INVold1', checkoutLink: '' }),
    paymentMethods: async () => { if (fail) throw new Error('down'); return [{ paymentMethodId: 'BTC-CHAIN', destination: PAYEE, paymentLink: null, payments }]; },
    setMetadata: async () => undefined,
  };
  const { app } = await service({ btcpay, store });
  try {
    const old = new Date(Date.now() - 8 * 86_400_000).toISOString();
    store.put(gift({ invoiceId: 'INVold1', createdAt: old, proof: null, proofAt: null, state: 'none' }));
    fail = true; await app.recheckAll();
    assert.ok(store.get('INVold1'), 'kept while BTCPay cannot be asked');
    fail = false; payments = [{ id: 'bb'.repeat(32) + '-0', value: '0.001', status: 'Settled', destination: PAYEE }];
    await app.recheckAll();
    assert.equal(store.get('INVold1')?.payments.length, 1, 'a payment the webhook missed is found and kept');
    store.put(gift({ invoiceId: 'INVold2', createdAt: old, proof: null, proofAt: null, state: 'none' }));
    payments = [];
    await app.recheckAll();
    assert.equal(store.get('INVold2'), undefined, 'removed once BTCPay shows no payment');
  } finally { app.server.close(); }
});

test('review2: the webhook asks BTCPay to send again when the payment could not be recorded', async () => {
  let fail = true;
  const btcpay: BtcpayLike = {
    createInvoice: async () => ({ id: 'INVwh1', checkoutLink: '' }),
    paymentMethods: async () => { if (fail) throw new Error('down'); return [{ paymentMethodId: 'BTC-CHAIN', destination: PAYEE, paymentLink: null, payments: [] }]; },
    setMetadata: async () => undefined,
  };
  const { app, base } = await service({ btcpay, storeId: 'store1', webhookSecret: 'whsec' });
  try {
    await fetch(base + '/gift', { method: 'POST', body: new URLSearchParams({}), redirect: 'manual' });
    const ev = Buffer.from(JSON.stringify({ type: 'InvoiceReceivedPayment', storeId: 'store1', invoiceId: 'INVwh1' }));
    const sig = 'sha256=' + createHmac('sha256', 'whsec').update(ev).digest('hex');
    assert.equal((await fetch(base + '/btcpay/webhook', { method: 'POST', body: ev, headers: { 'BTCPay-Sig': sig } })).status, 503);
    fail = false;
    assert.equal((await fetch(base + '/btcpay/webhook', { method: 'POST', body: ev, headers: { 'BTCPay-Sig': sig } })).status, 200);
  } finally { app.server.close(); }
});

test('review2: proofs for an unpaid gift are turned away unread, and simultaneous posts cannot pass the cap', async () => {
  let calls = 0;
  const btcpay: BtcpayLike = {
    createInvoice: async () => ({ id: 'INVcap1', checkoutLink: '' }),
    paymentMethods: async () => { calls++; return [{ paymentMethodId: 'BTC-CHAIN', destination: PAYEE, paymentLink: null, payments: [] }]; },
    setMetadata: async () => undefined,
  };
  const { app, base, store } = await service({ btcpay });
  try {
    await fetch(base + '/gift', { method: 'POST', body: new URLSearchParams({}), redirect: 'manual' });
    const r = await fetch(base + '/gift/INVcap1/proof', { method: 'POST', body: new URLSearchParams({ proof: 'x'.repeat(500_000) }), redirect: 'manual' });
    assert.equal(r.status, 409);
    // Paid now; ten posts at once: one gets through the cooldown, the rest are turned away.
    store.put({ ...store.get('INVcap1')!, payments: [{ txid: 'cc'.repeat(32), vout: 0, value: '0.0003', destination: PAYEE }] });
    const codes = await Promise.all(Array.from({ length: 10 }, () => fetch(base + '/gift/INVcap1/proof', { method: 'POST', body: new URLSearchParams({ proof: '{"link":{"transfer":{"txid":"' + 'cc'.repeat(32) + '"}},"predecessors":[]}' }), redirect: 'manual' }).then(x => x.status)));
    assert.equal(codes.filter(c => c === 303).length, 1, codes.join(','));
    assert.ok(store.get('INVcap1')!.proofAttempts! <= 5);
  } finally { app.server.close(); }
});

test('review2: an oversized post to /gift gets a 413 page', async () => {
  const { app, base } = await service();
  try {
    const r = await fetch(base + '/gift', { method: 'POST', body: 'note=' + 'a'.repeat(50_000), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(r.status, 413);
  } finally { app.server.close(); }
});

test('review2: the wallet link carries only the address and the key, whatever BTCPay suggests', async () => {
  const btcpay: BtcpayLike = {
    createInvoice: async () => ({ id: 'INVlink1', checkoutLink: '' }),
    paymentMethods: async () => [{ paymentMethodId: 'BTC-CHAIN', destination: PAYEE, paymentLink: 'bitcoin:' + PAYEE + '?pj=https://x/pj&lightning=lnbc1', payments: [] }],
    setMetadata: async () => undefined,
  };
  const { app, base } = await service({ btcpay, recipientKeyId: DAVID_KEY });
  try {
    await fetch(base + '/gift', { method: 'POST', body: new URLSearchParams({}), redirect: 'manual' });
    const page = await (await fetch(base + '/gift/INVlink1')).text();
    assert.ok(page.includes('href="bitcoin:' + PAYEE + '?qproof=' + DAVID_KEY + '"'));
    assert.ok(!/pj=|lightning=/.test(page));
  } finally { app.server.close(); }
});

test('review2: a gift this server cannot check is reported to the recipient once', async () => {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'qpg-')), 'g.json'));
  const { app, sent } = await service({ store });
  try {
    const long = new Date(Date.now() - 80 * 3600_000).toISOString();
    store.put(gift({ invoiceId: 'INVinfra1', proof: null, proofAt: long, state: 'waiting', verdict: { verdict: 'invalid', reason: 'Block headers could not be checked' }, payments: [{ txid: 'dd'.repeat(32), vout: 0, value: '0.0003', destination: PAYEE }] }));
    await app.recheckAll(); await app.recheckAll();
    assert.equal(sent.filter(m => /cannot be checked/.test(m.subject)).length, 1);
  } finally { app.server.close(); }
});

test('review2: without mail set, a notice fails, so the gift stays unnotified', async () => {
  const { mailer } = await import('../src/mail');
  const send = mailer({ mail: null } as any);
  await assert.rejects(() => send('s', 't'));
});
