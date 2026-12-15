import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import * as core from '../src/index';
import { FakeChain, fund, makeReceiptV5, publishAndStamp, policy } from './fixtures';
import type { RegistryHead, RegistryEvent, Step } from '../src/registry';

const BASELINE=process.env.QPA_EXPECT_BASELINE==='1';
const TIME='2026-12-09T11:00:00Z';
const H=(b:Uint8Array)=>createHash('sha384').update(b).digest('hex');
const key=ml_dsa65.keygen(new Uint8Array(32).fill(83)); // public synthetic fixture
const pub=Buffer.concat([Buffer.from('308207b2300b0609608648016503040312038207a100','hex'),Buffer.from(key.publicKey)]).toString('base64url');
const pin='key_'+H(Buffer.from(pub,'base64url'));
const record=(sequence:number,digest?:string):RegistryEvent=>({kind:'record',sequence,digest:digest??sequence.toString(16).padStart(64,'0'),received_at:TIME});
const sorted=(o:object)=>JSON.stringify(Object.fromEntries(Object.entries(o).sort(([a],[b])=>a<b?-1:a>b?1:0)));
const leaf=(e:RegistryEvent)=>H(Buffer.concat([Buffer.from([0]),Buffer.from(sorted(e))]));
const node=(a:string,b:string)=>H(Buffer.concat([Buffer.from([1]),Buffer.from(a,'hex'),Buffer.from(b,'hex')]));
function tree(leaves:string[]):{root:string;paths:Step[][]}{
  assert.ok(leaves.length);
  if(leaves.length===1)return {root:leaves[0],paths:[[]]};
  // Independent recursive split at the largest power of two strictly below n.
  const k=2**Math.floor(Math.log2(leaves.length-1));
  const a=tree(leaves.slice(0,k)),b=tree(leaves.slice(k));
  return {root:node(a.root,b.root),paths:[
    ...a.paths.map(p=>[...p,{side:'right' as const,hash:b.root}]),
    ...b.paths.map(p=>[...p,{side:'left' as const,hash:a.root}]),
  ]};
}
function makeHead(events:RegistryEvent[],height=1,previous_hash:string|null=null):RegistryHead{
  return {format:'qproof-registry-head-v1',service_id:pin,height,previous_hash,
    first_sequence:events[0].sequence,last_sequence:events[events.length-1].sequence,event_count:events.length,
    merkle_root:tree(events.map(leaf)).root,sealed_at:TIME};
}
const signature=(head:RegistryHead)=>Buffer.from(ml_dsa65.sign(Buffer.from('QPROOF/REGISTRY-HEAD/v1\n'+sorted(head)),key.secretKey,{extraEntropy:false})).toString('base64url');
const signed=(head:RegistryHead)=>({head,signature:signature(head)});
const proof=(events:RegistryEvent[],i:number,head=makeHead(events))=>({...signed(head),public_key:pub,event:events[i],index:i,path:tree(events.map(leaf)).paths[i]});

test('QPA-08: all admitted tree shapes and every leaf against independent recursive SHA-384 oracle',()=>{
  const all=Array.from({length:256},(_,i)=>record(i+1));
  let inclusions=0,leafChecks=0,negatives=0;
  for(let n=1;n<=256;n++){
    const events=all.slice(0,n),t=tree(events.map(leaf)),h=makeHead(events);
    assert.equal(h.merkle_root,t.root);
    for(const [i,e] of events.entries()){
      assert.equal(core.leafHash(e),leaf(e));leafChecks++;
      const p=t.paths[i];
      assert.ok(p.length<=8);
      assert.equal(core.verifyInclusion(e,i,p,h),true,n+':'+i);inclusions++;
      if(i===0||i===n-1||i===Math.floor(n/2)){
        const reject=(event:RegistryEvent,index:number,path:Step[])=>{
          assert.equal(core.verifyInclusion(event,index,path,h),false);negatives++;
        };
        reject({...e,digest:'ff'.repeat(32)},i,p);
        reject(e,i+1,p);
        reject(e,i,[...p,{side:'left',hash:'00'.repeat(48)}]);
        if(p.length){
          reject(e,i,p.slice(1));
          reject(e,i,[{...p[0],side:p[0].side==='left'?'right':'left'},...p.slice(1)]);
          reject(e,i,[{...p[0],hash:'00'.repeat(48)},...p.slice(1)]);
        }
      }
    }
  }
  assert.equal(inclusions,32896);assert.equal(leafChecks,32896);
  console.log(JSON.stringify({treeWidths:256,inclusions,leafChecks,negatives}));
});

