/** Offline native qualification. No wallet, peer connections, or external RPC endpoint.
 * Run from core with BITCOIND pointing at the checksum-verified 31.1 executable.
 * Every scalar below is a public test constant, including the mining address key.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import * as btc from 'bitcoinjs-lib';
import { getPublicKey, schnorr } from '@noble/secp256k1';
import '../src/ecc';
import { concat, dualHex, fromHex, sha256, toHex, utf8 } from '../src/hash';
import { bitcoinAttestations, writeDetached, type ProofNode, type PathStep } from '../src/ots';
import { confirmations } from '../src/spv';
import { deriveTaprootAdjunct, graftTaprootPath, tapBranch, tapLeaf, tapPathRoot,
  taprootPublicOutput, expectedTaprootFunding, TAPROOT_FUNDING_CONTEXT, verifyPinnedTaprootFunding } from '../src/taproot/adjunct';
import { ACCEPT_CONTEXT, acceptanceMessage, consentDigest, makeSetupAgreement, ownerScript,
  verifySetupConsent, type ContractPolicy } from '../src/taproot/consent';
import { shadowIdentity, shadowSign } from '../src/shadow-key';

const executable = resolve(process.env.BITCOIND || '');
const binary = createHash('sha256').update(readFileSync(executable)).digest('hex');
assert.equal(binary, 'f79eeb94e1379986df9f7be4c78c8fc8e18dc9be64a31cbaa8acad249d3db77a',
  'Expected bitcoind.exe from the verified bitcoin-31.1-win64.zip');
const genesis = '0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206';
async function rpc(method: string, ...params: unknown[]) {
  const auth = readFileSync(join(dir, 'regtest', '.cookie')).toString().trim();
  const res = await fetch('http://127.0.0.1:' + port, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: { Authorization: 'Basic ' + Buffer.from(auth).toString('base64'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const reply = await res.json() as { result: any; error?: { message: string } };
  if (reply.error) throw new Error(method + ': ' + reply.error.message);
  return reply.result;
}

const scalar = (n: bigint) => fromHex(n.toString(16).padStart(64, '0'));
const zero = scalar(0n);
const order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
function tweaked(n: bigint, root?: Uint8Array) {
  const pk = getPublicKey(scalar(n));
  const msg = root ? concat(pk.slice(1), root) : pk.slice(1);
  const t = BigInt('0x' + toHex(btc.crypto.taggedHash('TapTweak', msg)));
  return scalar(((pk[0] === 3 ? order - n : n) + t) % order);
}
const miner = tweaked(2n);
const payout = concat(Uint8Array.of(81, 32), schnorr.getPublicKey(miner));
const address = btc.address.toBech32(payout.slice(2), 1, btc.networks.regtest.bech32);
const generate = (n: number) => rpc('generatetoaddress', n, address);
const shadowSeed = scalar(12n), shadow = shadowIdentity(shadowSeed);

interface Measurement { txid: string; stripped: number; witness: number; size: number; weight: number; vsize: number }
async function measure(tx: btc.Transaction): Promise<Measurement> {
  const { txid, size, weight, vsize } = await rpc('decoderawtransaction', tx.toHex());
  assert.deepEqual([txid, size, weight, vsize], [tx.getId(), tx.byteLength(), tx.weight(), tx.virtualSize()]);
  const stripped = tx.byteLength(false);
  assert.equal(weight, 3 * stripped + size);
  return { txid, stripped, witness: size - stripped, size, weight, vsize };
}
async function broadcast(tx: btc.Transaction) {
  const [test] = await rpc('testmempoolaccept', [tx.toHex()]);
  assert.equal(test.allowed, true, JSON.stringify(test));
  assert.equal(await rpc('sendrawtransaction', tx.toHex()), tx.getId());
}
async function reorg(tx: btc.Transaction, block: string) {
  const mined = await rpc('getblock', block);
  assert.deepEqual(mined.tx.slice(1), [tx.getId()]);
  const proof = { height: mined.height, pos: 1, branch: [mined.tx[0]] };
  const headers = {
    kind: 'trusted' as const, tipHeight: () => rpc('getblockcount'),
    async merkleRootAt(h: number) {
      const b = await rpc('getblockheader', await rpc('getblockhash', h));
      return fromHex(b.merkleroot).reverse();
    },
  };
  const depth = () => confirmations(tx.toHex(), tx.getId(), proof, headers);
  const before = await depth();
  await rpc('invalidateblock', block);
  // Mine an explicit empty replacement at the same height, omitting the returned transaction.
  const other = (await rpc('generateblock', address, [])).hash;
  assert.notEqual(other, block);
  const replaced = await depth();
  assert.equal(await rpc('gettxout', tx.getId(), 0, false), null);
  await rpc('invalidateblock', other);
  await rpc('reconsiderblock', block);
  assert.equal(await rpc('getbestblockhash'), block);
  const restored = await depth();
  assert.deepEqual([before, replaced, restored], [1, 0, 1]);
  return { before, replaced, restored };
}

// A private synthetic calendar. Independently mine one digest outside the matched
// transactions, derive its .ots path via the stripped txid and the actual coinbase,
// then compare the evaluated attestation to the active header after six confirmations.
async function stamp(digest: string, coinBlock: string) {
  const coin = (await rpc('getblock', coinBlock, 2)).tx[0];
  const amount = BigInt(Math.round(coin.vout[0].value * 1e8));
  const tx = new btc.Transaction();
  tx.version = 2;
  tx.addInput(fromHex(coin.txid).reverse(), 0);
  tx.addOutput(payout, amount - 10000n);
  tx.addOutput(fromHex('6a20' + digest), 0n);
  const parts = tx.toHex().split(digest);
  assert.equal(parts.length, 2);
  tx.setWitness(0, [schnorr.sign(tx.hashForWitnessV1(0, [payout], [amount], 0), miner, zero)]);
  await broadcast(tx);
  const [hash] = await generate(6);
  const block = await rpc('getblock', hash);
  assert.deepEqual(block.tx.slice(1), [tx.getId()]);
  const path: PathStep[] = [{ op: 'prepend', arg: fromHex(parts[0]) }, { op: 'append', arg: fromHex(parts[1]) },
    { op: 'sha256' }, { op: 'sha256' }, { op: 'prepend', arg: fromHex(block.tx[0]).reverse() },
    { op: 'sha256' }, { op: 'sha256' }];
  const tree = path.reduceRight<ProofNode>((next, step) => ({ ops: [{ ...step, next }] }),
    { attest: [{ bitcoin: block.height }] });
  const proof = writeDetached(fromHex(digest), tree);
  const [att] = bitcoinAttestations(proof, fromHex(digest));
  const header = await rpc('getblockheader', await rpc('getblockhash', att.height));
  assert.equal(header.confirmations, 6);
  assert.equal(toHex(att.message.slice().reverse()), header.merkleroot);
  return { digest, proof: toHex(proof), height: att.height, root: header.merkleroot, tx: await measure(tx) };
}

async function campaign() {
  for (let i = 0; i < 300; i++) {
    if (node.exitCode !== null) throw new Error('Isolated node exited');
    try { await rpc('getblockchaininfo'); break; } catch { await delay(100); }
  }
  assert.equal((await rpc('getblockchaininfo')).chain, 'regtest');
  assert.equal(await rpc('getblockhash', 0), genesis);
  const network = await rpc('getnetworkinfo');
  assert.equal(network.networkactive, false);
  assert.equal(network.version, 310100);
  const blocks = await generate(115);
  let index = 0;
  const rows = [];
  const rejected: Record<string, string> = {};
  let chainChange;
  const anchors = [];
  for (const [label, depth, extra] of [['key', 0, 0], ['single', 0, 0], ['pair', 1, 0],
      ['threshold', 1, 0], ['boundary', 6, 0], ['rounding', 6, 2]] as const) {
    const k = BigInt(30 + index), internal = schnorr.getPublicKey(scalar(k)), signer = scalar(k + 100n);
    const siblings = Array.from({ length: depth }, (_, i) => tapLeaf(Uint8Array.of(0x51 + i)));
    const multi = label === 'threshold';
    const keys = (multi ? [201n, 202n, 203n] : [k]).map(n => ({ key: toHex(schnorr.getPublicKey(scalar(n))), sk: scalar(n) }))
      .sort((a, b) => a.key < b.key ? -1 : 1);
    const policy: ContractPolicy = { format: 'qproof-taproot-consent-v1', application_digest: dualHex(utf8(label)),
      relation: multi ? 'threshold-leaf' : 'internal', threshold: multi ? 2 : 1, path: multi ? siblings.map(toHex) : [],
      participants: keys.map(({ key }, i) => ({ id: toHex(scalar(BigInt(i + 1))), key, role: 'owner' })) };
    const script = multi ? ownerScript(policy) :
      concat(new Uint8Array(extra).fill(0x61), Uint8Array.of(32), schnorr.getPublicKey(signer), Uint8Array.of(0xac));
    const root = siblings.reduce(tapBranch, tapLeaf(script));
    const original = taprootPublicOutput(internal, root);
    const oldControl = concat(Uint8Array.of(192 | original.parity), internal, ...siblings);
    const agreement = makeSetupAgreement({ salt: toHex(sha256(utf8(label))), genesis, nonce: toHex(scalar(k)),
      internal: toHex(internal), root: toHex(root), shadow_key: shadow.public_key, policy, value_sats: 4_999_990_000 });
    const { setup_hex } = agreement;
    if (multi) {
      const consents = keys.slice(0, 2).map(({ key, sk }) => ({ key, signature: toHex(schnorr.sign(consentDigest(agreement), sk, zero)) }));
      const acceptance = shadowSign(shadowSeed, acceptanceMessage(agreement, consents), ACCEPT_CONTEXT);
      anchors.push(await stamp(verifySetupConsent(agreement, { consents, acceptance }, shadow.public_key), blocks[12]));
    }
    const adj = deriveTaprootAdjunct(setup_hex);
    const pair: { funding: Measurement; spend: Measurement; output: string; control: string | null }[] = [];
    for (const graft of [false, true]) {
      const output = graft ? fromHex(adj.script_pubkey) : original.script;
      const control = graft ? graftTaprootPath(setup_hex, script, oldControl) : oldControl;
      const actual = tapPathRoot(script, control, output);
      if (graft) assert.deepEqual(actual, tapPathRoot(fromHex(adj.adjunct_script_hex), fromHex(adj.control_block), output));
      const coin = (await rpc('getblock', blocks[index++], 2)).tx[0];
      assert.equal(coin.vout[0].scriptPubKey.hex, toHex(payout));
      const amount = BigInt(Math.round(coin.vout[0].value * 1e8));
      const fund = new btc.Transaction();
      fund.version = 2;
      fund.addInput(fromHex(coin.txid).reverse(), 0);
      fund.addOutput(output, amount - 10000n);
      fund.setWitness(0, [schnorr.sign(fund.hashForWitnessV1(0, [payout], [amount], 0), miner, zero)]);
      await broadcast(fund);
      const [block] = await generate(1);
      if (graft) {
        const pin = { setup_hex, txid: fund.getId(), vout: 0, network_genesis: genesis };
        const statement = expectedTaprootFunding(pin, fund.toHex());
        assert.equal(statement.value_sats, agreement.value_sats);
        if (multi) {
          const signature = shadowSign(shadowSeed, statement, TAPROOT_FUNDING_CONTEXT);
          const result = verifyPinnedTaprootFunding({ statement, signature, shadow_key: shadow.public_key,
            control_block: adj.control_block }, pin, fund.toHex());
          assert.ok(result.ok);
          anchors.push(await stamp(result.stamp_digest, blocks[13]));
          const h = (await rpc('getblockheader', block)).height;
          assert.ok(anchors[0].height < h && h < anchors[1].height);
        }
      }
      if (graft && label === 'pair') chainChange = await reorg(fund, block);
      assert.equal((await rpc('gettxout', fund.getId(), 0)).scriptPubKey.hex, toHex(output));
      const spend = new btc.Transaction();
      spend.version = 2;
      spend.addInput(fund.getHash(), 0);
      spend.addOutput(payout, amount - 20000n);
      const key = label === 'key';
      const digest = spend.hashForWitnessV1(0, [output], [amount - 10000n], 0, key ? undefined : tapLeaf(script));
      const sig = schnorr.sign(digest, key ? tweaked(k, actual) : signer, zero);
      if (graft && label === 'pair') {
        const bad = control.slice(); bad[0] ^= 1;
        const samples = {
          adjunct: [fromHex(adj.adjunct_script_hex), fromHex(adj.control_block)],
          parity: [sig, script, bad], truncated: [sig, script, control.slice(0, -1)],
          sibling: [sig, script, oldControl], script: [sig, Uint8Array.of(81), control],
          signature: [concat(zero, zero), script, control],
        };
        for (const [name, witness] of Object.entries(samples)) {
          spend.setWitness(0, witness);
          const [test] = await rpc('testmempoolaccept', [spend.toHex()]);
          assert.equal(test.allowed, false);
          rejected[name] = test['reject-details'] || test['reject-reason'];
          assert.match(rejected[name], name === 'adjunct' ? /OP_RETURN/i : name === 'signature' ? /signature/i : /witness|control|taproot/i);
        }
      }
      const args = multi ? [new Uint8Array(), schnorr.sign(digest, keys[1].sk, zero), schnorr.sign(digest, keys[0].sk, zero)] : [sig];
      spend.setWitness(0, key ? [sig] : [...args, script, control]);
      await broadcast(spend);
      const [confirmed] = await generate(1);
      const witness = (await rpc('getrawtransaction', spend.getId(), true, confirmed)).vin[0].txinwitness;
      assert.deepEqual(witness, spend.ins[0].witness.map(toHex));
      pair.push({ funding: await measure(fund), spend: await measure(spend), output: toHex(output), control: key ? null : toHex(control) });
    }
    const [base, augmented] = pair;
    assert.equal(base.funding.size, augmented.funding.size);
    assert.equal(base.funding.weight, augmented.funding.weight);
    assert.equal(base.spend.stripped, augmented.spend.stripped);
    const wu = augmented.spend.weight - base.spend.weight;
    assert.equal(wu, label === 'key' ? 0 : depth === 6 ? 34 : 32);
    rows.push({ label, depth, script: toHex(script), base, augmented, wu, vbytes: augmented.spend.vsize - base.spend.vsize });
  }
  assert.deepEqual(rows.slice(-2).map(r => r.vbytes).sort(), [8, 9]);
  return { version: network.subversion, binary, genesis, chainChange, rejected, anchors, rows };
}

const dir = mkdtempSync(join(tmpdir(), 'qproof-regtest-'));
const port = randomInt(20000, 50000);
const node = spawn(executable, ['-regtest', '-datadir=' + dir, '-nosettings', '-disablewallet',
  '-listen=0', '-dnsseed=0', '-connect=0', '-networkactive=0', '-rpcbind=127.0.0.1',
  '-rpcport=' + port, '-mocktime=1800000000', '-printtoconsole=0'], { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] });
const exited = new Promise<void>(done => node.once('exit', () => done()));
try {
  console.log(JSON.stringify(await campaign(), null, 2));
} finally {
  if (node.exitCode === null) {
    try { await rpc('stop'); } catch { node.kill(); }
    await exited;
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
