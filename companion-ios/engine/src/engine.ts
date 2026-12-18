/**
 * Q-Proof engine for the iOS app: the companion logic (companion/src/companion.ts) and the Q-Proof core
 * (core/src), bundled for JavaScriptCore.
 *
 * The app's Swift code adds no Q-Proof logic of its own. Every step the screens take is a companion
 * function, and every check is the core's, so the phone, the wallet app, the server and the explorer agree.
 * This file only adapts them to one JSON-in, JSON-out call that Swift can make, and adds the three things
 * the companion leaves to the app: timestamping with OpenTimestamps calendars, the backup file (the wallet
 * app's format, so either app's key words open it) and the chain data the checks need, which Swift fetches
 * and passes in. Nothing here touches the network or the clock.
 *
 * Swift calls `QProofEngine.call(name, argsJSON)` → `{"ok":true,"value":…}` or `{"ok":false,"error":"…"}`.
 * Checks that the core runs asynchronously go through `callAsync` and `takeResult` (see Engine.swift).
 *
 * The engine never sees a Bitcoin private key. It sees the 32-byte shadow-key seed only while it signs.
 */
import { Buffer } from 'buffer';
import * as bitcoin from 'bitcoinjs-lib';
import { gcmsiv } from '@noble/ciphers/aes';
import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import {
  PUBLIC_KEY_NOTE, checkBundle, checkReceipt, coinFromFunding, finishCommitment, fromQrParts, seedToWords,
  releaseBundle, shadowIdentity, signSpend, startCommitment, toQrParts, verdictText, wordsToCheck, wordsToSeed,
  type Coin as CompanionCoin, type CustodyBundle, type SignedSpend, type Network, type Proof, type Receipt,
} from '../../../companion/src/companion';
import {
  MAINNET_EPOCH_HASHES, PinnedHistory, TrustedHeaders, ValidatedHeaderChain, bitcoinParams, canonical, confirmations, custodyContext, custodyDigest, defaultPolicy, keyId, proofDigest, receiptDigest,
  bitcoinAttestations, prunedProof, rootStanding, shadowVerify, stampDigest, verifyAnchor, verifyReceiptSignatures,
  type ChainSource, type CustodyLink, type OutputClaim, type TxInclusion,
} from '../../../core/src/index';
import {
  SHA256, addOp, append, attestations, deserializeDetached, deserializeTimestamp, merge, newTimestamp,
  pendingNodes, serializeDetached, type Timestamp,
} from '../../../cloud/src/lib/ots';

const HEX = /^[a-f0-9]*$/;
const fromHex = (s: string, bytes?: number): Uint8Array => {
  if (typeof s !== 'string' || s.length % 2 || !HEX.test(s)) throw new Error('Expected hex');
  const b = Uint8Array.from(Buffer.from(s, 'hex'));
  if (bytes !== undefined && b.length !== bytes) throw new Error(`Expected ${bytes} bytes`);
  return b;
};
const toHex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const unb64 = (s: string) => Uint8Array.from(Buffer.from(s, 'base64'));
const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
const NETWORKS: Network[] = ['signet', 'testnet4', 'mainnet'];
const net = (n: unknown): Network => {
  if (!NETWORKS.includes(n as Network)) throw new Error('Unknown network');
  return n as Network;
};
/** Swift hands the engine its randomness as bytes; this turns them into the companion's random(n). */
const bytesSource = (hex: string) => {
  const pool = fromHex(hex);
  let at = 0;
  return (n: number) => {
    if (at + n > pool.length) throw new Error('Not enough randomness passed in');
    const out = pool.slice(at, at + n);
    at += n;
    return out;
  };
};

/** Address type, in the words the app shows. Single-key P2WPKH, P2PKH and P2SH-wrapped P2WPKH can be committed. */
function outputKind(script: Uint8Array, network: Network) {
  let address: string | null = null;
  try { address = bitcoin.address.fromOutputScript(Buffer.from(script), bitcoinParams(network)); } catch { /* no address */ }
  const s = script;
  const kind = s.length === 22 && s[0] === 0x00 && s[1] === 0x14 ? 'p2wpkh'
    : s.length === 34 && s[0] === 0x51 && s[1] === 0x20 ? 'p2tr'
    : s.length === 34 && s[0] === 0x00 && s[1] === 0x20 ? 'p2wsh'
    : s.length === 23 && s[0] === 0xa9 ? 'p2sh'
    : s.length === 25 && s[0] === 0x76 ? 'p2pkh' : 'other';
  return { address, kind };
}

/**
 * Chain data Swift fetched for a check: transactions (with Merkle branches once mined) and the Merkle roots of
 * the blocks involved. On test networks the core takes these headers as given (TrustedHeaders); on the main
 * network only `headers` count: every header above the pinned checkpoint, which the engine validates. Without
 * them, main-network timestamps and confirmations report as not yet checked rather than being trusted.
 */
