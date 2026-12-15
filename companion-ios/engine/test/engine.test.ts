// Loads the built engine in a bare JavaScript context (no Buffer, TextEncoder or crypto, like JavaScriptCore)
// and walks the app's whole path on signet and on the main network: key words, a coin, the 139-character line,
// a wallet-style signature, the receipt, timestamps from calendars, the header-checked receipt, a custody
// bundle carried by multi-part QR, the payee's check, and the backup file.
// Run from ../../core: node --import tsx --test ../companion-ios/engine/test/engine.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as bitcoin from 'bitcoinjs-lib';
import { Buffer } from 'buffer';
import { FakeChain, fund, fundKind, publishAndStamp, seed, shadow } from '../../../core/test/fixtures';
import { shadowIdentity, messageDigest, receiptDigest, signMessageCompact, stampDigest, verifyReceiptSignatures, type Receipt } from '../../../core/src/index';
import { bitcoinAttestations, writeDetached, type ProofNode } from '../../../core/src/ots';

const bundleJs = readFileSync(fileURLToPath(new URL('../../QProof/Resources/qproof-engine.js', import.meta.url)), 'utf8');
// A fresh context has only the language's own built-ins: no Buffer, TextEncoder, crypto or console.
const sandbox: Record<string, unknown> = {};
vm.createContext(sandbox);
vm.runInContext(bundleJs + ';globalThis.__engine = QProofEngine;', sandbox);
const engine = sandbox.__engine as {
  call(name: string, args: string): string; callAsync(id: string, name: string, args: string): void;
  takeResult(id: string): string | null; version: string;
};

function call<T = any>(name: string, args: unknown): T {
  const out = JSON.parse(engine.call(name, JSON.stringify(args)));
  if (!out.ok) throw new Error(out.error);
  return out.value as T;
}
const fails = (name: string, args: unknown): string => {
  const out = JSON.parse(engine.call(name, JSON.stringify(args)));
  assert.equal(out.ok, false, name + ' should fail');
  return out.error;
};
/** As Swift does it: start, let the job queue drain, take the result. */
let nextId = 0;
async function callAsync<T = any>(name: string, args: unknown): Promise<T> {
  const id = String(nextId++);
  engine.callAsync(id, name, JSON.stringify(args));
  await new Promise(r => setImmediate(r));
  const raw = engine.takeResult(id);
  assert.ok(raw, name + ' settled within the call');
  const out = JSON.parse(raw!);
  if (!out.ok) throw new Error(out.error);
  return out.value as T;
}
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const walletSigns = (line: string, priv: Uint8Array) => Buffer.from(signMessageCompact(messageDigest(line), priv, 39)).toString('base64');
/** What Swift passes for a check: the fake chain's transactions, Merkle branches and roots. */
const chainData = (chain: FakeChain, network: string) => ({
  network, tip: chain.tip,
  roots: Object.fromEntries([...chain.roots].map(([h, r]) => [String(h), hex(r)])),
  txs: Object.fromEntries([...chain.txs].map(([id, t]) => [id, t])),
});
const ISSUED = '2026-12-10T18:00:00Z';
const seedHex = hex(seed(7));

test('the bundle runs without Node globals', () => {
  assert.equal(typeof sandbox.Buffer, 'undefined');
  assert.equal(engine.version, 'engine-3');
});

test('key words round-trip, three to check, identity matches the core', () => {
  const words = call<string[]>('seedWords', { seedHex });
  assert.equal(words.length, 24);
  assert.equal(call('wordsToSeed', { words: words.join('  ').toUpperCase() }), seedHex);
  assert.match(fails('wordsToSeed', { words: words.slice(0, 23).join(' ') }), /24 valid/);
  const picks = call<number[]>('wordsToCheck', { randomHex: Array.from({ length: 64 }, (_, i) => (i * 7 % 256).toString(16).padStart(2, '0')).join('') });
  assert.equal(new Set(picks).size, 3);
  assert.ok(picks.every(p => p >= 1 && p <= 24), 'positions are 1-based');
  // New keys are SLH-DSA-SHA2-128f (the core's default); the fixtures' own keys stay ML-DSA-65 for speed.
  assert.equal(call('identity', { seedHex }).key_id, shadowIdentity(seed(7)).key_id);
});

