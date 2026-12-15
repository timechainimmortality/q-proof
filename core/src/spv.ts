/**
 * Transaction confirmation, checked against block headers (simplified payment verification).
 *
 * INV 10 (confirmations are proven). confirmations() returns n > 0 only if the transaction's own bytes hash
 * to its txid, a Merkle branch from that txid reaches the Merkle root of block h in the HeaderSource, and
 * n = tip − h + 1. Otherwise it returns 0: unconfirmed, replaced, double-spent and unknown transactions
 * all count as unconfirmed.
 *
 * Informal proof. The code recomputes the txid from the bytes, folds the branch with double SHA-256 in the
 * order fixed by the position bits, and compares with headers.merkleRootAt(h). A transaction whose
 * non-witness serialization is 64 bytes long is refused, closing the known ambiguity where an inner Merkle
 * node can pose as a transaction (CVE-2017-12842). A replaced or double-spent transaction is in no block
 * of the chain, so no branch reaches a root and the result is 0.
 */
import * as bitcoin from 'bitcoinjs-lib';
import type { HeaderSource } from './headers';
import { bytesEqual, concat, fromHex, HEX64, sha256 } from './hash';

export interface TxInclusion {
  height: number;
  /** Position of the transaction in its block. */
  pos: number;
  /** Sibling hashes from the leaf up, in display (reversed) hex, as Electrum and Esplora return them. */
  branch: string[];
}

const sha256d = (b: Uint8Array) => sha256(sha256(b));
const internal = (displayHex: string) => Uint8Array.from(fromHex(displayHex)).reverse();

export async function confirmations(txHex: string, txid: string, inclusion: TxInclusion | undefined, headers: HeaderSource): Promise<number> {
  try {
    if (!inclusion || !HEX64.test(txid)) return 0;
    const tx = bitcoin.Transaction.fromHex(txHex);
    if (tx.getId() !== txid) return 0;
    if (tx.byteLength(false) === 64) return 0;
    const { height, pos, branch } = inclusion;
    if (!Number.isSafeInteger(height) || height < 0 || !Number.isSafeInteger(pos) || pos < 0 || !Array.isArray(branch) || branch.length > 32) return 0;
    if (pos >= 2 ** branch.length) return 0;
    let node: Uint8Array = internal(txid);
    let index = pos;
    for (const sibling of branch) {
      if (!HEX64.test(sibling)) return 0;
      node = index & 1 ? sha256d(concat(internal(sibling), node)) : sha256d(concat(node, internal(sibling)));
      index = Math.floor(index / 2);
    }
    const root = await headers.merkleRootAt(height);
    if (!root || !bytesEqual(node, root)) return 0;
    const tip = await headers.tipHeight();
    if (!Number.isSafeInteger(tip) || tip < height) return 0;
    const depth = tip - height + 1;
    return Number.isSafeInteger(depth) ? depth : 0;
  } catch {
    return 0;
  }
}
