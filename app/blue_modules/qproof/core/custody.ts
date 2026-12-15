/**
 * Type C custody links: Q-Proof standing passed from owner to owner.
 *
 * When a Q-Proof output is spent, its shadow-key owner signs a transfer naming the spending transaction,
 * the inputs it owns (each with the digest of the proof that made it the owner) and, for every output of
 * the transaction, the Q-Proof value it receives and the recipient's shadow-key id. That signature is the
 * recipient's proof. It travels off-chain; the Bitcoin transaction is unchanged.
 *
 * The verifier reports three layers, kept apart:
 *   signatures  every signature and every amount in the chain checks (else verdict "invalid");
 *   claimed     the Q-Proof value the signed links assign (claimed_qproof_sats);
 *   standing    the part of that value that traces to roots with standing (standing.ts) through
 *               transactions confirmed under the policy (standing_sats).
 * Verdict: "standing" when all claimed value has standing, "partial" when some does, "signed" when the
 * signatures check but none does, "invalid" otherwise.
 *
 * The fan-out rule (white paper): the value entering a transaction fills its outputs in output order.
 * allocate(v, T)[i] = min(v_i, max(0, T − Σ_{j<i} v_j)).
 *
 * INV 13 (per-link conservation). For every link: Σ_i allocate(v, T)[i] = min(T, Σ v), and each output's claimed
 * value equals allocate(v, Σ claimed inputs)[i]; the verifier recomputes it and rejects any other value.
 * Proof: allocate fills outputs left to right from a running remainder that starts at T and never goes
 * below zero; the code compares every listed qproof_sats with the recomputation.
 * Independent links may allocate to the same output. Reports are per link and must not be summed
 * as transaction-wide standing. A later input references one predecessor proof, not an aggregate.
 *
 * INV 14 (standing never exceeds claim). For every output, 0 ≤ standing_sats ≤ claimed_qproof_sats ≤
 * value_sats. Proof by induction on chain depth. At a Type B root, standing is the full value or 0 and
 * claimed is the full value. At a link, each input's standing is at most its claim (induction), so the
 * standing total S is at most the claimed total T; allocate is monotone in its total (each term
 * min(v_i, max(0, T − c_i)) is non-decreasing in T), so allocate(v, S)[i] ≤ allocate(v, T)[i] ≤ v_i. An
 * unconfirmed transaction sets standing to 0, which keeps the bound.
 *
 * INV 15 (binding to what is shown). verifyCustody takes the txid and output index the caller is
 * displaying and reports on that output only; a proof for any other transaction is "invalid". Its
 * numbers come from the verified chain, never from a parallel summary.
 *
 * INV 16 (bounded work). One budget, policy.maxWork, is charged for every link, every root and every
 * relevant competing receipt or overlapping same-sender link signature check; transactions longer than
 * MAX_TX_BYTES are refused; each link digest is evaluated at most once (memo) and every path contains
 * at most policy.maxDepth links, including the presented link. Running
 * out of budget gives "invalid" with the reason, never a verdict from partial work.
 *
 * INV 22 (no equivocation the verifier can see), restated as built. A link is accepted only
 * if no other link visible to this verifier's source, for the same transaction, signed by the same sender
 * key, claims any of the same inputs. Two transfers of the same coins by one sender that a verifier sees
 * together therefore make both invalid; a link signed by any other key has no
 * standing over those inputs and is ignored, so it cannot veto an honest link. This is local: two payees
 * that each see only their own link each see no conflict. INV 23 is what makes that harmless.
 *
 * INV 23 (the payee owns the output). With expect.payee_scripts, verifyCustody
 * refuses a grant whose output does not pay one of the payee's own scripts. A sender who signs two links for
 * one confirmed transaction can name two keys, but each output pays one script, so only the owner of that
 * script can count the grant; the other link names a key for an output its holder does not own. Bitcoin
 * settles which transaction confirms; the script settles who holds its output.
 *
 * THM 3 (standing is sound). If verifyCustody reports standing_sats > 0 for output o of transaction t,
 * then (a) every link on a path from o back to a root has a valid shadow-key signature (SLH-DSA-SHA2-128f or ML-DSA-65) by the shadow key
 * that the previous step granted the input to; (b) every transaction on the path is confirmed at least
 * policy.minConfirmations deep (INV 10); (c) every root contributing standing has standing (standing.ts).
 * Proof: standing_sats > 0 requires a positive standing total at t's link, which by the code requires a
 * confirmed t (at least one confirmation, INV 21) and at least one input with positive standing; that input's proof is a root with status
 * "standing" (Type B branch) or a link whose grant to this sender has positive standing (Type C branch,
 * checked recursively, with the grant's recipient_key_id equal to keyId(sender_key) of the spending
 * link). Induction on depth gives (a) to (c). With THM 1, an attacker who learns secp256k1 keys after the
 * honest roots are anchored cannot create standing value, short of forging a shadow-key signature.
 */