interface ChainData {
  network: Network;
  tip: number;
  roots: Record<string, string>;
  txs: Record<string, { hex: string; inclusion?: TxInclusion }>;
  /**
   * Test networks: the main network's tip and the Merkle roots of the timestamp heights. Public OpenTimestamps
   * calendars attest only on Bitcoin's main chain, so a signet or testnet4 timestamp is checked there, as the
   * helper server already does. Taken as given, like the test network's own headers.
   */
  anchor?: { tip: number; roots: Record<string, string> };
  /** Main network: every header above MAINNET_CHECKPOINT, in height order, hex. The engine validates them. */
  headers?: string[];
  /**
   * Main network, blocks before the checkpoint (issue #2): runs of raw headers, each from a block involved up to the
   * next height that is a multiple of 2016 (historyRange gives the run to fetch). Checked against the pinned hashes.
   */
  history?: { start: number; headers: string[] }[];
  /**
   * The user's Q-Day, a main-network block height, when they set one: no commitment timestamped above it, and on the
   * main network no coin funded above it, gains standing. Unset, the cutoff is the tip the check runs at.
   */
  qday?: number | null;
}
/**
 * Main network: the checkpoint the wallet and the explorer pin (its hash read from two independent sources).
 * Headers above it are checked here (link, difficulty, proof of work), never taken on a server's word.
 */
export const MAINNET_CHECKPOINT = {
  height: 977_760,
  header:
    '0040bf31bfddb3ed4ce890a6cd46f25dfc6c8b324096898e894c01000000000000000000a65c6dc9d964e093e833374e7905849eef42f34000bc039f960f9e2d8c4d5edc6012096ba3f00117c42a2697',
};
export const MAINNET_CHECKPOINT_HASH = '0000000000000000000141189eb49e8b217f8e8dc9871358c4661d9f13f345cc';
/** The main network's headers above the checkpoint, validated; throws if any fails. */
function validatedChain(headers: string[]): ValidatedHeaderChain {
  const c = new ValidatedHeaderChain(MAINNET_CHECKPOINT, MAINNET_CHECKPOINT_HASH);
  c.append(headers);
  return c;
}
const u32le = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
/** An 80-byte header rebuilt from Esplora's block JSON (the explorer's headerFromBlock); validated afterward. */
function headerFromBlock(b: any): string {
  for (const k of ['version', 'timestamp', 'bits', 'nonce'] as const) if (!Number.isSafeInteger(b?.[k])) throw new Error('Bad block data');
  if (!/^[0-9a-f]{64}$/.test(b.previousblockhash ?? '') || !/^[0-9a-f]{64}$/.test(b.merkle_root ?? '')) throw new Error('Bad block data');
  return Buffer.concat([u32le(b.version), Buffer.from(b.previousblockhash, 'hex').reverse(), Buffer.from(b.merkle_root, 'hex').reverse(),
    u32le(b.timestamp), u32le(b.bits), u32le(b.nonce)]).toString('hex');
}
/**
 * A receipt's timestamp as released. The stored proof is decoded and checked against the headers this
 * phone holds (the main chain's on a test network); only the single path to the earliest checked block is rebuilt
 * and sent, then checked again. A proof that checks against no block here goes nowhere, so the timestamp is left off
 * and the receipt travels undated, exactly as this phone itself rates it.
 */
async function cleanAnchor(r: Receipt, chain: ChainData): Promise<{ anchor: { type: 'opentimestamps'; digest: string; proof: string }; height: number } | null> {
  const a = r.anchor as { type?: unknown; digest?: unknown; proof?: unknown } | undefined;
  if (!a || a.type !== 'opentimestamps' || typeof a.digest !== 'string' || typeof a.proof !== 'string') return null;
  const bare = { claim: r.claim, bitcoin_signature: r.bitcoin_signature, qproof_signature: r.qproof_signature } as Receipt;
  let expected: string;
  try { expected = stampDigest(receiptDigest(bare)); } catch { return null; }
  if (a.digest !== expected) return null;
  const headers = anchorHeadersFrom(chain);
  const depth = policyFor(chain).minAnchorDepth;
  const v = await verifyAnchor({ ...bare, anchor: { type: 'opentimestamps', digest: a.digest, proof: a.proof } } as Receipt, headers, depth);
  if (!v.ok) return null;
  let proof: string;
  try {
    const root = await headers.merkleRootAt(v.height);
    if (root === null) return null;
    proof = b64(prunedProof(Uint8Array.from(Buffer.from(a.proof, 'base64')), fromHex(expected, 32), v.height, root));
  } catch { return null; }
  const anchor = { type: 'opentimestamps' as const, digest: expected, proof };
  const again = await verifyAnchor({ ...bare, anchor } as Receipt, headers, depth);
  return again.ok && again.height === v.height ? { anchor, height: v.height } : null;
}
/** Serves PinnedHistory from the runs Swift or Kotlin supplied; a run it lacks is reported as missing. */
const historyFetch = (d: ChainData) => async (start: number, count: number): Promise<string[]> => {
  for (const r of d.history ?? []) {
    if (!r || !Number.isSafeInteger(r.start) || !Array.isArray(r.headers)) continue;
    if (r.start <= start && r.start + r.headers.length >= start + count) return r.headers.slice(start - r.start, start - r.start + count);
  }
  throw new Error('Headers not supplied');
};
const headersFrom = (d: ChainData) =>
  d.network === 'mainnet' && d.headers
    ? new PinnedHistory(validatedChain(d.headers), MAINNET_CHECKPOINT.height, MAINNET_EPOCH_HASHES, historyFetch(d))
    : new TrustedHeaders(new Map(Object.entries(d.roots ?? {}).map(([h, r]) => [Number(h), fromHex(r, 32)])), d.tip);
