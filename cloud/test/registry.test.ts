import { existsSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sha256 } from '@noble/hashes/sha256';
import * as ots from '../src/lib/ots';
import { inclusionProof, leafHash, merkleRoot, verifyInclusion } from '../src/lib/merkle';
import { DEFAULT_CONFIG, Registry } from '../src/lib/registry';
import { localSigner, verifyHeadSignature } from '../src/lib/signer';
import { MemoryStore } from '../src/lib/store';
import { route } from '../src/handlers';
import { receiptDigest, verifyMainnetReceipt } from '../src/vendor/qproof/mainnet-receipt';
import { combine, FakeCalendar, FakeChain, makeReceipt } from './helpers';

function setup() {
  const store = new MemoryStore();
  const a = new FakeChain(); const b = new FakeChain();
  const calA = new FakeCalendar('https://cal-a.test'); const calB = new FakeCalendar('https://cal-b.test');
  const signer = localSigner(new Uint8Array(32).fill(9));
  const registry = new Registry(store, [a, b], signer, { ...DEFAULT_CONFIG, network: 'mainnet', calendars: [calA.url, calB.url] }, combine(calA.fetcher, calB.fetcher));
  return { store, a, b, calA, calB, signer, registry };
}

// mainnet-receipt.ts and custody.ts in src/vendor are frozen copies used only to build test fixtures: since
// 10 Dec 2026 the app, the server and the explorer all verify with the Q-Proof core (../core).
test('fixture receipts verify with the frozen fixture verifier', () => {
  const { receipt, hex } = makeReceipt();
  assert.equal(verifyMainnetReceipt(receipt, hex), true);
});

test('vendored verifier matches the app source', () => {
  const app = process.env.QPROOF_APP_DIR ?? ['../../app/', '../../bluewallet/'].map(p => new URL(p, import.meta.url).pathname).find(p => existsSync(p))!;
  for (const f of ['qproof/crypto.ts', 'qproof/registry-verify.ts', 'noble_ecc.ts']) {
    let source: string;
    try { source = readFileSync(app + 'blue_modules/' + f, 'utf8'); } catch { continue; } // app not checked out next to us
    assert.equal(readFileSync(new URL('../src/vendor/' + f, import.meta.url), 'utf8'), source, f + ' drifted; run npm run sync-verifier');
  }
});

/** What a wallet sends: only the receipt's fingerprint, computed on the device. */
const fp = (seed = 7, ml = 31) => { const { receipt, hex } = makeReceipt(seed, ml); return { receipt, hex, digest: receiptDigest(receipt) }; };

test('accepts only a fingerprint and stores nothing else', async () => {
  const { registry, store } = setup();
  const { receipt, digest } = fp();
  const res = await registry.submit({ digest });
  assert.deepEqual(res, { digest, status: 'pending', created: true });
  const stored = JSON.stringify(await store.getFingerprint(digest));
  for (const secret of [receipt.bitcoin_signature, receipt.qproof_signature, receipt.claim.qproof_key, receipt.claim.address, receipt.claim.txid]) {
    assert.ok(!stored.includes(secret), 'the store holds something besides the fingerprint');
  }
  assert.deepEqual(Object.keys(await store.getFingerprint(digest) ?? {}).sort(), ['digest', 'status', 'submitted_at']);
  assert.equal((await registry.submit({ digest })).created, false, 'resubmission is idempotent');
});

test('refuses receipts, extra fields and malformed digests', async () => {
  const { registry, store } = setup();
  const { receipt, digest } = fp();
  await assert.rejects(registry.submit({ receipt }), /never accepts receipts/);
  await assert.rejects(registry.submit({ digest, receipt }), /never accepts receipts/);
  await assert.rejects(registry.submit({ digest, txid: receipt.claim.txid }), /never accepts receipts/);
  await assert.rejects(registry.submit({ digest: digest.toUpperCase() }), /Invalid digest/);
  await assert.rejects(registry.submit({ digest: '../etc' }), /Invalid digest/);
  await assert.rejects(registry.submit([digest]), /Send/);
  await assert.rejects(registry.submit(null), /Send/);
  assert.equal((await store.stats()).fingerprints, 0, 'nothing refused was stored');
});