import { Buffer } from 'buffer';
import * as bitcoin from 'bitcoinjs-lib';
import { canonical, hasExactKeys } from './canonical';
import { DIGEST, fingerprintHex, HEX64, sha256Hex, utf8 } from './hash';
import { isNetwork, type Network } from './network';
import { policyProblem, type ChainSource, type Policy, type Proof } from './policy';
import { receiptDigest, verifyReceiptSignatures, type Receipt } from './receipt';
import { KEY_ID, keyId, shadowVerify } from './shadow-key';
import { confirmations } from './spv';
import { rootStanding, type RootStatus } from './standing';

export type TransferFormat = 'qproof-custody-v1' | 'qproof-custody-v2' | 'qproof-custody-v3';
const CONTEXT: Record<TransferFormat, string> = {
  'qproof-custody-v1': 'QPROOF/CUSTODY/v1', 'qproof-custody-v2': 'QPROOF/CUSTODY/v2', 'qproof-custody-v3': 'QPROOF/CUSTODY/v3',
};
const TRANSFER_KEYS = ['format', 'network', 'txid', 'sender_key', 'inputs', 'outputs', 'issued_at'];
const ISSUED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
export const MAX_TX_BYTES = 400_000;
export const MAX_LINKS_PER_TX = 64;

export interface CustodyInput { txid: string; vout: number; value_sats: number; proof: string }
export interface CustodyGrant { vout: number; value_sats: number; qproof_sats: number; recipient_key_id: string | null }
export interface CustodyTransfer {
  format: TransferFormat;
  network: Network;
  txid: string;
  sender_key: string;
  inputs: CustodyInput[];
  outputs: CustodyGrant[];
  /** Signer's clock, for display only (INV 9). */
  issued_at: string;
  /** v3. The sender's secret 32-byte salt (hex), deriveSalt(seed, 'link', txid), hashed first into the link's fingerprint (hash.ts). */
  salt?: string;
}
export interface CustodyLink { transfer: CustodyTransfer; signature: string }
export interface CustodyBundle { link: CustodyLink; predecessors: Proof[] }

export const custodyContext = (t: CustodyTransfer) => CONTEXT[t.format];
/** A link's fingerprint: v3, the two-hash salted fingerprint (128 hex, hash.ts); v1 and v2, SHA-256 (64 hex). */
export const custodyDigest = (l: CustodyLink) => {
  const signed = utf8(canonical({ transfer: l.transfer, signature: l.signature }));
  return l.transfer?.format === 'qproof-custody-v3' ? fingerprintHex(l.transfer.salt as string, signed) : sha256Hex(signed);
};
export const proofDigest = (p: Proof) => (p.type === 'B' ? receiptDigest(p.receipt) : custodyDigest(p.link));

