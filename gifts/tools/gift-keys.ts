/**
 * Gift keys: one Q-Proof shadow key per gift, made on the recipient's own computer.
 *
 * Shadow keys are hash-based (SLH-DSA), so new public keys cannot be worked out from a public key the way a
 * Bitcoin xpub works. Instead this tool turns one gift seed (24 words, kept by the recipient) into a numbered list of
 * shadow keys and writes out only their public ids. The gift server gets that list and offers each new gift
 * the next unused id. Nothing secret leaves this computer.
 *
 *   Key number i:  seed_i = HKDF-SHA256(ikm = gift seed, salt = "QPROOF/GIFT-KEYS/v1", info = i as 4 bytes, 32 bytes)
 *                  shadow key = the Q-Proof core's shadowIdentity(seed_i), exactly as the app makes its key
 *
 * Each seed_i is itself an ordinary 32-byte shadow-key seed, so `words` prints it as the 24 words the Q-Proof
 * app already takes. To spend a gift with its standing, look up its key number and bring that key into the app.
 *
 * Usage (from the gifts folder):
 *   npm run keys -- new   [--count 20000] [--out gift-keys.txt]   make a gift seed, show its 24 words, write the list
 *   npm run keys -- list  [--count 20000] [--out gift-keys.txt]   write the list again from the 24 words
 *   npm run keys -- find  key_…                                     which number a key id is
 *   npm run keys -- words <number>                                  the 24 words of key number <number>
 * The 24 words are asked for on the terminal (not shown as typed); they can also be piped in.
 */
import { writeFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { shadowIdentity } from '../../core/src/index';

const SALT = new TextEncoder().encode('QPROOF/GIFT-KEYS/v1');
export const MAX_KEYS = 1_000_000;

/** The 32-byte shadow-key seed of gift key number i. */
export function giftKeySeed(giftSeed: Uint8Array, i: number): Uint8Array {
  if (giftSeed.length !== 32) throw new Error('The gift seed must be 32 bytes');
  if (!Number.isSafeInteger(i) || i < 0 || i >= 2 ** 32) throw new Error('Key numbers run from 0');
  const info = new Uint8Array(4);
  new DataView(info.buffer).setUint32(0, i);
  return hkdf(sha256, giftSeed, SALT, info, 32);
}

/** The public id of gift key number i. */
export function giftKeyId(giftSeed: Uint8Array, i: number): string {
  const s = giftKeySeed(giftSeed, i);
  try { return shadowIdentity(s).key_id; } finally { s.fill(0); }
}

export function giftKeyList(giftSeed: Uint8Array, count: number, onProgress?: (done: number) => void): string[] {
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_KEYS) throw new Error('--count must be 1 to ' + MAX_KEYS);
  const keys: string[] = [];
  for (let i = 0; i < count; i++) { keys.push(giftKeyId(giftSeed, i)); if (onProgress && (i + 1) % 1000 === 0) onProgress(i + 1); }
  return keys;
}

export const seedToWords = (seed: Uint8Array): string => entropyToMnemonic(seed, wordlist);
export function wordsToSeed(words: string): Uint8Array {
  const phrase = words.trim().toLowerCase().split(/\s+/).join(' ');
  if (phrase.split(' ').length !== 24 || !validateMnemonic(phrase, wordlist)) throw new Error('These are not 24 valid words');
  return mnemonicToEntropy(phrase, wordlist);
}

/** The key list file: comment lines, then one key id per line; line order is key number 0, 1, 2, … */
export function keyListText(keys: string[], fingerprint: string): string {
  return [
    '# Q-Proof gift keys: public shadow key ids, one per gift, in order from key number 0.',
    '# Made by tools/gift-keys.ts. Holds no secrets; the gift seed stays with its owner.',
    '# Gift seed fingerprint (key number 0): ' + fingerprint,
    ...keys,
    '',
  ].join('\n');
}

// ---------------------------------------------------------------- command line

async function askWords(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) {
    let s = '';
    for await (const c of process.stdin) s += c;
    return s;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const out = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
  out._writeToOutput = (s: string) => { if (s.includes(prompt)) out.output.write(s); };
  return new Promise(resolve => rl.question(prompt, a => { rl.close(); process.stdout.write('\n'); resolve(a); }));
}

function arg(args: string[], name: string, fallback: string): string {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

function writeList(seed: Uint8Array, count: number, out: string) {
  if (existsSync(out)) throw new Error(out + ' already exists; choose another --out or move it aside');
  const started = Date.now();
  const keys = giftKeyList(seed, count, done => process.stderr.write('\r' + done + ' of ' + count + ' keys'));
  process.stderr.write('\n');
  writeFileSync(out, keyListText(keys, keys[0]), { mode: 0o644 });
  console.log('Wrote ' + count + ' public key ids to ' + out + ' in ' + Math.round((Date.now() - started) / 1000) + ' s.');
  console.log('This file holds no secrets. Give it to whoever runs the gift page (setting QPG_RECIPIENT_KEY_LIST).');
}

async function main(argv: string[]) {
  const [cmd, ...args] = argv;
  const count = Number(arg(args, '--count', '20000'));
  const out = arg(args, '--out', 'gift-keys.txt');
  if (cmd === 'new') {
    const seed = globalThis.crypto.getRandomValues(new Uint8Array(32));
    console.log('\nYour new gift seed, 24 words. Write them on paper, in order, and keep them offline.');
    console.log('They are the only way to use the Q-Proof standing of gifts later. They cannot move any bitcoin.\n');
    seedToWords(seed).split(' ').forEach((w, i) => console.log(String(i + 1).padStart(2) + '. ' + w));
    console.log('');
    writeList(seed, count, out);
    seed.fill(0);
  } else if (cmd === 'list') {
    const seed = wordsToSeed(await askWords('Gift seed, 24 words: '));
    writeList(seed, count, out);
    seed.fill(0);
  } else if (cmd === 'find') {
    const target = args[0];
    if (!/^key_[a-f0-9]{96}$/.test(target ?? '')) throw new Error('Give a key id: key_ followed by 96 hex digits');
    const seed = wordsToSeed(await askWords('Gift seed, 24 words: '));
    for (let i = 0; i < count; i++) if (giftKeyId(seed, i) === target) { console.log('That is key number ' + i + '.'); return; }
    console.log('Not among the first ' + count + ' keys of this gift seed.');
    process.exitCode = 1;
  } else if (cmd === 'words') {
    const i = Number(args[0]);
    const seed = wordsToSeed(await askWords('Gift seed, 24 words: '));
    const child = giftKeySeed(seed, i);
    console.log('\nKey number ' + i + ' (' + shadowIdentity(child).key_id.slice(0, 20) + '…), as 24 words for the Q-Proof app:\n');
    seedToWords(child).split(' ').forEach((w, n) => console.log(String(n + 1).padStart(2) + '. ' + w));
    child.fill(0); seed.fill(0);
  } else {
    console.log('Usage: npm run keys -- new | list | find <key_id> | words <number>   [--count N] [--out file]');
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()!)) {
  main(process.argv.slice(2)).catch(e => { console.error((e as Error).message); process.exitCode = 1; });
}