for (const network of ['signet', 'mainnet'] as const) {
  test('commit with a wallet signature, refusals, outputs by address type (' + network + ')', async () => {
    const chain = new FakeChain();
    const coin = fund(chain, 3, 50_000, network);
    const info = call('inspectTx', { txHex: coin.hex, network });
    assert.equal(info.outputs[0].kind, 'p2wpkh');
    assert.ok(info.outputs[0].address.startsWith(network === 'mainnet' ? 'bc1q' : 'tb1q'));
    const prepared = call('prepare', { txHex: coin.hex, vout: 0, network, seedHex, issuedAt: ISSUED });
    assert.match(prepared.line, /^Q-Proof v5 [0-9a-f]{128}$/);
    assert.equal(prepared.claim.network, network);
    assert.match(prepared.note, /public key/);
    const { receipt, digest } = call<{ receipt: Receipt; digest: string }>('finish', { prepared, signature: ' ' + walletSigns(prepared.line, coin.priv) + '\n', seedHex });
    assert.ok(verifyReceiptSignatures(receipt, coin.hex, network).ok);
    // The digest to timestamp is the stamp digest, and an anchor for it attaches to the receipt.
    assert.equal(digest, stampDigest(receiptDigest(receipt)));
    const proofP = chain.stamp(digest);
    chain.mine(6);
    const proof = Buffer.from(await proofP).toString('base64');
    const anchored = call<Receipt>('attachAnchor', { receipt, proof });
    assert.equal(anchored.anchor?.digest, digest);
    assert.match(fails('finish', { prepared, signature: walletSigns(prepared.line, seed(4)), seedHex }), /not from this coin/);
    assert.match(fails('finish', { prepared, signature: walletSigns(prepared.line + 'x', coin.priv), seedHex }), /not from this coin/);
    const tx = new bitcoin.Transaction();
    tx.addInput(new Uint8Array(32).fill(9), 0);
    tx.addOutput(Uint8Array.from([0x51, 0x20, ...new Uint8Array(32).fill(1)]), 1000n);
    assert.match(fails('prepare', { txHex: tx.toHex(), vout: 0, network, seedHex, issuedAt: ISSUED }), /single-key/);
  });

  // The other single-key address types, through the bundle the apps ship: what the coin screen shows, the signed
  // line, the receipt, a timestamp and the header-checked result. Base headers; signMessageCompact adds the recovery id.
  for (const [type, header, kind, starts] of [
    ['p2pkh', 31, 'p2pkh', network === 'mainnet' ? /^1/ : /^[mn]/],
    ['p2pkh-uncompressed', 27, 'p2pkh', network === 'mainnet' ? /^1/ : /^[mn]/],
    ['p2sh-p2wpkh', 35, 'p2sh', network === 'mainnet' ? /^3/ : /^2/],
    ['p2sh-p2wpkh', 31, 'p2sh', network === 'mainnet' ? /^3/ : /^2/],
  ] as const) {
    test('commit a ' + type + ' coin, header ' + header + ' (' + network + ')', async () => {
      const chain = new FakeChain();
      const coin = fundKind(chain, 5, 40_000, type, network);
      chain.mine(6);
      const signs = (line: string, priv: Uint8Array) => Buffer.from(signMessageCompact(messageDigest(line), priv, header)).toString('base64');
      const [out] = call('inspectTx', { txHex: coin.hex, network }).outputs;
      assert.equal(out.kind, kind); // the apps offer Commit for this kind
      assert.match(out.address, starts);
      assert.equal(out.address, coin.payment.address);
      const prepared = call('prepare', { txHex: coin.hex, vout: 0, network, seedHex, issuedAt: ISSUED });
      assert.match(fails('finish', { prepared, signature: signs(prepared.line, seed(6)), seedHex }), /not from this coin/);
      let { receipt } = call<{ receipt: Receipt }>('finish', { prepared, signature: signs(prepared.line, coin.priv), seedHex });
      assert.equal(receipt.claim.address, out.address);
      receipt = await publishAndStamp(chain, receipt);
      const checked = await callAsync('checkReceipt', { known: [], receipt, txHex: coin.hex, chain: chainData(chain, network) });
      assert.equal(checked.ok, true);
      // On the main network made-up headers are never taken on trust (see below).
      assert.equal(checked.anchor, network === 'mainnet' ? 'unchecked' : 'confirmed', JSON.stringify(checked));
    });
  }

  test('a multisig behind a script address cannot be committed (' + network + ')', () => {
    const coin = fundKind(new FakeChain(), 5, 40_000, 'p2sh-multisig', network);
    const prepared = call('prepare', { txHex: coin.hex, vout: 0, network, seedHex, issuedAt: ISSUED });
    for (const header of [31, 35]) {
      const signature = Buffer.from(signMessageCompact(messageDigest(prepared.line), coin.priv, header)).toString('base64');
      fails('finish', { prepared, signature, seedHex });
    }
  });
}