export function allocate(values: readonly number[], total: number): number[] {
  let remaining = total;
  return values.map(v => {
    const q = Math.min(v, Math.max(0, remaining));
    remaining -= q;
    return q;
  });
}

export interface RootReport { digest: string; txid: string; vout: number; status: RootStatus | 'unconfirmed'; anchor_height: number | null; key_id: string | null }

export interface CustodyReport {
  verdict: 'standing' | 'partial' | 'signed' | 'invalid';
  reason?: string;
  output?: { vout: number; value_sats: number; claimed_qproof_sats: number; standing_sats: number; recipient_key_id: string | null };
  roots: RootReport[];
  /** Highest anchor height among roots contributing standing: the date the standing is good from. */
  as_of_height: number | null;
  /** Links from this one back to its deepest root. */
  depth: number;
}

interface LinkEval {
  ok: true;
  outputs: CustodyGrant[];
  standing: number[];
  roots: RootReport[];
  asOf: number | null;
  depth: number;
}
type Fail = { ok: false; reason: string };
interface Owned { claimed: number; standing: number; value: number; roots: RootReport[]; asOf: number | null; depth: number }

function transferProblem(t: CustodyTransfer, network: Network): string | null {
  if (typeof t?.format !== 'string' || !Object.prototype.hasOwnProperty.call(CONTEXT, t.format)) return hasExactKeys(t, TRANSFER_KEYS) ? 'Unknown transfer format' : 'Malformed transfer';
  if (!hasExactKeys(t, t.format === 'qproof-custody-v3' ? [...TRANSFER_KEYS, 'salt'] : TRANSFER_KEYS)) return 'Malformed transfer';
  if (t.format === 'qproof-custody-v3' && (typeof t.salt !== 'string' || !HEX64.test(t.salt))) return 'Malformed transfer';
  if (!isNetwork(t.network) || t.network !== network || (t.format === 'qproof-custody-v1' && t.network !== 'mainnet')) return 'Transfer is for another network';
  if (!HEX64.test(t.txid) || typeof t.issued_at !== 'string' || !ISSUED_AT.test(t.issued_at)) return 'Malformed transfer';
  if (!Array.isArray(t.inputs) || t.inputs.length < 1 || t.inputs.length > 64) return 'Bad input list';
  if (!Array.isArray(t.outputs) || t.outputs.length < 1 || t.outputs.length > 256) return 'Bad output list';
  return null;
}

