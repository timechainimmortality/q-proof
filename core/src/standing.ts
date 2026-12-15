/**
 * Root standing: which receipt for an output counts.
 *
 * This is the rule the white paper states ("a chain must end at a Type B receipt timestamped before
 * Q-Day") and the one the earlier code did not enforce.
 *
 * Definitions. Two receipts for the same output conflict when they name different shadow keys (different
 * key ids). A receipt's anchor height is the height verifyAnchor derives (INV 9), or none. For a shadow key
 * K and output O, height(K, O) is the least anchor height among signature-valid receipts for O naming K.
 *
 * A receipt R for output O naming key K has STANDING under policy P exactly when
 *   S1. R passes verifyReceiptSignatures (INV 5);
 *   S2. height(K, O) exists (some receipt for O naming K has a verified anchor);
 *   S3. every signature-valid receipt for O naming another key either has no verified anchor or has a
 *       verified anchor strictly higher than height(K, O);
 *   S4. if P.cutoffHeight is set, height(K, O) ≤ P.cutoffHeight;
 *   S5. P.cutoffHeight is set. A source's claim to hold every receipt for O never grants standing
 *.
 * Otherwise its status says which clause failed: unanchored (S2), superseded or tied (S3), after-cutoff
 * (S4), conflicts-unknown (S5).
 *
 * Fail-closed rules. The candidate set is used whole or not at
 * all: more than MAX_CANDIDATES receipts for one output gives conflicts-unknown, never a decision from a
 * prefix. A competing receipt whose timestamp names a block at or below height(K, O) that this verifier
 * cannot check gives conflicts-unknown, never "no competitor". With a cutoff set, the output's own
 * funding transaction must be confirmed at or below the cutoff (S4 covers the output as well as the
 * receipt). Flooding an output with receipts can therefore deny standing to it, never grant it.
 *
 * Candidate set. For one verification, CS(O) is the root plus every source receipt for O, deduplicated by
 * digest with the best anchor kept. Receipts for other outputs are ignored without being fetched.
 *
 * INV 11 (one owner per output). Evaluated against one source answer, at most one shadow key has standing
 * for an output. Proof: if the answer exceeds the limit, nothing stands. Otherwise suppose roots R (key K)
 * and R' (key K' ≠ K) both stand. If the answer contains both, CS is the same set for both evaluations,
 * and S3 for K gives height(K', O) > height(K, O) while S3 for K' gives the reverse: a contradiction. If the
 * answer lacks one of them, the guarantee rests on the cutoff (S5 requires one; THM 1 (i)), and the model
 * (sim/model.py, P6) shows exactly when two verifiers with different source answers can disagree.
 *
 * INV 12 (order independence). The status depends only on the set of candidates, never on their order or
 * on any signer-chosen field. Proof: the list is used whole or rejected whole (the length test does not
 * depend on order); the code then takes minima over the set and compares heights; it reads no issue
 * time, digest order or list position. (The first rewrite truncated the list to a prefix, which broke
 * this invariant.)
 *
 * THM 1 (no takeover after compromise). Let the honest owner of O make receipt R naming K, anchored at
 * height h, and let an attacker learn O's secp256k1 key only after block h is mined. Then no receipt
 * naming another key gets standing for O, provided either
 *   (i) the verifier's cutoff is set at or below the last block mined before the compromise, or
 *   (ii) the verifier's source includes R (then S3 rules R' out, whatever the cutoff).
 * Proof. Any attacker receipt R' (key K' ≠ K) is made after block h is mined. By INV 9 and the SHA-256
 * second-preimage bound, its verified anchor height h' (if any) exceeds the last block mined before R'
 * existed, hence h' > h, and h' > the cutoff in case (i). Case (i): S4 fails for K'. Case (ii): R is a
 * candidate with height(K, O) ≤ h < h', so S3 fails for K'. The attacker cannot add receipts naming K,
 * which would need a shadow-key signature by K (INV 3). ∎
 *
 * THM 2 (the honest owner keeps standing). Under the same conditions, if the owner made no other receipt
 * for O naming a different key, R has standing (given S4 holds for h, and S5). Proof: S1 and S2 hold for R;
 * S3 holds because every conflicting receipt is the attacker's, anchored above h (THM 1's argument). ∎
 *
 * An owner who binds one output to two different keys before any compromise makes its own conflict: the
 * earlier anchor wins, and equal anchors leave both tied. Wallets must therefore bind each output to one
 * shadow key only.
 */
import { verifyAnchor } from './anchor';
import type { HeaderSource } from './headers';
import { policyProblem, type Policy } from './policy';
import { receiptDigest, verifyReceiptSignatures, type Receipt } from './receipt';

export const MAX_CANDIDATES = 256;

export type RootStatus = 'standing' | 'unanchored' | 'superseded' | 'tied' | 'after-cutoff' | 'conflicts-unknown' | 'invalid';

export interface RootVerdict {
  status: RootStatus;
  /** height(K, O): verified, never copied. */
  anchor_height: number | null;
  key_id: string | null;
  reason?: string;
}

