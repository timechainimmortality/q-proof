# Taproot contract standing v1

**Experimental, opt-in.** A verifier recognizes a named shadow authority for one originally agreed contract and one confirmed output. The result carries no transferable Q-Proof balance. Use the modules under [core/src/taproot](../core/src/taproot/) directly. The production index, wallets, Type B receipts and Type C custody links are unchanged.

The [verification report](TAPROOT-QUALIFICATION.md) covers the measured costs and the [Lean model](models/TaprootStanding.lean). The [original construction](TAPROOT-ADJUNCT.md) and [funding statement](TAPROOT-FUNDING-EVIDENCE.md) give field widths and independent controls. This document specifies the consent and recognition rules that those preliminary notes left open.

## What must already be known

The verifier obtains the original contract terms, tree, independently identified participants, their x-only Bitcoin keys, roles, intended amount and shadow key through an authenticated setup ceremony before compromise. For example, each participant can check a locally retained agreement against a separately authenticated transcript, verify the key assignments with the counterparties and compare the setup fingerprint over those channels. A role label asserted by a presenter has no authority. Independent authentication of **who may enroll this contract** is a trust input. The module checks agreement to that enrollment.

The trusted verifier retains a local enrollment book, an explicit output to inspect, a fixed policy and a pinned canonical chain view. Obtain the book independently of the evidence transport. A missing or untrusted original agreement leaves the relation unresolved. Preserve conflicting enrollments and nonce reservations across restarts. Never rebuild the book by filtering down to the evidence a claimant supplies.

## Before funding

1. Construct a `ContractPolicy` with exactly the following fields. Hex is lowercase. Use [core canonical JSON](../core/src/canonical.ts) as UTF-8 throughout. All quoted domains below are ASCII and `\n` denotes one LF.

   | Field | Rule |
   |---|---|
   | `format` | `qproof-taproot-consent-v1` |
   | `participants` | 1–16 objects with exactly `id` (32-byte independently pinned identity digest), `key` (32-byte x-only key), `role` (`owner` or `dispute`). Sort strictly by key. Reject repeated IDs or keys across all roles. |
   | `relation` | `internal` requires a sole owner whose key equals the internal key. `threshold-leaf` designates one original c0 leaf with the exact script below. |
   | `threshold` | Integer k from 1 through the number of owners. Match the authenticated setup and the threshold in the designated leaf. |
   | `path` | For a leaf, 0–127 sibling hashes of 32 bytes from leaf to original root. For internal, the empty array. |
   | `application_digest` | Opaque 64-byte fingerprint of independently interpreted pre-funding terms. Define its encoding in the application. |

   The leaf pushes the first owner key and runs `OP_CHECKSIG`, then pushes each remaining owner key and runs `OP_CHECKSIGADD`, then `OP_k OP_NUMEQUAL`. Use 32-byte direct pushes in policy order. The script counts exactly k successful signatures. The off-chain policy accepts at least k distinct consenting owners. A dispute role never votes. Other branches may be arbitrary, including permissionless ones. An aggregate key alone cannot identify its individual participants. Unrepresented authority arrangements require separate review.