test('timestamps: two calendars, then a block', () => {
  const digest = 'ab'.repeat(32);
  const nonceHex = '11'.repeat(16);
  const { submitHex } = call('otsBegin', { digestHex: digest, nonceHex });
  const submit = Uint8Array.from(Buffer.from(submitHex, 'hex'));
  const reply = (msg: Uint8Array, node: ProofNode) => hex(writeDetached(msg, node).subarray(65));
  const pa: ProofNode = { ops: [{ op: 'append', arg: new Uint8Array(4).fill(2), next: { ops: [{ op: 'sha256', next: { attest: [{ pending: 'https://a.pool.opentimestamps.org' }] } }] } }] };
  const pb: ProofNode = { ops: [{ op: 'prepend', arg: new Uint8Array(4).fill(5), next: { ops: [{ op: 'sha256', next: { attest: [{ pending: 'https://b.pool.opentimestamps.org' }] } }] } }] };
  const p1 = call<string>('otsAddReply', { proof: null, digestHex: digest, nonceHex, replyHex: reply(submit, pa) });
  const p2 = call<string>('otsAddReply', { proof: p1, digestHex: digest, nonceHex, replyHex: reply(submit, pb) });
  const pending = call<{ uri: string; msgHex: string }[]>('otsPending', { proof: p2 });
  assert.equal(pending.length, 2);
  const m = Uint8Array.from(Buffer.from(pending[0].msgHex, 'hex'));
  assert.equal(call('otsUpgrade', { proof: p2, msgHex: pending[0].msgHex, replyHex: reply(m, { attest: [{ pending: pending[0].uri }] }) }).changed, false);
  const up = call('otsUpgrade', { proof: p2, msgHex: pending[0].msgHex, replyHex: reply(m, { ops: [{ op: 'sha256', next: { attest: [{ bitcoin: 230_000 }] } }] }) });
  assert.equal(up.changed, true);
  assert.deepEqual(call('otsHeights', { proof: up.proof }), [230_000]);
});