test('records fingerprints in a signed head whose inclusion proofs verify', async () => {
  const { registry, signer } = setup();
  const { digest } = fp();
  await registry.submit({ digest });
  assert.equal(await registry.recordPending(), 1);
  assert.equal(await registry.recordPending(), 0, 'each fingerprint is recorded once');
  assert.equal(await registry.seal(), 1);
  const status = await registry.status(digest) as any;
  assert.equal(status.status, 'recorded');
  assert.deepEqual(Object.keys(status.ledger.event).sort(), ['digest', 'kind', 'received_at', 'sequence']);
  const head = await registry.head();
  assert.ok(verifyHeadSignature(head.head, head.signature, await signer.publicKey()));
  assert.ok(verifyInclusion(leafHash(status.ledger.event), status.ledger.index, head.head.event_count, status.ledger.path, head.head.merkle_root));
});

test('anchors fingerprints and heads with OpenTimestamps and verifies the Bitcoin attestation', async () => {
  const { registry, a, b, calA, calB } = setup();
  const { receipt, hex, digest } = fp();
  await registry.submit({ digest });
  await registry.recordPending();
  await registry.seal();
  assert.equal(await registry.stampNew(), 2, 'one fingerprint and one head');
  let status = await registry.status(digest) as any;
  assert.equal(status.anchor.digest, digest);
  assert.equal(status.anchor.bitcoin_block_height, undefined);
  const parsed = ots.deserializeDetached(Buffer.from(status.anchor.proof, 'base64'));
  assert.equal(ots.hex(parsed.digest), digest);
  assert.ok(ots.attestations(parsed.timestamp).every(x => x.attestation.kind === 'pending'));
  // The wallet attaches the anchor to the receipt it kept; the registry never saw the receipt.
  assert.equal(verifyMainnetReceipt({ ...receipt, anchor: status.anchor }, hex), true, 'the app accepts the anchor');

  calA.mined = 899_995;
  await registry.upgradeBatches();
  const merkle = [...calA.merkleFor.values()][0];
  for (const c of [a, b]) c.blocks.set(899_995, { hash: '11'.repeat(32), merkle });
  assert.equal(await registry.upgradeBatches(), 1);
  status = await registry.status(digest) as any;
  assert.equal(status.anchor.bitcoin_block_height, 899_995);
  assert.equal(status.anchor_height, 899_995);
  const upgraded = ots.deserializeDetached(Buffer.from(status.anchor.proof, 'base64'));
  assert.ok(ots.attestations(upgraded.timestamp).some(x => x.attestation.kind === 'bitcoin'));
  assert.ok(calB.pending.size > 0);
  const head = await registry.head();
  assert.equal(head.anchor!.digest, Buffer.from(sha256(Buffer.from(head.hash, 'hex'))).toString('hex'));
});

test('a wrong merkle root never anchors', async () => {
  const { registry, a, b, calA } = setup();
  await registry.submit({ digest: fp().digest });
  await registry.recordPending();
  await registry.stampNew();
  calA.mined = 899_995;
  for (const c of [a, b]) c.blocks.set(899_995, { hash: '11'.repeat(32), merkle: '22'.repeat(32) });
  assert.equal(await registry.upgradeBatches(), 0);
});

test('an attestation too shallow in the chain does not count yet', async () => {
  const { registry, a, b, calA } = setup();
  await registry.submit({ digest: fp().digest });
  await registry.recordPending();
  await registry.stampNew();
  calA.mined = 899_999; // tip 900_000: 2 confirmations
  await registry.upgradeBatches();
  const merkle = [...calA.merkleFor.values()][0];
  for (const c of [a, b]) c.blocks.set(899_999, { hash: '11'.repeat(32), merkle });
  assert.equal(await registry.upgradeBatches(), 0);
  a.tip = b.tip = 900_004;
  assert.equal(await registry.upgradeBatches(), 1);
});

