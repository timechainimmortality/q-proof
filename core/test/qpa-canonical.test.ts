import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonical, hasExactKeys } from '../src/canonical';
import { receiptContext, type OutputClaim, type ClaimFormat } from '../src/receipt';
import { custodyContext, type CustodyTransfer, type TransferFormat } from '../src/custody';
import { HEAD_PREFIX } from '../src/registry';
import { shadowIdentity, shadowSign, shadowVerify, type ShadowAlgorithm } from '../src/shadow-key';

test('QPA-03: canonical admission for ordinary JSON data', () => {
  assert.equal(canonical({ z: 1, a: ['😀', 0] }), '{"a":["😀",0],"z":1}');
  assert.equal(canonical({ ['😀']: 1 }), '{"😀":1}');
  const sparse = Array(1);
  Object.assign(sparse, { extra: 0 });
  assert.throws(() => canonical(sparse), /Sparse/);
  for (const c of ['\uD800', '\uDC00']) {
    assert.throws(() => canonical(c), /Unicode/);
    assert.throws(() => canonical({ [c]: 1 }), /object keys/);
  }
  class RecordLike { a = 1; }
  assert.equal(hasExactKeys(new RecordLike(), ['a']), false);
  assert.equal(hasExactKeys(Object.defineProperty({ extra: 1 }, 'a', { value: 1, enumerable: false }), ['a']), false);
  assert.equal(hasExactKeys(Object.assign(Object.create(null), { a: 1 }), ['a']), true);
  assert.equal(hasExactKeys({ a: 1 }, ['a']), true);
  assert.equal(hasExactKeys({ a: 1, b: 2 }, ['a']), false);
});

const receiptFormats: ClaimFormat[] = ['qproof-mainnet-output-v1', 'qproof-mainnet-output-v2', 'qproof-output-v3', 'qproof-output-v4', 'qproof-output-v5'];
const transferFormats: TransferFormat[] = ['qproof-custody-v1', 'qproof-custody-v2', 'qproof-custody-v3'];
const receiptTags = receiptFormats.map(format => receiptContext({ format } as OutputClaim));
const custodyTags = transferFormats.map(format => custodyContext({ format } as CustodyTransfer));
const tags = [...new Set([...receiptTags, ...custodyTags])];

test('QPA-03: actual context inventory, including legacy alias and separate registry framing', () => {
  assert.deepEqual(receiptTags, ['QPROOF/MAINNET-OUTPUT/v1', 'QPROOF/MAINNET-OUTPUT/v1', 'QPROOF/OUTPUT/v3', 'QPROOF/OUTPUT/v4', 'QPROOF/OUTPUT/v5']);
  assert.deepEqual(custodyTags, ['QPROOF/CUSTODY/v1', 'QPROOF/CUSTODY/v2', 'QPROOF/CUSTODY/v3']);
  assert.equal(tags.length, 7);
  assert.equal(HEAD_PREFIX, 'QPROOF/REGISTRY-HEAD/v1\n');
  assert.ok(tags.every(t => /^[\x20-\x7e]+$/.test(t) && Buffer.byteLength(t) <= 255));
});

for (const algorithm of ['SLH-DSA-SHA2-128f', 'ML-DSA-65'] as ShadowAlgorithm[]) {
  test('QPA-03: complete ordered context matrix, ' + algorithm, () => {
    const seed = new Uint8Array(32).fill(42); // synthetic public fixture only
    const id = shadowIdentity(seed, algorithm);
    const value = { a: 'context-test', b: 0 };
    for (const signer of tags) {
      const signature = shadowSign(seed, value, signer, algorithm);
      for (const verifier of tags) {
        assert.equal(shadowVerify(value, signature, id.public_key, verifier), signer === verifier, signer + ' -> ' + verifier);
      }
    }
    // The two legacy receipt formats intentionally share a tag. Their format fields remain signed.
    const a = { format: receiptFormats[0] };
    const b = { format: receiptFormats[1] };
    const signature = shadowSign(seed, a, receiptTags[0], algorithm);
    assert.equal(shadowVerify(a, signature, id.public_key, receiptTags[0]), true);
    assert.equal(shadowVerify(b, signature, id.public_key, receiptTags[1]), false);
  });
}
