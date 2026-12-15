# Taproot adjunct: separately signed funding evidence

> Historical preparation notes. See the [current opt-in protocol](TAPROOT-STANDING.md) and [verification report](TAPROOT-QUALIFICATION.md) for the subsequent implementation, tests and remaining limits.

Status: PINNED_FUNDING_SIGNATURE_REFERENCE_PASS. This follow-up to [TAPROOT-ADJUNCT.md](TAPROOT-ADJUNCT.md) uses actual FIPS 205 SLH-DSA-SHA2-128f signatures with OpenSSL 3.5.5 and synthetic ephemeral keys. It is a design experiment, independent of any contract VM.

## Candidate signed statement

The original setup record is constructed before funding; the signed funding statement is constructed once the actual output is known. The following exact canonical JSON fields are signed with the FIPS 205 context ASCII QPROOF/TAPROOT-FUNDING/v1:

| Field | Format |
|---|---|
| format | qproof-taproot-funding-v1 |
| network | 64 lowercase hex, display-order genesis hash |
| setup_fingerprint | 128 lowercase hex, salted dual fingerprint from the original setup |
| txid | 64 lowercase hex, display order |
| vout | uint32 |
| value_sats | positive integer at most 2.1e15 |
| script_pubkey | 68 lowercase hex, beginning 5120 |
| shadow_key_id | key_ followed by SHA-384 of the public key DER, lowercase hex |

These ASCII-only values and sorted keys form a subset of the upstream canonical JSON grammar. The reference deliberately supports only SLH-DSA-SHA2-128f, with the existing 50-byte SPKI encoding. Its raw signature is 17,088 bytes; an eventual TypeScript transport could reuse the existing base64url and shadowVerify helpers. The candidate does not replace or extend Type B/C formats automatically.

The checker takes an independently expected statement. It requires exact agreement, checks the key ID against the setup record and the DER, recomputes the setup fingerprint and the Taproot adjunct opening, then verifies the context-bound shadow signature. This prevents acceptance of an otherwise valid signature on a different pinned statement. The expected statement must be derived by the caller from separately authenticated setup agreement and chain data; the reference does not establish these premises. In particular, an attacker-supplied expected statement is not a trustworthy pin. A self-signed statement is not proof of ownership, an authorized contract, a legitimate timestamp or standing. A future policy must authenticate the role consent and, where applicable, finalized graph or transition evidence separately. An independent pre-compromise timestamp remains essential.

## Reproduction

Python 3.13.5 and OpenSSL 3.5.5 with SLH-DSA support:

    python3 core/sim/taproot_adjunct.py > /tmp/adjunct.json
    cmp /tmp/adjunct.json docs/verification/taproot-adjunct-reference.json
    python3 core/sim/taproot_funding_evidence.py > /tmp/funding.json
    cmp /tmp/funding.json docs/verification/taproot-funding-evidence.json

The second receipt is deterministic in check counts, not in generated keys or signatures. The command compares bytes in the recorded OpenSSL environment; another version may report a different version string. Private keys are transient in temporary directories; no keys or signatures are retained. All inputs are synthetic, not funded Bitcoin outputs.

| Check family | Passed |
|---|---:|
| Real SLH signature and canonical ordering | 3 |
| Unsigned mutations | 8 |
| Signed statements inconsistent with expected pins | 8 |
| Signature and context binding | 11 |
| Shadow key binding | 2 |
| Setup and control-block mutation | 13 |
| Changed expected funding view | 2 |
| Schema and lengths | 11 |
| Total | 58 |

The original 196 adjunct checks also replayed byte-for-byte. Source SHA-256 (funding experiment): c4063366cace1d323d2defe605edfcc0beb0f52c975113ff3863dddd456c9f36. Receipt SHA-256: 1adcb03842ba54e6b9d31017edc6046d35f26d8a031e2a5509eaa73c5b5c2349.

## Open gates

The next core experiment should cross-check OpenSSL and the existing TypeScript shadowVerify, then verify exact transaction bytes and the independent timestamp/chain evidence under the upstream policy. Specify who has authority to enroll a contract and how multiple parties consent before treating any such evidence as standing. Native Core and Type B/C integration remain open. No runtime core changes, consensus enforcement, automatic recovery or claim of PQ payout safety. This proposal does not add any on-chain signature-verification requirement.
