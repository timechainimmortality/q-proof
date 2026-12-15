/** Opt-in contract recognition under a fixed LOCAL enrollment book and header view.
 * Never include these results in the Type B/C value graph. See docs/TAPROOT-STANDING.md. */
import { hasExactKeys } from '../canonical';
import { bytesEqual, fromHex, HEX64, sha256Hex } from '../hash';
import { type HeaderSource, ValidatedHeaderChain } from '../headers';
import { type Network } from '../network';
import { bitcoinAttestations } from '../ots';
import { policyProblem, type ChainSource, type Policy } from '../policy';
import { confirmations } from '../spv';
import { verifyPinnedTaprootFunding, type TaprootFundingEvidence } from './adjunct';
import { verifySetupConsent, type SetupAgreement, type SetupConsent } from './consent';

export const GENESIS: Readonly<Record<Network, string>> = Object.freeze({
  mainnet: '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f',
  signet: '00000008819873e925422c1ff0f99f7cc9bbb232af63a077a480a3633bee1ef6',
  testnet4: '00000000da84f2bafbbc53dee25a72ae507ff4914b867c565be350b0da8bf043',
});

interface Target { txid: string; vout: number }
/** Local records only. Capture setup_by on the anchor chain BEFORE releasing funding.
 * Finalize exactly once with the outpoint and SHA256 of the full signed funding bytes. */
export interface Enrollment extends Target, SetupAgreement {
  setup_by: number;
  funding_sha256: string;
}
export interface ContractEvidence {
  consent: SetupConsent;
  funding: TaprootFundingEvidence;
  setup_proof: Uint8Array;
  funding_proof: Uint8Array;
}
type Reason = 'policy' | 'unresolved' | 'conflict' | 'budget' | 'consent' | 'funding' | 'missing' |
  'malformed' | 'unchecked' | 'immature' | 'after-cutoff' | 'chronology' | 'chain';
export type ContractVerdict =
  | { status: 'unrecognized'; reason: Reason }
  | { status: 'contract-standing'; target: Target; network: Network; setup_fingerprint: string; shadow_key_id: string;
      setup_anchor: number; funding_height: number; funding_anchor: number };

function fail(reason: Reason): never { throw new Refusal(reason); }
class Refusal { constructor(readonly reason: Reason) {} }
const height = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) <= 10_000_000;
const same = (a: Target, b: Target) => a.txid === b.txid && a.vout === b.vout;

/** The caller pins a single network-specific ChainSource for the duration of the call.
 * ValidatedHeaderChain snapshots are cloned. Also recheck every observed height at exit,
 * including same-height replacements in trusted test sources. */
async function snapshot(live: HeaderSource, main: boolean) {
  if (main && !(live instanceof ValidatedHeaderChain)) fail('policy');
  const local = live instanceof ValidatedHeaderChain ? live.clone() : live;
  if (main && local instanceof ValidatedHeaderChain && local.base === 0 && local.hashAt(0) !== GENESIS.mainnet) fail('policy');
  const tip = await local.tipHeight();
  if (!height(tip)) fail('unchecked');
  const roots = new Map<number, Uint8Array>();
  const headers: HeaderSource = {
    kind: local.kind, tipHeight: async () => tip,
    async merkleRootAt(h) {
      if (!roots.has(h)) {
        const root = await local.merkleRootAt(h);
        if (!root || root.length !== 32) fail('unchecked');
        roots.set(h, Uint8Array.from(root));
      }
      return roots.get(h)!;
    },
  };
  async function recheck() {
    for (const [h, root] of roots) {
      const now = await live.merkleRootAt(h);
      if (!now || !bytesEqual(root, now)) fail('chain');
    }
    if (await live.tipHeight() !== tip || (local instanceof ValidatedHeaderChain && live instanceof ValidatedHeaderChain &&
        live.hashAt(tip) !== local.hashAt(tip))) fail('chain');
  }
  return { headers, tip, recheck };
}

/** Detached OTS bytes have no trusted digest or height field. Bound header lookups separately
 * from ots.ts's proof-size and operation limits. Never skip an unchecked earlier attestation. */
async function anchor(proof: Uint8Array, digest: string, view: Awaited<ReturnType<typeof snapshot>>,
                      min: number, cutoff: number): Promise<number> {
  let atts;
  try { atts = bitcoinAttestations(proof, fromHex(digest)); } catch { fail('malformed'); }
  if (!atts.length) fail('missing');
  if (atts.length > 32) fail('budget');
  let immature = false;
  for (const { height: h, message } of atts.sort((a, b) => a.height - b.height)) {
    if (!height(h)) fail('malformed');
    if (h > view.tip) fail('unchecked');
    const root = await view.headers.merkleRootAt(h);
    if (!root || !bytesEqual(root, message)) continue;
    if (h > cutoff) fail('after-cutoff');
    if (view.tip - h + 1 < min) { immature = true; continue; }
    return h;
  }
  fail(immature ? 'immature' : 'chain');
}

