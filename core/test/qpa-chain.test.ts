import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { ValidatedHeaderChain, targetFromBits, bitsFromTarget, retargetBits, switchToHeavier, confirmations, type HeaderSource } from '../src/index';
import { FakeChain, fund } from './fixtures';

const GENESIS='0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a29ab5f49ffff001d1dac2b7c';
const GEN='000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f';
const BLOCK1='010000006fe28c0ab6f1b372c1a6a246ae63f74f931e8365e15a089c68d6190000000000982051fd1e4ba744bbbe680e1fee14677ba1a3c3540bf7b1cdb606e857233e0e61bc6649ffff001d01e36299';
const H=(x:Uint8Array)=>createHash('sha256').update(x).digest();
const hashHeader=(x:string)=>H(H(Buffer.from(x,'hex'))).reverse().toString('hex');
const main=()=>new ValidatedHeaderChain({height:0,header:GENESIS},GEN);
const POW=(1n<<224n)-1n;
const PERIOD=1209600;
function compactOracle(t:bigint):number {
  if(t===0n)return 0;
  let hex=t.toString(16);
  if(hex.length%2)hex='0'+hex;
  let size=hex.length/2;
  let word=Number.parseInt(hex.slice(0,6).padEnd(6,'0'),16);
  if(word>=0x800000){word=Math.floor(word/256);size++;}
  return size*0x1000000+word;
}
function decodeOracle(bits:number):bigint {
  const exponent=Math.floor(bits/0x1000000);
  const word=bits%0x800000;
  return exponent>=3?BigInt(word)*256n**BigInt(exponent-3):BigInt(word)/256n**BigInt(3-exponent);
}
test('QPA-06: Core mainnet difficulty vectors and independent compact/retarget arithmetic',()=>{
  // Bitcoin Core v31.3 src/test/pow_tests.cpp, commit 107ecee166a4ddf7acb8d9cc9b8627888becea91.
  for(const [bits,first,last,expected] of [
    [0x1d00ffff,1261130161,1262152739,0x1d00d86a],
    [0x1d00ffff,1231006505,1233061996,0x1d00ffff],
    [0x1c05a3f4,1279008237,1279297671,0x1c0168fd],
    [0x1c387f6f,1263163443,1269211443,0x1d00e1fd],
  ])assert.equal(retargetBits(bits,first,last),expected);
  let vectors=0,retargets=0;
  for(let exponent=1;exponent<=29;exponent++)for(let i=1;i<=128;i++){
    const word=((i*7919)%0x7ffffe)+1;
    const bits=exponent*0x1000000+word;
    const t=decodeOracle(bits);
    if(t===0n||t>POW)continue;
    assert.equal(targetFromBits(bits),t);
    assert.equal(bitsFromTarget(t),compactOracle(t));
    vectors++;
    for(const dt of [-100,0,1,302399,302400,302401,1209600,4838399,4838400,4838401,1e8]){
      const span=BigInt(Math.max(PERIOD/4,Math.min(4*PERIOD,dt)));
      const adjusted=t*span/BigInt(PERIOD);
      assert.equal(retargetBits(bits,100000,100000+dt),compactOracle(adjusted>POW?POW:adjusted));
      retargets++;
    }
  }
  console.log(JSON.stringify({corePublishedVectors:4,vectors,retargets}));
});
test('QPA-06: real pinned headers, checkpoint validation, atomic append and cutoff pin witness',async()=>{
  assert.equal(hashHeader(GENESIS),GEN);
  const c=main();
  const h1=hashHeader(BLOCK1);
  assert.throws(()=>c.append([BLOCK1,BLOCK1]),/link/);
  assert.equal(c.tip,0);
  c.append([BLOCK1]);
  assert.equal(c.hashAt(1),h1);
  assert.equal(c.workAbove(0),(1n<<256n)/(decodeOracle(0x1d00ffff)+1n));
  assert.equal(c.workAbove(1),0n);
  for(const h of [-1,2,0.5,NaN])assert.throws(()=>c.workAbove(h));
  for(const height of [-2016,NaN,Infinity,1])assert.throws(()=>new ValidatedHeaderChain({height,header:GENESIS},GEN));
  const malformed=GENESIS.slice(0,144)+'ffff7f20'+GENESIS.slice(152);
  assert.throws(()=>new ValidatedHeaderChain({height:0,header:malformed},hashHeader(malformed)),/proof of work/);
  const pin={height:1,hash:h1};
  const held=c.clone(); c.truncate(0);
  assert.equal(held.hashAt(pin.height),pin.hash);
  assert.notEqual(c.hashAt(pin.height),pin.hash);
  assert.equal(held.tip,1);
  const offered=async(h:number)=>held.hashAt(h);
  const next=await switchToHeavier(c,1,offered,async()=>[BLOCK1]);
  assert.equal(next.hashAt(1),pin.hash);assert.equal(c.tip,0);
  await assert.rejects(switchToHeavier(c,1,offered,async()=>[]),/Incomplete/);
  await assert.rejects(switchToHeavier(c,1,offered,async()=>[BLOCK1,BLOCK1]),/oversized/);
  await assert.rejects(switchToHeavier(c,1,async h=>h===0?GEN:'ab'.repeat(32),async()=>[BLOCK1]),/tip changed/);
  assert.equal(await switchToHeavier(held,0,offered,async()=>[],0),held);
  assert.equal(c.tip,0);
});

