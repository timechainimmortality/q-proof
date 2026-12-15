# QPA-08: fingerprint registry, ledger inclusion and evidence availability

**Status: PASS. Four pinned upstream controls, 56 core tests, 26 cloud tests, both TypeScript checks, local deployment-asset builds, source parity and ten Lean declarations passed.** Baseline `a87198d203ce30a7cd6c1361e1fa200554266688`. This branch concerns the upstream Q-Proof registry only. All cryptographic fixtures use public synthetic entropy; no live registry, wallet, funds or KMS requests.

## Findings and changes

The current cloud producer accepts exactly a fingerprint and creates a record event with sequence, digest and received_at. It seals 1–256 events per signed head with a positive height, previous head hash (null at genesis), contiguous sequence interval, Merkle root and time label. The core verified the pinned ML-DSA-65 signature, but accepted some signed objects outside this producer schema. Its independently exported inclusion verifier also assumed a bounded head and a well-formed path from its caller. These are admission-contract discrepancies, not a demonstrated unauthorized standing result.

The proposed patch validates the current ledger-v1 head and record schema, positive safe integer coordinates, genesis linkage, fixed-width hashes, bounded time labels and at most eight Merkle siblings. Time labels remain signed assertions of the registry. A signature cannot authenticate wall-clock truth. verifyRecord consistently returns false on malformed data. The app's live fingerprint-status verifier now calls the same core verifyRecord routine as the research tests, after the app's existing configured-pin or first-use key check, and validates the requested head height before issuing the request. The old app registry-verify module and its cloud vendor copy remain for legacy fixture compatibility; the actual live call was changed. The mobile core source and manifest are synchronized. Current well-formed wire bytes and the signature domain are unchanged. Historical nonconforming signed records, if any exist, would be rejected by the stricter admission rule.

A small optional verifyHeadSuccessor helper checks both signatures under the same independent pin, adjacent height, contiguous sequence intervals and the previous head hash. This is a local transition check; callers must explicitly retain and compare heads. The patch does not introduce a global witness, gossip service, persistent head-pin store, or new standing requirement.

## Exact trust and availability boundary

A valid inclusion proves that the registry signed a head committing to the record, conditional on signature and hash security. It does not establish that the record existed at its claimed received_at, that all records were included, or that everyone saw the same ledger. Two valid differently committed heads at the same height are conflicting signed observations when both are retained. A locally valid successor can extend either branch. No verifier that sees only one branch can infer the other does not exist.

The formal observation model expresses this limit directly: when worlds with the same visible list but different withheld records are allowed, no deterministic function of that list can decide completeness correctly in every world. A separately trusted cutoff and appropriate historical chain evidence remain the Q-Proof standing premise. A retained full receipt and its valid timestamp can be verified without the registry; a registry signature is not a substitute for timestamp evidence. The synthetic offline test exercises these properties using real receipts, real signatures and fake header observations.

## Independent verification design

- Native Node/OpenSSL SHA-384 oracle with a recursive split at the largest power of two strictly below the tree width. Compare every position in all 256 admitted widths (32,896 leaves and inclusion checks), and targeted altered digest, index, sibling direction/hash and path length controls. The oracle's tree construction is independent of the core's iterative promotion algorithm.
- Real ML-DSA-65 signatures over independently serialized heads, seven valid signed records, malformed-but-validly-signed shape controls, and an out-of-bound tree control. CI temporarily restores the original Git-blob-pinned registry source to reproduce baseline acceptance, then restores the candidate and runs the full suite.
- Local fork and continuity controls; two independently valid signed heads at the same height can be seen together. The helper checks an observed successor and refuses a different parent, skipped interval/height, wrong pin and bad signature.
- Actual upstream receipt, anchor and standing verification without any registry source. Full core and cloud tests exercise current producer/verifier interoperability and fingerprint-only intake.
- Ten kernel-checked Lean declarations covering bounded abstract proof steps, width reduction, leaf/node tags, sequence intervals, conditional parent binding and the local observation impossibility result. This is not a SHA-384 collision-resistance proof, a signature proof, or a complete TypeScript refinement.

## Maintainer recommendations

1. Distinguish a fixed independently authenticated pin from trust on first use. The mobile app supports both; the current explorer has a configured pin. Registry service metadata, including network, is a separate assertion. The ledger head schema does not sign a network field; document per-network key separation and do not assume the same key's head identifies a network.
2. Label signed registry record times and Bitcoin-verified timestamp heights separately. Keep the full receipt and its upgraded proof in local backup independent of helper availability. Persisting a local signed-head checkpoint is useful for detecting rollback or incompatible successors; it cannot rule out unobserved forks. Specify behavior for missing intermediate heads and signer rotation before shipping a checkpoint policy.
3. The fingerprint-only request body reduces key disclosure; it is not a network anonymity guarantee. Submission time, IP/transport metadata, polling and later voluntarily shared proof data can link activity. Salting relies on secret-seed protection and PRF assumptions. The server's store-level tests are not an audit of hosted infrastructure logs or traffic retention.
4. Review crash recovery and concurrent worker semantics separately. The cloud producer assumes a single worker in its append/counter-repair logic. DynamoDB/KMS deployment behavior and privacy logging require independent infrastructure review; no such access was used here.

## Reproduce

```sh
(cd cloud && npm ci --ignore-scripts)
(cd core && npm ci --ignore-scripts && npm test && npm run typecheck)
(cd cloud && npm run build)
(cd explorer && npm run build)
(cd cloud && npm test && npm run typecheck)
lean core/formal/Registry.lean
```

The workflow checks core source/manifest parity, pinned upstream baseline controls, the candidate core and cloud suites, and checksum-pinned Lean 4.19.0. The Lambda and explorer assets were rebuilt in CI; no deployment or generated release artifact was committed. App-specific Jest, native transport/storage and mobile bundle qualification remain open. This is a draft on the contributor fork, without upstream notification, merge or deployment.

## Executed evidence

The first [push run 49309330734](https://github.com/patrickdugan/q-proof/actions/runs/49309330734) passed the baseline controls, the complete 56-test core suite, core typecheck, mirror checks and all ten Lean declarations. The cloud registry's 20 tests passed, while the existing CDK stack test could not locate the unbuilt Lambda asset. The workflow was corrected to build the Lambda and explorer assets locally before stack assertions. No AWS deployment was performed.

The independently inspected [push run 49309605237](https://github.com/patrickdugan/q-proof/actions/runs/49309605237), job 151723286859, passed at commit `c10ecf8704520b9abc6c260559f91ef207da365a`: 4/4 baseline controls, 56/56 core tests, 26/26 cloud tests including CDK assertions, both TypeScript checks, asset builds, and source/hash parity, with zero skips. The independent recursive SHA-384 oracle matched 32,896 leaf hashes and 32,896 inclusions across all 256 supported tree widths; 4,587 targeted negative controls passed. Seven malformed signed head shapes, two malformed signed event shapes and one oversized standalone inclusion accepted by the baseline are refused by the candidate. Seven well-formed signed records pass. Eight adjacent-head checks pass; two distinct signed heads at one height remain individually verifiable, as intended for the local consistency boundary. The offline evidence test passes with real signatures and synthetic chain observations. All ten Lean 4.19.0 declarations compile: three have no axiom dependencies, one uses only `propext`, and six use `propext` and `Quot.sound`; no `sorryAx`. These are bounded implementation tests and abstract formal contracts; they are not a live registry, KMS, mobile device or global consistency certification.