test('a test-network registry checks public-calendar timestamps against mainnet', async () => {
  const store = new MemoryStore();
  const s1 = new FakeChain(); const s2 = new FakeChain(); // signet: its own heights and roots
  s1.tip = s2.tip = 250_000;
  const m1 = new FakeChain(); const m2 = new FakeChain(); // mainnet, where public calendars attest
  const calA = new FakeCalendar('https://cal-a.test'); const calB = new FakeCalendar('https://cal-b.test');
  const config = { ...DEFAULT_CONFIG, network: 'signet' as const, calendars: [calA.url, calB.url] };
  const fetcher = combine(calA.fetcher, calB.fetcher);
  const registry = new Registry(store, [s1, s2], localSigner(new Uint8Array(32).fill(9)), config, fetcher, [m1, m2]);
  assert.equal((await registry.service()).anchor_network, 'mainnet');
  const { digest } = fp();
  await registry.submit({ digest });
  await registry.recordPending();
  await registry.stampNew();
  calA.mined = 899_995;
  await registry.upgradeBatches();
  const merkle = [...calA.merkleFor.values()][0];
  for (const c of [m1, m2]) c.blocks.set(899_995, { hash: '11'.repeat(32), merkle });
  assert.equal(await registry.upgradeBatches(), 1, 'closes against the mainnet anchor chain');
  assert.equal((await registry.status(digest) as any).anchor_height, 899_995);

  // The same batch checked against the signet chain alone never closes: that was the bug.
  const store2 = new MemoryStore();
  const alone = new Registry(store2, [s1, s2], localSigner(new Uint8Array(32).fill(9)), config, fetcher);
  assert.equal((await alone.service()).anchor_network, 'signet');
  await alone.submit({ digest });
  await alone.recordPending();
  await alone.stampNew();
  assert.equal(await alone.upgradeBatches(), 0);
});

test('stamping needs at least two calendars', async () => {
  const { registry, calB } = setup();
  await registry.submit({ digest: fp().digest });
  await registry.recordPending();
  calB.url = 'https://offline.test';
  await assert.rejects(registry.stampNew(), /calendars answered/);
});

test('OpenTimestamps format round-trips and only allow-listed calendars are contacted', async () => {
  const digests = [1, 2, 3].map(i => sha256(Uint8Array.of(i)));
  const { leaves, root } = ots.aggregate(digests);
  root.attestations.push({ kind: 'pending', uri: 'https://evil.test' });
  for (const [i, leaf] of leaves.entries()) {
    const bytes = ots.serializeDetached(digests[i], leaf);
    const back = ots.deserializeDetached(bytes);
    assert.deepEqual(ots.serializeDetached(back.digest, back.timestamp), bytes);
    const rebuilt = ots.leafTimestamp(digests[i], ots.deserializeOps(ots.serializeOps(ots.pathTo(leaf, root))), root);
    assert.deepEqual(ots.serializeDetached(digests[i], rebuilt), bytes);
  }
  const contacted: string[] = [];
  await ots.upgrade(root, ['https://good.test'], async url => { contacted.push(url); return { status: 404, body: new Uint8Array() }; });
  assert.deepEqual(contacted, []);
  assert.throws(() => ots.deserializeDetached(Uint8Array.of(1, 2, 3)));
});

test('merkle proofs never pair the odd node with itself', () => {
  for (let n = 1; n <= 9; n++) {
    const leaves = Array.from({ length: n }, (_, i) => leafHash({ i }));
    const root = merkleRoot(leaves);
    for (let i = 0; i < n; i++) assert.ok(verifyInclusion(leaves[i], i, n, inclusionProof(leaves, i), root));
  }
  const three = [0, 1, 2].map(i => leafHash({ i }));
  assert.notEqual(merkleRoot(three), merkleRoot([...three, three[2]]));
});