export async function verifyContractStanding(target: Target, book: readonly Enrollment[], e: ContractEvidence,
    source: Pick<ChainSource, 'headers' | 'anchorHeaders' | 'transaction'>, policy: Policy): Promise<ContractVerdict> {
  try {
    const p = { ...policy }, shown = { txid: target.txid, vout: target.vout };
    const { headers, anchorHeaders } = source;
    const main = p.network === 'mainnet', split = !main && anchorHeaders !== undefined;
    if (policyProblem(p, headers) || p.cutoffHeight === null ||
        (!main && (headers instanceof ValidatedHeaderChain || headers === anchorHeaders)) ||
        (main && anchorHeaders && anchorHeaders !== headers) ||
        (!main && !split && p.anchorCutoffHeight != null)) fail('policy');
    const anchorLimit = split ? p.anchorCutoffHeight : p.cutoffHeight;
    if (!height(anchorLimit)) fail('policy');
    if (!Array.isArray(book) || !book.length) fail('unresolved');
    if (book.length > Math.min(256, p.maxWork)) fail('budget');
    const genesis = GENESIS[p.network];
    const entries = book.filter(b => b.setup_hex.slice(66, 130) === genesis);
    const matches = entries.filter(b => same(b, shown));
    if (matches.length === 0) fail('unresolved');
    const b = matches[0], nonce = b.setup_hex.slice(130, 194);
    if (matches.length !== 1 || entries.some(other => other !== b && other.setup_hex.slice(130, 194) === nonce)) fail('conflict');
    const { setup_hex, setup_by, value_sats, funding_sha256 } = b;
    if (!height(setup_by) || typeof funding_sha256 !== 'string' || !HEX64.test(funding_sha256) ||
        (b.policy?.relation !== 'internal' && b.policy?.relation !== 'threshold-leaf')) fail('unresolved');
    if (!e || !e.funding || !e.consent || !e.setup_proof || !e.funding_proof) fail('missing');
    if (!hasExactKeys(e, ['consent', 'funding', 'setup_proof', 'funding_proof']) ||
        ![e.setup_proof, e.funding_proof].every(x => x instanceof Uint8Array && x.length <= 65536)) fail('malformed');
    if (!Array.isArray(e.consent.consents) || book.length + e.consent.consents.length + 2 > p.maxWork) fail('budget');
    const setupProof = Uint8Array.from(e.setup_proof), fundingProof = Uint8Array.from(e.funding_proof);
    let setupDigest;
    try { setupDigest = verifySetupConsent(b, e.consent, e.funding.shadow_key); } catch { fail('consent'); }
    const chain = await snapshot(headers, main);
    const stamps = split ? await snapshot(anchorHeaders, true) : chain;
    const tx = await source.transaction(shown.txid);
    if (!tx?.inclusion) fail('missing');
    const hex = tx.hex;
    const checked = verifyPinnedTaprootFunding(e.funding, { ...shown, setup_hex, network_genesis: genesis }, hex);
    if (!checked.ok || checked.statement.value_sats !== value_sats || sha256Hex(fromHex(hex)) !== funding_sha256) fail('funding');
    const { height: h, branch, pos } = tx.inclusion;
    if (!height(h) || !Array.isArray(branch) || branch.length > 32 ||
        !branch.every(x => typeof x === 'string' && HEX64.test(x)) ||
        !Number.isSafeInteger(pos) || pos < 0 || pos >= 2 ** branch.length) fail('malformed');
    if (h > chain.tip) fail('unchecked');
    const inclusion = { height: h, branch: [...branch], pos };
    // Preload so a missing header is distinguishable from an invalid Merkle path.
    await chain.headers.merkleRootAt(h);
    const depth = await confirmations(hex, shown.txid, inclusion, chain.headers);
    if (!depth) fail('chain');
    if (depth < p.minConfirmations) fail('immature');
    if (h > p.cutoffHeight) fail('after-cutoff');
    const early = await anchor(setupProof, setupDigest, stamps, p.minAnchorDepth, anchorLimit);
    const late = await anchor(fundingProof, checked.stamp_digest, stamps, p.minAnchorDepth, anchorLimit);
    // Never compare a main-chain height to a test-chain height.
    if (early > setup_by || late <= setup_by || (!split && (setup_by >= h || late < h))) fail('chronology');
    await chain.recheck();
    if (split) await stamps.recheck();
    if (source.headers !== headers || source.anchorHeaders !== anchorHeaders) fail('chain');
    return { status: 'contract-standing', target: shown, network: p.network,
      setup_fingerprint: checked.statement.setup_fingerprint, shadow_key_id: checked.statement.shadow_key_id,
      setup_anchor: early, funding_height: h, funding_anchor: late };
  } catch (err) {
    return { status: 'unrecognized', reason: err instanceof Refusal ? err.reason : 'unchecked' };
  }
}
