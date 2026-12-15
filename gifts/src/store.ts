/**
 * The gift record, kept in one JSON file (mode 0600), written atomically.
 *
 * A custody proof carries the donor's Bitcoin public keys, so it stays on this server only: it is never
 * emailed, logged or sent to BTCPay. Only its verdict goes into BTCPay's invoice metadata.
 */
import { mkdirSync, readFileSync, renameSync, existsSync, chmodSync, openSync, writeSync, fsyncSync, closeSync } from 'node:fs';
import { dirname } from 'node:path';

export type QState =
  | 'none'          // no proof offered (most gifts)
  | 'waiting'       // proof received; transaction not yet deep enough to judge
  | 'standing'      // Q-Proof value with standing reached the gift's output
  | 'flagged';      // a proof was offered and did not check

export interface Payment { txid: string; vout: number | null; value: string; destination: string }

export interface Gift {
  invoiceId: string;
  createdAt: string;
  email: string | null;
  note: string | null;
  payments: Payment[];
  proof: string | null;          // the custody bundle JSON, as submitted
  proofAt: string | null;
  state: QState;
  verdict: { verdict: string; reason?: string; standing_sats?: number; as_of_height?: number | null } | null;
  notified: boolean;             // the recipient has had the notice for the final state
  checkedAt: string | null;
  proofAttempts?: number;        // proofs submitted for this gift (capped)
  flaggedNotified?: boolean;     // the recipient has had a "flagged" notice for this gift (sent once only)
  /** The shadow key id offered to this gift's donor (from the recipient's key list), or null. Absent on gifts made
   *  before key lists: those use the single configured key. */
  keyId?: string | null;
  /** the recipient has been told this gift could not be checked for a long time because of this server's own data sources. */
  infraNotified?: boolean;
}

export class Store {
  // A Map, so ids such as "__proto__" or "constructor" are only ever ordinary keys.
  private gifts = new Map<string, Gift>();
  /** The next unused position in the recipient's key list. It only grows, so no key is ever offered twice. */
  private nextKey = 0;
  constructor(private file: string) {
    if (!existsSync(file)) return;
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    // Current format { gifts, nextKey }; the first format was the gifts map alone.
    const gifts: Record<string, Gift> = raw && typeof raw === 'object' && 'gifts' in raw && 'nextKey' in raw ? raw.gifts : raw;
    if (raw && typeof raw.nextKey === 'number') this.nextKey = raw.nextKey;
    for (const g of Object.values(gifts)) this.gifts.set(g.invoiceId, g);
    this.nextKey = Math.max(this.nextKey, this.readCounter());
  }
  /** The key counter is also kept in its own small file beside the data file, and the larger of the two wins, so
   *  restoring an older copy of the data file cannot make a key be offered twice. */
  private counterFile() { return this.file + '.next-key'; }
  private readCounter(): number {
    try { const n = Number(readFileSync(this.counterFile(), 'utf8').trim()); return Number.isSafeInteger(n) && n > 0 ? n : 0; } catch { return 0; }
  }
  private writeCounter() {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = this.counterFile() + '.tmp';
    const fd = openSync(tmp, 'w', 0o600);
    try { writeSync(fd, String(this.nextKey)); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, this.counterFile());
  }
  /** Raises the counter past keys already given out (for example, ones recorded on stored gifts). */
  ensureNextKeyAtLeast(n: number) { if (n > this.nextKey) { this.nextKey = n; this.save(); } }
  /** Takes the next position in the key list; persisted before it is used. */
  takeKeyIndex(): number { const i = this.nextKey++; this.save(); return i; }
  keysUsed(): number { return this.nextKey; }
  get(id: string): Gift | undefined { return this.gifts.get(id); }
  all(): Gift[] { return [...this.gifts.values()]; }
  put(g: Gift) { this.gifts.set(g.invoiceId, g); this.save(); }
  remove(id: string) { this.gifts.delete(id); this.save(); }
  create(invoiceId: string, email: string | null, note: string | null, keyId?: string | null): Gift {
    const g: Gift = { invoiceId, createdAt: new Date().toISOString(), email, note, payments: [], proof: null, proofAt: null, state: 'none', verdict: null, notified: false, checkedAt: null, ...(keyId !== undefined ? { keyId } : {}) };
    this.put(g);
    return g;
  }
  private save() {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    // Written to a temporary file, flushed to disk, then renamed over the old one: a crash leaves either
    // the old file or the new one, never a torn one.
    const fd = openSync(tmp, 'w', 0o600);
    try { writeSync(fd, JSON.stringify({ gifts: Object.fromEntries(this.gifts), nextKey: this.nextKey })); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, this.file);
    chmodSync(this.file, 0o600);
    this.writeCounter();
    try { const dfd = openSync(dirname(this.file), 'r'); try { fsyncSync(dfd); } finally { closeSync(dfd); } } catch { /* some filesystems refuse directory fsync */ }
  }
}
