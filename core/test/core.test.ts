import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'buffer';
import {
  MAX_CANDIDATES, defaultPolicy, policyAsOf,
  allocate, bitcoinAttestations, bitsFromTarget, bundleSource, canonical, custodyDigest, fromHex, receiptDigest, retargetBits, rootStanding,
  targetFromBits, ValidatedHeaderChain, verifyAnchor, bindingText, messageDigest, keyId, verifyCustody, verifyReceiptSignatures, writeDetached, type Proof,
  fingerprintHex, deriveSalt, sha256Hex, sha3_256, stampDigest,
} from '../src/index';
import { kmac256 } from '@noble/hashes/sha3-addons';
import { FakeChain, TEST_ALG, fund, makeReceipt, makeReceiptV4, makeReceiptV5, policy, publish, publishAndStamp, seed, shadow, spend } from './fixtures';

/** A cutoff at or above every test chain's tip: "standing as of now" (S5 needs a cutoff). */
const NOW = 1_000_000;
const txHexOf = (c: FakeChain) => async (id: string) => (await c.transaction(id))?.hex ?? null;

test('INV 1: canonical JSON is fixed-form and refuses ambiguity', () => {
  assert.equal(canonical({ b: 1, a: [true, null, 'x'] }), '{"a":[true,null,"x"],"b":1}');
  assert.throws(() => canonical(1.5));
  assert.throws(() => canonical(-0));
  assert.throws(() => canonical('\uD800'));
  assert.throws(() => canonical(new Date()));
  assert.throws(() => canonical(JSON.parse('{"__proto__":1}')));
});

test('INV 5: a receipt verifies, and every tampering breaks it', () => {
  const c = new FakeChain();
  const out = fund(c, 7, 50_000);
  const r = makeReceipt(out, 31);
  assert.equal(verifyReceiptSignatures(r, out.hex, 'mainnet').ok, true);
  const bad = structuredClone(r);
  bad.claim.value_sats = 50_001;
  assert.equal(verifyReceiptSignatures(bad, out.hex, 'mainnet').ok, false);
  const otherKey = structuredClone(r);
  otherKey.claim.qproof_key = shadow(32).public_key;
  assert.equal(verifyReceiptSignatures(otherKey, out.hex, 'mainnet').ok, false);
  assert.equal(verifyReceiptSignatures({ ...r, qproof_signature: makeReceipt(out, 33).qproof_signature }, out.hex, 'mainnet').ok, false);
});

test('INV 4: network separation, both ways', () => {
  const c = new FakeChain();
  const t = fund(c, 8, 10_000, 'testnet4');
  const r = makeReceipt(t, 31, 'testnet4');
  assert.equal(verifyReceiptSignatures(r, t.hex, 'testnet4').ok, true);
  assert.equal(verifyReceiptSignatures(r, t.hex, 'mainnet').ok, false);
  assert.equal(verifyReceiptSignatures(r, t.hex, 'signet').ok, false);
  const m = fund(c, 9, 10_000, 'mainnet');
  assert.equal(verifyReceiptSignatures(makeReceipt(m, 31), m.hex, 'testnet4').ok, false);
});

test('INV 6, INV 9: an anchor height is derived from the proof and headers, never copied', async () => {
  const c = new FakeChain();
  const out = fund(c, 7, 50_000);
  c.mine(6);
  const r = await publishAndStamp(c, makeReceipt(out, 31));
  const a = await verifyAnchor(r, c.headers, 6);
  assert.deepEqual(a, { ok: true, height: 7, unchecked: null });
  // A forged height hint changes nothing; the derived height stays 7.
  const hinted = { ...r, anchor: { ...r.anchor!, bitcoin_block_height: 1 } };
  assert.deepEqual(await verifyAnchor(hinted, c.headers, 6), { ok: true, height: 7, unchecked: null });
  // A proof that is just a string, with a correct digest, proves nothing (the earlier code accepted it).
  const junk = { ...r, anchor: { type: 'opentimestamps' as const, digest: receiptDigest(r), proof: 'eA==', bitcoin_block_height: 1 } };
  assert.equal((await verifyAnchor(junk, c.headers, 6)).ok, false);
  // Not yet buried deep enough.
  assert.equal((await verifyAnchor(r, c.headers, 100)).ok, false);
});

test('INV 7: SHA-1 and other weak or unusual operations are refused', () => {
  const d = fromHex(receiptDigest(makeReceipt(fund(new FakeChain(), 7, 1000), 31)));
  const proof = writeDetached(d, { attest: [{ bitcoin: 5 }] });
  assert.equal(bitcoinAttestations(proof, d).length, 1);
  const sha1 = Uint8Array.from([...proof.subarray(0, proof.length - 4), 0x02, 0x00, ...proof.subarray(proof.length - 3)]);
  assert.throws(() => bitcoinAttestations(sha1, d));
  assert.throws(() => bitcoinAttestations(proof, new Uint8Array(32)), /another digest/);
});

