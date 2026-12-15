/** Experimental, independently pinned Taproot contract evidence. No Type B/C or standing verdict. */
import * as bitcoin from 'bitcoinjs-lib';
import * as necc from '@noble/secp256k1';
import { canonical, hasExactKeys } from '../canonical';
import { bytesEqual, concat, dualHex, fromHex, sha256, stampDigest, toHex, utf8 } from '../hash';
import { decode64url, keyAlgorithm, keyId, shadowVerify } from '../shadow-key';

export const TAPROOT_FUNDING_CONTEXT = 'QPROOF/TAPROOT-FUNDING/v1';
const SETUP_DOMAIN = 'QPROOF/TAPROOT-SETUP/v1\n';
const RECORD_DOMAIN = 'QPROOF/TAPROOT-FUNDING-RECORD/v1\n';
const ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const MAX_SATS = 2_100_000_000_000_000;
const MAX_TX_HEX = 8_000_000;
const hexOf = (v: unknown, n: number): v is string => typeof v === 'string' && v.length === n && /^[0-9a-f]+$/.test(v);
const need = (b: boolean, reason: string): void => { if (!b) throw new Error(reason); };
const tagged = (tag: string, msg: Uint8Array): Uint8Array => {
  const t = sha256(utf8(tag));
  return sha256(concat(t, t, msg));
};

/** BIP341 public-data operations. Omitting the root gives the key-only control. */
export function taprootPublicOutput(internal: Uint8Array, root?: Uint8Array): { script: Uint8Array; parity: number } {
  need(internal.length === 32 && (root === undefined || root.length === 32), 'Bad Taproot input length');
  const p = necc.Point.fromBytes(concat(Uint8Array.of(2), internal));
  const t = BigInt('0x' + toHex(tagged('TapTweak', root ? concat(internal, root) : internal)));
  need(t < ORDER, 'TapTweak out of range');
  const q = t === 0n ? p : p.add(necc.Point.BASE.multiply(t));
  // Serialization must reject infinity; also refuse any noncompressed encoding.
  const compressed = q.toBytes(true);
  need(compressed.length === 33 && (compressed[0] === 2 || compressed[0] === 3), 'Invalid output point');
  return { script: concat(Uint8Array.of(0x51, 0x20), compressed.subarray(1)), parity: compressed[0] & 1 };
}

export function tapBranch(a: Uint8Array, b: Uint8Array): Uint8Array {
  need(a.length === 32 && b.length === 32, 'Bad branch length');
  return tagged('TapBranch', toHex(a) < toHex(b) ? concat(a, b) : concat(b, a));
}

/** Hash an existing leaf without interpreting its script. Only c0 is used for new leaves. */
export function tapLeaf(script: Uint8Array, version = 0xc0): Uint8Array {
  need(Number.isInteger(version) && version >= 0 && version <= 254 && !(version & 1) && version !== 0x50, 'Bad leaf version');
  const n = script.length;
  need(n <= 4_000_000, 'Script too long');
  const size = n < 253 ? [n] : n <= 65535 ? [253, n, n >>> 8] : [254, n, n >>> 8, n >>> 16, n >>> 24];
  return tagged('TapLeaf', concat(Uint8Array.of(version, ...size), script));
}

/** Return the committed root only for a valid control block, including output parity. */
export function tapPathRoot(script: Uint8Array, control: Uint8Array, output: Uint8Array): Uint8Array {
  const depth = (control.length - 33) / 32;
  need(Number.isInteger(depth) && depth >= 0 && depth <= 128, 'Bad control length');
  let root = tapLeaf(script, control[0] & 0xfe);
  for (let i = 33; i < control.length; i += 32) root = tapBranch(root, control.subarray(i, i + 32));
  const q = taprootPublicOutput(control.subarray(1, 33), root);
  need(q.parity === (control[0] & 1) && bytesEqual(q.script, output), 'Wrong Taproot path');
  return root;
}