/** Headers for timestamps: the main network's on a test network when Swift or Kotlin supplied them. */
const anchorHeadersFrom = (d: ChainData) =>
  d.network !== 'mainnet' && d.anchor
    ? new TrustedHeaders(new Map(Object.entries(d.anchor.roots ?? {}).map(([h, r]) => [Number(h), fromHex(r, 32)])), d.anchor.tip)
    : headersFrom(d);
/** The verifier's cutoff is the tip it checks at: it relies on no one having broken a key before now. */
const qdayOf = (d: ChainData): number | null => {
  if (d.qday === undefined || d.qday === null) return null;
  if (!Number.isInteger(d.qday) || d.qday < 0 || d.qday > 10_000_000) throw new Error('Bad Q-Day height');
  return d.qday;
};
const atMost = (h: number, qday: number | null) => (qday === null ? h : Math.min(h, qday));
/** A Q-Day the user set lowers the cutoff (never raises it): main-network heights, where timestamps are dated. */
const policyFor = (d: ChainData) => {
  const qday = qdayOf(d);
  const tip = d.network === 'mainnet' && d.headers ? MAINNET_CHECKPOINT.height + d.headers.length : d.tip;
  return {
    // On a test network with main-network anchors the Q-Day dates the timestamps; without them it is the cutoff itself.
    ...defaultPolicy(d.network, d.network === 'mainnet' || !d.anchor ? atMost(tip, qday) : tip),
    allowTrustedHeaders: d.network !== 'mainnet',
    // Test networks: timestamps are dated on the main chain, so they meet its tip (or the Q-Day) as their cutoff.
    ...(d.network !== 'mainnet' && d.anchor ? { anchorCutoffHeight: atMost(d.anchor.tip, qday) } : {}),
  };
};