test('THM 1: an attacker receipt made after the honest anchor never gets standing', async () => {
  const c = new FakeChain();
  const out = fund(c, 7, 50_000);
  c.mine(6);
  const honest = await publishAndStamp(c, makeReceipt(out, 31)); // anchored at 7
  // Q-Day: attacker recovers the secp256k1 key and binds the output to its own shadow key, anchored later.
  const attacker = await publishAndStamp(c, makeReceipt(out, 66, 'mainnet', '2020-01-01T00:00:00Z'));
  const v = await rootStanding(attacker, out.hex, c.fundingHeight(out.txid), await c.receiptsFor(out.txid, 0), c.headers, policy(NOW));
  assert.equal(v.status, 'superseded');
  const h = await rootStanding(honest, out.hex, c.fundingHeight(out.txid), await c.receiptsFor(out.txid, 0), c.headers, policy(NOW));
  assert.equal(h.status, 'standing'); // THM 2
  // With a cutoff below the attacker's anchor, the attacker fails even if the source omits the honest receipt.
  const alone = { receipts: [attacker], complete: false };
  assert.equal((await rootStanding(attacker, out.hex, c.fundingHeight(out.txid), alone, c.headers, policy(10))).status, 'after-cutoff');
  // Without a cutoff and without a complete source, nothing is claimed.
  assert.equal((await rootStanding(attacker, out.hex, c.fundingHeight(out.txid), alone, c.headers, policy())).status, 'conflicts-unknown');
});

test('S2, S3: unanchored and same-block receipts', async () => {
  const c = new FakeChain();
  const out = fund(c, 7, 50_000);
  c.mine(6);
  const unanchored = makeReceipt(out, 31);
  publish(c, unanchored);
  assert.equal((await rootStanding(unanchored, out.hex, c.fundingHeight(out.txid), await c.receiptsFor(out.txid, 0), c.headers, policy(NOW))).status, 'unanchored');
  // Two keys stamped in the same block: neither stands, whatever issue times they claim (INV 12).
  const a = makeReceipt(out, 41, 'mainnet', '2001-01-01T00:00:00Z');
  const b = makeReceipt(out, 42, 'mainnet', '2030-01-01T00:00:00Z');
  const pa = c.stamp(receiptDigest(a)), pb = c.stamp(receiptDigest(b));
  c.mine(6);
  for (const [r, p] of [[a, await pa], [b, await pb]] as const)
    publish(c, { ...r, anchor: { type: 'opentimestamps', digest: receiptDigest(r), proof: Buffer.from(p).toString('base64') } });
  const all = await c.receiptsFor(out.txid, 0);
  for (const r of all.receipts.slice(1)) assert.equal((await rootStanding(r, out.hex, c.fundingHeight(out.txid), all, c.headers, policy(NOW))).status, 'tied');
});

async function honestChain() {
  const c = new FakeChain();
  const out = fund(c, 7, 50_000);
  c.mine(6);
  const r = await publishAndStamp(c, makeReceipt(out, 31));
  const proofB: Proof = { type: 'B', receipt: r };
  const s1 = spend(c, [{ txid: out.txid, vout: 0, value: 50_000, qproof_sats: 50_000, proof: proofB }], [30_000, 19_000], 31, [shadow(32).key_id, shadow(31).key_id]);
  c.mine(6);
  c.proofs.set(custodyDigest(s1.link), { type: 'C', link: s1.link });
  return { c, out, r, proofB, s1 };
}

test('THM 3: an honest chain has standing; its numbers are the verified ones', async () => {
  const { c, s1 } = await honestChain();
  const rep = await verifyCustody(s1.link, c, policy(NOW), { txid: s1.txid, vout: 0, recipient_key_id: shadow(32).key_id });
  assert.equal(rep.verdict, 'standing');
  assert.deepEqual(rep.output, { vout: 0, value_sats: 30_000, claimed_qproof_sats: 30_000, standing_sats: 30_000, recipient_key_id: shadow(32).key_id });
  assert.equal(rep.as_of_height, 7);
  // Second hop.
  const s2 = spend(c, [{ txid: s1.txid, vout: 0, value: 30_000, qproof_sats: 30_000, proof: { type: 'C', link: s1.link } }], [29_000], 32, [shadow(33).key_id]);
  c.mine(6);
  const rep2 = await verifyCustody(s2.link, c, policy(NOW), { txid: s2.txid, vout: 0 });
  assert.equal(rep2.verdict, 'standing');
  assert.equal(rep2.depth, 2);
});

test('C1 reproduced and closed: an attacker chain re-rooted after Q-Day is "signed", never "standing"', async () => {
  const { c, out } = await honestChain();
  // The attacker makes its own receipt for the already-receipted output and a link from it.
  const forged = await publishAndStamp(c, makeReceipt(out, 66));
  const evil = spend(c, [{ txid: out.txid, vout: 0, value: 50_000, qproof_sats: 50_000, proof: { type: 'B', receipt: forged } }], [49_000], 66, [shadow(67).key_id]);
  c.mine(6);
  const rep = await verifyCustody(evil.link, c, policy(NOW), { txid: evil.txid, vout: 0 });
  assert.equal(rep.verdict, 'signed');
  assert.equal(rep.output!.standing_sats, 0);
  assert.equal(rep.roots[0].status, 'superseded');
});

test('H6: custody does not pass through an unconfirmed (or replaced) transaction', async () => {
  const { c, proofB, out } = await honestChain();
  // A second, conflicting spend of the same output, never mined.
  const ghost = spend(c, [{ txid: out.txid, vout: 0, value: 50_000, qproof_sats: 50_000, proof: proofB }], [49_500], 31, [shadow(40).key_id]);
  const rep = await verifyCustody(ghost.link, c, policy(NOW), { txid: ghost.txid, vout: 0 });
  assert.equal(rep.verdict, 'signed');
  assert.ok(rep.roots.some(r => r.status === 'unconfirmed'));
});

