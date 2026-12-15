/**
 * OpenTimestamps proofs, read and evaluated from first principles.
 *
 * A detached .ots proof starts from a 32-byte SHA-256 digest and applies a tree of operations to it. Some
 * leaves of the tree carry attestations; a Bitcoin attestation at height h says "the message here equals
 * the Merkle root of block h". If it does, the digest existed before block h was mined.
 *
 * This module turns a proof into its list of Bitcoin attestations, each with the message the operations
 * actually produce. It never trusts a height or a message written anywhere else. Checking those messages
 * against real block headers is anchor.ts's job.
 *
 * INV 6 (faithful evaluation). For each returned attestation {height, message}: message is the result of
 * applying the proof's operations, in order along one root-to-leaf path, to the proof's starting digest,
 * and the starting digest equals the digest the caller expected.
 *
 * Informal proof. parseDetached compares the file digest with `expected` before reading further. readTree
 * computes each child's message by applying its operation to the parent's message (applyOp), so every node
 * carries the value its path produces; attestations record the message of the node they are read at.
 *
 * INV 7 (operation whitelist). Only SHA-256, append and prepend are accepted: the operations calendar
 * servers and Bitcoin's own Merkle tree need. SHA-1, RIPEMD-160 and Keccak are refused, because a weaker
 * hash anywhere on the path caps the whole proof at that hash's strength; reverse and hexlify are refused
 * because standard calendars do not use them.
 *
 * Resource bounds: proof at most 64 KiB, tree depth at most 256, at most 4,096 nodes, messages at most
 * 4,096 bytes. A proof exceeding any bound is rejected, so evaluation time is bounded.
 */
import { Buffer } from 'buffer';
import { bytesEqual, concat, sha256 } from './hash';

const HEADER_MAGIC = Uint8Array.from([
  0x00, 0x4f, 0x70, 0x65, 0x6e, 0x54, 0x69, 0x6d, 0x65, 0x73, 0x74, 0x61, 0x6d, 0x70, 0x73, 0x00, 0x00, 0x50, 0x72, 0x6f,
  0x6f, 0x66, 0x00, 0xbf, 0x89, 0xe2, 0xe8, 0x84, 0xe8, 0x92, 0x94,
]);
const BITCOIN_TAG = Uint8Array.from([0x05, 0x88, 0x96, 0x0d, 0x73, 0xd7, 0x19, 0x01]);
const OP_SHA256 = 0x08, OP_APPEND = 0xf0, OP_PREPEND = 0xf1;
const REFUSED: Record<number, string> = { 0x02: 'SHA-1', 0x03: 'RIPEMD-160', 0x67: 'Keccak-256', 0xf2: 'reverse', 0xf3: 'hexlify' };
const LIMITS = { bytes: 64 * 1024, depth: 256, nodes: 4096, msg: 4096, arg: 4096 };

export interface BitcoinAttestation { height: number; message: Uint8Array; path?: PathStep[] }
/** One operation on the way from the file digest to an attestation. */
export type PathStep = { op: 'sha256' | 'append' | 'prepend'; arg?: Uint8Array };

class Reader {
  private i = 0;
  constructor(private b: Uint8Array) {}
  byte(): number { if (this.i >= this.b.length) throw new Error('Truncated proof'); return this.b[this.i++]; }
  bytes(n: number): Uint8Array { if (this.i + n > this.b.length) throw new Error('Truncated proof'); return this.b.subarray(this.i, (this.i += n)); }
  varuint(): number {
    let v = 0, shift = 0;
    for (;;) {
      const b = this.byte();
      v += (b & 0x7f) * 2 ** shift;
      if (!(b & 0x80)) break;
      shift += 7;
      if (shift > 49) throw new Error('varuint too large');
    }
    if (!Number.isSafeInteger(v)) throw new Error('varuint too large');
    return v;
  }
  varbytes(max: number): Uint8Array { const n = this.varuint(); if (n > max) throw new Error('Field too long'); return this.bytes(n); }
  end(): boolean { return this.i === this.b.length; }
}

