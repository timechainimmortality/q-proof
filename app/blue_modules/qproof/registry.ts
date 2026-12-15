/**
 * Publishes the fingerprint (SHA-256 digest) of this device's receipts to the Q-Proof registry and follows it
 * until it is recorded in the registry's signed ledger and anchored in Bitcoin with OpenTimestamps.
 *
 * Privacy: only the 32-byte fingerprint ever leaves the device. The receipt, with the
 * output's Bitcoin public key, address, shadow key and signatures, never does; the registry is an untrusted
 * record-keeper; a fingerprint alone doesn't identify the coin. Publishing is on for new installs and can be turned
 * off in Settings → General; an install that held Q-Proof records before it became the default keeps it off.
 *
 * Trust: the registry's ML-DSA key is pinned on first use. A head with a bad signature, a record that is not
 * included under its signed head, or a changed registry key is treated as "not recorded".
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { directAnchor, setRequestGuard, stampDirect } from './direct-stamp';
import { QPROOF_CLOUD_KEY_ID, qproofCloudUrl } from './registry-config';
import { activeNetwork, storageKey } from './network';
import { receiptStamp, type MainnetReceipt, type ReceiptAnchor } from './mainnet-receipt';
import { keyId } from './crypto';
import { verifyRecord, verifyAnchor, type RegistryEvent, type RegistryHead, type Step, type Receipt } from './core';
import { anchorHeaderSource, appPolicy } from './core-chain';

export type RegistryState =
  | { status: 'off' }
  | { status: 'unpublished' } // waiting to be sent (offline, registry not configured yet)
  | { status: 'pending'; checked_at: number } // registry accepted it; not yet sealed into a signed head
  | { status: 'recorded'; checked_at: number; sequence: number; head_height: number; anchor?: ReceiptAnchor }
  | { status: 'untrusted'; checked_at: number }; // the registry's answer failed verification

const ENABLED_KEY = 'qproof-registry-enabled-v1';
/** Whether this wallet asks the public calendars itself (see syncRegistry). Off in this example wallet. */
export const DIRECT_CALENDARS = false;
const PIN_KEY_BASE = 'qproof-registry-key-v1';
const pinKey = () => storageKey(PIN_KEY_BASE); // one pinned registry key per network
// v2: states saved before anchors were verified on the device (v1) are never read again.
const stateKey = (digest: string) => storageKey('qproof-registry-state-v2:' + digest);
const states = new Map<string, RegistryState>();
const listeners = new Set<() => void>();
const RECHECK_MS = 10 * 60 * 1000;

export const registryConfigured = () => /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(qproofCloudUrl()) || /^http:\/\/(10\.0\.2\.2|127\.0\.0\.1|localhost):\d+$/.test(qproofCloudUrl());

export function subscribeToRegistry(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const emit = () => { for (const l of listeners) l(); };

// On for new installs. An install that already held Q-Proof records before this
// version, with no recorded choice, keeps its old setting (off). The choice is recorded once, when this module loads,
// and never over a choice the user made meanwhile.
const RECORDS = ['qproof-mainnet-receipt-v1:', 'qproof-mainnet-shared-receipt-v1:', 'qproof-mainnet-output-v', 'qproof-output-v',
  'qproof-receipt-v1', 'qproof-receipts-for-v1:', 'qproof-proof-v1:', 'qproof-receipt-evidence-v1:', 'qproof-custody-tx-v1:',
  'qproof-registry-state-v1:', 'qproof-registry-state-v2:', 'qproof-registry-key-v1', 'qproof-registry-head-v1', 'qproof-ots-v1:', 'qproof-store'];
let choices = 0; // counts the user's flips of the switch, so a default being decided can't overwrite one
async function decide(atLoad: boolean): Promise<void> {
  try {
    const before = choices;
    if ((atLoad && choices > 0) || (await AsyncStorage.getItem(ENABLED_KEY)) !== null) return;
    const keys = await AsyncStorage.getAllKeys();
    const existing = keys.some(k => RECORDS.some(r => k.includes(r)));
    if (choices !== before || (await AsyncStorage.getItem(ENABLED_KEY)) !== null) return;
    await AsyncStorage.setItem(ENABLED_KEY, existing ? 'false' : 'true');
  } catch { /* storage unavailable: registryEnabled() reads as off */ }
}
const decided = decide(true);
export async function registryEnabled(): Promise<boolean> {
  await decided;
  let v = await AsyncStorage.getItem(ENABLED_KEY);
  if (v === null) { await decide(false); v = await AsyncStorage.getItem(ENABLED_KEY); }
  return v === 'true';
}
export async function setRegistryEnabled(value: boolean): Promise<void> {
  choices++;
  await decided;
  await AsyncStorage.setItem(ENABLED_KEY, value ? 'true' : 'false');
  emit();
}
// Every calendar request checks the switch right before it goes out.
if (typeof setRequestGuard === 'function') setRequestGuard(registryEnabled);

export function cachedRegistryState(digest: string): RegistryState | null {
  return states.get(digest) ?? null;
}

async function save(digest: string, state: RegistryState) {
  states.set(digest, state);
  await AsyncStorage.setItem(stateKey(digest), JSON.stringify(state)).catch(() => undefined);
  emit();
}

async function load(digest: string): Promise<RegistryState | null> {
  if (states.has(digest)) return states.get(digest)!;
  try {
    const raw = await AsyncStorage.getItem(stateKey(digest));
    if (!raw) return null;
    const s = JSON.parse(raw) as RegistryState;
    states.set(digest, s);
    return s;
  } catch {
    return null;
  }
}

export async function call(path: string, init?: RequestInit): Promise<{ status: number; json: any }> {
  // A fingerprint goes to the registry only if publishing is still on right before the request.
  if (path.startsWith('/v1/fingerprints') && !(await registryEnabled())) throw new Error('Publishing is off');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(qproofCloudUrl() + path, { ...init, signal: controller.signal, redirect: 'error',
      headers: { accept: 'application/json', ...(init?.body ? { 'content-type': 'application/json' } : {}) } });
    // React Native may follow a redirect despite redirect: 'error'; an answer from anywhere else is refused.
    if (res.redirected || (res.url && new URL(res.url).origin !== new URL(qproofCloudUrl()).origin)) throw new Error('Registry redirected');
    // A declared size over the limit is refused before the body is read.
    if (Number(res.headers?.get?.('content-length') ?? 0) > 512 * 1024) { controller.abort(); throw new Error('Registry response too large'); }
    const text = await res.text();
    if (text.length > 512 * 1024) throw new Error('Registry response too large');
    return { status: res.status, json: text ? JSON.parse(text) : null };
  } finally {
    clearTimeout(timer);
  }
}