test('INV 15: a proof never vouches for another transaction or recipient', async () => {
  const { c, s1 } = await honestChain();
  assert.equal((await verifyCustody(s1.link, c, policy(NOW), { txid: 'ab'.repeat(32), vout: 0 })).verdict, 'invalid');
  assert.equal((await verifyCustody(s1.link, c, policy(NOW), { txid: s1.txid, vout: 0, recipient_key_id: shadow(99).key_id })).verdict, 'invalid');
});

test('INV 13: a link that inflates any amount is invalid', async () => {
  const { c, s1 } = await honestChain();
  const inflated = structuredClone(s1.link);
  inflated.transfer.outputs[1].qproof_sats += 1;
  assert.equal((await verifyCustody(inflated, c, policy(NOW), { txid: s1.txid, vout: 0 })).verdict, 'invalid');
});

test('INV 14: fan-in with one root lacking standing gives "partial", standing ≤ claimed', async () => {
  const c = new FakeChain();
  const a = fund(c, 7, 40_000, 'mainnet', 1);
  const b = fund(c, 8, 20_000, 'mainnet', 2);
  c.mine(6);
  const ra = await publishAndStamp(c, makeReceipt(a, 31));
  const rb = makeReceipt(b, 31); // never stamped
  publish(c, rb);
  const s = spend(c, [
    { txid: a.txid, vout: 0, value: 40_000, qproof_sats: 40_000, proof: { type: 'B', receipt: ra } },
    { txid: b.txid, vout: 0, value: 20_000, qproof_sats: 20_000, proof: { type: 'B', receipt: rb } },
  ], [55_000, 4_000], 31, [shadow(32).key_id, null]);
  c.mine(6);
  const rep = await verifyCustody(s.link, c, policy(NOW), { txid: s.txid, vout: 0 });
  assert.equal(rep.verdict, 'partial');
  assert.equal(rep.output!.claimed_qproof_sats, 55_000);
  assert.equal(rep.output!.standing_sats, 40_000);
});

test('allocate is monotone in its total (the lemma behind INV 14)', () => {
  for (let trial = 0; trial < 2000; trial++) {
    const v = Array.from({ length: 1 + (trial % 6) }, (_, i) => 1 + ((trial * 7919 + i * 104729) % 1000));
    const t1 = (trial * 31) % 4000, t2 = t1 + ((trial * 17) % 500);
    const a = allocate(v, t1), b = allocate(v, t2);
    a.forEach((x, i) => assert.ok(x <= b[i] && b[i] <= v[i] && x >= 0));
    assert.equal(a.reduce((s, x) => s + x, 0), Math.min(t1, v.reduce((s, x) => s + x, 0)));
  }
});

test('bundles never declare completeness', async () => {
  const { c, s1, proofB } = await honestChain();
  const src = bundleSource({ link: s1.link, predecessors: [proofB] }, { ...c, headers: c.headers, transaction: id => c.transaction(id), linksFor: id => c.linksFor(id), proof: async () => null, receiptsFor: async (t, v) => ({ ...(await c.receiptsFor(t, v)), complete: false }) });
  const rep = await verifyCustody(s1.link, src, policy(), { txid: s1.txid, vout: 0 });
  assert.equal(rep.verdict, 'signed');
  assert.equal(rep.roots[0].status, 'conflicts-unknown');
  const withCutoff = await verifyCustody(s1.link, src, policy(100), { txid: s1.txid, vout: 0 });
  assert.equal(withCutoff.verdict, 'standing');
});

test('INV 8: compact difficulty encoding and Bitcoin retarget', () => {
  for (const bits of [0x1d00ffff, 0x1b0404cb, 0x17034219, 0x1802f1a2]) assert.equal(bitsFromTarget(targetFromBits(bits)), bits);
  assert.equal(retargetBits(0x1d00ffff, 0, 14 * 24 * 3600 * 10), 0x1d00ffff); // clamped at the limit
  assert.equal(retargetBits(0x1b0404cb, 0, 14 * 24 * 3600), 0x1b0404cb); // exact period: unchanged
  assert.equal(retargetBits(0x1b0404cb, 0, 1), bitsFromTarget(targetFromBits(0x1b0404cb) / 4n)); // clamped at a factor of 4
});

test('INV 8: a header chain from the genesis checkpoint accepts block 1 and refuses forgeries', () => {
  const genesis = '0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a29ab5f49ffff001d1dac2b7c';
  const block1 = '010000006fe28c0ab6f1b372c1a6a246ae63f74f931e8365e15a089c68d6190000000000982051fd1e4ba744bbbe680e1fee14677ba1a3c3540bf7b1cdb606e857233e0e61bc6649ffff001d01e36299';
  const chain = new ValidatedHeaderChain({ height: 0, header: genesis }, '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f');
  const forged = block1.slice(0, 152) + '00000000';
  assert.throws(() => chain.append([forged]), /proof of work/);
  const easier = block1.slice(0, 144) + 'ffff7f20' + block1.slice(152);
  assert.throws(() => chain.append([easier]), /difficulty/);
  chain.append([block1]);
  assert.equal(chain.tip, 1);
});

test('compatibility: receipts made by the shipped apps (v2 format) verify unchanged', async () => {
  const { makeReceipt: shipped } = await import('../../cloud/test/helpers');
  const { receipt, hex } = shipped();
  assert.equal(verifyReceiptSignatures(receipt as any, hex, 'mainnet').ok, true);
});