function applyOp(tag: number, arg: Uint8Array | null, msg: Uint8Array): Uint8Array {
  const out = tag === OP_SHA256 ? sha256(msg) : tag === OP_APPEND ? concat(msg, arg!) : concat(arg!, msg);
  if (out.length > LIMITS.msg) throw new Error('Message too long');
  return out;
}

/** Bitcoin attestation payload: varuint height, nothing after it. */
function readBitcoinHeight(payload: Uint8Array): number {
  const r = new Reader(payload);
  const h = r.varuint();
  if (!r.end()) throw new Error('Bad Bitcoin attestation');
  return h;
}

/**
 * Reads one timestamp node for `msg`, depth-first, collecting Bitcoin attestations. Format (python-
 * opentimestamps): a sequence of items, each preceded by 0xff except the last; an item is 0x00 followed by
 * an attestation (8-byte tag, varbytes payload), or an operation tag (with varbytes argument for append
 * and prepend) followed by the child node.
 */
function readTree(r: Reader, msg: Uint8Array, depth: number, budget: { nodes: number }, out: BitcoinAttestation[], path: PathStep[] = []): void {
  if (depth > LIMITS.depth) throw new Error('Proof too deep');
  if (--budget.nodes < 0) throw new Error('Proof too large');
  const item = (tag: number) => {
    if (tag === 0x00) {
      const atTag = r.bytes(8);
      const payload = r.varbytes(LIMITS.arg);
      if (bytesEqual(atTag, BITCOIN_TAG)) out.push({ height: readBitcoinHeight(payload), message: msg, path: path.slice() });
      return; // pending and unknown attestations prove nothing and are skipped
    }
    if (REFUSED[tag]) throw new Error(REFUSED[tag] + ' is not accepted in Q-Proof timestamps');
    if (tag !== OP_SHA256 && tag !== OP_APPEND && tag !== OP_PREPEND) throw new Error('Unknown operation');
    const arg = tag === OP_SHA256 ? null : r.varbytes(LIMITS.arg);
    const step: PathStep = tag === OP_SHA256 ? { op: 'sha256' } : { op: tag === OP_APPEND ? 'append' : 'prepend', arg: Uint8Array.from(arg!) };
    readTree(r, applyOp(tag, arg, msg), depth + 1, budget, out, [...path, step]);
  };
  let tag = r.byte();
  while (tag === 0xff) {
    item(r.byte());
    tag = r.byte();
  }
  item(tag);
}

/**
 * The Bitcoin attestations a detached proof makes for `expected` (32-byte digest). Throws if the proof is
 * malformed, starts from another digest, uses a refused operation or exceeds a bound (INV 6, INV 7).
 */
export function bitcoinAttestations(proof: Uint8Array, expected: Uint8Array): BitcoinAttestation[] {
  if (proof.length > LIMITS.bytes) throw new Error('Proof too large');
  const r = new Reader(proof);
  if (!bytesEqual(r.bytes(HEADER_MAGIC.length), HEADER_MAGIC)) throw new Error('Not an OpenTimestamps proof');
  if (r.varuint() !== 1) throw new Error('Unsupported OpenTimestamps version');
  if (r.byte() !== OP_SHA256) throw new Error('Only SHA-256 file digests are accepted');
  const digest = r.bytes(32);
  if (!bytesEqual(digest, expected)) throw new Error('Proof is for another digest');
  const out: BitcoinAttestation[] = [];
  readTree(r, Uint8Array.from(digest), 0, { nodes: LIMITS.nodes }, out);
  if (!r.end()) throw new Error('Trailing bytes after proof');
  return out;
}

/* ---------- Writing, for calendars, servers and tests ---------- */

