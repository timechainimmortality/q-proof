/**
 * Q-Proof fingerprint registry: an untrusted record-keeper. It accepts only the SHA-256
 * fingerprint of a receipt or custody proof, never the proof itself, so no node ever sees an owner's Bitcoin
 * public key, address, shadow key or signatures. It records each fingerprint in a signed append-only ledger
 * and anchors it with OpenTimestamps. The full proof stays with the payer and travels payer to payee; any
 * surviving copy of the proof, with any surviving copy of its timestamp, is enough to check it.
 *
 * Nothing here is trusted. A fingerprint says only "these 32 bytes existed by this Bitcoin block"; a wallet
 * checks the anchor against block headers itself (core INV 6 to INV 9) and recomputes the fingerprint from
 * the proof it holds (core INV 19). The registry cannot vouch that no rival receipt exists, so completeness
 * rests on the verifier's own cutoff (core assumption A4, option A).
 */
import { sha256 } from '@noble/hashes/sha256';
import { sha384 } from '@noble/hashes/sha512';
import { randomBytes } from '@noble/hashes/utils';
import { canonical, type Network } from '../../../core/src/index';
import { agree, type ChainView } from './esplora';
import { inclusionProof, leafHash, merkleRoot } from './merkle';
import * as ots from './ots';
import { headMessage, serviceId, type Signer } from './signer';
import type { FingerprintRecord, LedgerEvent, OtsBatch, SignedHead, Store } from './store';

export interface Config {
  network: Network; // the Bitcoin network this registry serves (receipts, custody links)
  minConfirmations: number; // depth an OpenTimestamps attestation needs before it counts (6)
  maxEventsPerHead: number; // 256, the verifier's limit
  calendars: string[];
}

export const DEFAULT_CONFIG: Config = {
  network: 'signet', minConfirmations: 6, maxEventsPerHead: 256, calendars: ots.DEFAULT_CALENDARS,
};

export class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }

const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const DIGEST = /^[a-f0-9]{64}$/;
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const unb64 = (s: string) => Uint8Array.from(Buffer.from(s, 'base64'));

/** Room for a member's Merkle path below a batch root: one hash and its operations per level, plus the header. */
const pathRoom = (members: number) => 96 + 40 * Math.ceil(Math.log2(Math.max(2, members)));
/** The same path's levels and nodes: a nonce step and two per level, with a margin. */
const pathSteps = (members: number): ots.Room => { const n = 4 + 2 * Math.ceil(Math.log2(Math.max(2, members))); return { depth: n, nodes: n }; };

export class Registry {
  constructor(private store: Store, private chain: ChainView[], private signer: Signer,
    private config: Config = DEFAULT_CONFIG, private fetcher: ots.Fetcher = ots.defaultFetcher,
    anchorChain?: ChainView[]) {
    // Public OpenTimestamps calendars attest only on Bitcoin mainnet, so a
    // registry serving a test network checks its timestamps against mainnet. Without this, a signet or
    // testnet4 registry could never close a batch made by the public calendars.
    this.anchorChain = anchorChain ?? chain;
  }
  private anchorChain: ChainView[];

  // ---------------------------------------------------------------- API

  async service() {
    const public_key = await this.signer.publicKey();
    return { algorithm: 'ML-DSA-65', service_id: serviceId(public_key), public_key, signing: 'aws-kms', head_prefix: 'QPROOF/REGISTRY-HEAD/v1\\n',
      network: this.config.network, anchor_network: this.config.network === 'mainnet' || this.anchorChain !== this.chain ? 'mainnet' : this.config.network, accepts: 'fingerprints only', min_confirmations: this.config.minConfirmations };
  }

