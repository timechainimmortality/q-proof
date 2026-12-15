import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rootStanding, verifyCustody, type Policy, type Proof, type Receipt } from '../src/index';
import { FakeChain, fund, makeReceipt, policy, publish, publishAndStamp, spend, shadow } from './fixtures';

const BASELINE = process.env.QPA_EXPECT_BASELINE === '1';
const NOW = 1000000;
async function roots() {
  const c = new FakeChain(), coin = fund(c, 7, 50000);
  c.mine(6);
  const honest = await publishAndStamp(c, makeReceipt(coin,31));
  const earlyCut = c.tip;
  const later = await publishAndStamp(c, makeReceipt(coin,32));
  const funding = c.fundingHeight(coin.txid);
  assert.notEqual(funding,null);
  return {c,coin,honest,later,funding,earlyCut};
}

test('QPA-09: direct root-standing policy, funding and evidence admission', async () => {
  const {c,coin,honest,funding}=await roots();
  const check=(p:Policy, f:number|null=funding, receipts:Receipt[]=[honest])=>
    rootStanding(honest,coin.hex,f,{receipts,complete:false},c.headers,p);
  assert.equal((await check(policy(NOW))).status,'standing');
  const badPolicies=[
    {...policy(NOW),allowTrustedHeaders:false},
    {...policy(NOW),cutoffHeight:NaN},
    {...policy(NOW),minConfirmations:0},
    {...policy(NOW),maxDepth:0},
  ];
  for(const p of badPolicies)assert.equal((await check(p)).status,BASELINE?'standing':'invalid');
  for(const h of [-1,NaN,0.5])assert.equal((await check(policy(NOW),h)).status,BASELINE?'standing':'invalid');
  assert.equal((await check(policy(NOW),funding,null as unknown as Receipt[])).status,BASELINE?'standing':'conflicts-unknown');
  assert.equal((await check({...policy(NOW),maxWork:1})).status,BASELINE?'standing':'conflicts-unknown');
  const r=await rootStanding(honest,coin.hex,funding,{receipts:[honest],complete:false},c.headers,policy(NOW),()=>false);
  assert.equal(r.status,'conflicts-unknown');
  console.log(JSON.stringify({baseline:BASELINE,policyCases:4,fundingCases:3,evidenceCases:1,defaultBudgetCases:1}));
});

test('QPA-09: same base source answer is weaker than same effective candidate universe',async()=>{
  const {c,coin,honest,later,funding,earlyCut}=await roots();
  const check=(r:Receipt,receipts:Receipt[],p:Policy=policy(NOW),complete=false)=>
    rootStanding(r,coin.hex,funding,{receipts,complete},c.headers,p);
  assert.equal((await check(honest,[])).status,'standing');
  assert.equal((await check(later,[])).status,'standing');
  for(const records of [[honest,later],[later,honest]]) {
    assert.equal((await check(honest,records)).status,'standing');
    assert.equal((await check(later,records)).status,'superseded');
  }
  assert.equal((await check(later,[],policy(earlyCut))).status,'after-cutoff');
  assert.equal((await check(honest,[],policy(),true)).status,'conflicts-unknown');
  assert.equal((await check(honest,Array.from({length:257},()=>honest))).status,'conflicts-unknown');
  console.log(JSON.stringify({sameSourceDifferentEffectiveView:2,sharedUniverseUnique:true,cutoff:true,completeIgnored:true,floodDenial:true}));
});

test('QPA-09: partial custody carries positive ancestry with other nonstanding roots present',async()=>{
  const c=new FakeChain(),a=fund(c,7,40000,'mainnet',1),b=fund(c,8,20000,'mainnet',2);
  c.mine(6);
  const ra=await publishAndStamp(c,makeReceipt(a,31));
  const rb=makeReceipt(b,31);
  publish(c,rb);
  const pa:Proof={type:'B',receipt:ra},pb:Proof={type:'B',receipt:rb};
  const s=spend(c,[
    {txid:a.txid,vout:0,value:a.value,qproof_sats:a.value,proof:pa},
    {txid:b.txid,vout:0,value:b.value,qproof_sats:b.value,proof:pb},
  ],[55000,4000],31,[shadow(32).key_id,null]);
  c.mine(6);
  const r=await verifyCustody(s.link,c,policy(NOW),{txid:s.txid,vout:0});
  assert.equal(r.verdict,'partial');
  assert.equal(r.output!.standing_sats,40000);
  assert.equal(r.output!.claimed_qproof_sats,55000);
  assert.ok(r.roots.some(x=>x.status==='standing'));
  assert.ok(r.roots.some(x=>x.status==='unanchored'));
});
