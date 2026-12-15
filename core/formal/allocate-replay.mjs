import { readFileSync } from 'node:fs';
const source=readFileSync(new URL('../src/custody.ts',import.meta.url),'utf8');
async function replay(source) {
  const m=source.match(/export function allocate\(values: readonly number\[\], total: number\): number\[\] \{[\s\S]*?\n\}/);
  if(!m)throw Error("pinned allocate function not found");
  const js=m[0].replace("export function allocate(values: readonly number[], total: number): number[]","function allocate(values, total)");
  const allocate=new Function(js+"\nreturn allocate;")();
  const c={vectors:0,oracleChecks:0,conservationChecks:0,capacityChecks:0,monotonicityChecks:0,boundaryChecks:0};
  const sum=xs=>xs.reduce((a,b)=>a+b,0);
  const oracle=(vs,t)=>vs.map((v,i)=>Math.min(v,Math.max(0,t-sum(vs.slice(0,i)))));
  const eq=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
  function check(vs,t) {
    const got=allocate(vs,t),want=oracle(vs,t);
    c.oracleChecks++; if(!eq(got,want))throw Error("oracle");
    c.conservationChecks++;if(sum(got)!==Math.min(t,sum(vs)))throw Error("conservation");
    for(let i=0;i<vs.length;i++){c.capacityChecks++;if(!(0<=got[i]&&got[i]<=vs[i]))throw Error("capacity");}
    return got;
  }
  function visit(vs) {
    c.vectors++;
    let last=null;
    for(let t=0;t<=sum(vs)+2;t++){
      const got=check(vs,t);
      if(last)for(let i=0;i<vs.length;i++){c.monotonicityChecks++;if(last[i]>got[i])throw Error("monotonicity");}
      last=got;
    }
    if(vs.length<5)for(let v=0;v<=4;v++)visit([...vs,v]);
  }
  visit([]);
  const M=2100000000000000;
  for(const vs of [[M],[M-1,1],[0,M],[M/2,M/2],[1,2,M-3]])for(const t of [0,1,M/2,M-1,M]){check(vs,t);c.boundaryChecks++;}
  return {status:"PASS",scope:"Pinned allocate source body with type syntax removed; pure integer arithmetic under valid Bitcoin money bounds; no custody signatures, chain or global accounting replay",counts:c};
}
console.log(JSON.stringify(await replay(source),null,2));
