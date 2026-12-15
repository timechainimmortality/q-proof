/**
 * What a verifier is configured with, and where its data comes from.
 *
 * Policy is chosen by whoever relies on the result (a wallet, a buyer, an explorer), never by the party
 * presenting a proof.
 *
 * INV 21 (policy is checked, and fails closed). policyProblem rejects any policy whose values are not
 * integers in range, and every verify function refuses to run under a rejected policy. In particular
 * minConfirmations and minAnchorDepth are at least 1, so no setting lets standing pass through an
 * unconfirmed transaction or rest on an unmined timestamp.
 *
 * INV 20 (header trust is declared and enforced). A mainnet verification refuses a header source of kind
 * "trusted" unless the policy sets allowTrustedHeaders, which exists for tests only.
 */
import type { HeaderSource } from './headers';
import type { Network } from './network';
import { isNetwork } from './network';
import type { Receipt } from './receipt';
import type { TxInclusion } from './spv';
import type { CustodyLink } from './custody';

export interface Policy {
  network: Network;
  /**
   * The last block height at which a root may be anchored, and its output funded, and still count (the
   * verifier's Q-Day). Null when the verifier sets none.
   */
  cutoffHeight: number | null;
  /** Confirmations including the timestamp's own block before it counts. At least 1; default 6. */
  minAnchorDepth: number;
  /** Confirmations including the transaction's own block before custody passes through it. At least 1; default 6. */
  minConfirmations: number;
  /** Longest custody chain followed. Default 64. */
  maxDepth: number;
  /** Most expensive checks (links, roots, competing receipts) in one verification. Default 4096. */
  maxWork: number;
  /** Tests only: accept "trusted" header sources on mainnet. Default false. */
  allowTrustedHeaders: boolean;
  /**
   * Test networks only: public OpenTimestamps calendars attest on Bitcoin's main chain, so a
   * signet or testnet4 timestamp names a main-chain height. When set, S4 compares timestamps with this main-chain
   * cutoff, and the output's funding with cutoffHeight on the test network's own chain. Ignored on mainnet.
   */
  anchorCutoffHeight?: number | null;
}

export const defaultPolicy = (network: Network, cutoffHeight: number | null = null): Policy => ({
  network, cutoffHeight, minAnchorDepth: 6, minConfirmations: 6, maxDepth: 64, maxWork: 4096, allowTrustedHeaders: false,
});

/**
 * The policy wallets and the explorer use: the cutoff is the declared
 * Q-Day height when the verifier has one, and otherwise the verifier's own validated chain tip, so a
 * verdict of "standing" means standing as of now. Null cutoff (nothing stands) only if the tip is unknown.
 */
export async function policyAsOf(network: Network, headers: HeaderSource, declaredCutoff: number | null = null, anchorHeaders?: HeaderSource): Promise<Policy> {
  const tipOf = async (h: HeaderSource) => {
    try {
      const t = await h.tipHeight();
      return Number.isSafeInteger(t) && t > 0 ? t : null;
    } catch {
      return null;
    }
  };
  // Test networks: timestamps are dated on the main chain, so their cutoff is the main chain's tip.
  // (Computed first: an await inside a conditional object literal is miscompiled by Hermes; see the app's tests.)
  let anchorCut: { anchorCutoffHeight?: number | null } = {};
  if (network !== 'mainnet' && anchorHeaders) {
    const cut = await tipOf(anchorHeaders);
    anchorCut = { anchorCutoffHeight: cut };
  }
  // On a test network a declared Q-Day is a main-chain height, since that is where timestamps are
  // dated, so it is the timestamps' cutoff; the coin's funding is held to the test network's own tip.
  if (declaredCutoff !== null && network !== 'mainnet' && anchorHeaders) {
    const testTip = await tipOf(headers);
    return { ...defaultPolicy(network, testTip), anchorCutoffHeight: declaredCutoff };
  }
  if (declaredCutoff !== null) return { ...defaultPolicy(network, declaredCutoff), ...anchorCut };
  return { ...defaultPolicy(network, await tipOf(headers)), ...anchorCut };
}

const int = (v: unknown, lo: number, hi: number) => Number.isSafeInteger(v) && (v as number) >= lo && (v as number) <= hi;

/** INV 21, INV 20. Null when the policy and header source may be used together. */
export function policyProblem(p: Policy, headers: HeaderSource): string | null {
  if (!p || !isNetwork(p.network)) return 'Policy names no valid network';
  if (p.cutoffHeight !== null && !int(p.cutoffHeight, 0, 10_000_000)) return 'Bad cutoff height';
  if (p.anchorCutoffHeight !== undefined && p.anchorCutoffHeight !== null && !int(p.anchorCutoffHeight, 0, 10_000_000)) return 'Bad timestamp cutoff height';
  if (!int(p.minAnchorDepth, 1, 10_000) || !int(p.minConfirmations, 1, 10_000)) return 'Confirmation depths must be at least 1';
  if (!int(p.maxDepth, 1, 1024) || !int(p.maxWork, 1, 1_000_000)) return 'Bad work limits';
  if (typeof p.allowTrustedHeaders !== 'boolean') return 'Bad header setting';
  if (!headers || (headers.kind !== 'validated' && headers.kind !== 'trusted')) return 'Header source declares no trust kind';
  if (p.network === 'mainnet' && headers.kind !== 'validated' && !p.allowTrustedHeaders) return 'Mainnet requires validated headers';
  return null;
}

export type Proof = { type: 'B'; receipt: Receipt } | { type: 'C'; link: CustodyLink };

export interface ChainSource {
  headers: HeaderSource;
  /** Test networks only: headers timestamps are checked against (the main chain's). Ignored on mainnet. */
  anchorHeaders?: HeaderSource;
  /** Raw transaction bytes and, once mined, a Merkle branch to its block. Null if unknown. */
  transaction(txid: string): Promise<{ hex: string; inclusion?: TxInclusion } | null>;
  /** A proof by its digest (proofDigest). Null if unknown. The core recomputes the digest. */
  proof(digest: string): Promise<Proof | null>;
  /**
   * Every receipt the source knows for an output, from anyone, each with the best timestamp the source
   * holds for it. `complete` is the source's statement that it holds every receipt published for this
   * output; how far the core relies on it is a policy matter (CORE.md, assumption A4).
   */
  receiptsFor(txid: string, vout: number): Promise<{ receipts: Receipt[]; complete: boolean }>;
  /** Every custody link the source knows that names this transaction, so conflicting links are seen (INV 22). */
  linksFor(txid: string): Promise<CustodyLink[]>;
}