test('3.1 fixed: flooding an output with receipts can deny standing, never grant it', async () => {
  const c = new FakeChain();
  const out = fund(c, 7, 50_000);
  c.mine(6);
  const honest = await publishAndStamp(c, makeReceipt(out, 31));
  const attacker = await publishAndStamp(c, makeReceipt(out, 66));
  // Junk receipts (valid signatures, attacker keys, no timestamps), placed ahead of the owner's.
  const junk = Array.from({ length: MAX_CANDIDATES }, (_, i) => makeReceipt(out, 66, 'mainnet', `2026-12-09T10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`));
  for (const order of [[...junk, honest, attacker], [honest, ...junk, attacker], [attacker, ...junk, honest]]) {
    const set = { receipts: order, complete: true };
    for (const r of [attacker, honest]) {
      const v = await rootStanding(r, out.hex, c.fundingHeight(out.txid), set, c.headers, policy(NOW));
      assert.notEqual(v.status, 'standing'); // more than MAX_CANDIDATES: nobody stands, in any order
    }
  }
  // Within the limit, order never matters (INV 12) and only the owner stands (INV 11).
  const small = [...junk.slice(0, 200), honest, attacker];
  for (const order of [small, [...small].reverse()]) {
    const set = { receipts: order, complete: true };
    assert.equal((await rootStanding(attacker, out.hex, c.fundingHeight(out.txid), set, c.headers, policy(NOW))).status, 'superseded');
    assert.equal((await rootStanding(honest, out.hex, c.fundingHeight(out.txid), set, c.headers, policy(NOW))).status, 'standing');
  }
});

test('3.2 fixed: a competitor this verifier cannot check is unknown evidence, never absence', async () => {
  const c = new FakeChain();
  const out = fund(c, 7, 50_000);
  c.mine(6);
  await publishAndStamp(c, makeReceipt(out, 31)); // owner, anchored at 7
  const attacker = await publishAndStamp(c, makeReceipt(out, 66)); // anchored at 14
  // A header source that starts after the owner's block (a recent checkpoint).
  const late = { kind: 'trusted' as const, merkleRootAt: async (h: number) => (h < 10 ? null : c.roots.get(h) ?? null), tipHeight: c.headers.tipHeight };
  const v = await rootStanding(attacker, out.hex, c.fundingHeight(out.txid), await c.receiptsFor(out.txid, 0), late, policy(NOW));
  assert.equal(v.status, 'conflicts-unknown');
  // A receipt served without its timestamp is still a competitor once the same receipt arrives with one.
  const stripped = (await c.receiptsFor(out.txid, 0)).receipts.map(r => (r.claim.qproof_key === shadow(31).public_key ? { ...r, anchor: undefined } : r))
    .map(r => (r.anchor === undefined ? (({ anchor, ...rest }) => rest)(r as any) : r));
  const both = { receipts: [...stripped, ...(await c.receiptsFor(out.txid, 0)).receipts], complete: true };
  assert.equal((await rootStanding(attacker, out.hex, c.fundingHeight(out.txid), both, c.headers, policy(NOW))).status, 'superseded');
});

test('3.3, 3.4 fixed: mainnet refuses trusted headers; no policy lets unconfirmed spends pass', async () => {
  const { c, s1 } = await honestChain();
  const strict = defaultPolicy('mainnet');
  assert.match((await verifyCustody(s1.link, c, strict, { txid: s1.txid, vout: 0 })).reason!, /validated headers/);
  for (const bad of [{ minConfirmations: 0 }, { minAnchorDepth: 0 }, { maxWork: -1 }, { cutoffHeight: 1.5 }])
    assert.equal((await verifyCustody(s1.link, c, { ...policy(NOW), ...bad } as any, { txid: s1.txid, vout: 0 })).verdict, 'invalid');
});

test('3.5 fixed: work is bounded by one budget', async () => {
  const { c, s1 } = await honestChain();
  const rep = await verifyCustody(s1.link, c, { ...policy(NOW), maxWork: 2 }, { txid: s1.txid, vout: 0 });
  assert.equal(rep.verdict, 'invalid');
  assert.match(rep.reason!, /budget/);
});

test('3.6 fixed: two signed transfers of the same coins in one transaction invalidate each other (INV 22)', async () => {
  const { c, s1 } = await honestChain();
  const twin = structuredClone(s1.link);
  twin.transfer.outputs[0].recipient_key_id = shadow(77).key_id;
  twin.transfer.issued_at = '2026-12-09T12:00:00Z';
  const { shadowSign, custodyContext } = await import('../src/index');
  twin.signature = shadowSign(new Uint8Array(32).fill(31), twin.transfer, custodyContext(twin.transfer), TEST_ALG);
  c.proofs.set(custodyDigest(twin), { type: 'C', link: twin });
  for (const l of [s1.link, twin]) assert.equal((await verifyCustody(l, c, policy(NOW), { txid: s1.txid, vout: 0 })).verdict, 'invalid');
});

test('3.7 fixed: with a cutoff, the output itself must be confirmed by the cutoff', async () => {
  const c = new FakeChain();
  c.mine(20);
  const out = fund(c, 7, 50_000); // confirmed at 21
  c.mine(6);
  const r = await publishAndStamp(c, makeReceipt(out, 31));
  const set = await c.receiptsFor(out.txid, 0);
  assert.equal((await rootStanding(r, out.hex, c.fundingHeight(out.txid), set, c.headers, policy(10))).status, 'after-cutoff');
  assert.equal((await rootStanding(r, out.hex, c.fundingHeight(out.txid), set, c.headers, policy(40))).status, 'standing');
});

