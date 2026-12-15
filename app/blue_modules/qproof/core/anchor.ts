/**
 * Timestamp anchors: when did a receipt exist?
 *
 * INV 9 (heights are derived, never copied). The only block height the core ever uses for a receipt is
 * one returned by verifyAnchor: a height h such that the receipt's own OpenTimestamps proof, evaluated
 * from stampDigest(receiptDigest(receipt)), produces a message equal to the Merkle root of block h in a HeaderSource,
 * with block h buried under at least policy.minAnchorDepth blocks. The anchor's bitcoin_block_height
 * field, the claim's issued_at and any height a server reports are never read by a decision.
 *
 * Informal proof. verifyAnchor computes the expected digest itself (stampDigest of receiptDigest), takes attestations
 * only from bitcoinAttestations (INV 6: messages come from evaluating the proof), and accepts a height only
 * after comparing that message with headers.merkleRootAt(height) byte for byte. The returned height is the
 * least such h. grep confirms no other module reads anchor.bitcoin_block_height or claim.issued_at.
 *
 * Why this dates the receipt. If the evaluated message equals block h's Merkle root, the receipt digest is
 * an input to a chain of SHA-256 computations whose output was fixed when block h was mined. Producing a
 * new receipt whose digest leads to an already-mined root is a second-preimage attack on SHA-256 (about
 * 2^128 work, quantum attackers included). So the receipt existed before block h, up to that bound.
 * For a v5 receipt the stamp digest is SHA-256 of its 64-byte two-hash fingerprint (hash.ts). A second
 * receipt reaching the same root needs either a second preimage of SHA-256 on that 64-byte value or a
 * receipt with the same two-hash fingerprint; the 64 bytes are hash outputs, which an attacker cannot steer
 * the way a cryptanalytic collision attack on SHA-256 needs to steer its input.
 */
import { Buffer } from 'buffer';
import type { HeaderSource } from './headers';
import { bitcoinAttestations } from './ots';
import { bytesEqual, fromHex, stampDigest } from './hash';
import { receiptDigest, type Receipt } from './receipt';

/**
 * A proof may name a block this verifier cannot check (a header it lacks, or a lookup that failed). That
 * is different from "no timestamp" or "a timestamp that fails": `unchecked` reports it, and standing.ts
 * treats it as unknown evidence, never as absence.
 */
export type AnchorResult =
  | { ok: true; height: number; unchecked: number | null }
  | { ok: false; reason: string; unchecked: number | null };
/* unchecked: the least attested height that could not be checked, or null. A decision that depends on
   whether this receipt is earlier than some height H must treat unchecked <= H as unknown. */

export async function verifyAnchor(receipt: Receipt, headers: HeaderSource, minAnchorDepth: number): Promise<AnchorResult> {
  if (!Number.isSafeInteger(minAnchorDepth) || minAnchorDepth < 1 || minAnchorDepth > 10_000)
    return { ok: false, reason: 'Invalid timestamp confirmation depth', unchecked: 0 };
  const a = receipt.anchor;
  if (!a) return { ok: false, reason: 'No timestamp', unchecked: null };
  try {
    if (a.type !== 'opentimestamps' || typeof a.proof !== 'string' || a.proof.length > 90_000) return { ok: false, reason: 'Unsupported timestamp', unchecked: null };
    const digest = stampDigest(receiptDigest(receipt));
    if (a.digest !== digest) return { ok: false, reason: 'Timestamp is for another receipt', unchecked: null };
    const proof = Uint8Array.from(Buffer.from(a.proof, 'base64'));
    if (Buffer.from(proof).toString('base64') !== a.proof) return { ok: false, reason: 'Noncanonical timestamp encoding', unchecked: null };
    const atts = bitcoinAttestations(proof, fromHex(digest));
    let tip: number;
    try { tip = await headers.tipHeight(); } catch { return { ok: false, reason: 'Header source failed', unchecked: 0 }; }
    if (!Number.isSafeInteger(tip) || tip < 0) return { ok: false, reason: 'Invalid header tip', unchecked: 0 };
    let best: number | null = null;
    let unknownBelow: number | null = null; // least height we could not check
    for (const { height, message } of atts) {
      if (best !== null && height >= best) continue;
      if (tip - height + 1 < minAnchorDepth) continue;
      let root: Uint8Array | null;
      try { root = await headers.merkleRootAt(height); } catch { root = null; }
      if (root === null) { unknownBelow = unknownBelow === null ? height : Math.min(unknownBelow, height); continue; }
      if (message.length === 32 && bytesEqual(message, root)) best = height;
    }
    const unchecked = unknownBelow !== null && (best === null || unknownBelow < best) ? unknownBelow : null;
    return best === null
      ? { ok: false, reason: unchecked !== null ? 'Timestamp names a block this verifier cannot check' : 'Timestamp does not reach a confirmed block', unchecked }
      : { ok: true, height: best, unchecked };
  } catch (e) {
    return { ok: false, reason: 'Timestamp rejected: ' + (e instanceof Error ? e.message : 'malformed'), unchecked: null };
  }
}