/** INV 13 to INV 16, THM 3. Never throws. */
export async function verifyCustody(
  link: CustodyLink,
  source: ChainSource,
  policy: Policy,
  expect: { txid: string; vout: number; recipient_key_id?: string; payee_scripts?: string[] },
): Promise<CustodyReport> {
  const memo = new Map<string, Promise<LinkEval | Fail>>();
  const confMemo = new Map<string, Promise<{ hex: string; conf: number; height: number | null } | null>>();
  let work = 0;
  const charge = () => ++work <= policy.maxWork;
  const invalid = (reason: string): CustodyReport => ({ verdict: 'invalid', reason, roots: [], as_of_height: null, depth: 0 });

  const tx = (txid: string) => {
    let p = confMemo.get(txid);
    if (!p) {
      p = (async () => {
        const t = await source.transaction(txid);
        if (!t || typeof t.hex !== 'string' || t.hex.length > 2 * MAX_TX_BYTES) return null;
        const conf = await confirmations(t.hex, txid, t.inclusion, source.headers);
        return { hex: t.hex, conf, height: conf > 0 ? t.inclusion!.height : null };
      })();
      confMemo.set(txid, p);
    }
    return p;
  };

  const evalLink = (l: CustodyLink, depth: number): Promise<LinkEval | Fail> => {
    const tooDeep = (): Fail => ({ ok: false, reason: 'Chain longer than ' + policy.maxDepth + ' links' });
    // depth counts links before this one. Enforce the bound even when its subtree is memoized.
    if (depth >= policy.maxDepth) return Promise.resolve(tooDeep());
    let d: string;
    try { d = custodyDigest(l); } catch { return Promise.resolve({ ok: false, reason: 'Link is not canonical JSON' }); }
    const cached = memo.get(d);
    if (cached) return cached.then(r => r.ok && depth + r.depth > policy.maxDepth ? tooDeep() : r);
    const run = (async (): Promise<LinkEval | Fail> => {
      if (!charge()) return { ok: false, reason: 'Verification budget exhausted' };
      if (!hasExactKeys(l, ['transfer', 'signature']) || typeof l.signature !== 'string') return { ok: false, reason: 'Malformed link' };
      const t = l.transfer;
      const problem = transferProblem(t, policy.network);
      if (problem) return { ok: false, reason: problem };
      let senderId: string;
      try { senderId = keyId(t.sender_key); } catch { return { ok: false, reason: 'Bad sender key' }; }
      if (!shadowVerify(t, l.signature, t.sender_key, custodyContext(t))) return { ok: false, reason: 'Sender signature does not verify' };
      // INV 22: no other validly signed link may claim any of the same inputs of this transaction.
      const others = await source.linksFor(t.txid);
      if (!Array.isArray(others) || others.length > MAX_LINKS_PER_TX) return { ok: false, reason: 'Too many custody links for this transaction to check' };
      const mineIn = new Set(t.inputs.map(i => i?.txid + ':' + i?.vout));
      for (const o of others) {
        let od: string;
        try { od = custodyDigest(o); } catch { continue; }
        if (od === d || o?.transfer?.txid !== t.txid || !Array.isArray(o.transfer.inputs)) continue;
        // Only the same sender can equivocate. A link signed by any other key has no standing
        // over these inputs, so it can never veto an honest link.
        if (o.transfer.sender_key !== t.sender_key) continue;
        if (!o.transfer.inputs.some(i => mineIn.has(i?.txid + ':' + i?.vout))) continue;
        if (!charge()) return { ok: false, reason: 'Verification budget exhausted' };
        try { if (transferProblem(o.transfer, policy.network) === null && shadowVerify(o.transfer, o.signature, o.transfer.sender_key, custodyContext(o.transfer)))
          return { ok: false, reason: 'Another signed link transfers the same coins in this transaction' }; } catch { /* malformed: not a valid conflict */ }
      }
      const txd = await tx(t.txid);
      if (!txd) return { ok: false, reason: 'Transaction not found' };
      const btx = bitcoin.Transaction.fromHex(txd.hex);
      if (btx.getId() !== t.txid) return { ok: false, reason: 'Transaction does not match' };
      const spent = btx.ins.map(i => Buffer.from(i.hash).reverse().toString('hex') + ':' + i.index);

      let claimed = 0, standingIn = 0, deepest = 0;
      let asOf: number | null = null;
      const roots: RootReport[] = [];
      let lastIndex = -1;
      for (const input of t.inputs) {
        if (!hasExactKeys(input, ['txid', 'vout', 'value_sats', 'proof']) || !HEX64.test(input.txid) || !DIGEST.test(input.proof) ||
          !Number.isSafeInteger(input.vout) || input.vout < 0 || !Number.isSafeInteger(input.value_sats) || input.value_sats <= 0)
          return { ok: false, reason: 'Malformed input' };
        const index = spent.indexOf(input.txid + ':' + input.vout);
        if (index <= lastIndex) return { ok: false, reason: 'Inputs must be spent by the transaction, in its input order' };
        lastIndex = index;
        const owned = await ownership(input, senderId, depth, txd.conf >= policy.minConfirmations ? txd.height : null);
        if ('reason' in owned) return { ok: false, reason: owned.reason };
        if (owned.value !== input.value_sats) return { ok: false, reason: 'Input value does not match its proof' };
        claimed += owned.claimed;
        standingIn += owned.standing;
        if (owned.standing > 0 && owned.asOf !== null) asOf = asOf === null ? owned.asOf : Math.max(asOf, owned.asOf);
        deepest = Math.max(deepest, owned.depth);
        for (const r of owned.roots) if (!roots.some(x => x.digest === r.digest)) roots.push(r);
      }
      if (t.outputs.length !== btx.outs.length) return { ok: false, reason: 'Every output must be listed' };
      const values = btx.outs.map(o => Number(o.value));
      const expected = allocate(values, claimed); // INV 13
      for (const [i, g] of t.outputs.entries()) {
        if (!hasExactKeys(g, ['vout', 'value_sats', 'qproof_sats', 'recipient_key_id']) || g.vout !== i || g.value_sats !== values[i] ||
          g.qproof_sats !== expected[i] || !(g.recipient_key_id === null || (typeof g.recipient_key_id === 'string' && KEY_ID.test(g.recipient_key_id))))
          return { ok: false, reason: 'Output ' + i + ' does not follow the fan-out rule' };
      }
      const confirmed = txd.conf >= policy.minConfirmations;
      if (!confirmed) roots.push({ digest: d, txid: t.txid, vout: -1, status: 'unconfirmed', anchor_height: null, key_id: senderId });
      const standing = confirmed ? allocate(values, standingIn) : values.map(() => 0); // INV 14
      if (depth + deepest + 1 > policy.maxDepth) return tooDeep();
      return { ok: true, outputs: t.outputs, standing, roots, asOf: confirmed ? asOf : null, depth: deepest + 1 };
    })().catch(() => ({ ok: false as const, reason: 'Link could not be checked' }));
    memo.set(d, run);
    return run;
  };

  /** @param spendHeight the block confirming the transaction that spends `input` (minConfirmations deep), or null */
  const ownership = async (input: CustodyInput, senderId: string, depth: number, spendHeight: number | null): Promise<Owned | Fail> => {
    if (!charge()) return { ok: false, reason: 'Verification budget exhausted' };
    const p = await source.proof(input.proof);
    let digest: string;
    try { digest = p ? proofDigest(p) : ''; } catch { digest = ''; }
    if (!p || digest !== input.proof) return { ok: false, reason: 'Missing proof for input ' + input.txid + ':' + input.vout };
    if (p.type === 'B') {
      const c = p.receipt?.claim;
      if (!c || c.txid !== input.txid || c.vout !== input.vout) return { ok: false, reason: 'Receipt is for another output' };
      const txd = await tx(c.txid);
      if (!txd) return { ok: false, reason: 'Receipt transaction not found' };
      const sig = verifyReceiptSignatures(p.receipt, txd.hex, policy.network);
      if (!sig.ok) return { ok: false, reason: 'Receipt: ' + sig.reason };
      if (sig.key_id !== senderId) return { ok: false, reason: 'Receipt names another shadow key' };
      const candidates = await source.receiptsFor(c.txid, c.vout);
      let funded = txd.conf >= policy.minConfirmations;
      let fundingHeight = txd.height;
      // The verifier's block record starts at its checkpoint, so a coin confirmed before it has no Merkle proof here
      // (issue #2). A confirmed transaction that spends this exact txid proves Bitcoin confirmed it first, at or below
      // the spend's block: the spend's own Merkle proof binds the txid, and the body is checked to hash to that txid.
      if (fundingHeight === null && spendHeight !== null) {
        let id = '';
        try { id = bitcoin.Transaction.fromHex(txd.hex).getId(); } catch { /* unreadable: no standing */ }
        if (id === c.txid) { fundingHeight = spendHeight; funded = true; }
      }
      const v = await rootStanding(p.receipt, txd.hex, fundingHeight, candidates, policy.network !== 'mainnet' && source.anchorHeaders ? source.anchorHeaders : source.headers, policy, charge);
      if (v.reason === 'Verification budget exhausted') return { ok: false, reason: v.reason };
      const status: RootReport['status'] = v.status === 'standing' && !funded ? 'unconfirmed' : v.status;
      const stands = status === 'standing';
      return {
        claimed: c.value_sats, standing: stands ? c.value_sats : 0, value: c.value_sats, depth: 0,
        asOf: stands ? v.anchor_height : null,
        roots: [{ digest: input.proof, txid: c.txid, vout: c.vout, status, anchor_height: v.anchor_height, key_id: v.key_id }],
      };
    }
    if (p.type === 'C') {
      if (p.link?.transfer?.txid !== input.txid) return { ok: false, reason: 'Link is for another transaction' };
      const prior = await evalLink(p.link, depth + 1);
      if (!prior.ok) return prior;
      const grant = prior.outputs[input.vout];
      if (!grant || grant.recipient_key_id !== senderId) return { ok: false, reason: 'Input was not granted to this sender' };
      return { claimed: grant.qproof_sats, standing: prior.standing[input.vout], value: grant.value_sats, roots: prior.roots, asOf: prior.asOf, depth: prior.depth };
    }
    return { ok: false, reason: 'Unknown proof type' };
  };

  try {
    const bad = policyProblem(policy, source?.headers);
    if (bad) return invalid('Policy: ' + bad); // INV 21, INV 20
    if (!expect || !HEX64.test(expect.txid) || !Number.isSafeInteger(expect.vout) || expect.vout < 0) return invalid('Nothing to check against');
    if (link?.transfer?.txid !== expect.txid) return invalid('Proof is for another transaction'); // INV 15
    const r = await evalLink(link, 0);
    if (!r.ok) return invalid(r.reason);
    const g = r.outputs[expect.vout];
    if (!g) return invalid('No such output');
    if (expect.recipient_key_id !== undefined && g.recipient_key_id !== expect.recipient_key_id) return invalid('Output was granted to another shadow key');
    // INV 23: a payee counts a grant only for an output that pays a
    // script it controls. A rival link for the same transaction can name another key, but only the owner of the
    // output's script can receive it, so equivocation by a sender gains nothing at the payee.
    if (expect.payee_scripts !== undefined) {
      const t = await tx(expect.txid);
      if (!t) return invalid('Transaction not found');
      const out = bitcoin.Transaction.fromHex(t.hex).outs[expect.vout];
      const script = out ? Buffer.from(out.script).toString('hex') : null;
      if (!script || !Array.isArray(expect.payee_scripts) || !expect.payee_scripts.includes(script))
        return invalid('The granted output does not pay this wallet');
    }
    const s = r.standing[expect.vout];
    const verdict = s > 0 && s === g.qproof_sats ? 'standing' : s > 0 ? 'partial' : 'signed';
    return {
      verdict,
      ...(verdict === 'signed' ? { reason: g.qproof_sats === 0 ? 'No Q-Proof value reaches this output' : 'No root with standing behind this output' } : {}),
      output: { vout: g.vout, value_sats: g.value_sats, claimed_qproof_sats: g.qproof_sats, standing_sats: s, recipient_key_id: g.recipient_key_id },
      roots: r.roots,
      as_of_height: s > 0 ? r.asOf : null,
      depth: r.depth,
    };
  } catch {
    return invalid('Link could not be checked');
  }
}