async function pinnedKey(): Promise<string | null> {
  const service = await call('/v1/service');
  const key = service.json?.public_key;
  if (service.status !== 200 || typeof key !== 'string' || service.json.service_id !== keyId(key)) return null;
  // A registry checks anchors on one network; refuse one that serves another (network.ts).
  if (service.json.network !== undefined && service.json.network !== activeNetwork()) return null;
  if (QPROOF_CLOUD_KEY_ID) return keyId(key) === QPROOF_CLOUD_KEY_ID ? key : null;
  const pinned = await AsyncStorage.getItem(pinKey());
  if (!pinned) { await AsyncStorage.setItem(pinKey(), key); return key; }
  return pinned === key ? key : null; // a changed key needs an app update that ships the new pin
}

/** Checks a status answer: signed head, inclusion of the record, and the anchor commits to this receipt. */
async function verifiedStatus(digest: string, body: any, key: string): Promise<RegistryState> {
  const checked_at = Date.now();
  if (body?.digest !== digest) return { status: 'untrusted', checked_at };
  if (body.status === 'pending') return { status: 'pending', checked_at };
  if (body.status !== 'recorded') return { status: 'untrusted', checked_at };
  const ledger = body.ledger as { event: RegistryEvent; head_height: number; index: number; path: Step[] } | undefined;
  if (!ledger) return { status: 'pending', checked_at }; // recorded but not sealed into a head yet
  if (!Number.isSafeInteger(ledger.head_height) || ledger.head_height < 1) return { status: 'untrusted', checked_at };
  const head = await call('/v1/heads/' + ledger.head_height);
  const h = head.json as { head: RegistryHead; signature: string } | null;
  if (head.status !== 200 || !h || h.head?.height !== ledger.head_height ||
    !verifyRecord({ head: h.head, signature: h.signature, public_key: key, event: ledger.event, index: ledger.index, path: ledger.path }, QPROOF_CLOUD_KEY_ID || keyId(key), digest)) {
    return { status: 'untrusted', checked_at };
  }
  const anchor = body.anchor as ReceiptAnchor | undefined;
  const validAnchor = anchor && anchor.type === 'opentimestamps' && anchor.digest === digest && typeof anchor.proof === 'string' &&
    anchor.proof.length <= 87_384; // base64 of 64 KiB, the most the core and the registry use
  // The registry's block height is never shown as a timestamp: only the height the
  // core derives from the proof and this device's headers (syncRegistry, verifiedAnchor) is.
  return { status: 'recorded', checked_at, sequence: ledger.event.sequence, head_height: ledger.head_height,
    ...(validAnchor ? { anchor: { type: 'opentimestamps', digest, proof: anchor!.proof } } : {}) };
}

/**
 * Sends the receipt if needed and refreshes its registry state. Safe to call often: answers are cached and
 * re-checked at most every 10 minutes unless `force` is set.
 */
/** The key a receipt's registry state is kept under: its stamp digest, over the signed part only. */
export function registryKey(receipt: MainnetReceipt): string {
  return receiptStamp({ claim: receipt.claim, bitcoin_signature: receipt.bitcoin_signature, qproof_signature: receipt.qproof_signature });
}