const api = {
  // ---- Main-network headers (Swift and Kotlin fetch, the engine checks) ----

  /** The height headers start above, and the 80-byte headers for a page of Esplora's block JSON. */
  mainnetCheckpoint() { return { height: MAINNET_CHECKPOINT.height }; },
  headersFromBlocks({ blocks }: { blocks: any[] }) { return blocks.map(headerFromBlock); },
  /** Blocks before the checkpoint: the run of headers to fetch for `height` (to the next pinned block), or null. */
  historyRange({ height }: { height: number }) {
    if (!Number.isSafeInteger(height) || height < 0 || height >= MAINNET_CHECKPOINT.height) return { range: null };
    const end = (Math.floor(height / 2016) + 1) * 2016;
    return { range: { start: height, count: end - height + 1 } };
  },
  /** Validates headers above the checkpoint; the tip they reach, or an error naming the first that fails. */
  validateHeaders({ headers }: { headers: string[] }) { return { tip: validatedChain(headers).tip }; },
  /** The block hash (display order) at a height of validated headers, or null; for checking a server's tip. */
  hashAt({ headers, height }: { headers: string[]; height: number }) { return { hash: validatedChain(headers).hashAt(height) }; },
  /**
   * Best-chain selection. Of the chain this phone holds and the one a server offers, keeps the one
   * with more proof of work (a tie keeps the held chain); an offer that fails validation is ignored. So a server
   * can withhold blocks but can't move the phone onto a lighter branch, and a reorg to a heavier one is followed.
   */
  selectHeaders({ held, offered }: { held: string[]; offered: string[] }) {
    let h: ValidatedHeaderChain;
    try { h = validatedChain(held); } catch { h = validatedChain([]); held = []; }
    let o: ValidatedHeaderChain | null = null;
    try { o = validatedChain(offered); } catch { o = null; }
    const base = MAINNET_CHECKPOINT.height;
    const take = o !== null && o.workAbove(base) > h.workAbove(base);
    return { headers: take ? offered : held, tip: take ? o!.tip : h.tip, switched: take };
  },

  // ---- A. Shadow key (companion) ----

  seedWords({ seedHex }: { seedHex: string }) { return seedToWords(fromHex(seedHex, 32)); },
  wordsToSeed({ words }: { words: string }) { return toHex(wordsToSeed(words)); },
  /** Three positions to ask back after showing the words. */
  wordsToCheck({ randomHex }: { randomHex: string }) { return wordsToCheck(bytesSource(randomHex)); },
  identity({ seedHex }: { seedHex: string }) {
    const id = shadowIdentity(fromHex(seedHex, 32));
    return { public_key: id.public_key, key_id: id.key_id };
  },
  keyId({ publicKey }: { publicKey: string }) { return keyId(publicKey); },

  /** Every output of a transaction, with its address type, so the app can explain what can be committed. */
  inspectTx({ txHex, network }: { txHex: string; network: Network }) {
    const tx = bitcoin.Transaction.fromHex(txHex);
    return {
      txid: tx.getId(),
      inputs: tx.ins.map(i => ({ txid: Buffer.from(i.hash).reverse().toString('hex'), vout: i.index })),
      outputs: tx.outs.map((o, vout) => ({ vout, value_sats: Number(o.value), ...outputKind(o.script, net(network)) })),
    };
  },

  // ---- B. Commit a coin (companion) ----

  /** The coin, its claim and the 139-character line the user's wallet signs, plus the note shown before it. */
  prepare({ txHex, vout, network, seedHex, issuedAt }: { txHex: string; vout: number; network: Network; seedHex: string; issuedAt: string }) {
    const prepared = startCommitment(coinFromFunding(txHex, vout, net(network)), fromHex(seedHex, 32), issuedAt);
    return { coin: prepared.coin, claim: prepared.claim, line: prepared.line, note: PUBLIC_KEY_NOTE };
  },

  /** The wallet's signature back: the shadow key signs and the core checks the whole receipt first. */
  finish({ prepared, signature, seedHex }: { prepared: { coin: CompanionCoin; claim: OutputClaim; line: string }; signature: string; seedHex: string }) {
    const receipt = finishCommitment(prepared, signature, fromHex(seedHex, 32));
    // `digest` is what gets timestamped, the stamp digest (SHA-256 of a v5 receipt's 64-byte
    // fingerprint; the fingerprint itself for older receipts). `fingerprint` names the receipt.
    const fingerprint = receiptDigest(receipt);
    return { receipt, digest: stampDigest(fingerprint), fingerprint };
  },

  // ---- C. A committed coin moves (companion) ----

  /**
   * Signs the custody link for a transaction that spent committed coins and returns the bundle for the payee.
   * `recipients` maps an output index to the payee's key id; change gets this phone's own key id.
   */
  signSpend({ spendHex, seedHex, network, held, recipients, proofs, issuedAt }: {
    spendHex: string; seedHex: string; network: Network; issuedAt: string;
    held: { txid: string; vout: number; value_sats: number; qproof_sats: number; proof: Proof }[];
    recipients: Record<string, string>;
    proofs?: Proof[];
  }) {
    const byDigest = new Map((proofs ?? []).map(p => [proofDigest(p), p] as const));
    const signed = signSpend(spendHex, fromHex(seedHex, 32), net(network), held, vout => recipients[String(vout)] ?? null,
      d => byDigest.get(d) ?? null, issuedAt);
    if (!signed) throw new Error('This transaction spends none of your committed coins');
    // Kept on this device: the receipts in it reveal coins' public keys, so it is shared only after releaseBundle.
    return { signed, digest: custodyDigest(signed.private.link) };
  },

  /**
   * The bundle for the payee, once the payment transaction is in a block on these headers.
   * chain.txs[txid of the spend] must carry the spend's hex and its Merkle inclusion.
   */
  async releaseBundle({ signed, chain, seedHex, known }: { signed: SignedSpend; chain: ChainData; seedHex: string; known: Receipt[] }) {
    const txid = signed.private.link.transfer.txid;
    const spend = chain.txs?.[txid];
    if (!spend) throw new Error('Share the bundle after the payment is confirmed');
    // The first handover goes through the same checks and rebuilding as a resend, so both send
    // exactly the same bytes: this phone's own signed link, its committed records, and checked timestamp paths only.
    const first = await releaseBundle(signed, spend, headersFrom(chain));
    return api.releaseStored({ bundle: first, txid, chain, seedHex, known });
  },

  /** The main-chain heights a bundle's timestamps name, so Swift and Kotlin fetch those headers. */
  bundleAnchorHeights({ bundle }: { bundle: CustodyBundle | SignedSpend }) {
    const b = ((bundle as SignedSpend)?.private ?? bundle) as CustodyBundle;
    const receipts = (Array.isArray(b?.predecessors) ? b.predecessors : []).filter(p => p?.type === 'B').map(p => (p as { receipt: Receipt }).receipt);
    const out = new Set<number>();
    for (const r of receipts) {
      try {
        const a = r.anchor;
        if (!a || a.type !== 'opentimestamps' || typeof a.proof !== 'string') continue;
        const bare = { claim: r.claim, bitcoin_signature: r.bitcoin_signature, qproof_signature: r.qproof_signature } as Receipt;
        for (const att of bitcoinAttestations(Uint8Array.from(Buffer.from(a.proof, 'base64')), fromHex(stampDigest(receiptDigest(bare)), 32))) out.add(att.height);
      } catch { /* a timestamp that does not parse names no block */ }
    }
    return [...out].sort((x, y) => x - y);
  },

  /**
   * A bundle this phone already released, handed over again on a retry. It counts only for the very
   * spend asked about (`txid`, from the app's own coin list) and only once that payment is again in a block on
   * these headers, the same gate as the first release.
   */
  async releaseStored({ bundle, txid, chain, seedHex, known }: { bundle: CustodyBundle; txid: string; chain: ChainData; seedHex: string; known: Receipt[] }) {
    // The phone's other receipts for the coins being passed on are required. If any names another
    // shadow key, the phone holds evidence against this proof that it cannot pass on, so it passes on nothing.
    if (!Array.isArray(known)) throw new Error("The phone's other receipts for these coins are needed to pass this proof on");
    if (bundle?.link?.transfer?.txid !== txid) throw new Error('This proof is for another payment');
    if (bundle.link.transfer.network !== net(chain.network)) throw new Error('This proof is for another network');
    const spend = chain.txs?.[txid];
    if (!spend) throw new Error('Share the bundle after the payment is confirmed');
    // The stored bytes must be this phone's own signed link for this very transaction: signed by this
    // phone's shadow key, and naming only inputs the transaction really spends. Anything else is not released.
    const t = bundle.link.transfer;
    let ok = false;
    try {
      ok = keyId(t.sender_key) === shadowIdentity(fromHex(seedHex, 32)).key_id &&
        shadowVerify(t, bundle.link.signature, t.sender_key, custodyContext(t));
    } catch { ok = false; }
    if (!ok) throw new Error('This stored proof was not signed by this phone');
    const tx = bitcoin.Transaction.fromHex(spend.hex);
    if (tx.getId() !== txid) throw new Error('This proof is for another payment');
    const spent = new Set(tx.ins.map(i => Buffer.from(i.hash).reverse().toString('hex') + ':' + i.index));
    if (!Array.isArray(t.inputs) || !t.inputs.every(i => spent.has(i?.txid + ':' + i?.vout))) throw new Error('This proof names coins the payment does not spend');
    // Only the records the signed link commits to (by fingerprint, followed back through earlier
    // links) go out with it; anything else saved beside it stays on the phone.
    // Every saved copy of a record is kept, so the best-dated one can be chosen below.
    const byDigest = new Map<string, Proof[]>();
    for (const p of Array.isArray(bundle.predecessors) ? bundle.predecessors : []) {
      try { const d = proofDigest(p); byDigest.set(d, [...(byDigest.get(d) ?? []), p]); } catch { /* not a proof */ }
    }
    const keep: Proof[] = [];
    const seen = new Set<string>();
    const follow = async (l: CustodyLink, depth: number): Promise<void> => {
      if (depth > 64) throw new Error('This stored proof is too deep');
      for (const i of l.transfer.inputs) {
        if (seen.has(i.proof)) continue;
        const copies = byDigest.get(i.proof);
        if (!copies?.length) throw new Error('This stored proof is missing a record it names');
        seen.add(i.proof);
        // Of several copies of a receipt, the one whose timestamp checks at the earliest block here.
        let p = copies[0];
        let anchor: { type: 'opentimestamps'; digest: string; proof: string } | null = null;
        if (p.type === 'B') {
          let best = Infinity;
          for (const c of copies) {
            if (c.type !== 'B') continue;
            const a = await cleanAnchor(c.receipt, chain);
            if (a && a.height < best) { best = a.height; p = c; anchor = a.anchor; }
          }
        }
        // Each record goes out as its signed fields only (and a receipt's timestamp as its three
        // fields), rebuilt here, so nothing unsigned saved beside it can ride along; its fingerprint must still match.
        const clean: Proof = p.type === 'B'
          ? { type: 'B', receipt: {
              claim: p.receipt.claim, bitcoin_signature: p.receipt.bitcoin_signature, qproof_signature: p.receipt.qproof_signature,
              ...(anchor ? { anchor } : {}),
            } as Receipt }
          : { type: 'C', link: { transfer: p.link.transfer, signature: p.link.signature } };
        if (proofDigest(clean) !== i.proof) throw new Error('This stored proof has a record that does not match its fingerprint');
        keep.push(clean);
        if (clean.type === 'C') await follow(clean.link, depth + 1);
      }
    };
    await follow(bundle.link, 0);
    for (const p of keep) {
      if (p.type !== 'B') continue;
      const c = p.receipt.claim;
      const rival = known.some(r => r?.claim?.txid === c.txid && r.claim.vout === c.vout && r.claim.qproof_key !== c.qproof_key);
      if (rival) throw new Error('This phone holds another receipt for a coin in this payment, naming another shadow key; the proof is not passed on');
    }
    // The top link goes out as its two signed fields too.
    bundle = { link: { transfer: bundle.link.transfer, signature: bundle.link.signature }, predecessors: keep };
    return { bundle: await releaseBundle({ private: bundle } as unknown as SignedSpend, spend, headersFrom(chain)) };
  },

  // ---- D. Check (companion, with chain data from Swift) ----

  /**
   * Whether `spendTxid` spends the coin txid:vout and is in a block on these headers (a Merkle branch
   * to a header, never a server's word). A receipt reveals the coin's public key, so it leaves the phone only then.
   * On the main network only validated headers count (chain.headers); without them the answer is false.
   */
  async spendProven({ txid, vout, spendTxid, chain }: { txid: string; vout: number; spendTxid: string; chain: ChainData }) {
    const network = net(chain.network);
    if (network === 'mainnet' && !chain.headers) return false;
    const spend = chain.txs?.[spendTxid];
    if (!spend) return false;
    let spends = false;
    try {
      const tx = bitcoin.Transaction.fromHex(spend.hex);
      spends = tx.getId() === spendTxid && tx.ins.some(i => Buffer.from(i.hash).reverse().toString('hex') === txid && i.index === vout);
    } catch { return false; }
    if (!spends) return false;
    return (await confirmations(spend.hex, spendTxid, spend.inclusion, headersFrom(chain)).catch(() => 0)) >= 1;
  },

  /** The transactions a bundle's check will ask about, so Swift can fetch them first. */
  bundleTxids({ bundle }: { bundle: CustodyBundle }) {
    const ids = new Set<string>();
    const visit = (l: CustodyLink) => { ids.add(l.transfer.txid); l.transfer.inputs.forEach(i => ids.add(i.txid)); };
    visit(bundle.link);
    for (const p of bundle.predecessors ?? []) {
      if (p.type === 'C') visit(p.link); else ids.add(p.receipt.claim.txid);
    }
    return [...ids];
  },

  /** Heights whose Merkle roots a check needs: every timestamp height in these receipts. */
  anchorHeights({ receipts }: { receipts: Receipt[] }) {
    const hs = new Set<number>();
    for (const r of receipts) {
      if (!r.anchor) continue;
      try {
        for (const a of attestations(deserializeDetached(unb64(r.anchor.proof)).timestamp)) {
          if (a.attestation.kind === 'bitcoin') hs.add(a.attestation.height);
        }
      } catch { /* the core will report the bad anchor */ }
    }
    return [...hs].sort((a, b) => a - b);
  },

  async checkReceipt({ receipt, txHex, chain, known }: { receipt: Receipt; txHex: string; chain: ChainData; known?: Receipt[] }) {
    const network = net(chain.network);
    if (network === 'mainnet' && !chain.headers) {
      // Without validated headers the main network's timestamps are not taken on trust: signatures only.
      const { anchor, ...bare } = receipt;
      const view = await checkReceipt(bare as Receipt, txHex, network, headersFrom(chain));
      return view.ok ? { ...view, anchor: anchor ? 'unchecked' : 'none' } : view;
    }
    const view = await checkReceipt(receipt, txHex, network, anchorHeadersFrom(chain), policyFor(chain));
    if (!view.ok || view.anchor !== 'confirmed') return view;
    // "Protected" is the core's standing for this receipt as of this phone's tip, not only a checked
    // timestamp: the coin's funding is in a block on these headers, before the cutoff, and no receipt this phone
    // knows for the output is earlier. Anything less is reported as not yet settled, with the core's reason.
    const funding = chain.txs?.[receipt.claim.txid];
    // The funding needs the policy's confirmations, the same depth custody requires; and every receipt
    // this phone holds for the output (other coin rows, imported proofs) is a candidate, so a rival it knows of counts.
    // Without that list the check gives no positive result.
    if (!Array.isArray(known)) return { ...view, anchor: 'unchecked', anchor_reason: 'The phone did not supply its receipts for this output' };
    const policy = policyFor(chain);
    const fundingConfirmed = funding ? (await confirmations(funding.hex, receipt.claim.txid, funding.inclusion, headersFrom(chain)).catch(() => 0)) >= policy.minConfirmations : false;
    const fundingHeight = fundingConfirmed && funding?.inclusion ? funding.inclusion.height : null;
    const same = known.filter(r => r?.claim?.txid === receipt.claim.txid && r?.claim?.vout === receipt.claim.vout);
    const v = await rootStanding(receipt, txHex, fundingHeight, { receipts: [receipt, ...same], complete: false }, anchorHeadersFrom(chain), policy);
    return v.status === 'standing' ? view : { ...view, anchor: 'pending', anchor_height: undefined, anchor_reason: 'Not yet standing: ' + (v.reason ?? v.status) };
  },

  async checkBundle({ bundle, vout, chain, recipientKeyId, txid, owned }: { bundle: CustodyBundle; vout: number; chain: ChainData; recipientKeyId?: string; txid?: string; owned?: string[] }) {
    const links = [bundle.link, ...(bundle.predecessors ?? []).flatMap(p => (p.type === 'C' ? [p.link] : []))];
    const source: ChainSource = {
      headers: headersFrom(chain),
      ...(chain.network !== 'mainnet' && chain.anchor ? { anchorHeaders: anchorHeadersFrom(chain) } : {}),
      transaction: async id => chain.txs?.[id] ?? null,
      proof: async () => null,
      receiptsFor: async (id, v) => ({
        receipts: (bundle.predecessors ?? []).flatMap(p => (p.type === 'B' && p.receipt.claim.txid === id && p.receipt.claim.vout === v ? [p.receipt] : [])),
        complete: false,
      }),
      linksFor: async id => links.filter(l => l.transfer.txid === id),
    };
    // txid: the payment being checked, from the app's own coin list; never taken from the bundle.
    // `owned` lists the outpoints this app holds (txid:vout, from its own coin list). Their scripts,
    // read from the transactions in the chain data, are the payee scripts: a grant counts as received only for an
    // output that pays one of them (INV 23). Without `owned`, this is a proof inspector, not a payment check.
    let payeeScripts: string[] | undefined;
    if (owned) {
      payeeScripts = [];
      for (const op of owned) {
        const [t, v] = op.split(':');
        const hex = chain.txs?.[t]?.hex;
        if (!hex) continue;
        try {
          const o = bitcoin.Transaction.fromHex(hex).outs[Number(v)];
          if (o) payeeScripts.push(Buffer.from(o.script).toString('hex'));
        } catch { /* not a transaction: no script */ }
      }
    }
    const report = await checkBundle(bundle, vout, source, policyFor(chain), recipientKeyId, payeeScripts, txid);
    return { report, text: verdictText(report), digest: custodyDigest(bundle.link) };
  },

  receiptDigest({ receipt }: { receipt: Receipt }) { return receiptDigest(receipt); },
  /** A receipt's signatures and claim against the funding transaction, with no chain data: for receipts read back from a file. */
  verifyReceipt({ receipt, txHex, network }: { receipt: Receipt; txHex: string; network: Network }) {
    const { anchor, ...bare } = receipt;
    return verifyReceiptSignatures(bare as Receipt, txHex, net(network));
  },

  // ---- Moving data by QR code (companion) ----

  toQrParts({ text, maxData }: { text: string; maxData?: number }) { return toQrParts(text, maxData); },
  fromQrParts({ parts }: { parts: string[] }) { return fromQrParts(parts); },

  // ---- Timestamps (OpenTimestamps). Swift does the HTTP; these build and merge the proof. ----

  /** digest → append(nonce) → SHA-256: the 32 bytes to POST to each calendar. The nonce hides the digest. */
  otsBegin({ digestHex, nonceHex }: { digestHex: string; nonceHex: string }) {
    return { submitHex: toHex(stampPath(newTimestamp(fromHex(digestHex, 32)), fromHex(nonceHex, 16)).msg) };
  },

  /** Merges one calendar's reply to /digest into the proof (proof null for the first reply). */
  otsAddReply({ proof, digestHex, nonceHex, replyHex }: { proof: string | null; digestHex: string; nonceHex: string; replyHex: string }) {
    const digest = fromHex(digestHex, 32);
    let root: Timestamp;
    if (proof) {
      const held = deserializeDetached(unb64(proof));
      if (!equal(held.digest, digest)) throw new Error('This proof is for another receipt');
      root = held.timestamp;
    } else {
      root = newTimestamp(digest);
    }
    const submit = stampPath(root, fromHex(nonceHex, 16));
    merge(submit, deserializeTimestamp(fromHex(replyHex), submit.msg));
    return b64(serializeDetached(digest, root));
  },

  otsPending({ proof }: { proof: string }) {
    return pendingNodes(deserializeDetached(unb64(proof)).timestamp).map(p => ({ uri: p.uri, msgHex: toHex(p.node.msg) }));
  },

  /** Merges a calendar's /timestamp/<msg> reply, but only if it carries a Bitcoin attestation. */
  otsUpgrade({ proof, msgHex, replyHex }: { proof: string; msgHex: string; replyHex: string }) {
    const { digest, timestamp } = deserializeDetached(unb64(proof));
    const node = findNode(timestamp, fromHex(msgHex));
    if (!node) throw new Error('No such pending message in this proof');
    const upgraded = deserializeTimestamp(fromHex(replyHex), node.msg);
    if (!attestations(upgraded).some(a => a.attestation.kind === 'bitcoin')) return { proof, changed: false };
    merge(node, upgraded);
    return { proof: b64(serializeDetached(digest, timestamp)), changed: true };
  },

  /** Heights the proof claims. A hint for what to fetch; standing comes only from checkReceipt. */
  otsHeights({ proof }: { proof: string }) {
    return attestations(deserializeDetached(unb64(proof)).timestamp)
      .flatMap(a => (a.attestation.kind === 'bitcoin' ? [a.attestation.height] : [])).sort((x, y) => x - y);
  },

  /** The receipt with its timestamp attached. The anchor is outside both signatures. */
  attachAnchor({ receipt, proof, height }: { receipt: Receipt; proof: string; height?: number }) {
    const { digest } = deserializeDetached(unb64(proof));
    if (toHex(digest) !== stampDigest(receiptDigest(receipt))) throw new Error('This timestamp is for another receipt');
    return { ...receipt, anchor: { type: 'opentimestamps', digest: toHex(digest), proof, ...(height ? { bitcoin_block_height: height } : {}) } };
  },

  // ---- Coin files: sealed on the phone with a key the phone keeps (issue #2) ----

  /**
   * Seals one network's coin file. AES-256-GCM-SIV keeps the contents safe even if a nonce ever repeats, and a
   * key commitment means a file opens under exactly one key. Each file gets fresh keys, derived with HKDF-SHA256
   * from the phone's 32-byte coins key and a random salt. The same code runs on both phones.
   */
  coinsSeal({ keyHex, network, text, randomHex }: { keyHex: string; network: Network; text: string; randomHex: string }) {
    const n = net(network);
    const random = fromHex(randomHex, COINS_SALT + COINS_NONCE);
    const salt = random.slice(0, COINS_SALT);
    const nonce = random.slice(COINS_SALT);
    const { enc, commit } = coinsKeys(fromHex(keyHex, 32), salt, n);
    const sealed = gcmsiv(enc, nonce, coinsAad(n, salt, commit)).encrypt(Buffer.from(text, 'utf8'));
    return COINS_MAGIC + b64(Uint8Array.from([...salt, ...commit, ...nonce, ...sealed]));
  },

  /** Opens a coin file sealed by coinsSeal, for this network, with this phone's coins key. */
  coinsOpen({ keyHex, network, sealed }: { keyHex: string; network: Network; sealed: string }) {
    const n = net(network);
    const t = sealed.trim();
    if (!t.startsWith(COINS_MAGIC)) throw new Error('This is not a sealed coin file');
    const all = unb64(t.slice(COINS_MAGIC.length));
    if (all.length < COINS_SALT + 32 + COINS_NONCE + 16) throw new Error('The coin file is damaged');
    const salt = all.slice(0, COINS_SALT);
    const commit = all.slice(COINS_SALT, COINS_SALT + 32);
    const nonce = all.slice(COINS_SALT + 32, COINS_SALT + 32 + COINS_NONCE);
    const body = all.slice(COINS_SALT + 32 + COINS_NONCE);
    const keys = coinsKeys(fromHex(keyHex, 32), salt, n);
    let diff = 0;
    for (let i = 0; i < 32; i++) diff |= keys.commit[i] ^ commit[i];
    if (diff !== 0) throw new Error('The coin file was sealed with a different key');
    let plain: Uint8Array;
    try { plain = gcmsiv(keys.enc, nonce, coinsAad(n, salt, commit)).decrypt(body); } catch {
      throw new Error('The coin file was changed');
    }
    return Buffer.from(plain).toString('utf8');
  },

  // ---- Backup: the wallet app's file format (app/blue_modules/qproof/backup.ts) ----

  /** Encrypts `items` (name → stored text) for one network, under a key derived from the shadow seed. */
  backupSeal({ seedHex, network, items, createdAt, nonceHex }: { seedHex: string; network: Network; items: Record<string, string>; createdAt: string; nonceHex: string }) {
    const seed = fromHex(seedHex, 32);
    const key_id = shadowIdentity(seed).key_id;
    const key = hkdf(sha256, seed, Buffer.from(BACKUP_DOMAIN, 'utf8'), Buffer.from(key_id, 'utf8'), 32);
    const n = net(network);
    const plain = Buffer.from(canonical({ format: BACKUP_FORMAT, network: n, created_at: createdAt, items }), 'utf8');
    const aad = Buffer.from(canonical({ format: BACKUP_FORMAT, network: n, key_id }), 'utf8');
    const nonce = fromHex(nonceHex, 24);
    const sealed = xchacha20poly1305(key, nonce, aad).encrypt(plain);
    return BACKUP_MAGIC + JSON.stringify({ format: BACKUP_FORMAT, network: n, key_id, nonce: b64(nonce), ciphertext: b64(sealed) });
  },

  /** Opens a backup made by this app or the wallet app, for the active network, with this phone's key. */
  backupOpen({ text, seedHex, network }: { text: string; seedHex: string; network: Network }) {
    const t = text.trim();
    if (!t.startsWith(BACKUP_MAGIC)) throw new Error('This is not a Q-Proof backup');
    const e = JSON.parse(t.slice(BACKUP_MAGIC.length));
    if (e?.format !== BACKUP_FORMAT || typeof e.nonce !== 'string' || typeof e.ciphertext !== 'string') throw new Error('This is not a Q-Proof backup');
    if (e.network !== net(network)) throw new Error('This backup is for ' + e.network + '; switch to that network first');
    const seed = fromHex(seedHex, 32);
    const key_id = shadowIdentity(seed).key_id;
    if (e.key_id !== key_id) throw new Error('This backup was made with a different Q-Proof key');
    const key = hkdf(sha256, seed, Buffer.from(BACKUP_DOMAIN, 'utf8'), Buffer.from(key_id, 'utf8'), 32);
    const aad = Buffer.from(canonical({ format: BACKUP_FORMAT, network: e.network, key_id }), 'utf8');
    let plain: Uint8Array;
    try { plain = xchacha20poly1305(key, unb64(e.nonce), aad).decrypt(unb64(e.ciphertext)); } catch {
      throw new Error('The backup could not be opened: wrong key, or the file was changed');
    }
    const body = JSON.parse(Buffer.from(plain).toString('utf8'));
    if (body?.format !== BACKUP_FORMAT || body.network !== e.network || typeof body.items !== 'object') throw new Error('The backup is damaged');
    return body.items as Record<string, string>;
  },
};

