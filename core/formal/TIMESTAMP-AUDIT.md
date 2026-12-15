# QPA-05: independently review timestamp paths, eligibility and historical cutoffs

**Status: PASS. Eight Lean declarations, 57 core tests, 20 rebuilt companion-engine tests, source mirror/hash checks and TypeScript passed.** Baseline: `a87198d203ce30a7cd6c1361e1fa200554266688`. Prior QPA-04's receipt tests and six Lean declarations passed. This branch remains directly based on upstream. All test keys, receipts and chain views are synthetic; no mainnet operations or real coins.

## Findings and changes

### Root-checked pruning

The core's `verifyAnchor` authenticates the message at an eligible height against the header Merkle root, and returns the earliest verified height. The old `prunedProof` chooses the first attestation at that height regardless of its message. Two different messages at one height therefore make height-only selection ambiguous. In the companion engine, `cleanAnchor` checks the pruned path again and discards the timestamp if the selected message was wrong. This is evidence-loss/availability behavior; the recheck prevents the wrong path from being treated as a valid anchor.

The proposed small patch accepts the checked Merkle root as an optional fourth argument to `prunedProof`. Without a root, distinct messages at the same height are refused; equal-message copies remain admissible. The shared iOS/Android engine now passes the locally checked root and retains its existing post-pruning recheck. No change to the detached-proof wire format. Generated app bundles must be rebuilt before a release.

### Observation boundaries

`verifyAnchor` is exported and also called directly. Its eligibility arithmetic previously assumed a finite integral header tip and an admissible confirmation depth. Validate both at the boundary; failure reports unresolved evidence instead of using arithmetic on a malformed observation. The depth interval matches `policyProblem` (1 through 10,000). This is defensive hardening of the interface, not evidence of an attack on production header sources.

### Historical cutoff

The proof that a receipt predates key compromise needs two independent assumptions: the timestamp's binding to the receipt under the adopted hash-security assumptions, and a stable historical chain prefix through the cutoff. A block height alone is not an immutable block identity; a later replacement block may have the same height. The formal cutoff result explicitly assumes every eligible cutoff-prefix block was mined no later than compromise. Rechecking against the current selected root invalidates an orphaned anchor whose root changed, but a height-only cutoff does not establish the historical mining premise. Consider a persisted checkpoint/block-hash commitment for declared Q-Day and a documented fail-closed procedure when that prefix is no longer selected.

The proof-evaluation contract is conditional on a consistent chain view. A caller whose tip and per-height roots come from different views needs snapshot semantics or a revalidation gate. A full header-consensus differential and reorg handling audit belong to the next chain-focused campaign. This branch models fixed views and a root-change replay, not actual Bitcoin reorganizations.

### Further specification notes

* The allowed operation path may contain zero hashing steps. State the binding argument over the entire accepted proof and its fixed target, including the case of a direct digest/root match. Hash security is computational and conditional; no literal injectivity of SHA-256 is claimed.
* `readTree` charges a node for each message-tree node; individual sibling attestations are bounded by the serialized byte limit rather than each consuming a node credit. Describe the resource bound in these terms. Canonical varuint encodings and cross-implementation OpenTimestamps parsing remain separate compatibility questions.
* A pruned proof retains a selected valid path. Other verified or unchecked observations and pending upgrade paths are not preserved by this transformation. Retain the original privately where later conflict or reorg analysis needs it.

## Independent native verification

The new tests construct detached OpenTimestamps bytes with a separate writer and evaluate branches with Node/OpenSSL SHA-256. They check the actual TypeScript parser, path evaluator and pruning code. Executed counts from the successful push CI:

| Check | Cases |
|---|---:|
| Independently encoded branching trees | 128 |
| Parsed leaves and native path comparisons | 640 |
| Root-specific pruning round trips | 640 |
| Exhaustive fixed-view eligibility/unknown oracle | 4,500 |
| Malformed/truncated proofs | 80 truncated prefixes plus 13 other boundaries |
| Invalid tip and depth cases | 11 |
| Same-height duplicate branch ordering | Both orders |
| Changed/missing header roots | Tested in synthetic fixed views |

The engine integration extends the existing end-to-end signet-format fixture in a bare JavaScript VM, rebuilding the iOS/Android bundle and verifying that resending a receipt preserves the checked timestamp for both branch orders. The fixture uses fake headers; it is a native JavaScript integration test, not a live Bitcoin network or device test.

## Formal scope

`Timestamp.lean` contains eight kernel-checked theorems: composition of abstract path evaluation, exclusion of future or insufficiently confirmed observations, uniqueness of the earliest height, eligibility after pruning the selected observation, exclusion under a mismatched root, rejection of an orphaned root under a changed view, and the conditional historical cutoff theorem. SHA-256 is an abstract function parameter. The last theorem takes the temporal-binding and historical-prefix assumptions explicitly. These are contract lemmas; parser refinement, actual hash hardness, byte encoding and Bitcoin consensus validation remain outside their proofs.

## Reproduce

```sh
(cd cloud && npm ci --ignore-scripts)
(cd core && npm ci --ignore-scripts && npm test && npm run typecheck)
(cd companion && npm ci --ignore-scripts)
(cd companion-ios/engine && npm ci --ignore-scripts && npm run build)
(cd core && node --import tsx --test ../companion-ios/engine/test/engine.test.ts)
lean core/formal/Timestamp.lean
```

CI checks the synchronized app source and manifest, runs the suites and rebuilds the engine in a disposable checkout. Generated bundle changes are not committed in this research PR. The independently inspected [push run 49287426549](https://github.com/patrickdugan/q-proof/actions/runs/49287426549), job 151645711677, passed at `e59e5f8e8d6262c03eb395c9959994c1e808af3a`. All eight Lean declarations compiled under 4.19.0; four have no axiom dependencies, two report `propext`, and two report `propext` and `Quot.sound`; no `sorryAx`. The core suite passed 57/57, including all 4,500 eligibility comparisons (1,788 positive and 2,544 with unresolved earlier evidence, possibly overlapping), 640 path/pruning comparisons and malformed-proof checks. All 20 rebuilt companion-engine tests and TypeScript checks passed. Source mirror and SHA-256 manifest checks passed. No upstream notification, merge or deployment is implied.
