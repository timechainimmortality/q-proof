import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/secp256k1';
import { Transaction } from 'bitcoinjs-lib';
import { dualHex, fromHex, sha256Hex, toHex } from '../src/hash';
import { defaultPolicy } from '../src/policy';
import { bitcoinAttestations } from '../src/ots';
import { ValidatedHeaderChain } from '../src/headers';
import { shadowIdentity, shadowSign } from '../src/shadow-key';
import { deriveTaprootAdjunct, expectedTaprootFunding, tapBranch, tapLeaf, TAPROOT_FUNDING_CONTEXT,
  verifyPinnedTaprootFunding } from '../src/taproot/adjunct';
import { ACCEPT_CONTEXT, acceptanceMessage, agreementMessage, consentDigest, contractPolicyFingerprint,
  ownerScript, verifySetupConsent, type ContractPolicy, type SetupAgreement } from '../src/taproot/consent';
import { GENESIS, verifyContractStanding, type ContractEvidence, type Enrollment } from '../src/taproot/standing';
import { FakeChain, seed } from './fixtures';

const pub = (i: number) => toHex(schnorr.getPublicKey(seed(i)));
const participants = [1, 2, 3, 4].map(i => ({ id: toHex(seed(i)), key: pub(i), role: i === 4 ? 'dispute' as const : 'owner' as const }))
  .sort((a, b) => a.key < b.key ? -1 : 1);
const shadow = shadowIdentity(seed(42));
function agreement(internal = false, network: keyof typeof GENESIS = 'signet'): SetupAgreement {
  const sibling = tapLeaf(Uint8Array.of(81)); // permissionless, never used for authority
  const policy: ContractPolicy = { format: 'qproof-taproot-consent-v1', relation: internal ? 'internal' : 'threshold-leaf',
    threshold: internal ? 1 : 2, participants: internal ? participants.filter(m => m.key === pub(1)) : participants,
    path: internal ? [] : [toHex(sibling)], application_digest: dualHex(seed(17)) };
  const base = internal ? sibling : tapBranch(tapLeaf(ownerScript(policy)), sibling);
  const setup_hex = toHex(seed(8)) + '01' + GENESIS[network] + toHex(seed(7)) + pub(internal ? 1 : 5) +
    toHex(base) + shadow.key_id.slice(4) + contractPolicyFingerprint(policy);
  return { setup_hex, policy, value_sats: 123456 };
}

function vote(a: SetupAgreement, i: number) {
  return { key: pub(i), signature: toHex(schnorr.sign(consentDigest(a), seed(i), seed(0))) };
}
function approve(a: SetupAgreement, ids: number[]) {
  const consents = ids.map(i => vote(a, i)).sort((x, y) => x.key < y.key ? -1 : 1);
  return { consents, acceptance: shadowSign(seed(42), acceptanceMessage(a, consents), ACCEPT_CONTEXT) };
}

async function fixture(network: keyof typeof GENESIS = 'signet', internal = false) {
  const chain = new FakeChain(), a = agreement(internal, network), consent = approve(a, internal ? [1] : [1, 3]);
  chain.mine();
  const setupDigest = verifySetupConsent(a, consent, shadow.public_key);
  const setupProof = chain.stamp(setupDigest);
  const setup_by = chain.mine(5);
  const adj = deriveTaprootAdjunct(a.setup_hex), tx = new Transaction();
  tx.addInput(seed(19), 1);
  tx.addOutput(Uint8Array.of(81), 1n);
  tx.addOutput(fromHex(adj.script_pubkey), BigInt(a.value_sats));
  tx.setWitness(0, [seed(82)]);
  const target = { txid: chain.addTx(tx), vout: 1 };
  const height = chain.mine();
  const b: Enrollment = { ...a, ...target, setup_by, funding_sha256: sha256Hex(tx.toBuffer()) };
  const pin = { setup_hex: a.setup_hex, ...target, network_genesis: GENESIS[network] };
  const statement = expectedTaprootFunding(pin, tx.toHex());
  const funding = { statement, control_block: adj.control_block, shadow_key: shadow.public_key,
    signature: shadowSign(seed(42), statement, TAPROOT_FUNDING_CONTEXT) };
  const checked = verifyPinnedTaprootFunding(funding, pin, tx.toHex());
  assert.ok(checked.ok);
  const proof = chain.stamp(checked.stamp_digest);
  const last = chain.mine(5);
  const e: ContractEvidence = { consent, funding, setup_proof: await setupProof, funding_proof: await proof };
  const p = defaultPolicy(network, last);
  const verify = (candidate = e, pol = p, book = [b], show = target) => verifyContractStanding(show, book, candidate, chain, pol);
  return { tx, chain, height, last, b, target, e, p, verify };
}
const refused = (reason: string) => ({ status: 'unrecognized', reason });