function parseSetup(setupHex: string): Uint8Array {
  need(hexOf(setupHex, 546), 'Bad setup length/encoding');
  const m = fromHex(setupHex);
  need(m[32] === 1, 'Unknown setup version');
  return m;
}

function setupFingerprint(m: Uint8Array): string {
  return dualHex(concat(m.subarray(0, 32), utf8(SETUP_DOMAIN), m.subarray(32)));
}

/** Construct the exact top-level graft. Caller must check the original tree depth <= 127. */
export function deriveTaprootAdjunct(setupHex: string) {
  const m = parseSetup(setupHex);
  const setup_fingerprint = setupFingerprint(m);
  const script = concat(Uint8Array.of(0x6a, 0x40), fromHex(setup_fingerprint));
  const leaf = tapLeaf(script);
  const internal = m.subarray(97, 129), base = m.subarray(129, 161);
  const output = taprootPublicOutput(internal, tapBranch(base, leaf));
  const control = concat(Uint8Array.of(0xc0 + output.parity), internal, base);
  return { setup_fingerprint, adjunct_script_hex: toHex(script), control_block: toHex(control), script_pubkey: toHex(output.script) };
}

/** Apply once per original path. A root by itself cannot certify the maximum tree depth. */
export function graftTaprootPath(setupHex: string, script: Uint8Array, control: Uint8Array): Uint8Array {
  const m = parseSetup(setupHex), internal = m.subarray(97, 129), base = m.subarray(129, 161);
  need(control.length <= 33 + 32 * 127 && bytesEqual(internal, control.subarray(1, 33)), 'Ungraftable path');
  need(bytesEqual(tapPathRoot(script, control, taprootPublicOutput(internal, base).script), base), 'Wrong base root');
  const adj = deriveTaprootAdjunct(setupHex);
  const result = concat(control, tapLeaf(fromHex(adj.adjunct_script_hex)));
  result[0] = (control[0] & 0xfe) | (fromHex(adj.control_block)[0] & 1);
  return result;
}

export interface TaprootFundingStatement {
  format: 'qproof-taproot-funding-v1';
  network: string;
  setup_fingerprint: string;
  txid: string;
  vout: number;
  value_sats: number;
  script_pubkey: string;
  shadow_key_id: string;
}
export interface TaprootFundingEvidence {
  statement: TaprootFundingStatement;
  shadow_key: string;
  signature: string;
  control_block: string;
}
/** Local trust input. Neither the peer's claim nor the Taproot opening authenticates these pins. */
export interface TaprootFundingPin { setup_hex: string; network_genesis: string; txid: string; vout: number }

const STATEMENT_FIELDS = ['format', 'network', 'setup_fingerprint', 'txid', 'vout', 'value_sats', 'script_pubkey', 'shadow_key_id'] as const;
const EVIDENCE_FIELDS = ['statement', 'shadow_key', 'signature', 'control_block'] as const;
function statementShape(s: unknown): s is TaprootFundingStatement {
  return hasExactKeys(s, STATEMENT_FIELDS) && s.format === 'qproof-taproot-funding-v1' &&
    hexOf(s.network, 64) && hexOf(s.setup_fingerprint, 128) && hexOf(s.txid, 64) &&
    Number.isSafeInteger(s.vout) && (s.vout as number) >= 0 && (s.vout as number) <= 0xffffffff &&
    Number.isSafeInteger(s.value_sats) && (s.value_sats as number) > 0 && (s.value_sats as number) <= MAX_SATS &&
    hexOf(s.script_pubkey, 68) && s.script_pubkey.startsWith('5120') &&
    typeof s.shadow_key_id === 'string' && s.shadow_key_id.length === 100 &&
    s.shadow_key_id.startsWith('key_') && hexOf(s.shadow_key_id.slice(4), 96);
}

/** Derive the expected signed statement from local pins and actual transaction bytes, not a peer summary.
 * This checks bytes only. The caller must independently authenticate the chain inclusion and pins.
 */