/**
 * A source that adds a bundle's records to `base`. Proofs are looked up by fingerprint in the bundle
 * first; every receipt and link the bundle carries also joins the base's answers to receiptsFor and linksFor, so a
 * rival receipt or a conflicting link handed over in the same bundle takes part in the verdict (S3, INV 22). Every
 * copy is kept, so two copies of one record with different timestamps are each checked. A bundle with more
 * predecessors than MAX_BUNDLE_PROOFS is refused whole: a prefix is never checked in its place. Bundles never
 * declare completeness.
 */
export const MAX_BUNDLE_PROOFS = 4096;
export function bundleSource(bundle: CustodyBundle, base: ChainSource): ChainSource {
  const preds: unknown[] = Array.isArray(bundle?.predecessors) ? bundle.predecessors : [];
  if (preds.length > MAX_BUNDLE_PROOFS) {
    const refuse = async (): Promise<never> => { throw new Error('Bundle has too many proofs to check'); };
    return { headers: base.headers, ...(base.anchorHeaders ? { anchorHeaders: base.anchorHeaders } : {}), transaction: refuse, proof: refuse, receiptsFor: refuse, linksFor: refuse };
  }
  const byDigest = new Map<string, Proof>();
  const receipts = new Map<string, Receipt[]>();
  const links = new Map<string, CustodyLink[]>();
  const addLink = (l: CustodyLink) => {
    const t = l?.transfer?.txid;
    if (typeof t !== 'string') return;
    links.set(t, [...(links.get(t) ?? []), l]);
  };
  for (const p of preds as Proof[]) {
    let d: string;
    try { d = proofDigest(p); } catch { continue; } // malformed proofs are skipped; verification recomputes digests anyway
    if (!byDigest.has(d)) byDigest.set(d, p);
    if (p.type === 'B') {
      const k = p.receipt?.claim?.txid + ':' + p.receipt?.claim?.vout;
      receipts.set(k, [...(receipts.get(k) ?? []), p.receipt]);
    } else if (p.type === 'C') addLink(p.link);
  }
  if (bundle?.link) addLink(bundle.link);
  return {
    headers: base.headers,
    ...(base.anchorHeaders ? { anchorHeaders: base.anchorHeaders } : {}),
    transaction: id => base.transaction(id),
    proof: async d => byDigest.get(d) ?? base.proof(d),
    receiptsFor: async (txid, vout) => {
      const b = await base.receiptsFor(txid, vout);
      const extra = receipts.get(txid + ':' + vout) ?? [];
      return { receipts: [...(Array.isArray(b?.receipts) ? b.receipts : []), ...extra], complete: b?.complete === true };
    },
    linksFor: async txid => {
      const b = await base.linksFor(txid);
      return [...(Array.isArray(b) ? b : []), ...(links.get(txid) ?? [])];
    },
  };
}

