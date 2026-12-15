import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const read = p => readFileSync(p, 'utf8');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const manifest = JSON.parse(read('app/blue_modules/qproof/core/MANIFEST.json'));
const ledger = JSON.parse(read('core/formal/CLAIM-LEDGER.json'));

assert.equal(git('hash-object', 'core/CORE.md'), ledger.spec_blob);

const coreFiles = readdirSync('core/src').filter(p => p.endsWith('.ts')).sort();
assert.deepEqual(Object.keys(manifest).sort(), coreFiles);
for (const path of coreFiles) {
  const bytes = readFileSync('core/src/' + path);
  assert.deepEqual(bytes, readFileSync('app/blue_modules/qproof/core/' + path), path);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), manifest[path], path);
}

const spec = read('core/CORE.md');
const ids = [...spec.matchAll(/^\| (INV \d+) \|/gm), ...spec.matchAll(/^\*\*(THM \d+) \(/gm)].map(x => x[1]);
assert.equal(ids.length, 27);
assert.deepEqual(ledger.claims.map(x => x.id), ids);
assert.equal(new Set(ids).size, 27);

const files = readdirSync('core/formal').filter(x => x.endsWith('.lean')).sort();
const byFile = new Map();
let declared = 0;
for (const file of files) {
  const s = read('core/formal/' + file);
  const names = [...s.matchAll(/^theorem (\w+)/gm)].map(x => x[1]);
  const prints = [...s.matchAll(/^#print axioms (\w+)/gm)].map(x => x[1]);
  assert.deepEqual(prints.sort(), names.slice().sort(), file);
  byFile.set(file, new Set(names));
  declared += names.length;
}
assert.equal(files.length, 10);
assert.equal(declared, 72);

let cited = 0;
for (const claim of ledger.claims) {
  assert.ok(claim.statement && claim.open && claim.source && claim.symbols, claim.id);
  assert.ok(['conditional', 'bounded'].includes(claim.status));
  assert.equal(Boolean(claim.declarations), claim.status === 'conditional', claim.id);
  if (!claim.declarations) continue;
  for (const group of claim.declarations.split('; ')) {
    const [file, names] = group.split(':');
    assert.ok(byFile.has(file), file);
    for (const name of names.split(',')) {
      assert.ok(byFile.get(file).has(name), file + ':' + name);
      cited++;
    }
  }
}

console.log(JSON.stringify({
  sourceMirrorFiles: coreFiles.length,
  claims: ids.length,
  conditional: ledger.claims.filter(c => c.status === 'conditional').length,
  bounded: ledger.claims.filter(c => c.status === 'bounded').length,
  leanFiles: files.length,
  declarations: declared,
  claimDeclarationReferences: cited,
}));
