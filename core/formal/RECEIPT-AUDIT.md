# QPA-04: receipt binding, key derivation and recovery review

**Status: PASS. Six Lean declarations, 55 core tests, 13 companion tests and both TypeScript checks passed.** Baseline: `a87198d203ce30a7cd6c1361e1fa200554266688`. This is an independent audit of the existing Q-Proof protocol. No runtime source or wire format changes. The tests use public synthetic entropy and fake-chain funding exclusively. They do not involve real coins.

## Source contract

* `core/src/receipt.ts` checks exact claim fields, network, transaction ID, output value and script. BIP-322 uses the P2WPKH script and a constrained witness stack; the v4/v5 BIP-137/Electrum path recovers a key and checks the resulting script and address. The shadow signature covers both the claim and Bitcoin signature.
* `core/src/shadow-key.ts` fixes the algorithm using exact DER prefixes and lengths; the base64url encoding is round-trip checked. SLH-DSA uses HKDF-SHA256 to expand 32 bytes to 48 bytes with a fixed salt label and empty info. Legacy ML-DSA uses the 32-byte seed directly. Both signing wrappers request deterministic signatures.
* `companion/src/companion.ts` encodes 32 bytes as a 24-word BIP-39 entropy backup. The default identity is SLH-DSA. The integrated app's `wallet-key.ts` supports restoring ML-DSA via a caller-selected algorithm or matching local evidence. Recovery of the seed alone does not identify the original signature scheme.
* References: [FIPS 204](https://csrc.nist.gov/pubs/fips/204/final), [FIPS 205](https://csrc.nist.gov/pubs/fips/205/final), [RFC 5869](https://www.rfc-editor.org/rfc/rfc5869), [BIP 137](https://github.com/bitcoin/bips/blob/master/bip-0137.mediawiki), [BIP 322](https://github.com/bitcoin/bips/blob/master/bip-0322.mediawiki).

## Independent and native regression gates

1. Native Node/OpenSSL HKDF and SHA-384 identity oracle; direct pinned noble PQ primitive cross-check for two synthetic seeds and both algorithms. Checks exact DER and identifiers, deterministic signatures, canonical encoding and both verification interfaces. This is an independent HKDF/hash check plus a shared-primitive wrapper differential, not independent PQ primitive validation.
2. Actual receipt admission for five formats, all three supported network labels, and both signature paths where implemented. For each algorithm the executed matrix admitted 17 positive cases and rejected 34 cross-network presentations and 107 claim/signature mutations. Across both algorithms: 34 accepted, 68 cross-network rejections and 214 mutation rejections. The independent oracle computes binding text, Bitcoin message digest and receipt fingerprint/stamp digest using native SHA-256/SHA3-256; BIP-322 signing uses the existing helper, so the BIP-322 sighash has not yet been independently reproduced.
3. Companion recovery checks for exact entropy, stable algorithm-tagged identity, deterministic signature and per-outpoint salt. The test shows that the same words select two different identities depending on the algorithm and the default selects SLH-DSA. It does not test real OS key storage or backup UI.
4. Six kernel-checked Lean declarations cover outpoint/network binding and collision/forgery-conditional exact pair authorization. The abstract encoding uses natural numbers; no assertion that a finite hash is globally injective is made. The authorization ledger theorem assumes an explicit no-forgery relation and no collision for the compared observations. The model is not a mechanized refinement of the TypeScript or a proof of FIPS primitives.

## Maintainer-facing critique

**Recovery:** make the backup contract state which algorithm must be restored as well as the 24 words; explain how a user with legacy ML-DSA receipts on a fresh device selects the original algorithm. A newly derived SLH-DSA key from the same seed is a different key. Retaining the algorithm label, expected public-key fingerprint and encrypted receipt/timestamp evidence is useful. Deterministic signing alone cannot reconstruct a historical receipt if its exact claim fields, original Bitcoin signature or anchoring evidence are missing. Any proposed UI change should preserve legacy identities and refuse silent replacement. No such UI change is made here.

**Cryptographic precision:** low-S excludes ECDSA sign-negation malleability; it does not establish one possible signature for a given message and key. Update the wording in ecc.ts to distinguish canonical encodings and low-S from signer-chosen nonce variation. The shadow signature commits to the exact Bitcoin signature string, which is the relevant receipt binding. For legacy and v5 digest bindings state collision resistance computationally; a signature-valid receipt demonstrates evidence of the key association under the stated assumptions, not its time, exclusive ownership or unspentness.

**Key derivation and hygiene:** the fixed HKDF label is the extract salt, not the expand info. Freeze these exact arguments for compatibility and add interoperable vectors. Entropy expansion to 48 bytes does not add entropy to the 32-byte seed. Secret-key buffer overwriting is a best-effort hygiene measure in a managed runtime; it does not prove erasure of all copies, nor does deterministic signing remove the need for secure seed generation and protection. A full side-channel review, NIST ACVP vector run and native app recovery/backup round trip remain separate obligations. The assumption that SLH-DSA is quantum-resistant is conditional on the primitive's security and correct implementation.

**Scope:** do not equate a signature check on supplied transaction bytes with a confirmation or current UTXO check. Receipt verification and timestamp/standing evaluation intentionally have separate responsibilities. The next review should focus on timestamp evidence and chain validation.

## Reproduce

```sh
(cd cloud && npm ci --ignore-scripts)
(cd core && npm ci --ignore-scripts && npm test && npm run typecheck)
(cd companion && npm ci --ignore-scripts && npm test && npm run typecheck)
lean core/formal/ReceiptBinding.lean
```

CI uses checksum-pinned Lean 4.19.0 and upstream package lockfiles. The first run [49275635793](https://github.com/patrickdugan/q-proof/actions/runs/49275635793) failed at Lean parsing because `matches` is reserved. The identifier-only fix preserves the statements. The independently inspected successful push [run 49275710681](https://github.com/patrickdugan/q-proof/actions/runs/49275710681), job 151605211550, tested `95af424ce2ae9030f76a6ba1b1ac9f29a40caf6a`. All six declarations reported no axiom dependencies, with the cryptographic hypotheses explicit as parameters; 55/55 core and 13/13 companion tests passed, as did both TypeScript checks. QPA-02 and QPA-03 are separate fork branches. No release certification, upstream submission or deployment is implied.