2. Call `makeSetupAgreement` with the policy, positive integer `value_sats`, the existing root and internal key, display-order network genesis, a fresh 32-byte nonce, a secret 32-byte salt and the shadow public key. Generate the salt independently with a secure random source and back it up with the transcript. Never reuse a setup nonce for another funding. Let `dual(x) = SHA256(x) || SHA3-256(x)`. The last 64 bytes of the [273-byte setup](TAPROOT-ADJUNCT.md) are `dual("QPROOF/TAPROOT-POLICY/v1\n" || canonical(policy))`. The setup embeds the core SHA-384 DER identifier of one [FIPS 205](https://csrc.nist.gov/pubs/fips/205/final) SLH-DSA-SHA2-128f key.

3. `deriveTaprootAdjunct` binds the salted setup fingerprint F in `OP_RETURN PUSH64 F` at leaf version c0. Attach it as a sibling of the original nonempty tree. Run `graftTaprootPath` on **every** original control block. It validates the old opening, retains script and leaf version, appends the adjunct hash and updates parity. A root alone cannot certify depth. Reject any original path beyond 127 siblings. Rebuild affected outpoints, signatures and presigned graphs before using them. See [BIP341](https://bips.dev/341/) and [BIP342](https://bips.dev/342/).

4. Each eligible owner checks the agreement and signs `consentDigest` using [BIP340](https://bips.dev/340/). The 64-byte message is `dual("QPROOF/TAPROOT-CONSENT/v1\n" || canonical(agreement))`. The agreement has exactly `format = qproof-taproot-agreement-v1`, `network`, `setup_fingerprint`, `shadow_key_id` and `value_sats`. Consent entries contain `key` and the 64-byte hex `signature` in strictly increasing key order. The SLH key countersigns `{agreement,consents}` via `shadowSign` with context `QPROOF/TAPROOT-ACCEPT/v1`. This binds the exact vote set.

5. `verifySetupConsent` verifies those signatures and returns the stamp digest of `{agreement,consents,shadow_key,acceptance}` under `QPROOF/TAPROOT-AGREEMENT-RECORD/v1\n`. For both records, compute `stampDigest(fingerprintHex(salt, domain || canonical(record)))`. The shared setup salt is scoped to this contract and separated by record domains. Protect the openings and signatures. Sharing an opening reveals its salt. Only the stamp digest needs to reach a calendar. Obtain a detached OpenTimestamps proof, wait for the required depth, and record a trusted anchor-chain upper bound `setup_by` before releasing funding.

## After funding

Finalize the local enrollment once with the independently agreed `txid`, `vout` and `funding_sha256` (single SHA-256 of the complete serialized signed transaction, including witness). The funding txid is absent from setup. `expectedTaprootFunding` parses actual bytes, checks canonical serialization and derives the [exact eight-field statement](TAPROOT-FUNDING-EVIDENCE.md). The SLH key signs that statement under `QPROOF/TAPROOT-FUNDING/v1`. SPV authenticates the txid, which excludes witness. The local full-byte pin independently detects witness changes. The signed statement makes no claim about which witness was mined.

`verifyPinnedTaprootFunding` checks the exact opening, amount, script, outpoint, genesis, setup fingerprint, key ID and signature. Timestamp `{statement,shadow_key,signature,control_block}` under `QPROOF/TAPROOT-FUNDING-RECORD/v1\n`. Shadow keys and signatures use the core's canonical unpadded base64url. A finalized graph or transition would need its own signed domain binding the outpoint and graph digest. This version defines no such authorization.

## Verification under a fixed policy

Call `verifyContractStanding(target, book, evidence, source, policy)`. The evidence object contains `consent`, `funding` and detached proof bytes `setup_proof` and `funding_proof`. See the [executable example](../core/test/taproot-standing.test.ts). Use plain data objects. Cap transport sizes before parsing. The verifier bounds the book to 256 entries, each OTS proof to 64 KiB and 32 Bitcoin attestations, transaction input to 4,000,000 bytes and SPV to 32 siblings. The local work limit charges one per enrollment and signature.

* Require exactly one authenticated enrollment for the shown outpoint. Reject duplicate records, conflicting agreements and repeated nonces within the network regardless of presentation order. This rule is local. Withheld enrollment history and a dishonest identity channel defeat its premises.
* Match the [network genesis](https://github.com/bitcoin/bitcoin/blob/v31.1/src/kernel/chainparams.cpp) and `policyProblem`. Main-chain headers require `ValidatedHeaderChain` even under the test override. Pin its trusted checkpoint independently. Test funding headers rely on the configured test source. Use one immutable source per verification. Header clones, sampled roots and tip rechecks catch changes during verification. Discard results and reverify after any reorg or source change.
* Verify the actual txid Merkle branch with `confirmations` and evaluate both detached proofs with `bitcoinAttestations` starting at locally recomputed digests. Enforce both minimum depths and explicit inclusive verifier cutoffs chosen before compromise. On a single chain require `setup anchor ≤ setup_by < funding height ≤ funding anchor ≤ cutoff`. For test funding with main-chain anchors require separate `anchorCutoffHeight` and `cutoffHeight`, compare each height on its own chain and require `setup anchor ≤ setup_by < funding anchor`. Cross-chain chronology depends on the enrollment ceremony. A height alone cannot date the actual compromise.
* Only `contract-standing` recognizes the setup and shadow entitlement. `unrecognized` distinguishes missing, malformed, immature, unchecked, after-cutoff, conflict and other failed checks. Bitcoin confirmation alone can coexist with any of these outcomes. No result checks whether the output remains unspent.

## Why a separate object

A contract's delegated authority does not imply that a payee controls the payout script. Treating enrollment as a Type B root would introduce another source of value and require global competition with all existing roots (INV 11/12), custody conservation and script control (INV 13/14/23). This result offers no such conversion, distribution, recovery or settlement rule. An application can consume its typed entitlement and verify its own graph without changing these rules.

Under complete ECC compromise an adversary may sign key-path spends and forge new Bitcoin consents. Earlier authenticated agreements, pre-compromise anchors, binding hashes, uncompromised SLH keys and a correct local book still let the verifier recognize the original entitlement. Bitcoin can confirm a different payout. Loss of the independent transcript, invalid cutoff assumptions, withheld evidence or compromise of the shadow key can defeat recognition or its interpretation. No mainnet deployment or post-quantum consensus enforcement is proposed.
