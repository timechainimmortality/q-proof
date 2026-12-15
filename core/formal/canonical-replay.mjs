// Independent bounded canonical JSON replay against core/src/canonical.ts.
import {readFileSync} from 'node:fs';
const patched=readFileSync(new URL('../src/canonical.ts',import.meta.url),'utf8');
function load(src){
  const js=src.replace(/^export type Json = .*;\n/m,"").replace("export const LIMITS","const LIMITS").replace(" } as const;"," };").replace("export function canonical(value: unknown, depth = 0): string","function canonical(value, depth = 0)").replace("const obj = value as Record<string, unknown>;","const obj = value;").replace("export function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown>","function hasExactKeys(value, keys)");
  return new Function(js+"\nreturn {canonical,hasExactKeys};")();
}
function audit(after){
  const next=load(after);
  const atoms=[null,false,true,0,1,-1,Number.MAX_SAFE_INTEGER,Number.MIN_SAFE_INTEGER,"","a","é","e\u0301","😀","\u0000","\r\n","\"\\","\u2028","\u2029"];
  const keys=["","0","01","10","a","z","é","e\u0301","😀","\uE000","\u0000"];
  const seen=new Map();
  let valid=0,roundtrips=0,order=0,collisions=0;
  function equal(a,b){
    if(a===b)return true;
    if(a===null||b===null||typeof a!=="object"||typeof b!=="object"||Array.isArray(a)!==Array.isArray(b))return false;
    const ak=Object.keys(a),bk=Object.keys(b);
    return ak.length===bk.length&&ak.every(k=>Object.prototype.hasOwnProperty.call(b,k)&&equal(a[k],b[k]));
  }
  function check(v,rev){
    const b=next.canonical(v);
    valid++;
    if(!equal(JSON.parse(b),v)||next.canonical(JSON.parse(b))!==b)throw Error("roundtrip");
    roundtrips++;
    if(seen.has(b)&&!equal(seen.get(b),v)){collisions++;throw Error("distinct JSON values");}
    seen.set(b,v);
    if(rev!==undefined){order++;if(next.canonical(rev)!==b)throw Error("member order");}
  }
  for(const a of atoms)check(a);
  for(const a of atoms)for(const b of atoms){check([a,b]);check({x:[a],y:{z:b}},{y:{z:b},x:[a]});}
  for(const a of atoms)for(const k of keys)check({[k]:a});
  for(const k of keys)for(const j of keys)if(k!==j)for(const a of atoms)check({[k]:a,[j]:true},{[j]:true,[k]:a});
  for(const n of [0,1,255,256])check(Array(n).fill(0));
  for(const n of [0,1,63,64])check(Object.fromEntries(Array.from({length:n},(_,i)=>["k"+i,i])));
  let nested=0;for(let i=0;i<12;i++)nested=[nested];check(nested);
  const reject=(fn,v)=>{try{fn(v);return false;}catch{return true;}};
  const sparse=Array(1);sparse.extra=0;
  const malformed=[
    ["sparse array",Array(1)],
    ["decorated dense array",Object.assign([1],{extra:0})],
    ["sparse plus extra enumerable member",sparse],
    ["unpaired high surrogate member name",{["\uD800"]:0}],
    ["unpaired low surrogate member name",{["\uDC00"]:0}],
    ["unpaired surrogate value","\uD800"],
    ["unsafe integer",Number.MAX_SAFE_INTEGER+1],
    ["negative zero",-0],
    ["noninteger",1.5],
    ["oversize array",Array(257).fill(0)],
    ["oversize record",Object.fromEntries(Array.from({length:65},(_,i)=>["k"+i,i]))],
    ["excess nesting",[nested]],
    ["reserved member",JSON.parse('{"__proto__":1}')]
  ];
  const cases=malformed.map(([name,v])=>{const b=reject(next.canonical,v);if(!b)throw Error("boundary expectation: "+name);return {name,rejected:b};});
  class RecordLike {constructor(){this.a=1;}}
  const mismatch=Object.defineProperty({extra:1},"a",{value:1,enumerable:false});
  for(const [name,v,expectAccept] of [["plain record",{a:1},true],["null prototype",Object.assign(Object.create(null),{a:1}),true],["record with wrong keys",{extra:1},false],["class instance",new RecordLike(),false],["nonenumerable member substitution",mismatch,false]]){
    const got=next.hasExactKeys(v,["a"]);if(got!==expectAccept)throw Error("shape expectation: "+name);cases.push({name,shapeAccepted:got});
  }
  return {status:"PASS",validEncodings:valid,roundtrips,memberOrderChecks:order,distinctCanonicalEncodings:seen.size,observedCollisions:collisions,boundaryCases:cases.length};
}
console.log(JSON.stringify(audit(patched),null,2));