  /**
   * Accepts exactly {"digest": <64 lowercase hex>}. Any other field is refused, so a wallet that tries to
   * send a whole receipt gets an error and nothing it sent is stored or logged.
   */
  async submit(body: unknown): Promise<{ digest: string; status: string; created: boolean }> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Send {"digest": "<64 hex>"}');
    const keys = Object.keys(body);
    if (keys.length !== 1 || keys[0] !== 'digest') throw new HttpError(400, 'Send only {"digest": "<64 hex>"}; the registry never accepts receipts or proofs');
    const digest = (body as { digest: unknown }).digest;
    if (typeof digest !== 'string' || !DIGEST.test(digest)) throw new HttpError(400, 'Invalid digest');
    const record: FingerprintRecord = { digest, submitted_at: now(), status: 'pending' };
    const created = await this.store.putFingerprint(record);
    const status = created ? 'pending' : ((await this.store.getFingerprint(digest))?.status ?? 'pending');
    return { digest, status, created };
  }

  async status(digest: string) {
    if (!DIGEST.test(digest)) throw new HttpError(400, 'Invalid digest');
    const r = await this.store.getFingerprint(digest);
    if (!r) throw new HttpError(404, 'Unknown fingerprint');
    const out: Record<string, unknown> = { ...this.publicRecord(r) };
    if (r.sequence !== undefined) {
      const head = await this.headFor(r.sequence);
      if (head) {
        const events = await this.store.events(head.head.first_sequence, head.head.last_sequence);
        const leaves = events.map(leafHash);
        const index = r.sequence - head.head.first_sequence;
        out.ledger = { event: events[index], head_height: head.head.height, index, path: inclusionProof(leaves, index) };
      }
    }
    const anchor = await this.anchorFor(digest, r.batch_id, r.ots_path);
    if (anchor) out.anchor = anchor;
    return out;
  }

  async feed(limit: number, before?: string) {
    const page = await this.store.feed(Math.max(1, Math.min(100, limit || 50)), before);
    return { items: page.items.map(r => this.publicRecord(r)), next: page.next };
  }

  async stats() {
    const s = await this.store.stats();
    return { fingerprints: s.fingerprints, recorded: s.recorded, ledger_sequence: s.sequence, head_height: s.head_height };
  }

  async head(height?: number) {
    const s = await this.store.stats();
    const h = height ?? s.head_height;
    if (!Number.isSafeInteger(h) || h < 1) throw new HttpError(404, 'No ledger head yet');
    const head = await this.store.head(h);
    if (!head) throw new HttpError(404, 'Unknown head');
    const events = await this.store.events(head.head.first_sequence, head.head.last_sequence);
    const anchorDigest = Buffer.from(sha256(Buffer.from(head.hash, 'hex'))).toString('hex');
    const anchor = await this.anchorFor(anchorDigest, head.batch_id, head.ots_path);
    return { head: head.head, hash: head.hash, signature: head.signature, events, ...(anchor ? { anchor } : {}) };
  }

  private publicRecord(r: FingerprintRecord) {
    return { digest: r.digest, submitted_at: r.submitted_at, status: r.status, sequence: r.sequence, anchor_height: r.anchor_height };
  }

  private async headFor(sequence: number): Promise<SignedHead | null> {
    const { head_height } = await this.store.stats();
    let lo = 1; let hi = head_height;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const h = await this.store.head(mid);
      if (!h) return null;
      if (sequence < h.head.first_sequence) hi = mid - 1; else if (sequence > h.head.last_sequence) lo = mid + 1; else return h;
    }
    return null;
  }

  /** The registry's OpenTimestamps proof for a fingerprint, or null. */
  private async anchorFor(digest: string, batchId?: string, path?: string) {
    if (!batchId || !path) {
      const r = await this.store.getFingerprint(digest);
      if (!r?.batch_id || !r.ots_path) return null;
      batchId = r.batch_id; path = r.ots_path;
    }
    const batch = await this.store.batch(batchId);
    if (!batch) return null;
    const root = ots.deserializeTimestamp(unb64(batch.timestamp), Buffer.from(batch.root_msg, 'hex'));
    const leaf = ots.leafTimestamp(Buffer.from(digest, 'hex'), ots.deserializeOps(unb64(path)), root);
    return { type: 'opentimestamps' as const, digest, proof: b64(ots.serializeDetached(Buffer.from(digest, 'hex'), leaf)),
      ...(batch.bitcoin_block_height ? { bitcoin_block_height: batch.bitcoin_block_height } : {}) };
  }

  // ---------------------------------------------------------------- worker

  /** One scheduled cycle. Each step is independent so a failing provider only delays its own step. */
  async cycle(log: (msg: string, extra?: object) => void = () => {}) {
    const report: Record<string, number | string> = {};
    const step = async (name: string, fn: () => Promise<number>) => {
      try { report[name] = await fn(); } catch (e) { report[name] = 'error'; log('step failed', { step: name, error: String((e as Error).message) }); }
    };
    await step('recorded', () => this.recordPending());
    await step('sealed', () => this.seal());
    await step('stamped', () => this.stampNew());
    await step('anchored', () => this.upgradeBatches());
    return report;
  }

  private async tip(): Promise<number> {
    const tips = await Promise.all(this.anchorChain.map(v => v.tipHeight()));
    return Math.min(...tips); // the more conservative view
  }

  /**
   * Appends one ledger event. Crash-safe for the single worker: if a previous run wrote an event but died before
   * moving the counter, the counter is repaired first, and an identical orphaned event is reused, not duplicated.
   */
  private async append(event: Omit<LedgerEvent, 'sequence'>): Promise<number> {
    let { sequence } = await this.store.stats();
    for (;;) {
      const [orphan] = await this.store.events(sequence + 1, sequence + 1);
      if (!orphan) break;
      sequence++;
      await this.store.setStats({ sequence });
      if (orphan.kind === event.kind && orphan.digest === event.digest) return sequence;
    }
    const next = sequence + 1;
    await this.store.appendEvent({ ...event, sequence: next } as LedgerEvent);
    await this.store.setStats({ sequence: next });
    return next;
  }

  /**
   * Records each pending fingerprint in the ledger. The worker signs only what it can state truthfully without
   * seeing any proof: this fingerprint was received by this registry at this time. The format is re-checked
   * here, never taken on trust from the intake row.
   */
  async recordPending(): Promise<number> {
    let n = 0;
    for (const r of await this.store.byStatus('pending', 500)) {
      if (!DIGEST.test(r.digest)) continue;
      const sequence = await this.append({ kind: 'record', digest: r.digest, received_at: r.submitted_at });
      await this.store.updateFingerprint(r.digest, { status: 'recorded', sequence });
      await this.store.bumpStats({ recorded: 1 });
      n++;
    }
    return n;
  }

  async seal(): Promise<number> {
    let sealed = 0;
    for (;;) {
      const stats = await this.store.stats();
      // Repair the counter if a previous run stored a head but died before recording its height.
      if (await this.store.head(stats.head_height + 1)) { await this.store.setStats({ head_height: stats.head_height + 1 }); continue; }
      const previous = stats.head_height ? await this.store.head(stats.head_height) : null;
      const first = previous ? previous.head.last_sequence + 1 : 1;
      if (first > stats.sequence) return sealed;
      const last = Math.min(stats.sequence, first + this.config.maxEventsPerHead - 1);
      const events = await this.store.events(first, last);
      if (events.length !== last - first + 1) throw new Error('Ledger has a gap');
      const public_key = await this.signer.publicKey();
      const head: SignedHead['head'] = { format: 'qproof-registry-head-v1', service_id: serviceId(public_key),
        height: stats.head_height + 1, previous_hash: previous?.hash ?? null, first_sequence: first, last_sequence: last,
        event_count: events.length, merkle_root: merkleRoot(events.map(leafHash)), sealed_at: now() };
      const hash = Buffer.from(sha384(Buffer.from(canonical(head), 'utf8'))).toString('hex');
      const signature = await this.signer.sign(headMessage(head));
      await this.store.putHead({ head, hash, signature });
      await this.store.setStats({ head_height: head.height });
      sealed++;
    }
  }

  /** Anchors every recorded fingerprint and sealed head that has no batch yet, in one aggregated submission. */
  async stampNew(): Promise<number> {
    const receipts = await this.store.unbatched(500); // fingerprints not yet anchored, however many are
    const stats = await this.store.stats();
    const heads: SignedHead[] = [];
    for (let h = stats.head_height; h >= 1 && heads.length < 50; h--) {
      const head = await this.store.head(h);
      if (!head || head.batch_id) break;
      heads.push(head);
    }
    if (!receipts.length && !heads.length) return 0;
    const digests = [...receipts.map(r => Buffer.from(r.digest, 'hex')),
      ...heads.map(h => Buffer.from(sha256(Buffer.from(h.hash, 'hex'))))];
    const { leaves, root } = ots.aggregate(digests);
    // Each member's proof is the root's plus its Merkle path, so the root keeps room for the path.
    const answered = await ots.stamp(root, this.config.calendars, this.fetcher, ots.MAX_PROOF_BYTES - pathRoom(digests.length + 50), pathSteps(digests.length + 50)); // at least the room upgrades keep (they count receipts only)
    if (answered < 2) throw new Error(`Only ${answered} calendars answered`);
    const batch: OtsBatch = { id: Buffer.from(randomBytes(12)).toString('hex'), created_at: now(), root_msg: ots.hex(root.msg),
      timestamp: b64(ots.serializeTimestamp(root)), calendars_answered: answered, open: true, members: receipts.map(r => r.digest) };
    await this.store.putBatch(batch);
    const paths = leaves.map(leaf => b64(ots.serializeOps(ots.pathTo(leaf, root))));
    for (const [i, r] of receipts.entries()) await this.store.updateFingerprint(r.digest, { batch_id: batch.id, ots_path: paths[i] });
    for (const [i, h] of heads.entries()) await this.store.updateHead(h.head.height, { batch_id: batch.id, ots_path: paths[receipts.length + i] });
    return digests.length;
  }

  /** Upgrades open batches from their calendars and closes those whose Bitcoin attestation checks out. */
  async upgradeBatches(): Promise<number> {
    let anchored = 0;
    const tip = await this.tip();
    for (const batch of await this.store.openBatches(50)) {
      const root = ots.deserializeTimestamp(unb64(batch.timestamp), Buffer.from(batch.root_msg, 'hex'));
      await ots.upgrade(root, this.config.calendars, this.fetcher, ots.MAX_PROOF_BYTES - pathRoom((batch.members?.length ?? 0) + 50), pathSteps((batch.members?.length ?? 0) + 50));
      const height = await this.verifiedHeight(root, tip);
      const updated: OtsBatch = { ...batch, timestamp: b64(ots.serializeTimestamp(root)) };
      if (height !== null) { updated.bitcoin_block_height = height; updated.open = false; anchored++; }
      await this.store.putBatch(updated);
      if (height !== null) for (const d of batch.members ?? []) await this.store.updateFingerprint(d, { anchor_height: height }).catch(() => undefined);
    }
    return anchored;
  }

  /** Lowest Bitcoin attestation whose message equals that block's Merkle root, with enough confirmations. */
  async verifiedHeight(root: ots.Timestamp, tip: number): Promise<number | null> {
    const candidates = ots.attestations(root).filter(a => a.attestation.kind === 'bitcoin')
      .sort((a, b) => (a.attestation as any).height - (b.attestation as any).height);
    for (const { msg, attestation } of candidates) {
      const height = (attestation as { height: number }).height;
      if (tip - height + 1 < this.config.minConfirmations || msg.length !== 32) continue;
      try {
        const hash = await agree(this.anchorChain, v => v.blockHash(height));
        const merkle = await agree(this.anchorChain, v => v.merkleRoot(hash));
        if (Buffer.from(msg).reverse().toString('hex') === merkle) return height;
      } catch { /* try the next attestation */ }
    }
    return null;
  }
}