test('INV 5 (v4): a wallet-signed message receipt verifies, and every tampering breaks it', () => {
  const c = new FakeChain();
  const out = fund(c, 9, 70_000);
  const r39 = makeReceiptV4(out, 41, 'mainnet', 39);
  const r31 = makeReceiptV4(out, 41, 'mainnet', 31);
  assert.equal(verifyReceiptSignatures(r39, out.hex, 'mainnet').ok, true, 'BIP-137 P2WPKH header');
  assert.equal(verifyReceiptSignatures(r31, out.hex, 'mainnet').ok, true, 'Electrum compressed header');
  // The signed text is one line and names the shadow key only by fingerprint.
  const text = bindingText(r39.claim);
  assert.match(text, /^Q-Proof v4 [0-9a-f]{64}$/, 'one short ASCII line carrying the claim hash');
  assert.equal(text.length, 75, 'fits every wallet message box, Coldcard (240) included');
  assert.notEqual(bindingText({ ...r39.claim, qproof_key: shadow(42).public_key }), text, 'the hash covers the shadow key');
  // Any changed claim field breaks the Bitcoin signature (or the shadow one).
  for (const [k, v] of [['value_sats', 70_001], ['vout', 1], ['issued_at', '2026-12-09T10:00:01Z'], ['network', 'testnet4']] as const) {
    const bad = structuredClone(r39); (bad.claim as any)[k] = v;
    assert.equal(verifyReceiptSignatures(bad, out.hex, 'mainnet').ok, false, k);
  }
  // A different shadow key in the claim: the fingerprint no longer matches what the wallet signed.
  const swapped = structuredClone(r39); swapped.claim.qproof_key = shadow(42).public_key;
  assert.equal(verifyReceiptSignatures(swapped, out.hex, 'mainnet').ok, false);
  // Another key's signature over the same text does not control this output.
  const other = fund(c, 10, 70_000);
  const stolen = structuredClone(r39);
  stolen.bitcoin_signature = makeReceiptV4({ ...other, txid: out.txid, vout: out.vout, value: out.value, payment: out.payment, hex: out.hex }, 41).bitcoin_signature;
  assert.equal(verifyReceiptSignatures(stolen, out.hex, 'mainnet').ok, false);
  // Header changed between the two accepted forms: the shadow signature covers the exact string, so it fails.
  const flipped = structuredClone(r39);
  const sig = Buffer.from(flipped.bitcoin_signature, 'base64'); sig[0] = sig[0] === 39 ? 31 : sig[0] - 8;
  flipped.bitcoin_signature = sig.toString('base64');
  assert.equal(verifyReceiptSignatures(flipped, out.hex, 'mainnet').ok, false);
  // Uncompressed (27-30) and P2SH-wrapped (35-38) headers are refused.
  for (const h of [27, 35]) assert.equal(verifyReceiptSignatures(makeReceiptV4(out, 41, 'mainnet', h), out.hex, 'mainnet').ok, false, 'header ' + h);
  // Older formats keep requiring BIP-322.
  const tout = fund(c, 11, 70_000, 'testnet4');
  const v3 = makeReceipt(tout, 41, 'testnet4');
  assert.equal(verifyReceiptSignatures(v3, tout.hex, 'testnet4').ok, true);
  const v3msg = structuredClone(v3); v3msg.bitcoin_signature = makeReceiptV4(tout, 41, 'testnet4').bitcoin_signature;
  assert.equal(verifyReceiptSignatures(v3msg, tout.hex, 'testnet4').ok, false);
  // v4 also works off mainnet.
  assert.equal(verifyReceiptSignatures(makeReceiptV4(tout, 41, 'testnet4'), tout.hex, 'testnet4').ok, true);
  // Garbage never throws.
  for (const g of ['', 'x', 'A'.repeat(88), '=' .repeat(88)]) {
    const bad = structuredClone(r39); bad.bitcoin_signature = g;
    assert.equal(verifyReceiptSignatures(bad, out.hex, 'mainnet').ok, false);
  }
  assert.equal(messageDigest('').length, 32);
});

test('option A: standing needs a cutoff; policyAsOf uses the declared Q-Day or the validated tip', async () => {
  const c = new FakeChain();
  const out = fund(c, 61, 40_000);
  const honest = await publishAndStamp(c, makeReceipt(out, 62));
  const cands = await c.receiptsFor(out.txid, 0);
  assert.equal(cands.complete, true);
  // A complete source alone no longer grants standing.
  assert.equal((await rootStanding(honest, out.hex, c.fundingHeight(out.txid), cands, c.headers, policy())).status, 'conflicts-unknown');
  const asOfTip = await policyAsOf('mainnet', c.headers);
  assert.equal(asOfTip.cutoffHeight, await c.headers.tipHeight());
  assert.equal((await rootStanding(honest, out.hex, c.fundingHeight(out.txid), cands, c.headers, { ...asOfTip, allowTrustedHeaders: true })).status, 'standing');
  assert.equal((await policyAsOf('mainnet', c.headers, 1)).cutoffHeight, 1);
  assert.equal((await policyAsOf('mainnet', { kind: 'validated', merkleRootAt: async () => null, tipHeight: async () => { throw new Error('offline'); } })).cutoffHeight, null);
});

test('a damaged copy of a timestamp never hides the good copy (rootStanding dedupe)', async () => {
  const c = new FakeChain();
  const out = fund(c, 7, 50_000);
  c.mine(6);
  const honest = await publishAndStamp(c, makeReceipt(out, 31));
  const attacker = await publishAndStamp(c, makeReceipt(out, 66, 'mainnet', '2020-01-01T00:00:00Z'));
  const damaged = structuredClone(honest);
  damaged.anchor!.digest = '00'.repeat(32);
  for (const order of [[damaged, honest], [honest, damaged]]) {
    const v = await rootStanding(attacker, out.hex, c.fundingHeight(out.txid), { receipts: order, complete: false }, c.headers, policy(NOW));
    assert.equal(v.status, 'superseded');
  }
});

