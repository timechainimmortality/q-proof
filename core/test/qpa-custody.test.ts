import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as bitcoin from 'bitcoinjs-lib';
import { Buffer } from 'node:buffer';
import {
  allocate, bitcoinParams, buildTransfer, custodyContext, custodyDigest, deriveSalt,
  publicKeyOf, shadowSign, verifyCustody, type CustodyLink, type Proof,
} from '../src/index';
import { FakeChain, TEST_ALG, fund, makeReceipt, policy, publishAndStamp, seed, shadow, spend } from './fixtures';

const NOW=1000000;
const BASELINE=process.env.QPA_EXPECT_BASELINE==='1';
const sum=(xs:number[])=>xs.reduce((a,b)=>a+b,0);
const save=(c:FakeChain,link:CustodyLink):Proof=>{
  const p:Proof={type:'C',link};
  c.proofs.set(custodyDigest(link),p);
  return p;
};

test('QPA-07: independent per-link allocation envelope and joint capacity',()=>{
  let vectors=0,cases=0,overCapacity=0,conservativeLoss=0;
  function visit(vs:number[]){
    vectors++;
    for(let a=0;a<=8;a++)for(let b=0;b<=8;b++){
      const A=allocate(vs,a),B=allocate(vs,b),J=allocate(vs,a+b);
      const envelope=A.map((x,i)=>Math.max(x,B[i]));
      const oracle=vs.map((v,i)=>Math.min(v,Math.max(0,Math.max(a,b)-sum(vs.slice(0,i)))));
      assert.deepEqual(envelope,oracle);
      assert.deepEqual(envelope,allocate(vs,Math.max(a,b)));
      assert.equal(sum(envelope),Math.min(Math.max(a,b),sum(vs)));
      assert.ok(envelope.every((v,i)=>v<=J[i]&&v<=vs[i]));
      assert.equal(sum(J)-sum(envelope),Math.min(a+b,sum(vs))-Math.min(Math.max(a,b),sum(vs)));
      if(A.some((x,i)=>x+B[i]>vs[i]))overCapacity++;
      if(sum(envelope)<sum(J))conservativeLoss++;
      cases++;
    }
    if(vs.length<4)for(let v=0;v<=4;v++)visit([...vs,v]);
  }
  visit([]);
  assert.equal(vectors,781);assert.equal(cases,63261);
  console.log(JSON.stringify({vectors,cases,overCapacity,conservativeLoss}));
});

test('QPA-07: distinct authorized input owners, nonadditive reports and one predecessor per input',async()=>{
  const c=new FakeChain();
  const a=fund(c,7,4000,'mainnet',1),b=fund(c,8,6000,'mainnet',2);
  c.mine(6);
  const ra=await publishAndStamp(c,makeReceipt(a,31));
  const rb=await publishAndStamp(c,makeReceipt(b,32));
  const tx=new bitcoin.Transaction();
  for(const o of [a,b])tx.addInput(Buffer.from(o.txid,'hex').reverse(),0);
  for(const [i,value] of [6000,3900].entries()){
    tx.addOutput(bitcoin.payments.p2wpkh({pubkey:publicKeyOf(seed(90+i)),network:bitcoinParams('mainnet')}).output!,BigInt(value));
  }
  const txid=c.addTx(tx),recipient=shadow(33).key_id;
  const links:CustodyLink[]=[];
  for(const [o,r,n] of [[a,ra,31],[b,rb,32]] as const){
    const proof:Proof={type:'B',receipt:r};
    const transfer=buildTransfer(tx.toHex(),shadow(n).public_key,'mainnet',
      [{txid:o.txid,vout:0,value_sats:o.value,qproof_sats:o.value,proof}],
      ()=>recipient,'2026-12-09T11:00:00Z',deriveSalt(seed(n),'link',txid));
    assert.ok(transfer);
    const link={transfer,signature:shadowSign(seed(n),transfer,custodyContext(transfer),TEST_ALG)};
    save(c,link);links.push(link);
  }
  c.mine(6);
  const rows:number[][]=[];
  for(const link of links){
    const row:number[]=[];
    for(let vout=0;vout<2;vout++){
      const report=await verifyCustody(link,c,policy(NOW),{txid,vout,recipient_key_id:recipient,payee_scripts:[Buffer.from(tx.outs[vout].script).toString('hex')]});
      assert.notEqual(report.verdict,'invalid');
      row.push(report.output!.standing_sats);
    }
    rows.push(row);
  }
  assert.deepEqual(rows,[[4000,0],[6000,0]]);
  assert.deepEqual(allocate([6000,3900],10000),[6000,3900]);
  assert.equal(rows[0][0]+rows[1][0],10000);
  // The current wire format names exactly one predecessor per input.
  // Demonstrate ordinary continuation using one chosen authenticated grant.
  const stronger:Proof={type:'C',link:links[1]};
  const next=spend(c,[{txid,vout:0,value:6000,qproof_sats:6000,proof:stronger}],[5900],33,[shadow(34).key_id]);
  c.mine(6);
  const report=await verifyCustody(next.link,c,policy(NOW),{txid:next.txid,vout:0});
  assert.equal(report.verdict,'standing');
  assert.equal(report.output!.standing_sats,5900);
  assert.equal(next.link.transfer.inputs.length,1);
  console.log(JSON.stringify({separate:rows,joint:[6000,3900],continuation:report.output!.standing_sats}));
});

