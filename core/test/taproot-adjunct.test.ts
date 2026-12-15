import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import * as bitcoin from 'bitcoinjs-lib';
import { canonical } from '../src/canonical';
import { bytesEqual, fromHex, toHex } from '../src/hash';
import { base64url, decode64url, keyId, shadowIdentity, shadowSign } from '../src/shadow-key';
import { bitcoinAttestations } from '../src/ots';
import { confirmations } from '../src/spv';
import { FakeChain, seed } from './fixtures';
import { deriveTaprootAdjunct, expectedTaprootFunding, taprootPublicOutput, verifyPinnedTaprootFunding,
  TAPROOT_FUNDING_CONTEXT, type TaprootFundingEvidence, type TaprootFundingPin } from '../src/taproot/adjunct';

const vectors = JSON.parse(readFileSync(new URL('../../docs/verification/taproot-adjunct-reference.json', import.meta.url), 'utf8')).synthetic_fixtures as {
  manifest_hex: string; adjunct_script_hex: string; control_hex: string; output_script_hex: string;
}[];
const vector = vectors[0];
const mutate = (h: string, byte: number) => {
  const a = fromHex(h); a[byte] ^= 1; return toHex(a);
};

function fixture(publicKey: string) {
  const setup_hex = vector.manifest_hex.slice(0, 322) + keyId(publicKey).slice(4) + vector.manifest_hex.slice(418);
  const adj = deriveTaprootAdjunct(setup_hex);
  const tx = new bitcoin.Transaction();
  tx.addInput(new Uint8Array(32).fill(77), 0);
  tx.addOutput(fromHex(adj.script_pubkey), 100_000n);
  tx.addOutput(Uint8Array.of(0x6a), 0n);
  const pin: TaprootFundingPin = { setup_hex, network_genesis: setup_hex.slice(66, 130), txid: tx.getId(), vout: 0 };
  const statement = expectedTaprootFunding(pin, tx.toHex());
  return { pin, tx, statement, adj };
}
function signedFixture() {
  const sk = seed(81), identity = shadowIdentity(sk);
  const f = fixture(identity.public_key);
  const e: TaprootFundingEvidence = { statement: f.statement, shadow_key: identity.public_key,
    control_block: f.adj.control_block, signature: shadowSign(sk, f.statement, TAPROOT_FUNDING_CONTEXT) };
  return { ...f, e, sk };
}

test('Taproot public-data output and both dual-fingerprint Python fixtures', () => {
  const original = taprootPublicOutput(fromHex('e0dfe2300b0dd746a3f8674dfd4525623639042569d829c7f0eed9602d263e6f'),
    fromHex('ccbd66c6f7e8fdab47b3a486f59d28262be857f30d4773f2d5ea47f7761ce0e2'));
  assert.equal(toHex(original.script), '512091b64d5324723a985170e4dc5a0f84c041804f2cd12660fa5dec09fc21783605');
  assert.equal(original.parity, 0);
  for (const v of vectors) {
    const a = deriveTaprootAdjunct(v.manifest_hex);
    assert.equal(a.adjunct_script_hex, v.adjunct_script_hex);
    assert.equal(a.control_block, v.control_hex);
    assert.equal(a.script_pubkey, v.output_script_hex);
    assert.equal(a.setup_fingerprint, v.adjunct_script_hex.slice(4));
  }
  assert.throws(() => deriveTaprootAdjunct(vector.manifest_hex.slice(2)));
  assert.throws(() => deriveTaprootAdjunct(mutate(vector.manifest_hex, 32)));
  assert.throws(() => deriveTaprootAdjunct(vector.manifest_hex.slice(0, 194) + 'ff'.repeat(32) + vector.manifest_hex.slice(258)));
});

test('real SLH signatures bind independently pinned setup, actual transaction and exact evidence', () => {
  const f = signedFixture();
  const verify = (e: unknown, pin = f.pin, hex = f.tx.toHex()) => verifyPinnedTaprootFunding(e, pin, hex);
  const checked = verify(f.e);
  if (!checked.ok) throw new Error(checked.reason);
  assert.equal(checked.ok, true);
  assert.match(checked.stamp_digest, /^[a-f0-9]{64}$/);
  assert.deepEqual(verify({ ...f.e, statement: Object.fromEntries(Object.entries(f.statement).reverse()) }), checked);
  const statements = [
    { ...f.statement, format: 'qproof-taproot-funding-v2' },
    { ...f.statement, network: '00'.repeat(32) },
    { ...f.statement, setup_fingerprint: '00'.repeat(64) },
    { ...f.statement, txid: '00'.repeat(32) },
    { ...f.statement, vout: 1 },
    { ...f.statement, value_sats: 100_001 },
    { ...f.statement, script_pubkey: '5120' + '00'.repeat(32) },
    { ...f.statement, shadow_key_id: shadowIdentity(seed(82)).key_id },
    { ...f.statement, vout: true },
    { ...f.statement, value_sats: 2_100_000_000_000_001 },
    { ...f.statement, extra: 1 },
  ];
  for (const statement of statements) assert.equal(verify({ ...f.e, statement }).ok, false);
  const wrongAmount = { ...f.statement, value_sats: f.statement.value_sats + 1 };
  assert.equal(verify({ ...f.e, statement: wrongAmount, signature: shadowSign(f.sk, wrongAmount, TAPROOT_FUNDING_CONTEXT) }).ok, false);
  assert.equal(verify({ ...f.e, signature: shadowSign(f.sk, f.statement, 'QPROOF/OUTPUT/v5') }).ok, false);
  assert.equal(verify({ ...f.e, signature: shadowSign(seed(82), f.statement, TAPROOT_FUNDING_CONTEXT) }).ok, false);
  assert.equal(verify({ ...f.e, signature: base64url(fromHex(mutate(toHex(decode64url(f.e.signature)), 0))) }).ok, false);
  assert.equal(verify({ ...f.e, shadow_key: shadowIdentity(seed(82)).public_key }).ok, false);
  assert.equal(verify({ ...f.e, shadow_key: shadowIdentity(seed(81), 'ML-DSA-65').public_key }).ok, false);
  for (const i of [0, 32, 33, 65, 97, 129, 161, 209, 241])
    assert.equal(verify(f.e, { ...f.pin, setup_hex: mutate(f.pin.setup_hex, i) }).ok, false);
  for (const i of [0, 1, 33, 64]) assert.equal(verify({ ...f.e, control_block: mutate(f.e.control_block, i) }).ok, false);
  assert.equal(verify(f.e, { ...f.pin, network_genesis: '00'.repeat(32) }).ok, false);
  assert.equal(verify(f.e, { ...f.pin, txid: '00'.repeat(32) }).ok, false);
  assert.equal(verify(f.e, { ...f.pin, vout: 1 }).ok, false);
  assert.equal(verify(f.e, f.pin, f.tx.toHex() + '00').ok, false);
  assert.equal(verify({ ...f.e, extra: true }).ok, false);
  assert.equal(verify({ ...f.e, signature: f.e.signature + '=' }).ok, false);
});