test('signet: header-checked receipt, pass on by QR, the payee sees standing', async () => {
  const network = 'signet';
  const chain = new FakeChain();
  const coin = fund(chain, 3, 50_000, network);
  chain.mine();
  const me = call('identity', { seedHex });
  const prepared = call('prepare', { txHex: coin.hex, vout: 0, network, seedHex, issuedAt: ISSUED });
  let { receipt } = call<{ receipt: Receipt }>('finish', { prepared, signature: walletSigns(prepared.line, coin.priv), seedHex });

  const unstamped = await callAsync('checkReceipt', { known: [], receipt, txHex: coin.hex, chain: chainData(chain, network) });
  assert.equal(unstamped.ok && unstamped.anchor, 'none');
  receipt = await publishAndStamp(chain, receipt);
  assert.equal(call<number[]>('anchorHeights', { receipts: [receipt] }).length, 1);
  const stamped = await callAsync('checkReceipt', { known: [], receipt, txHex: coin.hex, chain: chainData(chain, network) });
  assert.equal(stamped.anchor, 'confirmed', JSON.stringify(stamped));
  // Without the phone's list of its other receipts for the output, no positive result.
  const { known: _k, ...noList } = { known: [], receipt, txHex: coin.hex, chain: chainData(chain, network) };
  assert.equal((await callAsync('checkReceipt', noList)).anchor, 'unchecked');
  // Public calendars attest on the main chain: the timestamp block is checked in `anchor` (the main network's
  // tip and roots), never in the test network's own headers, which have no such block.
  const heights = call<number[]>('anchorHeights', { receipts: [receipt] });
  const full = chainData(chain, network);
  const signetOnly = { ...full, roots: Object.fromEntries(Object.entries(full.roots).filter(([h]) => !heights.includes(Number(h)))) };
  const missing = await callAsync('checkReceipt', { known: [], receipt, txHex: coin.hex, chain: signetOnly });
  assert.notEqual(missing.anchor, 'confirmed');
  const anchor = { tip: full.tip, roots: Object.fromEntries(heights.map(h => [String(h), full.roots[String(h)]])) };
  const viaMain = await callAsync('checkReceipt', { known: [], receipt, txHex: coin.hex, chain: { ...signetOnly, anchor } });
  assert.equal(viaMain.anchor, 'confirmed', JSON.stringify(viaMain));
  const wrongRoot = { tip: full.tip, roots: Object.fromEntries(heights.map(h => [String(h), '00'.repeat(32)])) };
  assert.notEqual((await callAsync('checkReceipt', { known: [], receipt, txHex: coin.hex, chain: { ...signetOnly, anchor: wrongRoot } })).anchor, 'confirmed');

  const spend = new bitcoin.Transaction();
  spend.addInput(Buffer.from(coin.txid, 'hex').reverse(), 0);
  spend.addOutput(bitcoin.payments.p2wpkh({ pubkey: Buffer.alloc(33, 2), network: bitcoin.networks.testnet }).output!, 30_000n);
  spend.addOutput(coin.payment.output!, 19_000n);
  chain.addTx(spend);
  chain.mine(6);
  const payee = shadow(42).key_id;
  const { signed } = call('signSpend', {
    spendHex: spend.toHex(), seedHex, network, issuedAt: ISSUED,
    held: [{ txid: coin.txid, vout: 0, value_sats: 50_000, qproof_sats: 50_000, proof: { type: 'B', receipt } }],
    recipients: { '0': payee, '1': me.key_id },
  });
  // The bundle reveals the coin's public key, so it leaves the device only once the spend is in a block.
  const unconfirmed = chainData(chain, network);
  unconfirmed.txs[spend.getId()] = { hex: spend.toHex() };
  await assert.rejects(callAsync('releaseBundle', { signed, chain: unconfirmed, seedHex, known: [] }), /after the payment is confirmed/);
  const { bundle } = await callAsync('releaseBundle', { signed, chain: chainData(chain, network), seedHex, known: [] });
  assert.deepEqual(call<string[]>('bundleTxids', { bundle }).sort(), [coin.txid, spend.getId()].sort());

  const parts = call<string[]>('toQrParts', { text: JSON.stringify(bundle), maxData: 600 });
  assert.ok(parts.length > 1);
  assert.equal(call('fromQrParts', { parts: parts.slice(1) }), null);
  const received = JSON.parse(call<string>('fromQrParts', { parts: [...parts].reverse() }));

  const seen = await callAsync('checkBundle', { bundle: received, vout: 0, chain: chainData(chain, network), recipientKeyId: payee });
  assert.equal(seen.report.verdict, 'standing', seen.text);
  assert.equal(seen.report.output.standing_sats, 30_000);
  // A payment check binds the grant to an output this app holds. The payee's coin is spend:0; naming
  // another script (the funding coin's) as the one held makes the grant not count.
  // A Q-Day the user sets before the timestamp: the commitment no longer stands. At or after it, nothing changes.
  const early = await callAsync('checkBundle', { bundle: received, vout: 0, chain: { ...chainData(chain, network), qday: 0 }, recipientKeyId: payee });
  assert.notEqual(early.report.verdict, 'standing', early.text);
  const late = await callAsync('checkBundle', { bundle: received, vout: 0, chain: { ...chainData(chain, network), qday: 10_000 }, recipientKeyId: payee });
  assert.equal(late.report.verdict, 'standing', late.text);
  await assert.rejects(callAsync('checkBundle', { bundle: received, vout: 0, chain: { ...chainData(chain, network), qday: -1 }, recipientKeyId: payee }), /Bad Q-Day/);
  const owned = await callAsync('checkBundle', { bundle: received, vout: 0, chain: chainData(chain, network), recipientKeyId: payee, txid: spend.getId(), owned: [spend.getId() + ':0'] });
  assert.equal(owned.report.verdict, 'standing', owned.text);
  const notMine = await callAsync('checkBundle', { bundle: received, vout: 0, chain: chainData(chain, network), recipientKeyId: payee, txid: spend.getId(), owned: [coin.txid + ':0'] });
  assert.equal(notMine.report.verdict, 'invalid');
  const bad = JSON.parse(JSON.stringify(received));
  bad.link.transfer.outputs[0].qproof_sats = 50_000;
  assert.equal((await callAsync('checkBundle', { bundle: bad, vout: 0, chain: chainData(chain, network) })).report.verdict, 'invalid');
  // A stored resend checks each timestamp and sends only its path to the block; an opaque
  // payload in the timestamp field ('eA==' with the right digest) goes nowhere, and of two copies the dated one wins.
  const goodB = bundle.predecessors.find((p: any) => p.type === 'B');
  const junk = JSON.parse(JSON.stringify(goodB));
  junk.receipt.anchor = { type: 'opentimestamps', digest: goodB.receipt.anchor.digest, proof: 'eA==' };
  const resent = await callAsync('releaseStored', { bundle: { ...bundle, predecessors: [junk, goodB] }, txid: spend.getId(), chain: chainData(chain, network), seedHex, known: [] });
  const sentB = resent.bundle.predecessors.find((p: any) => p.type === 'B');
  assert.ok(sentB.receipt.anchor && sentB.receipt.anchor.proof !== 'eA==');
  assert.equal((await callAsync('checkBundle', { bundle: resent.bundle, vout: 0, chain: chainData(chain, network), recipientKeyId: payee })).report.verdict, 'standing');
  const opaque = await callAsync('releaseStored', { bundle: { ...bundle, predecessors: [junk] }, txid: spend.getId(), chain: chainData(chain, network), seedHex, known: [] });
  assert.equal(opaque.bundle.predecessors.find((p: any) => p.type === 'B').receipt.anchor, undefined);
  // Different branches may attest the same height. Preserve the actual root-checked path,
  // even if a different branch precedes it in the incoming proof.
  const d = Buffer.from(goodB.receipt.anchor.digest, 'hex');
  const original = bitcoinAttestations(Buffer.from(goodB.receipt.anchor.proof, 'base64'), d)[0];
  let valid: ProofNode = { attest: [{ bitcoin: original.height }] };
  for (const s of [...original.path!].reverse()) valid = { ops: [{ ...s, next: valid }] };
  assert.equal(valid.ops?.length, 1);
  const wrong: NonNullable<ProofNode['ops']>[number] = {
    op: 'append', arg: Uint8Array.of(23), next: { ops: [{ op: 'sha256', next: { attest: [{ bitcoin: original.height }] } }] },
  };
  for (const ops of [[wrong, ...valid.ops!], [...valid.ops!, wrong]]) {
    const mixed = structuredClone(goodB);
    mixed.receipt.anchor.proof = Buffer.from(writeDetached(d, { ops })).toString('base64');
    const out = await callAsync('releaseStored', { bundle: { ...bundle, predecessors: [mixed] }, txid: spend.getId(), chain: chainData(chain, network), seedHex, known: [] });
    const sent = out.bundle.predecessors.find((p: any) => p.type === 'B').receipt;
    assert.ok(sent.anchor, 'release retains the verified path');
    const kept = bitcoinAttestations(Buffer.from(sent.anchor.proof, 'base64'), d);
    assert.equal(kept.length, 1);
    assert.equal(kept[0].height, original.height);
    assert.deepEqual(Buffer.from(kept[0].message), Buffer.from(original.message));
    assert.equal((await callAsync('checkBundle', { bundle: out.bundle, vout: 0, chain: chainData(chain, network), recipientKeyId: payee })).report.verdict, 'standing');
  }
  // A receipt this phone holds for the same coin under another shadow key stops the handover.
  const rival = { ...goodB.receipt, claim: { ...goodB.receipt.claim, qproof_key: shadow(43).public_key } };
  await assert.rejects(callAsync('releaseStored', { bundle, txid: spend.getId(), chain: chainData(chain, network), seedHex, known: [rival] }), /another receipt/);
  await assert.rejects(callAsync('releaseStored', { bundle, txid: spend.getId(), chain: chainData(chain, network), seedHex }), /other receipts/);
});

