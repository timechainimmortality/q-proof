// Bundles the @noble cryptography the engine uses into one local package, qproof-crypto-block.
// LavaMoat gives each package its own compartment; post-quantum key generation makes hundreds of
// thousands of hash calls, and crossing compartments on each one made it crawl. As one package,
// those calls stay inside one compartment, and LavaMoat still walls the block off from everything else.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const names = fs.readFileSync(path.join(here, 'src/entries.txt'), 'utf8').trim().split('\n').map(l => l.split(' ')[0]);
const out = path.join(here, 'package');
// @noble/curves' FFT helper has an object method named `eval`; LavaMoat's wrapper rewrites every `eval(` to an
// indirect call, which breaks a method definition. Spelling the key as ["eval"] is the same method.
const evalMethod = {
  name: 'eval-method',
  setup(b) {
    b.onLoad({ filter: /@noble[\\/]curves[\\/]abstract[\\/]fft\.js$/ }, args => {
      const src = fs.readFileSync(args.path, 'utf8');
      const out = src.replace(/^(\s*)eval\(a, x, brp = false\) \{/m, '$1["eval"](a, x, brp = false) {');
      if (out === src) throw new Error('eval-method: expected method not found; check the @noble/curves version');
      return { contents: out, loader: 'js' };
    });
  },
};
fs.rmSync(out, { recursive: true, force: true });
await build({
  entryPoints: names.map(n => path.join(here, 'src', n + '.js')),
  outdir: out, bundle: true, splitting: true, format: 'esm', platform: 'neutral', target: 'es2020',
  chunkNames: 'chunks/[name]-[hash]', mainFields: ['module', 'main'], conditions: ['import', 'default'],
  nodePaths: [path.join(root, 'core/node_modules')], legalComments: 'inline', logLevel: 'warning', plugins: [evalMethod],
});
fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify({ name: 'qproof-crypto-block', version: '1.0.0', type: 'module', sideEffects: false }, null, 2) + '\n');
console.log('built qproof-crypto-block');