test('independent SPV and OTS primitives replay the signed record in a fake chain', async () => {
  const f = signedFixture(), chain = new FakeChain();
  chain.addTx(f.tx);
  const record = verifyPinnedTaprootFunding(f.e, f.pin, f.tx.toHex());
  if (!record.ok) throw new Error(record.reason);
  assert.equal(await confirmations(f.tx.toHex(), f.pin.txid, undefined, chain.headers), 0);
  chain.mine(5);
  const inclusion = (await chain.transaction(f.pin.txid))!.inclusion!;
  assert.equal(await confirmations(f.tx.toHex(), f.pin.txid, inclusion, chain.headers), 6);
  const pending = chain.stamp(record.stamp_digest);
  const height = chain.mine(5);
  const proof = await pending;
  const atts = bitcoinAttestations(proof, fromHex(record.stamp_digest));
  assert.equal(atts.length, 1);
  assert.equal(atts[0].height, height);
  assert.equal(bytesEqual(atts[0].message, (await chain.headers.merkleRootAt(height))!), true);
  assert.equal((await chain.headers.tipHeight()) - height + 1, 6);
  assert.throws(() => bitcoinAttestations(proof, fromHex(mutate(record.stamp_digest, 0))));
  // Reorg-style loss of roots. The parser still recovers the attestation; it no longer checks against the view.
  chain.roots.delete(height);
  chain.roots.delete(inclusion.height);
  assert.equal(await chain.headers.merkleRootAt(height), null);
  assert.equal(await confirmations(f.tx.toHex(), f.pin.txid, inclusion, chain.headers), 0);
});

// Explicit opt-in: a real bidirectional check against OpenSSL 3.5+. No test keys leave a temporary directory.
test('OpenSSL and upstream SLH-DSA agree on exact funding statement and FIPS 205 context',
  { skip: process.env.QPROOF_TAPROOT_OPENSSL !== '1' }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'qproof-taproot-'));
    const p = (name: string) => join(dir, name);
    const ssl = (...args: string[]) => execFileSync('openssl', args, { timeout: 30_000 });
    const ctx = 'context-string:' + TAPROOT_FUNDING_CONTEXT;
    try {
      const f = signedFixture();
      writeFileSync(p('key.der'), decode64url(f.e.shadow_key));
      writeFileSync(p('statement'), canonical(f.statement));
      writeFileSync(p('signature'), decode64url(f.e.signature));
      ssl('pkeyutl', '-verify', '-rawin', '-pubin', '-inkey', p('key.der'), '-keyform', 'DER', '-in', p('statement'), '-sigfile', p('signature'), '-pkeyopt', ctx);
      ssl('genpkey', '-algorithm', 'SLH-DSA-SHA2-128f', '-out', p('ephemeral.pem'));
      const publicKey = base64url(ssl('pkey', '-in', p('ephemeral.pem'), '-pubout', '-outform', 'DER'));
      const g = fixture(publicKey);
      writeFileSync(p('statement'), canonical(g.statement));
      const sig = base64url(ssl('pkeyutl', '-sign', '-rawin', '-inkey', p('ephemeral.pem'), '-in', p('statement'), '-pkeyopt', ctx));
      const e = { statement: g.statement, shadow_key: publicKey, signature: sig, control_block: g.adj.control_block };
      assert.equal(verifyPinnedTaprootFunding(e, g.pin, g.tx.toHex()).ok, true);
      const wrong = base64url(ssl('pkeyutl', '-sign', '-rawin', '-inkey', p('ephemeral.pem'), '-in', p('statement'), '-pkeyopt', 'context-string:QPROOF/OUTPUT/v5'));
      assert.equal(verifyPinnedTaprootFunding({ ...e, signature: wrong }, g.pin, g.tx.toHex()).ok, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