export async function syncRegistry(receipt: MainnetReceipt, force = false): Promise<RegistryState> {
  const signed = { claim: receipt.claim, bitcoin_signature: receipt.bitcoin_signature, qproof_signature: receipt.qproof_signature };
  const digest = registryKey(signed);
  const state = await syncFingerprint(digest, force);
  // The wallet can also stamp at the public calendars itself (direct-stamp.ts).
  // React Native can download a whole reply before the wallet can cap it, so in this example wallet, a test
  // example, direct stamping is off and timestamps come through the registry (live on signet). The Q-Proof apps
  // stamp their own commitments with capped native requests. A wallet built for real use would turn this back on
  // only with a capped native transport.
  if (DIRECT_CALENDARS && state.status !== 'off' && !(state.status === 'recorded' && state.anchor?.bitcoin_block_height)) {
    try {
      // Turning publishing off stops requests not yet sent, so check again right before them.
      if (!(await registryEnabled())) return { status: 'off' };
      await stampDirect(digest);
      if (!(await registryEnabled())) return { status: 'off' };
      const direct = await directAnchor(digest);
      const height = direct ? await verifiedAnchor(signed, direct) : null;
      if (direct && height !== null) {
        const anchor: ReceiptAnchor = { ...direct, bitcoin_block_height: height };
        for (const l of anchorListeners) l(digest, anchor);
        if (state.status !== 'recorded') return state;
      }
    } catch {
      /* calendars unavailable: try again on the next sync */
    }
  }
  if (state.status !== 'recorded' || !state.anchor || state.anchor.bitcoin_block_height) return state;
  const height = await verifiedAnchor(signed, state.anchor);
  if (height === null) return state;
  const anchor: ReceiptAnchor = { ...state.anchor, bitcoin_block_height: height };
  const verified: RegistryState = { ...state, anchor };
  await save(digest, verified);
  for (const l of anchorListeners) l(digest, anchor);
  return verified;
}

/**
 * The anchor's block height as the core derives it from the OpenTimestamps proof and this device's block
 * headers (validated from a pinned checkpoint on the main network), or null.
 */
async function verifiedAnchor(signed: MainnetReceipt, anchor: ReceiptAnchor): Promise<number | null> {
  try {
    const r = await verifyAnchor({ ...(signed as unknown as Receipt), anchor: { type: 'opentimestamps', digest: anchor.digest, proof: anchor.proof } } as Receipt, anchorHeaderSource(), appPolicy().minAnchorDepth);
    return r.ok ? r.height : null;
  } catch {
    return null;
  }
}

/** Told when a receipt's timestamp is verified, so the stored receipt keeps it (mainnet-proof.ts). */
const anchorListeners = new Set<(digest: string, anchor: ReceiptAnchor) => void>();
export function onVerifiedAnchor(listener: (digest: string, anchor: ReceiptAnchor) => void): () => void {
  anchorListeners.add(listener);
  return () => { anchorListeners.delete(listener); };
}

/** Publishes and follows any proof fingerprint (a receipt or a custody link). */
export async function syncFingerprint(digest: string, force = false): Promise<RegistryState> {
  if (!/^[a-f0-9]{64}$/.test(digest)) return { status: 'untrusted', checked_at: Date.now() };
  if (!(await registryEnabled())) { states.set(digest, { status: 'off' }); emit(); return { status: 'off' }; }
  // A cached "off" from before the user opted in is not a state to keep, or the direct calendar
  // stamping in syncRegistry would stay skipped (mainnet has no configured registry, so that is its only path).
  const loaded = await load(digest);
  const previous = loaded?.status === 'off' ? null : loaded;
  if (!registryConfigured()) { if (!previous) await save(digest, { status: 'unpublished' }); return previous ?? { status: 'unpublished' }; }
  if (previous && 'checked_at' in previous && !force && Date.now() - previous.checked_at < RECHECK_MS) return previous;
  if (previous?.status === 'recorded' && previous.anchor?.bitcoin_block_height && !force) return previous;
  try {
    const key = await pinnedKey();
    if (!key) { const s: RegistryState = { status: 'untrusted', checked_at: Date.now() }; await save(digest, s); return s; }
    let res = await call('/v1/fingerprints/' + digest);
    if (res.status === 404) {
      // Only the fingerprint is sent: never the receipt, its keys or its signatures.
      const submitted = await call('/v1/fingerprints', { method: 'POST', body: JSON.stringify({ digest }) });
      if (submitted.status !== 200 && submitted.status !== 201) {
        await save(digest, { status: 'unpublished' });
        return { status: 'unpublished' };
      }
      res = await call('/v1/fingerprints/' + digest);
    }
    if (res.status !== 200) return previous ?? { status: 'unpublished' };
    const state = await verifiedStatus(digest, res.json, key);
    await save(digest, state);
    return state;
  } catch {
    if (!(await registryEnabled())) { states.set(digest, { status: 'off' }); emit(); return { status: 'off' }; }
    if (!previous) await save(digest, { status: 'unpublished' });
    return previous ?? { status: 'unpublished' };
  }
}

/** Receipt with the registry's anchor attached, for sharing. The anchor is not covered by the signatures. */
export function withAnchor(receipt: MainnetReceipt, state: RegistryState | null): MainnetReceipt {
  if (state?.status !== 'recorded' || !state.anchor) return receipt;
  return { claim: receipt.claim, bitcoin_signature: receipt.bitcoin_signature, qproof_signature: receipt.qproof_signature, anchor: state.anchor };
}
