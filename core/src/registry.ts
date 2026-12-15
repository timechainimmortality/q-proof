/**
 * Checking what the Q-Proof registry says, so the apps and the explorer need not trust it.
 *
 * The registry is an untrusted record-keeper for fingerprints only: it is sent the
 * SHA-256 digest of a receipt or custody proof, never the proof, so it never sees an owner's Bitcoin public
 * key. It keeps an append-only ledger of record events in signed heads:
 * each head commits to a batch of events by a Merkle root (SHA-384, leaf prefix 0x00, node prefix 0x01)
 * and is signed with the registry's ML-DSA-65 key held in AWS KMS (KMS signs with an empty FIPS 204
 * context, so the domain is a text prefix instead).
 *
 * INV 17 (pinned registry key). verifyHead accepts a head only under the registry key whose id the
 * verifier was built with (pinnedServiceId), never under a key the registry supplies about itself
 *. Proof: the first comparison in verifyHead is keyId(publicKey) === pinnedServiceId.
 *
 * INV 18 (inclusion). verifyInclusion accepts only if the event's leaf hash, folded with the path in the
 * positions the tree shape dictates, equals the head's Merkle root, and the path has exactly the length
 * the shape needs. An odd last node is promoted, never paired with itself, so no two leaf sets share a
 * root by duplication (the CVE-2012-2459 pattern).
 *
 * INV 19 (binding to what is shown). verifyRecord accepts an event only if it is a record event whose
 * digest equals the digest the caller computed itself from the proof it holds. A
 * genuine record for one proof can therefore never be shown as evidence for another, and the record
 * says nothing about any output: what the proof claims is checked from the proof and the chain.
 */
import { canonical, hasExactKeys } from './canonical';
import { concat, fromHex, HEX64, HEX96, sha384Hex, utf8 } from './hash';
import { keyId, keyAlgorithm, KEY_ID } from './shadow-key';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { decode64url } from './shadow-key';

export const HEAD_PREFIX = 'QPROOF/REGISTRY-HEAD/v1\n';
const SPKI_PREFIX_LEN = 22;

export interface RegistryHead {
  format: 'qproof-registry-head-v1';
  service_id: string;
  height: number;
  previous_hash: string | null;
  first_sequence: number;
  last_sequence: number;
  event_count: number;
  merkle_root: string;
  sealed_at: string;
}
export type Step = { side: 'left' | 'right'; hash: string };
export interface RegistryEvent { kind: 'record'; sequence: number; digest: string; received_at: string }

export const leafHash = (event: unknown) => sha384Hex(concat(Uint8Array.of(0), utf8(canonical(event))));
const nodeHash = (l: string, r: string) => sha384Hex(concat(Uint8Array.of(1), fromHex(l), fromHex(r)));
export const headHash = (head: RegistryHead) => sha384Hex(utf8(canonical(head)));

// Current fingerprint-only ledger v1 schema. Times are signed registry assertions, not Bitcoin time.
const HEAD_KEYS = ['format', 'service_id', 'height', 'previous_hash', 'first_sequence', 'last_sequence', 'event_count', 'merkle_root', 'sealed_at'];
const EVENT_KEYS = ['kind', 'sequence', 'digest', 'received_at'];
const positiveInt = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const hex = (s: unknown, pattern: RegExp): s is string => typeof s === 'string' && pattern.test(s);
const timeLabel = (s: unknown): s is string => typeof s === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(s) && Number.isFinite(Date.parse(s));