test('mainnet: timestamps are not taken on trust', async () => {
  const chain = new FakeChain();
  const coin = fund(chain, 3, 50_000, 'mainnet');
  chain.mine();
  const prepared = call('prepare', { txHex: coin.hex, vout: 0, network: 'mainnet', seedHex, issuedAt: ISSUED });
  let { receipt } = call<{ receipt: Receipt }>('finish', { prepared, signature: walletSigns(prepared.line, coin.priv), seedHex });
  receipt = await publishAndStamp(chain, receipt);
  const view = await callAsync('checkReceipt', { known: [], receipt, txHex: coin.hex, chain: chainData(chain, 'mainnet') });
  assert.equal(view.ok, true);
  assert.equal(view.anchor, 'unchecked');
  // With validated headers the main network is checked, never trusted: a timestamp naming a block these headers
  // don't reach is not "confirmed", and fetched roots alone count for nothing.
  const checked = await callAsync('checkReceipt', { known: [], receipt, txHex: coin.hex, chain: { ...chainData(chain, 'mainnet'), headers: [] } });
  assert.equal(checked.ok, true);
  assert.notEqual(checked.anchor, 'confirmed');
});

test('mainnet headers: checkpoint, rebuilt from block data, junk refused', () => {
  const cp = '0040bf31bfddb3ed4ce890a6cd46f25dfc6c8b324096898e894c01000000000000000000a65c6dc9d964e093e833374e7905849eef42f34000bc039f960f9e2d8c4d5edc6012096ba3f00117c42a2697';
  const h = Buffer.from(cp, 'hex');
  const block = { version: h.readUInt32LE(0), previousblockhash: Buffer.from(h.subarray(4, 36)).reverse().toString('hex'),
    merkle_root: Buffer.from(h.subarray(36, 68)).reverse().toString('hex'), timestamp: h.readUInt32LE(68), bits: h.readUInt32LE(72), nonce: h.readUInt32LE(76) };
  assert.deepEqual(call('headersFromBlocks', { blocks: [block] }), [cp]);
  assert.deepEqual(call('mainnetCheckpoint', {}), { height: 977_760 });
  // Blocks before the checkpoint (issue #2): the run of headers to fetch reaches the next pinned block.
  assert.deepEqual(call('historyRange', { height: 975_743 }), { range: { start: 975_743, count: 2 } });
  assert.deepEqual(call('historyRange', { height: 10 }), { range: { start: 10, count: 2007 } });
  assert.deepEqual(call('historyRange', { height: 977_760 }), { range: null });
  assert.deepEqual(call('validateHeaders', { headers: [] }), { tip: 977_760 });
  assert.match(fails('validateHeaders', { headers: [cp] }), /does not link/);
  // An invalid offer never replaces the held chain; equal work keeps what is held.
  assert.deepEqual(call('selectHeaders', { held: [], offered: [cp] }), { headers: [], tip: 977_760, switched: false });
  assert.deepEqual(call('selectHeaders', { held: [cp], offered: [] }), { headers: [], tip: 977_760, switched: false });
});

