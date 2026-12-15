/**
 * The Q-Proof check of one gift. Every verdict comes from the Q-Proof core's verifyCustody; this file only
 * chooses what to check (the gift's own transaction and the outputs that pay this store) and what to do with
 * the answer. It fails closed: an error is never "standing".
 *
 * What a receiver can know: Q-Proof proofs travel from payer to payee. A gift that comes with no proof shows
 * no standing, and nothing more can be said about it (the coins may never have been committed, or the proof
 * was simply not sent). A gift that comes with a proof is checked fully, and flagged if the proof does not
 * show standing once its transaction is confirmed.
 */
import * as bitcoin from 'bitcoinjs-lib';
import {
  bitcoinParams, bundleSource, verifyCustody,
  type ChainSource, type CustodyBundle, type CustodyReport, type Network, type Policy,
} from '../../core/src/index';
import type { Gift, QState } from './store';

export interface CheckDeps {
  network: Network;
  /** The base chain source (Esplora with validated headers in production). */
  source: () => ChainSource;
  /** The policy for this check (policyAsOf in production: standing as of the validated tip). */
  policy: (source: ChainSource) => Promise<Policy>;
  giveUpAfterHours: number;
  /** When set, only Q-Proof value granted to this shadow key counts (the recipient can pass it on). */
  recipientKeyId?: string | null;
  /** With a key list, every proof must grant its Q-Proof value to a key of the recipient's; a gift that was offered none
   *  (the list ran out and no single key is set) cannot reach standing. */
  requireRecipientKey?: boolean;
  now?: () => number;
}

export interface CheckResult { state: QState; verdict: Gift['verdict'] }

const MAX_PROOF_BYTES = 1_000_000;

export function parseBundle(text: string): CustodyBundle {
  if (typeof text !== 'string' || text.length > MAX_PROOF_BYTES) throw new Error('The proof is too large');
  let b: any;
  try { b = JSON.parse(text); } catch { throw new Error('This is not a Q-Proof custody proof'); }
  if (!b?.link?.transfer || typeof b.link.transfer.txid !== 'string' || !Array.isArray(b.predecessors)) throw new Error('This is not a Q-Proof custody proof');
  return b as CustodyBundle;
}

/** Reasons that can change as the chain moves on; anything else is final. */
const TRANSIENT = new Set(['Transaction not found', 'Receipt transaction not found']);
/** Failures of this server's own data sources: never a verdict on the donor's proof, even after the give-up time. */
export const INFRASTRUCTURE = new Set(['Transaction could not be read', 'Block headers could not be checked']);

/** The shadow key a gift's Q-Proof value must be granted to: the gift's own key from the list, else the single key. */
export const keyFor = (g: Gift, d: { recipientKeyId?: string | null }): string | null => g.keyId ?? d.recipientKeyId ?? null;

export async function checkGift(g: Gift, d: CheckDeps): Promise<CheckResult> {
  if (!g.proof) return { state: 'none', verdict: null };
  const now = d.now ? d.now() : Date.now();
  const expired = g.proofAt !== null && now - Date.parse(g.proofAt) > d.giveUpAfterHours * 3600_000;
  const settle = (r: CheckResult): CheckResult => (r.state === 'waiting' && expired && !INFRASTRUCTURE.has(r.verdict?.reason ?? '') ? { state: 'flagged', verdict: { ...(r.verdict ?? { verdict: 'signed' }), reason: 'Did not reach standing within ' + d.giveUpAfterHours + ' hours: ' + (r.verdict?.reason ?? 'still unconfirmed') } } : r);

  if (d.requireRecipientKey && !keyFor(g, d)) return { state: 'flagged', verdict: { verdict: 'invalid', reason: 'No Q-Proof key of the recipient\'s was offered for this gift' } };

  let bundle: CustodyBundle;
  try { bundle = parseBundle(g.proof); } catch (e) { return { state: 'flagged', verdict: { verdict: 'invalid', reason: (e as Error).message } }; }

  const txid = bundle.link.transfer.txid;
  const paid = g.payments.filter(p => p.txid === txid);
  if (!paid.length) {
    // The proof names a transaction this gift has not (yet) been paid by.
    return settle({ state: 'waiting', verdict: { verdict: 'invalid', reason: g.payments.length ? 'The proof is for another transaction' : 'No payment seen yet' } });
  }

  const base = d.source();
  const source = bundleSource(bundle, base);
  let payeeScripts: string[];
  let vouts: number[];
  try {
    const t = await base.transaction(txid);
    if (!t) return settle({ state: 'waiting', verdict: { verdict: 'invalid', reason: 'Transaction not found' } });
    const tx = bitcoin.Transaction.fromHex(t.hex);
    const params = bitcoinParams(d.network);
    payeeScripts = [...new Set(paid.map(p => Buffer.from(bitcoin.address.toOutputScript(p.destination, params)).toString('hex')))];
    vouts = tx.outs.flatMap((o, i) => (payeeScripts.includes(Buffer.from(o.script).toString('hex')) ? [i] : []));
    if (!vouts.length) return { state: 'flagged', verdict: { verdict: 'invalid', reason: 'The transaction pays none of this gift\'s addresses' } };
  } catch {
    return settle({ state: 'waiting', verdict: { verdict: 'invalid', reason: 'Transaction could not be read' } });
  }

  let policy: Policy;
  try { policy = await d.policy(base); } catch { return settle({ state: 'waiting', verdict: { verdict: 'invalid', reason: 'Block headers could not be checked' } }); }
  // policyAsOf sets no cutoff when it could not learn the chain tip; nothing can stand then, so wait.
  if (policy.cutoffHeight === null) return settle({ state: 'waiting', verdict: { verdict: 'invalid', reason: 'Block headers could not be checked' } });

  let standing = 0, claimed = 0, asOf: number | null = null;
  let worst: CustodyReport | null = null;
  let unconfirmed = false;
  for (const vout of vouts) {
    const r = await verifyCustody(bundle.link, source, policy, { txid, vout, payee_scripts: payeeScripts, ...(keyFor(g, d) ? { recipient_key_id: keyFor(g, d)! } : {}) });
    if (r.output) { standing += r.output.standing_sats; claimed += r.output.claimed_qproof_sats; }
    if (r.as_of_height !== null) asOf = asOf === null ? r.as_of_height : Math.max(asOf, r.as_of_height);
    if (r.roots.some(x => x.status === 'unconfirmed')) unconfirmed = true;
    if (r.verdict === 'invalid' && TRANSIENT.has(r.reason ?? '')) unconfirmed = true;
    if (r.verdict !== 'standing' && (!worst || worst.verdict !== 'invalid')) worst = r;
  }

  if (standing > 0) {
    return { state: 'standing', verdict: { verdict: standing === claimed ? 'standing' : 'partial', standing_sats: standing, as_of_height: asOf } };
  }
  const v = worst!;
  if (unconfirmed) return settle({ state: 'waiting', verdict: { verdict: v.verdict, reason: v.reason ?? 'Waiting for confirmations' } });
  return { state: 'flagged', verdict: { verdict: v.verdict, reason: v.reason ?? 'No Q-Proof value with standing reaches this gift' } };
}
