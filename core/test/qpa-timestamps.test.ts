import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { bitcoinAttestations, evaluatePath, prunedProof, stampDigest, receiptDigest, verifyAnchor, type HeaderSource, type Receipt } from '../src/index';
import { FakeChain, fund, makeReceipt } from './fixtures';

type Op = { op: 'sha256' } | { op: 'append' | 'prepend'; arg: Uint8Array };
type Item = { height: number } | { pending: true } | { step: Op; child: Item[] };
const magic = Buffer.from('004f70656e54696d657374616d7073000050726f6f6600bf89e2e884e89294','hex');
const btcTag = Buffer.from('0588960d73d71901','hex');
const pendingTag = Buffer.from('83dfe30d2ef90c8e','hex');
const B = (b: number) => Buffer.from([b]);
const H = (v: Uint8Array) => createHash('sha256').update(v).digest();
const V = (n: number) => {
  const b: number[] = [];
  do { const q=n%128; n=Math.floor(n/128); b.push(q+(n?128:0)); } while(n);
  return Buffer.from(b);
};
const varbytes = (b: Uint8Array) => Buffer.concat([V(b.length),b]);
function encodeNode(items: Item[]): Buffer {
  assert.ok(items.length>0);
  const out: Buffer[]=[];
  for (const [i,item] of items.entries()) {
    if (i+1<items.length) out.push(B(255));
    if ('height' in item) out.push(B(0),btcTag,varbytes(V(item.height)));
    else if ('pending' in item) out.push(B(0),pendingTag,varbytes(Buffer.from([0])));
    else {
      const step=item.step;
      if(step.op==='sha256')out.push(B(8));
      else out.push(B(step.op==='append'?240:241),varbytes(step.arg));
      out.push(encodeNode(item.child));
    }
  }
  return Buffer.concat(out);
}
const detached = (d: Uint8Array, tree: Item[]) => Buffer.concat([magic,B(1),B(8),d,encodeNode(tree)]);
const step = (op: Op, msg: Uint8Array): Buffer => op.op==='sha256'?H(msg):op.op==='append'?Buffer.concat([msg,op.arg]):Buffer.concat([op.arg,msg]);
function oracle(tree: Item[], msg: Uint8Array, path: Op[]=[]): {height:number; message:Buffer; path:Op[]}[] {
  return tree.flatMap(x=>'height' in x?[{height:x.height,message:Buffer.from(msg),path}]:
    'pending' in x?[]:oracle(x.child,step(x.step,msg),[...path,x.step]));
}
const branch = (id: number, height: number): Item => ({
  step:{op:'append',arg:B(id)}, child:[{step:{op:'sha256'},child:[{height}]}],
});
const msgFor = (d: Uint8Array,id:number) => H(Buffer.concat([d,B(id)]));

test('QPA-05: independent binary writer and native SHA-256 on branched timestamp paths', () => {
  let leaves=0, prunes=0;
  for(let i=0;i<128;i++){
    const d=H(Buffer.from('synthetic QPA-05 '+i));
    const tree:Item[]=[{pending:true},{height:i+1},
      {step:{op:'prepend',arg:B(i)},child:[
        {step:{op:'sha256'},child:[{height:1000+i},{height:2000+i}]},
        {step:{op:'append',arg:Buffer.from([i,255-i])},child:[
          {step:{op:'sha256'},child:[{height:3000+i}]}]}]},
      branch(127-i,4000+i)];
    const raw=detached(d,tree), expected=oracle(tree,d), actual=bitcoinAttestations(raw,d);
    assert.equal(actual.length,expected.length);
    for(const [k,e] of expected.entries()){
      const a=actual[k]; assert.equal(a.height,e.height);
      assert.deepEqual(Buffer.from(a.message),e.message);
      assert.deepEqual(Buffer.from(evaluatePath(d,e.path)),e.message);
      assert.deepEqual(Buffer.from(evaluatePath(d,a.path!)),e.message);
      leaves++;
      const p=prunedProof(raw,d,e.height,e.message);
      const after=bitcoinAttestations(p,d);
      assert.equal(after.length,1); assert.equal(after[0].height,e.height);
      assert.deepEqual(Buffer.from(after[0].message),e.message); prunes++;
    }
  }
  assert.equal(leaves,640); assert.equal(prunes,640);
  console.log(JSON.stringify({trees:128,leaves,prunes}));
});

test('QPA-05: malformed proof and documented resource boundaries', () => {
  const d=H(Buffer.from('parser fixture'));
  const p=detached(d,[branch(1,17)]);
  let prefixes=0;
  for(let i=0;i<p.length;i++){assert.throws(()=>bitcoinAttestations(p.subarray(0,i),d));prefixes++;}
  assert.throws(()=>bitcoinAttestations(p,Buffer.alloc(32)));
  assert.throws(()=>bitcoinAttestations(Buffer.concat([p,B(0)]),d));
  const bad=Buffer.from(p);bad[0]^=1;assert.throws(()=>bitcoinAttestations(bad,d));
  const pre=Buffer.concat([magic,B(1),B(8),d]);
  for(const tag of [0x02,0x03,0x67,0xf2,0xf3,0xaa]){
    assert.throws(()=>bitcoinAttestations(Buffer.concat([pre,B(tag),encodeNode([{height:1}])]),d));
  }
  assert.throws(()=>bitcoinAttestations(Buffer.alloc(65537),d));
  assert.throws(()=>bitcoinAttestations(detached(d,[{step:{op:'append',arg:Buffer.alloc(4096)},child:[{height:1}]}]),d));
  let deep: Item[]=[{height:1}];
  for(let i=0;i<257;i++)deep=[{step:{op:'sha256'},child:deep}];
  assert.throws(()=>bitcoinAttestations(detached(d,deep),d),/deep/);
  const wide: Item[]=Array.from({length:4096},()=>({step:{op:'sha256'},child:[{height:1}]}));
  assert.throws(()=>bitcoinAttestations(detached(d,wide),d),/large/);
  console.log(JSON.stringify({rejectedTruncatedPrefixes:prefixes,otherNegativeCases:13}));
});