test('a stored bundle is released again only for its own spend', async () => {
  const chain = new FakeChain();
  const bundle = { link: { transfer: { txid: 'aa'.repeat(32), network: 'signet' } }, predecessors: [] };
  await assert.rejects(callAsync('releaseStored', { bundle, txid: 'bb'.repeat(32), chain: chainData(chain, 'signet'), seedHex, known: [] }), /another payment/);
  await assert.rejects(callAsync('releaseStored', { bundle, txid: 'aa'.repeat(32), chain: chainData(chain, 'testnet4'), seedHex, known: [] }), /another network/);
  await assert.rejects(callAsync('releaseStored', { bundle, txid: 'aa'.repeat(32), chain: chainData(chain, 'signet'), seedHex, known: [] }), /after the payment is confirmed/);
});

test('backup: sealed and opened per network and key', () => {
  const items = { 'qproof-companion-coins': JSON.stringify([{ txid: 'ab', vout: 0 }]) };
  const text = call<string>('backupSeal', { seedHex, network: 'signet', items, createdAt: ISSUED, nonceHex: '33'.repeat(24) });
  assert.ok(text.startsWith('QPROOF-BACKUP-1:'));
  assert.deepEqual(call('backupOpen', { text, seedHex, network: 'signet' }), items);
  assert.match(fails('backupOpen', { text, seedHex, network: 'mainnet' }), /switch to that network/);
  assert.match(fails('backupOpen', { text, seedHex: hex(seed(8)), network: 'signet' }), /different Q-Proof key/);
  const env = JSON.parse(text.slice('QPROOF-BACKUP-1:'.length));
  env.ciphertext = Buffer.from(Buffer.from(env.ciphertext, 'base64').map((b, i) => (i === 3 ? b ^ 1 : b))).toString('base64');
  assert.match(fails('backupOpen', { text: 'QPROOF-BACKUP-1:' + JSON.stringify(env), seedHex, network: 'signet' }), /could not be opened/);
});