function headShape(h: RegistryHead): boolean {
  if (!hasExactKeys(h, HEAD_KEYS) || h.format !== 'qproof-registry-head-v1' || !hex(h.service_id, KEY_ID)) return false;
  if (!positiveInt(h.height) || !positiveInt(h.first_sequence) || !positiveInt(h.last_sequence) ||
      !positiveInt(h.event_count) || h.event_count > 256 || h.first_sequence < h.height ||
      h.last_sequence - h.first_sequence + 1 !== h.event_count) return false;
  if (h.height === 1 ? h.previous_hash !== null || h.first_sequence !== 1 : !hex(h.previous_hash, HEX96)) return false;
  return hex(h.merkle_root, HEX96) && timeLabel(h.sealed_at);
}
function eventShape(e: RegistryEvent): boolean {
  return hasExactKeys(e, EVENT_KEYS) && e.kind === 'record' && positiveInt(e.sequence) &&
    hex(e.digest, HEX64) && timeLabel(e.received_at);
}

/** INV 17. Never throws. */
export function verifyHead(head: RegistryHead, signature: string, publicKey: string, pinnedServiceId: string): boolean {
  try {
    if (keyId(publicKey) !== pinnedServiceId) return false;
    if (keyAlgorithm(publicKey) !== 'ML-DSA-65') return false; // the registry key is ML-DSA-65 (AWS KMS)
    if (!headShape(head) || head.service_id !== pinnedServiceId) return false;
    const raw = decode64url(publicKey).subarray(SPKI_PREFIX_LEN);
    return ml_dsa65.verify(decode64url(signature), utf8(HEAD_PREFIX + canonical(head)), raw);
  } catch {
    return false;
  }
}

/** INV 18. Never throws. */
export function verifyInclusion(event: RegistryEvent, index: number, path: Step[], head: RegistryHead): boolean {
  try {
    if (!headShape(head) || !eventShape(event) || !Array.isArray(path) || path.length > 8) return false;
    const count = head.event_count;
    if (!Number.isSafeInteger(index) || index < 0 || index >= count || event.sequence !== head.first_sequence + index) return false;
    let node = leafHash(event);
    let i = index, width = count, used = 0;
    while (width > 1) {
      const isRight = i % 2 === 1;
      if (isRight || i + 1 < width) {
        const step = path[used++];
        if (!hasExactKeys(step, ['side', 'hash']) || !hex(step.hash, HEX96) || step.side !== (isRight ? 'left' : 'right')) return false;
        node = isRight ? nodeHash(step.hash, node) : nodeHash(node, step.hash);
      }
      i = Math.floor(i / 2);
      width = Math.ceil(width / 2);
    }
    return used === path.length && node === head.merkle_root;
  } catch {
    return false;
  }
}

/**
 * INV 17 to INV 19 together: a signed head, the event included under it, and the event about exactly the
 * record the caller shows. Returns false on any mismatch.
 */
export function verifyRecord(
  proof: { head: RegistryHead; signature: string; public_key: string; event: RegistryEvent; index: number; path: Step[] },
  pinnedServiceId: string,
  expectDigest: string,
): boolean {
  try {
    const e = proof?.event;
    if (!e || !hex(expectDigest, HEX64) || e.digest !== expectDigest) return false;
    return verifyHead(proof.head, proof.signature, proof.public_key, pinnedServiceId) && verifyInclusion(e, proof.index, proof.path, proof.head);
  } catch { return false; }
}

/**
 * Optional local continuity check for two retained signed heads under the same independently pinned key.
 * It authenticates an adjacent observed transition; it cannot prove freshness, global consistency or
 * absence of an unseen fork. A gap needs the intervening heads, never an inference of completeness.
 */
export function verifyHeadSuccessor(
  previous: { head: RegistryHead; signature: string },
  next: { head: RegistryHead; signature: string },
  publicKey: string,
  pinnedServiceId: string,
): boolean {
  try {
    if (!verifyHead(previous.head, previous.signature, publicKey, pinnedServiceId) ||
        !verifyHead(next.head, next.signature, publicKey, pinnedServiceId)) return false;
    const a = previous.head, b = next.head;
    return b.height === a.height + 1 && b.first_sequence === a.last_sequence + 1 &&
      b.previous_hash === headHash(a);
  } catch { return false; }
}
