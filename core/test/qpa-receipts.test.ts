import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, hkdfSync } from 'node:crypto';
import { Buffer } from 'node:buffer';
import * as bitcoin from 'bitcoinjs-lib';
import { slh_dsa_sha2_128f } from '@noble/post-quantum/slh-dsa.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import {
  bindingText, bip322Sighash, canonical, decode64url, keyAlgorithm, keyId,
  messageDigest, receiptContext, receiptDigest, shadowIdentity, shadowSign,
  shadowVerify, signCompact, signMessageCompact, verifyReceiptSignatures,
  stampDigest, type ClaimFormat, type Network, type OutputClaim, type Receipt,
  type ShadowAlgorithm,
} from '../src/index';
import { FakeChain, fund, seed } from './fixtures';

const hash = (alg: string, bytes: Uint8Array | string) => createHash(alg).update(bytes).digest();
const saltLabel = 'QPROOF/SHADOW-KEY/SLH-DSA-SHA2-128f/v1';

test('QPA-04: native HKDF and hash oracle, DER identity and raw signature interoperability', () => {
  for (const s of [seed(7), Uint8Array.from({length:32}, (_, i) => i)]) {
    const value = { test: 'QPA-04', version: 1 };
    const msg = Buffer.from('{"test":"QPA-04","version":1}');
    const label = 'QPROOF/TEST/RECEIPT-BINDING';
    const context = Buffer.from(label);
    for (const algorithm of ['SLH-DSA-SHA2-128f','ML-DSA-65'] as ShadowAlgorithm[]) {
      const slh = algorithm === 'SLH-DSA-SHA2-128f';
      const expanded = slh ? Buffer.from(hkdfSync('sha256', s, Buffer.from(saltLabel), Buffer.alloc(0), 48)) : Buffer.from(s);
      const impl = slh ? slh_dsa_sha2_128f : ml_dsa65;
      const keys = impl.keygen(expanded);
      try {
        const der = Buffer.concat([Buffer.from(slh ? '3030300b0609608648016503040315032100' : '308207b2300b0609608648016503040312038207a100','hex'), Buffer.from(keys.publicKey)]);
        const id = shadowIdentity(s, algorithm);
        assert.equal(id.public_key, der.toString('base64url'));
        assert.equal(id.key_id, 'key_' + hash('sha384', der).toString('hex'));
        assert.equal(id.wallet_id, 'wal_' + hash('sha384', Buffer.concat([Buffer.from('QPROOF/WALLET/v1\0'),der])).toString('hex'));
        assert.equal(keyId(id.public_key), id.key_id);
        assert.equal(keyAlgorithm(id.public_key), algorithm);
        const sig = impl.sign(msg, keys.secretKey, {context, extraEntropy:false});
        const wrapped = shadowSign(s, value, label, algorithm);
        assert.equal(wrapped, Buffer.from(sig).toString('base64url'));
        assert.equal(impl.verify(decode64url(wrapped), msg, keys.publicKey, {context}), true);
        assert.equal(shadowVerify(value, Buffer.from(sig).toString('base64url'), id.public_key, label), true);
        assert.equal(shadowSign(s, value, label, algorithm), wrapped);
        assert.equal(shadowVerify(value, wrapped + '=', id.public_key, label), false);
        assert.equal(shadowVerify(value, wrapped, id.public_key + '=', label), false);
      } finally {
        keys.secretKey.fill(0);
        expanded.fill(0);
      }
    }
  }
});

const compactSize = (n: number) => n < 253 ? Buffer.from([n]) : Buffer.from([253,n&255,n>>8]);
function independentMessageDigest(text: string) {
  const magic = Buffer.from('Bitcoin Signed Message:\n');
  const msg = Buffer.from(text);
  return hash('sha256', hash('sha256', Buffer.concat([compactSize(magic.length), magic, compactSize(msg.length), msg])));
}
function bindingOracle(c: OutputClaim) {
  // All fixtures contain ASCII member names, integers and plain strings.
  const json = JSON.stringify(Object.fromEntries(Object.entries(c).sort(([a],[b])=>a<b?-1:a>b?1:0)));
  const v = c.format;
  if(v === 'qproof-output-v5') {
    const payload = Buffer.concat([Buffer.from(c.salt!, 'hex'),Buffer.from('QPROOF/OUTPUT/v5/BIND\n'+json)]);
    return 'Q-Proof v5 '+hash('sha256',payload).toString('hex')+hash('sha3-256',payload).toString('hex');
  }
  if(v === 'qproof-output-v4')return 'Q-Proof v4 '+hash('sha256','QPROOF/OUTPUT/v4/BIND\n'+json).toString('hex');
  return (v==='qproof-output-v3'?'Q-Proof Bitcoin output v3\n':'Q-Proof Bitcoin mainnet output v1\n')+json;
}
const formats: ClaimFormat[]=['qproof-mainnet-output-v1','qproof-mainnet-output-v2','qproof-output-v3','qproof-output-v4','qproof-output-v5'];
const networks: Network[]=['mainnet','signet','testnet4'];