test('coin files: sealed per network and key, committing, and tamper-evident', () => {
  const key = '11'.repeat(32);
  const text = JSON.stringify([{ txid: 'ab', vout: 0, note: 'é ✓' }]);
  const r1 = '22'.repeat(44), r2 = '23'.repeat(32) + '22'.repeat(12);
  const sealed = call<string>('coinsSeal', { keyHex: key, network: 'signet', text, randomHex: r1 });
  assert.ok(sealed.startsWith('QPC2:'));
  assert.ok(!sealed.includes('ab'));
  assert.equal(call('coinsOpen', { keyHex: key, network: 'signet', sealed }), text);
  // The same nonce with a fresh salt gives unrelated output.
  const again = call<string>('coinsSeal', { keyHex: key, network: 'signet', text, randomHex: r2 });
  assert.notEqual(again.slice(60), sealed.slice(60));
  assert.equal(call('coinsOpen', { keyHex: key, network: 'signet', sealed: again }), text);
  assert.match(fails('coinsOpen', { keyHex: '12'.repeat(32), network: 'signet', sealed }), /different key/);
  assert.match(fails('coinsOpen', { keyHex: key, network: 'mainnet', sealed }), /different key/);
  const raw = Buffer.from(sealed.slice(5), 'base64');
  const flip = (i: number) => 'QPC2:' + Buffer.from(raw.map((b, j) => (j === i ? b ^ 1 : b))).toString('base64');
  assert.match(fails('coinsOpen', { keyHex: key, network: 'signet', sealed: flip(raw.length - 1) }), /changed/);
  assert.match(fails('coinsOpen', { keyHex: key, network: 'signet', sealed: flip(80) }), /changed/);   // nonce
  assert.match(fails('coinsOpen', { keyHex: key, network: 'signet', sealed: flip(40) }), /different key/);   // commitment
  assert.match(fails('coinsOpen', { keyHex: key, network: 'signet', sealed: flip(0) }), /different key/);   // salt
  assert.match(fails('coinsOpen', { keyHex: key, network: 'signet', sealed: 'QPC2:AAAA' }), /damaged/);
  assert.match(fails('coinsOpen', { keyHex: key, network: 'signet', sealed: text }), /not a sealed/);
  assert.match(fails('coinsSeal', { keyHex: key, network: 'signet', text, randomHex: '22'.repeat(43) }), /Expected 44 bytes/);
});