/**
 * @param txHex         the output's own transaction, already fetched by the caller
 * @param fundingHeight the block that confirms that transaction (SPV-checked by the caller), or null
 * @param charge        spends one unit of the caller's work budget; returns false when it is exhausted
 */
export async function rootStanding(
  root: Receipt,
  txHex: string,
  fundingHeight: number | null,
  candidates: { receipts: Receipt[]; complete: boolean },
  headers: HeaderSource,
  policy: Policy,
  charge?: () => boolean,
): Promise<RootVerdict> {
  const bad = policyProblem(policy, headers);
  if (bad) return { status: 'invalid', anchor_height: null, key_id: null, reason: 'Policy: ' + bad };
  if (fundingHeight !== null && (!Number.isSafeInteger(fundingHeight) || fundingHeight < 0))
    return { status: 'invalid', anchor_height: null, key_id: null, reason: 'Invalid funding height' };
  let localWork = 0;
  const spendWork = charge ?? (() => ++localWork <= policy.maxWork);
  const self = verifyReceiptSignatures(root, txHex, policy.network); // S1
  if (!self.ok) return { status: 'invalid', anchor_height: null, key_id: null, reason: self.reason };
  const unknown = (reason: string): RootVerdict => ({ status: 'conflicts-unknown', anchor_height: null, key_id: self.key_id, reason });
  if (!Array.isArray(candidates?.receipts)) return unknown('Candidate receipts unavailable or malformed');
  const list = candidates.receipts;
  if (list.length > MAX_CANDIDATES) return unknown('More receipts for this output than a verifier checks'); // whole or nothing

  // CS(O): the root plus same-output candidates, deduplicated by digest (the best anchor wins below).
  const byKey = new Map<string, { least: number | null; unchecked: number | null }>();
  const seen = new Set<string>();
  const consider = async (r: Receipt) => {
    if (r?.claim?.txid !== root.claim.txid || r.claim.vout !== root.claim.vout) return; // another output: ignore, no fetch
    if (!spendWork()) throw new Error('budget');
    const c = verifyReceiptSignatures(r, txHex, policy.network);
    if (!c.ok) return;
    // Every input verifyAnchor reads is in the tag, so a damaged copy of a timestamp can never
    // hide a good copy of the same receipt's timestamp; each distinct observation is checked on its own.
    let tag: string;
    // The tag holds only the anchor fields verifyAnchor reads, so unsigned extra metadata on an
    // anchor can neither fail canonical encoding and drop a valid timestamp, nor split one observation into two.
    const an = r.anchor as { type?: unknown; digest?: unknown; proof?: unknown } | undefined;
    try { tag = receiptDigest(r) + '|' + JSON.stringify(an ? [an.type ?? null, an.digest ?? null, an.proof ?? null] : null); } catch { tag = ''; }
    if (tag === '') { /* not hashable: still checked, never merged with another copy */ }
    else if (seen.has(tag)) return;
    else seen.add(tag);
    const a = await verifyAnchor(r, headers, policy.minAnchorDepth);
    const e = byKey.get(c.key_id) ?? { least: null, unchecked: null };
    if (a.ok) e.least = e.least === null ? a.height : Math.min(e.least, a.height);
    if (a.unchecked !== null) e.unchecked = e.unchecked === null ? a.unchecked : Math.min(e.unchecked, a.unchecked);
    byKey.set(c.key_id, e);
  };
  try {
    await consider(root);
    for (const r of list) await consider(r);
  } catch {
    return unknown('Verification budget exhausted');
  }

  const mine = byKey.get(self.key_id)?.least ?? null;
  const base = { anchor_height: mine, key_id: self.key_id };
  if (mine === null) return { ...base, status: 'unanchored' }; // S2
  let tied = false, unchecked = false;
  for (const [key, e] of byKey) {
    if (key === self.key_id) continue;
    if (e.least !== null && e.least < mine) return { ...base, status: 'superseded', reason: 'An earlier receipt names another shadow key' }; // S3
    if (e.least === mine) tied = true;
    if (e.unchecked !== null && e.unchecked <= mine) unchecked = true;
  }
  if (unchecked) return { ...base, status: 'conflicts-unknown', reason: 'A competing timestamp names a block this verifier cannot check' };
  if (tied) return { ...base, status: 'tied', reason: 'Another shadow key is anchored in the same block' }; // S3
  if (policy.cutoffHeight !== null) {
    // Test networks: the timestamp is dated on the main chain, so it meets the main-chain cutoff.
    const anchorCut = policy.network !== 'mainnet' && policy.anchorCutoffHeight !== undefined ? policy.anchorCutoffHeight : policy.cutoffHeight;
    if (anchorCut === null || mine > anchorCut) return { ...base, status: 'after-cutoff' }; // S4
    if (fundingHeight === null || fundingHeight > policy.cutoffHeight) return { ...base, status: 'after-cutoff', reason: 'The output was confirmed after the cutoff' }; // S4
  }
  if (policy.cutoffHeight === null) return { ...base, status: 'conflicts-unknown', reason: 'The verifier has set no cutoff' }; // S5
  return { ...base, status: 'standing' };
}