test('HTTP routing: only fingerprints in, sizes, methods, unknown paths and errors', async () => {
  const { registry } = setup();
  const ev = (method: string, rawPath: string, body?: string, qs?: Record<string, string>) => ({
    rawPath, body, queryStringParameters: qs, isBase64Encoded: false, requestContext: { http: { method } } }) as any;
  assert.equal((await route(registry, ev('GET', '/v1/nope'))).statusCode, 404);
  for (const gone of ['/v1/receipts', '/v1/custody']) assert.equal((await route(registry, ev('POST', gone, '{}'))).statusCode, 404, gone + ' is gone');
  const { receipt, digest } = fp();
  assert.equal((await route(registry, ev('POST', '/v1/fingerprints', JSON.stringify({ receipt })))).statusCode, 413, 'a whole receipt is refused by size');
  assert.equal((await route(registry, ev('POST', '/v1/fingerprints', '{bad'))).statusCode, 400);
  assert.equal((await route(registry, ev('GET', '/v1/fingerprints/' + 'a'.repeat(64)))).statusCode, 404);
  const created = await route(registry, ev('POST', '/v1/fingerprints', JSON.stringify({ digest })));
  assert.equal(created.statusCode, 201);
  const feed = JSON.parse((await route(registry, ev('GET', '/v1/feed', undefined, { limit: '5', before: '<script>' }))).body!);
  assert.equal(feed.items.length, 1);
  assert.deepEqual(Object.keys(feed.items[0]).sort(), ['digest', 'status', 'submitted_at']);
  const service = JSON.parse((await route(registry, ev('GET', '/v1/service'))).body!);
  assert.match(service.service_id, /^key_[a-f0-9]{96}$/);
  assert.equal(service.accepts, 'fingerprints only');
  assert.equal((await route(registry, ev('GET', '/v1/heads/latest'))).statusCode, 404);
});

test('the app and core verifiers accept heads and inclusion proofs the registry produces', async () => {
  const appVerify = await import('../src/vendor/qproof/registry-verify');
  const core = await import('../../core/src/index');
  const { registry, signer } = setup();
  const digests: string[] = [];
  for (let i = 0; i < 5; i++) digests.push((await registry.submit({ digest: fp(10 + i, 50 + i).digest })).digest);
  await registry.recordPending();
  await registry.seal();
  const key = await signer.publicKey();
  const pinned = core.keyId(key);
  for (const d of digests) {
    const s = await registry.status(d) as any;
    const head = await registry.head(s.ledger.head_height);
    assert.ok(appVerify.verifyHead(head.head as any, head.signature, key));
    assert.ok(appVerify.verifyInclusion(s.ledger.event, s.ledger.index, s.ledger.path, head.head as any));
    assert.ok(!appVerify.verifyInclusion({ ...s.ledger.event, received_at: '2000-01-01T00:00:00Z' }, s.ledger.index, s.ledger.path, head.head as any));
    assert.ok(!appVerify.verifyHead({ ...head.head, event_count: 4, last_sequence: head.head.last_sequence - 1 } as any, head.signature, key));
    const proof = { head: head.head as any, signature: head.signature, public_key: key, event: s.ledger.event, index: s.ledger.index, path: s.ledger.path };
    assert.ok(core.verifyRecord(proof, pinned, d), 'core INV 17 to INV 19');
    assert.ok(!core.verifyRecord(proof, pinned, digests.find(x => x !== d)!), 'a record never vouches for another fingerprint');
  }
});

test('the worker recovers from a crash between writing an event or head and moving its counter', async () => {
  const { registry, store } = setup();
  const { digest } = fp();
  await registry.submit({ digest });
  const pending = await store.getFingerprint(digest);
  // Simulate: event 1 written, then the process died before the counter and the record were updated.
  await store.appendEvent({ kind: 'record', sequence: 1, digest, received_at: pending!.submitted_at });
  assert.equal(await registry.recordPending(), 1);
  assert.equal((await store.stats()).sequence, 1, 'the orphaned event was reused, not duplicated');
  assert.equal((await store.getFingerprint(digest))!.sequence, 1);
  await registry.seal();
  await store.setStats({ head_height: 0 }); // head 1 stored, counter lost
  assert.equal(await registry.seal(), 0);
  assert.equal((await store.stats()).head_height, 1);
});

test('H4: the worker re-checks the format and never signs a malformed intake row', async () => {
  const { registry, store } = setup();
  // A compromised API writes a row that is not a fingerprint.
  await store.putFingerprint({ digest: 'not-a-digest', submitted_at: '2026-12-09T10:00:00Z', status: 'pending' });
  assert.equal(await registry.recordPending(), 0);
  assert.equal((await store.stats()).sequence, 0);
});

