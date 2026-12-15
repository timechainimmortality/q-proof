# QPROOF-TAPROOT-01 verification report

**Result on 14 December 2026** — the [opt-in protocol](TAPROOT-STANDING.md) passed its local qualification campaign. The production entry point, wallet sources, lockfiles, Type B/C formats and algorithms remain unchanged. This is a research contribution for independent review. No live funds, external calendars, production keys or application-specific proof systems were used.

Upstream base `f651f74499a65582e689f4c3905ec2af353762c9`. All Taproot code, tests, fixtures, formal models and verification docs are isolated new files with zero edits to existing upstream files.

## What ran

Windows x64, Node 24.19.0, npm 11.17.0, TypeScript 7.0.2, tsx 4.23.15, Python 3.12.10, OpenSSL 3.5.7 (9 June 2026), Bitcoin Core 31.1 and Lean 4.35.0. See [core output](verification/taproot-checks.txt), [native receipt](verification/taproot-regtest.json) and [SHA-256 manifest](verification/taproot-sha256.txt). Durations are observations on this host.

| Check | Observed |
|---|---|
| Independent Python adjunct and real SLH funding controls | 196/196 and 58/58. JSON agrees with the original receipts except the OpenSSL 3.5.5 → 3.5.7 version string. |
| Strict core typecheck | No diagnostics (`tsc --noEmit`). |
| Final core, OpenSSL enabled | 74/74 (59 upstream + 15 Taproot), 11.99 s. SLH-DSA-SHA2-128f variant 74/74, 47.88 s. Neither run skipped a test. |
| Targeted Taproot run | 15/15, 4.08 s. OpenSSL verified Q-Proof's signature and Q-Proof verified OpenSSL's. Wrong-context signatures failed. |
| Existing core model and simulation | P1–P7 zero violations in 1,262,080 scenarios. Seed 1 had zero invariant failures in 2,000 trials, 785 s. These cover legacy logic. |
| Other regression suites | Companion 12/12, engine 20/20, cloud 26/26, explorer 11/11. Wallet 98/98 suites, 773 passed and 2 skipped. |
| Android startup and key handling | 12/12 JVM tests. No Android SDK on this host. Ran the unchanged Start.kt and StartTest.kt with the original AppError declaration, Kotlin 2.2.0 targeting JVM 17 and JUnit 4.13.2. No device or Android build qualification. |
| Lean | 15 checked theorems with warnings as errors, including a satisfiable 2-of-3 witness. Axiom inspection found only standard Lean foundations. |