test('a link signed by an unrelated key cannot veto an honest link; the same sender still can (INV 22)', async () => {
  const { c, s1 } = await honestChain();
  const { shadowSign, custodyContext } = await import('../src/index');
  const stranger = structuredClone(s1.link);
  stranger.transfer.sender_key = shadow(99).public_key;
  stranger.transfer.outputs[0].recipient_key_id = shadow(99).key_id;
  stranger.signature = shadowSign(seed(99), stranger.transfer, custodyContext(stranger.transfer), TEST_ALG);
  c.proofs.set(custodyDigest(stranger), { type: 'C', link: stranger });
  assert.equal((await verifyCustody(s1.link, c, policy(NOW), { txid: s1.txid, vout: 0 })).verdict, 'standing');
});

test('INV 23, a payee counts a grant only for an output that pays a script it controls', async () => {
  const { c, s1 } = await honestChain();
  const hex = (await c.transaction(s1.txid))!.hex;
  const { Transaction } = await import('bitcoinjs-lib');
  const script = Buffer.from(Transaction.fromHex(hex).outs[0].script).toString('hex');
  const mine = await verifyCustody(s1.link, c, policy(NOW), { txid: s1.txid, vout: 0, payee_scripts: [script] });
  assert.equal(mine.verdict, 'standing');
  const theirs = await verifyCustody(s1.link, c, policy(NOW), { txid: s1.txid, vout: 0, payee_scripts: ['0014' + '11'.repeat(20)] });
  assert.equal(theirs.verdict, 'invalid');
  assert.match(theirs.reason!, /does not pay this wallet/);
});

test('canonical JSON refuses sparse arrays (INV 1)', () => {
  // eslint-disable-next-line no-sparse-arrays
  assert.throws(() => canonical([, 1]), /Sparse/);
  const decorated: unknown[] = [1]; (decorated as unknown as Record<string, number>).x = 2;
  assert.throws(() => canonical(decorated), /Sparse/);
});

test('the mainnet proof-of-work limit is the consensus powLimit', () => {
  // A full four-times slowdown from the limit stays clamped at 0x1d00ffff, Bitcoin's genesis bits.
  assert.equal(retargetBits(0x1d00ffff, 0, 14 * 24 * 3600 * 4), 0x1d00ffff);
});

test('reorg handling keeps the heavier chain (switchToHeavier)', async () => {
  const genesis = '0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a29ab5f49ffff001d1dac2b7c';
  const block1 = '010000006fe28c0ab6f1b372c1a6a246ae63f74f931e8365e15a089c68d6190000000000982051fd1e4ba744bbbe680e1fee14677ba1a3c3540bf7b1cdb606e857233e0e61bc6649ffff001d01e36299';
  const GEN = '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f';
  const { switchToHeavier } = await import('../src/index');
  const make = () => new ValidatedHeaderChain({ height: 0, header: genesis }, GEN);
  const full = make(); full.append([block1]);
  const hashes = (c: ValidatedHeaderChain) => async (h: number) => c.hashAt(h);
  // A source that extends us: the extension is taken.
  const short = make();
  const extended = await switchToHeavier(short, 1, hashes(full), async () => [block1]);
  assert.equal(extended.tip, 1);
  // A source on the same chain: nothing changes.
  assert.equal(await switchToHeavier(full, 1, hashes(full), async () => []), full);
  // An incomplete competing offer is a failed refresh, and the held chain stays intact.
  const other = async (h: number) => (h === 0 ? GEN : '11'.repeat(32));
  await assert.rejects(switchToHeavier(full, 1, other, async () => []), /Incomplete/);
  assert.equal(full.tip, 1);
});

test('two-hash fingerprints: SHA-256 and SHA3-256 side by side, salted, never mixed', () => {
  const salt = '01'.repeat(32);
  const fp = fingerprintHex(salt, Buffer.from('record'));
  const m = Buffer.concat([Buffer.from(salt, 'hex'), Buffer.from('record')]);
  assert.equal(fp, sha256Hex(m) + Buffer.from(sha3_256(m)).toString('hex'), 'SHA-256(salt||record) then SHA3-256(salt||record)');
  assert.equal(fp.length, 128);
  assert.notEqual(fingerprintHex('02'.repeat(32), Buffer.from('record')), fp, 'the salt changes the fingerprint');
  assert.throws(() => fingerprintHex('01'.repeat(31), Buffer.from('record')), /salt/, 'the salt is exactly 32 bytes');
  assert.equal(stampDigest(fp), sha256Hex(fromHex(fp)), 'a two-hash fingerprint is timestamped as a 64-byte file');
  assert.equal(stampDigest('aa'.repeat(32)), 'aa'.repeat(32), 'a one-hash fingerprint is its own stamp digest');
  assert.throws(() => stampDigest('aa'.repeat(40)));
  // Salts: KMAC256 keyed with the shadow seed (SP 800-185), one per record, regenerated from the seed.
  const T = 'aa'.repeat(32);
  const s1 = deriveSalt(seed(41), 'receipt', T + ':0');
  assert.match(s1, /^[0-9a-f]{64}$/);
  assert.equal(deriveSalt(seed(41), 'receipt', T + ':0'), s1, 'the same seed regenerates the same salt');
  assert.notEqual(deriveSalt(seed(41), 'receipt', T + ':1'), s1, 'each output has its own salt');
  assert.notEqual(deriveSalt(seed(42), 'receipt', T + ':0'), s1, 'each seed has its own salts');
  assert.notEqual(deriveSalt(seed(41), 'link', T), deriveSalt(seed(41), 'receipt', T + ':0'), 'kinds are separated');
  assert.throws(() => deriveSalt(new Uint8Array(31), 'link', T));
  assert.throws(() => deriveSalt(seed(41), 'receipt', T));
  // The KMAC256 implementation against NIST SP 800-185 KMAC sample #4.
  const key = Uint8Array.from({ length: 32 }, (_, i) => 0x40 + i);
  assert.equal(Buffer.from(kmac256(key, Uint8Array.of(0, 1, 2, 3), { dkLen: 64, personalization: Buffer.from('My Tagged Application') })).toString('hex').toUpperCase(),
    '20C570C31346F703C9AC36C61C03CB64C3970D0CFC787E9B79599D273A68D2F7F69D4CC3DE9D104A351689F27CF6F5951F0103F33F4F24871024D9C27773A8DD');
});

