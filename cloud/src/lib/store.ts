/**
 * Persistence for the fingerprint registry. `MemoryStore` backs the tests; `DynamoStore` is the AWS implementation
 * over one DynamoDB table (pk/sk, GSI1 for work queues, GSI2 for the public feed).
 *
 * The registry stores fingerprints (SHA-256 digests) and its own ledger, heads and timestamp batches. It never
 * stores a receipt, a custody proof, an address, a Bitcoin public key, a shadow key or a signature: it is never
 * sent them.
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';

export type FingerprintStatus = 'pending' | 'recorded';

/** All the registry keeps about a fingerprint: the 32 bytes, when it arrived, and where it is in the ledger. */
export interface FingerprintRecord {
  digest: string;
  submitted_at: string;
  status: FingerprintStatus;
  sequence?: number; // ledger sequence of the record event
  batch_id?: string; // OpenTimestamps batch
  ots_path?: string; // base64 of the serialized ops from the digest to the batch root
  anchor_height?: number; // Bitcoin block of the verified OpenTimestamps attestation
}

export interface LedgerEvent {
  kind: 'record';
  sequence: number;
  digest: string;
  received_at: string;
}

export interface SignedHead {
  head: {
    format: 'qproof-registry-head-v1';
    service_id: string;
    height: number;
    previous_hash: string | null;
    first_sequence: number;
    last_sequence: number;
    event_count: number;
    merkle_root: string;
    sealed_at: string;
  };
  hash: string;
  signature: string;
  batch_id?: string;
  ots_path?: string;
}

export interface OtsBatch {
  id: string;
  created_at: string;
  root_msg: string; // hex
  timestamp: string; // base64 of the serialized timestamp from the root
  calendars_answered: number;
  bitcoin_block_height?: number; // set once an attestation is verified against a block header with 6 confs
  open: boolean;
  members?: string[]; // fingerprints in this batch
}

export interface Stats { fingerprints: number; recorded: number; sequence: number; head_height: number }

export interface Store {
  putFingerprint(r: FingerprintRecord): Promise<boolean>; // false if already present
  getFingerprint(digest: string): Promise<FingerprintRecord | null>;
  updateFingerprint(digest: string, patch: Partial<FingerprintRecord>): Promise<void>;
  byStatus(status: FingerprintStatus, limit: number, newestFirst?: boolean): Promise<FingerprintRecord[]>;
  /** Recorded fingerprints not yet in an anchoring batch, newest first, however many are already batched. */
  unbatched(limit: number): Promise<FingerprintRecord[]>;
  feed(limit: number, before?: string): Promise<{ items: FingerprintRecord[]; next?: string }>;
  appendEvent(e: LedgerEvent): Promise<void>;
  events(from: number, to: number): Promise<LedgerEvent[]>;
  putHead(h: SignedHead): Promise<void>;
  updateHead(height: number, patch: Partial<SignedHead>): Promise<void>;
  head(height: number): Promise<SignedHead | null>;
  putBatch(b: OtsBatch): Promise<void>;
  batch(id: string): Promise<OtsBatch | null>;
  openBatches(limit: number): Promise<OtsBatch[]>;
  stats(): Promise<Stats>;
  bumpStats(delta: Partial<Stats>): Promise<void>;
  setStats(values: Partial<Stats>): Promise<void>;
}

const feedKey = (r: FingerprintRecord) => r.submitted_at + '#' + r.digest;
const EMPTY_STATS: Stats = { fingerprints: 0, recorded: 0, sequence: 0, head_height: 0 };

export class MemoryStore implements Store {
  fingerprints = new Map<string, FingerprintRecord>();
  eventList = new Map<number, LedgerEvent>();
  heads = new Map<number, SignedHead>();
  batches = new Map<string, OtsBatch>();
  counters: Stats = { ...EMPTY_STATS };