// Abstract branch adapter deliberately supplies already-admitted symbolic headers.
// This isolates the real async selection/control flow, not proof-of-work admission.
type SymbolicBlock={id:string;work:bigint;prev:string};
class SymbolicChain {
  readonly base=0;
  blocks:SymbolicBlock[];
  constructor(blocks:SymbolicBlock[]){this.blocks=blocks.slice();}
  get tip(){return this.blocks.length-1;}
  hashAt(h:number){return this.blocks[h]?.id??null;}
  clone(){return new SymbolicChain(this.blocks);}
  truncate(h:number){this.blocks.length=h+1;}
  append(encoded:string[]){
    for(const raw of encoded){
      const b=JSON.parse(raw) as {id:string;work:number;prev:string};
      if(b.prev!==this.hashAt(this.tip))throw Error('symbolic link');
      this.blocks.push({...b,work:BigInt(b.work)});
    }
  }
  workAbove(h:number){return this.blocks.slice(h+1).reduce((s,b)=>s+b.work,0n);}
}
const asValidated=(c:SymbolicChain)=>c as unknown as ValidatedHeaderChain;
const mkBranch=(prefix:SymbolicBlock[],label:string,len:number,w:number)=>{
  const b=prefix.slice();
  for(let i=0;i<len;i++)b.push({id:label+':'+i,work:BigInt(w),prev:b[b.length-1].id});
  return new SymbolicChain(b);
};
test('QPA-06: exhaustive bounded complete-offer selection, held-work and fork bounds',async()=>{
  let cases=0;
  const root=[{id:'g',prev:'',work:1n}];
  for(let common=0;common<=2;common++)for(let a=0;a<=3;a++)for(let b=0;b<=3;b++)for(let wa=1;wa<=3;wa++)for(let wb=1;wb<=3;wb++){
    const prefix=mkBranch(root,'p',common,1).blocks;
    const held=mkBranch(prefix,'h',a,wa), offered=mkBranch(prefix,'o',b,wb);
    const hh=held.hashAt(held.tip), ot=offered.tip;
    const fetch=async(start:number,count:number)=>offered.blocks.slice(start,start+Math.min(count,1)).map(x=>JSON.stringify({...x,work:Number(x.work)}));
    const got=await switchToHeavier(asValidated(held),ot,async h=>offered.hashAt(h),fetch,10);
    assert.equal(got.hashAt(got.tip),a*wa<b*wb?offered.hashAt(ot):hh);
    assert.equal(held.hashAt(held.tip),hh);
    cases++;
  }
  assert.equal(cases,432);
  const a=mkBranch(root,'a',3,1),b=mkBranch(root,'b',4,1);
  await assert.rejects(switchToHeavier(asValidated(a),b.tip,async h=>b.hashAt(h),async()=>[],2),/No common/);
  console.log(JSON.stringify({symbolicSelectionCases:cases}));
});
test('QPA-06: SPV rejects malformed or nonrepresentable confirmation observations',async()=>{
  const c=new FakeChain(),out=fund(c,7,50000);
  c.mine(6);
  const t=await c.transaction(out.txid);
  assert.ok(t?.inclusion);
  assert.equal(await confirmations(t.hex,out.txid,t.inclusion,c.headers),7);
  for(const tip of [NaN,Infinity,-1,0.5,Number.MAX_SAFE_INTEGER+1,Number.MAX_SAFE_INTEGER]){
    const h:HeaderSource={kind:'trusted',merkleRootAt:c.headers.merkleRootAt,tipHeight:async()=>tip};
    assert.equal(await confirmations(t.hex,out.txid,t.inclusion,h),0);
  }
});