test('QPA-08: real pinned-key signatures, record binding and signed schema controls',()=>{
  assert.equal(core.keyId(pub),pin);
  for(const n of [1,2,3,7,128,255,256]){
    const events=Array.from({length:n},(_,i)=>record(i+1)),p=proof(events,n-1);
    assert.equal(core.headHash(p.head),H(Buffer.from(sorted(p.head))));
    assert.equal(core.verifyRecord(p,pin,p.event.digest),true);
    assert.equal(core.verifyRecord(p,'key_'+'00'.repeat(48),p.event.digest),false);
    assert.equal(core.verifyRecord(p,pin,'ff'.repeat(32)),false);
  }
  const events=[record(1)],h=makeHead(events);
  const malformed:RegistryHead[]=[
    {...h,height:0},
    {...h,previous_hash:'00'.repeat(48)},
    {...h,sealed_at:'not a time'},
    {...h,first_sequence:0,last_sequence:0},
    {...h,first_sequence:-1,last_sequence:-1},
    {...h,extra:'unexpected'} as RegistryHead,
    {...h,height:2,previous_hash:null},
  ];
  for(const bad of malformed){
    const sig=signature(bad);
    assert.equal(ml_dsa65.verify(Buffer.from(sig,'base64url'),Buffer.from('QPROOF/REGISTRY-HEAD/v1\n'+sorted(bad)),key.publicKey),true);
    assert.equal(core.verifyHead(bad,sig,pub,pin),BASELINE);
  }
  for(const e of [{...events[0],received_at:'not a time'},{...events[0],extra:'unexpected'}]){
    const p=proof([e],0);
    assert.equal(core.verifyRecord(p,pin,e.digest),BASELINE);
  }
  const wide=Array.from({length:257},(_,i)=>record(i+1)),wh=makeHead(wide),wt=tree(wide.map(leaf));
  assert.equal(core.verifyInclusion(wide[0],0,wt.paths[0],wh),BASELINE);
  assert.equal(core.verifyHead(wh,signature(wh),pub,pin),false);
  const p=proof(events,0);
  assert.equal(core.verifyRecord({...p,path:null as unknown as Step[]},pin,p.event.digest),false);
  assert.equal(core.verifyRecord({...p,signature:p.signature+'='},pin,p.event.digest),false);
  console.log(JSON.stringify({baseline:BASELINE,signedHeadShapes:malformed.length,signedEventShapes:2,wideTreeCase:1,validSignedRecords:7}));
});

test('QPA-08: signed observations cannot establish global append-only consistency',()=>{
  const a=signed(makeHead([record(1)]));
  const b=signed(makeHead([record(2)],2,core.headHash(a.head)));
  const c=signed(makeHead([record(2,'bb'.repeat(32))],2,core.headHash(a.head)));
  assert.equal(core.verifyHead(b.head,b.signature,pub,pin),true);
  assert.equal(core.verifyHead(c.head,c.signature,pub,pin),true);
  assert.equal(b.head.height,c.head.height);
  assert.notEqual(core.headHash(b.head),core.headHash(c.head));
  if(!BASELINE){
    assert.equal(core.verifyHeadSuccessor(a,b,pub,pin),true);
    assert.equal(core.verifyHeadSuccessor(a,c,pub,pin),true);
    // Both are individually authenticated adjacent observations. Comparing retained heads detects the fork.
    const d=signed(makeHead([record(3)],3,core.headHash(b.head)));
    assert.equal(core.verifyHeadSuccessor(b,d,pub,pin),true);
    assert.equal(core.verifyHeadSuccessor(c,d,pub,pin),false);
    assert.equal(core.verifyHeadSuccessor(a,d,pub,pin),false);
    assert.equal(core.verifyHeadSuccessor(a,signed(makeHead([record(3)],2,core.headHash(a.head))),pub,pin),false);
    assert.equal(core.verifyHeadSuccessor(a,b,pub,'key_'+'00'.repeat(48)),false);
    assert.equal(core.verifyHeadSuccessor(a,{...b,signature:'bad'},pub,pin),false);
  }
  console.log(JSON.stringify({baseline:BASELINE,locallyValidConflictingHeads:2,successorCases:BASELINE?0:8}));
});

test('QPA-08: retained receipt and timestamp verify without registry availability',async()=>{
  const c=new FakeChain(),out=fund(c,7,50000);
  c.mine(6);
  const r=await publishAndStamp(c,makeReceiptV5(out,31));
  const digest=core.stampDigest(core.receiptDigest(r));
  const p=proof([record(1,digest)],0);
  assert.equal(core.verifyRecord(p,pin,digest),true);
  // Retain only the receipt and its timestamp, plus a fixed independently supplied header view.
  assert.equal((await core.verifyAnchor(r,c.headers,6)).ok,true);
  const v=await core.rootStanding(r,out.hex,c.fundingHeight(out.txid),{receipts:[],complete:false},c.headers,policy(1000000));
  assert.equal(v.status,'standing');
  // A signed registry record alone cannot replace the receipt's timestamp.
  const {anchor:_,...bare}=r;
  assert.equal((await core.rootStanding(bare,out.hex,c.fundingHeight(out.txid),{receipts:[],complete:true},c.headers,policy(1000000))).status,'unanchored');
  assert.equal((await core.rootStanding(r,out.hex,c.fundingHeight(out.txid),{receipts:[],complete:true},c.headers,policy())).status,'conflicts-unknown');
});