const COINS_MAGIC = 'QPC2:';
const COINS_SALT = 32;
const COINS_NONCE = 12;
/** Two keys from one: the cipher's key and a 32-byte commitment to it, each bound to the network and the salt. */
function coinsKeys(key: Uint8Array, salt: Uint8Array, network: Network) {
  const expand = (label: string) => hkdf(sha256, key, salt, Buffer.from(`QPROOF/COINS/v2/${label}/${network}`, 'utf8'), 32);
  return { enc: expand('enc'), commit: expand('commit') };
}
const coinsAad = (network: Network, salt: Uint8Array, commit: Uint8Array) =>
  Uint8Array.from([...Buffer.from(`${COINS_MAGIC}${network}`, 'utf8'), ...salt, ...commit]);

const BACKUP_FORMAT = 'qproof-backup-v1';
const BACKUP_MAGIC = 'QPROOF-BACKUP-1:';
const BACKUP_DOMAIN = 'QPROOF/BACKUP/v1';

function stampPath(root: Timestamp, nonce: Uint8Array) {
  return addOp(addOp(root, append(nonce)), SHA256);
}

function findNode(t: Timestamp, msg: Uint8Array): Timestamp | null {
  if (equal(t.msg, msg)) return t;
  for (const { stamp } of t.ops) {
    const found = findNode(stamp, msg);
    if (found) return found;
  }
  return null;
}

