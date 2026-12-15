/** Private opt-in module. Consent is local to one setup, never a Type B root or a custody grant. */
import { Point, schnorr } from '@noble/secp256k1';
import '../ecc';
import { canonical, hasExactKeys } from '../canonical';
import { concat, dualHex, fingerprintHex, fromHex, HEX64, stampDigest, toHex, utf8 } from '../hash';
import { keyAlgorithm, keyId, shadowVerify } from '../shadow-key';
import { deriveTaprootAdjunct, tapBranch, tapLeaf } from './adjunct';

export const ACCEPT_CONTEXT = 'QPROOF/TAPROOT-ACCEPT/v1';
export interface ContractPolicy {
  format: 'qproof-taproot-consent-v1';
  relation: 'internal' | 'threshold-leaf';
  threshold: number;
  participants: { id: string; key: string; role: 'owner' | 'dispute' }[];
  // Siblings of the designated owner leaf in the ORIGINAL tree. Empty for internal.
  path: string[];
  application_digest: string;
}
export interface SetupAgreement {
  setup_hex: string;
  value_sats: number;
  policy: ContractPolicy;
}
export interface SetupConsent {
  consents: { key: string; signature: string }[];
  acceptance: string;
}

const hex = (s: unknown, n: number): s is string => typeof s === 'string' && s.length === n && /^[0-9a-f]+$/.test(s);
const digest = (s: unknown): s is string => typeof s === 'string' && HEX64.test(s);

function ownersOf(p: ContractPolicy) {
  if (!hasExactKeys(p, ['format', 'relation', 'threshold', 'participants', 'path', 'application_digest']) ||
      p.format !== 'qproof-taproot-consent-v1' || !['internal', 'threshold-leaf'].includes(p.relation) ||
      !hex(p.application_digest, 128) || !Array.isArray(p.participants) || p.participants.length > 16 ||
      !Array.isArray(p.path) || p.path.length > 127 || !p.path.every(digest)) throw new Error('Unsupported policy');
  const ids = new Set<string>(), owners: string[] = [];
  let prev = '';
  for (const m of p.participants) {
    if (!hasExactKeys(m, ['id', 'key', 'role']) || !digest(m.id) || ids.has(m.id) ||
        !digest(m.key) || m.key <= prev || (m.role !== 'owner' && m.role !== 'dispute'))
      throw new Error('Ambiguous participant');
    Point.fromBytes(fromHex('02' + m.key));
    ids.add(m.id);
    prev = m.key;
    if (m.role === 'owner') owners.push(m.key);
  }
  if (!Number.isInteger(p.threshold) || p.threshold < 1 || p.threshold > owners.length ||
      (p.relation === 'internal' && (owners.length !== 1 || p.path.length !== 0))) throw new Error('Bad threshold or relation');
  return owners;
}

export function contractPolicyFingerprint(p: ContractPolicy): string {
  ownersOf(p);
  return dualHex(utf8('QPROOF/TAPROOT-POLICY/v1\n' + canonical(p)));
}

/** Public values only. The builder must check every original path fits after grafting. */
export function makeSetupAgreement(input: {
  salt: string; genesis: string; nonce: string; internal: string; root: string;
  shadow_key: string; policy: ContractPolicy; value_sats: number;
}): SetupAgreement {
  const { salt, genesis, nonce, internal, root, shadow_key, policy, value_sats } = input;
  if (![salt, genesis, nonce, internal, root].every(digest) ||
      keyAlgorithm(shadow_key) !== 'SLH-DSA-SHA2-128f') throw new Error('Bad setup inputs');
  const setup_hex = salt + '01' + genesis + nonce + internal + root +
    keyId(shadow_key).slice(4) + contractPolicyFingerprint(policy);
  const result = { setup_hex, value_sats, policy };
  agreementMessage(result);
  return result;
}

/** Exactly one supported tapscript template, sorted x-only keys, OP_k OP_NUMEQUAL. */
export function ownerScript(p: ContractPolicy): Uint8Array {
  if (p.relation !== 'threshold-leaf') throw new Error('Not an owner leaf');
  return concat(...ownersOf(p).map((key, i) => fromHex('20' + key + (i === 0 ? 'ac' : 'ba'))),
    Uint8Array.of(0x50 + p.threshold, 0x9c));
}

/** Local setup authority and amount must come from the original authenticated ceremony.
 * The script relation alone cannot distinguish an owner from a permissionless challenger. */
export function agreementMessage({ setup_hex, policy, value_sats }: SetupAgreement) {
  const { setup_fingerprint } = deriveTaprootAdjunct(setup_hex);
  if (contractPolicyFingerprint(policy) !== setup_hex.slice(418) || !Number.isSafeInteger(value_sats) ||
      value_sats < 1 || value_sats > 2_100_000_000_000_000) throw new Error('Wrong policy or amount');
  const internal = setup_hex.slice(194, 258);
  if (policy.relation === 'internal') {
    if (ownersOf(policy)[0] !== internal) throw new Error('Wrong internal owner');
  } else {
    let root = tapLeaf(ownerScript(policy));
    for (const h of policy.path) root = tapBranch(root, fromHex(h));
    if (toHex(root) !== setup_hex.slice(258, 322)) throw new Error('Missing owner leaf');
  }
  return { format: 'qproof-taproot-agreement-v1', network: setup_hex.slice(66, 130), setup_fingerprint,
    shadow_key_id: 'key_' + setup_hex.slice(322, 418), value_sats };
}

const signingBytes = (msg: ReturnType<typeof agreementMessage>) =>
  fromHex(dualHex(utf8('QPROOF/TAPROOT-CONSENT/v1\n' + canonical(msg))));

export const consentDigest = (a: SetupAgreement): Uint8Array => signingBytes(agreementMessage(a));

/** Sign this object with the enrolled SLH key under ACCEPT_CONTEXT, then timestamp the complete record. */
export function acceptanceMessage(a: SetupAgreement, consents: SetupConsent['consents']) {
  return { agreement: agreementMessage(a), consents };
}

export function verifySetupConsent(a: SetupAgreement, c: SetupConsent, shadowKey: string): string {
  if (!hasExactKeys(c, ['consents', 'acceptance']) || !Array.isArray(c.consents) ||
      c.consents.length > 16 || c.consents.length < a.policy.threshold) throw new Error('Missing consent');
  const body = acceptanceMessage(a, c.consents);
  const owners = ownersOf(a.policy), msg = signingBytes(body.agreement);
  let prev = '';
  for (const vote of c.consents) {
    if (!hasExactKeys(vote, ['key', 'signature']) || !digest(vote.key) || vote.key <= prev ||
        !owners.includes(vote.key) || !hex(vote.signature, 128) ||
        !schnorr.verify(fromHex(vote.signature), msg, fromHex(vote.key))) throw new Error('Invalid owner consent');
    prev = vote.key;
  }
  if (typeof shadowKey !== 'string' || shadowKey.length !== 67 || keyAlgorithm(shadowKey) !== 'SLH-DSA-SHA2-128f' ||
      keyId(shadowKey) !== body.agreement.shadow_key_id || typeof c.acceptance !== 'string' ||
      c.acceptance.length !== 22784 || !shadowVerify(body, c.acceptance, shadowKey, ACCEPT_CONTEXT))
    throw new Error('Invalid shadow acceptance');
  const record = { ...body, shadow_key: shadowKey, acceptance: c.acceptance };
  return stampDigest(fingerprintHex(a.setup_hex.slice(0, 64), utf8('QPROOF/TAPROOT-AGREEMENT-RECORD/v1\n' + canonical(record))));
}