test('two of three owners, or explicitly enrolled internal owner, establish contract-only standing', async () => {
  for (const f of [await fixture(), await fixture('testnet4', true)]) {
    const { verify, e, b, target, height, last, p } = f;
    assert.deepEqual(await verify(), { status: 'contract-standing', network: p.network, target,
      setup_fingerprint: e.funding.statement.setup_fingerprint, shadow_key_id: shadow.key_id,
      setup_anchor: b.setup_by, funding_height: height, funding_anchor: last });
    assert.deepEqual(await verify(e, p, []), refused('unresolved'));
    assert.deepEqual(await verify(e, p, [b], { ...target, vout: 0 }), refused('unresolved'));
    assert.deepEqual(await verify(e, { ...p, network: 'mainnet' }), refused('policy'));
    assert.deepEqual(await verify(e, { ...p, network: p.network === 'signet' ? 'testnet4' : 'signet' }), refused('unresolved'));
    assert.deepEqual(await verify(e, p, [{ ...b, value_sats: b.value_sats + 1 }]), refused('consent'));
  }
});

test('distinct sorted consent, original relation, context and roles are mandatory even with real counter-signatures', () => {
  const a = agreement(), good = approve(a, [1, 2]), check = (c: typeof good) => verifySetupConsent(a, c, shadow.public_key);
  assert.match(check(approve(a, [1, 2, 3])), /^[0-9a-f]{64}$/);
  for (const ids of [[1], [1, 1], [1, 4], [2, 5], [1, 2, 4]]) assert.throws(() => check(approve(a, ids)));
  assert.throws(() => check({ ...good, consents: good.consents.slice().reverse() }));
  assert.throws(() => check({ ...good, acceptance: shadowSign(seed(42), acceptanceMessage(a, good.consents), TAPROOT_FUNDING_CONTEXT) }));
  assert.throws(() => check({ ...good, consents: good.consents.map(v => ({ ...v, signature: '00'.repeat(64) })) }));
  assert.throws(() => verifySetupConsent(a, good, shadowIdentity(seed(41)).public_key));
  const changed = { ...a, setup_hex: a.setup_hex.slice(0, 130) + '00'.repeat(32) + a.setup_hex.slice(194) };
  assert.throws(() => verifySetupConsent(changed, good, shadow.public_key));
  const p = a.policy, members = p.participants;
  for (const policy of [{ ...p, threshold: 0 }, { ...p, threshold: 4 }, { ...p, threshold: 1.5 },
    { ...p, participants: members.map(m => ({ ...m, id: members[0].id })) },
    { ...p, participants: [...members, { ...members[3], role: 'dispute' as const, id: toHex(seed(99)) }] },
    { ...p, participants: members.slice().reverse() }, { ...p, participants: members.filter(m => m.role === 'dispute') },
    { ...p, path: Array(128).fill(toHex(seed(1))) }, { ...p, extra: true }])
    assert.throws(() => contractPolicyFingerprint(policy));
  for (const policy of [{ ...p, threshold: 1 }, { ...p, path: [] }, { ...p, path: [toHex(seed(9))] }]) {
    assert.throws(() => agreementMessage({ ...a, policy }));
    assert.throws(() => agreementMessage({ ...a, policy, setup_hex: a.setup_hex.slice(0, 418) + contractPolicyFingerprint(policy) }));
  }
  const one = agreement(true);
  assert.throws(() => agreementMessage({ ...one, setup_hex: one.setup_hex.slice(0, 194) + pub(5) + one.setup_hex.slice(258) }));
});

test('conflicts, nonce reuse and repeated funding cannot be resolved by order or signatures', async () => {
  const { verify, e, p, b } = await fixture();
  const alternate = { ...b, setup_hex: 'ff'.repeat(32) + b.setup_hex.slice(64) };
  for (const other of [b, alternate, { ...alternate, txid: toHex(seed(88)) }, { ...b, vout: 2 }]) {
    assert.deepEqual(await verify(e, p, [b, other]), refused('conflict'));
    assert.deepEqual(await verify(e, p, [other, b]), refused('conflict'));
  }
  assert.deepEqual(await verify(e, p, [{ ...b, policy: { ...b.policy, relation: 'permissionless' as never } }]), refused('unresolved'));
  assert.deepEqual(await verify(e, { ...p, maxWork: 4 }), refused('budget'));
  assert.deepEqual(await verify({ ...e, consent: { ...e.consent, consents: [] } }), refused('consent'));
  assert.deepEqual(await verify({ ...e, funding: { ...e.funding, control_block: '00'.repeat(65) } }), refused('funding'));
});

