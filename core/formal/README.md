# Formal Verification and Security Audit (`core/formal/`)

This directory contains an independent Lean 4 formal verification suite, a machine-checked claim ledger for every invariant and theorem in [`core/CORE.md`](../CORE.md), deterministic replay checkers, and targeted security hardening tests for Q-Proof.

## Scope

- **10 Lean 4 contract models (72 kernel-checked theorems, 0 `sorry`, standard axioms only)** checked under Lean 4.19.0 and Lean 4.35.0 with `-DwarningAsError=true`:
  - `Allocation.lean` (7 theorems) — natural-number fan-out allocation, conservation, capacity, and monotonicity (`INV 13`, `INV 14`).
  - `Standing.lean` (5 theorems) — common-view root uniqueness, cutoff exclusion, earlier/unchecked rival exclusion, and funding cutoff (`INV 11`, `THM 1`, `THM 2`).
  - `Context.lean` (2 theorems) — domain-separated framed preimage injectivity (`INV 2`, `INV 3`).
  - `ReceiptBinding.lean` (6 theorems) — receipt claim, network, and signature binding (`INV 4`, `INV 5`).
  - `Timestamp.lean` (8 theorems) — OpenTimestamps verification depth, root-specific pruning, and historical cutoff (`INV 6`, `INV 7`, `INV 9`, `INV 21`, `THM 1`).
  - `Chain.lean` (8 theorems) — header chainwork, confirmation depth, retarget bounds, and canonical heaviest-chain selection (`INV 8`, `INV 10`, `INV 21`).
  - `Custody.lean` (10 theorems) — custody graph depth/work bounds, conservation, and predecessor budget (`INV 12`–`INV 16`, `THM 3`).
  - `Registry.lean` (10 theorems) — SHA-384 Merkle inclusion, signed head verification, and local successor continuity (`INV 17`–`INV 19`).
  - `Security.lean` (10 theorems) — integrated conditional root standing and positive custody lineage (`INV 11`, `INV 21`, `THM 1`–`THM 3`).
  - `Completeness.lean` (6 theorems) — funding-evidence completeness for honest coins: every coin funded at or below the cutoff, including coins funded before the checkpoint and coins shown only through a confirmed spend, derives an admissible funding bound, and the derived bound never understates the funding height (`INV 24`).
- **Machine-checked `CORE.md` claim ledger (`CLAIM-LEDGER.json`, `verify-ledger.mjs`)**: Maps all 27 specifications (`INV 1`–`INV 24`, `THM 1`–`THM 3`) to source symbols, Lean theorem declarations (18 conditional, 9 bounded), and open verification obligations, and enforces byte-for-byte parity between `core/src/*.ts` and `app/blue_modules/qproof/core/` via `MANIFEST.json`.
- **Targeted core hardening patches** (preserving existing wire formats, algorithms, and Type B/C compatibility):
  - `core/src/standing.ts`: Enforce `policyProblem(policy, headers)`, safe integer `fundingHeight`, bounded default work budget (`policy.maxWork`), and fail-closed `conflicts-unknown` on malformed `candidates.receipts` at the exported `rootStanding` boundary.
  - `core/src/canonical.ts`: Reject unpaired surrogates in object keys, sparse/decorated arrays, non-plain objects, and non-enumerable property substitutions in `canonical` and `hasExactKeys`.
  - `core/src/anchor.ts`, `core/src/ots.ts`, `companion-ios/engine/src/engine.ts`: Validate `minAnchorDepth` and `tipHeight` bounds, enforce root-specific `prunedProof` selection when heights repeat, and bound OTS traversal.
  - `core/src/headers.ts`, `core/src/spv.ts`, `core/src/policy.ts`: Avoid 32-bit signed shift in Merkle branch indexing (`Math.floor(index / 2)`), validate safe-integer `tip`/`depth`, and harden header/policy boundary checks.
  - `core/src/custody.ts`: Enforce `policy.maxDepth` across memoized subtrees and document per-link conservation semantics.
  - `core/src/registry.ts`, `app/blue_modules/qproof/registry.ts`: Harden signed head/event schema checks, add optional `verifyHeadSuccessor` local continuity helper, and verify records via `verifyRecord` in the wallet client.

## Detailed Audit Notes

- [`THEOREM-AUDIT.md`](THEOREM-AUDIT.md) — Integrated claim-by-claim security and theorem audit.
- [`CANONICAL-AUDIT.md`](CANONICAL-AUDIT.md) — Canonical JSON and domain-separation context audit.
- [`RECEIPT-AUDIT.md`](RECEIPT-AUDIT.md) — Receipt format, network separation, and shadow-key binding audit.
- [`TIMESTAMP-AUDIT.md`](TIMESTAMP-AUDIT.md) — OpenTimestamps parser, pruning, and anchor eligibility audit.
- [`CHAIN-AUDIT.md`](CHAIN-AUDIT.md) — Proof-of-work target, retarget, header chain, and SPV audit.
- [`CUSTODY-AUDIT.md`](CUSTODY-AUDIT.md) — Custody graph, allocation, depth/work budget, and equivocation audit.
- [`REGISTRY-AUDIT.md`](REGISTRY-AUDIT.md) — Registry Merkle tree, signed head, and offline-verification boundary audit.

## Explicit Limits

The Lean 4 files prove abstract contract properties with explicit cryptographic, consensus, and evidence-completeness premises. They are not a machine-checked refinement proof of the TypeScript implementation, nor a live-network or mobile-device certification. All tests use synthetic fixtures or an isolated temporary Bitcoin Core regtest instance.

## Reproduce

```sh
# 1. Verify CORE.md claim ledger, Lean theorem inventory, and wallet core mirror parity
node core/formal/verify-ledger.mjs

# 2. Type-check all 10 Lean 4 files with warnings as errors (Lean 4.19.0 or 4.35.0)
for f in core/formal/*.lean; do lean -DwarningAsError=true "$f"; done

# 3. Run deterministic allocation and canonical JSON replays
node core/formal/allocate-replay.mjs
node core/formal/canonical-replay.mjs

# 4. Run core typecheck and test suite (optionally set QPA_BITCOIND and QPA_BITCOIN_CLI for native regtest SPV/reorg)
(cd cloud && npm ci --ignore-scripts)
(cd core && npm ci --ignore-scripts && npm run typecheck && npm test)

# 5. Run companion and shared engine tests
(cd companion && npm ci --ignore-scripts && npm test && npm run typecheck)
(cd core && node --import tsx --test ../companion-ios/engine/test/engine.test.ts)
```
