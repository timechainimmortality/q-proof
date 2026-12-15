/**
 * Bitcoin block headers: the only source of truth about time that the core accepts.
 *
 * Every timestamp check ends here: "the message equals the Merkle root of block h". The answer must come
 * from a header chain the verifier has checked itself, never from a server's say-so.
 *
 * HeaderSource is the interface the rest of the core uses. ValidatedHeaderChain implements it for mainnet
 * from a pinned checkpoint and raw 80-byte headers, checking what a light client checks:
 *
 * INV 8 (header validity). Every header accepted at height h > checkpoint satisfies
 *   (a) its prev-hash field equals the double-SHA-256 of the header at h-1 (the chain links);
 *   (b) its double-SHA-256, read as a little-endian number, is at most the target its bits encode (work);
 *   (c) its bits equal the bits of h-1, except at a multiple of 2016, where they equal Bitcoin's
 *       retarget of the previous period, clamped to a factor of 4 and to the proof-of-work limit.
 *
 * Informal proof. append() checks (a), (b) and (c) for each header before storing it and refuses the
 * whole batch on any failure, so the stored chain only ever holds headers meeting all three. With (c)
 * enforced from a checkpoint the verifier trusts, a forger must redo Bitcoin's actual proof of work at
 * Bitcoin's actual difficulty for every header after the checkpoint, the same cost as rewriting Bitcoin.
 *
 * Choosing the heaviest chain: the core gives callers hashAt, workAbove, clone and truncate.
 * A caller that finds its server's chain differs from its own below the tip finds the fork point, builds the
 * server's branch on a clone, and switches only if that branch carries more work (switchToHeavier). Test networks (testnet4, signet) carry no value; for them TrustedHeaders takes
 * Merkle roots from the configured source as given.
 */
import { Buffer } from 'buffer';
import { bytesEqual, fromHex, sha256, toHex } from './hash';

export interface HeaderSource {
  /**
   * INV 20 (header trust is declared). "validated": headers checked by this code from a pinned
   * checkpoint (ValidatedHeaderChain). "trusted": taken as given from a configured source; accepted only
   * for test networks or where the policy explicitly allows it (assertHeaderTrust).
   */
  readonly kind: 'validated' | 'trusted';
  /** Merkle root of the block at `height` in internal byte order, or null if unknown. */
  merkleRootAt(height: number): Promise<Uint8Array | null>;
  /** Height of the best block known to this source. */
  tipHeight(): Promise<number>;
}

const sha256d = (b: Uint8Array) => sha256(sha256(b));
const u32 = (b: Uint8Array, i: number) => Buffer.from(b).readUInt32LE(i);
const POW_LIMIT = (1n << 224n) - 1n; // mainnet consensus powLimit; compact representation is 0x1d00ffff
const TIMESPAN = 14 * 24 * 60 * 60;
const INTERVAL = 2016;

export function targetFromBits(bits: number): bigint {
  const exponent = bits >>> 24;
  const mantissa = BigInt(bits & 0x007fffff);
  if (bits & 0x00800000) throw new Error('Negative target');
  return exponent <= 3 ? mantissa >> BigInt(8 * (3 - exponent)) : mantissa << BigInt(8 * (exponent - 3));
}

export function bitsFromTarget(target: bigint): number {
  let size = 0;
  for (let t = target; t > 0n; t >>= 8n) size++;
  let compact = size <= 3 ? Number(target << BigInt(8 * (3 - size))) : Number(target >> BigInt(8 * (size - 3)));
  if (compact & 0x00800000) { compact >>>= 8; size++; }
  return (compact | (size << 24)) >>> 0;
}

/** Bitcoin's retarget (pow.cpp CalculateNextWorkRequired), applied at heights that are multiples of 2016. */
export function retargetBits(prevBits: number, firstTime: number, lastTime: number): number {
  const span = Math.min(Math.max(lastTime - firstTime, TIMESPAN / 4), TIMESPAN * 4);
  let target = (targetFromBits(prevBits) * BigInt(span)) / BigInt(TIMESPAN);
  if (target > POW_LIMIT) target = POW_LIMIT;
  return bitsFromTarget(target);
}

interface Stored { hash: Uint8Array; merkle: Uint8Array; time: number; bits: number }

export interface Checkpoint {
  /** A height that is a multiple of 2016. */
  height: number;
  /** The full 80-byte header at that height, hex. Its hash is the pinned block hash. */
  header: string;
}

export class ValidatedHeaderChain implements HeaderSource {
  readonly kind = 'validated' as const;
  private chain: Stored[] = [];
  readonly base: number;

  constructor(checkpoint: Checkpoint, expectedHash: string) {
    if (!Number.isSafeInteger(checkpoint.height) || checkpoint.height < 0 || checkpoint.height % INTERVAL !== 0) throw new Error('Checkpoint must start a difficulty period');
    const h = fromHex(checkpoint.header);
    if (h.length !== 80) throw new Error('Header must be 80 bytes');
    const hash = sha256d(h);
    if (toHex(Uint8Array.from(hash).reverse()) !== expectedHash) throw new Error('Checkpoint header does not match the pinned hash');
    const bits = u32(h, 72);
    const target = targetFromBits(bits);
    if (target <= 0n || target > POW_LIMIT || BigInt('0x' + toHex(Uint8Array.from(hash).reverse())) > target)
      throw new Error('Checkpoint lacks valid mainnet proof of work');
    this.base = checkpoint.height;
    this.chain.push({ hash, merkle: h.subarray(36, 68), time: u32(h, 68), bits });
  }

  get tip(): number { return this.base + this.chain.length - 1; }