  async putFingerprint(r: FingerprintRecord) {
    if (this.fingerprints.has(r.digest)) return false;
    this.fingerprints.set(r.digest, { ...r });
    this.counters.fingerprints++;
    return true;
  }
  async getFingerprint(d: string) { const r = this.fingerprints.get(d); return r ? { ...r } : null; }
  async updateFingerprint(d: string, patch: Partial<FingerprintRecord>) {
    const r = this.fingerprints.get(d); if (!r) throw new Error('No such fingerprint');
    this.fingerprints.set(d, { ...r, ...patch });
  }
  async byStatus(status: FingerprintStatus, limit: number, newestFirst = false) {
    const sorted = [...this.fingerprints.values()].filter(r => r.status === status).sort((a, b) => a.submitted_at.localeCompare(b.submitted_at));
    return (newestFirst ? sorted.reverse() : sorted).slice(0, limit).map(r => ({ ...r }));
  }
  async unbatched(limit: number) {
    return [...this.fingerprints.values()].filter(r => r.status === 'recorded' && !r.batch_id)
      .sort((a, b) => b.submitted_at.localeCompare(a.submitted_at)).slice(0, limit).map(r => ({ ...r }));
  }
  async feed(limit: number, before?: string) {
    const all = [...this.fingerprints.values()].sort((a, b) => feedKey(b).localeCompare(feedKey(a))).filter(r => !before || feedKey(r) < before);
    const items = all.slice(0, limit).map(r => ({ ...r }));
    return { items, next: all.length > limit ? feedKey(items[items.length - 1]) : undefined };
  }
  async appendEvent(e: LedgerEvent) {
    if (this.eventList.has(e.sequence)) throw new Error('Sequence already used');
    this.eventList.set(e.sequence, { ...e });
  }
  async events(from: number, to: number) {
    const out: LedgerEvent[] = [];
    for (let s = from; s <= to; s++) { const e = this.eventList.get(s); if (e) out.push({ ...e }); }
    return out;
  }
  async putHead(h: SignedHead) { if (this.heads.has(h.head.height)) throw new Error('Height already sealed'); this.heads.set(h.head.height, structuredClone(h)); }
  async updateHead(height: number, patch: Partial<SignedHead>) { const h = this.heads.get(height); if (!h) throw new Error('No head'); this.heads.set(height, { ...h, ...patch }); }
  async head(height: number) { const h = this.heads.get(height); return h ? structuredClone(h) : null; }
  async putBatch(b: OtsBatch) { this.batches.set(b.id, { ...b }); }
  async batch(id: string) { const b = this.batches.get(id); return b ? { ...b } : null; }
  async openBatches(limit: number) { return [...this.batches.values()].filter(b => b.open).slice(0, limit).map(b => ({ ...b })); }
  async stats() { return { ...this.counters }; }
  async bumpStats(d: Partial<Stats>) { for (const [k, v] of Object.entries(d)) (this.counters as any)[k] += v; }
  async setStats(v: Partial<Stats>) { Object.assign(this.counters, v); }
}

const pad = (n: number) => String(n).padStart(12, '0');
const STRIP = ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'gsi2pk', 'gsi2sk'];
const clean = <T>(item: Record<string, unknown> | undefined): T | null => {
  if (!item) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(item)) if (!STRIP.includes(k)) out[k] = v;
  return out as T;
};