test('timestamp and confirmation cutoffs, chronology, missing and malformed data fail closed', async () => {
  const { verify, e, p, b, height, last, chain } = await fixture();
  for (const change of [{ cutoffHeight: null }, { minConfirmations: 0 }, { minAnchorDepth: NaN }, { anchorCutoffHeight: last }])
    assert.deepEqual(await verify(e, { ...p, ...change }), refused('policy'));
  for (const cut of [height - 1, height]) assert.deepEqual(await verify(e, { ...p, cutoffHeight: cut }), refused('after-cutoff'));
  for (const change of [{ minAnchorDepth: 7 }, { minConfirmations: 8 }])
    assert.deepEqual(await verify(e, { ...p, ...change }), refused('immature'));
  for (const setup_by of [0, height]) assert.deepEqual(await verify(e, p, [{ ...b, setup_by }]), refused('chronology'));
  for (const field of ['setup_proof', 'funding_proof', 'funding', 'consent'])
    assert.deepEqual(await verify({ ...e, [field]: undefined }), refused('missing'));
  for (const proof of [e.setup_proof, new Uint8Array(65537), e.funding_proof.slice(1)])
    assert.deepEqual(await verify({ ...e, funding_proof: proof }), refused('malformed'));
  chain.txs.delete(b.txid);
  assert.deepEqual(await verify(), refused('missing'));
});

test('SPV, witness pinning and canonical chain changes invalidate earlier recognition', async () => {
  const { verify, tx, chain, b, height, last, target, e, p } = await fixture();
  const row = chain.txs.get(b.txid)!;
  const originalHex = row.hex;
  tx.setWitness(0, [seed(83)]);
  assert.equal(tx.getId(), b.txid);
  row.hex = tx.toHex();
  assert.deepEqual(await verify(), refused('funding'));
  row.hex = originalHex;
  const inclusion = row.inclusion!;
  row.inclusion = { ...inclusion, pos: 1 };
  assert.deepEqual(await verify(), refused('malformed'));
  row.inclusion = inclusion;
  for (const h of [b.setup_by, height, last]) {
    const root = chain.roots.get(h)!;
    chain.roots.delete(h);
    assert.deepEqual(await verify(), refused('unchecked'));
    chain.roots.set(h, seed(98));
    assert.deepEqual(await verify(), refused('chain'));
    chain.roots.set(h, root);
  }
  assert.equal((await verify()).status, 'contract-standing');
  const source = { headers: chain.headers, async transaction(id: string) {
    this.headers = { ...chain.headers };
    return chain.transaction(id);
  } };
  assert.deepEqual(await verifyContractStanding(target, [b], e, source, p), refused('chain'));
  const original = chain.headers.merkleRootAt;
  chain.headers.merkleRootAt = async h => {
    if (h === last) chain.roots.set(height, seed(99));
    return original(h);
  };
  assert.deepEqual(await verify(), refused('chain'));
});

test('even test overrides cannot admit trusted mainnet headers or mix clock domains', async () => {
  const f = await fixture('mainnet');
  assert.deepEqual(await f.verify(f.e, { ...f.p, allowTrustedHeaders: true }), refused('policy'));
  const t = await fixture();
  const check = (headers: typeof t.chain.headers | ValidatedHeaderChain, cutoff?: number) =>
    verifyContractStanding(t.target, [t.b], t.e, { headers: t.chain.headers, anchorHeaders: headers,
      transaction: id => t.chain.transaction(id) }, { ...t.p, anchorCutoffHeight: cutoff });
  assert.deepEqual(await check(t.chain.headers, 9), refused('policy'));
  const header = '0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a29ab5f49ffff001d1dac2b7c';
  const chain = new ValidatedHeaderChain({ height: 0, header }, GENESIS.mainnet);
  assert.deepEqual(await check(chain), refused('policy'));
  assert.deepEqual(await check(chain, 9), refused('unchecked'));
});

test('detached timestamps from the native run replay to the recorded roots without a live node', () => {
  const { anchors } = JSON.parse(readFileSync(new URL('../../docs/verification/taproot-regtest.json', import.meta.url), 'utf8'));
  assert.equal(anchors.length, 2);
  for (const { digest, proof, height, root } of anchors) {
    const atts = bitcoinAttestations(fromHex(proof), fromHex(digest));
    assert.equal(atts.length, 1);
    assert.equal(atts[0].height, height);
    assert.equal(toHex(atts[0].message.reverse()), root);
    assert.throws(() => bitcoinAttestations(fromHex(proof), seed(0)));
  }
});