const fail = (e: unknown) => JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) });
const fns = api as unknown as Record<string, (a: unknown) => unknown>;

export function call(name: string, argsJSON: string): string {
  try {
    const fn = fns[name];
    if (!fn) throw new Error('Unknown engine function ' + name);
    const value = fn(JSON.parse(argsJSON || '{}'));
    if (value instanceof Promise) throw new Error(name + ' is asynchronous; use callAsync');
    return JSON.stringify({ ok: true, value });
  } catch (e) {
    return fail(e);
  }
}

/**
 * Starts an asynchronous call. The core's checks await only the data Swift passed in, so the promise settles
 * while JavaScriptCore drains its job queue at the end of this call; Swift then reads it with takeResult.
 */
const results: Record<string, string> = {};
export function callAsync(id: string, name: string, argsJSON: string): void {
  try {
    const fn = fns[name];
    if (!fn) throw new Error('Unknown engine function ' + name);
    Promise.resolve(fn(JSON.parse(argsJSON || '{}'))).then(
      value => { results[id] = JSON.stringify({ ok: true, value }); },
      e => { results[id] = fail(e); },
    );
  } catch (e) {
    results[id] = fail(e);
  }
}
export function takeResult(id: string): string | null {
  const r = results[id] ?? null;
  delete results[id];
  return r;
}
export const functions = Object.keys(api);
export const version = 'engine-3';