/** Wallet side: the transfer a sender signs. Owned inputs not spent by the transaction are ignored. */
export function buildTransfer(
  txHex: string,
  senderKey: string,
  network: Network,
  owned: readonly { txid: string; vout: number; value_sats: number; qproof_sats: number; proof: Proof }[],
  recipientKey: (vout: number) => string | null,
  issuedAt: string,
  /** deriveSalt(seed, 'link', txid): the sender's own salt for this transaction (hash.ts). */
  salt: string,
): CustodyTransfer | null {
  if (!HEX64.test(salt)) throw new Error('Bad salt');
  const btx = bitcoin.Transaction.fromHex(txHex);
  const spent = btx.ins.map(i => Buffer.from(i.hash).reverse().toString('hex') + ':' + i.index);
  const used = owned
    .map(o => ({ o, index: spent.indexOf(o.txid + ':' + o.vout) }))
    .filter(x => x.index >= 0)
    .sort((a, b) => a.index - b.index)
    .filter((x, i, all) => i === 0 || all[i - 1].index !== x.index)
    .map(x => x.o);
  if (!used.length) return null;
  const values = btx.outs.map(o => Number(o.value));
  const q = allocate(values, used.reduce((s, o) => s + o.qproof_sats, 0));
  return {
    format: 'qproof-custody-v3',
    network, txid: btx.getId(), sender_key: senderKey,
    inputs: used.map(o => ({ txid: o.txid, vout: o.vout, value_sats: o.value_sats, proof: proofDigest(o.proof) })),
    outputs: values.map((v, vout) => ({ vout, value_sats: v, qproof_sats: q[vout], recipient_key_id: recipientKey(vout) })),
    issued_at: issuedAt,
    salt,
  };
}