function anchorFixture() {
  const c=new FakeChain(), o=fund(c,7,50000);
  const receipt=makeReceipt(o,31);
  const digest=stampDigest(receiptDigest(receipt));
  const d=Buffer.from(digest,'hex');
  const wrap=(tree:Item[]):Receipt=>({...receipt,anchor:{type:'opentimestamps',digest,proof:detached(d,tree).toString('base64'),bitcoin_block_height:1}});
  return {d,wrap};
}
function view(tip:number, roots:Map<number,Uint8Array|null>, errors=new Set<number>()):HeaderSource {
  return {kind:'trusted',tipHeight:async()=>tip,merkleRootAt:async h=>{
    if(errors.has(h))throw Error('missing fixture');
    return roots.get(h)??null;
  }};
}

test('QPA-05: root-specific pruning preserves the verified branch when heights repeat', async()=>{
  const {d,wrap}=anchorFixture(), root=msgFor(d,2);
  const headers=view(20,new Map([[10,root]]));
  for(const tree of [[branch(1,10),branch(2,10)],[branch(2,10),branch(1,10)]]){
    const r=wrap(tree), raw=Buffer.from(r.anchor!.proof,'base64');
    const v=await verifyAnchor(r,headers,6);
    assert.deepEqual(v,{ok:true,height:10,unchecked:null});
    assert.throws(()=>prunedProof(raw,d,10),/Ambiguous/);
    const proof=prunedProof(raw,d,10,root);
    assert.deepEqual(await verifyAnchor({...r,anchor:{...r.anchor!,proof:Buffer.from(proof).toString('base64')}},headers,6),v);
    assert.throws(()=>prunedProof(raw,d,10,Buffer.alloc(32)));
  }
  const raw=detached(d,[branch(2,10),branch(2,10)]);
  assert.deepEqual(Buffer.from(bitcoinAttestations(prunedProof(raw,d,10),d)[0].message),root);
});

test('QPA-05: eligibility and earliest unchecked result match independent observation oracle', async()=>{
  const {d,wrap}=anchorFixture();
  const heights=[2,4,6], states=['valid','wrong','missing','throw','absent'] as const;
  const orders=[[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]];
  let cases=0, positive=0, unknown=0;
  for(const a of states)for(const b of states)for(const c of states){
    const ss=[a,b,c], roots=new Map<number,Uint8Array|null>(), errors=new Set<number>();
    ss.forEach((s,i)=>{if(s==='valid')roots.set(heights[i],msgFor(d,i+1));else if(s==='wrong')roots.set(heights[i],Buffer.alloc(32));else if(s==='throw')errors.add(heights[i]);});
    for(const order of orders)for(const tip of [4,6,8])for(const depth of [1,3]){
      const items=order.filter(i=>ss[i]!=='absent').map(i=>branch(i+1,heights[i]));
      const r=wrap(items.length?items:[{pending:true}]);
      const v=await verifyAnchor(r,view(tip,roots,errors),depth);
      const eligible=heights.filter(h=>h+depth<=tip+1);
      const valid=eligible.filter(h=>ss[heights.indexOf(h)]==='valid');
      const best=valid.length?Math.min(...valid):null;
      const unresolved=eligible.filter(h=>['missing','throw'].includes(ss[heights.indexOf(h)])&&(best===null||h<best));
      const unchecked=unresolved.length?Math.min(...unresolved):null;
      assert.equal(v.ok,best!==null);assert.equal(v.unchecked,unchecked);
      if(v.ok){assert.equal(v.height,best);positive++;}
      if(unchecked!==null)unknown++;
      cases++;
    }
  }
  assert.equal(cases,4500);
  console.log(JSON.stringify({cases,positive,unknown}));
});

test('QPA-05: invalid tip/depth refused; revalidation invalidates an orphaned root',async()=>{
  const {d,wrap}=anchorFixture(), r=wrap([branch(2,10)]);
  const roots=new Map([[10,msgFor(d,2)]]);
  for(const tip of [NaN,Infinity,-1,10.5,Number.MAX_SAFE_INTEGER+1])assert.deepEqual(await verifyAnchor(r,view(tip,roots),1),{ok:false,reason:'Invalid header tip',unchecked:0});
  for(const depth of [0,-1,NaN,Infinity,1.5,10001])assert.deepEqual(await verifyAnchor(r,view(20,roots),depth),{ok:false,reason:'Invalid timestamp confirmation depth',unchecked:0});
  assert.equal((await verifyAnchor(r,view(15,roots),6)).ok,true);
  assert.equal((await verifyAnchor(r,view(14,roots),6)).ok,false);
  assert.equal((await verifyAnchor(r,view(15,new Map([[10,Buffer.alloc(32)]])),6)).ok,false);
  const missing=await verifyAnchor(r,view(15,new Map()),6);
  assert.equal(missing.ok,false);assert.equal(missing.unchecked,10);
});