export function expectedTaprootFunding(pin: TaprootFundingPin, txHex: string): TaprootFundingStatement {
  const m = parseSetup(pin.setup_hex);
  need(hexOf(pin.network_genesis, 64) && toHex(m.subarray(33, 65)) === pin.network_genesis, 'Network pin mismatch');
  need(hexOf(pin.txid, 64) && Number.isSafeInteger(pin.vout) && !Object.is(pin.vout, -0) && pin.vout >= 0 && pin.vout <= 0xffffffff, 'Bad outpoint pin');
  need(typeof txHex === 'string' && txHex.length > 0 && txHex.length <= MAX_TX_HEX && txHex.length % 2 === 0 && /^[0-9a-f]+$/.test(txHex), 'Bad transaction encoding');
  const tx = bitcoin.Transaction.fromHex(txHex);
  need(tx.ins.length > 0 && tx.toHex() === txHex && tx.getId() === pin.txid && tx.byteLength(false) !== 64, 'Transaction mismatch or ambiguous encoding');
  const out = tx.outs[pin.vout];
  if (!out || out.value <= 0n || out.value > BigInt(MAX_SATS)) throw new Error('Bad funding output or value');
  const adj = deriveTaprootAdjunct(pin.setup_hex);
  need(bytesEqual(out.script, fromHex(adj.script_pubkey)), 'Funding output is not the pinned adjunct');
  return { format: 'qproof-taproot-funding-v1', network: pin.network_genesis, setup_fingerprint: adj.setup_fingerprint,
    txid: pin.txid, vout: pin.vout, value_sats: Number(out.value), script_pubkey: adj.script_pubkey,
    shadow_key_id: 'key_' + toHex(m.subarray(161, 209)) };
}

export type TaprootFundingCheck = { ok: true; statement: TaprootFundingStatement; stamp_digest: string } | { ok: false; reason: string };

/** Verify an exact, independently pinned statement with the upstream SLH verifier.
 * Success means transaction bytes, setup opening and signature match the pin. It conveys no standing,
 * chain-confirmation, role-consent, timestamp or payout verdict. No automatic Type B/C conversion.
 */
export function verifyPinnedTaprootFunding(e: unknown, pin: TaprootFundingPin, txHex: string): TaprootFundingCheck {
  try {
    if (!hasExactKeys(e, EVIDENCE_FIELDS) || !statementShape(e.statement) || typeof e.shadow_key !== 'string' ||
        typeof e.signature !== 'string' || !hexOf(e.control_block, 130)) throw new Error('Bad evidence schema');
    const statement = expectedTaprootFunding(pin, txHex);
    need(canonical(e.statement) === canonical(statement), 'Signed statement does not match pins');
    const adj = deriveTaprootAdjunct(pin.setup_hex);
    need(e.control_block === adj.control_block, 'Bad adjunct control block');
    need(e.shadow_key.length === 67 && keyAlgorithm(e.shadow_key) === 'SLH-DSA-SHA2-128f' && keyId(e.shadow_key) === statement.shadow_key_id, 'Wrong shadow key');
    need(e.signature.length === 22_784 && decode64url(e.signature).length === 17_088, 'Bad SLH signature encoding');
    need(shadowVerify(statement, e.signature, e.shadow_key, TAPROOT_FUNDING_CONTEXT), 'Bad funding signature');
    // Candidate OTS file digest dates this exact signed evidence, not just an unsigned setup.
    // Setup salt is already included in the setup fingerprint; reuse only under this distinct domain.
    const record = { statement, shadow_key: e.shadow_key, signature: e.signature, control_block: e.control_block };
    const fp = dualHex(concat(parseSetup(pin.setup_hex).subarray(0, 32), utf8(RECORD_DOMAIN), utf8(canonical(record))));
    return { ok: true, statement, stamp_digest: stampDigest(fp) };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'Bad Taproot funding evidence' };
  }
}
