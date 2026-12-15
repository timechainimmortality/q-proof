import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { confirmations, targetFromBits, bitsFromTarget, type HeaderSource, type TxInclusion } from '../src/index';

const bitcoind=process.env.QPA_BITCOIND, cli=process.env.QPA_BITCOIN_CLI;
const H=(x:Uint8Array)=>createHash('sha256').update(x).digest();
const h256=(x:Uint8Array)=>H(H(x));
const display=(x:Uint8Array)=>Buffer.from(x).reverse().toString('hex');
const internal=(s:string)=>Buffer.from(s,'hex').reverse();
function branchFor(txids:string[],position:number) {
  let level:Buffer[]=txids.map(internal);
  let i=position;
  const branch:string[]=[];
  while(level.length>1){
    branch.push(display(level[i^1]??level[i]));
    const next:Buffer[]=[];
    for(let j=0;j<level.length;j+=2)next.push(h256(Buffer.concat([level[j],level[j+1]??level[j]])));
    i=Math.floor(i/2);level=next;
  }
  return {branch,root:display(level[0])};
}
type Block={hash:string;height:number;confirmations:number;merkleroot:string;tx:string[];chainwork:string;bits:string};
type Header={height:number;confirmations:number;merkleroot:string;chainwork:string;bits:string};

test('QPA-06: isolated Bitcoin Core regtest SPV, chainwork and actual active-chain reorganization differential', {skip: !bitcoind||!cli,timeout:120000},async()=>{
  const dir=mkdtempSync(join(tmpdir(),'qpa06-core-'));
  const base=['-regtest','-datadir='+dir,'-rpcport=19443'];
  const rpc=(...args:string[])=>execFileSync(cli!,[...base,'-rpcwait',...args],{encoding:'utf8',timeout:30000}).trim();
  const json=<T>(...args:string[]):T=>JSON.parse(rpc(...args)) as T;
  const hashAt=(h:number)=>rpc('getblockhash',String(h));
  const header=(hash:string)=>json<Header>('getblockheader',hash,'true');
  const block=(hash:string)=>json<Block>('getblock',hash,'1');
  const tip=()=>Number(rpc('getblockcount'));
  const source=():HeaderSource=>({kind:'trusted',tipHeight:async()=>tip(),merkleRootAt:async h=>{
    try{return internal(header(hashAt(h)).merkleroot);}catch{return null;}
  }});
  const check=async(txid:string,blk:Block)=>{
    const tx=json<{hex:string;confirmations:number}>('getrawtransaction',txid,'true',blk.hash);
    const pos=blk.tx.indexOf(txid);assert.ok(pos>=0);
    const p=branchFor(blk.tx,pos);assert.equal(p.root,blk.merkleroot);
    const proof=rpc('gettxoutproof',JSON.stringify([txid]),blk.hash);
    assert.ok(json<string[]>('verifytxoutproof',proof).includes(txid));
    const inclusion:TxInclusion={height:blk.height,pos,branch:p.branch};
    assert.equal(await confirmations(tx.hex,txid,inclusion,source()),tx.confirmations);
    return {tx,inclusion,proof};
  };
  let proc: ReturnType<typeof spawn> | null = null;
  let started=false;
  try {
    proc=spawn(bitcoind!,[...base,'-server=1','-listen=0','-connect=0','-dnsseed=0','-discover=0','-fallbackfee=0.0002','-printtoconsole=0'],{stdio:'ignore'});
    started=true;
    const cookie=join(dir,'regtest','.cookie');
    for(let i=0;i<150&&!existsSync(cookie);i++)await new Promise(r=>setTimeout(r,100));
    const info=json<{chain:string}>('getblockchaininfo');assert.equal(info.chain,'regtest');
    const version=rpc('getnetworkinfo');assert.ok(JSON.parse(version).version>=310000);
    rpc('createwallet','qpa06');
    const address=rpc('-rpcwallet=qpa06','getnewaddress');
    const recipient=rpc('-rpcwallet=qpa06','getnewaddress');
    json<string[]>('generatetoaddress','101',address);
    const id=rpc('-rpcwallet=qpa06','sendtoaddress',recipient,'1');
    const [oldHash]=json<string[]>('generatetoaddress','1',address);
    const old=block(oldHash);
    assert.ok(old.tx.length>=2 && old.tx.includes(id));
    const first=await check(id,old);
    assert.equal(first.tx.confirmations,1);
    json<string[]>('generatetoaddress','5',address);
    const mature=await check(id,old);
    assert.equal(mature.tx.confirmations,6);
    const workChecks=[1,2,100,101,102,103,107];
    for(const h of workChecks){
      const current=header(hashAt(h)),prior=header(hashAt(h-1));
      const bits=Number.parseInt(current.bits,16),target=targetFromBits(bits);
      assert.equal(bitsFromTarget(target),bits);
      assert.equal(BigInt('0x'+current.chainwork)-BigInt('0x'+prior.chainwork),(1n<<256n)/(target+1n));
      const raw=rpc('getblockheader',hashAt(h),'false');
      assert.equal(display(h256(Buffer.from(raw,'hex'))),hashAt(h));
    }
    rpc('invalidateblock',oldHash);
    assert.equal(tip(),101);
    assert.equal(await confirmations(first.tx.hex,id,first.inclusion,source()),0);
    assert.throws(()=>rpc('verifytxoutproof',first.proof));
    const alternateAddress=rpc('-rpcwallet=qpa06','getnewaddress');
    const [replacementHash]=json<string[]>('generatetoaddress','1',alternateAddress);
    const replacement=block(replacementHash);
    assert.equal(replacement.height,old.height);assert.notEqual(replacement.hash,old.hash);
    assert.notEqual(replacement.merkleroot,old.merkleroot);
    assert.equal(await confirmations(first.tx.hex,id,first.inclusion,source()),0);
    assert.throws(()=>rpc('verifytxoutproof',first.proof));
    assert.ok(replacement.tx.includes(id));
    const replaced=await check(id,replacement);assert.equal(replaced.tx.confirmations,1);
    json<string[]>('generatetoaddress','5',alternateAddress);
    assert.equal((await check(id,replacement)).tx.confirmations,6);
    console.log(JSON.stringify({nativeChain:'regtest',workChecks:workChecks.length,positiveSPV:4,orphanSPV:2,orphanCoreProofRejections:2,oldHeight:old.height,newHeight:replacement.height}));
  } finally {
    if(started)try{rpc('stop');}catch{/* best effort */ }
    if(proc&&proc.exitCode===null)try{proc.kill();}catch{/* best effort */ }
    // Wait for Core's datadir lock to be released before removing temporary files.
    for(let i=0;i<50;i++){
      try{rmSync(dir,{recursive:true,force:true});break;}catch{await new Promise(r=>setTimeout(r,100));}
    }
  }
});
