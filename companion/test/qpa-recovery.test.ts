import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seedToWords, wordsToSeed, shadowIdentity } from '../src/companion';
import { deriveSalt, shadowSign, shadowVerify, type ShadowAlgorithm } from '../../core/src/index';

test('QPA-04: recovery preserves entropy, algorithm-tagged identity and derived salt', () => {
  const seed = Uint8Array.from({length:32}, (_, i) => i + 1);
  const words = seedToWords(seed);
  assert.equal(words.length,24);
  const restored = wordsToSeed('  ' + words.join('  ').toUpperCase() + '  ');
  assert.deepEqual(restored,seed);
  assert.throws(()=>wordsToSeed(words.slice(0,23)));
  const ref = 'ab'.repeat(32) + ':0';
  assert.equal(deriveSalt(seed,'receipt',ref),deriveSalt(restored,'receipt',ref));
  for(const algorithm of ['SLH-DSA-SHA2-128f','ML-DSA-65'] as ShadowAlgorithm[]) {
    const identity = shadowIdentity(seed,algorithm);
    assert.deepEqual(shadowIdentity(restored,algorithm),identity);
    const value={format:'qpa-04',ref};
    const context='QPROOF/TEST/RECOVERY';
    const sig=shadowSign(seed,value,context,algorithm);
    assert.equal(shadowSign(restored,value,context,algorithm),sig);
    assert.equal(shadowVerify(value,sig,identity.public_key,context),true);
  }
  assert.notEqual(shadowIdentity(restored,'ML-DSA-65').key_id,shadowIdentity(restored).key_id);
  assert.equal(shadowIdentity(restored).algorithm,'SLH-DSA-SHA2-128f');
});
