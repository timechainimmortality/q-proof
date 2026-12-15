# Proposal: a Taproot standing adjunct

> Historical preparation notes. See the [current opt-in protocol](TAPROOT-STANDING.md) and [verification report](TAPROOT-QUALIFICATION.md) for the subsequent implementation, tests and remaining limits.

Status: experimental reference model for discussion. No change to receipt v1–v5, custody v1–v3, the wallet or core verification rules is proposed for immediate merge.

## Purpose

Q-Proof's standing convention can also serve contracts whose spending paths are fixed in advance in a Taproot tree. A contract builder can commit to its shadow authority and standing policy as one additional, hidden, unspendable leaf. This is generic P2TR infrastructure. BitVM, garbled WHIR/Flock proof verifiers, multisignature contracts and other script trees are possible users. None is a dependency.

The current core (upstream base 6ba3979066d9c4773f98c1cbf34d3df65dbbedb6) handles P2PKH, P2WPKH and single-key P2SH-P2WPKH. Its BIP-322 branch checks a P2WPKH witness, and the signed-message branch uses ECDSA public-key recovery. Simply registering another address module cannot establish authorization for a general Taproot contract. A permissionless challenge path, for instance, does not establish ownership of the funds.

## Construction

Given a nonempty existing Taproot script tree T and x-only internal public key P, retain every script and its leaf version. The reference experiment uses only tapscript leaf version c0. Before funding, choose a unique contract nonce, a shadow authority and a policy. Construct an experimental fixed-width record, with hex decoded into raw bytes:

| Field | Bytes |
| --- | ---: |
| Salt | 32 |
| Format byte (01) | 1 |
| Network (genesis hash, display-order bytes) | 32 |
| Contract nonce | 32 |
| Internal x-only key | 32 |
| Original Taproot tree root | 32 |
| Shadow key ID digest (SHA-384 of DER, without key_ prefix) | 48 |
| Application policy fingerprint | 64 |
| Total | 273 |

For production review the policy fingerprint must be defined over exact canonical policy bytes and a separate domain, and must bind the required parties, roles, keys, permitted transitions and how authorization is checked. One root shadow key is identified in this experiment; the policy may specify joint consent and additional signers. The reference accepts opaque synthetic IDs and does not verify keys or policy contents. A production salt must be unpredictable to outsiders and independently specified, including backup or deterministic derivation; the existing receipt/link salt derivation is not silently extended. The fixture salt is public.

Using the existing Q-Proof two-hash approach, let

    data = salt || ASCII("QPROOF/TAPROOT-SETUP/v1\n") || record_without_salt
    F = SHA256(data) || SHA3-256(data)
    script = OP_RETURN PUSH64 F

The adjunct is a 66-byte tapscript with no successful spending path. Compute the new tree root as BIP341 TapBranch(root(T), TapLeaf(script)), with lexicographically sorted child hashes. Retain P and derive the new output key using the standard TapTweak calculation. Every old leaf acquires the adjunct hash as its final Merkle sibling. Recompute control-block parity. The adjunct has a depth-one control block containing P and root(T). A verifier obtains the setup record and control block off-chain and checks the exact output script and top-level graft against independently validated funding evidence. The leaf need never appear in a successful on-chain witness.

The 64-byte fingerprint follows the upstream SHA-256/SHA3-256 convention; BIP341 itself still uses its specified SHA-256 tagged hashes and elliptic-curve tweak. This construction makes no new post-quantum binding claim about Taproot's elliptic-curve commitment in isolation.

## Standing evidence

Agree on the setup and authority during the contract's original setup ceremony, before compromise. A separate future receipt extension must authenticate that agreement, bind exact funding outpoint, output script, amount, network, setup fingerprint and any final signed transaction graph, and verify the appropriate participants' Bitcoin and shadow authorization. Specify signature contexts, canonical encodings, role and threshold rules and independent timestamp evidence before accepting this object. Reuse the core shadow-key DER IDs, shadowVerify, dual fingerprints, stampDigest, OpenTimestamps and validated chain policy where applicable. The exact new signed format is deliberately left open for review.

Keep a timestamped signed record independent of the Taproot opening, with its appropriate pre-compromise cutoff. The funding block alone is insufficient to establish which shadow key was legitimately authorized. A later discovery of an opening or a valid signature is not evidence of the actual time of key compromise. The setup record contains no final funding txid, no receipt that names that txid, and no digest of a self-referential finalized graph; such evidence is created and authenticated separately after the output is determined. A distinct timestamp may be required. Never count the adjunct commitment or ability to satisfy an arbitrary spending predicate as an ordinary Type B receipt.

P2TR single-key BIP-322 enrollment is a separate useful extension; a general contract requires a specified role/consent relation. Existing receipt versions and standing rules remain unchanged until an independently reviewed extension has explicit rules for overlapping keys, multiple parties, conflicts, reorgs, missing evidence and custody transitions. The standing of value and authorization of contract behavior are related but different claims.

## Cost

| Quantity | Increment |
| --- | ---: |
| Funding output count | 0 |
| Serialized funding output script length | 0 B |
| Hidden script | 66 B |
| Adjunct control block | 65 B |
| Off-chain opening (script and control block, unframed) | 131 B |
| Setup record | 273 B |
| Existing script-path control block | 32 B |
| Existing script-path witness weight | 32 WU, normally 8 vB |
| Exception at old depth 6 | 34 WU, 8 or 9 vB depending on rounding |
| Key-path witness length | 0 B |

At old depth 6 the control block crosses the CompactSize boundary from 225 to 257 bytes. The original maximum depth must be at most 127 to graft one more level. All original script bytes can remain unchanged, but output keys, affected transaction IDs, sighashes and presignatures change; this is a construction-time option, not an in-place retrofit of funded outputs. The weight figures assume otherwise identical witnesses and transaction structure and exclude off-chain signatures, graph changes and separate timestamp evidence. A builder may later optimize leaf placement.

## Reproduction

From the repository root (Python 3.13.5, standard library):

    python3 core/sim/taproot_adjunct.py > /tmp/taproot-adjunct.json
    cmp /tmp/taproot-adjunct.json docs/verification/taproot-adjunct-reference.json

196 checks passed locally: six official BIP341 vector checks, six adjunct construction checks, twelve existing-path checks, forty-three negative controls and 129 depth/cost checks. The official public wallet vector is scriptPubKey[5] in bitcoin/bips bip-0341/wallet-test-vectors.json, blob 11261b00ba24afb90b62109505d9ca5ddd773b3b. Negative controls mutate every setup field, each fingerprint half and control-block fields. The fixture scripts are public BIP test vectors. The variable-time reference only handles public values; it is not a signing implementation.

Source SHA-256: 169ca936794041f93a712d36bd861fc9efd25a0f9b760aaa803547f7608a7972.
Receipt SHA-256: 9317bfa32a5d9e2e03190167eab8d2bef63a842afc2f52fa18fb58183513490c.

## Open gates

A core implementation would use the repository's existing TypeScript dependencies and require independent BIP341 vectors, explicit P2TR signature/role authorization semantics, real SLH-DSA checks, canonical signed evidence and timestamp replay, bounded parsers, and Bitcoin Core regtest of genuine script-path spends. No runtime core code is changed by this proposal. Native Core, existing TypeScript tests, real PQ signatures, custody integration and application-specific proof circuits have not been tested here.

Consensus rules remain unchanged. The key path remains a consensus-valid authorization mechanism and becomes forgeable if ECC fails. The adjunct creates evidence for the voluntary standing convention, not a covenant, a consensus-enforced PQ signature or an automatic restitution mechanism. No mainnet deployment is proposed.
