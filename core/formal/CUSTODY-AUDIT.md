# QPA-07: custody allocation, multi-sender accounting and shared proof DAG depth

**Status: PASS. Pinned upstream controls, 55/55 candidate core tests, TypeScript, synchronized source/hash checks and ten Lean declarations passed.** Baseline `a87198d203ce30a7cd6c1361e1fa200554266688`. This branch remains directly based on upstream and does not introduce QproofVM or any new wire format. All receipt and transaction fixtures use public synthetic keys and a scriptable fake chain; they are not valid funded Bitcoin spends.

## Multi-sender accounting: exact envelope

The core's fan-out rule allocates an input standing total T across the transaction's output capacities v in output order. Write A(v,T) for that row. QPA-02 checked the conservation theorem for one row. Different input owners sign independent rows even when they name the same Bitcoin transaction. The actual `verifyCustody` interface checks one link and reports one grant; `CustodyInput.proof` identifies one prior proof.

For two independently admitted totals a,b, the monotonicity of the fan-out rule implies

    max(A(v,a), A(v,b)) = A(v,max(a,b))

where max is componentwise. Its sum is min(max(a,b), sum(v)). The joint allocation A(v,a+b) instead has sum min(a+b,sum(v)). The difference is exactly

    min(a+b,sum(v)) - min(max(a,b),sum(v)).

Selecting at most one grant per output (or zero) from those two rows is bounded by the envelope. A transaction-level accounting rule additionally needs consistent chain/evidence views, authenticated grants, disjoint input sets, a unique chosen predecessor per input and explicit recipient semantics. No global conservation theorem follows for arbitrary signed graphs, and re-enrollment as a new Type B root requires a separate account of standing creation.

The executed bounded replay checks 781 vectors of length zero through four with capacities 0 through 4 and every pair of totals 0 through 8 (63,261 cases). This is a pure arithmetic differential against a prefix-sum oracle, together with exact envelope and gap equations. All 63,261 cases passed. In this deliberately small exhaustive grid, componentwise sums exceed an output capacity in 47,724 cases; the envelope carries less than the joint row in 31,207 cases. These counts describe the chosen grid, not a frequency estimate for real payments.

The signed synthetic multi-sender case has input values 4,000 and 6,000, and output capacities 6,000 and 3,900. The executed verifier produced separate rows [4,000,0] and [6,000,0]. They are legitimate per-link reports under the present specification. A sum of reports would exceed the first output's capacity; the joint row is [6,000,3,900]. The continuation fixture uses one authenticated grant per input and follows a single proof; 5,900 sats of standing were verified on its next output. This documents an accounting/availability limitation, not evidence that a production wallet credits the summed amount.

### Caller inventory

- `app/blue_modules/qproof/custody-store.ts` stores proofs by digest; the received state returns the first matching verified link, and the owned-input scan stops at the first matching accepted Type C proof. The reviewed paths do not add grants. Selection order can affect how much standing is reported or carried forward when several compatible links exist.
- `companion/src/companion.ts` and the mobile engine verify a presented bundle/link for a requested output. Each outgoing input carries one prior proof.
- `explorer/src/verifier.ts` evaluates outputs of the presented link. It does not offer a jointly authorized transaction-wide manifest.
- `core/src/custody.ts` checks the same-sender overlapping-input conflict rule. That local rule does not make arbitrary independently signed links globally compatible.

Recommend labeling displayed amounts as per-link evidence and retaining a single selected proof per outpoint. Review a deterministic selection policy with the maintainers (including standing versus claimed value, recipient constraints, stable tie-breaking and revalidation). A future coordinated joint-manifest or explicitly partitioned allocation rule requires versioned semantics and compatibility review. This PR leaves allocation, signature domains and wire formats unchanged.

## Resource contract: exact path depth with memoization

The upstream comments state that each custody path contains at most policy.maxDepth links. The implementation checked depth only on a cache miss and compared the zero-based prefix count using a strict greater-than test. This made the admitted path length depend on traversal order when a DAG shares a previously evaluated subtree.

The candidate patch counts the presented link in the depth budget, checks the prefix before memo lookup, and checks prefix plus cached relative subtree depth on reuse. The final computed depth is also checked. Each signed record remains evaluated at most once per invocation; the depth check is per reference path. The unchanged work-budget check remains separate. The precise semantics now match the documented maximum number of links, which is a stricter boundary than the old off-by-one behavior.

The regression uses a genuine signed four-link path with a shallow sibling reference to the same ancestor, built on fake headers. It reverses input order and varies limits 1 through 5. CI also executes the same fixture against the original Git-blob-pinned custody source, then restores the patch and runs the full suite. Baseline behavior is recorded rather than silently overwritten. The pinned upstream source accepted the four-link path at limit 2 when the shallow branch was visited first, rejected it with the reverse order, and accepted both orders at limit 3. The patched source rejected both orders at limits 1–3 and accepted both at limits 4–5. Low work-budget rejection remained intact. This does not require real wallet keys or network access.

## Formal scope

`Custody.lean` has ten kernel-checked declarations: per-output monotonicity, componentwise max, exact allocation sum, vector envelope equality, selected-vector budget, loss, a bounded arithmetic witness, and relative depth obligations. The selected-vector theorem assumes its componentwise bound and does not prove authenticated compatibility, completeness, transaction consensus, or full TypeScript refinement. A separate multi-sender protocol decision is needed before strengthening THM 3 into a transaction-wide theorem. `as_of_height` is presently a conservative maximum over positive predecessor evidence at the link level, rather than a demonstrated exact per-output root attribution.

## Reproduce

From a checkout with the pinned upstream commit in history:
```sh
(cd cloud && npm ci --ignore-scripts)
(cd core && npm ci --ignore-scripts && npm test && npm run typecheck)
lean core/formal/Custody.lean
```

The CI workflow checks synchronized app source and SHA-256 manifest, the pinned baseline controls, the candidate full test suite, and the checksum-pinned Lean 4.19.0 kernel. The baseline source is temporarily restored only in a disposable CI checkout. Generated application bundles are not changed. No upstream submission, merge or production deployment is implied.

## Executed CI evidence

The independently inspected [push run 49307419975](https://github.com/patrickdugan/q-proof/actions/runs/49307419975), job 151715525500, passed at commit `c8740617ab9bd905e10628dcff6f9b08a299c289`. The upstream source replay passed 3/3 expected baseline controls; the candidate suite passed 55/55 with zero skips, including all 63,261 arithmetic cases and signed fixtures. TypeScript and the app mirror/hash check passed. All ten Lean declarations compiled under 4.19.0; two report no axiom dependencies, eight use only `propext` and `Quot.sound`. No `sorryAx`. The independent tests use the real upstream signature and custody functions against fake-chain observations, not an actual Bitcoin consensus replay.