test('INV 5 (v5): the two-hash signed line binds the whole claim, salt included', () => {
  const c = new FakeChain();
  const out = fund(c, 12, 80_000);
  const r = makeReceiptV5(out, 41);
  assert.equal(verifyReceiptSignatures(r, out.hex, 'mainnet').ok, true);
  const text = bindingText(r.claim);
  assert.match(text, /^Q-Proof v5 [0-9a-f]{128}$/);
  assert.equal(text.length, 139, 'within Coldcard\'s 240-character limit');
  for (const [k, v] of [['salt', 'cd'.repeat(32)], ['value_sats', 80_001], ['qproof_key', shadow(42).public_key]] as const) {
    const bad = structuredClone(r); (bad.claim as any)[k] = v;
    assert.equal(verifyReceiptSignatures(bad, out.hex, 'mainnet').ok, false, k);
  }
  for (const s of [undefined, 'AB'.repeat(32), 'ab'.repeat(31), 7]) {
    const bad = structuredClone(r); (bad.claim as any).salt = s; if (s === undefined) delete (bad.claim as any).salt;
    assert.equal(verifyReceiptSignatures(bad, out.hex, 'mainnet').ok, false, 'salt ' + String(s));
  }
  const fp = receiptDigest(r);
  assert.equal(fp.length, 128, 'the v5 fingerprint is two-hash');
  assert.notEqual(receiptDigest(makeReceiptV5(out, 41, 'mainnet', 'cd'.repeat(32))), fp);
  for (const f of ['constructor', 'toString', '__proto__']) {
    const bad = structuredClone(r); (bad.claim as any).format = f;
    assert.equal(verifyReceiptSignatures(bad, out.hex, 'mainnet').ok, false, f);
  }
});

test('v5 and custody v3: a two-hash chain anchors, links and keeps standing', async () => {
  const c = new FakeChain();
  const out = fund(c, 13, 90_000);
  const r = await publishAndStamp(c, makeReceiptV5(out, 41, 'mainnet'));
  assert.equal(r.anchor!.digest, stampDigest(receiptDigest(r)), 'the anchor starts from SHA-256 of the 64-byte fingerprint');
  assert.equal((await verifyAnchor(r, c.headers, 1)).ok, true);
  const wrong = structuredClone(r); wrong.anchor!.digest = receiptDigest(r).slice(0, 64);
  assert.equal((await verifyAnchor(wrong, c.headers, 1)).ok, false, 'the first half of the fingerprint is not the stamp digest');
  const { link, txid } = spend(c, [{ txid: out.txid, vout: 0, value: 90_000, qproof_sats: 90_000, proof: { type: 'B', receipt: r } }], [89_000], 41, [keyId(shadow(43).public_key)]);
  assert.equal(link.transfer.format, 'qproof-custody-v3');
  assert.equal(link.transfer.salt, deriveSalt(seed(41), 'link', txid), 'the link salt comes from the sender seed');
  assert.equal(r.claim.salt, deriveSalt(seed(41), 'receipt', out.txid + ':0'));
  assert.equal(link.transfer.inputs[0].proof, receiptDigest(r), 'inputs name proofs by their two-hash fingerprint');
  assert.equal(custodyDigest(link).length, 128);
  c.proofs.set(custodyDigest(link), { type: "C", link });
  c.mine(6);
  const report = await verifyCustody(link, c, policy(NOW), { txid, vout: 0 });
  assert.equal(report.verdict, 'standing', report.reason);
  for (const s of ['AB'.repeat(32), undefined]) {
    const bad = structuredClone(link); (bad.transfer as any).salt = s; if (s === undefined) delete (bad.transfer as any).salt;
    assert.equal((await verifyCustody(bad, c, policy(NOW), { txid, vout: 0 })).verdict, 'invalid', 'salt ' + String(s));
  }
  const resalted = structuredClone(link); resalted.transfer.salt = 'ef'.repeat(32);
  assert.notEqual(custodyDigest(resalted), custodyDigest(link));
  assert.equal((await verifyCustody(resalted, c, policy(NOW), { txid, vout: 0 })).verdict, 'invalid', 'the salt is under the sender signature');
});

// Records handed over inside a bundle take part in the verdict, even when the base source knows none.
const blindBase = (c: FakeChain) => ({
  headers: c.headers, transaction: (id: string) => c.transaction(id), proof: async () => null,
  receiptsFor: async () => ({ receipts: [], complete: false }), linksFor: async () => [],
});