export class DynamoStore implements Store {
  private db: DynamoDBDocumentClient;
  constructor(private table: string, client = new DynamoDBClient({})) {
    this.db = DynamoDBDocumentClient.from(client, { marshallOptions: { removeUndefinedValues: true } });
  }
  private item(r: FingerprintRecord) {
    return { pk: 'F#' + r.digest, sk: 'F', gsi1pk: 'S#' + (r.status === 'recorded' && r.batch_id ? 'batched' : r.status), gsi1sk: r.submitted_at, gsi2pk: 'FEED', gsi2sk: feedKey(r), ...r };
  }
  async putFingerprint(r: FingerprintRecord) {
    try {
      await this.db.send(new TransactWriteCommand({ TransactItems: [
        { Put: { TableName: this.table, Item: this.item(r), ConditionExpression: 'attribute_not_exists(pk)' } },
        { Update: { TableName: this.table, Key: { pk: 'C', sk: 'stats' }, UpdateExpression: 'ADD fingerprints :one',
          ExpressionAttributeValues: { ':one': 1 } } },
      ] }));
      return true;
    } catch (e: any) {
      if (e?.name === 'TransactionCanceledException' && e.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed') return false;
      throw e;
    }
  }
  async getFingerprint(d: string) {
    const res = await this.db.send(new GetCommand({ TableName: this.table, Key: { pk: 'F#' + d, sk: 'F' }, ConsistentRead: true }));
    return clean<FingerprintRecord>(res.Item);
  }
  async updateFingerprint(d: string, patch: Partial<FingerprintRecord>) {
    const current = await this.getFingerprint(d);
    if (!current) throw new Error('No such fingerprint');
    await this.db.send(new PutCommand({ TableName: this.table, Item: this.item({ ...current, ...patch }),
      ConditionExpression: 'attribute_exists(pk)' }));
  }
  async byStatus(status: FingerprintStatus, limit: number, newestFirst = false) {
    const res = await this.db.send(new QueryCommand({ TableName: this.table, IndexName: 'gsi1', ScanIndexForward: !newestFirst,
      KeyConditionExpression: 'gsi1pk = :p', ExpressionAttributeValues: { ':p': 'S#' + status }, Limit: limit }));
    return (res.Items ?? []).map(i => clean<FingerprintRecord>(i)!);
  }
  async unbatched(limit: number) {
    // Batched fingerprints are indexed under S#batched, so S#recorded holds only those still to anchor. Rows batched
    // before that index existed are re-put as they are met, which moves them out of S#recorded for good.
    const out: FingerprintRecord[] = [];
    let start: Record<string, unknown> | undefined;
    for (let page = 0; page < 20 && out.length < limit; page++) {
      const res = await this.db.send(new QueryCommand({ TableName: this.table, IndexName: 'gsi1', ScanIndexForward: false,
        KeyConditionExpression: 'gsi1pk = :p', ExpressionAttributeValues: { ':p': 'S#recorded' }, Limit: limit, ExclusiveStartKey: start }));
      for (const i of res.Items ?? []) {
        const r = clean<FingerprintRecord>(i)!;
        if (r.batch_id) await this.db.send(new PutCommand({ TableName: this.table, Item: this.item(r) }));
        else if (out.length < limit) out.push(r);
      }
      start = res.LastEvaluatedKey;
      if (!start) break;
    }
    return out;
  }
  async feed(limit: number, before?: string) {
    const res = await this.db.send(new QueryCommand({ TableName: this.table, IndexName: 'gsi2', ScanIndexForward: false, Limit: limit,
      KeyConditionExpression: before ? 'gsi2pk = :p AND gsi2sk < :b' : 'gsi2pk = :p',
      ExpressionAttributeValues: before ? { ':p': 'FEED', ':b': before } : { ':p': 'FEED' } }));
    const items = (res.Items ?? []).map(i => clean<FingerprintRecord>(i)!);
    return { items, next: res.LastEvaluatedKey ? String(res.LastEvaluatedKey.gsi2sk) : undefined };
  }
  async appendEvent(e: LedgerEvent) {
    await this.db.send(new PutCommand({ TableName: this.table, Item: { pk: 'E', sk: pad(e.sequence), ...e },
      ConditionExpression: 'attribute_not_exists(pk)' }));
  }
  async events(from: number, to: number) {
    const res = await this.db.send(new QueryCommand({ TableName: this.table, ConsistentRead: true,
      KeyConditionExpression: 'pk = :p AND sk BETWEEN :a AND :b', ExpressionAttributeValues: { ':p': 'E', ':a': pad(from), ':b': pad(to) } }));
    return (res.Items ?? []).map(i => clean<LedgerEvent>(i)!);
  }
  async putHead(h: SignedHead) {
    await this.db.send(new PutCommand({ TableName: this.table, Item: { pk: 'H', sk: pad(h.head.height), ...h },
      ConditionExpression: 'attribute_not_exists(pk)' }));
  }
  async updateHead(height: number, patch: Partial<SignedHead>) {
    const h = await this.head(height); if (!h) throw new Error('No head');
    await this.db.send(new PutCommand({ TableName: this.table, Item: { pk: 'H', sk: pad(height), ...h, ...patch } }));
  }
  async head(height: number) {
    const res = await this.db.send(new GetCommand({ TableName: this.table, Key: { pk: 'H', sk: pad(height) }, ConsistentRead: true }));
    return clean<SignedHead>(res.Item);
  }
  async putBatch(b: OtsBatch) {
    await this.db.send(new PutCommand({ TableName: this.table, Item: { pk: 'B#' + b.id, sk: 'B',
      ...(b.open ? { gsi1pk: 'BATCH#open', gsi1sk: b.created_at } : {}), ...b } }));
  }
  async batch(id: string) {
    const res = await this.db.send(new GetCommand({ TableName: this.table, Key: { pk: 'B#' + id, sk: 'B' } }));
    return clean<OtsBatch>(res.Item);
  }
  async openBatches(limit: number) {
    const res = await this.db.send(new QueryCommand({ TableName: this.table, IndexName: 'gsi1', Limit: limit,
      KeyConditionExpression: 'gsi1pk = :p', ExpressionAttributeValues: { ':p': 'BATCH#open' } }));
    return (res.Items ?? []).map(i => clean<OtsBatch>(i)!);
  }
  async stats() {
    const res = await this.db.send(new GetCommand({ TableName: this.table, Key: { pk: 'C', sk: 'stats' }, ConsistentRead: true }));
    return { ...EMPTY_STATS, ...clean<Stats>(res.Item) };
  }
  async bumpStats(d: Partial<Stats>) {
    const entries = Object.entries(d).filter(([, v]) => v);
    if (!entries.length) return;
    await this.db.send(new UpdateCommand({ TableName: this.table, Key: { pk: 'C', sk: 'stats' },
      UpdateExpression: 'ADD ' + entries.map(([k]) => `#${k} :${k}`).join(', '),
      ExpressionAttributeNames: Object.fromEntries(entries.map(([k]) => ['#' + k, k])),
      ExpressionAttributeValues: Object.fromEntries(entries.map(([k, v]) => [':' + k, v])) }));
  }
  async setStats(v: Partial<Stats>) {
    const entries = Object.entries(v);
    if (!entries.length) return;
    await this.db.send(new UpdateCommand({ TableName: this.table, Key: { pk: 'C', sk: 'stats' },
      UpdateExpression: 'SET ' + entries.map(([k]) => `#${k} = :${k}`).join(', '),
      ExpressionAttributeNames: Object.fromEntries(entries.map(([k]) => ['#' + k, k])),
      ExpressionAttributeValues: Object.fromEntries(entries.map(([k, v]) => [':' + k, v])) }));
  }
}