for(const algorithm of ['SLH-DSA-SHA2-128f','ML-DSA-65'] as ShadowAlgorithm[]) {
  test('QPA-04: receipt format/network/signature binding matrix '+algorithm, () => {
    const s=seed(52);
    const id=shadowIdentity(s,algorithm);
    let positives=0, mutations=0, crossNetworks=0;
    for(const network of networks)for(const format of formats){
      if(format.startsWith('qproof-mainnet-')&&network!=='mainnet')continue;
      const out=fund(new FakeChain(),11,123456,network);
      const claim:OutputClaim={format,network,txid:out.txid,vout:0,address:out.payment.address!,value_sats:out.value,qproof_key:id.public_key};
      if(format!=='qproof-mainnet-output-v1')claim.issued_at='2026-12-09T10:00:00Z';
      if(format==='qproof-output-v5')claim.salt='12'.repeat(32);
      const text=bindingOracle(claim);
      assert.equal(bindingText(claim),text);
      const line=format==='qproof-output-v4'||format==='qproof-output-v5';
      if(line)assert.equal(text.length,format==='qproof-output-v4'?75:139);
      const digest=independentMessageDigest(text);
      assert.deepEqual(Buffer.from(messageDigest(text)),digest);
      for(const encoding of line?['bip322','message']:['bip322']){
        let bitcoin_signature:string;
        if(encoding==='message')bitcoin_signature=Buffer.from(signMessageCompact(digest,out.priv,39)).toString('base64');
        else {
          const sig=bitcoin.script.signature.encode(signCompact(bip322Sighash(text,out.payment.output!,out.pubkey),out.priv),bitcoin.Transaction.SIGHASH_ALL);
          bitcoin_signature='smp'+Buffer.concat([Buffer.from([2,sig.length]),Buffer.from(sig),Buffer.from([33]),Buffer.from(out.pubkey)]).toString('base64');
        }
        const r:Receipt={claim,bitcoin_signature,qproof_signature:shadowSign(s,{claim,bitcoin_signature},receiptContext(claim),algorithm)};
        assert.equal(verifyReceiptSignatures(r,out.hex,network).ok,true,format+'/'+network+'/'+encoding);
        positives++;
        const pre=Buffer.from(canonical({claim,bitcoin_signature,qproof_signature:r.qproof_signature}));
        const payload=format==='qproof-output-v5'?Buffer.concat([Buffer.from(claim.salt!,'hex'),pre]):pre;
        const fp=hash('sha256',payload).toString('hex')+(format==='qproof-output-v5'?hash('sha3-256',payload).toString('hex'):'');
        assert.equal(receiptDigest(r),fp);
        assert.equal(stampDigest(fp),fp.length===128?hash('sha256',Buffer.from(fp,'hex')).toString('hex'):fp);
        for(const other of networks.filter(x=>x!==network)){
          assert.equal(verifyReceiptSignatures(r,out.hex,other).ok,false);
          crossNetworks++;
        }
        const changes:Partial<OutputClaim>[]=[{txid:'00'.repeat(32)},{vout:1},{value_sats:claim.value_sats+1},{address:'unrelated'}];
        if(claim.issued_at)changes.push({issued_at:'2026-12-09T10:01:00Z'});
        if(claim.salt)changes.push({salt:'13'.repeat(32)});
        for(const change of changes){
          assert.equal(verifyReceiptSignatures({...r,claim:{...claim,...change}},out.hex,network).ok,false);
          mutations++;
        }
        const bad=Buffer.from(decode64url(r.qproof_signature));bad[0]^=1;
        assert.equal(verifyReceiptSignatures({...r,qproof_signature:bad.toString('base64url')},out.hex,network).ok,false);
        mutations++;
      }
    }
    assert.equal(positives,17);
    assert.equal(crossNetworks,34);
    console.log(JSON.stringify({algorithm,positives,mutations,crossNetworks}));
  });
}