async function dag(reverse:boolean){
  const c=new FakeChain(),out=fund(c,7,10000);
  c.mine(6);
  const r=await publishAndStamp(c,makeReceipt(out,31));
  const root:Proof={type:'B',receipt:r},owner=shadow(32).key_id;
  const p=spend(c,[{txid:out.txid,vout:0,value:10000,qproof_sats:10000,proof:root}],[4000,5900],31,[owner,owner]);
  const P=save(c,p.link);c.mine(6);
  const q=spend(c,[{txid:p.txid,vout:1,value:5900,qproof_sats:5900,proof:P}],[5800],32,[owner]);
  const Q=save(c,q.link);c.mine(6);
  const s=spend(c,[{txid:q.txid,vout:0,value:5800,qproof_sats:5800,proof:Q}],[5700],32,[owner]);
  const S=save(c,s.link);c.mine(6);
  const inputs=[
    {txid:p.txid,vout:0,value:4000,qproof_sats:4000,proof:P},
    {txid:s.txid,vout:0,value:5700,qproof_sats:5700,proof:S},
  ];
  if(reverse)inputs.reverse();
  const top=spend(c,inputs,[9600],32,[shadow(33).key_id]);
  c.mine(6);
  return {c,p,top};
}

test('QPA-07: shared-subtree memoization obeys the path limit independently of traversal order',async()=>{
  const outcomes:unknown[]=[];
  for(const reverse of [false,true]){
    const {c,p,top}=await dag(reverse);
    const one=await verifyCustody(p.link,c,{...policy(NOW),maxDepth:1},{txid:p.txid,vout:0});
    assert.equal(one.verdict,'standing');assert.equal(one.depth,1);
    const row:string[]=[];
    for(const maxDepth of [1,2,3,4,5]){
      const report=await verifyCustody(top.link,c,{...policy(NOW),maxDepth},{txid:top.txid,vout:0});
      const accepted=BASELINE ? maxDepth>=3||(!reverse&&maxDepth===2) : maxDepth>=4;
      assert.equal(report.verdict,accepted?'standing':'invalid',JSON.stringify({reverse,maxDepth,report}));
      if(accepted){assert.equal(report.depth,4);assert.equal(report.output!.standing_sats,9600);}
      else assert.match(report.reason??'',/longer/);
      row.push(report.verdict);
    }
    outcomes.push({reverse,row});
    const lowBudget=await verifyCustody(top.link,c,{...policy(NOW),maxDepth:4,maxWork:2},{txid:top.txid,vout:0});
    assert.equal(lowBudget.verdict,'invalid');assert.match(lowBudget.reason??'',/budget/);
  }
  console.log(JSON.stringify({baseline:BASELINE,outcomes}));
});
