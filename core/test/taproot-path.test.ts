import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as bitcoin from 'bitcoinjs-lib';
import { tapleafHash, rootHashFromPath } from 'bitcoinjs-lib/src/payments/bip341';
import { concat, fromHex, sha256, toHex } from '../src/hash';
import { deriveTaprootAdjunct, expectedTaprootFunding, graftTaprootPath, tapBranch, tapLeaf,
  tapPathRoot, taprootPublicOutput } from '../src/taproot/adjunct';

// Public output/path fields from bitcoin/bips bip-0341/wallet-test-vectors.json,
// blob 11261b00ba24afb90b62109505d9ca5ddd773b3b. No signing fixtures.
const vectors = JSON.parse(readFileSync(new URL('./bip341-outputs.json', import.meta.url), 'utf8')) as {
  key: string; root: string | null; output: string;
  paths: { script: string; version: number; control: string; leaf: string }[];
}[];
const internal = fromHex(vectors[0].key);
const setup = (key: string, root: string) => '11'.repeat(32) + '01' + '22'.repeat(64) + key + root + '33'.repeat(112);

test('BIP341 wallet outputs, paths, versions and parity before and after graft', () => {
  assert.equal(vectors.length, 7);
  const seen = new Set<number>();
  for (const v of vectors) {
    const out = taprootPublicOutput(fromHex(v.key), v.root ? fromHex(v.root) : undefined);
    assert.equal(toHex(out.script), v.output);
    for (const p of v.paths) {
      const script = fromHex(p.script), control = fromHex(p.control);
      seen.add(control[0]);
      assert.equal(toHex(tapLeaf(script, p.version)), p.leaf);
      assert.equal(toHex(tapPathRoot(script, control, out.script)), v.root);
      const m = setup(v.key, v.root!), a = deriveTaprootAdjunct(m);
      const changed = graftTaprootPath(m, script, control);
      assert.equal(changed[0] & 0xfe, p.version);
      assert.deepEqual(changed.slice(1, -32), control.slice(1));
      const root = tapPathRoot(script, changed, fromHex(a.script_pubkey));
      assert.deepEqual(root, tapPathRoot(fromHex(a.adjunct_script_hex), fromHex(a.control_block), fromHex(a.script_pubkey)));
      for (const bit of [1, 2]) {
        const bad = control.slice(); bad[0] ^= bit;
        assert.throws(() => graftTaprootPath(m, script, bad));
      }
    }
  }
  assert.ok(seen.has(192) && seen.has(193) && (seen.has(250) || seen.has(251)));
});

test('malformed points and forbidden versions fail, CompactSize and branch ordering agree with bitcoinjs', () => {
  for (const k of [new Uint8Array(32), new Uint8Array(32).fill(255), internal.slice(1), concat(internal, internal)])
    assert.throws(() => taprootPublicOutput(k, internal));
  for (const version of [-2, 1, 0x50, 0xc1, 256, NaN]) assert.throws(() => tapLeaf(internal, version));
  for (const n of [0, 1, 252, 253, 65535, 65536, 4_000_000]) {
    const output = new Uint8Array(n).fill(0x51);
    assert.deepEqual(tapLeaf(output), tapleafHash({ output }));
  }
  assert.throws(() => tapLeaf(new Uint8Array(4_000_001)));
  const low = new Uint8Array(32), high = low.slice(); high[31] = 1;
  for (const [a, b] of [[low, high], [high, low], [low, low]])
    assert.deepEqual(tapBranch(a, b), rootHashFromPath(concat(new Uint8Array(33), b), a));
});

test('old depths 0/6/127 graft, 128 verifies but cannot graft, 129 and partial siblings fail', () => {
  for (const depth of [0, 6, 127, 128, 129]) {
    const path = Array.from({ length: depth }, (_, i) => sha256(Uint8Array.of(i)));
    const leaf = tapLeaf(internal), root = path.reduce(tapBranch, leaf);
    const out = taprootPublicOutput(internal, root);
    const control = concat(Uint8Array.of(192 | out.parity), internal, ...path);
    const m = setup(toHex(internal), toHex(root));
    assert.throws(() => tapPathRoot(internal, control.slice(1), out.script));
    if (depth <= 128) assert.deepEqual(tapPathRoot(internal, control, out.script), root);
    else assert.throws(() => tapPathRoot(internal, control, out.script));
    if (depth === 0) assert.throws(() => graftTaprootPath(m, internal, new Uint8Array(0)));
    if (depth >= 128) assert.throws(() => graftTaprootPath(m, internal, control));
    else tapPathRoot(internal, graftTaprootPath(m, internal, control), fromHex(deriveTaprootAdjunct(m).script_pubkey));
  }
});

test('funding byte boundary and exact nonzero output index', () => {
  const setup_hex = setup(toHex(internal), toHex(internal));
  const tx = new bitcoin.Transaction();
  tx.addInput(internal, 0);
  tx.addOutput(Uint8Array.of(0x6a), 0n);
  tx.addOutput(fromHex(deriveTaprootAdjunct(setup_hex).script_pubkey), 31n);
  // Byte-parser boundary only. Consensus validity remains the node's job.
  tx.setWitness(0, [new Uint8Array(65536)]);
  tx.setWitness(0, [new Uint8Array(65536 + 4_000_000 - tx.byteLength())]);
  const pin = { setup_hex, network_genesis: '22'.repeat(32), txid: tx.getId(), vout: 1 };
  const hex = tx.toHex();
  assert.equal(hex.length, 8_000_000);
  assert.equal(expectedTaprootFunding(pin, hex).value_sats, 31);
  assert.throws(() => expectedTaprootFunding(pin, hex + '00'), /encoding/);
  tx.setWitness(0, []);
  for (const vout of [-0, 0, 2, -1, 1.2, 2 ** 32]) assert.throws(() => expectedTaprootFunding({ ...pin, vout }, tx.toHex()));
  for (const bad of ['', tx.toHex().toUpperCase(), tx.toHex().slice(1), tx.toHex() + '00'])
    assert.throws(() => expectedTaprootFunding(pin, bad));
});