  /** Appends headers that follow the current tip, all or none (INV 8). */
  append(headersHex: string[]): void {
    const staged: Stored[] = [];
    const at = (height: number) => (height - this.base < this.chain.length ? this.chain[height - this.base] : staged[height - this.base - this.chain.length]);
    for (const hx of headersHex) {
      const h = fromHex(hx);
      if (h.length !== 80) throw new Error('Header must be 80 bytes');
      const height = this.tip + staged.length + 1;
      const prev = at(height - 1);
      if (!bytesEqual(h.subarray(4, 36), prev.hash)) throw new Error('Header ' + height + ' does not link'); // (a)
      const bits = u32(h, 72);
      const expected = height % INTERVAL === 0 ? retargetBits(prev.bits, at(height - INTERVAL).time, prev.time) : prev.bits;
      if (bits !== expected) throw new Error('Header ' + height + ' has wrong difficulty'); // (c)
      const hash = sha256d(h);
      const target = targetFromBits(bits);
      if (target <= 0n || target > POW_LIMIT || BigInt('0x' + toHex(Uint8Array.from(hash).reverse())) > target) throw new Error('Header ' + height + ' lacks proof of work'); // (b)
      staged.push({ hash, merkle: h.subarray(36, 68), time: u32(h, 68), bits });
    }
    this.chain = this.chain.concat(staged);
  }

  /** Block hash at `height` in display order, or null. */
  hashAt(height: number): string | null {
    const s = this.chain[height - this.base];
    return Number.isSafeInteger(height) && s ? toHex(Uint8Array.from(s.hash).reverse()) : null;
  }

  /** Total proof of work of the headers above `height` (sum of 2^256 / (target + 1)). */
  workAbove(height: number): bigint {
    if (!Number.isSafeInteger(height) || height < this.base || height > this.tip) throw new Error('Work query outside the held chain');
    let w = 0n;
    for (let i = Math.max(height - this.base + 1, 1); i < this.chain.length; i++) w += (1n << 256n) / (targetFromBits(this.chain[i].bits) + 1n);
    return w;
  }

  /** A copy to try a competing branch on without touching this chain. */
  clone(): ValidatedHeaderChain {
    const c = Object.create(ValidatedHeaderChain.prototype) as ValidatedHeaderChain;
    (c as unknown as { base: number }).base = this.base;
    (c as unknown as { chain: Stored[] }).chain = this.chain.slice();
    (c as unknown as { kind: 'validated' }).kind = 'validated'; // a clone is a validated source too
    return c;
  }

  /** Drops every header above `height` (never the checkpoint). */
  truncate(height: number): void {
    if (!Number.isSafeInteger(height) || height < this.base) throw new Error('Cannot truncate below the checkpoint');
    this.chain.length = Math.min(this.chain.length, height - this.base + 1);
  }

  async merkleRootAt(height: number): Promise<Uint8Array | null> {
    const s = this.chain[height - this.base];
    return Number.isSafeInteger(height) && s ? Uint8Array.from(s.merkle) : null;
  }
  async tipHeight(): Promise<number> { return this.tip; }
}

/** For test networks and tests only: Merkle roots taken as given from the configured source. Not for value-bearing use. */
export class TrustedHeaders implements HeaderSource {
  readonly kind = 'trusted' as const;
  constructor(private roots: Map<number, Uint8Array>, private tip: number) {}
  async merkleRootAt(height: number) { return this.roots.get(height) ?? null; }
  async tipHeight() { return this.tip; }
}

/**
 * Reorg handling for callers. A lagging source on the held chain leaves it unchanged.
 * Otherwise search no more than maxDepth blocks below the held tip, and validate the
 * complete offered suffix on a clone. Incomplete or inconsistent offers throw; the
 * caller may retain its old chain but must not mark the failed refresh as successful.
 * Equal work keeps the held chain. These observations are local to the sampled source,
 * not a guarantee of global best-chain discovery.
 */
export async function switchToHeavier(
  chain: ValidatedHeaderChain,
  sourceTip: number,
  sourceHashAt: (height: number) => Promise<string | null>,
  fetch: (start: number, count: number) => Promise<string[]>,
  maxDepth = 144,
): Promise<ValidatedHeaderChain> {
  if (!Number.isSafeInteger(sourceTip) || sourceTip < chain.base ||
      !Number.isSafeInteger(maxDepth) || maxDepth < 0) throw new Error('Invalid source tip or reorg depth');
  const startHeight = Math.min(chain.tip, sourceTip);
  const initial = await sourceHashAt(startHeight);
  if (initial !== null && initial === chain.hashAt(startHeight) && sourceTip <= chain.tip) return chain;
  const floor = Math.max(chain.base, chain.tip - maxDepth);
  let fork = startHeight;
  for (; fork >= floor; fork--) {
    const hash = fork === startHeight ? initial : await sourceHashAt(fork);
    if (hash !== null && hash === chain.hashAt(fork)) break;
  }
  if (fork < floor) throw new Error('No common block with the source within ' + maxDepth + ' blocks');
  const candidate = chain.clone();
  candidate.truncate(fork);
  for (let start = fork + 1; start <= sourceTip; ) {
    const count = Math.min(2016, sourceTip - start + 1);
    const batch = await fetch(start, count);
    if (!Array.isArray(batch) || batch.length === 0 || batch.length > count)
      throw new Error('Incomplete or oversized header batch');
    candidate.append(batch);
    start += batch.length;
  }
  const offeredTip = await sourceHashAt(sourceTip);
  if (candidate.tip !== sourceTip || offeredTip === null || candidate.hashAt(sourceTip) !== offeredTip)
    throw new Error('Offered header tip changed or did not match');
  return candidate.workAbove(fork) > chain.workAbove(fork) ? candidate : chain;
}
