# QPA-03: canonical encodings and context separation

**Status: independent bounded source replay, native core tests, TypeScript and both Lean declarations PASS.**

Source baseline: upstream commit `a87198d203ce30a7cd6c1361e1fa200554266688`, canonical.ts Git blob `3877e41be72a438df747a78bfcbd2a25d2359caa`. Prior [QPA-02](https://github.com/patrickdugan/q-proof/tree/3fd850c5a7f66b6874c00b098bb1185886d3341f/core/formal) verified 12 Lean declarations in CI. This branch is independent of that branch so that the hardening can be considered separately.

## INV 1: clarify and enforce the admitted JSON domain

The independent replay compares the actual baseline and proposed canonical functions with only TypeScript type syntax removed. It checks ordinary, inert JSON data, member insertion order, semantic round trips and bounded malformed inputs. Distinctness is tested by an independent recursive JSON equality check, not by comparing two invocations of the same encoding function.

| Gate | Result |
|---|---:|
| Valid encoding compatibility comparisons | 2,853 |
| JSON round trips and idempotence | 2,853 |
| Member-order invariance checks | 2,304 |
| Distinct encodings in the test universe | 2,798 |
| Distinct-value collisions | 0 |
| Malformed-input and shape cases | 18 |

Five malformed/shape cases were admitted by the old functions and rejected by the proposed version: sparse arrays with an offsetting extra enumerable member, both directions of unpaired surrogate in object member names, non-plain class objects passed to hasExactKeys, and a nonenumerable expected member paired with an unexpected enumerable member. These are contract discrepancies, mostly involving in-memory objects outside ordinary parsed JSON. A real wallet security effect has not been established.

The narrow changes enforce ordered dense enumerable array indices, validate Unicode in record keys, and check the plain-object and enumerable-key contract of hasExactKeys. Required key lists are assumed distinct (as the current protocol schemas are). The admitted data model assumes inert arrays and plain data records; getters, proxies, mutation during verification, symbol properties and nonenumerable properties are outside the modeled JSON semantics. Do not claim injectivity over arbitrary JavaScript objects.

All tested valid encodings are unchanged. The app's byte-identical core copy and manifest have been updated together. Generated explorer/mobile build artifacts were not rebuilt in this branch; the maintainer should regenerate any shipped bundles as part of release qualification.

## INV 2/3: domain separation

The receipt formats have four distinct context labels for five formats (v1/v2 deliberately alias). The three custody contexts are distinct from the receipt contexts and each other. The registry uses a separate signed-message prefix and ML-DSA API, rather than the same explicit context parameter. Fixed Q-Proof labels are ASCII and within the one-byte FIPS context length bound.

The new native regression covers both SLH-DSA-SHA2-128f and ML-DSA-65, every ordered pair of the seven actual receipt/custody contexts, and the legacy alias's signed format field. These are real signature tests, not a proof of unforgeability. Expected count: 98 matrix checks (14 positive, 84 cross-context negative) and four legacy-format checks. Registry framing, actual receipt/custody authorization, and all algorithm/parser assumptions require separate review.

Context.lean models pure-signature framing as a mode tag, context length, context bytes and message bytes. Two kernel-checked theorems show the abstract framing is injective and distinct contexts have distinct frames. This does not establish cryptographic unforgeability, implementation refinement, or separation of every call site. The model uses natural-number lists; actual one-byte length and byte encoding require the stated constraints.

Suggested specification wording: distinct receipt/custody purposes use distinct contexts; legacy versions can share a context if the signed format is checked. Cross-context acceptance is a forgery under the applicable cryptographic assumptions. Receipt and custody canonical preimages are type-disjoint; digest inequality is conditional on collision resistance, not an unconditional theorem. Registry framing and key roles should be considered explicitly.

## Reproduction and qualification

From a checkout with the pinned baseline in Git history:

```sh
node core/formal/canonical-replay.mjs
lean core/formal/Context.lean
(cd core && npm ci --ignore-scripts && npm test && npm run typecheck)
```

See canonical-results.json for the executed source replay; the separate CI workflow checks the standalone replay, synchronized source/manifest, Lean proof, and full core test/typecheck. The original CI run 49274062915 passed the replay, mirror checks and Lean but failed the legacy v2 compatibility test because its cross-package cloud fixture could not resolve bitcoinjs-lib; the other 55 tests passed. The CI dependency fix installs the pinned cloud lockfile without lifecycle scripts. Push run [49275183151](https://github.com/patrickdugan/q-proof/actions/runs/49275183151) and PR run [49275195604](https://github.com/patrickdugan/q-proof/actions/runs/49275195604) passed at `0aab190d67716e0d5ac6b4e596b39b319b54e93c`. The push log confirms 56/56 tests (including the full ordered context matrix under both algorithms), successful TypeScript typecheck, source replay and mirror checks, and both Lean 4.19.0 declarations with only `propext` in their printed axiom dependencies. No generated explorer/mobile bundles were rebuilt. Synthetic fixtures only. No funds, secrets, wallets or live mainnet operations are involved. This is a draft patch on the contributor fork; no upstream PR or deployment is authorized by it.