test('upgrade asks the calendar behind an allowed pool, and no other address', async () => {
  const msg = sha256(new Uint8Array([7]));
  const mk = (uri: string) => {
    const t = ots.newTimestamp(msg);
    t.attestations.push({ kind: 'pending', uri });
    return t;
  };
  const asked: string[] = [];
  const fetcher: ots.Fetcher = async (url: string) => { asked.push(url); return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) } as any; };
  await ots.upgrade(mk('https://alice.btc.calendar.opentimestamps.org'), ['https://a.pool.opentimestamps.org'], fetcher);
  await ots.upgrade(mk('https://evil.example.com'), ['https://a.pool.opentimestamps.org'], fetcher);
  assert.equal(asked.length, 1);
  assert.ok(asked[0].startsWith('https://alice.btc.calendar.opentimestamps.org/timestamp/'));
});

test('a calendar reply is read only up to 64 KiB, streamed replies are cut off, and non-200 bodies are not read', async () => {
  const big = new Uint8Array(ots.MAX_REPLY_BYTES + 1);
  const streamed = new Response(new ReadableStream({ pull(c) { c.enqueue(big.subarray(0, 4096)); } }));
  await assert.rejects(ots.readCapped(streamed), /too large/);
  assert.equal((await ots.readCapped(new Response(new Uint8Array(ots.MAX_REPLY_BYTES)))).length, ots.MAX_REPLY_BYTES);
  await assert.rejects(ots.readCapped(new Response(big)), /too large/);
});

test('an answer that would push the proof past its limit is skipped and the proof is left as it was; smaller answers still merge', async () => {
  const msg = new Uint8Array(32).fill(7);
  const answer = (uri: string) => { const t = ots.newTimestamp(msg); t.attestations.push({ kind: 'pending', uri } as any); return ots.serializeTimestamp(t); };
  const small = answer('https://a.pool.opentimestamps.org');
  const big = answer('https://b.pool.opentimestamps.org/' + 'x'.repeat(400));
  const fetcher: ots.Fetcher = async url => ({ status: 200, body: url.startsWith('https://b.') ? big : small });
  const one = ots.newTimestamp(msg); await ots.stamp(one, ['https://a.pool.opentimestamps.org'], fetcher);
  const limit = ots.serializeDetached(msg, one).length + 50;
  const node = ots.newTimestamp(msg);
  const merged = await ots.stamp(node, ['https://b.pool.opentimestamps.org', 'https://a.pool.opentimestamps.org'], fetcher, limit);
  assert.equal(merged, 1);
  assert.ok(ots.serializeDetached(msg, node).length <= limit);
  assert.equal(node.attestations.length, 1);
});

test('an answer the core would refuse is not kept: too deep, or a refused operation', async () => {
  const msg = new Uint8Array(32).fill(9);
  const deep = ots.newTimestamp(msg);
  let n = deep; for (let i = 0; i < 300; i++) n = ots.addOp(n, ots.SHA256);
  n.attestations.push({ kind: 'pending', uri: 'https://a.pool.opentimestamps.org' } as any);
  const fine = ots.newTimestamp(msg); fine.attestations.push({ kind: 'pending', uri: 'https://a.pool.opentimestamps.org' } as any);
  assert.equal(ots.coreUsable(deep), false);
  assert.equal(ots.coreUsable(fine), true);
  const odd = ots.newTimestamp(msg); ots.addOp(odd, { tag: 0xf2 } as any).attestations.push({ kind: 'pending', uri: 'x' } as any);
  assert.equal(ots.coreUsable(odd), false);
  assert.equal(ots.coreUsable(fine, { depth: 256, nodes: 0 }), false);
});

test('every fingerprint is anchored, however many are already batched (#2, item 5)', async () => {
  const { registry, store } = setup();
  const digests: string[] = [];
  for (let i = 0; i < 1200; i++) {
    const d = Buffer.from(sha256(Buffer.from('fingerprint ' + i))).toString('hex');
    digests.push(d); await registry.submit({ digest: d });
    if (i === 599) { while (await registry.recordPending()); await registry.seal(); while (await registry.stampNew()); }
  }
  while (await registry.recordPending());
  await registry.seal();
  for (let runs = 0; runs < 10 && await registry.stampNew(); runs++);
  for (const d of digests) assert.ok((await store.getFingerprint(d))!.batch_id, d + ' was never anchored');
  assert.equal((await store.unbatched(500)).length, 0);
});