test('an earlier rival receipt inside the bundle defeats standing, in either order', async () => {
  const c = new FakeChain();
  const out = fund(c, 7, 50_000);
  c.mine(6);
  const rival = await publishAndStamp(c, makeReceipt(out, 44));
  const owner = await publishAndStamp(c, makeReceipt(out, 31));
  const s1 = spend(c, [{ txid: out.txid, vout: 0, value: 50_000, qproof_sats: 50_000, proof: { type: 'B', receipt: owner } }], [30_000, 19_000], 31, [shadow(32).key_id, shadow(31).key_id]);
  c.mine(6);
  for (const preds of [[{ type: 'B', receipt: owner }, { type: 'B', receipt: rival }], [{ type: 'B', receipt: rival }, { type: 'B', receipt: owner }]] as Proof[][]) {
    const rep = await verifyCustody(s1.link, bundleSource({ link: s1.link, predecessors: preds }, blindBase(c)), policy(NOW), { txid: s1.txid, vout: 0 });
    assert.notEqual(rep.verdict, 'standing');
    assert.equal(rep.roots[0].status, 'superseded');
  }
  // Without the rival, the same bundle stands.
  const alone = await verifyCustody(s1.link, bundleSource({ link: s1.link, predecessors: [{ type: 'B', receipt: owner }] }, blindBase(c)), policy(NOW), { txid: s1.txid, vout: 0 });
  assert.equal(alone.verdict, 'standing');
});

test('a conflicting link by the same sender inside the bundle is seen (INV 22)', async () => {
  const { c, proofB, s1 } = await honestChain();
  const { shadowSign, custodyContext } = await import('../src/index');
  const t2 = { ...s1.link.transfer, outputs: s1.link.transfer.outputs.map((o, i) => (i === 0 ? { ...o, recipient_key_id: shadow(40).key_id } : o)) };
  const other = { transfer: t2, signature: shadowSign(seed(31), t2, custodyContext(t2), TEST_ALG) };
  const rep = await verifyCustody(s1.link, bundleSource({ link: s1.link, predecessors: [proofB, { type: 'C', link: other }] }, blindBase(c)), policy(NOW), { txid: s1.txid, vout: 0 });
  assert.equal(rep.verdict, 'invalid');
  assert.match(rep.reason ?? '', /Another signed link/);
});

test('an oversize bundle is refused whole, never checked as a prefix', async () => {
  const { c, proofB, s1 } = await honestChain();
  const preds = [proofB, ...Array.from({ length: 4096 }, () => proofB)];
  const rep = await verifyCustody(s1.link, bundleSource({ link: s1.link, predecessors: preds }, blindBase(c)), policy(NOW), { txid: s1.txid, vout: 0 });
  assert.equal(rep.verdict, 'invalid');
});

test('unsigned extra anchor metadata does not drop a valid timestamp', async () => {
  const { c, out, r } = await honestChain();
  const noisy = { ...r, anchor: { ...r.anchor!, note: { a: 1n } } } as unknown as typeof r;
  const st = await rootStanding(noisy, out.hex, c.fundingHeight(out.txid), { receipts: [noisy], complete: true }, c.headers, policy(NOW));
  assert.equal(st.status, 'standing');
});

test('test networks: a timestamp dated on the main chain meets the main-chain cutoff', async () => {
  const t = new FakeChain(); // the test network: the coin's funding
  const m = new FakeChain(); // the main chain: where public calendars attest
  const out = fund(t, 7, 50_000, 'signet');
  t.mine(6);
  m.mine(400); // main-chain heights run far above the test network's
  const r = await publishAndStamp(m, makeReceipt(out, 31, 'signet'));
  const list = { receipts: [r], complete: false };
  const base = { ...defaultPolicy('signet', t.tip), allowTrustedHeaders: true };
  // Timestamps checked on the test chain: no such block, so no standing.
  assert.notEqual((await rootStanding(r, out.hex, t.fundingHeight(out.txid), list, t.headers, base)).status, 'standing');
  // Checked on the main chain but cut off at the test chain's tip: after-cutoff, as before this fix.
  assert.equal((await rootStanding(r, out.hex, t.fundingHeight(out.txid), list, m.headers, base)).status, 'after-cutoff');
  // Main-chain timestamp against the main-chain cutoff, funding against the test chain's: standing.
  const both = { ...base, anchorCutoffHeight: m.tip };
  assert.equal((await rootStanding(r, out.hex, t.fundingHeight(out.txid), list, m.headers, both)).status, 'standing');
  // A main-chain cutoff below the timestamp still refuses it; mainnet ignores the setting.
  assert.equal((await rootStanding(r, out.hex, t.fundingHeight(out.txid), list, m.headers, { ...base, anchorCutoffHeight: 10 })).status, 'after-cutoff');
});

test('test networks: a declared Q-Day is the timestamps\' main-chain cutoff', async () => {
  const t = new FakeChain();
  const m = new FakeChain();
  t.mine(20);
  m.mine(500);
  const p = await policyAsOf('signet', t.headers, 300, m.headers);
  assert.equal(p.anchorCutoffHeight, 300);
  assert.equal(p.cutoffHeight, t.tip);
  const live = await policyAsOf('signet', t.headers, null, m.headers);
  assert.equal(live.anchorCutoffHeight, m.tip);
  const main = await policyAsOf('mainnet', m.headers, 300, t.headers);
  assert.equal(main.cutoffHeight, 300);
  assert.equal(main.anchorCutoffHeight, undefined);
});
