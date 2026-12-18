// Run after webpack (build-engine.sh). The engine runs only in pages whose policy forbids evaluating strings
// (the extension's manifest and the web app's and Android wrapper's Content-Security-Policy). SES, the engine's
// lockdown, normally finds that out by trying it: the browser blocks each try, and Chrome lists the blocked tries
// as errors on the extension's card. This makes the same decisions without trying, and turns off SES's console
// notes, so people using Q-Proof see no alarming messages. The lockdown itself is unchanged.
// Each change must match exactly once, or the build stops.
import { readFileSync, writeFileSync } from 'node:fs';
const file = process.argv[2];
let s = readFileSync(file, 'utf8');
const swap = (from, to) => {
  const n = s.split(from).length - 1;
  if (n !== 1) throw new Error(`quiet-probes: expected one match, found ${n}: ${from.slice(0, 60)}`);
  s = s.replace(from, to);
};
swap(`return new FERAL_FUNCTION(
      'return (async function* AsyncGeneratorFunctionInstance() {})',
    )();`, `return (async function* AsyncGeneratorFunctionInstance() {}); // written directly: no string evaluation`);
swap(`functionAllowed = FERAL_FUNCTION('return true')();`, `functionAllowed = false; // this app's policy forbids it; not tried`);
swap(`evalAllowed = FERAL_EVAL('true');`, `evalAllowed = false; // this app's policy forbids it; not tried`);
swap(`FERAL_FUNCTION.prototype.constructor('return 1');`, `throw new TypeError('string evaluation is forbidden here'); // as the policy would; not tried`);
swap(`"lockdown":{"errorTaming":"unsafe",`, `"lockdown":{"reporting":"none","errorTaming":"unsafe",`);
writeFileSync(file, s);
console.log('quiet-probes: 5 changes');