export type ProofNode = { attest?: { bitcoin?: number; pending?: string }[]; ops?: { op: 'sha256' | 'append' | 'prepend'; arg?: Uint8Array; next: ProofNode }[] };

function writeVaruint(out: number[], n: number) { do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 0x80; out.push(b); } while (n > 0); }
function writeVarbytes(out: number[], b: Uint8Array) { writeVaruint(out, b.length); out.push(...b); }

function writeNode(out: number[], node: ProofNode) {
  const items: (() => void)[] = [];
  for (const a of node.attest ?? []) items.push(() => {
    out.push(0x00);
    if (a.bitcoin !== undefined) { out.push(...BITCOIN_TAG); const p: number[] = []; writeVaruint(p, a.bitcoin); writeVarbytes(out, Uint8Array.from(p)); }
    else { out.push(0x83, 0xdf, 0xe3, 0x0d, 0x2e, 0xf9, 0x0c, 0x8e); const p: number[] = []; writeVarbytes(p, Buffer.from(a.pending ?? '', 'utf8')); writeVarbytes(out, Uint8Array.from(p)); }
  });
  for (const o of node.ops ?? []) items.push(() => {
    out.push(o.op === 'sha256' ? OP_SHA256 : o.op === 'append' ? OP_APPEND : OP_PREPEND);
    if (o.op !== 'sha256') writeVarbytes(out, o.arg!);
    writeNode(out, o.next);
  });
  if (!items.length) throw new Error('Empty timestamp node');
  items.forEach((write, i) => { if (i < items.length - 1) out.push(0xff); write(); });
}

export function writeDetached(digest: Uint8Array, root: ProofNode): Uint8Array {
  const out: number[] = [...HEADER_MAGIC];
  writeVaruint(out, 1);
  out.push(OP_SHA256, ...digest);
  writeNode(out, root);
  return Uint8Array.from(out);
}

/** The message a single-path node produces, for building proofs in tests and servers. */
export function evaluatePath(start: Uint8Array, path: { op: 'sha256' | 'append' | 'prepend'; arg?: Uint8Array }[]): Uint8Array {
  return path.reduce((m, s) => applyOp(s.op === 'sha256' ? OP_SHA256 : s.op === 'append' ? OP_APPEND : OP_PREPEND, s.arg ?? null, m), start);
}

/**
 * A detached proof carrying only the single path from `expected` to the Bitcoin attestation at
 * `height`, rebuilt from parsed operations; nothing else in the original file (other branches, pending calendar
 * entries, unknown attestations, any other bytes) survives. When the caller has checked a block root, pass that
 * root as `expectedMessage` to select the matching attestation. Without it, different messages at the same
 * height are ambiguous and refused. This function does not itself authenticate a block header.
 */
export function prunedProof(proof: Uint8Array, expected: Uint8Array, height: number, expectedMessage?: Uint8Array): Uint8Array {
  const candidates = bitcoinAttestations(proof, expected).filter(a => a.height === height);
  if (expectedMessage === undefined && candidates.some(a => !bytesEqual(a.message, candidates[0].message)))
    throw new Error('Ambiguous attestations at that height; provide the checked block root');
  const att = candidates.find(a => expectedMessage === undefined || bytesEqual(a.message, expectedMessage));
  if (!att || !att.path) throw new Error('No attestation at that height');
  let node: ProofNode = { attest: [{ bitcoin: height }] };
  for (let i = att.path.length - 1; i >= 0; i--) {
    const s = att.path[i];
    node = { ops: [s.op === 'sha256' ? { op: 'sha256', next: node } : { op: s.op, arg: s.arg, next: node }] };
  }
  const out = writeDetached(expected, node);
  const again = bitcoinAttestations(out, expected);
  if (again.length !== 1 || again[0].height !== height || !bytesEqual(again[0].message, att.message)) throw new Error('Pruned proof does not reproduce its attestation');
  return out;
}