The [BIP341 fixture](../core/test/bip341-outputs.json) projects all seven public output cases and every corresponding script path from [bitcoin/bips](https://github.com/bitcoin/bips/blob/master/bip-0341/wallet-test-vectors.json), Git blob `11261b00ba24afb90b62109505d9ca5ddd773b3b`. Only output and path data are included. The suite also compares hashes with bitcoinjs-lib 7.0.5, checks versions c0 and fa, malformed points, parity, lexicographic order, partial siblings, depths 0/6/127/128/129, CompactSize boundaries and the exact byte-parser limit. Standing tests exercise genuine Schnorr and SLH signatures, evidence withholding, replay, duplicate keys, role conflicts, chronology, depth, wrong networks, witness changes and replacement of sampled chain roots.

## Native measurements

The [harness](../core/sim/taproot-regtest.ts) starts a private temporary regtest with the wallet and peer networking disabled. It funds and mines six matched pairs, reconstructs signatures, compares serialized witnesses to mined witnesses, and compares local sizes, weight and vsize with Core. Every funding transaction was 94 stripped bytes plus 68 witness bytes, **162 bytes, 444 WU, 111 vB**. All output scripts remained 34 bytes. Every spend below had 94 stripped bytes. The arrows compare baseline and augmented whole transactions.

| Spend | Total bytes | Witness bytes | WU | vB | Added WU |
|---|---|---|---|---|---|
| Key path over an existing tree | 162 → 162 | 68 → 68 | 444 → 444 | 111 → 111 | 0 |
| Single leaf | 231 → 263 | 137 → 169 | 513 → 545 | 129 → 137 | 32 |
| Depth one | 263 → 295 | 169 → 201 | 545 → 577 | 137 → 145 | 32 |
| Depth one, 2-of-3 | 399 → 431 | 305 → 337 | 681 → 713 | 171 → 179 | 32 |
| Depth six | 423 → 457 | 329 → 363 | 705 → 739 | 177 → 185 | 34 |
| Depth six, different rounding | 425 → 459 | 331 → 365 | 707 → 741 | 177 → 186 | 34 |

The old depth-six control grows from 225 to 257 bytes and its length prefix grows by two bytes. The rounding fixture has two extra NOPs in both scripts. The same script bytes were used within each pair. Core rejected all six negative witnesses via `testmempoolaccept`, including the valid opening of the OP_RETURN leaf, bad parity, truncated control, missing sibling, changed script and invalid signature. Invalidating a real funding block, mining an empty replacement at the same height and restoring the original produced SPV depths **1 → 0 → 1**.

The threshold setup and signed funding record were separately dated at regtest heights 128 and 137. The private calendar mines a separate digest transaction for each, **616 WU each** in this fixture. Both detached proofs evaluated to the active header Merkle roots at six confirmations. These costs and off-chain signatures are separate from the table. Calendar batching would have different costs. Three fresh executions of the final campaign agreed on the native receipt, SHA-256 `6ab1b5adb164458508c86701cd922c005380dae07b61ec68aaf5236ff488a128`.

## Formal scope and residual limits

[TaprootStanding.lean](models/TaprootStanding.lean) models distinct message constructors, fixed local enrollment, quorum and dates. It proves uniqueness across conflicting outpoints or nonces in one view, invariance to book permutation, consent scope and cardinality, single-chain order, failure on absent inputs and conditional authorization. The pre-cutoff authenticity and shadow-signature hypotheses are explicit parameters. Model identifiers abstract the signed bytes and binding hashes. Header and OTS validation, trustworthy role assignment, cryptographic security, the translation to TypeScript and the correctness of the application tree require separate review.

The native experiment uses regtest only for transactions, anchors and SPV. It adds no regtest network to standing. End-to-end recognition uses synthetic test-chain views. The split-chain path was checked for rejection of missing cutoffs, unvalidated headers and unreachable heights. No positive live main-chain timestamp, production checkpoint refresh, VM, custody transition or independent third-party audit was attempted. Recognition cannot stop a consensus-valid spend after ECC compromise.

## Replay

Use an LF checkout, for example `git -c core.autocrlf=false clone`. The manifest hashes the exact tracked LF bytes. From the root verify with `sha256sum -c docs/verification/taproot-sha256.txt` or a corresponding SHA-256 tool. Ensure `openssl` on PATH supports FIPS 205 contexts. Run the following in a POSIX shell or Git Bash with the Windows executable path set for the native step.

```sh
set -eu
(cd cloud && npm ci --ignore-scripts)
(cd core && npm ci && npm run typecheck)
python core/sim/taproot_adjunct.py
python core/sim/taproot_funding_evidence.py
export QPROOF_TAPROOT_OPENSSL=1
(cd core && npm test)
(cd core && node --import tsx --test test/taproot-*.test.ts)
(cd core && QPROOF_TEST_ALG=SLH-DSA-SHA2-128f npm test)
python core/sim/model.py
(cd core && npm run sim -- 2000 1)
lean +leanprover/lean4:v4.35.0 -DwarningAsError=true docs/models/TaprootStanding.lean
```

For native replay obtain [Bitcoin Core 31.1](https://bitcoincore.org/en/releases/31.1/) and compare `bitcoin-31.1-win64.zip` to the [official checksum list](https://bitcoincore.org/bin/bitcoin-core-31.1/SHA256SUMS) before extraction. The archive SHA-256 was `c99ef173471c58e6766d9eebd12e6c35349082eeed3939bc99eed58ef57db587`. The harness also requires the extracted executable SHA-256 `f79eeb94e1379986df9f7be4c78c8fc8e18dc9be64a31cbaa8acad249d3db77a`. This run checked hashes over HTTPS. It did not verify release signatures. Set `BITCOIND` to the absolute executable path. In PowerShell 7.4 or later, from `core` run `node --import tsx sim/taproot-regtest.ts > replay.json` and compare the parsed JSON to the receipt or use `Get-FileHash replay.json`. No executable, data directory or secret material is distributed.

### Baseline setup observations

The initial core-only install failed because an existing compatibility test imports `cloud/test/helpers.ts`. Installing the locked cloud dependencies resolved typecheck and runtime failures. The cloud stack test required `npm run build` in `cloud` first. For the phone engine run the command from [VERIFICATION.md](VERIFICATION.md) after installing the companion and engine locks. The engine package's default test pattern discovered zero cases. Its documented TypeScript invocation exercised all 20.

The wallet manifest compares raw LF bytes and all top-level core files. A CRLF checkout failed this comparison. The new modules live under `core/src/taproot/` to preserve the wallet boundary. The app install used `npm ci --ignore-scripts` followed by its patch script and local esbuild compilation of missing JS outputs for the locked capture-protection and camera-kit sources. The unmodified Jest run used `tests/unit --runInBand`. Some legacy cases also return early when optional private mnemonic fixtures are absent. Jest reported a delayed exit and returned success. No private fixtures were supplied. The full application suites require the full repository.
